import type { PoolClient } from 'pg';
import type {
  BusinessDay, KdsTicket, KdsTicketLine, OrderLine, OrderSettings, OrderTicket, PosOrder, PosOrderFull, PosOrderRow,
} from '../domain/order-types.js';
import { billLabel } from '../domain/bill-tax.js';
import { SETTINGS_AT_START } from '../domain/order-types.js';
import type { DeliveryChargeChange, DeliveryCorrection } from '../domain/rider-types.js';
import { NOT_CANCELLED_WHOLE } from './customer-figures-sql.js';
import { readOrderCreditRequest } from './credit-request-sql.js';
import { newestUnpaidPrint, readCancellations, readDiscounts, readOrderApprovalRequest, readOrderFigures, readRefundBriefsOfOrder } from './pos5-sql.js';
import { brief, readHandoversOfOrders } from './rider-sql.js';
import { ts } from './sql-time.js';

export { ts };

export type Db = Pick<PoolClient, 'query'>;

/**
 * POS-2 read statements (docs/engineering/pos-2-contract.md 6.3, 6.8, 6.11).
 * Every time is formatted by the database in ONE way (ISO, UTC, microseconds),
 * so an answer built from a save's own RETURNING values equals the read API's.
 */

/**
 * The order's money (one source for the board row and the order lists), as readOrderFigures (pos5-sql.ts): the bill's
 * figures when paid, the hand-over's while it is OUT unpaid, else the order's money now through the database's own
 * functions (pos_order_cancelled_total, pos_order_discount_total, pos_order_delivery_charge, pos_bill_tax: computeBill's
 * twin). A deliberate copy of readOrderFigures' bill figures, in SQL so a list can show, filter and sum them in one
 * statement: change both together. Agreement tests: mahir-2-order-lists-postgres.test.ts ("agrees with
 * readOrderFigures") and orders-list-amount-postgres.test.ts. Needs `o` and `rh`; gives `b` (the bill), `fs`, `lv`.
 * An unpaid order cancelled whole owes nothing: its delivery charge counts 0 too (the amount the approval showed).
 * OFFSET 0: the planner then runs each function once per order, not once per use of its result (measured: half the time).
 */
const ORDER_MONEY_FROM = `
  LEFT JOIN pos_bill b ON b.order_id = o.id
  CROSS JOIN LATERAL (SELECT CASE WHEN b.id IS NOT NULL THEN 'BILL' WHEN rh.status = 'OUT' AND NOT rh.paid_before THEN 'HANDOVER' ELSE 'NOW' END AS src) fs
  LEFT JOIN LATERAL (
    SELECT n.cancelled, n.discount, n.delivery, t.tax, n.base + CASE WHEN st.tax_mode = 'EXCLUSIVE' THEN t.tax ELSE 0 END AS total,
           CASE WHEN st.digital_tax_rate IS NOT NULL THEN n.base + CASE WHEN st.tax_mode = 'EXCLUSIVE' THEN pos_bill_tax(n.base, st.tax_mode, st.digital_tax_rate) ELSE 0 END END AS digital
    FROM (SELECT q.c AS cancelled, q.d AS discount, q.dc AS delivery, o.items_total - q.c + q.dc - q.d AS base
          FROM (SELECT pos_order_cancelled_total(o.id) AS c, pos_order_discount_total(o.id) AS d, CASE WHEN ${NOT_CANCELLED_WHOLE} THEN pos_order_delivery_charge(o.id) ELSE 0 END AS dc OFFSET 0) q) n
    LEFT JOIN pos_setting st ON st.branch_id = o.branch_id
    CROSS JOIN LATERAL (SELECT COALESCE(pos_bill_tax(n.base, st.tax_mode, st.tax_rate), 0) AS tax) t
    WHERE fs.src = 'NOW') lv ON true`;
/** What the bill says, or would say now (over ORDER_ROW_FROM). */
export const ORDER_GRAND = `CASE fs.src WHEN 'BILL' THEN b.total WHEN 'HANDOVER' THEN rh.amount_due ELSE lv.total END`;
/** Mahir 11.3: the same when an order not paid yet is paid digitally; null with one rate or when paid (figures.digital_total). */
export const ORDER_DIGITAL = `CASE fs.src WHEN 'HANDOVER' THEN rh.digital_due WHEN 'NOW' THEN lv.digital END`;

