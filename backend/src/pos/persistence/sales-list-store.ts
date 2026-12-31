import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage } from '../../inventory/domain/paging.js';
import { billLabel } from '../domain/bill-tax.js';
import { ORDER_TYPES, type OrderType } from '../domain/order-types.js';
import type { SalesRow } from '../domain/report-types.js';
import {
  BILL_AMOUNTS, BILLS_PAGE, monthEnd, monthsBetween, SALE_FIGURES, SALE_MONEY, type BillRow, type BillsQuery, type BillsReport, type SaleAmount, type SaleLine,
  type SaleReport, type SaleReportQuery,
} from '../domain/sales-list.js';
import { addMoney, average, subtractMoney, type ReportDay } from '../domain/sales-report.js';
import { REPORT_SQL } from './report-sql.js';
import { m, n, salesRow } from './report-store.js';
import {
  assertKnown, brief, many, methodsSql, read, readDays, readShifts, serverTime, SHIFT_SALES_SQL, T_DAYS, unpaidSql, type Db, type Row,
} from './sales-report-store.js';
import { ts } from './sql-time.js';

/**
 * Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md): the Sale report and Bill wise, each in one REPEATABLE
 * READ READ ONLY transaction, as at each day's close (else now). $1 = the branch (the caller's), $2 = the day ids.
 */

/** Replaces the one place where `from` stands; REPORT_SQL changing under a derived statement stops the start of the app. */
export function swap(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2) throw new Error(`Derived report statement: expected once: ${from}`);
  return text.replace(from, () => to);
}
/**
 * S-1: R1_sales over many days, one row per day and order type. Derived from the day report's own text: only which days
 * it reads and what it groups by differ, never a figure. MATERIALIZED: each order's figures are worked out once, not
 * once per sum (ADR-0021).
 */
export const RANGE_SALES_CHANGES: readonly (readonly [string, string])[] = [
  ['WHERE d.id = $1)', 'WHERE d.branch_id = $1 AND d.id = ANY($2::uuid[]))'],
  ['\no AS (\n', '\no AS MATERIALIZED (\n'],
  ['  SELECT o.id, o.pos_counter_id,', '  SELECT t.id AS day_id, o.id, o.pos_counter_id,'],
  ['SELECT pos_counter_id, taken_by, order_type,\n', 'SELECT day_id, order_type,\n'],
  ['GROUP BY GROUPING SETS ((pos_counter_id), (taken_by), (order_type), ())\nORDER BY pos_counter_id NULLS LAST, taken_by NULLS LAST, order_type NULLS LAST;',
    'GROUP BY day_id, order_type;'],
];
export const RANGE_SALES_SQL = RANGE_SALES_CHANGES.reduce((text, [from, to]) => swap(text, from, to), REPORT_SQL.R1_sales as string);

/** For this transaction only: over a year of orders compiling (JIT) costs more than it saves, sorts stay in memory, and the plan is made for the days asked. */
export const MANY_ORDERS = `SET LOCAL jit = off; SET LOCAL work_mem = '64MB'; SET LOCAL plan_cache_mode = force_custom_plan`;

/** Where the unpaid money is (8.1 D-4): for every group of days ($3 = the group, $4 = its day) and order type. */
const GROUP_UNPAID_SQL = unpaidSql('SELECT v.grp, t.id, t.at FROM unnest($3::text[], $4::uuid[]) AS v (grp, id) JOIN t ON t.id = v.id', 'x.grp, x.order_type, x.kind');

const ALL = '';
const NO_SHIFT = 'NO_SHIFT';
const UNPAID_KEY: Record<string, SaleAmount> = {
  NOT_PAID: 'not_paid', WITH_RIDER: 'with_rider', DUE: 'due', WRITTEN_OFF: 'written_off', CANCELLED_LATER: 'cancelled_later', EARLIER_ORDERS: 'earlier_orders',
  TAX_DIFFERENCE: 'tax_difference',
};
const AMOUNTS: readonly SaleAmount[] = [...SALE_FIGURES, ...SALE_MONEY, 'not_paid'];

