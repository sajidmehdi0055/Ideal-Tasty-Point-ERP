import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import { money } from '../domain/bill-math.js';
import { ORDER_TYPES, type OrderType } from '../domain/order-types.js';
import {
  addMoney, average, buildPack, CASH_PARTS, packDates, share, subtractMoney, type CancelRow, type CashParts, type DateSales, type PackReport,
  type PaymentRow, type PaymentRowKind, type RegisterRow, type RegistersQuery, type RegistersReport, type ReportDay, type ShiftBrief, type ZReport,
  type ZReportQuery, type ZSales,
} from '../domain/sales-report.js';
import type { SalesRow } from '../domain/report-types.js';
import { dayNotFound, m, n, readCashOutSplit, runReportStatement, salesRow, type CashOutSplitRow } from './report-store.js';
import { shiftNotFound } from './shift-sql.js';
import { ts } from './sql-time.js';

/**
 * Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md): the Z-report, the registers and the daily pack.
 * Sales, payment methods, refunds and shift cash are the day report's own statements (REPORT_SQL,
 * CASH_OUT_SPLIT_SQL), run once per business day and summed (D-2). The statements below read only what the day
 * report does not have, over all days at once: the bills of chosen shifts (D-3), where the unpaid money is (D-4),
 * the cancellations by stage (D-5) and the departments (D-6). One REPEATABLE READ READ ONLY transaction; every
 * statement reads as at each day's close (else now). $1 = the branch, $2 = the day ids, $3 = the shift ids or NULL.
 */
export type Db = Pick<PoolClient, 'query'>;
const READ_ONLY = 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY';
export const read = <T>(pool: Pool, work: (client: PoolClient) => Promise<T>) => inTransaction(pool, READ_ONLY, work, 'Read and rollback failed', true);

export const T_DAYS = `t AS (SELECT d.id, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.branch_id = $1 AND d.id = ANY($2::uuid[]))`;
/** The orders of the report: all of the days, or the ones whose bill was paid in the chosen shifts (D-3); `day_id` = the day they count in. */
export const O_ORDERS = `o AS (
  SELECT o.id, t.at, t.id AS day_id FROM t JOIN pos_order o ON o.business_day_id = t.id WHERE $3::uuid[] IS NULL
  UNION ALL
  SELECT b.order_id, t.at, t.id FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at WHERE b.shift_id = ANY($3::uuid[]))`;

export const SHIFT_SALES_SQL = `WITH ${T_DAYS}
SELECT b.shift_id, o.order_type, count(*) AS orders, sum(b.subtotal) AS gross_items, sum(b.cancelled_total) AS cancelled, sum(b.discount_total) AS discounts,
       sum(b.delivery_charge) AS delivery_charges, sum(b.tax_amount) AS tax, sum(b.total) AS sales_total
FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_order o ON o.id = b.order_id
WHERE $3::uuid[] IS NULL OR b.shift_id = ANY($3::uuid[]) GROUP BY b.shift_id, o.order_type`;

/** The payments of the days' bills per `by` (columns of b, p and, with `orders`, o). Fixed texts only, never a caller's value. */
export const methodsSql = (by: string, orders = false) => `WITH ${T_DAYS}
SELECT ${by}, count(*) AS parts, sum(p.amount) AS amount
FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_payment p ON p.bill_id = b.id${orders ? ' JOIN pos_order o ON o.id = b.order_id' : ''}
WHERE $3::uuid[] IS NULL OR b.shift_id = ANY($3::uuid[]) GROUP BY ${by}`;
const SHIFT_METHODS_SQL = methodsSql('b.shift_id, p.method_kind, p.method_id, p.method_name');

const SHIFT_REFUNDS_SQL = `WITH ${T_DAYS}
SELECT COALESCE(sum(r.amount), 0) AS amount FROM t JOIN pos_refund r ON r.business_day_id = t.id AND r.created_at <= t.at WHERE r.shift_id = ANY($3::uuid[])`;

