import type { Pool } from 'pg';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import {
  TOP_DISHES, type CustomerDish, type CustomerOrderItem, type CustomerOrderRow, type CustomerOrdersQuery, type CustomerPageRights,
  type CustomerPageSummary, type CustomerPeriod,
} from '../domain/customer-page.js';
import { NOT_CANCELLED_WHOLE, orderDays, readFigures, readPeriodFigures, STATS_JSON, type FiguresDb } from './customer-figures-sql.js';
import { customerNotFound } from './customer-store.js';
import { readOrderList } from './order-list-sql.js';
import { toOrderRow } from './order-sql.js';

/** CRM-1 (docs/engineering/crm-1-customer-page-contract.md): one customer's page. Read only; every statement reads one branch. */

/** R-5: a deal counts as itself; the quantity is what is left after cancellations. */
async function readDishes(db: FiguresDb, branchId: string, customerId: string, period: CustomerPeriod): Promise<CustomerDish[]> {
  return (await db.query<CustomerDish>({
    name: 'crm1-dishes',
    text: `SELECT x.menu_item_id, i.name, count(DISTINCT x.order_id)::int AS orders, sum(x.quantity)::int AS quantity
           FROM (SELECT l.menu_item_id, l.order_id, l.quantity - pos_line_cancelled_quantity(l.id) AS quantity
                 FROM pos_order o JOIN pos_order_line l ON l.order_id = o.id
                 WHERE o.branch_id = $1 AND o.customer_id = $2 AND l.line_kind <> 'DEAL_PART' AND ${NOT_CANCELLED_WHOLE} ${orderDays('$3', '$4')}) x
           JOIN menu_item i ON i.id = x.menu_item_id
           WHERE x.quantity > 0 GROUP BY x.menu_item_id, i.name
           ORDER BY orders DESC, quantity DESC, lower(i.name), x.menu_item_id LIMIT ${TOP_DISHES}`,
    values: [branchId, customerId, period.from ?? null, period.to ?? null],
  })).rows;
}

const COUNTED = { complaints: 'pos_complaint', reviews: 'pos_review', bookings: 'pos_booking' } as const;

export async function customerPageSummary(
  pool: Pool, branchId: string, id: string, period: CustomerPeriod, rights: CustomerPageRights,
): Promise<CustomerPageSummary> {
  return readFigures(pool, async db => {
    const head = (await db.query<{ stats: { first_order_at: string | null; last_order_at: string | null } }>({
      name: 'crm1-customer', text: `SELECT ${STATS_JSON} AS stats FROM pos_customer c WHERE c.id = $1 AND c.branch_id = $2`, values: [id, branchId],
    })).rows[0];
    if (!head) throw customerNotFound();
    const counted = async (part: keyof typeof COUNTED) => (rights[part]
      ? (await db.query<{ count: number }>({
        name: `crm1-count-${part}`, text: `SELECT count(*)::int AS count FROM ${COUNTED[part]} WHERE branch_id = $1 AND customer_id = $2`, values: [branchId, id],
      })).rows[0]!
      : null);
    const orders = rights.orders
      ? {
        ...await readPeriodFigures(db, branchId, id, period, rights.spend),
        first_order_at: head.stats.first_order_at, last_order_at: head.stats.last_order_at, dishes: await readDishes(db, branchId, id, period),
      }
      : null;
    return { orders, complaints: await counted('complaints'), reviews: await counted('reviews'), bookings: await counted('bookings') };
  });
}

const KARACHI_DAY = (day: string) => new Date(`${day}T00:00:00+05:00`);
const DAY_MS = 86_400_000;

/** R-6: the rows, amounts and states of the Orders list (order-list-sql.ts), with what was ordered. */
export async function customerOrders(pool: Pool, branchId: string, id: string, query: CustomerOrdersQuery): Promise<Page<CustomerOrderRow>> {
  return readFigures(pool, async db => {
    const known = (await db.query({ name: 'crm1-customer-exists', text: 'SELECT 1 FROM pos_customer WHERE id = $1 AND branch_id = $2', values: [id, branchId] })).rows;
    if (known.length === 0) throw customerNotFound();
    const rows = await readOrderList(db, branchId, null, {
      customer_id: id, cursor: query.cursor,
      ...(query.from === undefined || query.to === undefined ? {}
        : { from: KARACHI_DAY(query.from).toISOString(), to: new Date(KARACHI_DAY(query.to).getTime() + DAY_MS).toISOString() }),
    }, false, query.limit + 1);
    const extra = new Map((await db.query<{ id: string; on_credit: boolean; refunded: string; items: CustomerOrderItem[] }>({
      name: 'crm1-order-extra',
      text: `SELECT o.id,
               EXISTS (SELECT 1 FROM pos_bill b JOIN pos_payment p ON p.bill_id = b.id WHERE b.order_id = o.id AND p.method_kind = 'CREDIT') AS on_credit,
               COALESCE((SELECT sum(f.amount) FROM pos_refund f WHERE f.order_id = o.id), 0)::numeric(14,2)::text AS refunded,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('item_name', x.item_name, 'size_name', x.size_name, 'quantity', x.quantity) ORDER BY x.batch_no, x.line_no)
                 FROM (SELECT l.item_name, l.size_name, l.batch_no, l.line_no,
                              CASE WHEN ${NOT_CANCELLED_WHOLE} THEN l.quantity - pos_line_cancelled_quantity(l.id) ELSE l.quantity END AS quantity
                       FROM pos_order_line l WHERE l.order_id = o.id AND l.line_kind <> 'DEAL_PART') x WHERE x.quantity > 0), '[]'::jsonb) AS items
             FROM pos_order o WHERE o.branch_id = $1 AND o.id = ANY($2::uuid[])`,
      values: [branchId, rows.map(row => row.id)],
    })).rows.map(row => [row.id, row]));
    return toPage(rows, query.limit, row => [row.sort_text, row.id], row => {
      const { id: orderId, order_number, order_type, order_reference, created_at, grand_total, payment_state } = toOrderRow(row);
      const { on_credit, refunded, items } = extra.get(orderId)!;
      return { id: orderId, order_number, order_type, order_reference, created_at, grand_total, payment_state, on_credit, refunded, items };
    });
  });
}