/** What a line is summed from. */
interface Parts { sales: (SalesRow & { order_type: OrderType })[]; money: { key: SaleAmount; amount: string }[] }
type Figures = Record<SaleAmount, string> & { orders: number; by_type: Record<OrderType, string> };
const perType = (of: (type: OrderType) => string) => Object.fromEntries(ORDER_TYPES.map(type => [type, of(type)])) as Record<OrderType, string>;
const perAmount = (of: (key: SaleAmount) => string) => Object.fromEntries(AMOUNTS.map(key => [key, of(key)])) as Record<SaleAmount, string>;

function figuresOf({ sales, money }: Parts): Figures {
  const total = (key: 'gross_items' | 'cancelled' | 'discounts' | 'delivery_charges' | 'tax' | 'sales_total') => addMoney(sales.map(x => x[key]));
  return {
    ...perAmount(key => addMoney(money.filter(x => x.key === key).map(x => x.amount))),
    orders: sales.reduce((sum, x) => sum + x.orders, 0), items: subtractMoney(total('gross_items'), total('cancelled')), discounts: total('discounts'),
    delivery_charges: total('delivery_charges'), tax: total('tax'), sale: total('sales_total'),
    by_type: perType(type => addMoney(sales.filter(x => x.order_type === type).map(x => x.sales_total))),
  };
}
/** S-3: what the lines leave of the total. */
function rest(total: Figures, lines: readonly Figures[]): Figures {
  return {
    ...perAmount(key => subtractMoney(total[key], addMoney(lines.map(x => x[key])))), orders: total.orders - lines.reduce((sum, x) => sum + x.orders, 0),
    by_type: perType(type => subtractMoney(total.by_type[type], addMoney(lines.map(x => x.by_type[type])))),
  };
}
const isEmpty = (x: Figures) => x.orders === 0 && AMOUNTS.every(key => x[key] === '0.00') && ORDER_TYPES.every(type => x.by_type[type] === '0.00');

type Head = Pick<SaleLine, 'key'> & Partial<Pick<SaleLine, 'name' | 'shift' | 'days' | 'shifts' | 'open'>>;
const line = (head: Head, x: Figures): SaleLine => ({
  name: null, shift: null, days: null, shifts: null, open: false, ...head, ...x, average: average(x.sale, x.orders),
  sale_per_day: head.days ? average(x.sale, head.days) : null,
});

/** Every cashier once, by name. */
const cashiersOf = (shifts: readonly { cashier_id: string; cashier_name: string }[]) =>
  [...new Map(shifts.map(x => [x.cashier_id, x.cashier_name]))].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
export const dates = (days: readonly ReportDay[]) => new Set(days.map(x => x.business_date)).size;

