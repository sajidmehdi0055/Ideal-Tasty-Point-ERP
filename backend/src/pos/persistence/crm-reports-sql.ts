import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import type { CrmReportRepository } from '../application/crm-report-service.js';
import {
  ORDER_WITHIN_DAYS, REPEATED_MAX, TOP_CUSTOMERS,
  type CallsReport, type ComplaintFigures, type CrmCallsQuery, type CrmCustomer, type CrmMonth, type CrmMonthCustomer, type CrmMonthCustomersQuery, type CrmRange,
  type CrmTopQuery, type CrmTopRow, type CrmWeek, type FeedbackReport, type ListCounts, type ListsReport, type MonthGroup, type ReturningReport, type TopReport,
} from '../domain/crm-reports.js';
import { FOLLOW_UP_ANSWERS, type FollowUpAnswer } from '../domain/follow-up-calls.js';
import { NOT_CANCELLED_WHOLE, orderDays, readFigures, readLevelsOf, readOrderFigures, spentBills, type FiguresDb } from './customer-figures-sql.js';
import { readListLimits } from './customer-list-settings-store.js';
import { readCustomerFollowUps } from './follow-up-sql.js';
import { ts } from './sql-time.js';

/** CRM-5 (docs/engineering/crm-5-reports-contract.md 2): five reports, read only, each on one snapshot of one branch ($1). */
type Db = FiguresDb;
const KARACHI = `'Asia/Karachi'`;
/** A calendar day or month starts at midnight in Karachi. */
const midnight = (day: string) => `(${day})::timestamp AT TIME ZONE ${KARACHI}`;
const createdDays = (alias: string, from: string, to: string) => `${alias}.created_at >= ${midnight(`${from}::date`)} AND ${alias}.created_at < ${midnight(`${to}::date + 1`)}`;

/** R-3: the orders that count, of customers; each with the customer's next one and whether it is his first. */
const ORDERS = `SELECT o.customer_id, o.created_at AS at, lead(o.created_at) OVER w AS next_at, row_number() OVER w = 1 AS first
  FROM pos_order o WHERE o.branch_id = $1 AND o.customer_id IS NOT NULL AND ${NOT_CANCELLED_WHOLE}
  WINDOW w AS (PARTITION BY o.customer_id ORDER BY o.created_at, o.id)`;

/**
 * R-4: who counts in which month (its first day, `m`) and in which group; the one text for the figures and for the
 * customers behind them. `lost`: the days without an order; `within`: what narrows it to the months asked for.
 */
const monthMembers = (lost: string, from: string, to: string) => `
  SELECT date_trunc('month', v.at AT TIME ZONE ${KARACHI})::date AS m, v.customer_id, CASE WHEN bool_or(v.first) THEN 'NEW' ELSE 'RETURNED' END AS grp
  FROM v WHERE v.at >= ${midnight(from)} AND v.at < ${midnight(to)} GROUP BY 1, 2
  UNION
  SELECT date_trunc('month', l.at AT TIME ZONE ${KARACHI})::date, l.customer_id, 'LOST'
  FROM (SELECT v.customer_id, v.at + make_interval(hours => 24 * ${lost}::int) AS at, v.next_at FROM v) l
  WHERE l.at < now() AND (l.next_at IS NULL OR l.next_at > l.at) AND l.at >= ${midnight(from)} AND l.at < ${midnight(to)}`;

async function returning(db: Db, branchId: string, { from, to }: CrmRange): Promise<ReturningReport> {
  const { crm_lost_days } = await readListLimits(db, branchId);
  const months = (await db.query<Omit<CrmMonth, 'total'>>(
    `WITH v AS MATERIALIZED (${ORDERS}), b AS (SELECT date_trunc('month', $2::date::timestamp)::date AS first, (date_trunc('month', $3::date::timestamp) + interval '1 month')::date AS after),
       x AS MATERIALIZED (${monthMembers('$4', '(SELECT first FROM b)', '(SELECT after FROM b)')})
     SELECT to_char(s.m, 'YYYY-MM') AS month, count(*) FILTER (WHERE x.grp = 'NEW')::int AS new, count(*) FILTER (WHERE x.grp = 'RETURNED')::int AS returned,
       count(*) FILTER (WHERE x.grp = 'LOST')::int AS lost, now() < ${midnight(`(s.m + interval '1 month')::date`)} AS running
     FROM (SELECT (b.first + make_interval(months => i))::date AS m FROM b, generate_series(0, 12) i WHERE b.first + make_interval(months => i) < b.after) s LEFT JOIN x ON x.m = s.m GROUP BY s.m ORDER BY s.m`,
    [branchId, from, to, crm_lost_days])).rows;
  return { lost_days: crm_lost_days, months: months.map(row => ({ ...row, total: row.new + row.returned })) };
}