/**
 * D-4: the orders without a bill at their day's close (not cancelled whole), by where their money is at the end of
 * the range: no hand-over = NOT_PAID (open day only, not in the sale); received on a later day of the range = its
 * bill is in the methods; else with the rider, in Due orders, written off or cancelled later. EARLIER_ORDERS = bills of these days for
 * orders of days outside the range (in the methods, not in the sale). TAX_DIFFERENCE (Mahir 11.3) = slip - bill of the orders
 * RECEIVED by a digital payment: the sale holds the slip's cash total, the methods the bill. A range is a group `g` of the days (Mahir 8.2:
 * every day or month beside the whole); `groups` is the text of g (grp, id, at), `by` the columns of the answer.
 */
export const unpaidSql = (groups: string, by: string) => `WITH ${T_DAYS}, g AS (${groups}), fin AS (SELECT grp, max(at) AS at FROM g GROUP BY grp),
u AS MATERIALIZED (
  SELECT o.id, o.order_type, t.id AS day_id, h.id AS handover_id, h.status, h.closed_at,
         CASE WHEN h.id IS NOT NULL THEN h.amount_due ELSE o.items_total - COALESCE((SELECT sum(cl.amount) FROM pos_cancellation c
           JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id WHERE c.order_id = o.id AND c.refund_id IS NULL AND c.created_at <= t.at), 0) END AS amount
  FROM t JOIN pos_order o ON o.business_day_id = t.id
  LEFT JOIN pos_bill b ON b.order_id = o.id AND b.paid_at <= t.at
  LEFT JOIN pos_order_slip h ON h.order_id = o.id AND h.due_at - make_interval(mins => h.return_minutes) <= t.at
  WHERE b.id IS NULL AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER' AND c.refund_id IS NULL
                                       AND c.created_at <= t.at)),
e AS MATERIALIZED (
  SELECT b.total, o.order_type, t.id AS day_id, o.business_day_id AS order_day_id
  FROM t JOIN pos_bill b ON b.business_day_id = t.id AND b.paid_at <= t.at JOIN pos_order o ON o.id = b.order_id WHERE o.business_day_id <> b.business_day_id)
SELECT ${by}, count(*) AS count, sum(x.amount) AS amount FROM (
  SELECT g.grp, u.order_type, u.amount, CASE WHEN u.handover_id IS NULL THEN 'NOT_PAID'
      WHEN EXISTS (SELECT 1 FROM pos_bill b JOIN g paid ON paid.id = b.business_day_id AND paid.grp = g.grp WHERE b.order_id = u.id AND b.paid_at <= paid.at) THEN 'RECEIVED'
      WHEN u.status = 'DUE' AND u.closed_at <= fin.at THEN CASE WHEN EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = u.id AND c.scope = 'ORDER'
        AND c.created_at <= fin.at) THEN 'CANCELLED_LATER' ELSE 'DUE' END
      WHEN u.status = 'WRITTEN_OFF' AND u.closed_at <= fin.at THEN 'WRITTEN_OFF'
      WHEN u.status = 'CANCELLED' AND u.closed_at <= fin.at THEN 'CANCELLED_LATER' ELSE 'WITH_RIDER' END AS kind
  FROM u JOIN g ON g.id = u.day_id JOIN fin ON fin.grp = g.grp
  UNION ALL
  SELECT g.grp, u.order_type, u.amount - b.total, 'TAX_DIFFERENCE' FROM u JOIN g ON g.id = u.day_id JOIN pos_bill b ON b.order_id = u.id AND b.total <> u.amount
    JOIN g paid ON paid.id = b.business_day_id AND paid.grp = g.grp AND b.paid_at <= paid.at WHERE u.handover_id IS NOT NULL
  UNION ALL
  SELECT g.grp, e.order_type, -e.total, 'EARLIER_ORDERS' FROM e JOIN g ON g.id = e.day_id
  WHERE NOT EXISTS (SELECT 1 FROM g own WHERE own.grp = g.grp AND own.id = e.order_day_id)) x
GROUP BY ${by}`;
/**
 * Mahir 11.3: what the Tax line holds above the tax of the bills. The sale keeps the slip's tax of an order received by a digital
 * payment on a later day of the range (TAX_DIFFERENCE above is its money, 0 with the tax included in the price).
 */
