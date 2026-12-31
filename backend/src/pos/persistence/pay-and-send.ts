import type { Pool, PoolClient } from 'pg';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { likePattern, toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { money } from '../domain/bill-math.js';
import { kdsTicketFields, posOrderFields } from '../domain/order-live.js';
import type { CreateOrderInput } from '../domain/order-schemas.js';
import { assertMarketDeliveryPlan, type OrderType, type PosOrder, type PosOrderRow } from '../domain/order-types.js';
import type { PaymentInput, UnpaidQuery } from '../domain/pay-schemas.js';
import type { Bill, CreditRequest, Receipt } from '../domain/pay-types.js';
import {
  checkBill, lockCustomer, lockOwnOpenShift, overBy, readBillContext, validatePlan, writeBill,
  type BillContext, type PlannedPart, type ShiftRow, type WrittenBill,
} from './bill-write.js';
import { readCreditRequest } from './credit-request-sql.js';
import { cancelPaidOtherwise, lockPendingRequest, writeCreditRequest } from './credit-request-store.js';
import { assertCustomerMayTakeCredit, customerBlacklisted, customerNotFound, readCustomerRow } from './customer-store.js';
import { appendMoneyAudit } from './money-audit.js';
import { currentMenuVersion } from './menu-version.js';
import { publishOrderRow } from './order-publish.js';
import { readOrderFigures, readOrderMoney } from './pos5-sql.js';
import { approvalPending, orderCancelled, orderWrittenOff } from './pos5-common.js';
import { mapDeliveryAreaRace } from './pg-pos-order-repository.js';
import { ORDER_ROW_FROM, ORDER_ROW_SELECT, readOrder, readOrderRow, toOrderRow, type OrderRowDb } from './order-sql.js';
import { claimRetryIdentity, createOrderInTransaction, findRetryIdentity, withVersions, type RetryIdentity } from './order-write.js';
import { billReceipt, readBill, readBillOfOrder, unpaidReceipt } from './receipt-sql.js';

/**
 * Pay & Send and pay later (docs/engineering/pos-3-contract.md 2.4, 6.4 – 6.6,
 * 7): one transaction each; the order, the payment (or the credit request)
 * and the live rows LAST, published at COMMIT. Bills and receipts (6.6).
 */
type Db = Pick<PoolClient, 'query'>;
const RAISED = 'P0001';

const billNotFound = () => new AppError(404, 'POS_BILL_NOT_FOUND', 'Bill not found');
const orderNotFound = () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');

/**
 * A lost race between the service's reads and the insert (7.1 [technical]):
 * a method switched off, the tax setting changed, the shift closed by a
 * Manager -> the clean 409; anything else stays a 500.
 */
async function mapPaymentRace<T>(pool: Pool, branchId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = typeof error === 'object' && error !== null && 'code' in error && error.code === RAISED && 'message' in error ? String(error.message) : null;
    if (message === null) throw error;
    if (/uses an active payment method/.test(message)) {
      throw new AppError(409, 'PAYMENT_METHOD_INACTIVE', 'A payment method of this payment was switched off', { method_ids: [] });
    }
    if (/takes the tax setting of the moment/.test(message)) {
      const context = await readBillContext(pool, branchId);
      throw new AppError(409, 'BILL_TOTAL_CHANGED', 'The bill settings changed; check the new total', { bill_settings: context.settings });
    }
    if (/is paid only in an open shift|go only into an open shift/.test(message)) {
      throw new AppError(409, 'NO_OPEN_SHIFT', 'Your shift was closed; open your shift to take payments');
    }
    // POS-4 (2.2 notes): a hand-over committed between the service's check and the bill.
    if (/out with a rider/.test(message)) {
      throw new AppError(409, 'ORDER_WITH_RIDER', 'This order is out with a rider: it is paid when his money is received', {});
    }
    throw error;
  }
}

type Settled = { kind: 'PAID'; bill: WrittenBill } | { kind: 'REQUEST'; request: CreditRequest };