/** What every list of customers shows, in the order of `ids`. */
async function customersOf(db: Db, branchId: string, ids: readonly string[]): Promise<CrmCustomer[]> {
  if (ids.length === 0) return [];
  const rows = new Map((await db.query<Pick<CrmCustomer, 'id' | 'name' | 'phone' | 'active' | 'blacklisted'>>(
    'SELECT c.id, c.name, c.phone, c.active, c.blacklisted FROM pos_customer c WHERE c.branch_id = $1 AND c.id = ANY($2::uuid[])', [branchId, ids])).rows.map(row => [row.id, row]));
  const levels = await readLevelsOf(db, branchId, ids);
  const figures = await readOrderFigures(db, branchId, ids, false);
  return ids.map(id => {
    const level = levels.get(id);
    const { order_count, last_order_at } = figures(id);
    return { ...rows.get(id)!, level: level ? { id: level.id, name: level.name, colour: level.colour } : null, order_count, last_order_at };
  });
}

async function monthCustomers(db: Db, branchId: string, query: CrmMonthCustomersQuery): Promise<Page<CrmMonthCustomer>> {
  const { crm_lost_days } = await readListLimits(db, branchId);
  const values: unknown[] = [branchId, `${query.month}-01`, query.group satisfies MonthGroup, crm_lost_days, query.limit + 1, ...(query.cursor ?? [])];
  const found = (await db.query<{ id: string; sort_text: string }>(
    `WITH v AS MATERIALIZED (${ORDERS}), x AS (${monthMembers('$4', '$2::date', `($2::date + interval '1 month')::date`)})
     SELECT x.customer_id AS id, l.at::text AS sort_text FROM x JOIN (SELECT v.customer_id, max(v.at) AS at FROM v GROUP BY v.customer_id) l ON l.customer_id = x.customer_id
     WHERE x.grp = $3 ${query.cursor ? 'AND (l.at, x.customer_id) < ($6::timestamptz, $7::uuid)' : ''}
     ORDER BY l.at DESC, x.customer_id DESC LIMIT $5`, values)).rows;
  const page = toPage(found, query.limit, row => [row.sort_text, row.id], row => row.id);
  const calls = await readCustomerFollowUps(db, branchId, page.rows);
  return { ...page, rows: (await customersOf(db, branchId, page.rows)).map(row => {
    const { open, no_contact } = calls.get(row.id)!;
    return { ...row, follow_up: { open, no_contact } };
  }) };
}

async function top(db: Db, branchId: string, query: CrmTopQuery, withSpend: boolean): Promise<TopReport> {
  const orders = `${orderDays('$2', '$3')} AND ($4::text IS NULL OR o.order_type = $4)`;
  const found = (await db.query<{ id: string; order_count: number; spend: string; average: string | null }>(
    `SELECT n.customer_id AS id, n.order_count, COALESCE(m.spend, 0)::numeric(14,2)::text AS spend, m.average::numeric(14,2)::text AS average
     FROM (SELECT o.customer_id, count(*)::int AS order_count, max(o.created_at) AS last_at FROM pos_order o
           WHERE o.branch_id = $1 AND o.customer_id IS NOT NULL AND ${NOT_CANCELLED_WHOLE} AND ${orders} GROUP BY o.customer_id) n
     LEFT JOIN (SELECT s.customer_id, sum(s.net) AS spend, avg(s.net) FILTER (WHERE s.net > 0) AS average FROM (${spentBills('all', `AND ${orders}`)}) s GROUP BY s.customer_id) m
       ON m.customer_id = n.customer_id
     ${query.sort === 'spend' ? 'WHERE m.spend > 0 ORDER BY m.spend DESC, n.order_count DESC' : 'ORDER BY n.order_count DESC, n.last_at DESC'}, n.customer_id LIMIT ${TOP_CUSTOMERS}`,
    [branchId, query.from, query.to, query.order_type ?? null])).rows;
  const people = await customersOf(db, branchId, found.map(row => row.id));
  return { rows: found.map(({ order_count, spend, average }, index): CrmTopRow => ({ ...people[index]!, order_count, ...(withSpend ? { spend, average } : {}) })) };
}