/** GET /api/pos/reports/sales. */
export async function saleReport(pool: Pool, auth: AuthContext, query: SaleReportQuery): Promise<SaleReport> {
  const { by } = query;
  const byMonth = by === 'month';
  const byDays = by === 'day' || byMonth;
  const byShift = by === 'shift' || by === 'cashier';
  return read(pool, async client => {
    await client.query(MANY_ORDERS);
    const days = await readDays(client, auth.branchId, byMonth ? `${query.from}-01` : query.from, byMonth ? monthEnd(query.to) : query.to);
    const values = [auth.branchId, days.map(x => x.id)];
    const wanted = (x: Row) => query.order_type === undefined || x.order_type === query.order_type;
    const sale = (x: Row) => ({ ...salesRow(x), order_type: x.order_type as OrderType });

    /* The lines, and which of them a row of a statement belongs to. */
    const groupOf = new Map(days.map(x => [x.id, byMonth ? x.business_date.slice(0, 7) : x.business_date]));
    const shifts = byShift ? await readShifts(client, auth.branchId, values[1] as string[]) : [];
    const shiftLine = new Map(shifts.map(x => [x.shift_id, by === 'shift' ? x.shift_id : x.cashier_id]));
    const keyOf = (x: Row): string => (byShift ? shiftLine.get(String(x.shift_id))! : byDays ? groupOf.get(String(x.day_id))! : String(x.order_type));
    const parts = new Map<string, Parts>([[ALL, { sales: [], money: [] }]]);
    const at = (key: string): Parts => {
      if (!parts.has(key)) parts.set(key, { sales: [], money: [] });
      return parts.get(key)!;
    };

    for (const x of (await many(client, 'range-sales', RANGE_SALES_SQL, values)).filter(wanted)) {
      at(ALL).sales.push(sale(x));
      if (!byShift) at(keyOf(x)).sales.push(sale(x));
    }
    if (byShift) for (const x of (await many(client, 'shift-sales', SHIFT_SALES_SQL, [...values, null])).filter(wanted)) at(keyOf(x)).sales.push(sale(x));

    const withType = by === 'order_type' || query.order_type !== undefined;
    const columns = [byShift ? 'b.shift_id' : byDays ? 'b.business_day_id' : null, withType ? 'o.order_type' : null, 'p.method_kind'].filter(x => x !== null);
    for (const x of (await many(client, `methods-${columns.join('-')}`, methodsSql(columns.join(', '), withType), [...values, null])).filter(wanted)) {
      const entry = { key: (x.method_kind === 'CASH' ? 'cash' : x.method_kind === 'CREDIT' ? 'credit' : 'card') as SaleAmount, amount: m(x.amount) };
      at(ALL).money.push(entry);
      at(keyOf({ ...x, day_id: x.business_day_id })).money.push(entry);
    }

    // The whole range is one group; by day and month every line is also a range of its own.
    const groups = days.flatMap(x => [[ALL, x.id], ...(byDays ? [[groupOf.get(x.id)!, x.id]] : [])] as [string, string][]);
    for (const x of (await many(client, 'group-unpaid', GROUP_UNPAID_SQL, [...values, groups.map(g => g[0]), groups.map(g => g[1])])).filter(wanted)) {
      const key = UNPAID_KEY[String(x.kind)];
      if (key === undefined) continue; // RECEIVED: in the methods
      const entry = { key, amount: m(x.amount) };
      at(String(x.grp)).money.push(entry);
      if (by === 'order_type') at(String(x.order_type)).money.push(entry);
    }

    const total = figuresOf(at(ALL));
    const isOpen = (list: readonly ReportDay[]) => list.some(x => x.status === 'OPEN');
    let heads: Head[];
    if (byDays) {
      const keys = byMonth ? monthsBetween(query.from, query.to) : [...new Set(days.map(x => x.business_date))].sort();
      heads = keys.map(key => {
        const own = days.filter(x => groupOf.get(x.id) === key);
        return { key, days: dates(own), open: isOpen(own) };
      });
    } else if (by === 'shift') heads = shifts.map(x => ({ key: x.shift_id, shift: brief(x), shifts: 1 }));
    else if (by === 'cashier') {
      heads = cashiersOf(shifts).map(({ id, name }) => ({ key: id, name, shifts: shifts.filter(x => x.cashier_id === id).length }));
    } else heads = ORDER_TYPES.filter(type => query.order_type === undefined || type === query.order_type).map(key => ({ key }));
    const lines = heads.map(head => line(head, figuresOf(at(head.key))));
    if (byShift) {
      const outside = rest(total, lines);
      if (!isEmpty(outside)) lines.push(line({ key: NO_SHIFT }, outside));
    }
    return {
      by, from: query.from, to: query.to, order_type: query.order_type ?? null, lines,
      total: line({ key: 'TOTAL', days: dates(days), shifts: byShift ? shifts.length : null, open: isOpen(days) }, total), server_time: await serverTime(client),
    };
  });
}

/* ---------- Bill wise (S-6) ---------- */

const m2 = (expression: string) => `(${expression})::numeric(14,2)::text`;
const BILL_AMOUNT_SQL: Record<(typeof BILL_AMOUNTS)[number], string> = {
  items: 'b.subtotal - b.cancelled_total', discounts: 'b.discount_total', delivery_charges: 'b.delivery_charge', tax: 'b.tax_amount', total: 'b.total',
};

/** One WHERE for the page, the total and the CSV. Fixed texts with numbered parameters; nothing a caller sends is in the text. */
function billsFrom(branchId: string, dayIds: string[], query: BillsQuery) {
  const values: unknown[] = [branchId, dayIds];
  const p = (value: unknown) => { values.push(value); return `$${values.length}`; };
  const where: string[] = [];
  if (query.order_type !== undefined) where.push(`o.order_type = ${p(query.order_type)}`);
  if (query.cashier_id !== undefined) where.push(`s.cashier_id = ${p(query.cashier_id)}::uuid`);
  if (query.method !== undefined) where.push(`EXISTS (SELECT 1 FROM pos_payment fp WHERE fp.bill_id = b.id AND fp.method_id = ${p(query.method)}::uuid)`);
  if (query.number !== undefined) {
    const number = p(query.number.number);
    where.push(query.number.mark === null ? `(b.bill_number = ${number}::bigint OR o.order_number = ${number}::bigint)`
      : `b.bill_number = ${number}::bigint AND b.bill_mark = ${p(query.number.mark)}`);
  }
  const text = `FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_order o ON o.id = b.order_id JOIN pos_shift s ON s.id = b.shift_id
    WHERE ${['b.branch_id = $1', ...where].join(' AND ')}`;
  return { text, values, p };
}

