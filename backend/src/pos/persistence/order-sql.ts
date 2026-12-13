import type { PoolClient } from 'pg';
import type {
  BusinessDay, KdsTicket, KdsTicketLine, OrderLine, OrderTicket, PosOrder, PosOrderFull, PosOrderRow,
} from '../domain/order-types.js';
import type { DeliveryChargeChange } from '../domain/rider-types.js';
import { readOrderCreditRequest } from './credit-request-sql.js';
import { brief, readHandoversOfOrders } from './rider-sql.js';
import { ts } from './sql-time.js';

export { ts };

export type Db = Pick<PoolClient, 'query'>;

/**
 * POS-2 read statements (docs/engineering/pos-2-contract.md 6.3, 6.8, 6.11).
 * Every time is formatted by the database in ONE way (ISO, UTC, microseconds),
 * so an answer built from a save's own RETURNING values equals the read API's.
 */

/** The POS board row (PosOrderRow = the POS_ORDER live fields). */
export const ORDER_ROW_SELECT = `SELECT o.id, o.order_number::text AS order_number, o.business_day_id, o.token_no, o.order_type,
  tb.name AS table_name, o.customer_name, c.name AS counter_name, o.kitchen_status,
  tk.total AS tickets_total, tk.ready AS tickets_ready, o.items_total::text AS items_total,
  ${ts('o.created_at')} AS created_at, ${ts('o.ready_at')} AS ready_at, ${ts('o.done_at')} AS done_at,
  CASE WHEN o.paid_at IS NOT NULL THEN 'PAID'
       WHEN EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = o.id AND r.status = 'PENDING') THEN 'APPROVAL_PENDING'
       WHEN rh.status = 'OUT' THEN 'WITH_RIDER'
       ELSE 'UNPAID' END AS payment_state,
  rh.rider_id,
  o.live_version::text AS live_version`;
/** POS-4 (pos-4-contract.md 11.1): the order's hand-over (unique per order), for WITH_RIDER and rider_id. */
export const ORDER_ROW_FROM = `FROM pos_order o
  JOIN pos_counter c ON c.id = o.pos_counter_id
  LEFT JOIN pos_table tb ON tb.id = o.pos_table_id
  LEFT JOIN pos_rider_handover rh ON rh.order_id = o.id
  CROSS JOIN LATERAL (SELECT count(*)::int AS total, count(*) FILTER (WHERE t.status = 'READY')::int AS ready
                      FROM kds_ticket t WHERE t.order_id = o.id) tk`;

export interface OrderRowDb extends Omit<PosOrderRow, 'order_number'> { order_number: string }
export const toOrderRow = (row: OrderRowDb): PosOrderRow => ({
  id: row.id, order_number: Number(row.order_number), business_day_id: row.business_day_id, token_no: row.token_no,
  order_type: row.order_type, table_name: row.table_name, customer_name: row.customer_name, counter_name: row.counter_name,
  kitchen_status: row.kitchen_status, tickets_total: row.tickets_total, tickets_ready: row.tickets_ready, items_total: row.items_total,
  created_at: row.created_at, ready_at: row.ready_at, done_at: row.done_at, payment_state: row.payment_state, rider_id: row.rider_id,
  live_version: row.live_version,
});

/** The extra header fields of the order detail. */
const ORDER_DETAIL_SELECT = `${ORDER_ROW_SELECT}, o.pos_table_id, o.pos_counter_id, o.customer_phone, o.delivery_address, o.taken_by,
  tu.display_name AS taken_by_name, du.display_name AS done_by_name, o.last_batch_no,
  (SELECT jsonb_build_object('id', b.id, 'bill_number', b.bill_number, 'total', b.total::text, 'paid_at', ${ts('b.paid_at')})
     FROM pos_bill b WHERE b.order_id = o.id) AS bill,
  CASE WHEN da.id IS NULL THEN NULL ELSE jsonb_build_object('id', da.id, 'name', da.name, 'name_ur', da.name_ur) END AS delivery_area,
  o.area_delivery_charge::text AS area_delivery_charge, pos_order_delivery_charge(o.id)::numeric(14,2)::text AS delivery_charge,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('change_no', dc.change_no, 'old_charge', dc.old_charge::text, 'new_charge', dc.new_charge::text,
              'reason', dc.reason, 'changed_by_name', cu.display_name, 'changed_at', ${ts('dc.changed_at')}) ORDER BY dc.change_no)
            FROM pos_delivery_charge_change dc JOIN app_user cu ON cu.id = dc.changed_by WHERE dc.order_id = o.id), '[]'::jsonb)
    AS delivery_charge_changes`;