/** R-7, R-8. The next answer is looked for among all answers of the customer, whatever the range and the kind. */
async function calls(db: Db, branchId: string, query: CrmCallsQuery): Promise<CallsReport> {
  type Figures = { count: number; talked: number; no_answer: number; ordered: number };
  const rows = (await db.query<Figures & { answer: FollowUpAnswer | null; person: string | null; name: string | null; every: boolean }>(
    `WITH a AS MATERIALIZED (SELECT k.customer_id, k.kind, e.answer, e.created_by, e.created_at,
         lead(e.created_at) OVER (PARTITION BY k.customer_id ORDER BY e.created_at, e.id) AS next_at
       FROM pos_follow_up_event e JOIN pos_follow_up_call k ON k.id = e.call_id WHERE e.branch_id = $1 AND e.action = 'ANSWERED'),
     r AS (SELECT a.answer, a.created_by, EXISTS (SELECT 1 FROM pos_order o WHERE o.branch_id = $1 AND o.customer_id = a.customer_id AND ${NOT_CANCELLED_WHOLE}
           AND o.created_at > a.created_at AND o.created_at <= LEAST(a.created_at + make_interval(hours => 24 * ${ORDER_WITHIN_DAYS}), a.next_at)) AS ordered
         FROM a WHERE ${createdDays('a', '$2', '$3')} AND ($4::text IS NULL OR a.kind = $4))
     SELECT r.answer, r.created_by AS person, u.display_name AS name, GROUPING(r.answer, r.created_by) = 3 AS every, count(*)::int AS count,
       count(*) FILTER (WHERE r.answer NOT IN ('NO_ANSWER', 'WRONG_NUMBER'))::int AS talked, count(*) FILTER (WHERE r.answer = 'NO_ANSWER')::int AS no_answer,
       count(*) FILTER (WHERE r.ordered)::int AS ordered
     FROM r JOIN app_user u ON u.id = r.created_by GROUP BY GROUPING SETS ((r.answer), (r.created_by, u.display_name), ())
     ORDER BY count(*) DESC, u.display_name, r.created_by`, [branchId, query.from, query.to, query.kind ?? null])).rows;
  const figures = ({ count, talked, no_answer, ordered }: Figures): Figures => ({ count, talked, no_answer, ordered });
  return {
    answers: FOLLOW_UP_ANSWERS.map(answer => {
      const row = rows.find(entry => entry.answer === answer);
      return { answer, count: row?.count ?? 0, ordered: row?.ordered ?? 0 };
    }),
    people: rows.filter(row => row.person !== null).map(row => ({ id: row.person!, name: row.name!, ...figures(row) })),
    total: figures(rows.find(row => row.every)!),
  };
}

/** R-9. */
async function feedback(db: Db, branchId: string, { from, to }: CrmRange, rights: { complaints: boolean; reviews: boolean }): Promise<FeedbackReport> {
  const values = [branchId, from, to];
  const complaints = async (): Promise<FeedbackReport['complaints']> => {
    const CAME = `c.branch_id = $1 AND c.status <> 'CANCELLED' AND ${createdDays('c', '$2', '$3')}`;
    type Category = NonNullable<FeedbackReport['complaints']>['categories'][number];
    const rows = (await db.query<ComplaintFigures & { category: Category['category'] | null }>(
      `SELECT x.category, count(*)::int AS count, count(x.solved_at)::int AS solved, (count(*) - count(x.solved_at))::int AS open,
         round(avg(extract(epoch FROM x.solved_at - x.created_at)) / 60)::int AS minutes
       FROM (SELECT c.category, c.created_at, CASE WHEN c.status IN ('RESOLVED', 'CLOSED') THEN (SELECT min(e.created_at) FROM pos_complaint_event e
               WHERE e.complaint_id = c.id AND e.event_no > COALESCE((SELECT max(p.event_no) FROM pos_complaint_event p
                 WHERE p.complaint_id = c.id AND p.status NOT IN ('RESOLVED', 'CLOSED')), 0)) END AS solved_at
             FROM pos_complaint c WHERE ${CAME}) x
       GROUP BY ROLLUP (x.category) ORDER BY count(*) DESC, x.category`, values)).rows;
    const repeated = (await db.query<NonNullable<FeedbackReport['complaints']>['repeated'][number]>(
      `SELECT k.id, k.name, k.phone, count(*)::int AS count, ${ts('max(c.created_at)')} AS last_at FROM pos_complaint c JOIN pos_customer k ON k.id = c.customer_id
       WHERE ${CAME} GROUP BY k.id HAVING count(*) > 1 ORDER BY count(*) DESC, max(c.created_at) DESC, k.id LIMIT ${REPEATED_MAX}`, values)).rows;
    const { category: _none, ...total } = rows.find(row => row.category === null)!;
    void _none;
    return { categories: rows.filter((row): row is Category => row.category !== null), total, repeated };
  };
  const reviews = async (): Promise<FeedbackReport['reviews']> => {
    const stars = (column: 'food' | 'delivery' | 'staff') => `jsonb_build_object('average', round(avg(r.${column}), 1)::text, 'count', count(r.${column})) AS ${column}`;
    return (await db.query<NonNullable<FeedbackReport['reviews']>>(
      `SELECT ${stars('food')}, ${stars('delivery')}, ${stars('staff')} FROM pos_review r WHERE r.branch_id = $1 AND ${createdDays('r', '$2', '$3')}`, values)).rows[0]!;
  };
  return { complaints: rights.complaints ? await complaints() : null, reviews: rights.reviews ? await reviews() : null };
}

