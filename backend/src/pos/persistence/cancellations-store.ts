import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import {
  amountOf, groupRows, LIST_PAGE, ordersOf, pageOf, peopleOf, reasonKey, spellingOf, totalsOf, type CancellationsQuery, type CancellationsReport, type Counted,
  type DeletedDraft, type Person,
} from '../domain/cancel-discount.js';
import type { OrderType } from '../domain/order-types.js';
import { share, type ReportDay } from '../domain/sales-report.js';
import { quantityShare, RANGE_OF_ORDERS } from './item-sales-store.js';
import { n } from './report-store.js';
import { dates } from './sales-list-store.js';
import { many, read, readDays, serverTime, T_DAYS } from './sales-report-store.js';
import { ts } from './sql-time.js';

/**
 * Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md C-1 to C-6): "Cancellations", in one
 * REPEATABLE READ READ ONLY transaction. One statement reads every cancelled line of the days, newest first; the
 * filters, sums, people and pages of every view come from those same rows (domain/cancel-discount.ts). $1 = the branch
 * (the caller's), $2 = the day ids, $3 = the last date asked. No customer column and no remark is read (P-1).
 */

/**
 * C-1: w = the moments that belong to each day: after the close of the day before, up to its own close (now while it is
 * open). So a moment between two days is the next day's, one exactly at a close the closed day's, and nothing is in two
 * days. The row without an id is the time since the newest day's close, while no other is open; only for a range that
 * reaches that day, so an older day's answer never moves.
 */
const DAY_WINDOWS = `${T_DAYS},
b AS (SELECT d.id, d.business_date, d.closed_at, COALESCE(lag(d.closed_at) OVER o, '-infinity') AS after, row_number() OVER (ORDER BY d.opened_at DESC, d.id DESC) AS newest
      FROM pos_business_day d WHERE d.branch_id = $1 WINDOW o AS (ORDER BY d.opened_at, d.id)),
w AS (SELECT b.id, b.after, t.at FROM t JOIN b ON b.id = t.id
      UNION ALL SELECT NULL, b.closed_at, 'infinity' FROM b WHERE b.newest = 1 AND b.closed_at IS NOT NULL AND b.business_date <= $3::date)`;

/** C-3: a deal is one line, with what its parts add to its price (an extra amount, add-ons; Mahir 3.2, 3.3); a part is no line of its own. */
const CANCELLED_SQL = `WITH ${DAY_WINDOWS},
c AS MATERIALIZED (
  SELECT c.*, w.id AS day_id FROM w JOIN pos_cancellation c ON c.branch_id = $1 AND c.created_at > w.after AND c.created_at <= w.at)
SELECT cl.id, c.id AS action_id, c.day_id IS NULL AS pending, c.order_id, o.order_number::int AS order_number, o.token_no, o.order_type,
       ${ts('c.created_at')} AS cancelled_at, c.scope = 'ORDER' AS whole, l.line_no, l.item_name AS item, NULLIF(l.size_name, '') AS size, cl.quantity::int AS count,
       (cl.amount + COALESCE(part.amount, 0))::numeric(14,2)::text AS amount, cl.stage <> 'BEFORE_READY' AS made, c.requested_by AS by_id, ru.display_name AS by,
       au.display_name AS approved_by, c.reason, floor(EXTRACT(EPOCH FROM c.created_at - o.created_at) / 60)::int AS minutes,
       COALESCE(c.refund_id IS NULL AND c.created_at > own.closed_at, false) AS late, c.refund_id IS NOT NULL AS refunded,
       to_char(own.business_date, 'YYYY-MM-DD') AS order_date
FROM c JOIN pos_order o ON o.id = c.order_id JOIN pos_business_day own ON own.id = o.business_day_id
JOIN pos_cancellation_line cl ON cl.cancellation_id = c.id JOIN pos_order_line l ON l.id = cl.line_id AND l.line_kind <> 'DEAL_PART'
LEFT JOIN LATERAL (SELECT sum(pc.amount) AS amount FROM pos_cancellation_line pc JOIN pos_order_line p ON p.id = pc.line_id
                   WHERE l.line_kind = 'DEAL' AND pc.cancellation_id = c.id AND p.parent_line_id = l.id) part ON true
JOIN app_user ru ON ru.id = c.requested_by LEFT JOIN app_user au ON au.id = c.approved_by
ORDER BY c.created_at DESC, c.id DESC, l.line_no`;

