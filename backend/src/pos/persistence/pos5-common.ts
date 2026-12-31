import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { fieldOf, UNIQUE_VIOLATION } from '../../platform/pg-errors.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { readerFor } from '../../inventory/persistence/transaction.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import type { OrderType } from '../domain/order-types.js';
import { readCreditRequest } from './credit-request-sql.js';
import { publicRequest, readApprovalRequests, readDiscounts } from './pos5-sql.js';
import { readBillOfOrder } from './receipt-sql.js';
import { brief, readHandoversOfOrders } from './rider-sql.js';

/**
 * Shared steps of the POS-5 units of work (docs/engineering/pos-5-contract.md
 * 2.4, 8): the retry identity of the four POST routes (pos_action_request),
 * the order lock with its state, the OPEN day FOR SHARE, the common refusals
 * and mapPos5Race (2.2 notes: a guard message reaching the service is a race).
 */
export type Db = Pick<PoolClient, 'query'>;
export interface RetryKey { key: string; hash: string }
export type ActionKind = 'DISCOUNT' | 'CANCEL' | 'REFUND' | 'RIDER_WRITEOFF';
export interface StoredAction {
  discount_id: string | null; cancellation_id: string | null; refund_id: string | null; writeoff_id: string | null; approval_request_id: string | null;
}

/** (1) of 2.4: the advisory lock of (branch, user, key) and the stored result; another body -> 409 IDEMPOTENCY_CONFLICT. */
export async function claimActionRetry(client: Db, auth: AuthContext, retry: RetryKey): Promise<StoredAction | null> {
  await client.query({
    name: 'pos5-action-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [`pos-action:${auth.branchId}:${auth.userId}:${retry.key}`],
  });
  return findActionRetry(client, auth, retry);
}

/** Mahir 1.8 (B-6): the stored result of (branch, user, key), read-only (no lock); another body -> 409 IDEMPOTENCY_CONFLICT. */
export async function findActionRetry(client: Db, auth: AuthContext, retry: RetryKey): Promise<StoredAction | null> {
  const stored = (await client.query<StoredAction & { request_hash: string }>({
    name: 'pos5-action-read',
    text: `SELECT request_hash, discount_id, cancellation_id, refund_id, writeoff_id, approval_request_id FROM pos_action_request
           WHERE branch_id = $1 AND actor_id = $2 AND request_key = $3`,
    values: [auth.branchId, auth.userId, retry.key],
  })).rows[0];
  if (!stored) return null;
  assertSameRequest(stored.request_hash, retry.hash);
  return stored;
}

export async function insertActionRetry(client: Db, auth: AuthContext, retry: RetryKey, kind: ActionKind, result: Partial<StoredAction>): Promise<void> {
  await client.query({
    name: 'pos5-action-insert',
    text: `INSERT INTO pos_action_request (branch_id, actor_id, request_key, request_hash, kind, discount_id, cancellation_id, refund_id, writeoff_id,
             approval_request_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    values: [auth.branchId, auth.userId, retry.key, retry.hash, kind, result.discount_id ?? null, result.cancellation_id ?? null,
      result.refund_id ?? null, result.writeoff_id ?? null, result.approval_request_id ?? null],
  });
}

export const orderNotFound = () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
export const noOpenDay = () => new AppError(409, 'NO_OPEN_DAY', 'The business day is not started; start the day first');

/** The order of the branch (plain read, no lock), or 404. */
export async function orderOfBranch(client: Db, branchId: string, orderId: string): Promise<void> {
  const known = (await client.query({ name: 'pos5-order-known', text: 'SELECT 1 FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, branchId] })).rowCount;
  if (!known) throw orderNotFound();
}

interface SharedDay { id: string; business_date: string }
const lockOpenDayShared = async (client: Db, branchId: string): Promise<SharedDay | null> => (await client.query<SharedDay>({
  name: 'pos5-open-day-share',
  text: `SELECT id, to_char(business_date, 'YYYY-MM-DD') AS business_date FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN' FOR SHARE`,
  values: [branchId],
})).rows[0] ?? null;