const SLIP_TAX_SQL = `WITH ${T_DAYS}
SELECT COALESCE(sum(h.tax_amount - b.tax_amount), 0) AS amount
FROM t JOIN pos_order o ON o.business_day_id = t.id JOIN pos_bill b ON b.order_id = o.id AND b.paid_at > t.at
JOIN t paid ON paid.id = b.business_day_id AND b.paid_at <= paid.at
JOIN pos_order_slip h ON h.order_id = o.id AND h.status IN ('SETTLED', 'DUE') AND NOT h.paid_before`;
const UNPAID_SQL = unpaidSql(`SELECT '' AS grp, id, at FROM t`, 'x.kind');

/** D-5: cancellations before payment (a refund's cancellation is a refund), per order whole or part; made = Ready or handed over. */
export const CANCELLED_LINES = `c AS (SELECT o.id AS order_id, bool_or(c.scope = 'ORDER') OVER (PARTITION BY o.id) AS whole, cl.amount, cl.stage
      FROM o JOIN pos_cancellation c ON c.order_id = o.id AND c.refund_id IS NULL AND c.created_at <= o.at
      JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id)`;
const CANCELLED_SQL = `WITH ${T_DAYS}, ${O_ORDERS},
${CANCELLED_LINES}
SELECT whole, count(DISTINCT order_id) AS orders, COALESCE(sum(amount) FILTER (WHERE stage <> 'BEFORE_READY'), 0) AS made,
       COALESCE(sum(amount) FILTER (WHERE stage = 'BEFORE_READY'), 0) AS not_made, sum(amount) AS total
FROM c GROUP BY whole`;

/**
 * D-6: the lines of the orders `o` as they count in a report of what was sold (Mahir 8.1, 8.3): the department stored
 * on the line at the sale; net of the cancellations before payment. A deal has no department; its price and what its
 * parts add to it (an option's extra amount, add-ons; Mahir 3.2, 3.3) are the deal's, counted as deals (`counted`: a
 * part is none). `quantity` is the line's own, for its add-ons.
 */
export const NET_LINES = `cq AS (SELECT cl.line_id, sum(cl.quantity) AS quantity, sum(cl.amount) AS amount
       FROM o JOIN pos_cancellation c ON c.order_id = o.id AND c.refund_id IS NULL AND c.created_at <= o.at
       JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id GROUP BY cl.line_id),
nl AS (SELECT l.id, l.order_id, o.day_id, l.parent_line_id, l.menu_item_id, l.menu_item_size_id, CASE WHEN l.line_kind = 'ITEM' THEN l.department_id END AS department_id,
              CASE WHEN l.line_kind = 'DEAL_PART' THEN 0 ELSE l.quantity - COALESCE(cq.quantity, 0) END AS counted,
              l.quantity - COALESCE(cq.quantity, 0) AS quantity, l.line_total - COALESCE(cq.amount, 0) AS amount
       FROM o JOIN pos_order_line l ON l.order_id = o.id LEFT JOIN cq ON cq.line_id = l.id)`;

/** D-6: the departments, deals as one row. */
const DEPARTMENTS_SQL = `WITH ${T_DAYS}, ${O_ORDERS},
${NET_LINES},
s AS (SELECT department_id, sum(counted) AS quantity, sum(amount) AS amount FROM nl GROUP BY 1)
SELECT s.department_id, d.name, s.quantity, s.amount FROM s LEFT JOIN pos_department d ON d.id = s.department_id
WHERE s.quantity <> 0 OR s.amount <> 0 ORDER BY s.department_id IS NULL, s.amount DESC, lower(d.name), s.department_id`;

const DAY_COLUMNS = `d.id, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, d.status, ${ts('d.opened_at')} AS opened_at, ${ts('d.closed_at')} AS closed_at`;

