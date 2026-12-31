import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { paisa } from '../../platform/text/money.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { posRiderFields } from '../domain/rider-live.js';
import { isDeliveryLike, type OrderType, type PosOrderRow } from '../domain/order-types.js';
import type { AreaCreateInput, AreaPatchInput, PlannedRiderInput, RiderCreateInput, RiderPatchInput } from '../domain/rider-schemas.js';
import type { DeliveryArea, RiderRow } from '../domain/rider-types.js';
import { appendMoneyAudit } from './money-audit.js';
import { publishOrderRow } from './order-publish.js';
import { readOrderRow } from './order-sql.js';
import { mapRiderRace, riderInactive } from './rider-race.js';
import { AREA_COLUMNS, brief, listAreas, listRiderRows, readArea, readHandoversOfOrders, readRiderRow } from './rider-sql.js';

/**
 * Delivery areas and riders (docs/engineering/pos-4-contract.md 6.5; PKQ-09b,
 * PKQ-39, PKQ-40): kept by Owner / Manager, never deleted (switched off).
 * Names are unique per branch by pos_name_key (look-alike names clash). An
 * area's change never touches existing orders or hand-overs. A rider's
 * create / edit publishes his POS_RIDER row (11.2).
 */
type Db = Pick<PoolClient, 'query'>;
const UNIQUE_VIOLATION = '23505';

export const areaNotFound = () => new AppError(404, 'DELIVERY_AREA_NOT_FOUND', 'Delivery area not found');
export const riderNotFound = () => new AppError(404, 'POS_RIDER_NOT_FOUND', 'Rider not found');

async function areaClash(db: Db, branchId: string, name: string, exceptId: string | null): Promise<DeliveryArea | null> {
  return (await db.query<DeliveryArea>({
    name: 'pos4-area-name-clash',
    text: `SELECT ${AREA_COLUMNS} FROM pos_delivery_area WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) AND ($3::uuid IS NULL OR id <> $3)`,
    values: [branchId, name, exceptId],
  })).rows[0] ?? null;
}

async function riderClash(db: Db, branchId: string, name: string, exceptId: string | null): Promise<string | null> {
  return (await db.query<{ id: string }>({
    name: 'pos4-rider-name-clash',
    text: 'SELECT id FROM pos_rider WHERE branch_id = $1 AND pos_name_key(name) = pos_name_key($2) AND ($3::uuid IS NULL OR id <> $3)',
    values: [branchId, name, exceptId],
  })).rows[0]?.id ?? null;
}

const duplicateArea = (area: DeliveryArea | null) =>
  new AppError(409, 'DUPLICATE_DELIVERY_AREA_NAME', 'A delivery area with this name already exists', { delivery_area: area });
const duplicateRider = (rider: RiderRow | null) => new AppError(409, 'DUPLICATE_RIDER_NAME', 'A rider with this name already exists', { rider });

/** A lost race on a name index (the service checks first) -> the clean 409 (2.2 notes). */
async function mapNameRace<T>(pool: Pool, branchId: string, name: string | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== UNIQUE_VIOLATION || !('constraint' in error)) throw error;
    const db = readerFor(pool);
    if (error.constraint === 'pos_delivery_area_name_key_unique') throw duplicateArea(name ? await areaClash(db, branchId, name, null) : null);
    if (error.constraint === 'pos_rider_name_key_unique') {
      const id = name ? await riderClash(db, branchId, name, null) : null;
      throw duplicateRider(id ? await readRiderRow(db, branchId, id) : null);
    }
    throw error;
  }
}

export function areas(pool: Pool, auth: AuthContext, active: boolean | undefined): Promise<DeliveryArea[]> {
  return listAreas(readerFor(pool), auth.branchId, active);
}

