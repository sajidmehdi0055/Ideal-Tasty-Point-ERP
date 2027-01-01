import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { computeBill, money } from '../domain/bill-math.js';
import { kdsTicketFields, posOrderFields } from '../domain/order-live.js';
import { isDeliveryLike, type KdsTicket, type OrderType, type PosOrderRow } from '../domain/order-types.js';
import { digitalTotal } from '../domain/bill-tax.js';
import type { Receipt } from '../domain/pay-types.js';
import { RIDER_OVERDUE, riderOverdueFacts } from '../domain/rider-events.js';
import { posRiderFields } from '../domain/rider-live.js';
import type { HandoverInput } from '../domain/rider-schemas.js';
import type { RiderRow, RiderSlip } from '../domain/rider-types.js';
import { paisa } from '../domain/schemas.js';
import { lockOwnOpenShift, type ShiftRow } from './bill-write.js';
import { readOrderMoney } from './pos5-sql.js';
import { approvalPending, assertNotDue } from './pos5-common.js';
import { appendMoneyAudit, drawDocNumber } from './money-audit.js';
import { readOrderCards, readOrderRow } from './order-sql.js';
import { consumeReadyLines, lockOrderTickets, markDoneInTransaction, openTicketsOf } from './order-write.js';
import { unpaidReceipt } from './receipt-sql.js';
import { mapRiderRace, riderInactive } from './rider-race.js';
import { writeRiderReturn } from './rider-return.js';
import { brief, readHandoversOfOrders, readRiderRow, readSlip } from './rider-sql.js';
import { riderNotFound } from './rider-store.js';
import { ts } from './sql-time.js';
import { taxRatesOf, type TaxColumns } from './tax-sql.js';

/**
 * The hand-over (docs/engineering/pos-4-contract.md 2.4, 6.6, 7): one or more
 * delivery orders of the OPEN day to one active rider on one rider slip, each
 * marked Done (PKQ-31 confirmation when not Ready), with the bill of that
 * moment (or nothing due when paid before), the change from the giver's own
 * drawer (PKQ-09a), one scheduled "rider late" alert per hand-over (9) and the
 * live rows LAST. Lock order (2.4): shift -> day -> rider -> orders -> tickets
 * -> areas -> setting -> document counter.
 */
type Db = Pick<PoolClient, 'query'>;

export interface HandoverAnswer { slip: RiderSlip; rider: RiderRow; orders: PosOrderRow[]; customer_bills: Receipt[]; replay: boolean }

interface LockedOrder {
  id: string; order_number: string; token_no: number | null; order_type: OrderType; business_day_id: string; kitchen_status: string;
  delivery_area_id: string | null; items_total: string; paid: boolean;
}

/** The answer read now (7.3 replay; also the answer of a fresh hand-over, read in its transaction). */
async function answerOf(client: Db, auth: AuthContext, slipId: string, versions: Map<string, string>, replay: boolean): Promise<HandoverAnswer> {
  const slip = (await readSlip(client, auth.branchId, slipId))!;
  const rider = (await readRiderRow(client, auth.branchId, slip.rider.id))!;
  const orders: PosOrderRow[] = [];
  const bills: Receipt[] = [];
  for (const handover of slip.handovers) {
    const row = await readOrderRow(client, handover.order_id);
    orders.push({ ...row, live_version: versions.get(row.id) ?? row.live_version });
    if (!handover.paid_before && handover.status === 'OUT') bills.push(await unpaidReceipt(client, handover.order_id));
  }
  return { slip, rider: { ...rider, live_version: versions.get(rider.id) ?? rider.live_version }, orders, customer_bills: bills, replay };
}