/** The branch's OPEN business day, FOR SHARE (a request and a day close never pass each other, MINOR B), or 409 NO_OPEN_DAY. */
export async function shareOpenDay(client: Db, branchId: string): Promise<SharedDay> {
  const day = await lockOpenDayShared(client, branchId);
  if (!day) throw noOpenDay();
  return day;
}

/**
 * The same lock for a write that is also allowed while no day is open (a cancellation), or null. Taken BEFORE the rider
 * and the order (2.4) and before the write's time stamp: the close holds the day while it stamps closed_at, so the write
 * either commits before the close reads, or is stamped after closed_at (fix-cancel-at-day-close-contract.md). The second
 * look: after waiting for a close, the first statement cannot see a day started meanwhile.
 */
export async function shareOpenDayIfAny(client: Db, branchId: string): Promise<SharedDay | null> {
  return await lockOpenDayShared(client, branchId) ?? await lockOpenDayShared(client, branchId);
}

export interface LockedOrder {
  id: string; order_number: number; token_no: number | null; order_type: OrderType; business_day_id: string; kitchen_status: 'IN_KITCHEN' | 'READY' | 'DONE';
  paid: boolean; items_total: string; table_name: string | null; counter_name: string;
  cancelled_whole: boolean; handover: { id: string; status: string; rider_id: string; rider_name: string; paid_before: boolean } | null;
  pending_credit_id: string | null; pending_approval_id: string | null;
  /** UI Counter 7: waiting in Due orders. */
  is_due: boolean;
}

/** The order FOR UPDATE (marked locked for the live writer), then its state in a statement of its own (2.2 notes). */
export async function lockOrder(client: PoolClient, branchId: string, orderId: string): Promise<LockedOrder> {
  const found = (await client.query({ name: 'pos5-lock-order', text: 'SELECT id FROM pos_order WHERE id = $1 AND branch_id = $2 FOR UPDATE', values: [orderId, branchId] })).rowCount;
  if (!found) throw orderNotFound();
  markRecordLocked(client, 'POS_ORDER', orderId);
  return (await client.query<LockedOrder>({
    name: 'pos5-order-state',
    text: `SELECT o.id, o.order_number::int AS order_number, o.token_no, o.order_type, o.business_day_id, o.kitchen_status, o.paid_at IS NOT NULL AS paid,
                  o.items_total::text AS items_total, tb.name AS table_name, c.name AS counter_name,
                  EXISTS (SELECT 1 FROM pos_cancellation x WHERE x.order_id = o.id AND x.scope = 'ORDER') AS cancelled_whole,
                  (SELECT jsonb_build_object('id', h.id, 'status', h.status, 'rider_id', h.rider_id, 'rider_name', r.name, 'paid_before', h.paid_before)
                     FROM pos_rider_handover h JOIN pos_rider r ON r.id = h.rider_id WHERE h.order_id = o.id) AS handover,
                  (SELECT q.id FROM pos_credit_request q WHERE q.order_id = o.id AND q.status = 'PENDING') AS pending_credit_id,
                  (SELECT a.id FROM pos_approval_request a WHERE a.order_id = o.id AND a.status = 'PENDING') AS pending_approval_id,
                  pos_order_is_due(o.id) AS is_due
           FROM pos_order o JOIN pos_counter c ON c.id = o.pos_counter_id LEFT JOIN pos_table tb ON tb.id = o.pos_table_id WHERE o.id = $1`,
    values: [orderId],
  })).rows[0]!;
}

