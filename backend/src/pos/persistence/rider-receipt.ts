import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { money } from '../domain/bill-math.js';
import { posOrderFields } from '../domain/order-live.js';
import type { PosOrderRow } from '../domain/order-types.js';
import { taxBase, splitTax, type TaxGroup } from '../domain/tax-split.js';
import { RIDER_OVERDUE_RESOLVED, riderOverdueResolvedFacts } from '../domain/rider-events.js';
import { posRiderFields } from '../domain/rider-live.js';
import type { ReceiptInput } from '../domain/rider-schemas.js';
import type { RiderReceipt, RiderRow } from '../domain/rider-types.js';
import { paisa } from '../domain/schemas.js';
import { lockOwnOpenShift, readBillContext, writeBill, type MethodRow, type PlannedPart } from './bill-write.js';
import { appendMoneyAudit, drawDocNumber, userName } from './money-audit.js';
import { readOrderRow } from './order-sql.js';
import { mapRiderRace } from './rider-race.js';
import { brief, readHandovers, readOutstanding, readReceipt, readRiderRow } from './rider-sql.js';
import { riderNotFound } from './rider-store.js';
import { ts } from './sql-time.js';
import { taxRatesOf, type TaxColumns } from './tax-sql.js';

/**
 * "Payment received" (docs/engineering/pos-4-contract.md 2.4, 6.7, 8; R-61,
 * PKQ-09a, PKQ-42, PKQ-43): at ANY POS, into the RECEIVING cashier's own open
 * shift: each ticked unpaid hand-over gets its bill there (one part, the
 * slip's amount; Mahir 11.3: its digital total for a digital method), each ticked change slip a RIDER_CHANGE_BACK entry; the
 * hand-overs SETTLED and their "rider late" alerts resolved; the live rows
 * LAST. Lock order (2.4): shift -> rider -> orders -> hand-overs -> slips ->
 * document counter (RIDER_RECEIPT before BILL).
 */
type Db = Pick<PoolClient, 'query'>;

export interface ReceiptAnswer { receipt: RiderReceipt; rider: RiderRow; orders: PosOrderRow[]; replay: boolean }

interface LockedHandover extends TaxColumns {
  id: string; rider_id: string; order_id: string; status: string; paid_before: boolean; subtotal: string | null; delivery_charge: string | null;
  amount_due: string; digital_due: string | null;
  order_number: string; cancelled_total: string; discount_total: string;
}
interface LockedSlip { id: string; slip_number: number; rider_id: string; change_amount: string; change_settlement_id: string | null; written_off: boolean }

const issue = (path: (string | number)[], message: string) => ({ code: 'custom' as const, path, message, input: undefined });

async function answerOf(client: Db, auth: AuthContext, receiptId: string, versions: Map<string, string>, replay: boolean): Promise<ReceiptAnswer> {
  const receipt = (await readReceipt(client, auth.branchId, receiptId))!;
  const rider = (await readRiderRow(client, auth.branchId, receipt.rider.id))!;
  const orderIds = (await readHandovers(client, receipt.lines.map(line => line.handover_id))).map(h => h.order_id);
  const orders: PosOrderRow[] = [];
  for (const orderId of orderIds) {
    const row = await readOrderRow(client, orderId);
    orders.push({ ...row, live_version: versions.get(row.id) ?? row.live_version });
  }
  return { receipt, rider: { ...rider, live_version: versions.get(rider.id) ?? rider.live_version }, orders, replay };
}

