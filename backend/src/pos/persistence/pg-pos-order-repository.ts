import { readOrderHistory } from './order-history-sql.js';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readerFor, withRetriedTransaction } from '../../inventory/persistence/transaction.js';
import { appendPosChanges } from '../../platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../platform/outbox/record-locks.js';
import { kdsTicketFields, posOrderFields } from '../domain/order-live.js';
import type { AddLinesInput, CancellationsQuery, CreateOrderInput, DaysQuery, OrderFilters, OrdersQuery, SettingsInput } from '../domain/order-schemas.js';
import type {
  BusinessDay, DeliveryCounts, DeliveryListRow, KdsBoard, KdsTicket, OrderCancellationRow, OrderListSummary, OrderSettings, PosOrder, PosOrderListRow, PosOrderRow, PosStart,
} from '../domain/order-types.js';
import { defaultDayId, readCancellationList, readDeliveryColumns, readDeliveryCounts, readOrderList, readOrderSummary, toListRow, type FullDb } from './order-list-sql.js';
import type { DayCloseBlockers } from '../domain/pay-types.js';
import type { DayCloseInput } from '../domain/rider-schemas.js';
import type { DeliveryArea } from '../domain/rider-types.js';
import { RIDER_SWITCHED_OFF, riderSwitchedOff } from './rider-race.js';
import { AREA_COLUMNS, listAreas, listRiderRows, readRidersOut } from './rider-sql.js';
import { appendOutboxEvent } from '../../platform/outbox/outbox-writer.js';
import { DAY_CLOSED, dayClosedFacts } from '../domain/approval-events.js';
import { APPROVAL_KINDS, APPROVE_CODE, type ApprovalKind, type PendingApprovalBrief } from '../domain/approval-types.js';
import { publicRequest, readApprovalRequests, readOpenSpares, SPARE_SELECT } from './pos5-sql.js';
import { useSpare, wasteDaySpares } from './spare-write.js';
import { ackCancel } from './kds-cancel-ack.js';
import { userName } from './money-audit.js';
import type { Spare } from '../domain/approval-types.js';
import { appendMoneyAudit } from './money-audit.js';
import { readBillContext, settingsFor } from './bill-write.js';
import { seedPaymentMethods } from './bill-settings-store.js';
import { openShiftsOfDay, readOwnOpenShift } from './shift-sql.js';
import type { MenuItemRow, Versioned } from '../domain/types.js';
import { TicketOutOfScope, type DepartmentCounts, type OrderAnswer, type PosOrderRepository } from '../application/order-repository.js';
import { readCountStateForLocations } from '../../inventory/application/department-count-read-contract.js';
import { TABLE_HALL_JOIN, TABLE_ORDER } from './floor-sql.js';
import { itemNotFound, loadItemRow } from './item-store.js';
import { appendMenuAudit } from './menu-audit.js';
import { currentMenuVersion } from './menu-version.js';
import { menuWrite, Unchanged } from './menu-write.js';
import {
  addLinesInTransaction, appendOrderAudit, appendTicketAudit, claimRetryIdentity, consumeReadyLines, createOrderInTransaction, customerInactive, findRetryIdentity,
  lockOrderTickets, markDoneInTransaction, openTicketsOf, orderTypeOff, reverseTakenBackLines, setOrderCustomerInTransaction, waiterInactive, withVersions,
  type CreatedOrder,
} from './order-write.js';
import { holdPricesForClose } from './price-close-lock.js';
import {
  DAY_SELECT, ORDER_ROW_FROM, ORDER_ROW_SELECT, readBoardCards, readCards, readDay, readLateAfterMinutes, readOpenDay, readOrder, readOrderSettings, readSettings,
  readOrderCards, readOrderRow, toOrderRow, ts, type Db, type OrderRowDb,
} from './order-sql.js';

const RAISED = 'P0001';
const UNIQUE_VIOLATION = '23505';
const messageOf = (error: unknown): string | null =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === RAISED && 'message' in error ? String(error.message) : null;

/**
 * A menu change committed between the service's menu read and the insert (a
 * few milliseconds, 2.4) fails the transaction in a trigger: the price
 * refusals and the COMMIT-time deal completeness answer 409 MENU_CHANGED,
 * the availability refusals 409 ITEM_NOT_AVAILABLE (6.5). Any other trigger
 * message reaching here is a bug (500).
 */
export async function mapMenuRace<T>(pool: Pool, branchId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = messageOf(error);
    if (message === null) throw error;
    if (/sold at its size's menu price|at its menu price|parts are missing or of the wrong quantity/.test(message)) {
      throw new AppError(409, 'MENU_CHANGED', 'The menu changed while the order was saved; read the menu again',
        { menu_version: await currentMenuVersion(pool, branchId), lines: [] });
    }
    if (/needs an active, available menu item|needs an active size|active option of an active part|goes to its menu item's department/.test(message)) {
      throw new AppError(409, 'ITEM_NOT_AVAILABLE', 'An item of the cart was switched off while the order was saved',
        { menu_version: await currentMenuVersion(pool, branchId), lines: [] });
    }
    throw error;
  }
}

/**
 * POS-4 (pos-4-contract.md 2.2 notes, review MINOR-2): the area is read
 * without a lock, so an area edit committed between the read and the order
 * insert reaches here as a guard message -> the clean 409 with the area read
 * again. Mahir 1.3 (6.1): Car Service switched off between the order's read of
 * the switch and its insert -> 409 ORDER_TYPE_OFF. Mahir 1.4 (5.2): a waiter
 * switched off meanwhile -> 409 WAITER_INACTIVE. Anything else goes on.
 */
export async function mapDeliveryAreaRace<T>(pool: Pool, branchId: string, areaId: string | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = messageOf(error);
    if (message !== null && /Car Service is switched off/.test(message)) throw orderTypeOff('CAR_SERVICE');
    if (message !== null && message.startsWith('WAITER_INACTIVE')) throw await waiterRace(pool, branchId, error);
    // Mahir 1.11 (D-10): the planned rider switched off between the read and the plan row.
    if (message !== null && RIDER_SWITCHED_OFF.test(message)) throw riderSwitchedOff();
    if (message === null || areaId === undefined) throw error;
    const reread = async () => (await readerFor(pool).query<DeliveryArea>({
      name: 'pos4-area-race', text: `SELECT ${AREA_COLUMNS} FROM pos_delivery_area WHERE id = $1 AND branch_id = $2`, values: [areaId, branchId],
    })).rows[0] ?? null;
    if (/takes its (?:new )?area's delivery charge of this moment/.test(message)) {
      throw new AppError(409, 'DELIVERY_CHARGE_CHANGED', 'The delivery charge of this area changed; check the new charge', { delivery_area: await reread() });
    }
    if (/names an active delivery area/.test(message)) {
      throw new AppError(409, 'DELIVERY_AREA_INACTIVE', 'This delivery area was switched off; choose another area', { delivery_area: await reread() });
    }
    throw error;
  }
}

