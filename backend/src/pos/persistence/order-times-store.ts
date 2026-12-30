import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { toPage } from '../../inventory/domain/paging.js';
import {
  BAND_EDGES, BANDS, limitOf, STAGES, TIMING_PAGE, type DeliveryRow, type DepartmentRow, type Limits, type Stage, type StageAverages, type TimedOrder, type TimingGroups,
  type TimingOrders, type TimingQuery, type TimingReport, type TimingSummary, type TypeRow, type Untimed,
} from '../domain/order-times.js';
import { ORDER_TYPES, type OrderType } from '../domain/order-types.js';
import { quantityShare, RANGE_OF_ORDERS } from './item-sales-store.js';
import { readSettings } from './order-sql.js';
import { n } from './report-store.js';
import { dates } from './sales-list-store.js';
import { many, read, readDays, serverTime, T_DAYS, type Row } from './sales-report-store.js';
import { ts } from './sql-time.js';

/**
 * Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md T-1 to T-6): "Kitchen aur delivery ka waqt", in one
 * REPEATABLE READ READ ONLY transaction. $1 = the branch (the caller's), $2 = the day ids, $3 = the order type or NULL,
 * $4 = the kitchen limit, $5 = the delivery limit. Late = the limit is reached, seconds >= limit x 60, as the kitchen
 * screen turns red (T-5); within = below it. Fixed texts with numbered parameters only. No customer
 * column is read (T-6); nothing of the rider's money.
 */

/** T-2: seconds from one stored time to the next; none when the end is missing or lies before its start. */
const seconds = (from: string, to: string) => `CASE WHEN ${to} >= ${from} THEN EXTRACT(EPOCH FROM ${to} - ${from}) END`;
/** T-2: whole minutes, rounded down; an average is of the seconds. */
const minutes = (value: string) => `floor(${value} / 60)::int`;
const average = (value: string, where = '') => `floor(avg(${value})${where} / 60)::int`;
const longest = (value: string, where = '') => `floor(max(${value})${where} / 60)::int`;

/**
 * o = the orders of the days that are not cancelled whole (T-3) with their four times (T-1). `total` is written to
 * the door for a delivery order (never `settled_at`), written to given for the others. The area and the rider are the
 * hand-over's; an order not handed over yet has the area written on it.
 */
const ORDERS = `WITH ${T_DAYS},
o AS MATERIALIZED (
  SELECT o.id, o.order_number, o.token_no, o.order_type, o.created_at, pos_order_delivery_like(o.order_type) AS delivery,
         COALESCE(h.delivery_area_id, o.delivery_area_id) AS area_id, h.rider_id,
         ${seconds('o.created_at', 'o.ready_at')} AS kitchen, ${seconds('o.ready_at', 'o.done_at')} AS wait, ${seconds('o.done_at', 'h.delivered_at')} AS road,
         CASE WHEN pos_order_delivery_like(o.order_type) THEN ${seconds('o.created_at', 'h.delivered_at')} ELSE ${seconds('o.created_at', 'o.done_at')} END AS total
  FROM t JOIN pos_order o ON o.business_day_id = t.id LEFT JOIN pos_rider_handover h ON h.order_id = o.id
  WHERE o.branch_id = $1 AND ($3::text IS NULL OR o.order_type = $3)
    AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER' AND c.refund_id IS NULL))`;

/** T-4: the band of a time, 0 to 5. */
const band = (value: string) => `CASE ${BAND_EDGES.map((edge, index) => `WHEN ${minutes(value)} <= ${edge} THEN ${index}`).join(' ')} ELSE ${BAND_EDGES.length} END`;
const bands = (name: string, value: string, where = '') => Array.from({ length: BANDS }, (_, index) =>
  `count(*) FILTER (WHERE ${where}${band(value)} = ${index} AND ${value} IS NOT NULL)::int AS ${name}_${index}`).join(', ');
const AVERAGES = `${average('kitchen')} AS kitchen, ${average('wait')} AS wait, ${average('road')} AS road`;
const DOOR = `count(*) FILTER (WHERE delivery)::int AS delivery_orders, count(total) FILTER (WHERE delivery)::int AS delivered,
       ${average('total', ' FILTER (WHERE delivery)')} AS door, count(*) FILTER (WHERE delivery AND total < $5 * 60)::int AS within`;