export async function readDays(db: Db, branchId: string, from: string, to: string): Promise<ReportDay[]> {
  return (await db.query<ReportDay>({
    name: 'mahir81-days',
    text: `SELECT ${DAY_COLUMNS} FROM pos_business_day d WHERE d.branch_id = $1 AND d.business_date BETWEEN $2::date AND $3::date ORDER BY d.opened_at, d.id`,
    values: [branchId, from, to],
  })).rows;
}

/** The business days of the last `dates` dates held before `from` (Mahir 8.7 M-13): a date without a day is skipped. */
export async function readDaysBefore(db: Db, branchId: string, from: string, dates: number): Promise<ReportDay[]> {
  return (await db.query<ReportDay>({
    name: 'mahir87-days-before',
    text: `SELECT ${DAY_COLUMNS} FROM pos_business_day d WHERE d.branch_id = $1 AND d.business_date IN (
             SELECT DISTINCT held.business_date FROM pos_business_day held WHERE held.branch_id = $1 AND held.business_date < $2::date ORDER BY held.business_date DESC LIMIT $3)
           ORDER BY d.opened_at, d.id`,
    values: [branchId, from, dates],
  })).rows;
}

interface ShiftHead extends ShiftBrief {
  opened_at: string; closed_at: string | null; closed_by_name: string | null; reviewed_by_name: string | null; review_note: string | null;
}
/** The shifts of the days; the review is the shift's own, as it is now. */
export async function readShifts(db: Db, branchId: string, dayIds: string[]): Promise<ShiftHead[]> {
  return (await db.query<ShiftHead>({
    name: 'mahir81-shifts',
    text: `SELECT s.id AS shift_id, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, s.pos_counter_id AS counter_id, c.name AS counter_name,
                  s.cashier_id, cu.display_name AS cashier_name, s.status, ${ts('s.opened_at')} AS opened_at, ${ts('s.closed_at')} AS closed_at,
                  clu.display_name AS closed_by_name, ru.display_name AS reviewed_by_name, s.review_note
           FROM pos_shift s JOIN pos_business_day d ON d.id = s.business_day_id JOIN pos_counter c ON c.id = s.pos_counter_id
           JOIN app_user cu ON cu.id = s.cashier_id LEFT JOIN app_user clu ON clu.id = s.closed_by LEFT JOIN app_user ru ON ru.id = s.reviewed_by
           WHERE s.branch_id = $1 AND s.business_day_id = ANY($2::uuid[]) ORDER BY d.opened_at, lower(c.name), s.opened_at, s.id`,
    values: [branchId, dayIds],
  })).rows;
}
export const brief = (x: ShiftHead): ShiftBrief => ({
  shift_id: x.shift_id, business_date: x.business_date, counter_id: x.counter_id, counter_name: x.counter_name, cashier_id: x.cashier_id,
  cashier_name: x.cashier_name, status: x.status,
});

/** An id of another branch (or of none) is not found; it never shows as an empty report. */
export async function assertKnown(db: Db, branchId: string, ids: { counter_id?: string | undefined; cashier_id?: string | undefined }): Promise<void> {
  if (ids.counter_id === undefined && ids.cashier_id === undefined) return;
  const row = (await db.query<{ counter: boolean; cashier: boolean }>({
    name: 'mahir81-known',
    text: `SELECT EXISTS (SELECT 1 FROM pos_counter WHERE id = $2::uuid AND branch_id = $1) AS counter,
                  EXISTS (SELECT 1 FROM app_user WHERE id = $3::uuid AND branch_id = $1) AS cashier`,
    values: [branchId, ids.counter_id ?? null, ids.cashier_id ?? null],
  })).rows[0]!;
  if (ids.counter_id !== undefined && !row.counter) throw new AppError(404, 'POS_COUNTER_NOT_FOUND', 'POS counter not found');
  if (ids.cashier_id !== undefined && !row.cashier) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
}