const ORDER_DETAIL_FROM = `${ORDER_ROW_FROM}
  JOIN app_user tu ON tu.id = o.taken_by
  LEFT JOIN app_user du ON du.id = o.done_by
  LEFT JOIN pos_delivery_area da ON da.id = o.delivery_area_id`;

/** The order's lines in line_no order (parts right after their deal). */
const LINES_SQL = `SELECT l.id, l.batch_no, l.line_no, l.line_kind AS kind, l.parent_line_id, l.menu_item_id, l.menu_item_size_id, l.deal_part_id,
  l.department_id, l.ticket_id, l.item_name, l.item_name_ur, l.size_name, l.size_name_ur, l.part_label, l.quantity,
  l.unit_price::text AS unit_price, l.addons_unit_total::text AS addons_unit_total, l.line_total::text AS line_total,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('addon_id', a.addon_id, 'name', a.name, 'name_ur', a.name_ur, 'unit_price', a.unit_price::text)
                             ORDER BY a.sort_order, a.name) FROM pos_order_line_addon a WHERE a.line_id = l.id), '[]'::jsonb) AS addons,
  l.instruction, l.status, ${ts('l.ready_at')} AS ready_at, u.display_name AS ready_by_name
FROM pos_order_line l LEFT JOIN app_user u ON u.id = l.ready_by
WHERE l.order_id = $1 ORDER BY l.line_no`;

/** The order's tickets: batch, then department name. */
const TICKETS_SQL = `SELECT t.id, t.department_id, d.name AS department_name, t.batch_no, t.status, ${ts('t.created_at')} AS created_at,
  ${ts('t.ready_at')} AS ready_at, u.display_name AS ready_by_name, t.live_version::text AS live_version
FROM kds_ticket t JOIN pos_department d ON d.id = t.department_id LEFT JOIN app_user u ON u.id = t.ready_by
WHERE t.order_id = $1 ORDER BY t.batch_no, lower(d.name) COLLATE "C", t.id`;

