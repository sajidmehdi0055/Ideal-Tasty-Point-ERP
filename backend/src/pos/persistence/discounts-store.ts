import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import {
  amountOf, groupRows, LIST_PAGE, ordersOf, pageOf, peopleOf, reasonKey, SELF, spellingOf, totalsOf, type Counted, type DiscountsQuery, type DiscountsReport,
} from '../domain/cancel-discount.js';
import type { OrderType } from '../domain/order-types.js';
import { addMoney, fineShare } from '../domain/sales-report.js';
import { RANGE_OF_ORDERS } from './item-sales-store.js';
import { countedDiscountsSql } from './pos5-sql.js';
import { dates, RANGE_SALES_SQL } from './sales-list-store.js';
import { many, read, readDays, serverTime } from './sales-report-store.js';
import { ts } from './sql-time.js';

/**
 * Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md D-1 to D-3): "Discounts", in one REPEATABLE
 * READ READ ONLY transaction, as at each day's close (else now). $1 = the branch (the caller's), $2 = the day ids.
 */

/** The Sale report's own statement up to its orders `o`: each order's items, cancellations, discount and total. */
const [RANGE_ORDERS, ...SUMS] = RANGE_SALES_SQL.split('\nSELECT day_id, order_type,\n');
if (SUMS.length !== 1) throw new Error('Derived report statement: the Sale report\'s orders end once');
/**
 * D-1: the orders whose discount the Sale report counts (not cancelled whole, paid or handed over), each with its
 * counted discounts by the day report's formula. `sale_items` = the Sale report's Items by order type, on every row.
 */
export const DISCOUNTS_SQL = `${RANGE_ORDERS},
s AS (SELECT jsonb_object_agg(i.order_type, i.items) AS sale_items
      FROM (SELECT o.order_type, (sum(o.items_total) - sum(o.cancelled))::numeric(14,2)::text AS items FROM o GROUP BY o.order_type) i),
x AS (SELECT ord.id AS order_id, ord.day_id, ord.order_type, ord.items_total - ord.cancelled AS order_items, d.*
      FROM o ord CROSS JOIN LATERAL (${countedDiscountsSql('ord.id', 'ord.day_id')}) d
      WHERE NOT ord.cancelled_whole AND ord.total IS NOT NULL AND ord.discount > 0 AND d.counted > 0)
SELECT s.sale_items, x.id, x.order_id, po.order_number::int AS order_number, po.token_no, x.order_type, ${ts('x.created_at')} AS given_at,
       to_char(bd.business_date, 'YYYY-MM-DD') AS business_date, x.item_name AS item, NULLIF(x.size_name, '') AS size, x.base::numeric(14,2)::text AS base, x.kind,
       x.value::text AS value, x.counted::text AS amount, sum(x.counted) OVER (PARTITION BY x.order_id) = x.order_items AS free,
       x.requested_by AS by_id, ru.display_name AS by, x.approved_by AS approved_by_id, au.display_name AS approved_by, x.reason
FROM s LEFT JOIN x ON true LEFT JOIN pos_order po ON po.id = x.order_id LEFT JOIN pos_business_day bd ON bd.id = x.day_id
LEFT JOIN app_user ru ON ru.id = x.requested_by LEFT JOIN app_user au ON au.id = x.approved_by
ORDER BY x.created_at DESC, x.id DESC`;

interface GivenRow {
  id: string; order_id: string; order_number: number; token_no: number | null; order_type: OrderType; given_at: string; business_date: string;
  item: string | null; size: string | null; base: string; kind: 'AMOUNT' | 'PERCENT'; value: string; amount: string; free: boolean;
  by_id: string; by: string; approved_by_id: string | null; approved_by: string | null; reason: string;
}
type Given = GivenRow & Counted & { action_id: string };

/** GET /api/pos/reports/discounts; `limit` null = the whole list (its CSV). */
export function discountsReport(pool: Pool, auth: AuthContext, query: DiscountsQuery, limit: number | null = LIST_PAGE): Promise<DiscountsReport> {
  return read(pool, async (client): Promise<DiscountsReport> => {
    await client.query(RANGE_OF_ORDERS);
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const answer = await many(client, 'given-discounts', DISCOUNTS_SQL, [auth.branchId, days.map(x => x.id)]);
    const found = (answer as unknown as GivenRow[]).filter(x => x.id !== null).map((x): Given => ({ ...x, action_id: x.id, count: 1 }));
    const rows = found.filter(x => (query.order_type === undefined || x.order_type === query.order_type) && (query.free === undefined || x.free)
      && (query.by === undefined || x.by_id === query.by) && (query.approved_by === undefined || (x.approved_by_id ?? SELF) === query.approved_by));
    const head = {
      is_sale_total: query.free === undefined && query.by === undefined && query.approved_by === undefined,
      from: query.from, to: query.to, order_type: query.order_type ?? null, days: dates(days), open: days.some(x => x.status === 'OPEN'),
      givers: peopleOf(found.map(x => ({ id: x.by_id, name: x.by }))),
      approvers: peopleOf(found.flatMap(x => (x.approved_by_id === null ? [] : [{ id: x.approved_by_id, name: x.approved_by! }]))),
    };
    const amount = amountOf(rows);
    if (query.view === 'orders') {
      const page = pageOf(rows, x => [x.given_at, x.id, 0], query.cursor, limit);
      return {
        view: 'orders', ...head, total: { discounts: rows.length, orders: ordersOf(rows), amount }, next_cursor: page.next_cursor,
        rows: page.rows.map(x => ({
          id: x.id, order_id: x.order_id, order_number: x.order_number, token_no: x.token_no, order_type: x.order_type, given_at: x.given_at, item: x.item, size: x.size,
          base: x.base, kind: x.kind, value: x.value, amount: x.amount, free: x.free, by: x.by, approved_by: x.approved_by, reason: x.reason,
        })),
        server_time: await serverTime(client),
      };
    }
    const itemsByType = Object.entries((answer[0]!.sale_items ?? {}) as Record<string, string>);
    const saleItems = addMoney(itemsByType.filter(([type]) => query.order_type === undefined || type === query.order_type).map(([, items]) => items));
    const free = rows.filter(x => x.free);
    return {
      view: 'summary', ...head, total: totalsOf(rows, amount), sale_items: saleItems, sale_share: fineShare(amount, saleItems),
      free: { orders: ordersOf(free), amount: amountOf(free) }, by_giver: groupRows(rows, x => x.by_id, list => list[0]!.by),
      by_approver: groupRows(rows, x => x.approved_by_id ?? SELF, list => list[0]!.approved_by), by_reason: groupRows(rows, x => reasonKey(x.reason), spellingOf),
      by_type: groupRows(rows, x => x.order_type), by_day: groupRows(rows, x => x.business_date).sort((a, b) => b.key.localeCompare(a.key)),
      server_time: await serverTime(client),
    };
  });
}