interface CancelledRow extends Counted {
  id: string; action_id: string; pending: boolean; order_number: number; token_no: number | null; order_type: OrderType; cancelled_at: string; whole: boolean;
  line_no: number; item: string; size: string | null; made: boolean; by_id: string; by: string; approved_by: string | null; reason: string; minutes: number;
  late: boolean; refunded: boolean; order_date: string;
}

const WRITTEN_SQL = `WITH ${T_DAYS} SELECT count(*) AS orders FROM t JOIN pos_order o ON o.business_day_id = t.id WHERE $3::text IS NULL OR o.order_type = $3`;

/** C-6: what was held, its price as stored in the cart: (price + add-ons) x quantity of every line, a deal's parts with their extra amount.
 * A held cart's prices are the caller's own (up to 11 digits each), so its amount has no numeric(14,2) limit. */
const DRAFTS_SQL = `WITH ${DAY_WINDOWS}
SELECT dr.id, ${ts('dr.ended_at')} AS deleted_at, k.name AS counter, dr.snapshot ->> 'order_type' AS order_type, tb.name AS table, cart.items,
       round(cart.amount, 2)::text AS amount, cu.display_name AS held_by, dr.ended_by AS by_id, eu.display_name AS deleted_by, dr.ended_by <> dr.created_by AS other_person,
       floor(EXTRACT(EPOCH FROM dr.ended_at - dr.created_at) / 60)::int AS minutes
FROM w JOIN pos_order_draft dr ON dr.branch_id = $1 AND dr.status = 'DISCARDED' AND dr.ended_at > w.after AND dr.ended_at <= w.at
JOIN pos_counter k ON k.id = dr.pos_counter_id JOIN app_user cu ON cu.id = dr.created_by JOIN app_user eu ON eu.id = dr.ended_by
LEFT JOIN pos_table tb ON tb.branch_id = $1 AND dr.snapshot ->> 'order_type' = 'DINE_IN' AND tb.id::text = dr.snapshot ->> 'pos_table_id'
CROSS JOIN LATERAL (
  SELECT sum((x.line ->> 'quantity')::int * ((x.line ->> 'unit_price')::numeric
                + COALESCE((SELECT sum((a.addon ->> 'unit_price')::numeric) FROM jsonb_array_elements(x.line -> 'addons') AS a (addon)), 0))) AS amount,
         jsonb_agg(jsonb_build_object('quantity', (x.line ->> 'quantity')::int, 'name', x.line ->> 'item_name', 'size', NULLIF(x.line ->> 'size_name', '')) ORDER BY x.no)
           FILTER (WHERE x.line ->> 'line_kind' <> 'DEAL_PART') AS items
  FROM jsonb_array_elements(dr.snapshot -> 'lines') WITH ORDINALITY AS x (line, no)) cart
WHERE w.id IS NOT NULL
ORDER BY dr.ended_at DESC, dr.id DESC`;

type DraftRow = DeletedDraft & { by_id: string };
const deleter = (x: DraftRow): Person => ({ id: x.by_id, name: x.deleted_by });