/** The order of tickets in a built answer: the same as TICKETS_SQL. */
export function ticketOrder(a: Pick<OrderTicket, 'batch_no' | 'department_name' | 'id'>, b: Pick<OrderTicket, 'batch_no' | 'department_name' | 'id'>): number {
  if (a.batch_no !== b.batch_no) return a.batch_no - b.batch_no;
  const an = Buffer.from(a.department_name.toLowerCase());
  const bn = Buffer.from(b.department_name.toLowerCase());
  return Buffer.compare(an, bn) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** One order of the branch with its lines and tickets, or null. */
export async function readOrder(db: Db, branchId: string, id: string): Promise<PosOrderFull | null> {
  const header = (await db.query<OrderRowDb & Omit<PosOrder, keyof PosOrderRow | 'lines' | 'tickets' | 'credit_request' | 'rider_handover'>
    & { delivery_charge_changes: DeliveryChargeChange[] }>({
    name: 'pos2-order-detail', text: `${ORDER_DETAIL_SELECT} ${ORDER_DETAIL_FROM} WHERE o.id = $1 AND o.branch_id = $2`, values: [id, branchId],
  })).rows[0];
  if (!header) return null;
  const lines = (await db.query<OrderLine>({ name: 'pos2-order-lines', text: LINES_SQL, values: [id] })).rows;
  const tickets = (await db.query<OrderTicket>({ name: 'pos2-order-tickets', text: TICKETS_SQL, values: [id] })).rows;
  const creditRequest = await readOrderCreditRequest(db, id);
  const handover = header.rider_id ? (await readHandoversOfOrders(db, [id]))[0] ?? null : null;
  return {
    ...toOrderRow(header), pos_table_id: header.pos_table_id, pos_counter_id: header.pos_counter_id, customer_phone: header.customer_phone,
    delivery_address: header.delivery_address, taken_by: header.taken_by, taken_by_name: header.taken_by_name, done_by_name: header.done_by_name,
    last_batch_no: header.last_batch_no, lines, tickets, bill: header.bill, credit_request: creditRequest,
    delivery_area: header.delivery_area, area_delivery_charge: header.area_delivery_charge, delivery_charge: header.delivery_charge,
    delivery_charge_changes: header.delivery_charge_changes, rider_handover: handover ? brief(handover) : null,
  };
}

/** One board row by id (in the save's transaction: its own writes). */
export async function readOrderRow(db: Db, id: string): Promise<PosOrderRow> {
  const row = (await db.query<OrderRowDb>({ name: 'pos2-order-row', text: `${ORDER_ROW_SELECT} ${ORDER_ROW_FROM} WHERE o.id = $1`, values: [id] })).rows[0];
  if (!row) throw new Error('Order row not found');
  return toOrderRow(row);
}

/**
 * The department ticket card (6.11 reference statement): token, order type and
 * table; lines with size, deal and part, add-on names and instruction; no price,
 * no customer name, phone or address.
 */
const CARD_SELECT = `SELECT t.id, o.id AS order_id, o.order_number::text AS order_number, o.token_no, o.order_type, tb.name AS table_name,
  t.department_id, d.name AS department_name, t.batch_no, t.status, o.kitchen_status = 'DONE' AS order_done,
  ${ts('t.created_at')} AS sent_at, ${ts('t.ready_at')} AS ready_at,
  (SELECT jsonb_agg(jsonb_build_object(
      'id', l.id, 'kind', l.line_kind, 'item_name', l.item_name, 'item_name_ur', l.item_name_ur,
      'size_name', l.size_name, 'size_name_ur', l.size_name_ur, 'quantity', l.quantity,
      'deal_name', p.item_name, 'deal_name_ur', p.item_name_ur, 'part_label', l.part_label,
      'addons', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.name, 'name_ur', a.name_ur) ORDER BY a.sort_order, a.name)
                          FROM pos_order_line_addon a WHERE a.line_id = l.id), '[]'::jsonb),
      'instruction', l.instruction, 'status', l.status) ORDER BY l.line_no)
    FROM pos_order_line l LEFT JOIN pos_order_line p ON p.id = l.parent_line_id WHERE l.ticket_id = t.id) AS lines,
  t.live_version::text AS live_version
FROM kds_ticket t
JOIN pos_order o ON o.id = t.order_id
JOIN pos_department d ON d.id = t.department_id
LEFT JOIN pos_table tb ON tb.id = o.pos_table_id`;

interface CardDb extends Omit<KdsTicket, 'order_number' | 'lines'> { order_number: string; lines: KdsTicketLine[] | null }
const toCard = (row: CardDb): KdsTicket => ({
  id: row.id, order_id: row.order_id, order_number: Number(row.order_number), token_no: row.token_no, order_type: row.order_type,
  table_name: row.table_name, department_id: row.department_id, department_name: row.department_name, batch_no: row.batch_no,
  status: row.status, order_done: row.order_done, sent_at: row.sent_at, ready_at: row.ready_at, lines: row.lines ?? [], live_version: row.live_version,
});

/** Board statements (two prepared statements, one department / all departments; 6.11). */
const BOARD_OPEN_DEPT = `${CARD_SELECT} WHERE t.branch_id = $1 AND t.status = 'NEW' AND t.department_id = $2 ORDER BY t.created_at, t.id LIMIT 501`;
const BOARD_OPEN_ALL = `${CARD_SELECT} WHERE t.branch_id = $1 AND t.status = 'NEW' ORDER BY t.created_at, t.id LIMIT 501`;
const BOARD_READY_DEPT = `${CARD_SELECT} WHERE t.branch_id = $1 AND t.status = 'READY' AND o.kitchen_status <> 'DONE' AND t.department_id = $2
  ORDER BY t.ready_at DESC, t.id DESC LIMIT 20`;
const BOARD_READY_ALL = `${CARD_SELECT} WHERE t.branch_id = $1 AND t.status = 'READY' AND o.kitchen_status <> 'DONE'
  ORDER BY t.ready_at DESC, t.id DESC LIMIT 20`;

export async function readBoardCards(db: Db, branchId: string, departmentId: string | null): Promise<{ open: KdsTicket[]; ready: KdsTicket[] }> {
  const open = departmentId
    ? await db.query<CardDb>({ name: 'pos2-board-open-dept', text: BOARD_OPEN_DEPT, values: [branchId, departmentId] })
    : await db.query<CardDb>({ name: 'pos2-board-open-all', text: BOARD_OPEN_ALL, values: [branchId] });
  const ready = departmentId
    ? await db.query<CardDb>({ name: 'pos2-board-ready-dept', text: BOARD_READY_DEPT, values: [branchId, departmentId] })
    : await db.query<CardDb>({ name: 'pos2-board-ready-all', text: BOARD_READY_ALL, values: [branchId] });
  return { open: open.rows.map(toCard), ready: ready.rows.map(toCard) };
}

/** Cards by ticket id (a save's tickets), in id order. */
export async function readCards(db: Db, ticketIds: string[]): Promise<KdsTicket[]> {
  if (ticketIds.length === 0) return [];
  const result = await db.query<CardDb>({ name: 'pos2-cards-by-id', text: `${CARD_SELECT} WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`, values: [ticketIds] });
  return result.rows.map(toCard);
}

/** Every card of an order (Done). */
export async function readOrderCards(db: Db, orderId: string): Promise<KdsTicket[]> {
  const result = await db.query<CardDb>({ name: 'pos2-cards-by-order', text: `${CARD_SELECT} WHERE t.order_id = $1 ORDER BY t.id`, values: [orderId] });
  return result.rows.map(toCard);
}

/** The business day shape (6.2). */
export const DAY_SELECT = `SELECT d.id, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, d.status, d.last_token,
  ou.display_name AS opened_by_name, ${ts('d.opened_at')} AS opened_at, cu.display_name AS closed_by_name, ${ts('d.closed_at')} AS closed_at,
  (SELECT count(*)::int FROM pos_order o WHERE o.business_day_id = d.id) AS order_count,
  (SELECT count(*)::int FROM pos_order o WHERE o.business_day_id = d.id AND o.kitchen_status <> 'DONE') AS open_order_count,
  (SELECT jsonb_build_object('handovers', k.handover_count, 'orders_due', k.orders_due::text, 'change_slips', k.change_count,
            'change_out', k.change_out::text, 'confirmed_by_name', ku.display_name)
     FROM pos_day_riders_carry k JOIN app_user ku ON ku.id = k.confirmed_by WHERE k.business_day_id = d.id) AS riders_carried
FROM pos_business_day d JOIN app_user ou ON ou.id = d.opened_by LEFT JOIN app_user cu ON cu.id = d.closed_by`;

export async function readDay(db: Db, branchId: string, id: string): Promise<BusinessDay | null> {
  return (await db.query<BusinessDay>({ name: 'pos2-day-by-id', text: `${DAY_SELECT} WHERE d.id = $1 AND d.branch_id = $2`, values: [id, branchId] })).rows[0] ?? null;
}

export async function readOpenDay(db: Db, branchId: string): Promise<BusinessDay | null> {
  return (await db.query<BusinessDay>({ name: 'pos2-day-open', text: `${DAY_SELECT} WHERE d.branch_id = $1 AND d.status = 'OPEN'`, values: [branchId] })).rows[0] ?? null;
}

/** late_after_minutes of the branch (15 before the first setting). */
export async function readLateAfterMinutes(db: Db, branchId: string): Promise<number> {
  const row = (await db.query<{ late_after_minutes: number }>({
    name: 'pos2-late-minutes', text: 'SELECT late_after_minutes FROM pos_setting WHERE branch_id = $1', values: [branchId],
  })).rows[0];
  return row?.late_after_minutes ?? 15;
}