/**
 * Mahir 1.4 (5.2, 5.3): the waiter guard's refusal (a switch-off between the order's read of the waiter and its write;
 * the guard names the waiter in DETAIL) -> the same 409 WAITER_INACTIVE as the check, with the waiter read again.
 */
async function waiterRace(pool: Pool, branchId: string, error: unknown): Promise<AppError> {
  const waiterId = typeof error === 'object' && error !== null && 'detail' in error ? String(error.detail) : '';
  const waiter = z.uuid().safeParse(waiterId).success ? (await readerFor(pool).query<{ id: string; name: string }>({
    name: 'mahir14-waiter-race', text: 'SELECT id, name FROM pos_waiter WHERE id = $1 AND branch_id = $2', values: [waiterId, branchId],
  })).rows[0] ?? null : null;
  return waiterInactive(waiter);
}

/**
 * Mahir 1.4 (5.3): "Add items" with the waiter race mapped (as order create maps it in mapDeliveryAreaRace). CRM-6
 * (contract 4): and the customer guard's refusal of a dine-in order's new customer (switched off between the plain
 * read and the write; the guard names him in DETAIL) -> the same 409 CUSTOMER_INACTIVE as the check.
 */
export async function mapWaiterRace<T>(pool: Pool, branchId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = messageOf(error);
    if (message !== null && message.startsWith('WAITER_INACTIVE')) throw await waiterRace(pool, branchId, error);
    if (message !== null && message.startsWith('CUSTOMER_INACTIVE')) {
      const customerId = typeof error === 'object' && error !== null && 'detail' in error ? String(error.detail) : '';
      throw customerInactive(z.uuid().safeParse(customerId).success ? (await readerFor(pool).query<{ name: string }>({
        name: 'crm6-customer-race', text: 'SELECT name FROM pos_customer WHERE id = $1 AND branch_id = $2', values: [customerId, branchId],
      })).rows[0]?.name ?? null : null);
    }
    throw error;
  }
}

const ticketNotFound = () => new AppError(404, 'KDS_TICKET_NOT_FOUND', 'Ticket not found');
const orderNotFound = () => new AppError(404, 'POS_ORDER_NOT_FOUND', 'Order not found');
const orderDone = () => new AppError(409, 'ORDER_DONE', 'This order is Done and cannot change');

/**
 * The four day-close lists (POS-3 6.11, POS-4 6.10): orders not Done, what is
 * out with riders (branch-wide, any day), unpaid orders of the day (without
 * those OUT with a rider) and open shifts.
 */
async function readDayBlockers(db: Db, auth: AuthContext, dayId: string): Promise<{ blockers: DayCloseBlockers<PosOrderRow>; openCount: number }> {
  const open = await db.query<OrderRowDb & { n: number }>({
    name: 'pos2-day-open-orders',
    text: `${ORDER_ROW_SELECT}, count(*) OVER ()::int AS n ${ORDER_ROW_FROM}
           WHERE o.business_day_id = $1 AND o.kitchen_status <> 'DONE' ORDER BY o.created_at, o.id LIMIT 50`,
    values: [dayId],
  });
  const ridersOut = await readRidersOut(db, auth.branchId, {
    canOverride: hasPermission(auth, 'pos.day.close.override'), canView: hasPermission(auth, 'pos.rider.view'),
  });
  const unpaid = await db.query<OrderRowDb & { n: number }>({
    name: 'pos5-day-unpaid-orders',
    text: `${ORDER_ROW_SELECT}, count(*) OVER ()::int AS n ${ORDER_ROW_FROM}
           WHERE o.business_day_id = $1 AND o.paid_at IS NULL AND rh.status IS DISTINCT FROM 'OUT' AND rh.status IS DISTINCT FROM 'WRITTEN_OFF'
             AND NOT EXISTS (SELECT 1 FROM pos_cancellation cw WHERE cw.order_id = o.id AND cw.scope = 'ORDER')
           ORDER BY o.created_at, o.id LIMIT 50`,
    values: [dayId],
  });
  const shifts = await openShiftsOfDay(db, dayId);
  const openCount = open.rows[0]?.n ?? 0;
  // POS-5 (6.10): every PENDING request of the branch (any day's); a Cashier (no approve code) sees the reduced shape (nit).
  // Mahir 1.11 Amendment 1 (contract 13.1 E-7, DEFAULT (Master)): a waiting BLACKLIST request (no order, no money) does
  // not block the close and is not listed here; it stays waiting across days (pos_guard_business_day_approvals agrees).
  const pendingIds = (await db.query<{ id: string; n: number }>({
    name: 'pos5-day-pending-requests',
    text: `SELECT id, count(*) OVER ()::int AS n FROM pos_approval_request WHERE branch_id = $1 AND status = 'PENDING' AND kind <> 'BLACKLIST'
           ORDER BY created_at, id LIMIT 50`,
    values: [auth.branchId],
  })).rows;
  const requests = (await readApprovalRequests(db, pendingIds.map(r => r.id))).map(publicRequest);
  const approver = (['pos.discount.approve', 'pos.cancel.approve', 'pos.refund.approve'] as const).some(code => hasPermission(auth, code));
  const own = new Set((await db.query<{ id: string }>({
    name: 'pos5-own-pending-requests', text: `SELECT id FROM pos_approval_request WHERE branch_id = $1 AND status = 'PENDING' AND requested_by = $2`,
    values: [auth.branchId, auth.userId],
  })).rows.map(r => r.id));
  const briefs: PendingApprovalBrief[] = requests.map(r => ({
    id: r.id, request_number: r.request_number, kind: r.kind as ApprovalKind, order_number: r.order!.order_number, token_no: r.order!.token_no,
    requested_by_name: r.requested_by_name, created_at: r.created_at, own: own.has(r.id),
  }));
  const spares: Spare[] = (await db.query<Spare>({
    name: 'pos5-day-open-spares-list', text: `${SPARE_SELECT} WHERE sp.business_day_id = $1 AND sp.status = 'OPEN' ORDER BY sp.created_at, sp.id LIMIT 200`,
    values: [dayId],
  })).rows;
  return {
    openCount,
    blockers: {
      open_orders: { count: openCount, orders: open.rows.map(toOrderRow) },
      riders_out: ridersOut,
      unpaid_orders: { count: unpaid.rows[0]?.n ?? 0, orders: unpaid.rows.map(toOrderRow) },
      // N-2: another cashier's cash out total only for a caller who manages shifts.
      open_shifts: hasPermission(auth, 'pos.shift.manage') ? shifts
        : shifts.map(shift => (shift.cashier_id === auth.userId ? shift : { ...shift, cash_out_total: null })),
      pending_approvals: { count: pendingIds[0]?.n ?? 0, requests: approver ? requests : briefs },
      open_spares: { count: spares.length, spares },
    },
  };
}