/** The rider of an order OUT with a rider, FOR UPDATE (lock order 2.4: rider before order), or null. Read without a lock first. */
export async function lockRiderOfOutOrder(client: PoolClient, orderId: string): Promise<string | null> {
  const riderId = (await client.query<{ rider_id: string }>({
    name: 'pos5-out-order-rider', text: `SELECT rider_id FROM pos_rider_handover WHERE order_id = $1 AND status = 'OUT'`, values: [orderId],
  })).rows[0]?.rider_id ?? null;
  if (riderId) {
    await client.query({ name: 'pos5-lock-rider', text: 'SELECT id FROM pos_rider WHERE id = $1 FOR UPDATE', values: [riderId] });
    markRecordLocked(client, 'POS_RIDER', riderId);
  }
  return riderId;
}

/**
 * The rider of an order out with one, then the order. An order that went with a rider between the two is asked again
 * from the start (a serialization failure for withRetriedTransaction): his live row needs his lock, taken before the order's.
 */
export async function lockRiderAndOrder(client: PoolClient, branchId: string, orderId: string): Promise<LockedOrder> {
  const riderId = await lockRiderOfOutOrder(client, orderId);
  const order = await lockOrder(client, branchId, orderId);
  if (order.handover?.status === 'OUT' && order.handover.rider_id !== riderId) {
    throw Object.assign(new Error('The order went with a rider meanwhile'), { code: '40001' });
  }
  return order;
}

/* ---------- refusals with their details (6.4 – 6.6) ---------- */

export async function orderAlreadyPaid(client: Db, orderId: string, message: string): Promise<AppError> {
  return new AppError(409, 'ORDER_ALREADY_PAID', message, { bill: await readBillOfOrder(client, orderId) });
}
export const orderCancelled = () => new AppError(409, 'ORDER_CANCELLED', 'This order is cancelled');
/** UI Counter 7 (D-8): the amount of an order in Due orders is fixed; only its payment, its whole cancellation and "take out of Due" go on. */
export const orderIsDue = () => new AppError(409, 'ORDER_IS_DUE', 'This order is in Due orders: take it out of Due first');
/**
 * The same refusal for a write that locks its orders by itself. Asked after the lock, in a statement of its own: the
 * locking statement still sees the orders as they were before it waited for the lock.
 */
export async function assertNotDue(client: Db, orderIds: readonly string[]): Promise<void> {
  const due = (await client.query({ name: 'uic7-any-due', text: 'SELECT 1 FROM unnest($1::uuid[]) AS x (id) WHERE pos_order_is_due(x.id) LIMIT 1', values: [orderIds] })).rowCount;
  if (due) throw orderIsDue();
}
export const orderWrittenOff = () => new AppError(409, 'ORDER_WRITTEN_OFF', 'This order was written off with its rider; it is not paid or changed');
export async function alreadyHandedOver(client: Db, orderId: string): Promise<AppError> {
  return new AppError(409, 'ALREADY_HANDED_OVER', 'This order was handed to a rider: the rider collects the amount on his slip', {
    handovers: (await readHandoversOfOrders(client, [orderId])).map(brief),
  });
}
export async function creditApprovalPending(client: Db, branchId: string, requestId: string): Promise<AppError> {
  return new AppError(409, 'CREDIT_APPROVAL_PENDING', 'A credit approval of this order is waiting', {
    credit_request: await readCreditRequest(client, branchId, requestId),
  });
}
export async function approvalPending(client: Db, requestId: string): Promise<AppError> {
  const request = (await readApprovalRequests(client, [requestId]))[0];
  return new AppError(409, 'APPROVAL_PENDING', 'A request of this order is waiting for approval', {
    approval_request: request ? publicRequest(request) : null,
  });
}

/** The ACTIVE discount of a target (a line, or the order), for 409 DISCOUNT_EXISTS / LINE_HAS_DISCOUNT. */
export async function activeDiscountOf(client: Db, orderId: string, lineId: string | null) {
  return (await readDiscounts(client, orderId)).find(d => d.status === 'ACTIVE' && d.line_id === lineId) ?? null;
}

/* ---------- mapPos5Race (2.2 notes [technical]) ---------- */

const RAISED = 'P0001';

export class StaleRace extends Error {
  constructor() { super('APPROVAL_STALE_RACE'); }
}