async function drafts(client: PoolClient, values: unknown[], query: CancellationsQuery, days: readonly ReportDay[], limit: number | null): Promise<CancellationsReport> {
  const all = await many(client, 'deleted-drafts', DRAFTS_SQL, values) as unknown as DraftRow[];
  const rows = all.filter(x => query.by === undefined || x.by_id === query.by);
  const byPerson = peopleOf(rows.map(deleter)).map(({ id, name }) => ({ name, drafts: rows.filter(x => x.by_id === id).length }));
  const page = pageOf(rows, x => [x.deleted_at, x.id, 0], query.cursor, limit);
  return {
    view: 'drafts', from: query.from, to: query.to, days: dates(days), open: days.some(x => x.status === 'OPEN'), people: peopleOf(all.map(deleter)),
    rows: page.rows.map(({ by_id: _by, ...row }) => { void _by; return row; }), next_cursor: page.next_cursor,
    total: { drafts: rows.length, amount: amountOf(rows) },
    most: byPerson.reduce<(typeof byPerson)[number] | null>((best, x) => (best === null || x.drafts > best.drafts ? x : best), null),
    other_person: rows.filter(x => x.other_person).length, server_time: await serverTime(client),
  };
}

/** GET /api/pos/reports/cancellations; `limit` null = the whole list (its CSV). */
export function cancellationsReport(pool: Pool, auth: AuthContext, query: CancellationsQuery, limit: number | null = LIST_PAGE): Promise<CancellationsReport> {
  return read(pool, async (client): Promise<CancellationsReport> => {
    await client.query(RANGE_OF_ORDERS);
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const dayIds = days.map(x => x.id);
    const values = [auth.branchId, dayIds, query.to];
    if (query.view === 'drafts') return drafts(client, values, query, days, limit);

    const found = await many(client, 'cancelled-lines', CANCELLED_SQL, values) as unknown as CancelledRow[];
    const wanted = found.filter(x => (query.order_type === undefined || x.order_type === query.order_type) && (query.by === undefined || x.by_id === query.by)
      && (query.scope === undefined || x.whole === (query.scope === 'whole')) && (query.made === undefined || x.made === (query.made === 'yes')));
    const [rows, waiting] = [wanted.filter(x => !x.pending), wanted.filter(x => x.pending)];
    const head = {
      from: query.from, to: query.to, order_type: query.order_type ?? null, days: dates(days), open: days.some(x => x.status === 'OPEN'),
      people: peopleOf(found.filter(x => !x.pending).map(x => ({ id: x.by_id, name: x.by }))),
      pending: waiting.length > 0 ? { orders: ordersOf(waiting), amount: amountOf(waiting) } : null,
    };
    const amount = amountOf(rows);
    const total = totalsOf(rows, amount);
    if (query.view === 'items') {
      const page = pageOf(rows, x => [x.cancelled_at, x.action_id, x.line_no], query.cursor, limit);
      return {
        view: 'items', ...head, total: { lines: rows.length, orders: total.orders, items: total.count, amount }, next_cursor: page.next_cursor,
        rows: page.rows.map(x => ({
          id: x.id, order_id: x.order_id, order_number: x.order_number, token_no: x.token_no, order_type: x.order_type, cancelled_at: x.cancelled_at, whole: x.whole,
          item: x.item, size: x.size, quantity: x.count, amount: x.amount, made: x.made, by: x.by, approved_by: x.approved_by, reason: x.reason, minutes: x.minutes,
          late: x.late, refunded: x.refunded,
        })),
        server_time: await serverTime(client),
      };
    }
    const written = n((await many(client, 'written-orders', WRITTEN_SQL, [auth.branchId, dayIds, query.order_type ?? null]))[0]!.orders);
    const whole = ordersOf(rows.filter(x => x.whole));
    const late = rows.filter(x => x.late);
    const made = amountOf(rows.filter(x => x.made));
    return {
      view: 'summary', ...head, total, whole_orders: whole, part_orders: total.orders - whole, made: { amount: made, share: share(made, amount) },
      written_orders: written, written_share: quantityShare(total.orders, written),
      late: { orders: ordersOf(late), amount: amountOf(late), dates: [...new Set(late.map(x => x.order_date))].sort() },
      by_person: groupRows(rows, x => x.by_id, list => list[0]!.by), by_reason: groupRows(rows, x => reasonKey(x.reason), spellingOf),
      by_made: groupRows(rows, x => (x.made ? 'yes' : 'no')).sort((a, b) => b.key.localeCompare(a.key)), by_type: groupRows(rows, x => x.order_type),
      server_time: await serverTime(client),
    };
  });
}
