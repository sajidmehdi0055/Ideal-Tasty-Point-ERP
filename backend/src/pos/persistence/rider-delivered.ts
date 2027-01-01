import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { assertSameRequest, IDEMPOTENCY_CONFLICT_MESSAGE } from '../../platform/idempotency/idempotency.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { posOrderFields } from '../domain/order-live.js';
import { posRiderFields } from '../domain/rider-live.js';
import type { RiderHandover } from '../domain/rider-types.js';
import { appendMoneyAudit } from './money-audit.js';
import { readOrderRow } from './order-sql.js';
import { brief, readHandovers, readRiderRow } from './rider-sql.js';
import { ts } from './sql-time.js';

export interface DeliveredAnswer { handover: RiderHandover; replay: boolean }

const notFound = () => new AppError(404, 'RIDER_HANDOVER_NOT_FOUND', 'Hand-over not found');

/**
 * Mahir parity 2.8, "Delivered" (docs/engineering/mahir-2-order-lists-contract.md 5, owner answer 4): records when
 * the rider delivered one hand-over and who marked it. Only while the hand-over is OUT and the rider not back (not received,
 * written off or cancelled; UI Counter 8 R-7); once. Changes no money, no status, no bill: the rider still owes the same until his receipt.
 * Idempotency-Key per user and branch (stored on the hand-over). Lock order as the rider receipt (POS-4 2.4):
 * rider -> order -> hand-over. Audit ORDER / DELIVERED; the order's POS_ORDER and the rider's POS_RIDER live rows
 * are re-published (their fields are unchanged; the new live_version tells the screens to read again).
 */
export async function markDelivered(pool: Pool, auth: AuthContext, handoverId: string, retry: { key: string; hash: string }): Promise<DeliveredAnswer> {
  return withRetriedTransaction(pool, async client => {
    // (1) the retry identity: one key of this user, any hand-over.
    await client.query({
      name: 'mahir28-delivered-key-lock', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      values: [`pos-rider-delivered:${auth.branchId}:${auth.userId}:${retry.key}`],
    });
    const stored = (await client.query<{ id: string; delivered_request_hash: string }>({
      name: 'mahir28-delivered-stored',
      text: `SELECT id, delivered_request_hash FROM pos_rider_handover WHERE branch_id = $1 AND delivered_by = $2 AND delivered_request_key = $3`,
      values: [auth.branchId, auth.userId, retry.key],
    })).rows[0];
    if (stored) {
      if (stored.id !== handoverId) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', IDEMPOTENCY_CONFLICT_MESSAGE);
      assertSameRequest(stored.delivered_request_hash, retry.hash);
      return { handover: (await readHandovers(client, [handoverId]))[0]!, replay: true };
    }
    // (2) the hand-over of the branch (plain read), then its rider and order locked, then the hand-over.
    const head = (await client.query<{ rider_id: string; order_id: string }>({
      name: 'mahir28-delivered-head', text: 'SELECT rider_id, order_id FROM pos_rider_handover WHERE id = $1 AND branch_id = $2',
      values: [handoverId, auth.branchId],
    })).rows[0];
    if (!head) throw notFound();
    await client.query({ name: 'mahir28-lock-rider', text: 'SELECT id FROM pos_rider WHERE id = $1 FOR UPDATE', values: [head.rider_id] });
    markRecordLocked(client, 'POS_RIDER', head.rider_id);
    await client.query({ name: 'mahir28-lock-order', text: 'SELECT id FROM pos_order WHERE id = $1 FOR UPDATE', values: [head.order_id] });
    markRecordLocked(client, 'POS_ORDER', head.order_id);
    const locked = (await client.query<{ status: string; returned: boolean; delivered: boolean }>({
      name: 'uic8-lock-handover',
      text: 'SELECT status, returned_at IS NOT NULL AS returned, delivered_at IS NOT NULL AS delivered FROM pos_rider_handover WHERE id = $1 FOR UPDATE',
      values: [handoverId],
    })).rows[0]!;
    if (locked.delivered) {
      throw new AppError(409, 'HANDOVER_ALREADY_DELIVERED', 'This order was already marked delivered',
        { handover: brief((await readHandovers(client, [handoverId]))[0]!) });
    }
    if (locked.status !== 'OUT' || locked.returned) {
      throw new AppError(409, 'HANDOVER_NOT_OUT', 'This order is no longer out with the rider (back, received, written off or cancelled)',
        { handovers: (await readHandovers(client, [handoverId])).map(brief) });
    }
    // (3) the mark (the guard stamps delivered_at and refuses anything else).
    const at = (await client.query<{ delivered_at: string }>({
      name: 'mahir28-mark-delivered',
      text: `UPDATE pos_rider_handover SET delivered_by = $2, delivered_request_key = $3, delivered_request_hash = $4 WHERE id = $1
             RETURNING ${ts('delivered_at')} AS delivered_at`,
      values: [handoverId, auth.userId, retry.key, retry.hash],
    })).rows[0]!.delivered_at;
    await appendMoneyAudit(client, auth, {
      entityType: 'ORDER', entityId: head.order_id, action: 'DELIVERED', before: null,
      after: { handover_id: handoverId, rider_id: head.rider_id, delivered_at: at },
    });
    // (4) LAST: the live rows (unchanged fields, new versions).
    const order = await readOrderRow(client, head.order_id);
    const rider = (await readRiderRow(client, auth.branchId, head.rider_id))!;
    await appendPosChanges(client, auth.branchId, {
      orders: [{ id: order.id, fields: posOrderFields(order) }], tickets: [], riders: [{ id: rider.id, fields: posRiderFields(rider) }],
    });
    return { handover: (await readHandovers(client, [handoverId]))[0]!, replay: false };
  });
}