/**
 * The service checks every rule first under its locks; a trigger message
 * reaching here is a lost race -> its clean 409 (the figures read again where
 * the contract says so). A lost Idempotency-Key race -> one retry, which then
 * replays the stored row. Anything else stays a 500.
 */
export async function mapPos5Race<T>(pool: Pool, work: () => Promise<T>, context: { orderId?: string | undefined } = {}): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      const code = fieldOf(error, 'code');
      const db = readerFor(pool);
      if (code === UNIQUE_VIOLATION) {
        const constraint = fieldOf(error, 'constraint');
        if ((constraint === 'pos_action_request_pkey' || constraint === 'pos_rider_debt_payment_request_unique') && attempt === 0) continue;
        if ((constraint === 'pos_discount_one_per_order' || constraint === 'pos_discount_one_per_line') && context.orderId) {
          const discounts = (await readDiscounts(db, context.orderId)).filter(d => d.status === 'ACTIVE');
          throw new AppError(409, 'DISCOUNT_EXISTS', 'This order or line already has a discount', { discount: discounts.at(-1) ?? null });
        }
        if (constraint === 'pos_approval_request_one_pending' && context.orderId) {
          const pending = (await db.query<{ id: string }>({
            name: 'pos5-race-pending', text: `SELECT id FROM pos_approval_request WHERE order_id = $1 AND status = 'PENDING'`, values: [context.orderId],
          })).rows[0];
          throw pending ? await approvalPending(db, pending.id) : new AppError(409, 'APPROVAL_PENDING', 'A request of this order is waiting for approval', {});
        }
        if (constraint === 'pos_cancellation_one_whole') throw orderCancelled();
        throw error;
      }
      if (code !== RAISED) throw error;
      const message = fieldOf(error, 'message') ?? '';
      if (/The order changed since the request/.test(message)) throw new StaleRace();
      if (/cannot be more than the cash in the drawer/.test(message)) {
        const drawer = /\(([0-9.-]+)\)/.exec(message)?.[1] ?? null;
        throw new AppError(409, 'REFUND_EXCEEDS_DRAWER', 'The cash in the drawer changed; the refund is more than the drawer', { expected_cash: drawer });
      }
      if (/A refund is made in the OPEN business day|A rider write-off is made in the OPEN business day|A spare is kept only in the OPEN business day|An approval request is made only while the business day is OPEN/.test(message)) {
        throw noOpenDay();
      }
      if (/Only an OPEN spare is used/.test(message)) throw new AppError(409, 'SPARE_NOT_OPEN', 'This spare was used or wasted meanwhile', {});
      if (/A rider pays back at most what he owes/.test(message)) {
        const debt = /\(([0-9.-]+)\)/.exec(message)?.[1] ?? null;
        throw new AppError(409, 'DEBT_EXCEEDED', 'The rider owes less than this now', { debt });
      }
      if (/A request of this order is waiting for approval|An order is not paid while a request of it waits|An order with a request waiting for approval/.test(message)
          && context.orderId) {
        const pending = (await db.query<{ id: string }>({
          name: 'pos5-race-pending', text: `SELECT id FROM pos_approval_request WHERE order_id = $1 AND status = 'PENDING'`, values: [context.orderId],
        })).rows[0];
        if (pending) throw await approvalPending(db, pending.id);
      }
      if (/A paid bill never changes: a discount is given before payment/.test(message) && context.orderId) {
        throw await orderAlreadyPaid(db, context.orderId, 'This order was paid meanwhile; after payment use a refund');
      }
      if (/An order handed to a rider keeps the amount on his slip/.test(message) && context.orderId) throw await alreadyHandedOver(db, context.orderId);
      if (/A Ready is not taken back once its food became a spare or came from one/.test(message)) {
        throw new AppError(409, 'READY_TAKEBACK_SPARE_EXISTS', 'This Ready is not taken back: its food became a spare or came from one', { line_ids: [] });
      }
      throw error;
    }
  }
}
