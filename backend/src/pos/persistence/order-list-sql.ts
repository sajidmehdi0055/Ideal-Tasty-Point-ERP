import { likePattern } from '../../inventory/domain/paging.js';
import type { CustomerPeriod } from '../domain/customer-page.js';
import type { CancellationsQuery, OrderFilters } from '../domain/order-schemas.js';
import { DELIVERY_STEPS, KITCHEN_STEPS, type DeliveryCounts, type DeliveryListRow, type DeliveryStep, type OrderCancellationRow, type OrderListSummary,
  type OrderType, type PosOrderListRow, type PosOrderRow } from '../domain/order-types.js';
import { orderDays } from './customer-figures-sql.js';
import { billLabel, parseBillNo } from '../domain/bill-tax.js';
import { ORDER_DIGITAL, ORDER_GRAND, ORDER_ROW_FROM, ORDER_ROW_SELECT, toOrderRow, ts, type Db, type OrderRowDb } from './order-sql.js';
import { readCancellationsById } from './pos5-sql.js';

/**
 * Mahir parity 2.2 / 2.3 (docs/engineering/mahir-2-order-lists-contract.md 4): the read SQL of the order lists. One
 * filter builder for the list, its summary and the CSV export, so the footer always sums exactly the rows the list
 * shows. Every clause is a fixed text with a numbered parameter; nothing a caller sends is put into the SQL text.
 * Branch from the caller's session ($1), never from the request.
 */

/** The default business day of the board (the open one, else the newest): unchanged POS-2 behaviour. */
export async function defaultDayId(db: Db, branchId: string): Promise<string | null> {
  return (await db.query<{ id: string }>({
    name: 'pos2-default-day',
    text: `SELECT id FROM pos_business_day WHERE branch_id = $1 ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1`,
    values: [branchId],
  })).rows[0]?.id ?? null;
}

/** `of_customer` only from the customer page (CRM-1): one customer, calendar days; the lists' own requests do not know it. */
type Filters = OrderFilters & { cursor?: [string, string] | undefined; of_customer?: { id: string; days: CustomerPeriod } };

/** Sort of a list: Done by done_at newest first, In kitchen / Ready by created_at oldest first (POS-2); no state: newest created first. */
function sortOf(state: Filters['state']): { column: string; desc: boolean } {
  if (state === 'DONE') return { column: 'o.done_at', desc: true };
  if (state === undefined) return { column: 'o.created_at', desc: true };
  return { column: 'o.created_at', desc: false };
}

/** What `from` / `to` are compared with (UI Counter 5 `date_of`; RIDER_OUT is the hand-over slip's time, in whereOf). */
const DATE_COLUMN = { ORDER: 'o.created_at', DELIVERED: 'rh.delivered_at', PAID: 'o.paid_at' } as const;
/** UI Counter 5: the steps of a delivery order (domain/order-types.ts), one definition for the rows, the filter and the counts. */
const STEP_COLUMNS = `, CASE WHEN o.kitchen_status = 'DONE' THEN 'SERVED' WHEN o.kitchen_status = 'READY' THEN 'READY'
       WHEN EXISTS (SELECT 1 FROM kds_ticket kt WHERE kt.order_id = o.id AND kt.batch_no > 1 AND kt.status = 'NEW') THEN 'ITEM_UPDATE'
       WHEN tk.ready > 0 THEN 'PARTIAL' ELSE 'PROCESSING' END AS kitchen_step,
  rh.id IS NOT NULL AS step_out, rh.delivered_at IS NOT NULL AS step_delivered, COALESCE(rh.status IN ('SETTLED', 'DUE') OR rh.returned_at IS NOT NULL, false) AS step_entered`;