export type Row = Record<string, unknown>;
export const many = async (client: Db, name: string, text: string, values: unknown[]) => (await client.query<Row>({ name: `mahir81-${name}`, text, values })).rows;
export const serverTime = async (client: Db) =>
  (await client.query<{ now: string }>({ name: 'mahir81-now', text: `SELECT ${ts('clock_timestamp()')} AS now` })).rows[0]!.now;

interface ShiftCash { parts: CashParts; counted: string | null; difference: string | null; close_note: string | null; by_head: CashOutSplitRow['by_head'] }

/** Every shift's cash of the days, from R2_shifts and the 1.10 split. A corrected expense counts net, its correction is not "other in". */
async function readCash(client: PoolClient, days: readonly ReportDay[]): Promise<Map<string, ShiftCash>> {
  const result = new Map<string, ShiftCash>();
  for (const day of days) {
    const split = new Map((await readCashOutSplit(client, day.id)).map(x => [x.shift_id, x]));
    for (const x of await runReportStatement(client, 'R2_shifts', day.id)) {
      const out = split.get(String(x.id));
      const corrections = m(out?.expense_corrections);
      result.set(String(x.id), {
        parts: {
          opening: m(x.opening_float), cash_sales: m(x.cash_sales), collections: m(x.cash_collections), other_in: subtractMoney(m(x.cash_in), corrections),
          rider_change_back: m(x.rider_change_back), rider_debt: m(x.rider_debt_received), refunds: m(x.cash_refunds),
          expenses: subtractMoney(m(out?.cash_out_expense), corrections), handover: m(out?.cash_out_handover), other_out: m(out?.cash_out_other),
          rider_change_out: m(x.rider_change_out), expected: x.expected_cash !== null ? m(x.expected_cash) : m(x.account),
        },
        counted: x.counted_cash === null ? null : m(x.counted_cash), difference: x.cash_difference === null ? null : m(x.cash_difference),
        close_note: x.close_note === null ? null : String(x.close_note), by_head: out?.by_head ?? [],
      });
    }
  }
  return result;
}
const sumParts = (list: readonly CashParts[]): CashParts =>
  Object.fromEntries(CASH_PARTS.map(key => [key, addMoney(list.map(x => x[key]))])) as unknown as CashParts;

function sumSales(rows: readonly SalesRow[]): Omit<ZSales, 'share' | 'average'> {
  const items_sent = addMoney(rows.map(x => x.gross_items));
  const cancelled = addMoney(rows.map(x => x.cancelled));
  return {
    orders: rows.reduce((sum, x) => sum + x.orders, 0), items_sent, cancelled, items: subtractMoney(items_sent, cancelled),
    discounts: addMoney(rows.map(x => x.discounts)), delivery_charges: addMoney(rows.map(x => x.delivery_charges)), tax: addMoney(rows.map(x => x.tax)),
    sale: addMoney(rows.map(x => x.sales_total)),
  };
}

const KIND_ORDER = ['CASH', 'ONLINE', 'BANK', 'CARD', 'CREDIT'];
/** One row per method and name (the name on the bill), in the order Cash, online, bank, card, credit. */
function methodRows(rows: readonly Row[]): PaymentRow[] {
  const byMethod = new Map<string, PaymentRow>();
  for (const x of rows) {
    const key = `${x.method_kind}:${x.method_name}`;
    const row = byMethod.get(key) ?? { kind: 'METHOD' as const, name: String(x.method_name), method_kind: x.method_kind as PaymentRow['method_kind'], count: 0, amount: '0.00' };
    byMethod.set(key, { ...row, count: row.count + n(x.parts), amount: addMoney([row.amount, m(x.amount)]) });
  }
  return [...byMethod.values()].sort((a, b) => KIND_ORDER.indexOf(a.method_kind!) - KIND_ORDER.indexOf(b.method_kind!) || a.name!.localeCompare(b.name!));
}