/**
 * R-10: at the end of each Sunday (`t`) the customer's last order before it, with his first one and the one that makes him
 * regular (`crm_regular_orders` - 1 orders earlier); then the conditions of ORDER_LISTS in customer-figures-sql.ts with `t` for now.
 */
async function lists(db: Db, branchId: string, { from, to }: CrmRange): Promise<ListsReport> {
  const { crm_new_days, crm_regular_days, crm_regular_orders, crm_not_seen_days, crm_lost_days } = await readListLimits(db, branchId);
  const before = (days: string) => `w.t - make_interval(hours => 24 * ${days}::int)`;
  const rows = (await db.query<ListCounts & { day: string }>(
    `WITH w AS MATERIALIZED (SELECT d.day, ${midnight('d.day + 1')} AS t FROM (SELECT $2::date + i AS day FROM generate_series(-7, $3::date - $2::date) i) d
         WHERE extract(isodow FROM d.day) = 7 AND ${midnight('d.day + 1')} <= now()),
     v AS MATERIALIZED (SELECT o.customer_id, o.created_at AS at, lead(o.created_at) OVER s AS next_at, min(o.created_at) OVER (PARTITION BY o.customer_id) AS first_at,
         lag(o.created_at, $5::int - 1) OVER s AS regular_from
       FROM pos_order o JOIN pos_customer k ON k.id = o.customer_id AND k.active WHERE o.branch_id = $1 AND ${NOT_CANCELLED_WHOLE}
       WINDOW s AS (PARTITION BY o.customer_id ORDER BY o.created_at, o.id))
     SELECT w.day::text AS day, count(*) FILTER (WHERE v.first_at >= ${before('$4')})::int AS new, count(*) FILTER (WHERE v.regular_from >= ${before('$6')})::int AS regular,
       count(*) FILTER (WHERE v.at < ${before('$7')})::int AS not_seen, count(*) FILTER (WHERE v.at < ${before('$8')})::int AS lost
     FROM w LEFT JOIN v ON v.at < w.t AND (v.next_at IS NULL OR v.next_at >= w.t) GROUP BY w.day ORDER BY w.day DESC`,
    [branchId, from, to, crm_new_days, crm_regular_orders, crm_regular_days, crm_not_seen_days, crm_lost_days])).rows;
  // The last row is the Sunday before the range: only for the change.
  const weeks = rows.slice(0, -1).map((row, index): CrmWeek => {
    const earlier = rows[index + 1]!;
    return { ...row, change: { new: row.new - earlier.new, regular: row.regular - earlier.regular, not_seen: row.not_seen - earlier.not_seen, lost: row.lost - earlier.lost } };
  });
  return { limits: { crm_new_days, crm_regular_days, crm_regular_orders, crm_not_seen_days, crm_lost_days }, weeks };
}

export class PgCrmReportRepository implements CrmReportRepository {
  constructor(private readonly pool: Pool) {}
  returning(range: CrmRange, auth: AuthContext) { return readFigures(this.pool, db => returning(db, auth.branchId, range)); }
  monthCustomers(query: CrmMonthCustomersQuery, auth: AuthContext) { return readFigures(this.pool, db => monthCustomers(db, auth.branchId, query)); }
  top(query: CrmTopQuery, withSpend: boolean, auth: AuthContext) { return readFigures(this.pool, db => top(db, auth.branchId, query, withSpend)); }
  calls(query: CrmCallsQuery, auth: AuthContext) { return readFigures(this.pool, db => calls(db, auth.branchId, query)); }
  feedback(range: CrmRange, rights: { complaints: boolean; reviews: boolean }, auth: AuthContext) {
    return readFigures(this.pool, db => feedback(db, auth.branchId, range, rights));
  }
  lists(range: CrmRange, auth: AuthContext) { return readFigures(this.pool, db => lists(db, auth.branchId, range)); }
}