/** Steps (5) – (7) of 2.4 for an order the caller has locked (or just created). */
async function settle(client: Db, auth: AuthContext, input: {
  shift: ShiftRow; orderId: string; itemsTotal: string; deliveryCharge: string; payment: PaymentInput; context: BillContext; plan: PlannedPart[];
  pending: { id: string; request_number: number } | null; cancelled: string; discount: string;
}): Promise<Settled> {
  // POS-5 (5.1): the value cancelled before payment and the discount, read after the order lock.
  const figures = checkBill(input.itemsTotal, input.payment, input.plan, input.context.settings, input.deliveryCharge, input.cancelled, input.discount);
  const credit = input.plan.find(part => part.method.kind === 'CREDIT');
  if (credit) {
    const customer = await lockCustomer(client, auth.branchId, credit.customer_id!);
    if (!customer) throw customerNotFound();
    await assertCustomerMayTakeCredit(client, auth.branchId, customer, `${customer.name} is not allowed credit`);
    const over = overBy(customer, credit.amount);
    if (over > 0n) {
      if (input.payment.credit_over_limit === 'REQUEST_APPROVAL') {
        if (input.pending) {
          throw new AppError(409, 'CREDIT_APPROVAL_PENDING', 'A credit approval of this order is already waiting', {
            credit_request: await readCreditRequest(client, auth.branchId, input.pending.id),
          });
        }
        const request = await writeCreditRequest(client, auth, {
          shift: input.shift, orderId: input.orderId, customer, plan: input.plan, figures, note: input.payment.credit_note ?? null,
        });
        return { kind: 'REQUEST', request };
      }
      throw new AppError(409, 'CREDIT_LIMIT_EXCEEDED', `Over ${customer.name}'s credit limit by Rs ${money(over)}`, {
        customer: await readCustomerRow(client, auth.branchId, customer.id), credit_amount: credit.amount, over_by: money(over),
        can_request_approval: hasPermission(auth, 'pos.payment.credit'),
      });
    }
  }
  if (input.pending) await cancelPaidOtherwise(client, auth, input.pending);
  const bill = await writeBill(client, auth, {
    cashierId: auth.userId, shift: input.shift, orderId: input.orderId, figures, tax: input.context.settings.tax, plan: input.plan,
  });
  return { kind: 'PAID', bill };
}

export interface PayAndSendAnswer {
  order: PosOrder; bill: Bill | null; receipt: Receipt | null; credit_request?: CreditRequest; menuVersion: string; replay: boolean;
}

const billSummary = (bill: Bill | null) => (bill ? { id: bill.id, bill_number: bill.bill_number, total: bill.total, paid_at: bill.paid_at } : null);

async function payAndSendReplay(client: Db, auth: AuthContext, orderId: string): Promise<PayAndSendAnswer> {
  const order = await readOrder(client, auth.branchId, orderId);
  if (!order) throw orderNotFound();
  const bill = await readBillOfOrder(client, orderId);
  const menuVersion = await currentMenuVersion(client, auth.branchId);
  if (bill) return { order, bill, receipt: await billReceipt(client, bill, { duplicate: false }), menuVersion, replay: true };
  return { order, bill: null, receipt: null, ...(order.credit_request ? { credit_request: order.credit_request } : {}), menuVersion, replay: true };
}

/** 7.1: retry identity -> own shift -> context and plan -> createOrderInTransaction (unchanged) -> bill or request -> live LAST. */
/** Mahir 1.8 (B-6): the stored answer of this key and hash, read-only, or null (another hash: 409 IDEMPOTENCY_CONFLICT). */
export async function findPayAndSendReplay(pool: Pool, auth: AuthContext, retry: RetryIdentity): Promise<PayAndSendAnswer | null> {
  return withRetriedTransaction(pool, async client => {
    const stored = await findRetryIdentity(client, auth, retry);
    return stored ? payAndSendReplay(client, auth, stored) : null;
  });
}