/** Every view: the orders and the two lines of T-2. */
const HEAD_SQL = `${ORDERS}
SELECT count(*)::int AS orders, count(*) FILTER (WHERE kitchen IS NULL)::int AS not_ready, count(*) FILTER (WHERE delivery)::int AS delivery_orders,
       count(*) FILTER (WHERE delivery AND total IS NULL)::int AS not_delivered, $4::int AS kitchen_limit, $5::int AS delivery_limit FROM o`;

const SUMMARY_SQL = `${ORDERS}
SELECT order_type, count(*)::int AS orders, count(kitchen)::int AS kitchen_orders, ${AVERAGES}, ${average('total')} AS total, ${longest('total')} AS longest,
       ${DOOR}, ${longest('total', ' FILTER (WHERE delivery)')} AS door_longest, $4::int AS kitchen_limit,
       ${bands('kitchen', 'kitchen')}, ${bands('door', 'total', 'delivery AND ')}
FROM o GROUP BY GROUPING SETS ((order_type), ())`;

/**
 * T-6: a ticket from its arrival on the department's screen to Ready; a ticket cancelled whole is none. Late (R-6 of
 * item-preparation-time-contract.md): the limit of the items made last, stamped on the ticket when it became Ready;
 * the general limit $4 counts when one of them had no time of its own.
 */
const DEPARTMENTS_SQL = `${ORDERS},
k AS (SELECT k.department_id, ${seconds('k.created_at', 'k.ready_at')} AS taken, GREATEST(k.prep_minutes, CASE WHEN k.prep_general THEN $4::int END) AS late_at, $5::int AS delivery_limit
      FROM o JOIN kds_ticket k ON k.order_id = o.id AND k.status <> 'CANCELLED'),
s AS (SELECT department_id, GROUPING(department_id) AS whole, count(*)::int AS tickets, count(taken)::int AS timed, ${average('taken')} AS average,
             ${longest('taken')} AS longest, count(*) FILTER (WHERE taken >= late_at * 60)::int AS over
      FROM k GROUP BY GROUPING SETS ((department_id), ()))
SELECT s.*, d.name FROM s LEFT JOIN pos_department d ON d.id = s.department_id AND d.branch_id = $1
ORDER BY s.whole, d.sort_order, lower(d.name), s.department_id`;

/** T-6: the delivery orders by area and by rider; `level` 1 = areas, 2 = riders, 3 = all. No rider money. */
const DELIVERY_SQL = `${ORDERS},
s AS (SELECT area_id, rider_id, GROUPING(area_id) + 2 * GROUPING(rider_id) AS grouped, count(*)::int AS orders, ${AVERAGES}, ${DOOR}, $4::int AS kitchen_limit
      FROM o WHERE delivery GROUP BY GROUPING SETS ((area_id), (rider_id), ()))
SELECT CASE s.grouped WHEN 2 THEN 1 WHEN 1 THEN 2 ELSE 3 END AS level, COALESCE(s.area_id, s.rider_id) AS id, COALESCE(a.name, r.name) AS name,
       s.orders, s.delivered, s.kitchen, s.wait, s.road, s.door, s.within
FROM s LEFT JOIN pos_delivery_area a ON a.id = s.area_id AND a.branch_id = $1 LEFT JOIN pos_rider r ON r.id = s.rider_id AND r.branch_id = $1
ORDER BY level, COALESCE(s.area_id, s.rider_id) IS NULL, a.sort_order, lower(COALESCE(a.name, r.name)), id`;

/** By the total time the list is of the delivery orders (written to the door), as the design's. */
const listed = (stage: Stage) => (stage === 'total' ? 'o.delivery' : 'true');
/** l = the orders whose stage has reached $6 minutes. The stage is one of four fixed column names. */
const listSql = (stage: Stage) => `${ORDERS},
l AS MATERIALIZED (SELECT o.*, o.${stage} AS taken, $4::int AS kitchen_limit, $5::int AS delivery_limit FROM o WHERE ${listed(stage)} AND o.${stage} >= $6 * 60)`;

