import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import {
  addSales, compareHours, hourRows, largest, rushOf, smallest, usualDates, type HourFigures, type HourItemRow, type HourItems, type HourRow, type HourSale, type HoursQuery,
  type HoursReport, type HourUsual, type Measure, type OrdersAndSale, type WrittenHour,
} from '../domain/hour-sales.js';
import type { Figures, ReportColumn } from '../domain/item-sales.js';
import { ORDER_TYPES } from '../domain/order-types.js';
import { addDays, average, share, type ReportDay } from '../domain/sales-report.js';
import {
  byAmount, dayColumns, departmentsOf, figures, frame, groupBy, isEmpty, isNegative, itemRows, RANGE_OF_ORDERS, readEntries, readNames, total,
} from './item-sales-store.js';
import { m, n } from './report-store.js';
import { dates, MANY_ORDERS, RANGE_SALES_SQL, swap } from './sales-list-store.js';
import { many, read, readDays, serverTime, type Row } from './sales-report-store.js';
import { ownDateSql, writtenHourSql } from './written-hour.js';

/**
 * Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md): the sale by hour, in one REPEATABLE READ READ ONLY
 * transaction, as at each day's close (else now). $1 = the branch (the caller's), $2 = the day ids.
 */

/** H-3: the Sale report's own statement, one row more per hour: only what it groups by differs, never a figure. */
export const HOUR_SALES_CHANGES: readonly (readonly [string, string])[] = [
  ['WITH t AS (SELECT d.id, d.branch_id,', 'WITH t AS (SELECT d.id, d.business_date, d.branch_id,'],
  ['  SELECT t.id AS day_id, o.id,', `  SELECT t.id AS day_id, ${writtenHourSql('o')} AS hour, ${ownDateSql('o', 't')} AS own_date, o.id,`],
  ['SELECT day_id, order_type,\n', 'SELECT day_id, order_type, hour, own_date,\n'],
  ['GROUP BY day_id, order_type;', 'GROUP BY day_id, order_type, hour, own_date;'],
];
export const HOUR_SALES_SQL = HOUR_SALES_CHANGES.reduce((text, [from, to]) => swap(text, from, to), RANGE_SALES_SQL);

/** The rows of the statement that hold a counted order (not cancelled whole, not still unpaid: S-1). */
async function readHours(client: PoolClient, auth: AuthContext, days: readonly ReportDay[], query: HoursQuery) {
  return (await many(client, 'hour-sales', HOUR_SALES_SQL, [auth.branchId, days.map(x => x.id)]))
    .filter(x => (query.order_type === undefined || x.order_type === query.order_type) && n(x.orders) > 0);
}
/** `own_date` is a boolean here and its text in the entries of Item sale. */
const written = (rows: readonly Row[]): WrittenHour[] => rows.map(x => ({ hour: n(x.hour), own: String(x.own_date) === 'true' }));
const saleOf = (rows: readonly Row[]): OrdersAndSale => addSales(rows.map(x => ({ orders: n(x.orders), sale: m(x.sales_total) })));
const byHour = (rows: readonly Row[]) => groupBy(rows, x => String(x.hour));
const isOpen = (days: readonly ReportDay[]) => days.some(x => x.status === 'OPEN');

/** Views "order_type" and "day". */
async function hourSale(client: PoolClient, auth: AuthContext, query: HoursQuery & { view: 'order_type' | 'day' }): Promise<HourSale> {
  const byDay = query.view === 'day';
  await client.query(MANY_ORDERS);
  const days = await readDays(client, auth.branchId, query.from, query.to);
  const found = await readHours(client, auth, days, query);
  const { columns, columnOf } = byDay ? dayColumns(days)
    : { columns: ORDER_TYPES.map((key): ReportColumn => ({ key, open: false })), columnOf: (x: Row) => String(x.order_type) };
  const all = saleOf(found).sale;
  const held = dates(days);
  const figuresOf = (rows: readonly Row[]): HourFigures => {
    const { orders, sale } = saleOf(rows);
    const byColumn = groupBy(rows, columnOf);
    return {
      orders, sale, share: share(sale, all), average: average(sale, orders), per_day: byDay ? average(sale, held) : null,
      amounts: columns.map(x => saleOf(byColumn.get(x.key) ?? []).sale),
    };
  };
  const hours = byHour(found);
  const rows = hourRows(written(found)).map((hour): HourRow => ({ hour, ...figuresOf(hours.get(String(hour)) ?? []) }));
  const sum = figuresOf(found);
  const withOrders = rows.filter(x => x.orders > 0);
  const best = byDay && found.length > 0 ? largest(columns.map((x, index) => ({ date: x.key, sale: sum.amounts[index]! })), x => x.sale) : null;
  return {
    view: query.view, from: query.from, to: query.to, order_type: query.order_type ?? null, days: held, open: isOpen(days), columns, rows, total: sum,
    busiest: largest(withOrders, x => x.sale), quietest: smallest(withOrders, x => x.sale), rush: rushOf(rows), best_day: best, server_time: await serverTime(client),
  };
}