/** The POS board row (PosOrderRow = the POS_ORDER live fields). `grand_total`: the bill's amount (ORDER_GRAND). */
export const ORDER_ROW_SELECT = `SELECT o.id, o.order_number::text AS order_number, o.business_day_id, o.token_no, o.order_type,
  tb.name AS table_name, COALESCE(o.customer_name, od.customer_name) AS customer_name, c.name AS counter_name, o.kitchen_status,
  tk.total AS tickets_total, tk.ready AS tickets_ready, (o.items_total - pos_order_cancelled_total(o.id))::numeric(14,2)::text AS items_total,
  (${ORDER_GRAND})::numeric(14,2)::text AS grand_total,
  ${ts('o.created_at')} AS created_at, ${ts('o.ready_at')} AS ready_at, ${ts('o.done_at')} AS done_at,
  CASE WHEN EXISTS (SELECT 1 FROM pos_cancellation cw WHERE cw.order_id = o.id AND cw.scope = 'ORDER') THEN 'CANCELLED'
       WHEN rh.status = 'WRITTEN_OFF' THEN 'WRITTEN_OFF'
       WHEN o.paid_at IS NOT NULL THEN 'PAID'
       WHEN EXISTS (SELECT 1 FROM pos_credit_request r WHERE r.order_id = o.id AND r.status = 'PENDING') THEN 'APPROVAL_PENDING'
       WHEN rh.status = 'OUT' THEN 'WITH_RIDER'
       ELSE 'UNPAID' END AS payment_state,
  rh.rider_id,
  (SELECT ar.kind FROM pos_approval_request ar WHERE ar.order_id = o.id AND ar.status = 'PENDING') AS pending_approval,
  o.order_reference, o.customer_id, o.waiter_id, w.name AS waiter_name, o.covers::int AS covers,
  pos_order_planned_rider(o.id) AS planned_rider_id,
  CASE WHEN o.paid_at IS NULL AND ${NOT_CANCELLED_WHOLE} THEN ${ts('od.marked_at')} END AS in_due_since, o.live_version::text AS live_version`;
/** POS-4 (pos-4-contract.md 11.1): the order's hand-over (unique per order), for WITH_RIDER and rider_id. Mahir 1.4 (5.4): + the waiter; + the order's money. */
export const ORDER_ROW_FROM = `FROM pos_order o
  JOIN pos_counter c ON c.id = o.pos_counter_id
  LEFT JOIN pos_table tb ON tb.id = o.pos_table_id
  LEFT JOIN pos_waiter w ON w.id = o.waiter_id
  LEFT JOIN pos_rider_handover rh ON rh.order_id = o.id
  LEFT JOIN pos_order_due od ON od.order_id = o.id AND od.removed_at IS NULL
  CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE t.status <> 'CANCELLED')::int AS total, count(*) FILTER (WHERE t.status = 'READY')::int AS ready
                      FROM kds_ticket t WHERE t.order_id = o.id) tk${ORDER_MONEY_FROM}`;

export interface OrderRowDb extends Omit<PosOrderRow, 'order_number'> { order_number: string }
export const toOrderRow = (row: OrderRowDb): PosOrderRow => ({
  id: row.id, order_number: Number(row.order_number), business_day_id: row.business_day_id, token_no: row.token_no,
  order_type: row.order_type, table_name: row.table_name, customer_name: row.customer_name, counter_name: row.counter_name,
  kitchen_status: row.kitchen_status, tickets_total: row.tickets_total, tickets_ready: row.tickets_ready, items_total: row.items_total, grand_total: row.grand_total,
  created_at: row.created_at, ready_at: row.ready_at, done_at: row.done_at, payment_state: row.payment_state, rider_id: row.rider_id,
  pending_approval: row.pending_approval, order_reference: row.order_reference, customer_id: row.customer_id,
  waiter_id: row.waiter_id, waiter_name: row.waiter_name, covers: row.covers, planned_rider_id: row.planned_rider_id, in_due_since: row.in_due_since,
  live_version: row.live_version,
});

/** Mahir 1.11 (D-11, B4, B6): an order's area / address corrections, oldest first (`$1` = order id; or one by id). */
const DELIVERY_CORRECTION_SELECT = `SELECT x.id, x.correction_no, x.old_area_id, oa.name AS old_area_name, x.new_area_id, na.name AS new_area_name,
  x.old_area_charge::text AS old_area_charge, x.new_area_charge::text AS new_area_charge, x.old_delivery_charge::text AS old_delivery_charge,
  x.old_address, x.new_address, x.reason, x.corrected_by, u.display_name AS corrected_by_name, ${ts('x.corrected_at')} AS corrected_at
FROM pos_order_delivery_correction x
JOIN pos_delivery_area oa ON oa.id = x.old_area_id
JOIN pos_delivery_area na ON na.id = x.new_area_id
JOIN app_user u ON u.id = x.corrected_by`;