/** R1, R2_methods and R2_refunds of each day into the lists (D-2; also the dashboard, DASH-1); returns the refunds' sum. */
async function readDaySums(client: PoolClient, days: readonly ReportDay[], sales: SalesRow[], byType: Map<OrderType, SalesRow[]>,
  methods: Row[]): Promise<string> {
  const refunded: string[] = [];
  for (const day of days) {
    for (const x of await runReportStatement(client, 'R1_sales', day.id)) {
      if (x.order_type !== null) byType.get(x.order_type as OrderType)!.push(salesRow(x));
      else if (x.pos_counter_id === null && x.taken_by === null) sales.push(salesRow(x));
    }
    methods.push(...await runReportStatement(client, 'R2_methods', day.id));
    refunded.push(...(await runReportStatement(client, 'R2_refunds', day.id)).map(x => m(x.amount)));
  }
  return addMoney(refunded);
}

/** D-4: adds where the unpaid money is to the payment rows; returns what is not paid yet. */
async function addUnpaidRows(client: Db, branchId: string, dayIds: string[], payments: PaymentRow[]): Promise<ZReport['not_paid']> {
  const unpaid = await many(client, 'unpaid', UNPAID_SQL, [branchId, dayIds]);
  for (const kind of ['WITH_RIDER', 'DUE', 'WRITTEN_OFF', 'CANCELLED_LATER', 'EARLIER_ORDERS', 'TAX_DIFFERENCE'] satisfies PaymentRowKind[]) {
    const x = unpaid.find(row => row.kind === kind);
    if (x) payments.push({ kind, name: null, method_kind: null, count: n(x.count), amount: m(x.amount) });
  }
  const open = unpaid.find(row => row.kind === 'NOT_PAID');
  return open ? { orders: n(open.count), amount: m(open.amount) } : null;
}

/** The Z-report's sale, order types, payments, not paid and refunds of whole days, on the caller's transaction (DASH-1). */
export async function zSalesOfDays(client: PoolClient, branchId: string, days: readonly ReportDay[]) {
  const sales: SalesRow[] = [];
  const byType = new Map<OrderType, SalesRow[]>(ORDER_TYPES.map(type => [type, []]));
  const methods: Row[] = [];
  const refunds = await readDaySums(client, days, sales, byType, methods);
  const payments = methodRows(methods);
  const notPaid = await addUnpaidRows(client, branchId, days.map(x => x.id), payments);
  return { total: sumSales(sales), by_order_type: ORDER_TYPES.map(type => ({ order_type: type, ...sumSales(byType.get(type)!) })), payments, notPaid, refunds };
}