/** At most `limit` bills, oldest first; no customer field is read. */
async function readBills(db: Db, branchId: string, dayIds: string[], query: BillsQuery, limit: number): Promise<(BillRow & { sort_text: string })[]> {
  const { text, values, p } = billsFrom(branchId, dayIds, query);
  const after = query.cursor === undefined ? '' : `AND (b.paid_at, b.id) > (${p(query.cursor[0])}::timestamptz, ${p(query.cursor[1])}::uuid)`;
  return (await db.query<Omit<BillRow, 'bill_label'> & { bill_mark: string | null; sort_text: string }>(`WITH ${T_DAYS},
page AS (SELECT b.*, o.order_number::int AS order_number, o.token_no, o.order_type, s.cashier_id ${text} ${after} ORDER BY b.paid_at, b.id LIMIT ${p(limit)})
SELECT b.id, b.order_id, b.bill_number::int AS bill_number, b.bill_mark, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, ${ts('b.paid_at')} AS paid_at,
       b.paid_at::text AS sort_text, b.order_number, b.token_no, b.order_type, u.display_name AS cashier_name,
       ${BILL_AMOUNTS.map(key => `${m2(BILL_AMOUNT_SQL[key])} AS ${key}`).join(', ')},
       (SELECT jsonb_agg(jsonb_build_object('name', pp.method_name, 'kind', pp.method_kind, 'amount', pp.amount::text) ORDER BY pp.part_no)
        FROM pos_payment pp WHERE pp.bill_id = b.id) AS payments
FROM page b JOIN pos_business_day d ON d.id = b.business_day_id JOIN app_user u ON u.id = b.cashier_id ORDER BY b.paid_at, b.id`, values)).rows
    .map(({ bill_mark: mark, ...row }) => ({ ...row, bill_label: billLabel(mark, row.bill_number), payments: row.payments ?? [] }));
}

/** GET /api/pos/reports/bills (one page), and with `limit` the rows of the CSV. */
export async function billsReport(pool: Pool, auth: AuthContext, query: BillsQuery, limit = BILLS_PAGE): Promise<BillsReport> {
  return read(pool, async client => {
    await assertKnown(client, auth.branchId, { cashier_id: query.cashier_id });
    const methods = (await client.query<{ id: string; name: string; kind: string }>({
      name: 'mahir82-methods', text: 'SELECT id, name, kind FROM pos_payment_method WHERE branch_id = $1 ORDER BY sort_order, lower(name), id', values: [auth.branchId],
    })).rows;
    if (query.method !== undefined && !methods.some(x => x.id === query.method)) throw new AppError(404, 'PAYMENT_METHOD_NOT_FOUND', 'Payment method not found');
    const dayIds = (await readDays(client, auth.branchId, query.from, query.to)).map(x => x.id);
    const shifts = await readShifts(client, auth.branchId, dayIds);
    const rows = await readBills(client, auth.branchId, dayIds, query, limit + 1);
    const { text, values } = billsFrom(auth.branchId, dayIds, query);
    const total = (await client.query<Row>(`WITH ${T_DAYS} SELECT count(*) AS bills, ${BILL_AMOUNTS.map(key => `sum(${BILL_AMOUNT_SQL[key]}) AS ${key}`).join(', ')} ${text}`,
      values)).rows[0]!;
    return {
      from: query.from, to: query.to, ...toPage(rows, limit, row => [row.sort_text, row.id], ({ sort_text: _sort, ...row }): BillRow => { void _sort; return row; }),
      total: { bills: n(total.bills), ...(Object.fromEntries(BILL_AMOUNTS.map(key => [key, m(total[key])])) as Record<(typeof BILL_AMOUNTS)[number], string>) },
      cashier_options: cashiersOf(shifts), method_options: methods, server_time: await serverTime(client),
    };
  });
}