/**
 * The riders guard's refusal (a hand-over or receipt the close could not see,
 * 2.2 notes) -> 409 DAY_HAS_RIDERS_OUT with the lists read again.
 */
async function mapDayCloseRace<T>(pool: Pool, auth: AuthContext, dayId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = messageOf(error);
    if (message !== null && /requests waiting for approval cannot be closed/.test(message)) {
      // POS-5 (MINOR B): a request committed while the close waited for the day lock.
      const { blockers } = await readDayBlockers(readerFor(pool), auth, dayId);
      throw new AppError(409, 'DAY_HAS_PENDING_APPROVALS', 'Requests are waiting for approval: an Owner or Manager must decide them, or the cashier withdraws his own', { blockers });
    }
    if (message === null || !/names exactly the orders and change out with riders now|closed only with a Manager's confirmation/.test(message)) throw error;
    const { blockers } = await readDayBlockers(readerFor(pool), auth, dayId);
    throw new AppError(409, 'DAY_HAS_RIDERS_OUT', 'What is out with riders changed meanwhile; confirm the list again', { blockers });
  }
}

/** POS-5 (6.3): DIRECT with the action's approve code, REQUEST with only its request code, else null. */
function modeOf(auth: AuthContext, action: 'discount' | 'cancel' | 'refund'): 'DIRECT' | 'REQUEST' | null {
  if (hasPermission(auth, `pos.${action}.approve`)) return 'DIRECT';
  return hasPermission(auth, `pos.${action}.request`) ? 'REQUEST' : null;
}

/** POS-5 (6.3): PENDING requests of the kinds the caller may decide, not his own (`only`: one kind, the dashboard's chips). */
export async function countDecidable(db: Db, auth: AuthContext, only?: ApprovalKind): Promise<number> {
  const kinds = APPROVAL_KINDS.filter(kind => (only === undefined || kind === only) && hasPermission(auth, APPROVE_CODE[kind]));
  if (kinds.length === 0) return 0;
  return (await db.query<{ n: number }>({
    name: 'pos5-start-pending-approvals',
    text: `SELECT count(*)::int AS n FROM pos_approval_request WHERE branch_id = $1 AND status = 'PENDING' AND kind = ANY($2::text[]) AND requested_by <> $3`,
    values: [auth.branchId, kinds, auth.userId],
  })).rows[0]!.n;
}

/** Publishes the save's rows (9.3) and returns them with their new versions. */
async function publish(client: PoolClient, branchId: string, orders: PosOrderRow[], tickets: KdsTicket[]): Promise<Map<string, string>> {
  return appendPosChanges(client, branchId, {
    orders: orders.map(row => ({ id: row.id, fields: posOrderFields(row) })),
    tickets: tickets.map(card => ({ id: card.id, fields: kdsTicketFields(card) })),
  });
}

const withVersion = <T extends { id: string; live_version: string }>(row: T, versions: Map<string, string>): T =>
  ({ ...row, live_version: versions.get(row.id) ?? row.live_version });

/** PostgreSQL implementation of POS-2 (one pool, the same as the notifications module: its writes add live data changes). */
export class PgPosOrderRepository implements PosOrderRepository {
  constructor(private readonly pool: Pool) {}

  /* ---------- start data (6.3) ---------- */

  async start(auth: AuthContext): Promise<PosStart> {
    const db = readerFor(this.pool);
    const day = await readOpenDay(db, auth.branchId);
    const lists = (await db.query<{
      counters: PosStart['counters']; tables: PosStart['tables']; waiters: { id: string; name: string }[];
      ready_notes: PosStart['ready_notes']; server_time: string;
    }>({
      name: 'mahir92-start-lists',
      text: `SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'open_shift',
                                (SELECT jsonb_build_object('cashier_name', u.display_name) FROM pos_shift s JOIN app_user u ON u.id = s.cashier_id
                                 WHERE s.pos_counter_id = c.id AND s.status = 'OPEN')) ORDER BY c.sort_order, lower(c.name), c.id)
                              FROM pos_counter c WHERE c.branch_id = $1 AND c.active), '[]'::jsonb) AS counters,
                    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'default_waiter_id',
                                (SELECT CASE WHEN count(*) = 1 THEN (array_agg(w.id))[1] END FROM pos_waiter_hall wh JOIN pos_waiter w ON w.id = wh.waiter_id
                                 WHERE wh.hall_id = t.hall_id AND wh.active AND w.active)) ORDER BY ${TABLE_ORDER})
                              FROM pos_table t ${TABLE_HALL_JOIN} WHERE t.branch_id = $1 AND t.active), '[]'::jsonb) AS tables,
                    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY sort_order, lower(name), id)
                              FROM pos_waiter WHERE branch_id = $1 AND active), '[]'::jsonb) AS waiters,
                    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'name_ur', name_ur) ORDER BY sort_order, lower(name), id)
                              FROM pos_ready_note WHERE branch_id = $1 AND active), '[]'::jsonb) AS ready_notes,
                    ${ts('clock_timestamp()')} AS server_time`,
      values: [auth.branchId],
    })).rows[0]!;
    const settings = await readOrderSettings(db, auth.branchId);
    let inKitchen: PosOrderRow[] = [];
    let ready: PosOrderRow[] = [];
    if (day) {
      const board = (state: string) => db.query<OrderRowDb>({
        name: `pos2-start-board-${state}`,
        text: `${ORDER_ROW_SELECT} ${ORDER_ROW_FROM} WHERE o.business_day_id = $1 AND o.kitchen_status = '${state}' ORDER BY o.created_at, o.id LIMIT 501`,
        values: [day.id],
      });
      inKitchen = (await board('IN_KITCHEN')).rows.map(toOrderRow);
      ready = (await board('READY')).rows.map(toOrderRow);
    }
    const truncated = inKitchen.length > 500 || ready.length > 500;
    // POS-3 (6.3): the caller's shift, active methods, bill settings and the unpaid count of the open day.
    const myShift = await readOwnOpenShift(db, auth);
    const context = await readBillContext(db, auth.branchId);
    // POS-4 (6.4): the unpaid list of the open day also holds orders carried OUT with riders from closed days.
    const unpaid = day ? (await db.query<{ n: number }>({
      name: 'pos5-start-unpaid',
      text: `SELECT count(*)::int AS n FROM pos_order o
             WHERE o.branch_id = $2 AND o.paid_at IS NULL
               AND (o.business_day_id = $1 OR EXISTS (SELECT 1 FROM pos_rider_handover h WHERE h.order_id = o.id AND h.status = 'OUT'))
               AND NOT EXISTS (SELECT 1 FROM pos_cancellation cw WHERE cw.order_id = o.id AND cw.scope = 'ORDER')
               AND NOT EXISTS (SELECT 1 FROM pos_rider_handover hw WHERE hw.order_id = o.id AND hw.status = 'WRITTEN_OFF')`,
      values: [day.id, auth.branchId],
    })).rows[0]!.n : 0;
    // POS-4 (6.3): active delivery areas; riders (active, and inactive ones who still owe) for a holder of pos.rider.view.
    const areas = await listAreas(db, auth.branchId, true);
    const riders = hasPermission(auth, 'pos.rider.view') ? { riders: await listRiderRows(db, auth.branchId, 'ACTIVE_OR_OWING') } : {};
    return {
      server_time: lists.server_time, day, counters: lists.counters, tables: lists.tables, waiters: lists.waiters,
      ready_notes: lists.ready_notes, late_after_minutes: settings.late_after_minutes,
      car_service_enabled: settings.car_service_enabled,
      board: { in_kitchen: inKitchen.slice(0, 500), ready: ready.slice(0, 500), truncated },
      my_shift: myShift, payment_methods: [...context.methods.values()].filter(method => method.active), bill_settings: settingsFor(context.settings, auth),
      unpaid_count: unpaid, delivery_areas: areas, ...riders,
      // POS-5 (6.3): requests the caller may decide; direct / request / nothing per action.
      pending_approvals: await countDecidable(db, auth),
      can: { discount: modeOf(auth, 'discount'), cancel: modeOf(auth, 'cancel'), refund: modeOf(auth, 'refund') },
    };
  }

