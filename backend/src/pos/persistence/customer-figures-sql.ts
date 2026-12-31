import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import type { CustomerListCode, CustomerListLimits, CustomerListsOverview } from '../domain/customer-lists.js';
import type { CustomerPeriod } from '../domain/customer-page.js';
import type { CustomerFigures, CustomerLevelHeld, LevelColour } from '../domain/pay-types.js';
import { ts } from './sql-time.js';

/**
 * The figures and levels of customers (Mahir parity 9.4, docs/engineering/mahir-9.4-groups-levels-contract.md 3): the only
 * place of rules L-2 to L-5. A level is a label worked out from the bills on every read; nothing is stored and nothing here
 * writes. Every statement reads one branch.
 */
type Db = Pick<PoolClient, 'query'>;
export type FiguresDb = Db;

/** A customer's order `o` that was cancelled whole never counts (Counter stats 1.2, L-2). */
export const NOT_CANCELLED_WHOLE = `NOT EXISTS (SELECT 1 FROM pos_cancellation x WHERE x.order_id = o.id AND x.scope = 'ORDER')`;

/** Orders of a customer without those cancelled whole (1.2, Q-3 default): first, last, count. */
export const STATS_JSON = `(SELECT jsonb_build_object('first_order_at', ${ts('min(o.created_at)')}, 'last_order_at', ${ts('max(o.created_at)')},
    'order_count', count(*))
  FROM pos_order o WHERE o.customer_id = c.id
    AND ${NOT_CANCELLED_WHOLE})`;

/**
 * L-2: the paid bills of customers of branch $1 with their spend = bill total less every refund of the bill, as known now;
 * `and` narrows them. The refunds are joined as one list for the whole branch (`all`), and looked up per bill for a few
 * customers: each the faster way, the same sum.
 */
export const spentBills = (scope: 'all' | 'some', and = '') => `SELECT o.customer_id, b.paid_at, b.total - COALESCE(r.amount, 0) AS net
  FROM pos_bill b JOIN pos_order o ON o.id = b.order_id
  LEFT JOIN ${scope === 'all' ? '(SELECT f.bill_id, sum(f.amount) AS amount FROM pos_refund f WHERE f.branch_id = $1 GROUP BY f.bill_id) r ON r.bill_id = b.id'
    : 'LATERAL (SELECT sum(f.amount) AS amount FROM pos_refund f WHERE f.bill_id = b.id) r ON true'}
  WHERE b.branch_id = $1 AND o.customer_id IS NOT NULL AND ${NOT_CANCELLED_WHOLE} ${and}`;

/** Per customer of branch $1 with at least one order: the value the list is sorted by (`v`), of all time; the last order as seconds, exact. */
export const SORT_VALUES = {
  spend: `SELECT s.customer_id, sum(s.net) AS v FROM (${spentBills('all')}) s GROUP BY s.customer_id`,
  orders: `SELECT o.customer_id, count(*) AS v FROM pos_order o WHERE o.branch_id = $1 AND o.customer_id IS NOT NULL AND ${NOT_CANCELLED_WHOLE}
    GROUP BY o.customer_id`,
  last_order: `SELECT o.customer_id, extract(epoch FROM max(o.created_at)) AS v FROM pos_order o
    WHERE o.branch_id = $1 AND o.customer_id IS NOT NULL AND ${NOT_CANCELLED_WHOLE} GROUP BY o.customer_id`,
} as const;

/**
 * The transaction these reads run in: one snapshot for the levels, the page and its figures. Without JIT: compiling the
 * window statements took longer than running them (contract 3, up to 1 second).
 */