/** Longest first, then the order id; $7, $8 = the last row of the page before, $9 = how many (NULL: all). */
const pageSql = (stage: Stage) => `${listSql(stage)}
SELECT l.id, l.order_number::int AS order_number, l.token_no, l.order_type, ${ts('l.created_at')} AS written_at, l.taken::text AS sort_text,
       ${STAGES.map(x => `${minutes(`l.${x}`)} AS ${x}`).join(', ')}, a.name AS area, r.name AS rider,
       (SELECT d.name FROM kds_ticket k JOIN pos_department d ON d.id = k.department_id
        WHERE k.order_id = l.id AND k.status <> 'CANCELLED' AND k.ready_at IS NOT NULL ORDER BY k.ready_at DESC, k.id LIMIT 1) AS late_department
FROM l LEFT JOIN pos_delivery_area a ON a.id = l.area_id LEFT JOIN pos_rider r ON r.id = l.rider_id
WHERE $7::numeric IS NULL OR l.taken < $7::numeric OR (l.taken = $7::numeric AND l.id > $8::uuid)
ORDER BY l.taken DESC, l.id LIMIT $9::int`;

/** Of the whole list: how many, and in how many each stage is the order's longest one (the earlier stage on a tie). */
const listedSql = (stage: Stage) => `${listSql(stage)}
SELECT (SELECT count(o.${stage})::int FROM o WHERE ${listed(stage)}) AS timed, count(l.id)::int AS listed,
       count(*) FILTER (WHERE l.kitchen = GREATEST(l.kitchen, l.wait, l.road))::int AS kitchen,
       count(*) FILTER (WHERE l.wait = GREATEST(l.kitchen, l.wait, l.road) AND l.kitchen IS DISTINCT FROM l.wait)::int AS wait,
       count(*) FILTER (WHERE l.road = GREATEST(l.kitchen, l.wait, l.road) AND l.kitchen IS DISTINCT FROM l.road AND l.wait IS DISTINCT FROM l.road)::int AS road
FROM l`;

const whole = (value: unknown): number | null => (value === null || value === undefined ? null : n(value));
const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));
const averagesOf = (x: Row): StageAverages => ({ kitchen: whole(x.kitchen), wait: whole(x.wait), road: whole(x.road) });

type Head = Pick<TimingSummary, 'from' | 'to' | 'order_type' | 'days' | 'orders' | 'limits' | 'not_ready' | 'not_delivered' | 'server_time'>;
interface Asked { values: unknown[]; limits: Limits; head: Head }

async function ask(client: PoolClient, auth: AuthContext, query: TimingQuery): Promise<Asked> {
  // The orders of the days, their tickets and hand-overs are read through their indexes (ADR-0021).
  await client.query(RANGE_OF_ORDERS);
  const settings = await readSettings(client, auth.branchId);
  const limits: Limits = { kitchen_minutes: settings.late_after_minutes, delivery_minutes: settings.delivery_limit_minutes };
  const days = await readDays(client, auth.branchId, query.from, query.to);
  const values = [auth.branchId, days.map(x => x.id), query.order_type ?? null, limits.kitchen_minutes, limits.delivery_minutes];
  const x = (await many(client, 'timing-head', HEAD_SQL, values))[0]!;
  const untimed = (orders: unknown, of: unknown): Untimed => ({ orders: n(orders), of: n(of) });
  return {
    values, limits,
    head: {
      from: query.from, to: query.to, order_type: query.order_type ?? null, days: dates(days), orders: n(x.orders), limits,
      not_ready: untimed(x.not_ready, x.orders), not_delivered: untimed(x.not_delivered, x.delivery_orders), server_time: await serverTime(client),
    },
  };
}

async function summary(client: PoolClient, { values, head }: Asked): Promise<TimingSummary> {
  const rows = await many(client, 'timing-summary', SUMMARY_SQL, values);
  const all = rows.find(x => x.order_type === null)!;
  const bandsOf = (name: string) => Array.from({ length: BANDS }, (_, index) => n(all[`${name}_${index}`]));
  const typed = new Map(rows.filter(x => x.order_type !== null).map(x => [String(x.order_type), x]));
  return {
    view: 'summary', ...head,
    kitchen: { average: whole(all.kitchen), orders: n(all.kitchen_orders) },
    door: {
      average: whole(all.door), orders: n(all.delivered), within: n(all.within), over: n(all.delivered) - n(all.within),
      longest: whole(all.door_longest),
    },
    bands: { kitchen: bandsOf('kitchen'), door: bandsOf('door') },
    by_type: ORDER_TYPES.filter(type => typed.has(type)).map((type): TypeRow => {
      const x = typed.get(type)!;
      return { order_type: type, orders: n(x.orders), ...averagesOf(x), total: whole(x.total), longest: whole(x.longest) };
    }),
    total: { orders: n(all.orders), ...averagesOf(all), longest: whole(all.longest) },
  };
}

