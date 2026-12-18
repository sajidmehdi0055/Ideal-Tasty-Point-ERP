import { likePattern } from '../../inventory/domain/paging.js';
import type { CancellationsQuery, OrderFilters } from '../domain/order-schemas.js';
import type { OrderCancellationRow, OrderListSummary, OrderType, PosOrderListRow } from '../domain/order-types.js';
import { ORDER_ROW_FROM, ORDER_ROW_SELECT, toOrderRow, ts, type Db, type OrderRowDb } from './order-sql.js';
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

type Filters = OrderFilters & { cursor?: [string, string] | undefined };

/** Sort of a list: Done by done_at newest first, In kitchen / Ready by created_at oldest first (POS-2); no state: newest created first. */
function sortOf(state: Filters['state']): { column: string; desc: boolean } {
  if (state === 'DONE') return { column: 'o.done_at', desc: true };
  if (state === undefined) return { column: 'o.created_at', desc: true };
  return { column: 'o.created_at', desc: false };
}

/** The WHERE of the inner query (on `o` and the ORDER_ROW_FROM joins) and of the outer one (on the computed payment_state). */
function whereOf(filters: Filters, branchId: string, dayId: string | null) {
  const values: unknown[] = [branchId];
  const p = (value: unknown) => { values.push(value); return `$${values.length}`; };
  const inner = ['o.branch_id = $1'];
  const billHas = (condition: string) => `EXISTS (SELECT 1 FROM pos_bill fb WHERE fb.order_id = o.id AND ${condition})`;
  if (dayId !== null) inner.push(`o.business_day_id = ${p(dayId)}`);
  if (filters.state !== undefined) inner.push(`o.kitchen_status = ${p(filters.state)}`);
  if (filters.from !== undefined && filters.to !== undefined) {
    inner.push(`o.created_at >= ${p(filters.from)}::timestamptz`, `o.created_at < ${p(filters.to)}::timestamptz`);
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
  if (filters.bill_no !== undefined) inner.push(billHas(`fb.bill_number = ${p(filters.bill_no)}::bigint`));
  if (filters.customer !== undefined) {
    const digits = filters.customer.replace(/[^0-9]/g, '');
    const pattern = p(likePattern(filters.customer));
    inner.push(`(o.customer_name ILIKE ${pattern} OR o.customer_phone ILIKE ${pattern}${digits.length >= 3
      ? ` OR regexp_replace(o.customer_phone, '[^0-9]', '', 'g') LIKE ${p(`%${digits}%`)}` : ''})`);
  }
  if (filters.item_id !== undefined) {
    inner.push(`EXISTS (SELECT 1 FROM pos_order_line fl WHERE fl.order_id = o.id AND fl.menu_item_id = ${p(filters.item_id)}::uuid)`);
  }
  if (filters.table_id !== undefined) inner.push(`o.pos_table_id = ${p(filters.table_id)}::uuid`);
  if (filters.waiter_id !== undefined) inner.push(`o.waiter_id = ${p(filters.waiter_id)}::uuid`);
  if (filters.rider_id !== undefined) inner.push(`rh.rider_id = ${p(filters.rider_id)}::uuid`);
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
  return { inner, outer, values, sort };
}

/**
 * The Done-orders columns (view=full). Money as readOrderFigures (pos5-sql.ts): the bill's figures when paid, the
 * hand-over's while it is OUT unpaid, else the order's money now through the database's own functions
 * (pos_order_cancelled_total, pos_order_discount_total, pos_order_delivery_charge, pos_bill_tax: computeBill's twin).
 * A deliberate copy of readOrderFigures' bill figures, in SQL so the list, its summary and the CSV can filter and sum
 * them in one statement: change both together. The agreement test is in
 * tests/integration/mahir-2-order-lists-postgres.test.ts ("agrees with readOrderFigures").
 */
const FULL_SELECT = `, o.pos_table_id, o.taken_by AS placed_by, tu.display_name AS placed_by_name,
  b.id AS bill_id, b.bill_number::int AS bill_number, ${ts('b.paid_at')} AS paid_at, b.shift_id, b.paid_by AS received_by, bu.display_name AS received_by_name,
  COALESCE((SELECT jsonb_agg(pp.method_name ORDER BY pp.part_no) FROM pos_payment pp WHERE pp.bill_id = b.id), '[]'::jsonb) AS payment_methods,
  rd.name AS rider_name, o.delivery_area_id, da.name AS area_name, da.name_ur AS area_name_ur,
  o.items_total AS subtotal_n,
  CASE fs.src WHEN 'BILL' THEN b.cancelled_total WHEN 'HANDOVER' THEN rh.cancelled_total ELSE lv.cancelled END AS cancelled_n,
  CASE fs.src WHEN 'BILL' THEN b.discount_total WHEN 'HANDOVER' THEN rh.discount_total ELSE lv.discount END AS discount_n,
  CASE fs.src WHEN 'BILL' THEN b.tax_amount WHEN 'HANDOVER' THEN rh.tax_amount ELSE lv.tax END AS tax_n,
  CASE fs.src WHEN 'BILL' THEN b.delivery_charge WHEN 'HANDOVER' THEN rh.delivery_charge ELSE lv.delivery END AS delivery_n,
  CASE fs.src WHEN 'BILL' THEN b.total WHEN 'HANDOVER' THEN rh.amount_due ELSE lv.total END AS grand_n,
  COALESCE(b.total, 0) AS paid_n`;
const FULL_FROM = `
  JOIN app_user tu ON tu.id = o.taken_by
  LEFT JOIN pos_bill b ON b.order_id = o.id
  LEFT JOIN app_user bu ON bu.id = b.paid_by
  LEFT JOIN pos_rider rd ON rd.id = rh.rider_id
  LEFT JOIN pos_delivery_area da ON da.id = o.delivery_area_id
  CROSS JOIN LATERAL (SELECT CASE WHEN b.id IS NOT NULL THEN 'BILL' WHEN rh.status = 'OUT' AND NOT rh.paid_before THEN 'HANDOVER' ELSE 'NOW' END AS src) fs
  LEFT JOIN LATERAL (
    SELECT n.cancelled, n.discount, n.delivery, t.tax, n.base + CASE WHEN st.tax_mode = 'EXCLUSIVE' THEN t.tax ELSE 0 END AS total
    FROM (SELECT q.c AS cancelled, q.d AS discount, q.dc AS delivery, o.items_total - q.c + q.dc - q.d AS base
          FROM (SELECT pos_order_cancelled_total(o.id) AS c, pos_order_discount_total(o.id) AS d, pos_order_delivery_charge(o.id) AS dc) q) n
    LEFT JOIN pos_setting st ON st.branch_id = o.branch_id
    CROSS JOIN LATERAL (SELECT COALESCE(pos_bill_tax(n.base, st.tax_mode, st.tax_rate), 0) AS tax) t
    WHERE fs.src = 'NOW') lv ON true`;
/** Not paid, not cancelled, not written off: what is still to be received. */
const DUE = `CASE WHEN x.bill_id IS NULL AND x.payment_state NOT IN ('CANCELLED', 'WRITTEN_OFF') THEN x.grand_n ELSE 0 END`;
const m2 = (expression: string) => `(${expression})::numeric(14,2)::text`;

function innerSql(full: boolean, sortColumn: string, inner: string[]): string {
  return `${ORDER_ROW_SELECT}, ${sortColumn} AS sort_at, ${sortColumn}::text AS sort_text${full ? FULL_SELECT : ''}
    ${ORDER_ROW_FROM}${full ? FULL_FROM : ''}
    WHERE ${inner.join(' AND ')}`;
}

export interface FullDb extends OrderRowDb {
  sort_text: string;
  pos_table_id: string | null; placed_by: string; placed_by_name: string;
  bill_id: string | null; bill_number: number | null; paid_at: string | null; shift_id: string | null;
  received_by: string | null; received_by_name: string | null; payment_methods: string[]; rider_name: string | null;
  delivery_area_id: string | null; area_name: string | null; area_name_ur: string | null;
  subtotal: string; cancelled_total: string; discount_total: string; tax_amount: string; delivery_charge: string; grand_total: string;
  paid: string; due: string;
}
export type OrderListDb = (OrderRowDb & { sort_text: string }) | FullDb;

const FULL_OUTER = `x.*, ${m2('x.subtotal_n')} AS subtotal, ${m2('x.cancelled_n')} AS cancelled_total, ${m2('x.discount_n')} AS discount_total,
  ${m2('x.tax_n')} AS tax_amount, ${m2('x.delivery_n')} AS delivery_charge, ${m2('x.grand_n')} AS grand_total, ${m2('x.paid_n')} AS paid, ${m2(DUE)} AS due`;

/** One page (limit + 1 rows) of the filtered list; `full`: with the Done-orders columns. */
export async function readOrderList(db: Db, branchId: string, dayId: string | null, filters: Filters, full: boolean, limit: number): Promise<OrderListDb[]> {
  const { inner, outer, values, sort } = whereOf(filters, branchId, dayId);
  values.push(limit);
  const direction = sort.desc ? 'DESC' : 'ASC';
  return (await db.query<OrderListDb>(`SELECT ${full ? FULL_OUTER : 'x.*'} FROM (${innerSql(full, sort.column, inner)}) x
    ${outer.length > 0 ? `WHERE ${outer.join(' AND ')}` : ''}
    ORDER BY x.sort_at ${direction}, x.id ${direction} LIMIT $${values.length}`, values)).rows;
}

export const toListRow = (row: FullDb): PosOrderListRow => ({
  ...toOrderRow(row), pos_table_id: row.pos_table_id, placed_by: row.placed_by, placed_by_name: row.placed_by_name, bill_id: row.bill_id,
  bill_number: row.bill_number, paid_at: row.paid_at, shift_id: row.shift_id, received_by: row.received_by, received_by_name: row.received_by_name,
  payment_methods: row.payment_methods, rider_name: row.rider_name, delivery_area_id: row.delivery_area_id, area_name: row.area_name,
  area_name_ur: row.area_name_ur, subtotal: row.subtotal, cancelled_total: row.cancelled_total, discount_total: row.discount_total,
  tax_amount: row.tax_amount, delivery_charge: row.delivery_charge, grand_total: row.grand_total, paid: row.paid, due: row.due,
});

/** The footer of the filtered list: every matching order (not one page), the same rows and money as the list. */
export async function readOrderSummary(db: Db, branchId: string, dayId: string | null, filters: Filters): Promise<OrderListSummary> {
  const { inner, outer, values, sort } = whereOf(filters, branchId, dayId);
  return (await db.query<OrderListSummary>(`SELECT count(*)::int AS count, ${m2('COALESCE(sum(x.subtotal_n), 0)')} AS subtotal,
      ${m2('COALESCE(sum(x.cancelled_n), 0)')} AS cancelled_total, ${m2('COALESCE(sum(x.discount_n), 0)')} AS discount_total,
      ${m2('COALESCE(sum(x.tax_n), 0)')} AS tax_amount, ${m2('COALESCE(sum(x.delivery_n), 0)')} AS delivery_charge,
      ${m2('COALESCE(sum(x.grand_n), 0)')} AS grand_total, ${m2('COALESCE(sum(x.paid_n), 0)')} AS paid, ${m2(`COALESCE(sum(${DUE}), 0)`)} AS due
    FROM (${innerSql(true, sort.column, inner)}) x ${outer.length > 0 ? `WHERE ${outer.join(' AND ')}` : ''}`, values)).rows[0]!;
}

/**
 * Mahir 2.5 (due orders): every order of the branch with no bill (any business day), not cancelled whole and not
 * written off, with its amount still to receive > 0: exactly the Done list's `due` (DUE above, the same money), its
 * age in whole days from the order's time.
 */
export async function readUnpaidDues(db: Db, branchId: string): Promise<{ id: string; order_number: string; order_type: OrderType;
  customer_id: string | null; customer_name: string | null; created_at: string; days: number; due: string }[]> {
  return (await db.query({
    name: 'mahir25-unpaid-dues',
    text: `SELECT x.id, x.order_number, x.order_type, x.customer_id, x.customer_name, x.created_at,
                  floor(extract(epoch FROM clock_timestamp() - x.sort_at) / 86400)::int AS days, ${m2(DUE)} AS due
           FROM (${innerSql(true, 'o.created_at', ['o.branch_id = $1', 'o.paid_at IS NULL'])}) x
           WHERE ${DUE} > 0 ORDER BY x.sort_at, x.id`,
    values: [branchId],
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
