import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import type { WaiterFigures, WaiterRow, WaitersQuery, WaitersReport } from '../domain/waiter-sales.js';
import { addMoney, average, share } from '../domain/sales-report.js';
import { byAmount, groupBy } from './item-sales-store.js';
import { m, n } from './report-store.js';
import { dates, MANY_ORDERS, RANGE_SALES_SQL, swap } from './sales-list-store.js';
import { CANCELLED_LINES, many, O_ORDERS, read, readDays, serverTime, T_DAYS, type Row } from './sales-report-store.js';

/**
 * Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md T-7): the dine-in sale by waiter, in one REPEATABLE
 * READ READ ONLY transaction, as at each day's close (else now). $1 = the branch (the caller's), $2 = the day ids.
 */

/**
 * The Sale report's own statement, one row more per waiter: only what it groups by differs, never a figure. The guests
 * are counted on the same orders as `orders`.
 */
export const WAITER_SALES_CHANGES: readonly (readonly [string, string])[] = [
  ['  SELECT t.id AS day_id, o.id,', '  SELECT t.id AS day_id, o.waiter_id, o.covers, o.id,'],
  ['SELECT day_id, order_type,\n', 'SELECT day_id, order_type, waiter_id, sum(covers) FILTER (WHERE NOT cancelled_whole AND total IS NOT NULL) AS guests,\n'],
  ['GROUP BY day_id, order_type;', 'GROUP BY day_id, order_type, waiter_id;'],
];
export const WAITER_SALES_SQL = WAITER_SALES_CHANGES.reduce((text, [from, to]) => swap(text, from, to), RANGE_SALES_SQL);

const DINE_IN = 'DINE_IN';
/** 8.1 D-5's cancellations (its own SQL part) of the dine-in orders, by waiter; $3 = NULL (no shifts chosen). */
const WAITER_CANCELLED_SQL = `WITH ${T_DAYS}, ${O_ORDERS},
${CANCELLED_LINES}
SELECT po.waiter_id, sum(c.amount) AS amount FROM c JOIN pos_order po ON po.id = c.order_id WHERE po.order_type = '${DINE_IN}' GROUP BY po.waiter_id`;

const NONE = '';
const keyOf = (x: Row) => (x.waiter_id === null ? NONE : String(x.waiter_id));

/** GET /api/pos/reports/waiters. */
export function waitersReport(pool: Pool, auth: AuthContext, query: WaitersQuery): Promise<WaitersReport> {
  return read(pool, async client => {
    await client.query(MANY_ORDERS);
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const values = [auth.branchId, days.map(x => x.id)];
    const sales = (await many(client, 'waiter-sales', WAITER_SALES_SQL, values)).filter(x => x.order_type === DINE_IN);
    const cancelled = await many(client, 'waiter-cancelled', WAITER_CANCELLED_SQL, [...values, null]);
    const all = addMoney(sales.map(x => m(x.sales_total)));
    const figures = (sold: readonly Row[], gone: readonly Row[]): WaiterFigures => {
      const [orders, guests, sale] = [sold.reduce((sum, x) => sum + n(x.orders), 0), sold.reduce((sum, x) => sum + n(x.guests), 0), addMoney(sold.map(x => m(x.sales_total)))];
      return {
        orders, guests, sale, share: share(sale, all), per_order: average(sale, orders), per_guest: average(sale, guests),
        discounts: addMoney(sold.map(x => m(x.discounts))), cancelled: addMoney(gone.map(x => m(x.amount))),
      };
    };
    const [sold, gone] = [groupBy(sales, keyOf), groupBy(cancelled, keyOf)];
    const ids = [...new Set([...sold.keys(), ...gone.keys()])];
    const names = new Map((await many(client, 'waiter-names', 'SELECT id, name, active FROM pos_waiter WHERE branch_id = $1 AND id = ANY($2::uuid[])',
      [auth.branchId, ids.filter(id => id !== NONE)])).map(x => [String(x.id), x]));
    const rows = ids.map((id): WaiterRow => ({
      waiter_id: id === NONE ? null : id, name: id === NONE ? null : String(names.get(id)?.name ?? ''), active: id === NONE ? null : names.get(id)?.active === true,
      ...figures(sold.get(id) ?? [], gone.get(id) ?? []),
    })).filter(x => x.orders > 0 || x.sale !== '0.00' || x.cancelled !== '0.00')
      // Most sale first; the orders without a waiter last.
      .sort((a, b) => Number(a.waiter_id === null) - Number(b.waiter_id === null) || byAmount({ amount: a.sale, name: a.name }, { amount: b.sale, name: b.name }));
    return {
      from: query.from, to: query.to, days: dates(days), open: days.some(x => x.status === 'OPEN'), rows, total: figures(sales, cancelled), server_time: await serverTime(client),
    };
  });
}