/** `approvedBy`: Mahir 1.8, the approver of a Cashier's order discount, checked by Identity before this transaction. */
export async function payAndSend(pool: Pool, auth: AuthContext, body: { order: CreateOrderInput; payment: PaymentInput }, retry: RetryIdentity,
  mapMenuRace: <T>(work: () => Promise<T>) => Promise<T>, approvedBy: string | null = null): Promise<PayAndSendAnswer> {
  return mapPaymentRace(pool, auth.branchId, () => mapDeliveryAreaRace(pool, auth.branchId, body.order.delivery_area_id, () => mapMenuRace(() => withRetriedTransaction(pool, async client => {
    const stored = await claimRetryIdentity(client, auth, retry);
    if (stored) return payAndSendReplay(client, auth, stored);
    const shift = await lockOwnOpenShift(client, auth);
    if (shift.pos_counter_id !== body.order.pos_counter_id) {
      throw new AppError(409, 'SHIFT_COUNTER_MISMATCH', `Your shift is open at ${shift.counter_name}; send the order from that counter`, {
        shift_counter_id: shift.pos_counter_id,
      });
    }
    const context = await readBillContext(client, auth.branchId);
    const plan = validatePlan(body.payment, context, auth);
    // Mahir 1.3 (7.1, PKQ-104): a Market Delivery bill is one CREDIT part for the order's own customer; before the order insert.
    assertMarketDeliveryPlan(body.order, plan);
    // Mahir 1.11 (D-4): the order is paid in this request (a blacklisted customer's DELIVERY is sent only this way).
    const created = await createOrderInTransaction(client, { body: body.order, retry, approvedBy, paysNow: true }, auth);
    // POS-4 (5.1): the bill takes the order's charge (the area's, or the cart's change, written right after the order insert);
    // POS-5 (5.2): and the order discount given with it.
    const money = await readOrderMoney(client, created.order.id);
    const settled = await settle(client, auth, {
      shift, orderId: created.order.id, itemsTotal: created.order.items_total, deliveryCharge: money.delivery, payment: body.payment,
      context, plan, pending: null, cancelled: money.cancelled, discount: money.discount,
    });
    // Mahir 1.11 (D-4): a credit request (another customer's credit over his limit) leaves the order unpaid: a blacklisted
    // customer's DELIVERY is then refused here, before the deferred check would refuse the COMMIT.
    if (settled.kind === 'REQUEST' && body.order.order_type === 'DELIVERY' && body.order.customer_id !== undefined) {
      const owner = (await lockCustomer(client, auth.branchId, body.order.customer_id))!;
      if (owner.blacklisted) throw customerBlacklisted(owner, 'PAY_FIRST');
    }
    const paymentState = settled.kind === 'PAID' ? 'PAID' as const : 'APPROVAL_PENDING' as const;
    const row: PosOrderRow = { ...created.live.order, payment_state: paymentState };
    // LAST: the POS_ORDER row (with the payment state) and the new tickets (7.2: the kitchen sees them only at COMMIT).
    const versions = await appendPosChanges(client, auth.branchId, {
      orders: [{ id: row.id, fields: posOrderFields(row) }],
      tickets: created.live.tickets.map(card => ({ id: card.id, fields: kdsTicketFields(card) })),
    });
    const answer = withVersions({ ...created, live: { ...created.live, order: row } }, versions);
    if (settled.kind === 'PAID') {
      const bill = (await readBill(client, auth.branchId, settled.bill.id))!;
      return {
        // POS-5 (6.2): the figures of the paid order are its bill's (refundable included), read after the bill.
        order: { ...answer.order, payment_state: paymentState, bill: billSummary(bill), credit_request: null, figures: await readOrderFigures(client, created.order.id) },
        bill, receipt: await billReceipt(client, bill, { duplicate: false }), menuVersion: answer.menuVersion, replay: false,
      };
    }
    return {
      order: { ...answer.order, payment_state: paymentState, bill: null, credit_request: settled.request },
      bill: null, receipt: null, credit_request: settled.request, menuVersion: answer.menuVersion, replay: false,
    };
  }))));
}

export type PayLaterAnswer =
  | { status: 201; bill: Bill; receipt: Receipt; order: PosOrderRow; replay: boolean }
  | { status: 202; credit_request: CreditRequest; order: PosOrderRow; replay: boolean };