export async function readDeliveryCorrections(db: Db, orderId: string): Promise<DeliveryCorrection[]> {
  return (await db.query<DeliveryCorrection>({
    name: 'mahir111-order-corrections', text: `${DELIVERY_CORRECTION_SELECT} WHERE x.order_id = $1 ORDER BY x.correction_no`, values: [orderId],
  })).rows;
}

export async function readDeliveryCorrection(db: Db, id: string): Promise<DeliveryCorrection> {
  return (await db.query<DeliveryCorrection>({
    name: 'mahir111-order-correction', text: `${DELIVERY_CORRECTION_SELECT} WHERE x.id = $1`, values: [id],
  })).rows[0]!;
}

/** The extra header fields of the order detail. */
const ORDER_DETAIL_SELECT = `${ORDER_ROW_SELECT}, o.pos_table_id, o.pos_counter_id, o.customer_phone, o.delivery_address,
  o.kitchen_remark, o.bill_remark, o.taken_by,
  tu.display_name AS taken_by_name, du.display_name AS done_by_name, o.last_batch_no,
  (SELECT jsonb_build_object('id', b.id, 'bill_number', b.bill_number, 'bill_mark', b.bill_mark, 'total', b.total::text, 'paid_at', ${ts('b.paid_at')})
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
  l.instruction, l.status, ${ts('l.ready_at')} AS ready_at, u.display_name AS ready_by_name,
  pos_line_cancelled_quantity(l.id) AS cancelled_quantity, l.quantity - pos_line_cancelled_quantity(l.id) AS left_quantity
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

/** Mahir 11.3: a record that names a bill, with the number as printed in place of the bill's mark. */
export function labelled<T extends { bill_mark: string | null; bill_number: number }>(row: T | null): (Omit<T, 'bill_mark'> & { bill_label: string }) | null {
  if (!row) return null;
  const { bill_mark: mark, ...rest } = row;
  return { ...rest, bill_label: billLabel(mark, row.bill_number) };
}

/** One order of the branch with its lines and tickets, or null. */
export async function readOrder(db: Db, branchId: string, id: string): Promise<PosOrderFull | null> {
  const header = (await db.query<OrderRowDb & Omit<PosOrder, keyof PosOrderRow | 'bill' | 'lines' | 'tickets' | 'credit_request' | 'rider_handover'
    | 'figures' | 'discounts' | 'cancellations' | 'refunds' | 'approval_request' | 'delivery_corrections'> & { delivery_charge_changes: DeliveryChargeChange[];
    bill: (Omit<NonNullable<PosOrder['bill']>, 'bill_label'> & { bill_mark: string | null }) | null }>({
    name: 'pos2-order-detail', text: `${ORDER_DETAIL_SELECT} ${ORDER_DETAIL_FROM} WHERE o.id = $1 AND o.branch_id = $2`, values: [id, branchId],
  })).rows[0];
  if (!header) return null;
  const lines = (await db.query<OrderLine & { cancelled_quantity: number; left_quantity: number }>({ name: 'pos5-order-lines', text: LINES_SQL, values: [id] })).rows;
  const tickets = (await db.query<OrderTicket>({ name: 'pos2-order-tickets', text: TICKETS_SQL, values: [id] })).rows;
  const creditRequest = await readOrderCreditRequest(db, id);
  const handover = header.rider_id ? (await readHandoversOfOrders(db, [id]))[0] ?? null : null;
  return {
    ...toOrderRow(header), pos_table_id: header.pos_table_id, pos_counter_id: header.pos_counter_id, customer_phone: header.customer_phone,
    delivery_address: header.delivery_address, kitchen_remark: header.kitchen_remark, bill_remark: header.bill_remark,
    taken_by: header.taken_by, taken_by_name: header.taken_by_name, done_by_name: header.done_by_name,
    last_batch_no: header.last_batch_no, lines, tickets, bill: labelled(header.bill), credit_request: creditRequest,
    delivery_area: header.delivery_area, area_delivery_charge: header.area_delivery_charge, delivery_charge: header.delivery_charge,
    delivery_charge_changes: header.delivery_charge_changes, delivery_corrections: await readDeliveryCorrections(db, id),
    rider_handover: handover ? brief(handover) : null,
    // POS-5 (pos-5-contract.md 6.2).
    figures: await readOrderFigures(db, id), discounts: await readDiscounts(db, id), cancellations: await readCancellations(db, id),
    refunds: await readRefundBriefsOfOrder(db, id), approval_request: await readOrderApprovalRequest(db, id),
    unpaid_bill_printed: await newestUnpaidPrint(db, id),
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
 * table (Mahir 1.4: + waiter name and covers; Mahir 1.5: + the order's kitchen remark, never the bill remark); lines
 * with size, deal and part, add-on names and instruction; no price, phone or address. Mahir 2.1 (PKQ-107, owner
 * 2026-12-18 "Customer aur cashier dono"): + the order's customer name and the name of the user who took the order.
 * + each line's preparation time from the menu (item-preparation-time-contract.md 4).
 */
const CARD_SELECT = `SELECT t.id, o.id AS order_id, o.order_number::text AS order_number, o.token_no, o.order_type, o.order_reference,
  tb.name AS table_name, w.name AS waiter_name, o.covers::int AS covers, o.kitchen_remark,
  o.customer_name, tu.display_name AS taken_by_name,
  t.department_id, d.name AS department_name, t.batch_no, t.status, o.kitchen_status = 'DONE' AS order_done,
  ${ts('t.created_at')} AS sent_at, ${ts('t.ready_at')} AS ready_at,
  (SELECT jsonb_agg(jsonb_build_object(
      'id', l.id, 'kind', l.line_kind, 'item_name', l.item_name, 'item_name_ur', l.item_name_ur,
      'size_name', l.size_name, 'size_name_ur', l.size_name_ur, 'quantity', l.quantity,
      'deal_name', p.item_name, 'deal_name_ur', p.item_name_ur, 'part_label', l.part_label,
      'addons', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', a.name, 'name_ur', a.name_ur) ORDER BY a.sort_order, a.name)
                          FROM pos_order_line_addon a WHERE a.line_id = l.id), '[]'::jsonb),
      'instruction', l.instruction, 'status', l.status,
      'cancelled_quantity', pos_line_cancelled_quantity(l.id),
      'spare_available', CASE WHEN l.status = 'NEW' THEN (SELECT sp.id FROM pos_spare sp
          WHERE sp.status = 'OPEN' AND sp.menu_item_size_id = l.menu_item_size_id AND sp.department_id = l.department_id
            AND sp.business_day_id = o.business_day_id
            AND sp.quantity - (SELECT COALESCE(sum(u.quantity), 0) FROM pos_spare_use u WHERE u.spare_id = sp.id)
                >= l.quantity - pos_line_cancelled_quantity(l.id)
          ORDER BY sp.created_at, sp.id LIMIT 1) END,
      'from_spare', l.ready_seq > 0 AND EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = l.id AND u.ready_seq = l.ready_seq),
      'takeback_allowed', l.status = 'READY'
         AND NOT EXISTS (SELECT 1 FROM pos_spare_use u WHERE u.line_id = l.id AND u.ready_seq = l.ready_seq)
         AND NOT EXISTS (SELECT 1 FROM pos_spare sp JOIN pos_cancellation_line x ON x.id = sp.cancellation_line_id WHERE x.line_id = l.id),
      'prep_minutes', (SELECT i.prep_minutes FROM menu_item i WHERE i.id = l.menu_item_id))
      ORDER BY l.line_no)
    FROM pos_order_line l LEFT JOIN pos_order_line p ON p.id = l.parent_line_id WHERE l.ticket_id = t.id) AS lines,
  EXISTS (SELECT 1 FROM pos_cancellation_line cl WHERE cl.ticket_id = t.id AND cl.seen_at IS NULL) AS cancel_alert,
  t.live_version::text AS live_version
