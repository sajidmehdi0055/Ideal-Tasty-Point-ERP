import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { isDeliveryLike, type OrderType, type PosOrderFull } from '../domain/order-types.js';
import type { ChargeChangeInput } from '../domain/rider-schemas.js';
import type { DeliveryChargeChange } from '../domain/rider-types.js';
import { paisa } from '../domain/schemas.js';
import { readCreditRequest } from './credit-request-sql.js';
import { appendMoneyAudit } from './money-audit.js';
import { publishOrderRow } from './order-publish.js';
import { readOrder } from './order-sql.js';
import { readBillOfOrder } from './receipt-sql.js';
import { brief, readHandoversOfOrders } from './rider-sql.js';
import { ts } from './sql-time.js';
import { newestUnpaidPrint } from './pos5-sql.js';
import { unpaidBillPrinted } from './discount-write.js';

/**
 * PKQ-41 (docs/engineering/pos-4-contract.md 5.6, 6.4.1): the cashier lowers
 * or removes the delivery charge of one unpaid delivery order, not handed
 * over, with a reason. Each change is an insert-only row; the order's charge
 * now is pos_order_delivery_charge(order).
 */
type Db = Pick<PoolClient, 'query'>;

/** The change row and its money audit (ORDER / DELIVERY_CHARGE), in the caller's transaction; the order is locked. */
export async function writeChargeChange(client: Db, auth: AuthContext, input: {
  orderId: string; orderNumber: number; area: { id: string; name: string }; areaCharge: string; oldCharge: string; newCharge: string; reason: string;
  /** POS-5 (6.16, re-check N-1): a decrease after an unpaid-bill print, confirmed. */
  printed?: { printed_at: string; total: string } | null;
}): Promise<DeliveryChargeChange> {
  const row = (await client.query<DeliveryChargeChange>({
    name: 'pos4-insert-charge-change',
    text: `WITH ins AS (
             INSERT INTO pos_delivery_charge_change (id, branch_id, order_id, old_charge, new_charge, reason, changed_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING change_no, old_charge, new_charge, reason, changed_by, changed_at)
           SELECT ins.change_no, ins.old_charge::text AS old_charge, ins.new_charge::text AS new_charge, ins.reason,
                  u.display_name AS changed_by_name, ${ts('ins.changed_at')} AS changed_at
           FROM ins JOIN app_user u ON u.id = ins.changed_by`,
    values: [randomUUID(), auth.branchId, input.orderId, input.oldCharge, input.newCharge, input.reason, auth.userId],
  })).rows[0]!;
  await appendMoneyAudit(client, auth, {
    entityType: 'ORDER', entityId: input.orderId, action: 'DELIVERY_CHARGE', before: { delivery_charge: input.oldCharge },
    after: {
      order_number: input.orderNumber, area: input.area, old_charge: input.oldCharge, new_charge: input.newCharge,
      area_delivery_charge: input.areaCharge, reason: input.reason, change_no: row.change_no,
      ...(input.printed ? { unpaid_bill_printed: input.printed, printed_bill_ack: true } : {}),
    },
  });
  return row;
}

/** The order's charge now (2.2 notes: read AFTER the order is locked, in its own statement). */
export async function chargeNow(client: Db, orderId: string): Promise<string> {
  return (await client.query<{ charge: string }>({
    name: 'pos4-charge-now', text: 'SELECT pos_order_delivery_charge($1)::numeric(14,2)::text AS charge', values: [orderId],
  })).rows[0]!.charge;
}

const orderNotFound = () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');

