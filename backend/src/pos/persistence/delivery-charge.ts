import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { isDeliveryLike, type OrderType, type PosOrderFull } from '../domain/order-types.js';
import type { ChargeChangeInput, DeliveryCorrectionInput } from '../domain/rider-schemas.js';
import type { DeliveryChargeChange, DeliveryCorrection } from '../domain/rider-types.js';
import { paisa } from '../domain/schemas.js';
import { readCreditRequest } from './credit-request-sql.js';
import { mapDeliveryAreaRace } from './pg-pos-order-repository.js';
import { appendMoneyAudit } from './money-audit.js';
import { publishOrderRow } from './order-publish.js';
import { readDeliveryCorrection, readDeliveryCorrections, readOrder } from './order-sql.js';
import { readBillOfOrder } from './receipt-sql.js';
import { brief, readHandoversOfOrders } from './rider-sql.js';
import { ts } from './sql-time.js';
import { orderIsDue } from './pos5-common.js';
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
  /** Mahir 1.11 (D-13): the area correction whose new area charge this row restores. */
  correctionId?: string | null;
}): Promise<DeliveryChargeChange> {
  const row = (await client.query<DeliveryChargeChange>({
    name: 'mahir111-insert-charge-change',
    text: `WITH ins AS (
             INSERT INTO pos_delivery_charge_change (id, branch_id, order_id, old_charge, new_charge, reason, changed_by, correction_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING change_no, old_charge, new_charge, reason, changed_by, changed_at)
           SELECT ins.change_no, ins.old_charge::text AS old_charge, ins.new_charge::text AS new_charge, ins.reason,
                  u.display_name AS changed_by_name, ${ts('ins.changed_at')} AS changed_at
           FROM ins JOIN app_user u ON u.id = ins.changed_by`,
    values: [randomUUID(), auth.branchId, input.orderId, input.oldCharge, input.newCharge, input.reason, auth.userId, input.correctionId ?? null],
  })).rows[0]!;
  await appendMoneyAudit(client, auth, {
    entityType: 'ORDER', entityId: input.orderId, action: 'DELIVERY_CHARGE', before: { delivery_charge: input.oldCharge },
    after: {
      order_number: input.orderNumber, area: input.area, old_charge: input.oldCharge, new_charge: input.newCharge,
      area_delivery_charge: input.areaCharge, reason: input.reason, change_no: row.change_no,
      ...(input.printed ? { unpaid_bill_printed: input.printed, printed_bill_ack: true } : {}),
      ...(input.correctionId ? { correction_id: input.correctionId } : {}),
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

interface LockedDeliveryOrder {
  order_number: string; order_type: OrderType; delivery_area_id: string; area_delivery_charge: string; delivery_address: string | null;
  area_name: string | null;
}

/**
 * The PKQ-41 refusals (2.4 "Delivery charge change"), in this order, shared by the charge change and the Mahir 1.11
 * area / address correction (D-11): plain read (404) -> lock the order -> a delivery order with an area, unpaid, not
 * handed over, no credit approval waiting, not cancelled whole. `subject` only words the messages.
 */
async function lockUnpaidDeliveryOrder(client: Db, auth: AuthContext, orderId: string, subject: 'charge' | 'delivery'): Promise<LockedDeliveryOrder> {
  const known = (await client.query({ name: 'pos4-order-known', text: 'SELECT 1 FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, auth.branchId] })).rowCount;
  if (!known) throw orderNotFound();
  const order = (await client.query<Omit<LockedDeliveryOrder, 'delivery_area_id'> & { delivery_area_id: string | null; paid: boolean; is_due: boolean }>({
    name: 'mahir111-lock-order-delivery',
    text: `SELECT o.order_number::text AS order_number, o.order_type, o.delivery_area_id, o.area_delivery_charge::text AS area_delivery_charge,
                  o.delivery_address, o.paid_at IS NOT NULL AS paid, pos_order_is_due(o.id) AS is_due, (SELECT a.name FROM pos_delivery_area a WHERE a.id = o.delivery_area_id) AS area_name
           FROM pos_order o WHERE o.id = $1 FOR UPDATE OF o`,
    values: [orderId],
  })).rows[0]!;
  markRecordLocked(client, 'POS_ORDER', orderId);
  const what = subject === 'charge' ? 'its delivery charge' : 'its area and address';
  if (!isDeliveryLike(order.order_type)) {
    throw new AppError(409, 'NOT_A_DELIVERY_ORDER', subject === 'charge' ? 'Only a delivery order has a delivery charge' : 'Only a delivery order has a delivery area');
  }
  if (order.delivery_area_id === null) {
    throw new AppError(409, 'ORDER_HAS_NO_DELIVERY_AREA', `This delivery order was taken before delivery areas; ${what} cannot be changed`);
  }
  if (order.paid) throw new AppError(409, 'ORDER_ALREADY_PAID', 'This order is already paid', { bill: await readBillOfOrder(client, orderId) });
  if (order.is_due) throw orderIsDue();
  const handovers = await readHandoversOfOrders(client, [orderId]);
  if (handovers.length > 0) {
    throw new AppError(409, 'ALREADY_HANDED_OVER', `This order is already handed to a rider; ${what} does not change`, {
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
  const { paid: _paid, is_due: _due, ...locked } = order;
  void _paid;
  void _due;
  return { ...locked, delivery_area_id: order.delivery_area_id };
}

/** 2.4 "Delivery charge change": plain read -> lock the order -> checks -> change row + audit -> POS_ORDER row LAST. */
export async function changeDeliveryCharge(pool: Pool, auth: AuthContext, orderId: string, input: ChargeChangeInput): Promise<PosOrderFull> {
  return withRetriedTransaction(pool, async client => {
    const order = await lockUnpaidDeliveryOrder(client, auth, orderId, 'charge');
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

/* ---------- Mahir parity 1.11: area / address correction after send (contract D-11 – D-13, 5 B4) ---------- */

export interface CorrectionAnswer { order: PosOrderFull; correction: DeliveryCorrection | null; delivery_charge: string }

/**
 * B4 (PKQ-152 (a)): the PKQ-41 refusals (lockUnpaidDeliveryOrder) -> the new area (404) -> the same area and address:
 * a retry of a done correction answers 200 with no write, else 400 NOTHING_TO_CORRECT -> the new area active (409)
 * -> the values the screen showed (409 DELIVERY_CHANGED) and the new area's charge (409 DELIVERY_CHARGE_CHANGED) ->
 * correction row -> order update (the one relaxation of the order guards) -> when the area changed and the charge now
 * is not the new area's charge (an earlier PKQ-41 change), one linked charge row (D-13) -> audit -> POS_ORDER row LAST.
 * Pending approval requests become stale by their fingerprint, exactly as after a PKQ-41 change.
 */
export async function correctDelivery(pool: Pool, auth: AuthContext, orderId: string, input: DeliveryCorrectionInput): Promise<CorrectionAnswer> {
  // The new area switched off or re-priced between the read and the correction row (the guard's refusal) -> its 409.
  return mapDeliveryAreaRace(pool, auth.branchId, input.delivery_area_id, () => withRetriedTransaction(pool, async client => {
    const order = await lockUnpaidDeliveryOrder(client, auth, orderId, 'delivery');
    const area = (await client.query<{ id: string; name: string; active: boolean; delivery_charge: string }>({
      name: 'mahir111-correction-area', text: 'SELECT id, name, active, delivery_charge::text AS delivery_charge FROM pos_delivery_area WHERE id = $1 AND branch_id = $2',
      values: [input.delivery_area_id, auth.branchId],
    })).rows[0];
    if (!area) throw new AppError(404, 'DELIVERY_AREA_NOT_FOUND', 'Delivery area not found');
    const now = await chargeNow(client, orderId);
    const current = { delivery_area_id: order.delivery_area_id, delivery_address: order.delivery_address ?? '', delivery_charge: now };
    const matchesShown = input.expected.delivery_area_id === current.delivery_area_id && input.expected.delivery_address === current.delivery_address
      && paisa(input.expected.delivery_charge) === paisa(current.delivery_charge);
    const areaChanges = input.delivery_area_id !== order.delivery_area_id;
    if (!areaChanges && input.delivery_address === current.delivery_address) {
      // A retry after success (or the same correction made meanwhile): 200 with the newest correction, nothing written.
      if (!matchesShown) {
        const newest = (await readDeliveryCorrections(client, orderId)).at(-1) ?? null;
        return { order: (await readOrder(client, auth.branchId, orderId))!, correction: newest, delivery_charge: now };
      }
      throw new AppError(400, 'NOTHING_TO_CORRECT', 'The area and address are already these');
    }
    if (areaChanges && !area.active) {
      throw new AppError(409, 'DELIVERY_AREA_INACTIVE', `${area.name} is switched off; choose another area`, { delivery_area: area });
    }
    if (!matchesShown) {
      throw new AppError(409, 'DELIVERY_CHANGED', "The order's area, address or charge changed meanwhile", current);
    }
    if (areaChanges && paisa(area.delivery_charge) !== paisa(input.expected_new_area_charge!)) {
      throw new AppError(409, 'DELIVERY_CHARGE_CHANGED', `The delivery charge of ${area.name} is now Rs ${area.delivery_charge}`, {
        delivery_charge: area.delivery_charge, delivery_area: area,
      });
    }
    const newAreaCharge = areaChanges ? area.delivery_charge : order.area_delivery_charge;
    const id = randomUUID();
    const correctionNo = (await client.query<{ correction_no: number }>({
      name: 'mahir111-insert-correction',
      text: `INSERT INTO pos_order_delivery_correction (id, branch_id, order_id, old_area_id, new_area_id, old_area_charge, new_area_charge,
               old_delivery_charge, old_address, new_address, reason, corrected_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING correction_no`,
      values: [id, auth.branchId, orderId, order.delivery_area_id, input.delivery_area_id, order.area_delivery_charge, newAreaCharge, now,
        current.delivery_address, input.delivery_address, input.reason, auth.userId],
    })).rows[0]!.correction_no;
    await client.query({
      name: 'mahir111-apply-correction',
      text: 'UPDATE pos_order SET delivery_area_id = $2, area_delivery_charge = $3, delivery_address = $4 WHERE id = $1',
      values: [orderId, input.delivery_area_id, newAreaCharge, input.delivery_address],
    });
    // D-12 / D-13: the new area's charge of this moment replaces an earlier PKQ-41 change, through one linked row.
    const afterUpdate = await chargeNow(client, orderId);
    const reset = areaChanges && paisa(afterUpdate) !== paisa(newAreaCharge)
      ? await writeChargeChange(client, auth, {
        orderId, orderNumber: Number(order.order_number), area: { id: area.id, name: area.name }, areaCharge: newAreaCharge,
        oldCharge: afterUpdate, newCharge: newAreaCharge, reason: input.reason, correctionId: id,
      })
      : null;
    const chargeAfter = await chargeNow(client, orderId);
    await appendMoneyAudit(client, auth, {
      entityType: 'ORDER', entityId: orderId, action: 'DELIVERY_CORRECTION',
      before: { delivery_area_id: order.delivery_area_id, area_delivery_charge: order.area_delivery_charge, delivery_address: current.delivery_address,
        delivery_charge: now },
      after: {
        order_number: Number(order.order_number), correction_id: id, correction_no: correctionNo,
        old_area: { id: order.delivery_area_id, name: order.area_name ?? '' }, new_area: { id: area.id, name: area.name },
        old_area_charge: order.area_delivery_charge, new_area_charge: newAreaCharge, delivery_charge_before: now, delivery_charge_after: chargeAfter,
        old_address: current.delivery_address, new_address: input.delivery_address, reason: input.reason,
        ...(reset ? { charge_change_no: reset.change_no } : {}),
      },
    });
    // LAST: the order's POS_ORDER row (version bump: the row has no money and no address).
    await publishOrderRow(client, auth.branchId, orderId);
    return { order: (await readOrder(client, auth.branchId, orderId))!, correction: await readDeliveryCorrection(client, id), delivery_charge: chargeAfter };
  }));
}
