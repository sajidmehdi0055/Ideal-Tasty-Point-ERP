import type { PoolClient } from 'pg';
import { REPORT_SQL } from './report-sql.js';
import { ts } from './sql-time.js';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 3, 4): the few POS reads the dashboard needs that no report has.
 * Money figures are never counted here a second way: the hourly and daily figures are R1_sales itself, derived in
 * code from its text; only the list of days with their cut times, two added columns and the final grouping differ.
 */
type Db = Pick<PoolClient, 'query'>;

/** Replaces one anchor of a report statement; a changed statement fails loudly (tests/unit/dash-1-dashboard.test.ts). */
function replaceOnce(text: string, anchor: string, replacement: string): string {
  if (text.split(anchor).length !== 2) throw new Error(`Dashboard: the report statement no longer has the anchor "${anchor.slice(0, 60)}"`);
  return text.replace(anchor, () => replacement);
}

/** The hour in which an order first entered the sale: bill paid or rider hand-over, the earlier one (contract 3). */
const SOLD_LOCAL = `(LEAST(b.paid_at, h.due_at - make_interval(mins => h.return_minutes)) AT TIME ZONE 'Asia/Karachi')`;

/**
 * R1_sales over many days at once. $1 = day ids, $2 = per day how many days before now it is cut (NULL = not cut),
 * $3 = the branch. hour_no = whole hours from midnight (Karachi) of the day's business date, so that a sale after
 * midnight comes after 23.
 */
export function hourlySalesSql(): string {
  let sql: string = REPORT_SQL.R1_sales;
  sql = replaceOnce(sql,
    'WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1),',
    `WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, d.business_date,
                  LEAST(COALESCE(d.closed_at, clock_timestamp()), clock_timestamp() - make_interval(days => x.back)) AS at
           FROM unnest($1::uuid[], $2::int[]) AS x(id, back) JOIN pos_business_day d ON d.id = x.id AND d.branch_id = $3),`);
  sql = replaceOnce(sql, 'SELECT o.id, o.pos_counter_id,',
    `SELECT t.id AS day_id,
         floor(extract(epoch FROM ${SOLD_LOCAL} - t.business_date::timestamp) / 3600)::int AS hour_no,
         o.id, o.pos_counter_id,`);
  sql = replaceOnce(sql, 'SELECT pos_counter_id, taken_by, order_type,', 'SELECT day_id, hour_no,');
  return replaceOnce(sql,
    'GROUP BY GROUPING SETS ((pos_counter_id), (taken_by), (order_type), ())\nORDER BY pos_counter_id NULLS LAST, taken_by NULLS LAST, order_type NULLS LAST;',
    'GROUP BY day_id, hour_no ORDER BY day_id, hour_no;');
}

export interface HourRow { day_id: string; hour_no: number | null; orders: string; sales_total: string | null }
export async function readHourlySales(db: Db, branchId: string, days: readonly { id: string; back: number | null }[]): Promise<HourRow[]> {
  if (days.length === 0) return [];
  return (await db.query<HourRow>({
    name: 'dash1-hourly-sales', text: hourlySalesSql(), values: [days.map(x => x.id), days.map(x => x.back), branchId],
  })).rows;
}

/** R4_credit as at now, also without any business day: only its `t` changes ($1 = the branch). */
export function creditNowSql(): string {
  return replaceOnce(REPORT_SQL.R4_credit,
    'WITH t AS (SELECT d.id, d.branch_id, d.opened_at, d.closed_at, COALESCE(d.closed_at, clock_timestamp()) AS at FROM pos_business_day d WHERE d.id = $1),',
    'WITH t AS (SELECT $1::text AS branch_id, clock_timestamp() AS at),');
}
export async function readCreditNow(db: Db, branchId: string): Promise<string | null> {
  return (await db.query<{ outstanding: string }>({ name: 'dash1-credit-now', text: creditNowSql(), values: [branchId] })).rows[0]?.outstanding ?? null;
}