/** 2.4 "Pay later": retry identity -> shift -> order -> its pending request -> bill or request -> retry row -> live. */
export async function payLater(pool: Pool, auth: AuthContext, orderId: string, payment: PaymentInput, retry: RetryIdentity): Promise<PayLaterAnswer> {
  return mapPaymentRace(pool, auth.branchId, () => withRetriedTransaction(pool, async client => {
    await client.query({
      name: 'pos3-payment-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      values: [`pos-payment:${auth.branchId}:${auth.userId}:${retry.key}`],
    });
    const stored = (await client.query<{ request_hash: string; order_id: string; bill_id: string | null; credit_request_id: string | null }>({
      name: 'pos3-payment-request-read',
      text: 'SELECT request_hash, order_id, bill_id, credit_request_id FROM pos_payment_request WHERE branch_id = $1 AND actor_id = $2 AND request_key = $3',
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (stored) {
      assertSameRequest(stored.request_hash, retry.hash);
      const row = await readOrderRow(client, stored.order_id);
      if (stored.bill_id) {
        const bill = (await readBill(client, auth.branchId, stored.bill_id))!;
        return { status: 201, bill, receipt: await billReceipt(client, bill, { duplicate: false }), order: row, replay: true };
      }
      // Review MINOR-5: the request in its CURRENT state.
      return { status: 202, credit_request: (await readCreditRequest(client, auth.branchId, stored.credit_request_id!))!, order: row, replay: true };
    }
    // Another branch's (or an unknown) order is "not found" before any state answer (6.1); no lock yet (2.4 order: shift first).
    const known = (await client.query({ name: 'pos3-order-known', text: 'SELECT 1 FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, auth.branchId] })).rowCount;
    if (!known) throw orderNotFound();
    const shift = await lockOwnOpenShift(client, auth);
    const order = (await client.query<{
      items_total: string; paid: boolean; day_status: string; business_date: string; order_type: OrderType; customer_id: string | null; is_due: boolean;
    }>({
      name: 'mahir13-lock-order-to-pay',
      text: `SELECT o.items_total::text AS items_total, o.paid_at IS NOT NULL AS paid, d.status AS day_status,
                    to_char(d.business_date, 'YYYY-MM-DD') AS business_date, o.order_type, o.customer_id, pos_order_is_due(o.id) AS is_due
             FROM pos_order o JOIN pos_business_day d ON d.id = o.business_day_id WHERE o.id = $1 AND o.branch_id = $2 FOR UPDATE OF o`,
      values: [orderId, auth.branchId],
    })).rows[0];
    if (!order) throw orderNotFound();
    markRecordLocked(client, 'POS_ORDER', orderId);
    if (order.paid) throw new AppError(409, 'ORDER_ALREADY_PAID', 'This order is already paid', { bill: await readBillOfOrder(client, orderId) });
    // POS-5 (2.4): a waiting approval request, a whole cancellation or a write-off refuse the payment.
    const pos5 = (await client.query<{ approval_id: string | null; cancelled: boolean; written_off: boolean }>({
      name: 'pos5-pay-order-state',
      text: `SELECT (SELECT a.id FROM pos_approval_request a WHERE a.order_id = $1 AND a.status = 'PENDING') AS approval_id,
                    EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = $1 AND c.scope = 'ORDER') AS cancelled,
                    EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = $1 AND h.status = 'WRITTEN_OFF') AS written_off`,
      values: [orderId],
    })).rows[0]!;
    if (pos5.approval_id) throw await approvalPending(client, pos5.approval_id);
    if (pos5.cancelled) throw orderCancelled();
    if (pos5.written_off) throw orderWrittenOff();
    // POS-4 (2.4, 6.4): an order OUT with a rider is paid only by his rider receipt (also after its day is closed).
    const out = (await client.query<{ id: string; rider_name: string }>({
      name: 'pos4-order-out-handover',
      text: `SELECT h.id, r.name AS rider_name FROM pos_rider_handover h JOIN pos_rider r ON r.id = h.rider_id WHERE h.order_id = $1 AND h.status = 'OUT'`,
      values: [orderId],
    })).rows[0];
    if (out) {
      throw new AppError(409, 'ORDER_WITH_RIDER', `This order is out with ${out.rider_name}: it is paid when his money is received`, {
        rider_name: out.rider_name, handover_id: out.id,
      });
    }
    // UI Counter 7 (PKQ-378): a Due order is paid any day, into the shift of today.
    if (order.day_status !== 'OPEN' && !order.is_due) {
      throw new AppError(409, 'ORDER_DAY_CLOSED', 'This order belongs to a business day that is closed; it cannot be paid here', {
        business_date: order.business_date,
      });
    }
    const pending = await lockPendingRequest(client, orderId);
    const context = await readBillContext(client, auth.branchId);
    const plan = validatePlan(payment, context, auth);
    // Mahir 1.3 (6.2, Q-1 default): a Market Delivery order is paid on its customer's credit only, also after a rejected approval.
    assertMarketDeliveryPlan(order, plan);
    const money = await readOrderMoney(client, orderId);
    const settled = await settle(client, auth, {
      shift, orderId, itemsTotal: order.items_total, deliveryCharge: money.delivery, payment, context, plan, pending, cancelled: money.cancelled, discount: money.discount,
    });
    await client.query({
      name: 'pos3-insert-payment-request',
      text: `INSERT INTO pos_payment_request (branch_id, actor_id, request_key, request_hash, order_id, bill_id, credit_request_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      values: [auth.branchId, auth.userId, retry.key, retry.hash, orderId, settled.kind === 'PAID' ? settled.bill.id : null,
        settled.kind === 'REQUEST' ? settled.request.id : null],
    });
    const row = await publishOrderRow(client, auth.branchId, orderId);
    if (settled.kind === 'REQUEST') return { status: 202, credit_request: settled.request, order: row, replay: false };
    const bill = (await readBill(client, auth.branchId, settled.bill.id))!;
    return { status: 201, bill, receipt: await billReceipt(client, bill, { duplicate: false }), order: row, replay: false };
  }));
}

/* ---------- bills (6.6) ---------- */

export async function orderBill(pool: Pool, auth: AuthContext, orderId: string): Promise<{ bill: Bill | null; receipt: Receipt }> {
  const db = readerFor(pool);
  const exists = (await db.query({ name: 'pos3-order-exists', text: 'SELECT 1 FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, auth.branchId] })).rowCount;
  if (!exists) throw orderNotFound();
  const bill = await readBillOfOrder(db, orderId);
  if (bill) return { bill, receipt: await billReceipt(db, bill, { duplicate: false }) };
  return { bill: null, receipt: await unpaidReceipt(db, orderId) };
}

export async function getBill(pool: Pool, auth: AuthContext, id: string): Promise<{ bill: Bill; receipt: Receipt }> {
  const db = readerFor(pool);
  const bill = await readBill(db, auth.branchId, id);
  if (!bill) throw billNotFound();
  return { bill, receipt: await billReceipt(db, bill, { duplicate: false }) };
}

/** Reprint (R-46): reprint_count + 1 under the bill's lock, audited; the receipt says "DUPLICATE (n)". */
export async function reprintBill(pool: Pool, auth: AuthContext, id: string): Promise<{ bill: Bill; receipt: Receipt }> {
  return withRetriedTransaction(pool, async client => {
    const locked = (await client.query<{ reprint_count: number }>({
      name: 'pos3-lock-bill', text: 'SELECT reprint_count FROM pos_bill WHERE id = $1 AND branch_id = $2 FOR UPDATE', values: [id, auth.branchId],
    })).rows[0];
    if (!locked) throw billNotFound();
    const next = (await client.query<{ reprint_count: number }>({
      name: 'pos3-reprint', text: 'UPDATE pos_bill SET reprint_count = reprint_count + 1 WHERE id = $1 RETURNING reprint_count', values: [id],
    })).rows[0]!.reprint_count;
    await appendMoneyAudit(client, auth, { entityType: 'BILL', entityId: id, action: 'REPRINT', before: { reprint_count: locked.reprint_count }, after: { reprint_no: next } });
    const bill = (await readBill(client, auth.branchId, id))!;
    return { bill, receipt: await billReceipt(client, bill, { duplicate: true }) };
  });
}

/**
 * Unpaid orders (6.6): oldest first; default day: the OPEN day, else the
 * newest. POS-4 (6.4): WITH_RIDER rows are included, and the OPEN day's list
 * also holds orders carried OUT with a rider from closed days (PKQ-43).
 */
export async function unpaidOrders(pool: Pool, auth: AuthContext, query: UnpaidQuery): Promise<Page<PosOrderRow>> {
  const db = readerFor(pool);
  const day = (await db.query<{ id: string; open: boolean }>({
    name: 'pos4-unpaid-day',
    text: `SELECT id, status = 'OPEN' AS open FROM pos_business_day WHERE branch_id = $1 AND ($2::uuid IS NULL OR id = $2)
           ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1`,
    values: [auth.branchId, query.day_id ?? null],
  })).rows[0];
  if (!day) return { rows: [], next_cursor: null };
  const dayId = day.id;
  const search = query.search ?? null;
  const number = search !== null && /^[0-9]{1,15}$/.test(search) ? Number(search) : null;
  const cursor = query.cursor ?? null;
  const rows = (await db.query<OrderRowDb & { sort_text: string }>({
    name: 'pos5-unpaid-orders',
    text: `${ORDER_ROW_SELECT}, o.created_at::text AS sort_text ${ORDER_ROW_FROM}
           WHERE o.branch_id = $1 AND (o.business_day_id = $2 OR ($8::boolean AND rh.status = 'OUT')) AND o.paid_at IS NULL
             AND rh.status IS DISTINCT FROM 'WRITTEN_OFF' AND NOT EXISTS (SELECT 1 FROM pos_cancellation cw WHERE cw.order_id = o.id AND cw.scope = 'ORDER')
             AND ($3::text IS NULL OR o.customer_name ILIKE $3 OR tb.name ILIKE $3 OR o.order_number = $4::bigint OR o.token_no = $4::bigint)
             AND ($5::timestamptz IS NULL OR (o.created_at, o.id) > ($5::timestamptz, $6::uuid))
           ORDER BY o.created_at, o.id LIMIT $7`,
    values: [auth.branchId, dayId, search === null ? null : likePattern(search), number, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1,
      day.open],
  })).rows;
  return toPage(rows, query.limit, row => [row.sort_text, row.id], toOrderRow);
}