export const readFigures = <T>(pool: Pool, work: (db: Db) => Promise<T>): Promise<T> =>
  inTransaction(pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL jit = off', work, 'Customer figures read and rollback failed', true);

export interface ActiveLevel {
  id: string; name: string; colour: LevelColour; rank: number; min_spend: string; min_orders: number; window_days: number; hold_days: number;
  /** now() less the longest window + hold of the active levels: no older bill can matter (passed as a value, contract 3). */
  since: string;
}

/** The active levels of a branch, the highest rank first. */
export async function readActiveLevels(db: Db, branchId: string): Promise<ActiveLevel[]> {
  return (await db.query<ActiveLevel>({
    name: 'mahir94-active-levels',
    text: `SELECT l.id, l.name, l.colour, l.rank, l.min_spend::text AS min_spend, l.min_orders, l.window_days, l.hold_days,
             (now() - make_interval(hours => 24 * max(l.window_days + l.hold_days) OVER ()))::text AS since
           FROM pos_customer_level l WHERE l.branch_id = $1 AND l.active ORDER BY l.rank DESC`,
    values: [branchId],
  })).rows;
}

/**
 * L-3 to L-5: who holds which level now (the highest held one), and until when; all customers of the branch, or only
 * `customerIds`. A day is 24 hours from paid_at, whatever the time zone of the connection.
 */
export async function readHeldLevels(db: Db, branchId: string, levels: readonly ActiveLevel[], customerIds: readonly string[] | null):
  Promise<Map<string, CustomerLevelHeld>> {
  if (levels.length === 0 || customerIds?.length === 0) return new Map();
  const values: unknown[] = [branchId, levels[0]!.since];
  const param = (value: unknown, type: string) => `$${values.push(value)}::${type}`;
  const only = customerIds === null ? '' : `AND o.customer_id = ANY(${param(customerIds, 'uuid[]')})`;
  const perLevel = levels.map((level, index) => {
    const spend = param(level.min_spend, 'numeric');
    const orders = param(level.min_orders, 'int');
    const hold = `make_interval(hours => 24 * ${param(level.hold_days, 'int')})`;
    // max(paid_at): the latest bill at which it was earned (L-4). 0 = this condition is not used.
    return `SELECT customer_id, ${index} AS place, max(paid_at) + ${hold} AS held_until FROM (
        SELECT customer_id, paid_at, sum(net) OVER w AS spend, count(*) OVER w AS orders FROM paid
        WINDOW w AS (PARTITION BY customer_id ORDER BY paid_at
                     RANGE BETWEEN make_interval(hours => 24 * ${param(level.window_days, 'int')}) PRECEDING AND CURRENT ROW)) e
      WHERE paid_at > now() - ${hold} AND ((${spend} > 0 AND spend >= ${spend}) OR (${orders} > 0 AND orders >= ${orders}))
      GROUP BY customer_id`;
  });
  const rows = (await db.query<{ customer_id: string; place: number; held_until: string }>(
    `WITH paid AS MATERIALIZED (SELECT s.customer_id, s.paid_at, s.net FROM (${spentBills(customerIds === null ? 'all' : 'some', `AND b.paid_at > $2::timestamptz ${only}`)}) s WHERE s.net > 0)
     SELECT DISTINCT ON (customer_id) customer_id, place, ${ts('held_until')} AS held_until FROM (${perLevel.join('\nUNION ALL\n')}) h
     ORDER BY customer_id, place`, values)).rows;
  return new Map(rows.map(row => {
    const { id, name, colour } = levels[row.place]!;
    return [row.customer_id, { id, name, colour, held_until: row.held_until }];
  }));
}

/** The levels held now by these customers (the Counter and one customer's page). */
export async function readLevelsOf(db: Db, branchId: string, customerIds: readonly string[]): Promise<Map<string, CustomerLevelHeld>> {
  return readHeldLevels(db, branchId, await readActiveLevels(db, branchId), customerIds);
}

const NO_ORDERS = { order_count: 0, last_order_at: null };

/**
 * Orders and last order (the Counter's stats) and, only `withSpend`, the spend of all time (L-2): of `customerIds`, or of
 * every customer of the branch. The getter answers zeros for a customer without orders.
 */
export async function readOrderFigures(db: Db, branchId: string, customerIds: readonly string[] | null, withSpend: boolean):
  Promise<(customerId: string) => CustomerFigures> {
  const values = customerIds === null ? [branchId] : [branchId, customerIds];
  const only = customerIds === null ? '' : 'AND o.customer_id = ANY($2::uuid[])';
  const scope = customerIds === null ? 'all' : 'some';
  const stats = new Map((await db.query<{ customer_id: string; order_count: number; last_order_at: string }>({
    name: `mahir94-order-stats-${scope}`,
    text: `SELECT o.customer_id, count(*)::int AS order_count, ${ts('max(o.created_at)')} AS last_order_at FROM pos_order o
           WHERE o.branch_id = $1 AND o.customer_id IS NOT NULL AND ${NOT_CANCELLED_WHOLE} ${only} GROUP BY o.customer_id`,
    values,
  })).rows.map(({ customer_id, ...row }) => [customer_id, row]));
  if (!withSpend) return id => stats.get(id) ?? NO_ORDERS;
  const spend = new Map((await db.query<{ customer_id: string; spend: string }>({
    name: `mahir94-spend-${scope}`,
    text: `SELECT s.customer_id, sum(s.net)::numeric(14,2)::text AS spend FROM (${spentBills(scope, only)}) s GROUP BY s.customer_id`,
    values,
  })).rows.map(row => [row.customer_id, row.spend]));
  return id => ({ ...(stats.get(id) ?? NO_ORDERS), spend: spend.get(id) ?? '0.00' });
}

/** CRM-1 (R-3): the orders `o` written on the calendar days `from` to `to` in Asia/Karachi; two NULLs = all. */
export const orderDays = (from: string, to: string) => `(${from}::date IS NULL OR o.created_at >= (${from}::date::timestamp AT TIME ZONE 'Asia/Karachi'))
  AND (${to}::date IS NULL OR o.created_at < ((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi'))`;

/** CRM-1 (R-4): one customer's orders written in a period and, only `withSpend`, their spend (L-2) and the average of the bills above 0. */
export async function readPeriodFigures(db: Db, branchId: string, customerId: string, period: CustomerPeriod, withSpend: boolean):
  Promise<{ order_count: number; spend?: string; average?: string | null }> {
  const values = [branchId, customerId, period.from ?? null, period.to ?? null];
  const { order_count } = (await db.query<{ order_count: number }>({
    name: 'crm1-period-orders',
    text: `SELECT count(*)::int AS order_count FROM pos_order o
           WHERE o.branch_id = $1 AND o.customer_id = $2 AND ${NOT_CANCELLED_WHOLE} AND ${orderDays('$3', '$4')}`,
    values,
  })).rows[0]!;
  if (!withSpend) return { order_count };
  const money = (await db.query<{ spend: string; average: string | null }>({
    name: 'crm1-period-spend',
    text: `SELECT COALESCE(sum(s.net), 0)::numeric(14,2)::text AS spend, (avg(s.net) FILTER (WHERE s.net > 0))::numeric(14,2)::text AS average
           FROM (${spentBills('some', `AND o.customer_id = $2 AND ${orderDays('$3', '$4')}`)}) s`,
    values,
  })).rows[0]!;
  return { order_count, ...money };
}

/* ---------- the automatic lists (CRM-2, docs/engineering/crm-2-customer-lists-contract.md 2) ---------- */

type Param = (value: unknown, type: string) => string;
/** R-4: a day is 24 hours back from now. */
const daysAgo = (days: string) => `now() - make_interval(hours => 24 * ${days})`;

/** R-5: what the four order lists look at, once per customer of branch $1. */
const orderFacts = (limits: CustomerListLimits, param: Param) => `SELECT o.customer_id, min(o.created_at) AS first_at, max(o.created_at) AS last_at,
    count(*) FILTER (WHERE o.created_at >= ${daysAgo(param(limits.crm_regular_days, 'int'))}) AS recent
  FROM pos_order o WHERE o.branch_id = $1 AND o.customer_id IS NOT NULL AND ${NOT_CANCELLED_WHOLE} GROUP BY o.customer_id`;
/** R-6: who of them is on which list. */
const ORDER_LISTS = {
  NEW: (limits: CustomerListLimits, param: Param) => `f.first_at >= ${daysAgo(param(limits.crm_new_days, 'int'))}`,
  REGULAR: (limits: CustomerListLimits, param: Param) => `f.recent >= ${param(limits.crm_regular_orders, 'int')}`,
  NOT_SEEN: (limits: CustomerListLimits, param: Param) => `f.last_at < ${daysAgo(param(limits.crm_not_seen_days, 'int'))}`,
  LOST: (limits: CustomerListLimits, param: Param) => `f.last_at < ${daysAgo(param(limits.crm_lost_days, 'int'))}`,
} as const;
const isOrderList = (code: CustomerListCode): code is keyof typeof ORDER_LISTS => code in ORDER_LISTS;

/** R-7: the orders whose bills count for the top buyers. */
const topOrders = (limits: CustomerListLimits, param: Param) => `AND o.created_at >= ${daysAgo(param(limits.crm_top_days, 'int'))}`;

/**
 * Who is on a list (`customer_id`; TOP also `v`, the spend of its days): the one text for the list, its CSV and its count.
 * R-9: a switched-off customer only on CREDIT; for TOP he takes no place among the highest.
 */
export function listMembers(code: CustomerListCode, limits: CustomerListLimits, param: Param): string {
  const active = 'JOIN pos_customer k ON k.id = m.customer_id AND k.active';
  if (isOrderList(code)) return `SELECT f.customer_id FROM (${orderFacts(limits, param)}) f JOIN pos_customer k ON k.id = f.customer_id AND k.active WHERE ${ORDER_LISTS[code](limits, param)}`;
  if (code === 'TOP') {
    return `SELECT m.customer_id, sum(m.net) AS v FROM (${spentBills('all', topOrders(limits, param))}) m ${active}
      GROUP BY m.customer_id HAVING sum(m.net) > 0 ORDER BY v DESC, m.customer_id LIMIT ${param(limits.crm_top_count, 'int')}`;
  }
  if (code === 'CREDIT') {
    return `SELECT k.id AS customer_id FROM pos_customer k CROSS JOIN LATERAL (SELECT l.balance_after FROM pos_customer_ledger l
      WHERE l.customer_id = k.id ORDER BY l.entry_no DESC LIMIT 1) b WHERE k.branch_id = $1 AND b.balance_after > 0`;
  }
  return `SELECT DISTINCT m.customer_id FROM pos_complaint m ${active} WHERE m.branch_id = $1 AND m.status <> 'CANCELLED'
    AND m.created_at >= ${daysAgo(param(limits.crm_complaint_days, 'int'))}`;
}

/** How many customers are on each list; the four order lists in one pass (the same facts and conditions as `listMembers`). */
export async function readListCounts(db: Db, branchId: string, limits: CustomerListLimits, withComplaints: boolean): Promise<CustomerListsOverview['counts']> {
  const collect = () => {
    const values: unknown[] = [branchId];
    return { values, param: ((value, type) => `$${values.push(value)}::${type}`) as Param };
  };
  const count = async (code: CustomerListCode) => {
    const { values, param } = collect();
    return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${listMembers(code, limits, param)}) x`, values)).rows[0]!.n;
  };
  const { values, param } = collect();
  const facts = orderFacts(limits, param);
  const columns = (Object.keys(ORDER_LISTS) as (keyof typeof ORDER_LISTS)[]).map(code => `count(*) FILTER (WHERE ${ORDER_LISTS[code](limits, param)})::int AS "${code}"`);
  const ordered = (await db.query<Record<keyof typeof ORDER_LISTS, number>>(
    `SELECT ${columns.join(', ')} FROM (${facts}) f JOIN pos_customer k ON k.id = f.customer_id AND k.active`, values)).rows[0]!;
  return { ...ordered, TOP: await count('TOP'), CREDIT: await count('CREDIT'), COMPLAINT: withComplaints ? await count('COMPLAINT') : null };
}

/** R-7: the spend in the days of the top buyers, of `customerIds`. */
export async function readTopSpend(db: Db, branchId: string, limits: CustomerListLimits, customerIds: readonly string[]): Promise<(customerId: string) => string> {
  const values: unknown[] = [branchId, customerIds];
  const param: Param = (value, type) => `$${values.push(value)}::${type}`;
  const spend = new Map((await db.query<{ customer_id: string; spend: string }>(
    `SELECT s.customer_id, sum(s.net)::numeric(14,2)::text AS spend
     FROM (${spentBills('some', `AND o.customer_id = ANY($2::uuid[]) ${topOrders(limits, param)}`)}) s GROUP BY s.customer_id`, values)).rows.map(row => [row.customer_id, row.spend]));
  return id => spend.get(id) ?? '0.00';
}