export async function handOver(pool: Pool, auth: AuthContext, riderId: string, input: HandoverInput, retry: { key: string; hash: string }): Promise<HandoverAnswer> {
  return mapRiderRace(pool, auth, () => withRetriedTransaction(pool, async client => {
    // (1) the retry identity.
    await client.query({
      name: 'pos4-handover-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      values: [`pos-rider-handover:${auth.branchId}:${auth.userId}:${retry.key}`],
    });
    const stored = (await client.query<{ id: string; request_hash: string }>({
      name: 'pos4-handover-stored',
      text: 'SELECT id, request_hash FROM pos_rider_slip WHERE branch_id = $1 AND handed_by = $2 AND request_key = $3',
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (stored) {
      assertSameRequest(stored.request_hash, retry.hash);
      return answerOf(client, auth, stored.id, new Map(), true);
    }
    // (2) plain reads (404 before any state answer).
    const known = (await client.query<{ id: string }>({
      name: 'pos4-rider-known', text: 'SELECT id FROM pos_rider WHERE id = $1 AND branch_id = $2', values: [riderId, auth.branchId],
    })).rows[0];
    if (!known) throw riderNotFound();
    const ids = [...input.order_ids].sort();
    const found = new Set((await client.query<{ id: string }>({
      name: 'pos4-orders-known', text: 'SELECT id FROM pos_order WHERE id = ANY($1::uuid[]) AND branch_id = $2', values: [ids, auth.branchId],
    })).rows.map(row => row.id));
    const missing = ids.filter(id => !found.has(id));
    if (missing.length > 0) throw new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found', { order_ids: missing });
    // (3) the giver's own OPEN shift, only with change.
    const change = input.change_amount;
    let shift: ShiftRow | null = null;
    if (paisa(change) > 0n) {
      try {
        shift = await lockOwnOpenShift(client, auth);
      } catch (error) {
        if (error instanceof AppError && error.code === 'NO_OPEN_SHIFT') {
          throw new AppError(409, 'NO_OPEN_SHIFT', 'Open your shift to give change; a hand-over without change needs no shift');
        }
        throw error;
      }
    }
    // (4) the OPEN day, FOR SHARE (a close waits for the hand-over, or the hand-over for the close).
    const day = (await client.query<{ id: string; business_date: string }>({
      name: 'pos4-open-day-share',
      text: `SELECT id, to_char(business_date, 'YYYY-MM-DD') AS business_date FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN' FOR SHARE`,
      values: [auth.branchId],
    })).rows[0];
    if (!day) throw new AppError(409, 'NO_OPEN_DAY', 'The business day is not started; start the day first');
    // (5) the rider.
    const rider = (await client.query<{ name: string; active: boolean }>({
      name: 'pos4-lock-rider', text: 'SELECT name, active FROM pos_rider WHERE id = $1 FOR UPDATE', values: [riderId],
    })).rows[0]!;
    markRecordLocked(client, 'POS_RIDER', riderId);
    if (!rider.active) throw riderInactive(rider.name);
    // (6) the orders, in id order; their state read under the lock.
    const orders = (await client.query<LockedOrder>({
      name: 'pos4-lock-handover-orders',
      text: `SELECT id, order_number::text AS order_number, token_no, order_type, business_day_id, kitchen_status, delivery_area_id,
                    items_total::text AS items_total, paid_at IS NOT NULL AS paid
             FROM pos_order WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      values: [ids],
    })).rows;
    for (const order of orders) markRecordLocked(client, 'POS_ORDER', order.id);
    const notDelivery = orders.filter(o => !isDeliveryLike(o.order_type)).map(o => o.id);
    if (notDelivery.length > 0) throw new AppError(409, 'NOT_A_DELIVERY_ORDER', 'Only a delivery order is handed to a rider', { order_ids: notDelivery });
    const otherDay = orders.filter(o => o.business_day_id !== day.id).map(o => o.id);
    if (otherDay.length > 0) {
      throw new AppError(409, 'ORDER_DAY_CLOSED', 'An order of a closed business day is not handed to a rider', { order_ids: otherDay });
    }
    const noArea = orders.filter(o => o.delivery_area_id === null).map(o => o.id);
    if (noArea.length > 0) {
      throw new AppError(409, 'ORDER_HAS_NO_DELIVERY_AREA', 'This delivery order was taken before delivery areas; it cannot be handed to a rider',
        { order_ids: noArea });
    }
    await assertNotDue(client, ids);
    const already = await readHandoversOfOrders(client, ids);
    if (already.length > 0) {
      throw new AppError(409, 'ALREADY_HANDED_OVER', 'An order is already handed to a rider', { handovers: already.map(brief) });
    }
    const pending = (await client.query<{ order_id: string }>({
      name: 'pos4-orders-pending-requests', text: `SELECT order_id FROM pos_credit_request WHERE order_id = ANY($1::uuid[]) AND status = 'PENDING' ORDER BY order_id`,
      values: [ids],
    })).rows;
    if (pending.length > 0) {
      throw new AppError(409, 'CREDIT_APPROVAL_PENDING', 'A credit approval of an order is waiting; it cannot be handed over now', {
        order_ids: pending.map(p => p.order_id),
      });
    }
    // Mahir 1.3 (B-7, D-6, PKQ-104): a Market Delivery order goes with a rider only once its bill is on credit.
    const notCharged = orders.filter(o => o.order_type === 'MARKET_DELIVERY' && !o.paid).map(o => o.id);
    if (notCharged.length > 0) {
      throw new AppError(409, 'MARKET_DELIVERY_NOT_CHARGED', "A Market Delivery order goes with a rider only after its bill is on the customer's credit", {
        order_ids: notCharged,
      });
    }
    // POS-5 (2.4): no hand-over while an approval request waits, nor of an order cancelled whole.
    const pos5 = (await client.query<{ order_id: string; approval_id: string | null; cancelled: boolean }>({
      name: 'pos5-handover-orders-state',
      text: `SELECT o.id AS order_id, (SELECT a.id FROM pos_approval_request a WHERE a.order_id = o.id AND a.status = 'PENDING') AS approval_id,
                    EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER') AS cancelled
             FROM pos_order o WHERE o.id = ANY($1::uuid[]) ORDER BY o.id`,
      values: [ids],
    })).rows;
    const cancelled = pos5.find(o => o.cancelled);
    if (cancelled) throw new AppError(409, 'ORDER_CANCELLED', 'This order is cancelled', { order_ids: pos5.filter(o => o.cancelled).map(o => o.order_id) });
    const waiting = pos5.find(o => o.approval_id);
    if (waiting) throw await approvalPending(client, waiting.approval_id!);
    // (7) the tickets (POS-2 Done): not Ready without the confirmation -> ORDER_NOT_READY with every order's open tickets.
    const tickets = await lockOrderTickets(client, ids);
    const ticketsOf = (orderId: string) => tickets.filter(t => t.order_id === orderId);
    const notReady = orders.filter(o => o.kitchen_status !== 'DONE' && openTicketsOf(ticketsOf(o.id)).length > 0);
    if (notReady.length > 0 && !input.confirm_not_ready) {
      throw new AppError(409, 'ORDER_NOT_READY', 'Some tickets are not marked Ready; confirm to hand over anyway', {
        orders: notReady.map(o => ({ order_id: o.id, tickets: openTicketsOf(ticketsOf(o.id)) })),
      });
    }
    // (7a) the areas FOR SHARE in id order, then their return minutes now (review MINOR-2).
    const areaIds = [...new Set(orders.map(o => o.delivery_area_id!))].sort();
    const areas = new Map((await client.query<{ id: string; name: string; return_minutes: number }>({
      name: 'pos4-share-areas', text: 'SELECT id, name, return_minutes FROM pos_delivery_area WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', values: [areaIds],
    })).rows.map(a => [a.id, a]));
    // (8) the tax setting FOR SHARE; each unpaid order's bill of this moment (5.1, charge read after the order lock).
    const setting = (await client.query<TaxColumns>({
      name: 'mahir113-share-setting', text: 'SELECT tax_mode, tax_rate::text AS tax_rate, tax_label, digital_tax_rate::text AS digital_tax_rate FROM pos_setting WHERE branch_id = $1 FOR SHARE', values: [auth.branchId],
    })).rows[0];
    const tax = setting ? taxRatesOf(setting) : null;
    const bills = new Map<string, ReturnType<typeof computeBill>>();
    for (const order of orders.filter(o => !o.paid)) {
      // POS-5 (2.2 notes): the snapshot is the bill after cancellations and discount, read after the order lock.
      const now = await readOrderMoney(client, order.id);
      bills.set(order.id, computeBill(order.items_total, tax, now.delivery, now.cancelled, now.discount));
    }
    // (9) the change: never more than the giver's drawer.
    if (shift) {
      const drawer = (await client.query<{ n: string }>({
        name: 'pos3-shift-account', text: 'SELECT COALESCE(sum(amount), 0)::numeric(14,2)::text AS n FROM pos_cash_entry WHERE shift_id = $1', values: [shift.id],
      })).rows[0]!.n;
      if (paisa(change) > paisa(drawer)) {
        throw new AppError(409, 'CHANGE_EXCEEDS_DRAWER', `Change for the rider cannot be more than the cash in your drawer (Rs ${drawer})`, { expected_cash: drawer });
      }
    }
    // (10) the slip, then per order: Done, hand-over, the scheduled alert; the change; the audit.
    const slipNumber = await drawDocNumber(client, auth.branchId, 'RIDER_SLIP');
    const slipId = randomUUID();
    // UI Counter 8 (PKQ-379): he takes the next order, so he is back from the last one. Before the slip's own rows exist.
    await writeRiderReturn(client, auth, riderId, slipId);
    const slip = (await client.query<{ handed_at: string; handed_by_name: string }>({
      name: 'pos4-insert-slip',
      text: `WITH ins AS (
               INSERT INTO pos_rider_slip (id, branch_id, slip_number, business_day_id, rider_id, handed_by, shift_id, change_amount, request_key, request_hash)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING handed_at, handed_by)
             SELECT ${ts('ins.handed_at')} AS handed_at, u.display_name AS handed_by_name FROM ins JOIN app_user u ON u.id = ins.handed_by`,
      values: [slipId, auth.branchId, slipNumber, day.id, riderId, auth.userId, shift?.id ?? null, change, retry.key, retry.hash],
    })).rows[0]!;
    const doneOrders: string[] = [];
    const forcedLineIds: string[] = [];
    const auditOrders: Record<string, unknown>[] = [];
    for (const order of orders) {
      if (order.kitchen_status !== 'DONE') {
        const done = await markDoneInTransaction(client, auth, { orderId: order.id, kitchenStatusBefore: order.kitchen_status, tickets: ticketsOf(order.id), via: 'RIDER_HANDOVER' });
        forcedLineIds.push(...done.forcedLineIds);
        doneOrders.push(order.id);
      }
      const area = areas.get(order.delivery_area_id!)!;
      const bill = bills.get(order.id) ?? null;
      // Mahir 11.3: with two rates the slip also keeps what the customer pays digitally; the rider owes the cash total.
      const digital = bill && digitalTotal(bill, tax);
      const handoverId = randomUUID();
      const dueAt = (await client.query<{ due_at: string }>({
        name: 'mahir113-insert-handover',
        text: `INSERT INTO pos_rider_handover (id, branch_id, slip_id, rider_id, order_id, business_day_id, delivery_area_id, return_minutes, paid_before,
                 subtotal, delivery_charge, tax_mode, tax_rate, tax_label, tax_amount, amount_due, cancelled_total, discount_total,
                 digital_tax_rate, digital_due)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) RETURNING ${ts('due_at')} AS due_at`,
        values: [handoverId, auth.branchId, slipId, riderId, order.id, day.id, area.id, area.return_minutes, order.paid,
          bill?.subtotal ?? null, bill?.delivery_charge ?? null, bill ? tax?.mode ?? null : null, bill ? tax?.rate ?? null : null,
          bill ? tax?.label ?? null : null, bill?.tax_amount ?? null, bill?.total ?? '0.00', bill?.cancelled_total ?? '0.00', bill?.discount_total ?? '0.00',
          digital === null ? null : tax!.digital_rate, digital],
      })).rows[0]!.due_at;
      // 9.1 / 9.2: the "rider late" alert, not due before due_at (the time comes from the database).
      await appendOutboxEvent(client, {
        eventType: RIDER_OVERDUE, branchId: auth.branchId, entityType: 'POS_RIDER_HANDOVER', entityId: handoverId, locationId: null,
        facts: riderOverdueFacts.parse({
          handover_id: handoverId, rider_id: riderId, rider_name: rider.name, order_number: Number(order.order_number), token_no: order.token_no,
          area_name: area.name, handed_by_name: slip.handed_by_name || 'Cashier', handed_at: slip.handed_at, due_at: dueAt,
        }),
        dedupeKey: `${RIDER_OVERDUE}:${handoverId}`, actorId: null, notBefore: dueAt,
      });
      auditOrders.push({
        handover_id: handoverId, order_id: order.id, order_number: Number(order.order_number), paid_before: order.paid, amount_due: bill?.total ?? '0.00',
        area: { id: area.id, name: area.name }, return_minutes: area.return_minutes, due_at: dueAt,
      });
    }
    // POS-6 C4: every line forced Ready by this hand-over, all orders, in ONE stock call (one sorted set of pair locks, 2.4).
    await consumeReadyLines(client, auth, forcedLineIds, 'HANDOVER');
    if (shift) {
      await client.query({
        name: 'pos4-insert-rider-change',
        text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, rider_slip_id, created_by) VALUES ($1, $2, $3, 'RIDER_CHANGE', $4, $5, $6)`,
        values: [randomUUID(), auth.branchId, shift.id, `-${change}`, slipId, auth.userId],
      });
    }
    await appendMoneyAudit(client, auth, {
      entityType: 'RIDER_SLIP', entityId: slipId, action: 'HANDOVER', before: null,
      after: {
        slip_number: slipNumber, rider: { id: riderId, name: rider.name }, orders: auditOrders, change_amount: change, shift_id: shift?.id ?? null,
        orders_due: money(auditOrders.reduce((sum, o) => sum + paisa(o.amount_due as string), 0n)),
      },
    });
    // (11) LAST: the orders' POS_ORDER rows, the KDS_TICKET cards of the orders Done here, the rider's POS_RIDER row.
    const rows: PosOrderRow[] = [];
    for (const order of orders) rows.push(await readOrderRow(client, order.id));
    const cards: KdsTicket[] = [];
    for (const orderId of doneOrders) cards.push(...await readOrderCards(client, orderId));
    const riderRow = (await readRiderRow(client, auth.branchId, riderId))!;
    const versions = await appendPosChanges(client, auth.branchId, {
      orders: rows.map(row => ({ id: row.id, fields: posOrderFields(row) })),
      tickets: cards.map(card => ({ id: card.id, fields: kdsTicketFields(card) })),
      riders: [{ id: riderId, fields: posRiderFields(riderRow) }],
    });
    return answerOf(client, auth, slipId, versions, false);
  }), { orderIds: input.order_ids });
}