async function groups(client: PoolClient, { values, head }: Asked): Promise<TimingGroups> {
  const department = (x: Row): DepartmentRow => ({
    department_id: text(x.department_id), name: text(x.name), tickets: n(x.tickets), timed: n(x.timed), average: whole(x.average), longest: whole(x.longest),
    over: n(x.over), share: quantityShare(n(x.over), n(x.timed)),
  });
  const departments = await many(client, 'timing-departments', DEPARTMENTS_SQL, values);
  const delivery = (x: Row): DeliveryRow => ({
    id: text(x.id), name: text(x.name), orders: n(x.orders), delivered: n(x.delivered), ...averagesOf(x), door: whole(x.door),
    within: n(x.within), share: quantityShare(n(x.within), n(x.delivered)),
  });
  const delivered = await many(client, 'timing-delivery', DELIVERY_SQL, values);
  const level = (value: number) => delivered.filter(x => n(x.level) === value).map(delivery);
  return {
    view: 'groups', ...head,
    departments: departments.filter(x => n(x.whole) === 0).map(department), departments_total: department(departments.find(x => n(x.whole) === 1)!),
    areas: level(1), riders: level(2), delivery_total: level(3)[0]!,
  };
}

const LIST_STAGES = ['kitchen', 'wait', 'road'] as const;
type ListedRow = TimedOrder & { sort_text: string };

async function orders(client: PoolClient, { values, limits, head }: Asked, query: TimingQuery, limit: number | null): Promise<TimingOrders> {
  const stage = query.stage ?? 'total';
  const over = query.over ?? limitOf(stage, limits);
  const none = { view: 'orders' as const, ...head, stage, over, rows: [], next_cursor: null, listed: 0, timed: 0, share: null, longest: null, slowest: null };
  // Wait and road have no limit: with no minutes asked nothing is listed, and `over: null` says why.
  if (over === null) return none;
  const listValues = [...values, over];
  const counts = (await many(client, `timing-listed-${stage}`, listedSql(stage), listValues))[0]!;
  const page = (from: [string, string] | undefined, size: number | null) =>
    many(client, `timing-page-${stage}`, pageSql(stage), [...listValues, from?.[0] ?? null, from?.[1] ?? null, size]) as Promise<unknown> as Promise<ListedRow[]>;
  const found = await page(query.cursor, limit === null ? null : limit + 1);
  const first = query.cursor === undefined ? found[0] : (await page(undefined, 1))[0];
  const most = LIST_STAGES.map(key => ({ stage: key, orders: n(counts[key]) })).reduce((best, x) => (x.orders > best.orders ? x : best));
  return {
    ...none, ...toPage(found, limit ?? found.length, row => [row.sort_text, row.id], ({ sort_text: _sort, ...row }): TimedOrder => { void _sort; return { ...row, order_type: row.order_type as OrderType }; }),
    listed: n(counts.listed), timed: n(counts.timed), share: quantityShare(n(counts.listed), n(counts.timed)),
    longest: first ? { minutes: first[stage]!, order_number: first.order_number, token_no: first.token_no, area: first.area } : null,
    slowest: most.orders > 0 ? most : null,
  };
}

/** GET /api/pos/reports/timing; `limit` null = the whole list (its CSV). */
export function timingReport(pool: Pool, auth: AuthContext, query: TimingQuery, limit: number | null = TIMING_PAGE): Promise<TimingReport> {
  return read(pool, async (client): Promise<TimingReport> => {
    const asked = await ask(client, auth, query);
    return query.view === 'summary' ? summary(client, asked) : query.view === 'groups' ? groups(client, asked) : orders(client, asked, query, limit);
  });
}