export async function receiveFromRider(pool: Pool, auth: AuthContext, riderId: string, input: ReceiptInput, retry: { key: string; hash: string }): Promise<ReceiptAnswer> {
  return mapRiderRace(pool, auth, () => withRetriedTransaction(pool, async client => {
    // (1) the retry identity.
    await client.query({
      name: 'pos4-receipt-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      values: [`pos-rider-receipt:${auth.branchId}:${auth.userId}:${retry.key}`],
    });
    const stored = (await client.query<{ id: string; request_hash: string }>({
      name: 'pos4-receipt-stored',
      text: 'SELECT id, request_hash FROM pos_rider_settlement WHERE branch_id = $1 AND received_by = $2 AND request_key = $3',
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (stored) {
      assertSameRequest(stored.request_hash, retry.hash);
      return answerOf(client, auth, stored.id, new Map(), true);
    }
    // (2) plain reads: the rider, the hand-overs and the slips of the branch (404).
    const known = (await client.query({
      name: 'pos4-rider-known', text: 'SELECT id FROM pos_rider WHERE id = $1 AND branch_id = $2', values: [riderId, auth.branchId],
    })).rowCount;
    if (!known) throw riderNotFound();
    const handoverIds = input.handovers.map(h => h.handover_id).sort();
    const heads = (await client.query<{ id: string; order_id: string }>({
      name: 'pos4-handovers-known', text: 'SELECT id, order_id FROM pos_rider_handover WHERE id = ANY($1::uuid[]) AND branch_id = $2', values: [handoverIds, auth.branchId],
    })).rows;
    const missing = handoverIds.filter(id => !heads.some(h => h.id === id));
    if (missing.length > 0) throw new AppError(404, 'RIDER_HANDOVER_NOT_FOUND', 'Hand-over not found', { handover_ids: missing });
    const slipIds = [...input.change_slip_ids].sort();
    const slipsKnown = new Set((await client.query<{ id: string }>({
      name: 'pos4-slips-known', text: 'SELECT id FROM pos_rider_slip WHERE id = ANY($1::uuid[]) AND branch_id = $2', values: [slipIds, auth.branchId],
    })).rows.map(row => row.id));
    const missingSlips = slipIds.filter(id => !slipsKnown.has(id));
    if (missingSlips.length > 0) throw new AppError(404, 'RIDER_SLIP_NOT_FOUND', 'Rider slip not found', { slip_ids: missingSlips });
    // (3) the RECEIVING cashier's own OPEN shift (R-61).
    let shift;
    try {
      shift = await lockOwnOpenShift(client, auth);
    } catch (error) {
      if (error instanceof AppError && error.code === 'NO_OPEN_SHIFT') throw new AppError(409, 'NO_OPEN_SHIFT', "Open your shift to receive a rider's money");
      throw error;
    }
    // (4) the rider: a second POS receiving the same rider waits here (8.2).
    await client.query({ name: 'pos4-lock-rider-receipt', text: 'SELECT id FROM pos_rider WHERE id = $1 FOR UPDATE', values: [riderId] });
    markRecordLocked(client, 'POS_RIDER', riderId);
    // (5) the hand-overs' orders, in id order (no "OPEN day" check: a carried order is received on any later day, PKQ-43).
    const orderIds = [...new Set(heads.map(h => h.order_id))].sort();
    await client.query({ name: 'pos4-lock-receipt-orders', text: 'SELECT id FROM pos_order WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', values: [orderIds] });
    for (const orderId of orderIds) markRecordLocked(client, 'POS_ORDER', orderId);
    // (6) the hand-overs, in id order: this rider, OUT.
    const handovers = (await client.query<LockedHandover>({
      name: 'mahir113-lock-handovers',
      text: `SELECT h.id, h.rider_id, h.order_id, h.status, h.paid_before, h.subtotal::text AS subtotal, h.delivery_charge::text AS delivery_charge,
                    h.tax_mode, h.tax_rate::text AS tax_rate, h.tax_label, h.digital_tax_rate::text AS digital_tax_rate, h.amount_due::text AS amount_due, h.digital_due::text AS digital_due,
                    o.order_number::text AS order_number, h.cancelled_total::text AS cancelled_total, h.discount_total::text AS discount_total
             FROM pos_rider_handover h JOIN pos_order o ON o.id = h.order_id WHERE h.id = ANY($1::uuid[]) ORDER BY h.id FOR UPDATE OF h`,
      values: [handoverIds],
    })).rows;
    const otherRider = handovers.filter(h => h.rider_id !== riderId).map(h => h.id);
    if (otherRider.length > 0) throw new AppError(409, 'HANDOVER_OTHER_RIDER', "An order is out with another rider", { handover_ids: otherRider });
    const notOut = handovers.filter(h => h.status !== 'OUT').map(h => h.id);
    if (notOut.length > 0) {
      throw new AppError(409, 'HANDOVER_NOT_OUT', 'An order was already received or put in Due orders', { handovers: (await readHandovers(client, notOut)).map(brief) });
    }
    // (7) the slips, in id order: this rider, change given and not back.
    const slips = (await client.query<LockedSlip>({
      name: 'pos4-lock-slips',
      text: `SELECT s.id, s.slip_number::int AS slip_number, s.rider_id, s.change_amount::text AS change_amount, s.change_settlement_id,
                    EXISTS (SELECT 1 FROM pos_rider_writeoff_line wl WHERE wl.slip_id = s.id) AS written_off
             FROM pos_rider_slip s WHERE s.id = ANY($1::uuid[]) ORDER BY s.id FOR UPDATE OF s`,
      values: [slipIds],
    })).rows;
    // POS-5 (6.9): change written off is no longer out (it is the rider's debt, PKQ-70).
    const notOutSlips = slips.filter(s => s.rider_id !== riderId || paisa(s.change_amount) === 0n || s.change_settlement_id !== null || s.written_off);
    if (notOutSlips.length > 0) {
      throw new AppError(409, 'CHANGE_NOT_OUT', 'This change is not out with this rider (already returned, none given, or another rider)', {
        slips: notOutSlips.map(s => ({ slip_id: s.id, slip_number: s.slip_number, change_amount: s.change_amount, returned: s.change_settlement_id !== null })),
      });
    }
    // (8) the methods (no lock): the branch's CASH by default; CASH / CARD / ONLINE only; a reference where required.
    const { methods, settings } = await readBillContext(client, auth.branchId);
    const cashMethod = [...methods.values()].find(m => m.kind === 'CASH' && m.active) ?? [...methods.values()].find(m => m.kind === 'CASH');
    const byId = new Map(handovers.map(h => [h.id, h]));
    const issues: ReturnType<typeof issue>[] = [];
    const planned = new Map<string, { method: MethodRow; reference: string | null }>();
    input.handovers.forEach((row, index) => {
      const handover = byId.get(row.handover_id)!;
      const path = (field: string) => ['handovers', index, field];
      if (handover.paid_before) {
        if (row.method_id !== undefined) issues.push(issue(path('method_id'), 'an order paid before hand-over takes no method'));
        if ((row.reference ?? null) !== null) issues.push(issue(path('reference'), 'an order paid before hand-over takes no reference'));
        return;
      }
      const method = row.method_id === undefined ? cashMethod : methods.get(row.method_id);
      if (!method) {
        issues.push(issue(path('method_id'), row.method_id === undefined ? 'the branch has no cash method' : 'unknown payment method'));
        return;
      }
      if (method.kind === 'CREDIT') issues.push(issue(path('method_id'), 'a rider receipt is paid in cash, card, online or bank, not on credit'));
      const reference = row.reference ?? null;
      if (method.kind === 'CASH' && reference !== null) issues.push(issue(path('reference'), 'only a card, online or bank part has a reference'));
      planned.set(handover.id, { method, reference });
    });
    if (issues.length > 0) throw new z.ZodError(issues);
    const inactive = [...new Set([...planned.values()].filter(p => !p.method.active).map(p => p.method.id))];
    if (inactive.length > 0) throw new AppError(409, 'PAYMENT_METHOD_INACTIVE', 'A payment method of this receipt is switched off', { method_ids: inactive });
    const noReference = handovers.find(h => planned.has(h.id) && planned.get(h.id)!.method.reference_required && planned.get(h.id)!.reference === null);
    if (noReference) {
      throw new AppError(409, 'REFERENCE_REQUIRED', `${planned.get(noReference.id)!.method.name} needs a reference`, { handover_id: noReference.id });
    }
    // Mahir 11.3: each order at the total of its method's group; the locked OUT rows keep the rates and groups as on the slip.
    const groupOf = (h: LockedHandover): TaxGroup => (h.digital_due !== null && planned.get(h.id)?.method.tax_group === 'DIGITAL' ? 'DIGITAL' : 'CASH');
    const received = (h: LockedHandover): string => (groupOf(h) === 'DIGITAL' ? h.digital_due! : h.amount_due);
    const ordersTotal = handovers.reduce((sum, h) => sum + paisa(received(h)), 0n);
    const changeTotal = slips.reduce((sum, s) => sum + paisa(s.change_amount), 0n);
    if (ordersTotal + changeTotal !== paisa(input.expected_total)) {
      throw new AppError(409, 'RIDER_TOTAL_CHANGED', "What the rider owes changed; check the list again", {
        outstanding: await readOutstanding(client, auth.branchId, riderId),
      });
    }
    const cashParts = handovers.filter(h => planned.get(h.id)?.method.kind === 'CASH').reduce((sum, h) => sum + paisa(received(h)), 0n);
    // (9) the receipt (RIDER_RECEIPT before BILL), then per hand-over (order id order) its bill and SETTLED; per slip the change back.
    const receiptNumber = await drawDocNumber(client, auth.branchId, 'RIDER_RECEIPT');
    const receiptId = randomUUID();
    await client.query({
      name: 'pos4-insert-settlement',
      text: `INSERT INTO pos_rider_settlement (id, branch_id, receipt_number, rider_id, shift_id, received_by, orders_total, change_total, cash_total, note,
               request_key, request_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      values: [receiptId, auth.branchId, receiptNumber, riderId, shift.id, auth.userId, money(ordersTotal), money(changeTotal), money(cashParts + changeTotal),
        input.note ?? null, retry.key, retry.hash],
    });
    const byName = (await userName(client, auth.userId)) || null;
    const auditLines: Record<string, unknown>[] = [];
    for (const handover of [...handovers].sort((a, b) => (a.order_id < b.order_id ? -1 : a.order_id > b.order_id ? 1 : 0))) {
      let billNumber: number | null = null;
      const plan = planned.get(handover.id) ?? null;
      if (!handover.paid_before) {
        const amount = received(handover);
        const parts: PlannedPart[] = plan && paisa(amount) > 0n ? [{
          part_no: 1, method: plan.method, amount, tendered: plan.method.kind === 'CASH' ? amount : null,
          change_due: plan.method.kind === 'CASH' ? '0.00' : null, reference: plan.reference, customer_id: null,
        }] : [];
        const tax = taxRatesOf(handover);
        // POS-5 (2.2 notes): the bill from the hand-over's snapshot, with its cancelled value and discount.
        const figures = { subtotal: handover.subtotal!, delivery_charge: handover.delivery_charge!, discount_total: handover.discount_total,
          cancelled_total: handover.cancelled_total };
        const digital = groupOf(handover) === 'DIGITAL';
        const split = splitTax(taxBase(figures), tax, digital ? '0.00' : amount, digital ? amount : '0.00');
        if (!split) throw new Error(`Hand-over ${handover.id}: ${amount} is not a total of its slip`);
        const written = await writeBill(client, auth, {
          cashierId: auth.userId, shift, orderId: handover.order_id,
          bill: { figures: { ...figures, tax_amount: split.tax_amount, total: split.total }, split }, tax, settings, plan: parts, riderSettlementId: receiptId,
        });
        billNumber = written.bill_number;
      }
      // Review fix MINOR-2 (22): the resolve's `at` is the database's settled_at (clock_timestamp() of the guard), not the API's clock.
      const settledAt = (await client.query<{ settled_at: string }>({
        name: 'pos4-settle-handover',
        text: `UPDATE pos_rider_handover SET status = 'SETTLED', settlement_id = $2 WHERE id = $1 RETURNING ${ts('settled_at')} AS settled_at`,
        values: [handover.id, receiptId],
      })).rows[0]!.settled_at;
      // 9.1: resolves the "rider late" alert (written under the hand-over's lock: its order is locked).
      await appendOutboxEvent(client, {
        eventType: RIDER_OVERDUE_RESOLVED, branchId: auth.branchId, entityType: 'POS_RIDER_HANDOVER', entityId: handover.id, locationId: null,
        facts: riderOverdueResolvedFacts.parse({
          handover_id: handover.id, outcome: 'RECEIVED', by_name: byName, at: settledAt, counter_name: shift.counter_name,
        }),
        dedupeKey: `${RIDER_OVERDUE_RESOLVED}:${handover.id}`, actorId: auth.userId,
      });
      auditLines.push({
        handover_id: handover.id, order_id: handover.order_id, order_number: Number(handover.order_number), paid_before: handover.paid_before,
        amount: handover.amount_due, received: received(handover), bill_number: billNumber, method_id: plan?.method.id ?? null, method_name: plan?.method.name ?? null,
        method_kind: plan?.method.kind ?? null, reference: plan?.reference ?? null,
      });
    }
    for (const slip of slips) {
      await client.query({ name: 'pos4-return-change', text: 'UPDATE pos_rider_slip SET change_settlement_id = $2 WHERE id = $1', values: [slip.id, receiptId] });
      await client.query({
        name: 'pos4-insert-change-back',
        text: `INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, rider_slip_id, rider_settlement_id, created_by)
               VALUES ($1, $2, $3, 'RIDER_CHANGE_BACK', $4, $5, $6, $7)`,
        values: [randomUUID(), auth.branchId, shift.id, slip.change_amount, slip.id, receiptId, auth.userId],
      });
    }
    await appendMoneyAudit(client, auth, {
      entityType: 'RIDER_RECEIPT', entityId: receiptId, action: 'RECEIVE', before: null,
      after: {
        receipt_number: receiptNumber, rider_id: riderId, shift_id: shift.id, lines: auditLines,
        change_slips: slips.map(s => ({ slip_id: s.id, slip_number: s.slip_number, amount: s.change_amount })),
        orders_total: money(ordersTotal), change_total: money(changeTotal), cash_total: money(cashParts + changeTotal), note: input.note ?? null,
      },
    });
    // (10) LAST: the orders' POS_ORDER rows and the rider's POS_RIDER row.
    const rows: PosOrderRow[] = [];
    for (const orderId of orderIds) rows.push(await readOrderRow(client, orderId));
    const riderRow = (await readRiderRow(client, auth.branchId, riderId))!;
    const versions = await appendPosChanges(client, auth.branchId, {
      orders: rows.map(row => ({ id: row.id, fields: posOrderFields(row) })), tickets: [],
      riders: [{ id: riderId, fields: posRiderFields(riderRow) }],
    });
    return answerOf(client, auth, receiptId, versions, false);
  }));
}