/** GET /api/pos/reports/z. */
export async function zReport(pool: Pool, auth: AuthContext, query: ZReportQuery): Promise<ZReport> {
  return read(pool, async client => {
    await assertKnown(client, auth.branchId, { cashier_id: query.cashier_id });
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const dayIds = days.map(x => x.id);
    const shifts = await readShifts(client, auth.branchId, dayIds);
    if (query.shift_id !== undefined && !shifts.some(x => x.shift_id === query.shift_id)) throw shiftNotFound();
    const chosen = query.shift_id !== undefined || query.cashier_id !== undefined;
    const selected = shifts.filter(x => (query.shift_id === undefined || x.shift_id === query.shift_id)
      && (query.cashier_id === undefined || x.cashier_id === query.cashier_id));
    const values = [auth.branchId, dayIds, chosen ? selected.map(x => x.shift_id) : null];

    const sales: SalesRow[] = [];
    const byType = new Map<OrderType, SalesRow[]>(ORDER_TYPES.map(type => [type, []]));
    const methods: Row[] = [];
    let refunds: string;
    if (chosen) {
      for (const x of await many(client, 'shift-sales', SHIFT_SALES_SQL, values)) {
        sales.push(salesRow(x));
        byType.get(x.order_type as OrderType)!.push(salesRow(x));
      }
      methods.push(...await many(client, 'shift-methods', SHIFT_METHODS_SQL, values));
      refunds = m((await many(client, 'shift-refunds', SHIFT_REFUNDS_SQL, values))[0]!.amount);
    } else {
      refunds = await readDaySums(client, days, sales, byType, methods);
    }
    const total = sumSales(sales);
    const withRates = (x: Omit<ZSales, 'share' | 'average'>): ZSales => ({ ...x, share: share(x.sale, total.sale), average: average(x.sale, x.orders) });

    const payments = methodRows(methods);
    const notPaid = chosen ? null : await addUnpaidRows(client, auth.branchId, dayIds, payments);
    const slipTax = chosen ? '0.00' : m((await many(client, 'slip-tax', SLIP_TAX_SQL, [auth.branchId, dayIds]))[0]!.amount);

    const cancelled = await many(client, 'cancelled', CANCELLED_SQL, values);
    const cancelRow = (isWhole: boolean): CancelRow => {
      const x = cancelled.find(row => row.whole === isWhole);
      return { orders: n(x?.orders), made: m(x?.made), not_made: m(x?.not_made), total: m(x?.total) };
    };
    const [whole, part] = [cancelRow(true), cancelRow(false)];

    const cash = await readCash(client, days);
    const drawers = selected.map(x => cash.get(x.shift_id)!);
    const heads = new Map<string, { head_id: string; head_name: string; net: string }>();
    for (const x of drawers.flatMap(drawer => drawer.by_head)) {
      heads.set(x.head_id, { head_id: x.head_id, head_name: x.head_name, net: addMoney([heads.get(x.head_id)?.net ?? '0.00', m(x.net)]) });
    }
    const closed = drawers.filter(x => x.counted !== null);
    const allCounted = drawers.length > 0 && closed.length === drawers.length;
    const difference = closed.length > 0 ? addMoney(closed.map(x => x.difference!)) : null;

    const departments = (await many(client, 'departments', DEPARTMENTS_SQL, values)).map(x => ({
      department_id: x.department_id === null ? null : String(x.department_id), name: x.name === null ? null : String(x.name),
      quantity: n(x.quantity), amount: m(x.amount),
    }));
    const departmentsTotal = addMoney(departments.map(x => x.amount));
    return {
      from: query.from, to: query.to, days, chosen, shift_count: selected.length, shift_options: shifts.map(brief),
      total: withRates(total), by_order_type: ORDER_TYPES.map(type => ({ order_type: type, ...withRates(sumSales(byType.get(type)!)) })),
      refunds, payments, not_paid: notPaid, slip_tax_difference: slipTax,
      cancelled: {
        whole, part, total: {
          orders: whole.orders + part.orders, made: addMoney([whole.made, part.made]), not_made: addMoney([whole.not_made, part.not_made]),
          total: addMoney([whole.total, part.total]),
        },
      },
      cash: {
        ...sumParts(drawers.map(x => x.parts)),
        expenses_by_head: [...heads.values()].filter(x => x.net !== money(0n)).sort((a, b) => a.head_name.localeCompare(b.head_name) || a.head_id.localeCompare(b.head_id)),
        counted: allCounted ? addMoney(closed.map(x => x.counted!)) : null, difference: allCounted ? difference : null,
        closed_difference: difference, open_shifts: drawers.length - closed.length,
      },
      departments: departments.map(x => ({ ...x, share: share(x.amount, departmentsTotal) })),
      departments_total: { quantity: departments.reduce((sum, x) => sum + x.quantity, 0), amount: departmentsTotal },
      server_time: await serverTime(client),
    };
  });
}