/** 2.4 "Delivery charge change": plain read -> lock the order -> checks -> change row + audit -> POS_ORDER row LAST. */
export async function changeDeliveryCharge(pool: Pool, auth: AuthContext, orderId: string, input: ChargeChangeInput): Promise<PosOrderFull> {
  return withRetriedTransaction(pool, async client => {
    const known = (await client.query({ name: 'pos4-order-known', text: 'SELECT 1 FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, auth.branchId] })).rowCount;
    if (!known) throw orderNotFound();
    const order = (await client.query<{ order_number: string; order_type: OrderType; delivery_area_id: string | null; area_delivery_charge: string; paid: boolean;
      area_name: string | null }>({
      name: 'pos4-lock-order-charge',
      text: `SELECT o.order_number::text AS order_number, o.order_type, o.delivery_area_id, o.area_delivery_charge::text AS area_delivery_charge,
                    o.paid_at IS NOT NULL AS paid, (SELECT a.name FROM pos_delivery_area a WHERE a.id = o.delivery_area_id) AS area_name
             FROM pos_order o WHERE o.id = $1 FOR UPDATE OF o`,
      values: [orderId],
    })).rows[0]!;
    markRecordLocked(client, 'POS_ORDER', orderId);
    if (!isDeliveryLike(order.order_type)) throw new AppError(409, 'NOT_A_DELIVERY_ORDER', 'Only a delivery order has a delivery charge');
    if (order.delivery_area_id === null) {
      throw new AppError(409, 'ORDER_HAS_NO_DELIVERY_AREA', 'This delivery order was taken before delivery areas; its charge cannot be changed');
    }
    if (order.paid) throw new AppError(409, 'ORDER_ALREADY_PAID', 'This order is already paid', { bill: await readBillOfOrder(client, orderId) });
    const handovers = await readHandoversOfOrders(client, [orderId]);
    if (handovers.length > 0) {
      throw new AppError(409, 'ALREADY_HANDED_OVER', 'This order is already handed to a rider; its delivery charge does not change', {
        handovers: handovers.map(brief),
      });
    }
    const pending = (await client.query<{ id: string }>({
      name: 'pos3-order-pending-request', text: `SELECT id FROM pos_credit_request WHERE order_id = $1 AND status = 'PENDING'`, values: [orderId],
    })).rows[0];
    if (pending) {
      throw new AppError(409, 'CREDIT_APPROVAL_PENDING', 'A credit approval of this order is waiting; withdraw it first', {
        credit_request: await readCreditRequest(client, auth.branchId, pending.id),
      });
    }
    // POS-5 (2.4): a cancelled order's charge does not change (a waiting approval request only becomes stale, O-10).
    const cancelled = (await client.query({
      name: 'pos5-order-cancelled-whole', text: `SELECT 1 FROM pos_cancellation WHERE order_id = $1 AND scope = 'ORDER'`, values: [orderId],
    })).rowCount;
    if (cancelled) throw new AppError(409, 'ORDER_CANCELLED', 'This order is cancelled');
    const now = await chargeNow(client, orderId);
    if (paisa(input.delivery_charge) === paisa(now)) return (await readOrder(client, auth.branchId, orderId))!;
    if (paisa(now) !== paisa(input.expected_delivery_charge)) {
      const changes = (await readOrder(client, auth.branchId, orderId))!.delivery_charge_changes;
      throw new AppError(409, 'DELIVERY_CHARGE_CHANGED', `The delivery charge was changed meanwhile; it is now Rs ${now}`, { delivery_charge: now, changes });
    }
    if (paisa(input.delivery_charge) > paisa(order.area_delivery_charge)) {
      throw new AppError(409, 'DELIVERY_CHARGE_ABOVE_AREA', `The delivery charge can be at most the area's Rs ${order.area_delivery_charge}`, {
        area_delivery_charge: order.area_delivery_charge,
      });
    }
    // POS-5 (6.16, re-check N-1): a decrease after an unpaid bill was printed needs the changer's confirmation.
    const print = paisa(input.delivery_charge) < paisa(now) ? await newestUnpaidPrint(client, orderId) : null;
    if (print && input.printed_bill_ack !== true) throw unpaidBillPrinted(print);
    await writeChargeChange(client, auth, {
      orderId, orderNumber: Number(order.order_number), area: { id: order.delivery_area_id, name: order.area_name ?? '' },
      areaCharge: order.area_delivery_charge, oldCharge: now, newCharge: input.delivery_charge, reason: input.reason, printed: print,
    });
    // LAST: the order's POS_ORDER row (version bump only: the row has no money).
    await publishOrderRow(client, auth.branchId, orderId);
    return (await readOrder(client, auth.branchId, orderId))!;
  });
}