FROM kds_ticket t
JOIN pos_order o ON o.id = t.order_id
JOIN pos_department d ON d.id = t.department_id
LEFT JOIN pos_table tb ON tb.id = o.pos_table_id
LEFT JOIN pos_waiter w ON w.id = o.waiter_id
JOIN app_user tu ON tu.id = o.taken_by`;

interface CardDb extends Omit<KdsTicket, 'order_number' | 'lines'> { order_number: string; lines: KdsTicketLine[] | null }
const toCard = (row: CardDb): KdsTicket => ({
  id: row.id, order_id: row.order_id, order_number: Number(row.order_number), token_no: row.token_no, order_type: row.order_type,
  order_reference: row.order_reference, table_name: row.table_name, waiter_name: row.waiter_name, covers: row.covers,
  kitchen_remark: row.kitchen_remark, customer_name: row.customer_name, taken_by_name: row.taken_by_name,
  department_id: row.department_id, department_name: row.department_name, batch_no: row.batch_no,
  status: row.status, order_done: row.order_done, sent_at: row.sent_at, ready_at: row.ready_at, cancel_alert: row.cancel_alert,
  lines: row.lines ?? [], live_version: row.live_version,
});

/** Board statements (two prepared statements, one department / all departments; 6.11). */
/**
 * POS-5 (6.8): the open column also holds CANCELLED tickets with an unseen
 * cancellation (until "Seen"); the Ready column also holds READY tickets with
 * an unseen cancellation (even when the order is Done).
 */
const UNSEEN = `EXISTS (SELECT 1 FROM pos_cancellation_line cl WHERE cl.ticket_id = t.id AND cl.seen_at IS NULL)`;
const BOARD_OPEN_DEPT = `${CARD_SELECT} WHERE t.branch_id = $1 AND (t.status = 'NEW' OR (t.status = 'CANCELLED' AND ${UNSEEN})) AND t.department_id = $2
  ORDER BY t.created_at, t.id LIMIT 501`;
const BOARD_OPEN_ALL = `${CARD_SELECT} WHERE t.branch_id = $1 AND (t.status = 'NEW' OR (t.status = 'CANCELLED' AND ${UNSEEN}))
  ORDER BY t.created_at, t.id LIMIT 501`;
const BOARD_READY_DEPT = `${CARD_SELECT} WHERE t.branch_id = $1 AND t.status = 'READY' AND (o.kitchen_status <> 'DONE' OR ${UNSEEN}) AND t.department_id = $2
  ORDER BY t.ready_at DESC, t.id DESC LIMIT 20`;
const BOARD_READY_ALL = `${CARD_SELECT} WHERE t.branch_id = $1 AND t.status = 'READY' AND (o.kitchen_status <> 'DONE' OR ${UNSEEN})
  ORDER BY t.ready_at DESC, t.id DESC LIMIT 20`;

export async function readBoardCards(db: Db, branchId: string, departmentId: string | null): Promise<{ open: KdsTicket[]; ready: KdsTicket[] }> {
  const open = departmentId
    ? await db.query<CardDb>({ name: 'pos5-board-open-dept', text: BOARD_OPEN_DEPT, values: [branchId, departmentId] })
    : await db.query<CardDb>({ name: 'pos5-board-open-all', text: BOARD_OPEN_ALL, values: [branchId] });
  const ready = departmentId
    ? await db.query<CardDb>({ name: 'pos5-board-ready-dept', text: BOARD_READY_DEPT, values: [branchId, departmentId] })
    : await db.query<CardDb>({ name: 'pos5-board-ready-all', text: BOARD_READY_ALL, values: [branchId] });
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

/** The order settings of the branch (POS-2 6.10, Mahir 1.3 6.3): 15 minutes and Car Service off before the first setting. */
export async function readOrderSettings(db: Db, branchId: string): Promise<{ late_after_minutes: number; car_service_enabled: boolean }> {
  const { late_after_minutes, car_service_enabled } = await readSettings(db, branchId);
  return { late_after_minutes, car_service_enabled };
}

/**
 * The setting row of the branch with its delivery limit (Mahir 8.5 T-5); `lock`: for the write. Before the first
 * setting: the columns' start values (15 minutes, Car Service off, delivery 40 minutes).
 */
export async function readSettings(db: Db, branchId: string, lock = false): Promise<OrderSettings> {
  const row = (await db.query<OrderSettings>({
    name: lock ? 'mahir13-lock-setting' : 'mahir13-order-settings',
    text: `SELECT late_after_minutes, car_service_enabled, delivery_limit_minutes FROM pos_setting WHERE branch_id = $1${lock ? ' FOR UPDATE' : ''}`, values: [branchId],
  })).rows[0];
  return row ?? { ...SETTINGS_AT_START };
}

/** late_after_minutes of the branch (15 before the first setting). */
export async function readLateAfterMinutes(db: Db, branchId: string): Promise<number> {
  return (await readOrderSettings(db, branchId)).late_after_minutes;
}