export async function createArea(pool: Pool, auth: AuthContext, input: AreaCreateInput): Promise<DeliveryArea> {
  return mapNameRace(pool, auth.branchId, input.name, () => withRetriedTransaction(pool, async client => {
    const clash = await areaClash(client, auth.branchId, input.name, null);
    if (clash) throw duplicateArea(clash);
    const row = (await client.query<DeliveryArea>({
      name: 'pos4-insert-area',
      text: `INSERT INTO pos_delivery_area (id, branch_id, name, name_ur, delivery_charge, return_minutes, sort_order, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${AREA_COLUMNS}`,
      values: [randomUUID(), auth.branchId, input.name, input.name_ur ?? null, input.delivery_charge, input.return_minutes, input.sort_order ?? 0, auth.userId],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, { entityType: 'DELIVERY_AREA', entityId: row.id, action: 'CREATE', before: null, after: row });
    return row;
  }));
}

export async function patchArea(pool: Pool, auth: AuthContext, id: string, patch: AreaPatchInput): Promise<DeliveryArea> {
  return mapNameRace(pool, auth.branchId, patch.name, () => withRetriedTransaction(pool, async client => {
    const before = (await client.query<DeliveryArea>({
      name: 'pos4-lock-area', text: `SELECT ${AREA_COLUMNS} FROM pos_delivery_area WHERE id = $1 AND branch_id = $2 FOR UPDATE`, values: [id, auth.branchId],
    })).rows[0];
    if (!before) throw areaNotFound();
    const next = {
      name: patch.name ?? before.name, name_ur: patch.name_ur !== undefined ? patch.name_ur : before.name_ur,
      delivery_charge: patch.delivery_charge ?? before.delivery_charge, return_minutes: patch.return_minutes ?? before.return_minutes,
      sort_order: patch.sort_order ?? before.sort_order, active: patch.active ?? before.active,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(key => next[key] !== before[key]);
    if (changed.length === 0) return before;
    if (changed.includes('name')) {
      const clash = await areaClash(client, auth.branchId, next.name, id);
      if (clash) throw duplicateArea(clash);
    }
    const row = (await client.query<DeliveryArea>({
      name: 'pos4-update-area',
      text: `UPDATE pos_delivery_area SET name = $2, name_ur = $3, delivery_charge = $4, return_minutes = $5, sort_order = $6, active = $7, updated_by = $8
             WHERE id = $1 RETURNING ${AREA_COLUMNS}`,
      values: [id, next.name, next.name_ur, next.delivery_charge, next.return_minutes, next.sort_order, next.active, auth.userId],
    })).rows[0]!;
    await appendMoneyAudit(client, auth, {
      entityType: 'DELIVERY_AREA', entityId: id, action: 'UPDATE',
      before: Object.fromEntries(changed.map(key => [key, before[key]])), after: Object.fromEntries(changed.map(key => [key, row[key]])),
    });
    return row;
  }));
}

export function riders(pool: Pool, auth: AuthContext, active: boolean | undefined): Promise<RiderRow[]> {
  return listRiderRows(readerFor(pool), auth.branchId, active === undefined ? 'ALL' : active ? 'ACTIVE' : 'INACTIVE');
}

/** Publishes the rider's POS_RIDER row (LAST write; the rider is locked or inserted by this transaction). */
export async function publishRider(client: PoolClient, branchId: string, riderId: string): Promise<RiderRow> {
  const row = (await readRiderRow(client, branchId, riderId))!;
  const versions = await appendPosChanges(client, branchId, { orders: [], tickets: [], riders: [{ id: row.id, fields: posRiderFields(row) }] });
  return { ...row, live_version: versions.get(row.id) ?? row.live_version };
}

export async function createRider(pool: Pool, auth: AuthContext, input: RiderCreateInput): Promise<RiderRow> {
  return mapNameRace(pool, auth.branchId, input.name, () => withRetriedTransaction(pool, async client => {
    const clash = await riderClash(client, auth.branchId, input.name, null);
    if (clash) throw duplicateRider(await readRiderRow(client, auth.branchId, clash));
    const id = randomUUID();
    await client.query({
      name: 'pos4-insert-rider',
      text: 'INSERT INTO pos_rider (id, branch_id, name, phone, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
      values: [id, auth.branchId, input.name, input.phone, input.note ?? null, auth.userId],
    });
    markRecordLocked(client, 'POS_RIDER', id);
    await appendMoneyAudit(client, auth, {
      entityType: 'RIDER', entityId: id, action: 'CREATE', before: null, after: { name: input.name, phone: input.phone, note: input.note ?? null, active: true },
    });
    return publishRider(client, auth.branchId, id);
  }));
}

/** Mahir 11.5 (contract 3, PKQ-387): the caller holds the rider's row lock, which a hand-over takes too, so no order slips in between. */
async function checkSettled(client: PoolClient, branchId: string, id: string): Promise<void> {
  const rider = (await readRiderRow(client, branchId, id))!;
  if (rider.out_orders === 0 && paisa(rider.outstanding) <= 0n) return;
  throw new AppError(409, 'RIDER_NOT_SETTLED', 'This rider still has orders or money out; settle them first', {
    rider: { id: rider.id, name: rider.name }, out_orders: rider.out_orders, outstanding: rider.outstanding, debt: rider.debt,
  });
}

export async function patchRider(
  pool: Pool, auth: AuthContext, id: string, patch: RiderPatchInput, options: { settledOnly?: boolean } = {},
): Promise<RiderRow> {
  return mapNameRace(pool, auth.branchId, patch.name, () => withRetriedTransaction(pool, async client => {
    const before = (await client.query<{ name: string; phone: string; note: string | null; active: boolean }>({
      name: 'pos4-lock-rider-edit', text: 'SELECT name, phone, note, active FROM pos_rider WHERE id = $1 AND branch_id = $2 FOR UPDATE', values: [id, auth.branchId],
    })).rows[0];
    if (!before) throw riderNotFound();
    markRecordLocked(client, 'POS_RIDER', id);
    if (options.settledOnly) await checkSettled(client, auth.branchId, id);
    const next = {
      name: patch.name ?? before.name, phone: patch.phone ?? before.phone, note: patch.note !== undefined ? patch.note : before.note,
      active: patch.active ?? before.active,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(key => next[key] !== before[key]);
    if (changed.length === 0) return (await readRiderRow(client, auth.branchId, id))!;
    if (changed.includes('name')) {
      const clash = await riderClash(client, auth.branchId, next.name, id);
      if (clash) throw duplicateRider(await readRiderRow(client, auth.branchId, clash));
    }
    await client.query({
      name: 'pos4-update-rider',
      text: 'UPDATE pos_rider SET name = $2, phone = $3, note = $4, active = $5, updated_by = $6 WHERE id = $1',
      values: [id, next.name, next.phone, next.note, next.active, auth.userId],
    });
    const row = (await readRiderRow(client, auth.branchId, id))!;
    // 12: before / after, and what he owes at the change (a rider switched off may still owe; he can still pay).
    await appendMoneyAudit(client, auth, {
      entityType: 'RIDER', entityId: id, action: 'UPDATE', before: Object.fromEntries(changed.map(key => [key, before[key]])),
      after: { ...Object.fromEntries(changed.map(key => [key, next[key]])), outstanding: row.outstanding },
    });
    return publishRider(client, auth.branchId, id);
  }));
}

export { readArea };

/* ---------- Mahir parity 1.11: the planned rider (mahir-1.11-customer-delivery-contract.md D-10, 5 A9 / B3) ---------- */

/**
 * One plan row of an order the caller has locked (its own insert, or B3's lock) with its money audit (ORDER /
 * RIDER_PLAN: order number, old and new rider). No money, no Done, no hand-over. The rider (when set) is of this
 * branch (404) and active (409 RIDER_INACTIVE); the guard re-checks everything. Returns the new plan.
 */
export async function insertRiderPlan(client: Db, auth: AuthContext, input: {
  orderId: string; orderNumber: number; riderId: string | null; previous: string | null;
}): Promise<string | null> {
  if (input.riderId !== null) {
    const rider = (await client.query<{ name: string; active: boolean }>({
      name: 'mahir111-plan-rider', text: 'SELECT name, active FROM pos_rider WHERE id = $1 AND branch_id = $2', values: [input.riderId, auth.branchId],
    })).rows[0];
    if (!rider) throw riderNotFound();
    if (!rider.active) throw riderInactive(rider.name);
  }
  await client.query({
    name: 'mahir111-insert-rider-plan',
    text: 'INSERT INTO pos_order_rider_plan (id, branch_id, order_id, rider_id, planned_by) VALUES ($1, $2, $3, $4, $5)',
    values: [randomUUID(), auth.branchId, input.orderId, input.riderId, auth.userId],
  });
  await appendMoneyAudit(client, auth, {
    entityType: 'ORDER', entityId: input.orderId, action: 'RIDER_PLAN', before: { planned_rider_id: input.previous },
    after: { order_number: input.orderNumber, planned_rider_id: input.riderId },
  });
  return input.riderId;
}

/**
 * B3: plain read -> lock the order (the hand-over's lock, so a plan and a hand-over of one order serialise) -> a
 * delivery order, not handed over, not cancelled whole -> the same plan: 200, nothing written -> the plan the screen
 * showed (409 PLANNED_RIDER_CHANGED) -> plan row + audit -> POS_ORDER row LAST.
 */
export async function setPlannedRider(pool: Pool, auth: AuthContext, orderId: string, input: PlannedRiderInput): Promise<PosOrderRow> {
  // A rider switched off between the read and the plan row (the guard's refusal) -> 409 RIDER_INACTIVE (mapRiderRace).
  return mapRiderRace(pool, auth, () => withRetriedTransaction(pool, async client => {
    const known = (await client.query({ name: 'pos4-order-known', text: 'SELECT 1 FROM pos_order WHERE id = $1 AND branch_id = $2', values: [orderId, auth.branchId] })).rowCount;
    if (!known) throw new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
    const order = (await client.query<{ order_number: string; order_type: OrderType }>({
      name: 'mahir111-lock-order-plan', text: 'SELECT order_number::text AS order_number, order_type FROM pos_order WHERE id = $1 FOR UPDATE', values: [orderId],
    })).rows[0]!;
    markRecordLocked(client, 'POS_ORDER', orderId);
    if (!isDeliveryLike(order.order_type)) throw new AppError(409, 'NOT_A_DELIVERY_ORDER', 'Only a delivery order has a planned rider');
    const handovers = await readHandoversOfOrders(client, [orderId]);
    if (handovers.length > 0) {
      throw new AppError(409, 'ALREADY_HANDED_OVER', 'This order is already handed to a rider; its rider is the hand-over', { handovers: handovers.map(brief) });
    }
    const cancelled = (await client.query({
      name: 'pos5-order-cancelled-whole', text: `SELECT 1 FROM pos_cancellation WHERE order_id = $1 AND scope = 'ORDER'`, values: [orderId],
    })).rowCount;
    if (cancelled) throw new AppError(409, 'ORDER_CANCELLED', 'This order is cancelled');
    const current = (await client.query<{ rider_id: string | null }>({
      name: 'mahir111-planned-rider', text: 'SELECT pos_order_planned_rider($1) AS rider_id', values: [orderId],
    })).rows[0]!.rider_id;
    if (input.rider_id === current) return readOrderRow(client, orderId);
    if (input.expected_rider_id !== current) {
      throw new AppError(409, 'PLANNED_RIDER_CHANGED', 'The planned rider was changed meanwhile', { planned_rider_id: current });
    }
    await insertRiderPlan(client, auth, { orderId, orderNumber: Number(order.order_number), riderId: input.rider_id, previous: current });
    return publishOrderRow(client, auth.branchId, orderId);
  }));
}