/** Hours from the midnight `date` begins with until now, both in Asia/Karachi. */
async function hoursSince(client: PoolClient, date: string): Promise<number> {
  return n((await many(client, 'hours-since', `SELECT floor(EXTRACT(EPOCH FROM (clock_timestamp() AT TIME ZONE 'Asia/Karachi') - $1::date::timestamp) / 3600) AS hours`, [date]))[0]!.hours);
}

/** View "usual" (H-5). */
async function hourUsual(client: PoolClient, auth: AuthContext, query: HoursQuery): Promise<HourUsual> {
  await client.query(MANY_ORDERS);
  const asked = usualDates(query.from);
  const read4 = (await readDays(client, auth.branchId, asked[0]!, addDays(query.from, -1))).filter(x => asked.includes(x.business_date));
  const days = await readDays(client, auth.branchId, query.from, query.to);
  const found = await readHours(client, auth, [...read4, ...days], query);
  const own = new Set(days.map(x => x.id));
  const sales = (rows: readonly Row[]) => new Map([...byHour(rows)].map(([hour, list]) => [Number(hour), saleOf(list)]));
  const open = isOpen(days);
  return {
    view: 'usual', from: query.from, to: query.to, order_type: query.order_type ?? null, days: dates(days), open,
    ...compareHours({
      hours: hourRows(written(found)), day: sales(found.filter(x => own.has(String(x.day_id)))), usual: sales(found.filter(x => !own.has(String(x.day_id)))),
      days: dates(read4), now: open ? await hoursSince(client, query.from) : null,
    }),
    usual_dates: [...new Set(read4.map(x => x.business_date))].sort(), server_time: await serverTime(client),
  };
}

/** Views "category" and "item" (H-4): Item sale's entries, split by hour. */
async function hourItems(client: PoolClient, auth: AuthContext, query: HoursQuery & { view: 'category' | 'item' }): Promise<HourItems> {
  const { view } = query;
  const measure: Measure = query.measure ?? 'amount';
  await client.query(RANGE_OF_ORDERS);
  const days = await readDays(client, auth.branchId, query.from, query.to);
  const { entries, orders } = await readEntries(client, `hour-${view}`, auth, days, query,
    ['category_id', 'department', 'addon_id', 'hour', 'own_date', ...(view === 'item' ? ['item_id'] as const : [])], []);
  const names = await readNames(client, auth, entries);
  // An hour whose lines were all cancelled has nothing in it.
  const hours = hourRows(written(entries.filter(x => n(x.quantity) !== 0 || m(x.amount) !== '0.00')));
  const shape = frame(entries, hours.map(hour => ({ key: String(hour), open: false })), x => String(x.hour));
  const byCategory = groupBy(entries, x => String(x.category_id));
  const rows = names.categories.filter(x => byCategory.has(x.id)).flatMap((category): HourItemRow[] => {
    const list = byCategory.get(category.id)!;
    const of = { category_id: category.id, category_name: category.name };
    if (view === 'category') return [{ ...of, key: category.id, kind: 'CATEGORY', name: category.name, departments: departmentsOf(list, names), ...figures(list, shape) }];
    return [false, true].flatMap(addon => itemRows(list, addon, false, names, shape))
      .map(({ key, kind, name, departments, quantity, quantity_share, amount, amount_share, quantities, amounts }) => ({ ...of, key, kind, name, departments, quantity, quantity_share, amount, amount_share, quantities, amounts }));
  }).filter(x => !isEmpty(x));
  const isAddonRow = (x: HourItemRow) => x.kind === 'ADDON';
  // Most of the measure first, the add-ons after the items (I-4).
  rows.sort((a, b) => Number(isAddonRow(a)) - Number(isAddonRow(b)) || (measure === 'quantity' ? b.quantity - a.quantity : 0) || byAmount(a, b) || a.key.localeCompare(b.key));

  const all = total(entries, orders, shape);
  /** The hour with the most of the measure; none without anything in it. */
  const busiest = (x: Figures) => {
    const best = largest(hours.map((hour, index) => ({ hour, quantity: x.quantities[index]!, amount: x.amounts[index]! })), y => (measure === 'quantity' ? `${y.quantity}.00` : y.amount));
    return best && (measure === 'quantity' ? best.quantity > 0 : best.amount !== '0.00' && !isNegative(best.amount)) ? best : null;
  };
  const top = rows.find(x => !isAddonRow(x));
  const topHour = top ? busiest(top) : null;
  return {
    view, measure, from: query.from, to: query.to, order_type: query.order_type ?? null, days: dates(days), open: isOpen(days), hours, rows, total: all,
    category_options: names.categories, department_options: names.departments,
    top: top && topHour ? { name: top.name, quantity: top.quantity, amount: top.amount, hour: topHour.hour } : null, busiest: busiest(all), server_time: await serverTime(client),
  };
}

/** GET /api/pos/reports/hours. */
export function hoursReport(pool: Pool, auth: AuthContext, query: HoursQuery): Promise<HoursReport> {
  const { view } = query;
  return read(pool, (client): Promise<HoursReport> => {
    if (view === 'usual') return hourUsual(client, auth, query);
    return view === 'category' || view === 'item' ? hourItems(client, auth, { ...query, view }) : hourSale(client, auth, { ...query, view });
  });
}
