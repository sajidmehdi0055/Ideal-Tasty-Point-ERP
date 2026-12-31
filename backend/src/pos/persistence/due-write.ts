import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import type { PutInDueInput } from '../domain/due-orders.js';
import type { PosOrderRow } from '../domain/order-types.js';
import { publishCancellation, resolveRiderLate } from './cancel-write.js';
import { appendMoneyAudit } from './money-audit.js';
import { publishOrderRow } from './order-publish.js';
import { readOrderRow } from './order-sql.js';
import {
  approvalPending, creditApprovalPending, lockOrder, lockRiderOfOutOrder, mapPos5Race, orderAlreadyPaid, orderCancelled, orderOfBranch, orderWrittenOff,
  shareOpenDayIfAny, type LockedOrder,
} from './pos5-common.js';
import { readOrderFigures } from './pos5-sql.js';
import { ts } from './sql-time.js';

/**
 * UI Counter 7, the "Due" button (docs/engineering/ui-counter-7-due-order-contract.md): an unpaid order waits in Due orders
 * until it is paid by the existing payment routes. No money moves here. The amounts and times of the row are the
 * database guard's; an order out with a rider leaves his hand-over in the same insert. Lock order as a cancellation
 * (pos-5 2.4): the open day, the rider, the order. No Idempotency-Key: a repeat finds the state and writes nothing.
 */

/** Paid, cancelled whole or written off: neither into Due orders nor out of it. */
async function assertUnpaid(client: PoolClient, order: LockedOrder): Promise<void> {
  if (order.paid) throw await orderAlreadyPaid(client, order.id, 'This order is already paid');
  if (order.cancelled_whole) throw orderCancelled();
  if (order.handover?.status === 'WRITTEN_OFF') throw orderWrittenOff();
}

export async function putInDue(pool: Pool, auth: AuthContext, orderId: string, input: PutInDueInput): Promise<PosOrderRow> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    await orderOfBranch(client, auth.branchId, orderId);
    await shareOpenDayIfAny(client, auth.branchId);
    await lockRiderOfOutOrder(client, orderId);
    const order = await lockOrder(client, auth.branchId, orderId);
    await assertUnpaid(client, order);
    const now = await readOrderRow(client, orderId);
    if (order.is_due) return now;
    if (order.order_type === 'MARKET_DELIVERY') {
      throw new AppError(409, 'MARKET_DELIVERY_NOT_DUE', "A Market Delivery order is on its customer's account only");
    }
    if (order.pending_credit_id) throw await creditApprovalPending(client, auth.branchId, order.pending_credit_id);
    if (order.pending_approval_id) throw await approvalPending(client, order.pending_approval_id);
    const name = now.customer_name ?? input.customer_name ?? null;
    if (name === null) {
      throw new z.ZodError([{ code: 'custom', path: ['customer_name'], message: 'Write the name of the customer who owes this order', input: undefined }]);
    }
    if ((await readOrderFigures(client, orderId)).bill_total === '0.00') {
      throw new AppError(409, 'NOTHING_DUE', 'Nothing is to be paid for this order; receive its bill of Rs 0');
    }
    const id = randomUUID();
    const row = (await client.query<{ customer_name: string; customer_phone: string | null; amount_due: string; marked_at: string }>({
      name: 'uic7-insert-due',
      text: `INSERT INTO pos_order_due (id, branch_id, order_id, customer_name, customer_phone, marked_by) VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING customer_name, customer_phone, amount_due::text AS amount_due, ${ts('marked_at')} AS marked_at`,
      values: [id, auth.branchId, orderId, name, input.customer_phone ?? null, auth.userId],
    })).rows[0]!;
    const rider = order.handover?.status === 'OUT' ? order.handover : null;
    if (rider) await resolveRiderLate(client, auth, rider.id, 'DUE', row.marked_at);
    await appendMoneyAudit(client, auth, {
      entityType: 'DUE_ORDER', entityId: id, action: 'CREATE', before: null,
      after: { order_id: orderId, order_number: order.order_number, ...row, ...(rider ? { from_rider: { id: rider.rider_id, name: rider.rider_name } } : {}) },
    });
    // LAST: the order's live row, and the rider's when it left him.
    await publishCancellation(client, auth, orderId, { ticketIds: [], spareIds: [], riderId: rider?.rider_id ?? null });
    return readOrderRow(client, orderId);
  }), { orderId });
}

/** "Due se nikalein": only while the order's own business day is open (D-7); it does not go back to a rider. */
export async function takeOutOfDue(pool: Pool, auth: AuthContext, orderId: string): Promise<PosOrderRow> {
  return mapPos5Race(pool, () => withRetriedTransaction(pool, async client => {
    await orderOfBranch(client, auth.branchId, orderId);
    const day = await shareOpenDayIfAny(client, auth.branchId);
    const order = await lockOrder(client, auth.branchId, orderId);
    await assertUnpaid(client, order);
    if (!order.is_due) return readOrderRow(client, orderId);
    if (order.business_day_id !== day?.id) {
      throw new AppError(409, 'ORDER_DAY_CLOSED', 'The business day of this order is closed: it stays in Due orders until it is paid or cancelled');
    }
    const id = (await client.query<{ id: string }>({
      name: 'uic7-remove-due', text: 'UPDATE pos_order_due SET removed_by = $2 WHERE order_id = $1 AND removed_at IS NULL RETURNING id', values: [orderId, auth.userId],
    })).rows[0]!.id;
    await appendMoneyAudit(client, auth, {
      entityType: 'DUE_ORDER', entityId: id, action: 'UPDATE', before: { in_due: true }, after: { in_due: false, order_id: orderId, order_number: order.order_number },
    });
    return publishOrderRow(client, auth.branchId, orderId);
  }), { orderId });
}