  /* ---------- business day (6.4, 7.1) ---------- */

  async startDay(auth: AuthContext): Promise<BusinessDay> {
    try {
      return await withRetriedTransaction(this.pool, async client => {
        await client.query({ name: 'pos2-setting-row', text: 'INSERT INTO pos_setting (branch_id) VALUES ($1) ON CONFLICT (branch_id) DO NOTHING', values: [auth.branchId] });
        // POS-3 (6.9 [technical]): a branch without payment methods gets the starting ones.
        await seedPaymentMethods(client, auth.branchId);
        const open = await readOpenDay(client, auth.branchId);
        if (open) throw new AppError(409, 'DAY_ALREADY_OPEN', 'A business day is already open', { day: open });
        const id = randomUUID();
        await client.query({
          name: 'pos2-insert-day',
          text: `INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, $2, (now() AT TIME ZONE 'Asia/Karachi')::date, $3)`,
          values: [id, auth.branchId, auth.userId],
        });
        const day = (await readDay(client, auth.branchId, id))!;
        await appendOrderAudit(client, auth, { entityType: 'DAY', entityId: id, action: 'DAY_START', before: null, after: day });
        return day;
      });
    } catch (error) {
      // POS-5 (6.10, re-check MINOR C): only a server clock set back behind the latest business day reaches this guard.
      const raised = messageOf(error);
      if (raised !== null && /not opened for a date before the branch's latest business day/.test(raised)) {
        const latest = /\(([0-9]{4}-[0-9]{2}-[0-9]{2})\)/.exec(raised)?.[1] ?? null;
        throw new AppError(409, 'DAY_DATE_BEFORE_LATEST', "The computer's clock is behind the last business day; fix the date and time", { latest_date: latest });
      }
      // A lost race on the one-open-day index (2.2 notes).
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION
        && 'constraint' in error && error.constraint === 'pos_business_day_one_open') {
        throw new AppError(409, 'DAY_ALREADY_OPEN', 'A business day is already open', { day: await readOpenDay(this.pool, auth.branchId) });
      }
      throw error;
    }
  }

  async closeDay(id: string, input: DayCloseInput, auth: AuthContext): Promise<BusinessDay> {
    return mapDayCloseRace(this.pool, auth, id, () => withRetriedTransaction(this.pool, async client => {
      // Before the day and every other lock: no price is written while the day closes (PKQ-359, POS-5 2.4).
      await holdPricesForClose(client, auth.branchId);
      // FOR NO KEY UPDATE, not FOR UPDATE: the close publishes spares (data_change_cursor) while holding the day, and
      // another writer's foreign-key check needs KEY SHARE on it after its own cursor draw (pos-5-contract.md 21, QA F4).
      const locked = (await client.query<{ status: string }>({
        name: 'pos2-lock-day-by-id', text: 'SELECT status FROM pos_business_day WHERE id = $1 AND branch_id = $2 FOR NO KEY UPDATE', values: [id, auth.branchId],
      })).rows[0];
      if (!locked) throw new AppError(404, 'POS_BUSINESS_DAY_NOT_FOUND', 'Business day not found');
      if (locked.status !== 'OPEN') throw new AppError(409, 'DAY_NOT_OPEN', 'This business day is already closed');
      const { blockers, openCount } = await readDayBlockers(client, auth, id);
      const ridersOut = blockers.riders_out;
      if (openCount > 0) {
        throw new AppError(409, 'DAY_HAS_OPEN_ORDERS', 'Some orders of the day are not Done yet', {
          count: openCount, orders: blockers.open_orders.orders, blockers,
        });
      }
      const confirm = input.riders_out_confirm;
      const now = ridersOut.confirm;
      const confirmed = confirm !== undefined && now !== null && confirm.handovers === now.handovers && confirm.orders_due === now.orders_due
        && confirm.change_slips === now.change_slips && confirm.change_out === now.change_out && confirm.out_digest === now.out_digest;
      if (ridersOut.count > 0 && (!ridersOut.can_close_with_riders_out || !confirmed)) {
        throw new AppError(409, 'DAY_HAS_RIDERS_OUT', ridersOut.can_close_with_riders_out
          ? 'Riders are still out; confirm what carries over to the next day'
          : 'Riders are still out. A Manager or the Owner can close the day; what they owe carries to the next day', { blockers });
      }
      if (blockers.pending_approvals.count > 0) {
        throw new AppError(409, 'DAY_HAS_PENDING_APPROVALS', 'Requests are waiting for approval: an Owner or Manager must decide them, or the cashier withdraws his own', {
          blockers,
        });
      }
      if (blockers.unpaid_orders.count > 0) throw new AppError(409, 'DAY_HAS_UNPAID_ORDERS', 'Some orders of the day are not paid yet', { blockers });
      if (blockers.open_shifts.length > 0) throw new AppError(409, 'DAY_HAS_OPEN_SHIFTS', 'Some shifts of the day are still open', { blockers });
      const before = (await readDay(client, auth.branchId, id))!;
      if (ridersOut.count > 0 && now !== null) {
        // PKQ-43 (6.10, 2.2 notes): the confirmation, its money audit, then the close by the same user (one transaction).
        const figures = now;
        await client.query({
          name: 'pos4-insert-riders-carry',
          text: `INSERT INTO pos_day_riders_carry (business_day_id, branch_id, confirmed_by, handover_count, orders_due, change_count, change_out, out_digest)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          values: [id, auth.branchId, auth.userId, figures.handovers, figures.orders_due, figures.change_slips, figures.change_out, figures.out_digest],
        });
        await appendMoneyAudit(client, auth, {
          entityType: 'BUSINESS_DAY', entityId: id, action: 'CLOSE_RIDERS_OUT', before: null, after: { ...figures, riders: ridersOut.riders },
        });
      }
      // POS-5 (2.4 "Day close", PKQ-69): the day's unused spares WASTED ("Unused at day close") before the day row.
      await wasteDaySpares(client, auth, id);
      await client.query({ name: 'pos2-close-day', text: `UPDATE pos_business_day SET status = 'CLOSED', closed_by = $2 WHERE id = $1`, values: [id, auth.userId] });
      const day = (await readDay(client, auth.branchId, id))!;
      // POS-5 (11): "day closed" to the report holders (not the closer).
      await appendOutboxEvent(client, {
        eventType: DAY_CLOSED, branchId: auth.branchId, entityType: 'POS_BUSINESS_DAY', entityId: id, locationId: null,
        facts: dayClosedFacts.parse({ day_id: id, business_date: day.business_date, closed_by_name: (await userName(client, auth.userId)) || 'Cashier', closed_at: day.closed_at }),
        dedupeKey: `${DAY_CLOSED}:${id}`, actorId: auth.userId,
      });
      // Screens stay signed in through day close (owner 2026-12-11): no session is touched.
      await appendOrderAudit(client, auth, { entityType: 'DAY', entityId: id, action: 'DAY_CLOSE', before, after: day });
      return day;
    }));
  }

  /** POS-6 7.3 (R-108, P6-9): active departments with a link -> Inventory's count-state read contract since the day's opened_at. */
  async departmentCounts(dayId: string, auth: AuthContext): Promise<DepartmentCounts> {
    const db = readerFor(this.pool);
    const day = (await db.query<{ opened_at: string }>({
      name: 'pos6-day-opened', text: 'SELECT opened_at::text AS opened_at FROM pos_business_day WHERE id = $1 AND branch_id = $2', values: [dayId, auth.branchId],
    })).rows[0];
    if (!day) throw new AppError(404, 'POS_BUSINESS_DAY_NOT_FOUND', 'Business day not found');
    const departments = (await db.query<{ name: string; stock_location_id: string }>({
      name: 'pos6-linked-departments',
      text: `SELECT name, stock_location_id FROM pos_department WHERE branch_id = $1 AND active AND stock_location_id IS NOT NULL
             ORDER BY sort_order, lower(name), id`,
      values: [auth.branchId],
    })).rows;
    const states = await readCountStateForLocations(db, auth.branchId, departments.map(d => d.stock_location_id), day.opened_at);
    return {
      day_id: dayId,
      locations: states.map(state => ({
        department_names: departments.filter(d => d.stock_location_id === state.location_id).map(d => d.name),
        location_id: state.location_id, location_name: state.location_name, count: state.count,
      })),
    };
  }

  async listDays(query: DaysQuery, auth: AuthContext): Promise<Page<BusinessDay>> {
    const cursor = query.cursor ?? null;
    const rows = (await readerFor(this.pool).query<BusinessDay & { opened_at_text: string }>({
      name: 'pos2-days',
      text: `${DAY_SELECT.replace('SELECT d.id,', 'SELECT d.opened_at::text AS opened_at_text, d.id,')}
             WHERE d.branch_id = $1 AND ($2::timestamptz IS NULL OR (d.opened_at, d.id) < ($2::timestamptz, $3::uuid))
             ORDER BY d.opened_at DESC, d.id DESC LIMIT $4`,
      values: [auth.branchId, cursor?.[0] ?? null, cursor?.[1] ?? null, query.limit + 1],
    })).rows;
    return toPage(rows, query.limit, row => [row.opened_at_text, row.id], row => {
      const { opened_at_text: _text, ...day } = row;
      void _text;
      return day;
    });
  }

  /* ---------- orders (6.5 – 6.8) ---------- */

  /** The unit of work of 6.5 (12.4): idempotency lock -> createOrderInTransaction -> appendPosChanges -> COMMIT. */
  async createOrder(body: CreateOrderInput, retry: { key: string; hash: string }, auth: AuthContext, approvedBy: string | null = null): Promise<OrderAnswer> {
    return mapDeliveryAreaRace(this.pool, auth.branchId, body.delivery_area_id,
      () => this.orderUnitOfWork(auth, retry, client => createOrderInTransaction(client, { body, retry, approvedBy }, auth)));
  }

  /** Mahir 1.8 (B-6): the stored answer of this key and hash, read-only, or null (another hash: 409 IDEMPOTENCY_CONFLICT). */
  async findCreateReplay(retry: { key: string; hash: string }, auth: AuthContext): Promise<OrderAnswer | null> {
    return withRetriedTransaction(this.pool, async client => {
      const stored = await findRetryIdentity(client, auth, retry);
      return stored ? this.replayOrder(client, auth, stored) : null;
    });
  }

  private async replayOrder(client: PoolClient, auth: AuthContext, orderId: string): Promise<OrderAnswer> {
    // Replay: the stored order's current detail; no write, no event.
    const order = await readOrder(client, auth.branchId, orderId);
    if (!order) throw orderNotFound();
    return { order, menuVersion: await currentMenuVersion(client, auth.branchId), replay: true };
  }

  async addLines(orderId: string, body: AddLinesInput, retry: { key: string; hash: string }, auth: AuthContext): Promise<OrderAnswer> {
    return mapWaiterRace(this.pool, auth.branchId, () => this.orderUnitOfWork(auth, retry, client => addLinesInTransaction(client, { orderId, body, retry }, auth)));
  }

  /** CRM-6 (contract 4): no retry identity (the same customer again writes nothing); a change publishes the order and its open cards. */
  async setOrderCustomer(orderId: string, customerId: string | null, auth: AuthContext): Promise<PosOrder> {
    return mapWaiterRace(this.pool, auth.branchId, () => withRetriedTransaction(this.pool, async client => {
      const changed = await setOrderCustomerInTransaction(client, { orderId, customerId }, auth);
      if (!changed.live) return changed.order;
      const versions = await publish(client, auth.branchId, [changed.live.order], changed.live.tickets);
      return withVersions({ order: changed.order, menuVersion: '', live: changed.live }, versions).order;
    }));
  }

  private async orderUnitOfWork(auth: AuthContext, retry: { key: string; hash: string }, body: (client: PoolClient) => Promise<CreatedOrder>): Promise<OrderAnswer> {
    return mapMenuRace(this.pool, auth.branchId, () => withRetriedTransaction(this.pool, async client => {
      const stored = await claimRetryIdentity(client, auth, retry);
      if (stored) return this.replayOrder(client, auth, stored);
      const created = await body(client);
      const versions = await publish(client, auth.branchId, [created.live.order], created.live.tickets);
      const answer = withVersions(created, versions);
      return { order: answer.order, menuVersion: answer.menuVersion, replay: false };
    }));
  }

  async done(orderId: string, confirmNotReady: boolean, auth: AuthContext): Promise<PosOrder> {
    return withRetriedTransaction(this.pool, async client => {
      const locked = (await client.query<{ kitchen_status: string }>({
        name: 'pos2-lock-order-branch', text: 'SELECT kitchen_status FROM pos_order WHERE id = $1 AND branch_id = $2 FOR UPDATE', values: [orderId, auth.branchId],
      })).rows[0];
      if (!locked) throw orderNotFound();
      markRecordLocked(client, 'POS_ORDER', orderId);
      if (locked.kitchen_status === 'DONE') return (await readOrder(client, auth.branchId, orderId))!;
      const tickets = await lockOrderTickets(client, [orderId]);
      const open = openTicketsOf(tickets);
      if (open.length > 0 && !confirmNotReady) {
        throw new AppError(409, 'ORDER_NOT_READY', 'Some tickets are not marked Ready; confirm to hand over anyway', { tickets: open });
      }
      // R-39 (owner CONFIRMED 2026-12-11): the open lines count as Ready at hand-over, stamped with the cashier.
      const { forcedLineIds } = await markDoneInTransaction(client, auth, { orderId, kitchenStatusBefore: locked.kitchen_status, tickets });
      // POS-6 C3 (R-39): the forced lines deduct once, the cashier as actor (cause HANDOVER), before the live rows.
      await consumeReadyLines(client, auth, forcedLineIds, 'HANDOVER');
      const row = await readOrderRow(client, orderId);
      const cards = await readOrderCards(client, orderId);
      await publish(client, auth.branchId, [row], cards);
      return (await readOrder(client, auth.branchId, orderId))!;
    });
  }

  /**
   * POS-2 board list, widened by Mahir 2.3 (mahir-2-order-lists-contract.md 4): without from / to the day is the one
   * asked or the open / newest one (as before); with from / to no day unless one is asked.
   */
  async listOrders(query: OrdersQuery, auth: AuthContext): Promise<Page<PosOrderRow | PosOrderListRow | DeliveryListRow>> {
    const db = readerFor(this.pool);
    const dayId = await this.listDay(db, query, auth);
    if (dayId === undefined) return { rows: [], next_cursor: null };
    const full = query.view !== 'board';
    const rows = await readOrderList(db, auth.branchId, dayId, query, full, query.limit + 1);
    if (query.view === 'delivery') {
      const extra = await readDeliveryColumns(db, auth.branchId, rows.map(row => row.id));
      return toPage(rows, query.limit, row => [row.sort_text, row.id], row => ({ ...toListRow(row as FullDb), ...extra.get(row.id)! }));
    }
    return toPage(rows, query.limit, row => [row.sort_text, row.id], row => (full ? toListRow(row as FullDb) : toOrderRow(row)));
  }

  async orderSummary(filters: OrderFilters, auth: AuthContext): Promise<OrderListSummary> {
    const db = readerFor(this.pool);
    const dayId = await this.listDay(db, filters, auth);
    if (dayId === undefined) {
      return { count: 0, subtotal: '0.00', cancelled_total: '0.00', discount_total: '0.00', tax_amount: '0.00', delivery_charge: '0.00',
        grand_total: '0.00', paid: '0.00', due: '0.00' };
    }
    return readOrderSummary(db, auth.branchId, dayId, filters);
  }

  /** UI Counter 5: the chips of the Delivery orders table; null: no business day yet. */
  async deliveryCounts(filters: OrderFilters, auth: AuthContext): Promise<DeliveryCounts | null> {
    const db = readerFor(this.pool);
    const dayId = await this.listDay(db, filters, auth);
    return dayId === undefined ? null : readDeliveryCounts(db, auth.branchId, dayId, filters);
  }

  async exportOrders(filters: OrderFilters, cap: number, auth: AuthContext): Promise<PosOrderListRow[]> {
    const db = readerFor(this.pool);
    const dayId = await this.listDay(db, filters, auth);
    if (dayId === undefined) return [];
    return (await readOrderList(db, auth.branchId, dayId, filters, true, cap + 1)).map(row => toListRow(row as FullDb));
  }

  async listCancellations(query: CancellationsQuery, auth: AuthContext): Promise<Page<OrderCancellationRow>> {
    const db = readerFor(this.pool);
    const dayId = await this.listDay(db, query, auth);
    if (dayId === undefined) return { rows: [], next_cursor: null };
    const rows = await readCancellationList(db, auth.branchId, dayId, query, query.limit + 1);
    return toPage(rows, query.limit, row => [row.sort_text, row.id], ({ sort_text: _sortText, ...row }) => { void _sortText; return row; });
  }

  /** Mahir parity 2.4: Item history (order-history-sql.ts), with the server time. */
  async orderHistory(orderId: string, auth: AuthContext) {
    const db = readerFor(this.pool);
    const history = await readOrderHistory(db, auth.branchId, orderId);
    if (!history) return null;
    const now = (await db.query<{ t: string }>({ name: 'pos4-server-time', text: `SELECT ${ts('clock_timestamp()')} AS t` })).rows[0]!.t;
    return { ...history, server_time: now };
  }

  /** The day filter of a list: the one asked; with from / to none (null); else the open / newest day (undefined: no day yet). */
  private async listDay(db: Db, query: { day_id?: string | undefined; from?: string | undefined }, auth: AuthContext): Promise<string | null | undefined> {
    if (query.day_id !== undefined) return query.day_id;
    if (query.from !== undefined) return null;
    return (await defaultDayId(db, auth.branchId)) ?? undefined;
  }

  async getOrder(id: string, auth: AuthContext): Promise<PosOrder> {
    const order = await readOrder(readerFor(this.pool), auth.branchId, id);
    if (!order) throw orderNotFound();
    return order;
  }

  /* ---------- availability (6.9) and settings (6.10) ---------- */

  async setAvailability(itemId: string, available: boolean, auth: AuthContext): Promise<Versioned<MenuItemRow>> {
    // POS-1 write rules: the menu version first, the change, menu_audit, the MENU live change; same value -> nothing written.
    return menuWrite(this.pool, auth, async (client, menuVersion) => {
      const current = (await client.query<{ available: boolean }>({
        name: 'pos2-lock-item', text: 'SELECT available FROM menu_item WHERE id = $1 AND branch_id = $2 FOR UPDATE', values: [itemId, auth.branchId],
      })).rows[0];
      if (!current) throw itemNotFound();
      if (current.available === available) return new Unchanged((await loadItemRow(client, auth.branchId, itemId))!);
      await client.query({ name: 'pos2-set-available', text: 'UPDATE menu_item SET available = $2 WHERE id = $1', values: [itemId, available] });
      await appendMenuAudit(client, auth, {
        entityType: 'ITEM', entityId: itemId, action: 'UPDATE', menuVersion, before: { available: current.available }, after: { available },
      });
      return (await loadItemRow(client, auth.branchId, itemId))!;
    });
  }

  /** Mahir 8.5 (contract 3): the three keys, for the setting screen. */
  getSettings(auth: AuthContext): Promise<OrderSettings> {
    return readSettings(readerFor(this.pool), auth.branchId);
  }

  /** POS-2 (6.10) + Mahir 1.3 (6.3): the row locked, the changed keys written and audited (before / after: those keys only). */
  async updateSettings(input: SettingsInput, auth: AuthContext): Promise<OrderSettings> {
    return withRetriedTransaction(this.pool, async client => {
      const before = await readSettings(client, auth.branchId, true);
      const after: OrderSettings = {
        late_after_minutes: input.late_after_minutes ?? before.late_after_minutes, car_service_enabled: input.car_service_enabled ?? before.car_service_enabled,
        delivery_limit_minutes: input.delivery_limit_minutes ?? before.delivery_limit_minutes,
      };
      const changed = (['late_after_minutes', 'car_service_enabled', 'delivery_limit_minutes'] as const).filter(field => after[field] !== before[field]);
      if (changed.length === 0) return after;
      await client.query({
        name: 'mahir13-upsert-setting',
        text: `INSERT INTO pos_setting AS s (branch_id, late_after_minutes, car_service_enabled, delivery_limit_minutes, updated_by) VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (branch_id) DO UPDATE SET late_after_minutes = EXCLUDED.late_after_minutes, car_service_enabled = EXCLUDED.car_service_enabled,
                 delivery_limit_minutes = EXCLUDED.delivery_limit_minutes, updated_by = EXCLUDED.updated_by`,
        values: [auth.branchId, after.late_after_minutes, after.car_service_enabled, after.delivery_limit_minutes, auth.userId],
      });
      const pick = (settings: OrderSettings) => Object.fromEntries(changed.map(field => [field, settings[field]]));
      await appendOrderAudit(client, auth, { entityType: 'SETTING', entityId: null, action: 'UPDATE', before: pick(before), after: pick(after) });
      return after;
    });
  }

  /* ---------- department screens (6.11) ---------- */

  async board(departmentId: string | null, stationDepartment: string | null, auth: AuthContext): Promise<KdsBoard> {
    const db = readerFor(this.pool);
    const scope = stationDepartment ?? departmentId;
    const head = (await db.query<{ departments: { id: string; name: string; active: boolean }[]; server_time: string }>({
      name: 'pos2-board-head',
      text: `SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'active', active) ORDER BY sort_order, lower(name), id)
                              FROM pos_department WHERE branch_id = $1 AND (active OR id = $2::uuid)), '[]'::jsonb) AS departments,
                    ${ts('clock_timestamp()')} AS server_time`,
      values: [auth.branchId, scope],
    })).rows[0]!;
    const department = scope ? head.departments.find(d => d.id === scope) : null;
    if (scope && !department) throw new AppError(404, 'POS_DEPARTMENT_NOT_FOUND', 'Department not found');
    const departments = (stationDepartment ? head.departments.filter(d => d.id === stationDepartment) : head.departments.filter(d => d.active))
      .map(d => ({ id: d.id, name: d.name }));
    const day = (await db.query<{ id: string; business_date: string; status: 'OPEN' | 'CLOSED' }>({
      name: 'pos2-board-day',
      text: `SELECT id, to_char(business_date, 'YYYY-MM-DD') AS business_date, status FROM pos_business_day WHERE branch_id = $1
             ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1`,
      values: [auth.branchId],
    })).rows[0] ?? null;
    const cards = await readBoardCards(db, auth.branchId, scope);
    return {
      server_time: head.server_time, late_after_minutes: await readLateAfterMinutes(db, auth.branchId),
      department: department ? { id: department.id, name: department.name } : null, departments, day,
      open: cards.open.slice(0, 500), recent_ready: cards.ready, truncated: cards.open.length > 500,
      // POS-5 (6.13): the department's OPEN spares (a STATION: its own).
      spares: await readOpenSpares(db, auth.branchId, scope),
    };
  }

  async ticket(id: string, departmentScope: string | null, auth: AuthContext): Promise<KdsTicket> {
    const db = readerFor(this.pool);
    await this.ticketInScope(db, id, departmentScope, auth);
    return (await readCards(db, [id]))[0]!;
  }

  /** The ticket of the branch (404) and, for a STATION, of its department (TicketOutOfScope). */
  private async ticketInScope(db: Db, id: string, departmentScope: string | null, auth: AuthContext): Promise<{ order_id: string; department_id: string }> {
    const ticket = (await db.query<{ order_id: string; department_id: string }>({
      name: 'pos2-ticket-scope', text: 'SELECT order_id, department_id FROM kds_ticket WHERE id = $1 AND branch_id = $2', values: [id, auth.branchId],
    })).rows[0];
    if (!ticket) throw ticketNotFound();
    if (departmentScope !== null && ticket.department_id !== departmentScope) throw new TicketOutOfScope();
    return ticket;
  }

  /* ---------- POS-5 department screen: "Seen" (6.8) and "Use spare" (6.13) ---------- */

  ackCancel(id: string, departmentScope: string | null, auth: AuthContext): Promise<{ ticket: KdsTicket | null }> {
    return ackCancel(this.pool, auth, id, departmentScope);
  }

  useSpare(id: string, lineId: string, departmentScope: string | null, auth: AuthContext): Promise<{ ticket: KdsTicket; spare: Spare }> {
    return useSpare(this.pool, auth, id, lineId, departmentScope);
  }

  /** Ready / take back (2.4, 6.11): per line or the whole ticket; nothing to change -> the current card, no write, no event. */
  async markLines(action: 'READY' | 'RECALL', id: string, lineIds: string[] | undefined, departmentScope: string | null, auth: AuthContext): Promise<KdsTicket> {
    return withRetriedTransaction(this.pool, async client => {
      const { order_id: orderId } = await this.ticketInScope(client, id, departmentScope, auth);
      const order = (await client.query<{ kitchen_status: string }>({
        name: 'pos2-lock-order-for-ticket', text: 'SELECT kitchen_status FROM pos_order WHERE id = $1 FOR UPDATE', values: [orderId],
      })).rows[0]!;
      const ticket = (await client.query<{ status: string }>({
        name: 'pos2-lock-ticket', text: 'SELECT status FROM kds_ticket WHERE id = $1 FOR UPDATE', values: [id],
      })).rows[0]!;
      markRecordLocked(client, 'POS_ORDER', orderId);
      markRecordLocked(client, 'KDS_TICKET', id);
      if (order.kitchen_status === 'DONE') throw orderDone();
      const lines = (await client.query<{ id: string; status: string }>({
        name: 'pos2-ticket-lines', text: 'SELECT id, status FROM pos_order_line WHERE ticket_id = $1 ORDER BY line_no', values: [id],
      })).rows;
      if (lineIds) {
        const own = new Set(lines.map(line => line.id));
        const foreign = lineIds.map((lineId, index) => ({ lineId, index })).filter(entry => !own.has(entry.lineId));
        if (foreign.length > 0) {
          throw new z.ZodError(foreign.map(entry => ({ code: 'custom' as const, path: ['line_ids', entry.index], message: 'not a line of this ticket', input: undefined })));
        }
      }
      const chosen = new Set(lineIds ?? lines.map(line => line.id));
      const from = action === 'READY' ? 'NEW' : 'READY';
      const changing = lines.filter(line => chosen.has(line.id) && line.status === from).map(line => line.id);
      if (changing.length === 0) return (await readCards(client, [id]))[0]!;
      if (action === 'RECALL') {
        // POS-5 (5.3, revision 3, Master): a Ready whose food became a spare (part of the line cancelled after Ready) or came from one is not taken back.
        const tied = (await client.query<{ id: string }>({
          name: 'pos5-takeback-tied',
          text: `SELECT l.id FROM pos_order_line l WHERE l.id = ANY($1::uuid[])
                   AND (EXISTS (SELECT 1 FROM pos_spare sp JOIN pos_cancellation_line cl ON cl.id = sp.cancellation_line_id WHERE cl.line_id = l.id)
                        OR EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = l.id AND u.ready_seq = l.ready_seq))
                 ORDER BY l.id`,
          values: [changing],
        })).rows.map(row => row.id);
        if (tied.length > 0) {
          throw new AppError(409, 'READY_TAKEBACK_SPARE_EXISTS', 'This Ready is not taken back: its food became a spare or came from one', { line_ids: tied });
        }
      }
      await client.query(action === 'READY'
        ? {
          name: 'pos2-lines-ready',
          text: `UPDATE pos_order_line SET status = 'READY', ready_seq = ready_seq + 1, ready_at = clock_timestamp(), ready_by = $2
                 WHERE id = ANY($1::uuid[]) AND status = 'NEW'`,
          values: [changing, auth.userId],
        }
        : {
          name: 'pos2-lines-recall',
          text: `UPDATE pos_order_line SET status = 'NEW', ready_at = NULL, ready_by = NULL WHERE id = ANY($1::uuid[]) AND status = 'READY'`,
          values: [changing],
        });
      const stillNew = lines.some(line => (line.status === 'NEW' && !(action === 'READY' && changing.includes(line.id)))
        || (action === 'RECALL' && changing.includes(line.id)));
      if (action === 'READY' && !stillNew && ticket.status === 'NEW') {
        await client.query({
          name: 'pos2-ticket-ready', text: `UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE id = $1`,
          values: [id, auth.userId],
        });
      } else if (action === 'RECALL' && ticket.status === 'READY') {
        await client.query({
          name: 'pos2-ticket-recall', text: `UPDATE kds_ticket SET status = 'NEW', ready_at = NULL, ready_by = NULL WHERE id = $1`, values: [id],
        });
      }
      const anyNew = (await client.query<{ any_new: boolean }>({
        name: 'pos2-order-any-new', text: `SELECT EXISTS (SELECT 1 FROM kds_ticket WHERE order_id = $1 AND status = 'NEW') AS any_new`, values: [orderId],
      })).rows[0]!.any_new;
      if (order.kitchen_status === 'IN_KITCHEN' && !anyNew) {
        await client.query({ name: 'pos2-order-ready', text: `UPDATE pos_order SET kitchen_status = 'READY', ready_at = clock_timestamp() WHERE id = $1`, values: [orderId] });
      } else if (order.kitchen_status === 'READY' && anyNew) {
        await client.query({ name: 'pos2-order-back', text: `UPDATE pos_order SET kitchen_status = 'IN_KITCHEN', ready_at = NULL WHERE id = $1`, values: [orderId] });
      }
      // POS-6 C1 / C2: one stock call for the changed lines, after POS's line, ticket and order updates and before its audit and live rows.
      if (action === 'READY') await consumeReadyLines(client, auth, changing, 'READY');
      else await reverseTakenBackLines(client, auth, changing);
      await appendTicketAudit(client, auth, id, orderId, action, [...changing].sort());
      const row = await readOrderRow(client, orderId);
      const card = (await readCards(client, [id]))[0]!;
      const versions = await publish(client, auth.branchId, [row], [card]);
      return withVersion(card, versions);
    });
  }
}