export async function readClock(db: Db): Promise<{ server_time: string; calendar_date: string }> {
  return (await db.query<{ server_time: string; calendar_date: string }>({
    name: 'dash1-clock',
    text: `SELECT ${ts('clock_timestamp()')} AS server_time, to_char(clock_timestamp() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS calendar_date`,
  })).rows[0]!;
}

export interface DashboardDay { id: string; business_date: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null }
const DAY_COLUMNS = `d.id, to_char(d.business_date, 'YYYY-MM-DD') AS business_date, d.status, ${ts('d.opened_at')} AS opened_at, ${ts('d.closed_at')} AS closed_at`;

export async function readOpenBusinessDay(db: Db, branchId: string): Promise<DashboardDay | null> {
  return (await db.query<DashboardDay>({
    name: 'dash1-open-day', text: `SELECT ${DAY_COLUMNS} FROM pos_business_day d WHERE d.branch_id = $1 AND d.status = 'OPEN'`, values: [branchId],
  })).rows[0] ?? null;
}
export async function readDaysOfDates(db: Db, branchId: string, dates: readonly string[]): Promise<DashboardDay[]> {
  return (await db.query<DashboardDay>({
    name: 'dash1-days-of-dates',
    text: `SELECT ${DAY_COLUMNS} FROM pos_business_day d WHERE d.branch_id = $1 AND d.business_date = ANY($2::date[]) ORDER BY d.opened_at, d.id`,
    values: [branchId, dates],
  })).rows;
}
export async function latestClosedDate(db: Db, branchId: string): Promise<string | null> {
  return (await db.query<{ date: string | null }>({
    name: 'dash1-latest-closed',
    text: `SELECT to_char(max(business_date), 'YYYY-MM-DD') AS date FROM pos_business_day WHERE branch_id = $1 AND status = 'CLOSED'`,
    values: [branchId],
  })).rows[0]!.date;
}

/** The open day's orders in the kitchen and ready (the day-close rule, not DONE); orders out with a rider, of any day. */
export async function readOpenOrderCounts(db: Db, branchId: string, dayId: string | null): Promise<{ kitchen: number; ready: number; with_rider: number }> {
  return (await db.query<{ kitchen: number; ready: number; with_rider: number }>({
    name: 'dash1-open-orders',
    text: `SELECT (SELECT count(*)::int FROM pos_order WHERE branch_id = $1 AND business_day_id = $2 AND kitchen_status = 'IN_KITCHEN') AS kitchen,
                  (SELECT count(*)::int FROM pos_order WHERE branch_id = $1 AND business_day_id = $2 AND kitchen_status = 'READY') AS ready,
                  (SELECT count(DISTINCT order_id)::int FROM pos_rider_handover WHERE branch_id = $1 AND status = 'OUT') AS with_rider`,
    values: [branchId, dayId],
  })).rows[0]!;
}

/**
 * How many cancellations of the day's orders the day report lists that are not a refund's (R3_cancellations without its
 * refund rows), as at the same time. Its own count, from the day's orders: the report statement reads every
 * cancellation ever made to also find refunds' ones, which this count leaves out anyway.
 */
export async function countDayCancellations(db: Db, dayId: string): Promise<number> {
  return (await db.query<{ n: number }>({
    name: 'dash1-day-cancellations',
    text: `SELECT count(*)::int AS n
             FROM pos_business_day d
             JOIN pos_order o ON o.business_day_id = d.id
             JOIN pos_cancellation c ON c.order_id = o.id AND c.refund_id IS NULL AND c.created_at <= COALESCE(d.closed_at, clock_timestamp())
            WHERE d.id = $1`,
    values: [dayId],
  })).rows[0]!.n;
}

/** PENDING credit requests, the Credit approvals list's filter. */
export async function countPendingCredit(db: Db, branchId: string): Promise<number> {
  return (await db.query<{ n: number }>({
    name: 'dash1-pending-credit', text: `SELECT count(*)::int AS n FROM pos_credit_request WHERE branch_id = $1 AND status = 'PENDING'`, values: [branchId],
  })).rows[0]!.n;
}