const STEP_IS: Record<DeliveryStep, string> = {
  AWAITING_RIDER: '(NOT x.step_out AND x.planned_rider_id IS NULL)', RIDER_ASSIGNED: '(NOT x.step_out AND x.planned_rider_id IS NOT NULL)',
  NOT_HANDED_OVER: 'NOT x.step_out', HANDED_OVER: 'x.step_out', NOT_DELIVERED: 'NOT x.step_delivered', DELIVERED: 'x.step_delivered',
  NOT_ENTERED: 'NOT x.step_entered', ENTERED: 'x.step_entered', PAID: "x.payment_state = 'PAID'",
};
const needsSteps = (filters: Filters) => filters.kitchen_step !== undefined || filters.delivery_step !== undefined;

/** The WHERE of the inner query (on `o` and the ORDER_ROW_FROM joins) and of the outer one (on the computed payment_state). */
function whereOf(filters: Filters, branchId: string, dayId: string | null) {
  const values: unknown[] = [branchId];
  const p = (value: unknown) => { values.push(value); return `$${values.length}`; };
  const inner = ['o.branch_id = $1'];
  const billHas = (condition: string) => `EXISTS (SELECT 1 FROM pos_bill fb WHERE fb.order_id = o.id AND ${condition})`;
  if (dayId !== null) inner.push(`o.business_day_id = ${p(dayId)}`);
  if (filters.state !== undefined) inner.push(`o.kitchen_status = ${p(filters.state)}`);
  if (filters.from !== undefined && filters.to !== undefined) {
    const within = (column: string) => `${column} >= ${p(filters.from)}::timestamptz AND ${column} < ${p(filters.to)}::timestamptz`;
    // The rider-out time is the hand-over slip's: the range's orders first (an array), so only those are read and joined.
    if (filters.date_of === 'RIDER_OUT') {
      inner.push(`o.id = ANY(ARRAY(SELECT oh.order_id FROM pos_rider_handover oh JOIN pos_rider_slip sl ON sl.id = oh.slip_id
        WHERE sl.branch_id = $1 AND ${within('sl.handed_at')}))`);
    }
    else inner.push(within(DATE_COLUMN[filters.date_of ?? 'ORDER']));
  }
  if (filters.find !== undefined) {
    // UI Counter 5: the table's one search box: token, order or bill number, name, phone, address; "#1043" and "B-409" as the rows print them.
    const printed = /^(#|b-?)([0-9]{1,15})$/i.exec(filters.find);
    const pattern = p(likePattern(filters.find));
    const any = [`o.customer_name ILIKE ${pattern}`, `o.customer_phone ILIKE ${pattern}`, `o.delivery_address ILIKE ${pattern}`];
    const number = printed?.[2] ?? (/^[0-9]{1,15}$/.test(filters.find) ? filters.find : null);
    if (number !== null) {
      const n = `${p(Number(number))}::bigint`;
      if (printed?.[1] !== '#') any.push(billHas(`fb.bill_number = ${n}`));
      if (!printed || printed[1] === '#') any.push(`o.order_number = ${n}`);
      if (!printed) any.push(`o.token_no = ${n}`);
    }
    // Mahir 11.3: a bill number typed with its mark ("ITP-409", "itp409") finds the bill of that mark; "B-409" stays any bill 409.
    const marked = printed ? null : parseBillNo(filters.find);
    if (marked && marked.mark !== null) any.push(billHas(`fb.bill_number = ${p(marked.number)}::bigint AND fb.bill_mark = ${p(marked.mark)}`));
    const digits = filters.find.replace(/[^0-9]/g, '');
    if (!printed && digits.length >= 4) any.push(`regexp_replace(o.customer_phone, '[^0-9]', '', 'g') LIKE ${p(`%${digits}%`)}`);
    inner.push(`(${any.join(' OR ')})`);
  }
  if (filters.search !== undefined) {
    // POS-2 board search, as before: customer name, table name, order number or token.
    const number = /^[0-9]{1,15}$/.test(filters.search) ? Number(filters.search) : null;
    const pattern = p(likePattern(filters.search));
    const n = p(number);
    inner.push(`(o.customer_name ILIKE ${pattern} OR tb.name ILIKE ${pattern} OR o.order_number = ${n}::bigint OR o.token_no = ${n}::bigint)`);
  }
  if (filters.order_type !== undefined) inner.push(`o.order_type = ANY(${p(filters.order_type)}::text[])`);
  if (filters.method !== undefined) {
    inner.push(`EXISTS (SELECT 1 FROM pos_bill fb JOIN pos_payment fp ON fp.bill_id = fb.id WHERE fb.order_id = o.id AND fp.method_id = ${p(filters.method)}::uuid)`);
  }
  if (filters.shift_id !== undefined) inner.push(billHas(`fb.shift_id = ${p(filters.shift_id)}::uuid`));
  if (filters.received_by !== undefined) inner.push(billHas(`fb.paid_by = ${p(filters.received_by)}::uuid`));
  if (filters.bill_no !== undefined) {
    // Mahir 11.3: a mark that was typed must be the bill's own.
    const { mark, number } = filters.bill_no;
    inner.push(billHas(`fb.bill_number = ${p(number)}::bigint${mark === null ? '' : ` AND fb.bill_mark = ${p(mark)}`}`));
  }
  if (filters.customer !== undefined) {
    const digits = filters.customer.replace(/[^0-9]/g, '');
    const pattern = p(likePattern(filters.customer));
    inner.push(`(o.customer_name ILIKE ${pattern} OR o.customer_phone ILIKE ${pattern}${digits.length >= 3
      ? ` OR regexp_replace(o.customer_phone, '[^0-9]', '', 'g') LIKE ${p(`%${digits}%`)}` : ''})`);
  }
  if (filters.of_customer !== undefined) {
    const { id, days } = filters.of_customer;
    inner.push(`o.customer_id = ${p(id)}::uuid`, orderDays(p(days.from ?? null), p(days.to ?? null)));
  }
  if (filters.item_id !== undefined) {
    inner.push(`EXISTS (SELECT 1 FROM pos_order_line fl WHERE fl.order_id = o.id AND fl.menu_item_id = ${p(filters.item_id)}::uuid)`);
  }
  if (filters.table_id !== undefined) inner.push(`o.pos_table_id = ${p(filters.table_id)}::uuid`);
  if (filters.waiter_id !== undefined) inner.push(`o.waiter_id = ${p(filters.waiter_id)}::uuid`);
  if (filters.rider_id !== undefined) inner.push(`rh.rider_id = ${p(filters.rider_id)}::uuid`);
  if (filters.assigned_rider_id !== undefined) inner.push(`COALESCE(rh.rider_id, pos_order_planned_rider(o.id)) = ${p(filters.assigned_rider_id)}::uuid`);
  if (filters.placed_by !== undefined) inner.push(`o.taken_by = ${p(filters.placed_by)}::uuid`);
  if (filters.area_id !== undefined) inner.push(`o.delivery_area_id = ${p(filters.area_id)}::uuid`);
  if (filters.token !== undefined) inner.push(`o.token_no = ${p(filters.token)}::bigint`);
  if (filters.order_no !== undefined) inner.push(`o.order_number = ${p(filters.order_no)}::bigint`);
  if (filters.reference !== undefined) inner.push(`o.order_reference ILIKE ${p(likePattern(filters.reference))}`);
  const sort = sortOf(filters.state);
  if (filters.cursor !== undefined) {
    inner.push(`(${sort.column}, o.id) ${sort.desc ? '<' : '>'} (${p(filters.cursor[0])}::timestamptz, ${p(filters.cursor[1])}::uuid)`);
  }
  const outer = filters.payment_state !== undefined ? [`x.payment_state = ANY(${p(filters.payment_state)}::text[])`] : [];
  if (filters.kitchen_step !== undefined) outer.push(`x.kitchen_step = ${p(filters.kitchen_step)}`);
  if (filters.delivery_step !== undefined) outer.push(STEP_IS[filters.delivery_step]);
  return { inner, outer, values, sort };
}

/**
 * The Done-orders columns (view=full). Money from the board row's own joins (ORDER_ROW_FROM in order-sql.ts: `b`, `fs`,
 * `lv`): the bill's figures when paid, the hand-over's while it is OUT unpaid, else the order's money now.
 */
const FULL_SELECT = `, o.pos_table_id, o.taken_by AS placed_by, tu.display_name AS placed_by_name,
  b.id AS bill_id, b.bill_number::int AS bill_number, b.bill_mark, ${ts('b.paid_at')} AS paid_at, b.shift_id, b.paid_by AS received_by, bu.display_name AS received_by_name,
  COALESCE((SELECT jsonb_agg(pp.method_name ORDER BY pp.part_no) FROM pos_payment pp WHERE pp.bill_id = b.id), '[]'::jsonb) AS payment_methods,
  rd.name AS rider_name, o.delivery_area_id, da.name AS area_name, da.name_ur AS area_name_ur,
  o.items_total AS subtotal_n,
  CASE fs.src WHEN 'BILL' THEN b.cancelled_total WHEN 'HANDOVER' THEN rh.cancelled_total ELSE lv.cancelled END AS cancelled_n,
  CASE fs.src WHEN 'BILL' THEN b.discount_total WHEN 'HANDOVER' THEN rh.discount_total ELSE lv.discount END AS discount_n,
  CASE fs.src WHEN 'BILL' THEN b.tax_amount WHEN 'HANDOVER' THEN rh.tax_amount ELSE lv.tax END AS tax_n,
  CASE fs.src WHEN 'BILL' THEN b.delivery_charge WHEN 'HANDOVER' THEN rh.delivery_charge ELSE lv.delivery END AS delivery_n,
  ${ORDER_GRAND} AS grand_n, ${ORDER_DIGITAL} AS digital_n,
  COALESCE(b.total, 0) AS paid_n`;
const FULL_FROM = `
  JOIN app_user tu ON tu.id = o.taken_by
  LEFT JOIN app_user bu ON bu.id = b.paid_by
  LEFT JOIN pos_rider rd ON rd.id = rh.rider_id
  LEFT JOIN pos_delivery_area da ON da.id = o.delivery_area_id`;
/** Not paid, not cancelled, not written off: what is still to be received. */
const OWED = `x.bill_id IS NULL AND x.payment_state NOT IN ('CANCELLED', 'WRITTEN_OFF')`;
const DUE = `CASE WHEN ${OWED} THEN x.grand_n ELSE 0 END`;
const m2 = (expression: string) => `(${expression})::numeric(14,2)::text`;

function innerSql(full: boolean, sortColumn: string, inner: string[], steps = false): string {
  return `${ORDER_ROW_SELECT}, ${sortColumn} AS sort_at, ${sortColumn}::text AS sort_text${full ? FULL_SELECT : ''}${steps ? STEP_COLUMNS : ''}
    ${ORDER_ROW_FROM}${full ? FULL_FROM : ''}
    WHERE ${inner.join(' AND ')}`;
}

export interface FullDb extends OrderRowDb {
  sort_text: string;
  pos_table_id: string | null; placed_by: string; placed_by_name: string;
  bill_id: string | null; bill_number: number | null; bill_mark: string | null; paid_at: string | null; shift_id: string | null;
  received_by: string | null; received_by_name: string | null; payment_methods: string[]; rider_name: string | null;
  delivery_area_id: string | null; area_name: string | null; area_name_ur: string | null;
  subtotal: string; cancelled_total: string; discount_total: string; tax_amount: string; delivery_charge: string;
  paid: string; due: string; digital_total: string | null;
}
export type OrderListDb = (OrderRowDb & { sort_text: string }) | FullDb;

const FULL_OUTER = `x.*, ${m2('x.subtotal_n')} AS subtotal, ${m2('x.cancelled_n')} AS cancelled_total, ${m2('x.discount_n')} AS discount_total,
  ${m2('x.tax_n')} AS tax_amount, ${m2('x.delivery_n')} AS delivery_charge, ${m2('x.paid_n')} AS paid, ${m2(DUE)} AS due,
  ${m2(`CASE WHEN ${OWED} THEN x.digital_n END`)} AS digital_total`;

/** One page (limit + 1 rows) of the filtered list; `full`: with the Done-orders columns. */
export async function readOrderList(db: Db, branchId: string, dayId: string | null, filters: Filters, full: boolean, limit: number): Promise<OrderListDb[]> {
  const { inner, outer, values, sort } = whereOf(filters, branchId, dayId);
  values.push(limit);
  const direction = sort.desc ? 'DESC' : 'ASC';
  return (await db.query<OrderListDb>(`SELECT ${full ? FULL_OUTER : 'x.*'} FROM (${innerSql(full, sort.column, inner, needsSteps(filters))}) x
    ${outer.length > 0 ? `WHERE ${outer.join(' AND ')}` : ''}
    ORDER BY x.sort_at ${direction}, x.id ${direction} LIMIT $${values.length}`, values)).rows;
}

export const toListRow = (row: FullDb): PosOrderListRow => ({
  ...toOrderRow(row), pos_table_id: row.pos_table_id, placed_by: row.placed_by, placed_by_name: row.placed_by_name, bill_id: row.bill_id,
  bill_number: row.bill_number, paid_at: row.paid_at, shift_id: row.shift_id, received_by: row.received_by, received_by_name: row.received_by_name,
  payment_methods: row.payment_methods, rider_name: row.rider_name, delivery_area_id: row.delivery_area_id, area_name: row.area_name,
  area_name_ur: row.area_name_ur, subtotal: row.subtotal, cancelled_total: row.cancelled_total, discount_total: row.discount_total,
  tax_amount: row.tax_amount, delivery_charge: row.delivery_charge, paid: row.paid, due: row.due, digital_total: row.digital_total,
  bill_label: row.bill_number === null ? null : billLabel(row.bill_mark, row.bill_number),
});

type DeliveryExtra = Omit<DeliveryListRow, keyof PosOrderListRow> & { id: string };

/** UI Counter 5: the delivery columns of the listed orders (one page), by order id. Read only; every value from an existing record. */
export async function readDeliveryColumns(db: Db, branchId: string, orderIds: readonly string[]): Promise<Map<string, DeliveryExtra>> {
  if (orderIds.length === 0) return new Map();
  const rows = (await db.query<DeliveryExtra>({
    name: 'uic8-delivery-columns',
    text: `WITH page AS (
             SELECT o.id, o.business_day_id, o.customer_phone, o.delivery_address, pr.name AS planned_rider_name, COALESCE(rh.rider_id, pr.id) AS any_rider_id, rd.phone AS rider_phone,
                    rh.id AS handover_id, rh.slip_id, rh.status AS handover_status, sl.handed_at, rh.due_at, rh.delivered_at, COALESCE(rh.returned_at, rh.settled_at) AS back_at,
                    COALESCE(rh.return_minutes, da.return_minutes)::int AS target_minutes${STEP_COLUMNS}
             FROM pos_order o
             CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE t.status = 'READY')::int AS ready FROM kds_ticket t WHERE t.order_id = o.id) tk
             LEFT JOIN pos_rider_handover rh ON rh.order_id = o.id
             LEFT JOIN pos_rider_slip sl ON sl.id = rh.slip_id
             LEFT JOIN pos_rider rd ON rd.id = rh.rider_id
             LEFT JOIN pos_rider pr ON pr.id = pos_order_planned_rider(o.id)
             LEFT JOIN pos_delivery_area da ON da.id = o.delivery_area_id
             WHERE o.branch_id = $1 AND o.id = ANY($2::uuid[])),
           average AS (
             SELECT h.rider_id, h.business_day_id, count(*)::int AS orders,
                    round(avg(extract(epoch FROM COALESCE(h.returned_at, h.settled_at) - s.handed_at)) / 60)::int AS minutes
             FROM pos_rider_handover h JOIN pos_rider_slip s ON s.id = h.slip_id
             WHERE h.branch_id = $1 AND COALESCE(h.returned_at, h.settled_at) IS NOT NULL
               AND (h.rider_id, h.business_day_id) IN (SELECT any_rider_id, business_day_id FROM page WHERE any_rider_id IS NOT NULL)
             GROUP BY h.rider_id, h.business_day_id)
           SELECT p.id, p.customer_phone, p.delivery_address, p.kitchen_step, p.planned_rider_name, p.rider_phone, p.handover_id, p.slip_id, p.handover_status,
                  ${ts('p.handed_at')} AS handed_at, ${ts('p.due_at')} AS due_at, ${ts('p.delivered_at')} AS delivered_at, ${ts('p.back_at')} AS back_at,
                  p.target_minutes, a.minutes AS rider_avg_minutes, a.orders AS rider_orders
           FROM page p LEFT JOIN average a ON a.rider_id = p.any_rider_id AND a.business_day_id = p.business_day_id`,
    values: [branchId, orderIds],
  })).rows;
  return new Map(rows.map(row => [row.id, row]));
}

/** UI Counter 5: how many of the filtered orders stand at each step (the chips); the step filters themselves are left out. */
export async function readDeliveryCounts(db: Db, branchId: string, dayId: string | null, filters: Filters): Promise<DeliveryCounts> {
  const { inner, outer, values, sort } = whereOf({ ...filters, kitchen_step: undefined, delivery_step: undefined }, branchId, dayId);
  const counts = [...KITCHEN_STEPS.map(step => [step, `x.kitchen_step = '${step}'`]), ...DELIVERY_STEPS.map(step => [step, STEP_IS[step]])]
    .map(([step, condition]) => `count(*) FILTER (WHERE ${condition})::int AS "${step}"`);
  return (await db.query<DeliveryCounts>(`SELECT ${counts.join(', ')} FROM (${innerSql(false, sort.column, inner, true)}) x
    ${outer.length > 0 ? `WHERE ${outer.join(' AND ')}` : ''}`, values)).rows[0]!;
}

/** The footer of the filtered list: every matching order (not one page), the same rows and money as the list. */
export async function readOrderSummary(db: Db, branchId: string, dayId: string | null, filters: Filters): Promise<OrderListSummary> {
  const { inner, outer, values, sort } = whereOf(filters, branchId, dayId);
  return (await db.query<OrderListSummary>(`SELECT count(*)::int AS count, ${m2('COALESCE(sum(x.subtotal_n), 0)')} AS subtotal,
      ${m2('COALESCE(sum(x.cancelled_n), 0)')} AS cancelled_total, ${m2('COALESCE(sum(x.discount_n), 0)')} AS discount_total,
      ${m2('COALESCE(sum(x.tax_n), 0)')} AS tax_amount, ${m2('COALESCE(sum(x.delivery_n), 0)')} AS delivery_charge,
      ${m2('COALESCE(sum(x.grand_n), 0)')} AS grand_total, ${m2('COALESCE(sum(x.paid_n), 0)')} AS paid, ${m2(`COALESCE(sum(${DUE}), 0)`)} AS due
    FROM (${innerSql(true, sort.column, inner, needsSteps(filters))}) x ${outer.length > 0 ? `WHERE ${outer.join(' AND ')}` : ''}`, values)).rows[0]!;
}

/**
 * Mahir 2.5 (due orders): every order of the branch with no bill (any business day), not cancelled whole and not
 * written off, with its amount still to receive > 0: exactly the Done list's `due` (DUE above, the same money), its
 * age in whole days from the order's time. `inDueUpTo`: only the orders in Due orders now whose business day is not after it.
 */
export async function readUnpaidDues(db: Db, branchId: string, inDueUpTo?: string): Promise<(Pick<PosOrderRow, 'id' | 'order_type' | 'token_no'
  | 'table_name' | 'customer_id' | 'customer_name' | 'created_at' | 'payment_state' | 'pending_approval' | 'rider_id' | 'in_due_since' | 'business_day_id'>
  & { order_number: string; business_date: string; days: number; due: string; due_phone: string | null; due_by_name: string | null })[]> {
  const inDue = inDueUpTo === undefined ? [] : ['od.id IS NOT NULL', '(SELECT d.business_date FROM pos_business_day d WHERE d.id = o.business_day_id) <= $2::date'];
  return (await db.query({
    name: inDueUpTo === undefined ? 'mahir25-unpaid-dues' : 'accounts-in-due',
    text: `SELECT x.id, x.order_number, x.order_type, x.token_no, x.table_name, x.customer_id, x.customer_name, x.created_at,
                  x.payment_state, x.pending_approval, x.rider_id, x.business_day_id, x.in_due_since, od.customer_phone AS due_phone, mu.display_name AS due_by_name,
                  to_char(bd.business_date, 'YYYY-MM-DD') AS business_date,
                  floor(extract(epoch FROM clock_timestamp() - x.sort_at) / 86400)::int AS days, ${m2(DUE)} AS due
           FROM (${innerSql(true, 'o.created_at', ['o.branch_id = $1', 'o.paid_at IS NULL', ...inDue])}) x
           JOIN pos_business_day bd ON bd.id = x.business_day_id
           LEFT JOIN pos_order_due od ON od.order_id = x.id AND od.removed_at IS NULL LEFT JOIN app_user mu ON mu.id = od.marked_by
           WHERE ${DUE} > 0 ORDER BY x.sort_at, x.id`,
    values: inDueUpTo === undefined ? [branchId] : [branchId, inDueUpTo],
  })).rows;
}

/* ---------- Mahir 2.2: cancellations ---------- */

/**
 * One page (limit + 1) of the cancellations of a business day or a time range (the cancel time), newest first: the
 * existing cancellation shape (pos5-sql.ts) with its order and the state of each line's spare (NONE: no spare kept).
 */
export async function readCancellationList(db: Db, branchId: string, dayId: string | null, query: CancellationsQuery, limit: number)
  : Promise<(OrderCancellationRow & { sort_text: string })[]> {
  const values: unknown[] = [branchId];
  const p = (value: unknown) => { values.push(value); return `$${values.length}`; };
  const where = ['c.branch_id = $1'];
  if (dayId !== null) where.push(`o.business_day_id = ${p(dayId)}`);
  if (query.from !== undefined && query.to !== undefined) {
    where.push(`c.created_at >= ${p(query.from)}::timestamptz`, `c.created_at < ${p(query.to)}::timestamptz`);
  }
  if (query.cursor !== undefined) where.push(`(c.created_at, c.id) < (${p(query.cursor[0])}::timestamptz, ${p(query.cursor[1])}::uuid)`);
  values.push(limit);
  const heads = (await db.query<{ id: string; order_id: string; order_number: string; order_type: OrderType; token_no: number | null;
    order_reference: string | null; business_day_id: string; sort_text: string }>(
    `SELECT c.id, o.id AS order_id, o.order_number::text AS order_number, o.order_type, o.token_no, o.order_reference, o.business_day_id,
            c.created_at::text AS sort_text
     FROM pos_cancellation c JOIN pos_order o ON o.id = c.order_id
     WHERE ${where.join(' AND ')} ORDER BY c.created_at DESC, c.id DESC LIMIT $${values.length}`, values)).rows;
  const cancellations = new Map((await readCancellationsById(db, heads.map(head => head.id))).map(c => [c.id, c]));
  const spareIds = [...cancellations.values()].flatMap(c => c.lines.flatMap(line => (line.spare_id ? [line.spare_id] : [])));
  const spares = new Map(spareIds.length === 0 ? [] : (await db.query<{ id: string; status: 'OPEN' | 'USED' | 'WASTED' }>({
    name: 'mahir2-spare-states', text: 'SELECT id, status FROM pos_spare WHERE id = ANY($1::uuid[])', values: [spareIds],
  })).rows.map(row => [row.id, row.status]));
  return heads.map(head => {
    const cancellation = cancellations.get(head.id)!;
    return {
      ...cancellation, order_id: head.order_id, order_number: Number(head.order_number), order_type: head.order_type, token_no: head.token_no,
      order_reference: head.order_reference, business_day_id: head.business_day_id, sort_text: head.sort_text,
      lines: cancellation.lines.map(line => ({ ...line, spare_state: line.spare_id ? spares.get(line.spare_id) ?? 'NONE' : 'NONE' })),
    };
  });
}