/** GET /api/pos/reports/registers. */
export async function registersReport(pool: Pool, auth: AuthContext, query: RegistersQuery): Promise<RegistersReport> {
  return read(pool, async client => {
    await assertKnown(client, auth.branchId, query);
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const dayIds = days.map(x => x.id);
    const shifts = await readShifts(client, auth.branchId, dayIds);
    const cash = await readCash(client, days);
    const paid = new Map<string, { cash: string[]; card: string[]; credit: string[] }>(shifts.map(x => [x.shift_id, { cash: [], card: [], credit: [] }]));
    for (const x of await many(client, 'shift-methods', SHIFT_METHODS_SQL, [auth.branchId, dayIds, null])) {
      paid.get(String(x.shift_id))![x.method_kind === 'CASH' ? 'cash' : x.method_kind === 'CREDIT' ? 'credit' : 'card'].push(m(x.amount));
    }
    const rows = shifts.map((x): RegisterRow => {
      const drawer = cash.get(x.shift_id)!;
      const sale = paid.get(x.shift_id)!;
      return {
        ...x, ...drawer.parts, sale_cash: addMoney(sale.cash), sale_card: addMoney(sale.card), sale_credit: addMoney(sale.credit),
        sale: addMoney([...sale.cash, ...sale.card, ...sale.credit]), counted: drawer.counted, difference: drawer.difference, close_note: drawer.close_note,
      };
    }).filter(x => (query.status === undefined || x.status === query.status) && (query.counter_id === undefined || x.counter_id === query.counter_id)
      && (query.cashier_id === undefined || x.cashier_id === query.cashier_id)
      && (!query.only_difference || (x.difference !== null && x.difference !== money(0n))));
    const sum = (key: 'sale_cash' | 'sale_card' | 'sale_credit' | 'sale' | 'counted' | 'difference') => addMoney(rows.map(x => x[key] ?? '0.00'));
    const counted = rows.some(x => x.counted !== null);
    const rider = (await many(client, 'unpaid', UNPAID_SQL, [auth.branchId, dayIds])).find(x => x.kind === 'WITH_RIDER');
    return {
      from: query.from, to: query.to, days, rows,
      totals: { ...sumParts(rows), sale_cash: sum('sale_cash'), sale_card: sum('sale_card'), sale_credit: sum('sale_credit'), sale: sum('sale'),
        // As the Z-report: nothing counted yet (no closed shift among the rows) is "none", not 0.00.
        counted: counted ? sum('counted') : null, difference: counted ? sum('difference') : null },
      shift_options: shifts.map(brief), with_rider: { orders: n(rider?.count), amount: m(rider?.amount) }, server_time: await serverTime(client),
    };
  });
}

/** GET /api/pos/reports/pack: without a date the open day's, else the newest day's. */
export async function packReport(pool: Pool, auth: AuthContext, dateAsked: string | undefined): Promise<PackReport> {
  return read(pool, async client => {
    const date = dateAsked ?? (await client.query<{ date: string }>({
      name: 'mahir81-newest-day',
      // A branch without any business day yet gets today's (Karachi) empty pack, as it does when a date is given.
      text: `SELECT COALESCE((SELECT to_char(business_date, 'YYYY-MM-DD') FROM pos_business_day WHERE branch_id = $1
                               ORDER BY (status = 'OPEN') DESC, opened_at DESC, id DESC LIMIT 1),
                             to_char((clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD')) AS date`,
      values: [auth.branchId],
    })).rows[0]?.date;
    if (!date) throw dayNotFound();
    const days = (await client.query<ReportDay>({
      name: 'mahir81-days-of',
      text: `SELECT ${DAY_COLUMNS} FROM pos_business_day d WHERE d.branch_id = $1 AND d.business_date = ANY($2::date[]) ORDER BY d.opened_at, d.id`,
      values: [auth.branchId, packDates(date)],
    })).rows;
    const sales = new Map<string, DateSales>();
    for (const day of days) {
      const found = sales.get(day.business_date) ?? { sale: '0.00', orders: 0, by_type: {}, status: day.status };
      for (const x of await runReportStatement(client, 'R1_sales', day.id)) {
        const row = salesRow(x);
        if (x.order_type !== null) found.by_type[x.order_type as OrderType] = (found.by_type[x.order_type as OrderType] ?? 0) + row.orders;
        else if (x.pos_counter_id === null && x.taken_by === null) {
          found.sale = addMoney([found.sale, row.sales_total]);
          found.orders += row.orders;
        }
      }
      if (day.status === 'OPEN') found.status = 'OPEN';
      sales.set(day.business_date, found);
    }
    return { ...buildPack(date, sales), server_time: await serverTime(client) };
  });
}
