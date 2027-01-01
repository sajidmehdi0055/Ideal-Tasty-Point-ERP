import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { likePattern } from '../../inventory/domain/paging.js';
import {
  DEALS, NO_WAITER, type Best, type CategoriesQuery, type CategoriesReport, type CategoryRow, type Departments, type Figures, type ItemFilters, type ItemGroup, type ItemRow,
  type ItemsQuery, type ItemsReport, type ItemsTotal, type Option, type ReportColumn,
} from '../domain/item-sales.js';
import { ORDER_TYPES } from '../domain/order-types.js';
import { addMoney, average, share, subtractMoney, type ReportDay } from '../domain/sales-report.js';
import { m, n } from './report-store.js';
import { dates, MANY_ORDERS } from './sales-list-store.js';
import { many, NET_LINES, O_ORDERS, read, readDays, serverTime, T_DAYS, type Db, type Row } from './sales-report-store.js';
import { ownDateSql, writtenHourSql } from './written-hour.js';

/**
 * Mahir 8.3 (docs/engineering/mahir-8.3-item-sale-contract.md): Item sale, and Category and department, each in one
 * REPEATABLE READ READ ONLY transaction, as at each day's close (else now). The orders, the cancellations and the
 * department of a line are 8.1's own SQL parts (I-1).
 */

/** As the Sale report; and the orders' lines are read through their index, however many older orders there are (the data is in memory, ADR-0021). */
export const RANGE_OF_ORDERS = `${MANY_ORDERS}; SET LOCAL random_page_cost = 1`;

/**
 * The parts of the sale a report asks about; "orders" are counted per each of them. Fixed texts only. `hour` and
 * `own_date` go together: when the order was written (Mahir 8.4, written-hour.ts). `part_size_id` = the size a part of a
 * deal was sold as, its net pieces in `part_quantity` (Mahir 8.7: what the deal costs); they are in no quantity.
 */
type Dimension = 'category_id' | 'department' | 'item_id' | 'size_id' | 'part_size_id' | 'addon_id' | 'order_type' | 'day_id' | 'hour' | 'own_date';

/**
 * Menu engineering without the bill's tax (docs/engineering/mahir-8.7-menu-engineering-contract.md 10, T-1 to T-4).
 * p = the tax included in an order's prices as at its day's close: of its bill when paid by then, else of the slip it was out
 * or in Due with by then (pos_order_slip keeps it when it is paid or put in Due later). s = the order's sale and, line by line
 * in a fixed order, the sale up to each entry. et = the entries with their part of the items' tax: the rounded tax up to this
 * entry less that before it, so that the parts add up to the order's.
 */
const TAX_OF_ENTRIES = `
p AS MATERIALIZED (
  SELECT b.order_id, b.tax_amount, b.discount_total, b.delivery_charge FROM o JOIN pos_bill b ON b.order_id = o.id AND b.paid_at <= o.at WHERE b.tax_mode = 'INCLUSIVE'
  UNION ALL
  SELECT h.order_id, h.tax_amount, h.discount_total, h.delivery_charge
  FROM o JOIN pos_order_slip h ON h.order_id = o.id AND h.due_at - make_interval(mins => h.return_minutes) <= o.at
  WHERE h.tax_mode = 'INCLUSIVE' AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = o.id AND b.paid_at <= o.at)),
s AS (
  SELECT e.*, p.tax_amount, p.discount_total, p.delivery_charge, sum(e.amount) OVER (PARTITION BY e.order_id) AS sale,
         sum(e.amount) OVER (PARTITION BY e.order_id ORDER BY e.line_id, e.addon_id NULLS FIRST ROWS UNBOUNDED PRECEDING) AS upto
  FROM e LEFT JOIN p ON p.order_id = e.order_id),
it AS (
  SELECT s.*, CASE WHEN sale > discount_total THEN round(tax_amount * (sale - discount_total) / (sale - discount_total + delivery_charge), 2) ELSE 0 END AS items_tax FROM s),
et AS (
  SELECT it.*, CASE WHEN items_tax > 0 THEN round(items_tax * upto / sale, 2) - round(items_tax * (upto - amount) / sale, 2) ELSE 0 END AS tax FROM it),`;

/**
 * f = the sale as entries: every item and deal line without its add-ons (its net value less theirs, I-4), and every
 * add-on of it. What a part of a deal adds is the deal's (I-3). $1 the branch, $2 the days, $3 NULL (no shifts chosen),
 * then the filters, each NULL for none: $4 order type (the order is read only where needed), $5 department ('deals'), $6 category, $7 name,
 * $8 waiter (Mahir 8.5 T-7: the dine-in orders of that waiter, 'none' = of no waiter).
 * w = when each order of the days was written, once per order.
 * `withTax` (Mahir 8.7, contract 10): `tax` = what each entry holds of the tax inside its order's prices.
 */
const entriesSql = (withOrder: boolean, withHour: boolean, withParts: boolean, withTax: boolean) => `WITH ${T_DAYS}, ${O_ORDERS},
${NET_LINES},${withHour ? `
w AS MATERIALIZED (
  SELECT po.id, po.order_type, po.waiter_id, ${writtenHourSql('po')} AS hour, ${ownDateSql('po', 'bd')} AS own_date
  FROM t JOIN pos_business_day bd ON bd.id = t.id JOIN pos_order po ON po.business_day_id = t.id),` : ''}
x AS MATERIALIZED (
  SELECT nl.id, nl.order_id, nl.day_id, COALESCE(nl.department_id::text, '${DEALS}') AS department, COALESCE(deal.menu_item_id, nl.menu_item_id) AS item_id,
         COALESCE(deal.menu_item_size_id, nl.menu_item_size_id) AS size_id, nl.counted, nl.quantity, nl.amount${withParts ? ', CASE WHEN deal.id IS NOT NULL THEN nl.menu_item_size_id END AS part_size_id' : ''}
  FROM nl LEFT JOIN pos_order_line deal ON deal.id = nl.parent_line_id),
a AS MATERIALIZED (
  SELECT x.*, la.addon_id, la.unit_price * x.quantity AS addon_amount FROM x JOIN pos_order_line_addon la ON la.line_id = x.id),
e AS (
  SELECT ${withTax ? 'x.id AS line_id, ' : ''}x.order_id, x.day_id, x.department, x.item_id, x.size_id, NULL::uuid AS addon_id, x.counted AS quantity, x.amount - COALESCE(own.amount, 0) AS amount${withParts ? ', x.part_size_id, CASE WHEN x.part_size_id IS NOT NULL THEN x.quantity END AS part_quantity' : ''}
  FROM x LEFT JOIN (SELECT id, sum(addon_amount) AS amount FROM a GROUP BY id) own ON own.id = x.id
  UNION ALL
  SELECT ${withTax ? 'id, ' : ''}order_id, day_id, department, item_id, size_id, addon_id, quantity, addon_amount${withParts ? ', NULL::uuid, NULL' : ''} FROM a),${withTax ? TAX_OF_ENTRIES : ''}
f AS MATERIALIZED (
  SELECT e.*, i.category_id${withOrder ? ', po.order_type' : ''}${withHour ? ', po.hour, po.own_date' : ''}
  FROM ${withTax ? 'et e' : 'e'} JOIN menu_item i ON i.id = e.item_id${withOrder ? ` JOIN ${withHour ? 'w' : 'pos_order'} po ON po.id = e.order_id` : ''} LEFT JOIN menu_addon ad ON ad.id = e.addon_id
  WHERE ($4::text IS NULL${withOrder ? ' OR po.order_type = $4' : ''}) AND ($5::text IS NULL OR e.department = $5) AND ($6::uuid IS NULL OR i.category_id = $6)
    AND ($7::text IS NULL OR COALESCE(ad.name, i.name) ILIKE $7)
    AND ($8::text IS NULL${withOrder ? ` OR (po.order_type = 'DINE_IN' AND COALESCE(po.waiter_id::text, '${NO_WAITER}') = $8)` : ''}))`;

/** `name` = one per `by` and `orders` (a prepared statement). The entries summed by `by`; and, per each of `orders` and over everything, the different orders with a quantity above 0 (I-5); null = no orders counted. `withTax`: also `tax`, the part of `amount` that is the bill's or slip's tax. */
export async function readEntries(db: Db, name: string, auth: AuthContext, days: readonly ReportDay[], query: ItemFilters, by: readonly Dimension[], orders: readonly Dimension[] | null, withTax = false) {
  const columns = by.join(', ');
  const withHour = by.includes('hour');
  const withParts = by.includes('part_size_id');
  const withOrder = withHour || query.order_type !== undefined || query.waiter_id !== undefined || by.includes('order_type');
  const rows = await many(db, withOrder ? `${name}-typed` : name, `${entriesSql(withOrder, withHour, withParts, withTax)}
SELECT 'ROW' AS level, ${by.map(x => `${x}::text AS ${x}`).join(', ')}, sum(quantity) AS quantity, sum(amount) AS amount${withParts ? ', sum(part_quantity) AS part_quantity' : ''}${withTax ? ', sum(tax) AS tax' : ''} FROM f GROUP BY ${columns}
${(orders === null ? [] : [null, ...orders]).map(one => `UNION ALL
SELECT '${one ?? 'ALL'}', ${by.map(x => (x === one ? `${x}::text` : 'NULL')).join(', ')}, count(DISTINCT order_id), NULL FROM f WHERE quantity > 0${one ? ` GROUP BY ${one}` : ''}`).join('\n')}`,
  [auth.branchId, days.map(x => x.id), null, query.order_type ?? null, query.department_id ?? null, query.category_id ?? null,
    query.name === undefined ? null : likePattern(query.name), query.waiter_id ?? null]);
  const counts = (one: Dimension) => new Map(rows.filter(x => x.level === one).map(x => [String(x[one]), n(x.quantity)]));
  return { entries: rows.filter(x => x.level === 'ROW'), orders: n(rows.find(x => x.level === 'ALL')?.quantity), ordersBy: counts };
}

/** Today's names (I-2) of what the entries hold; every category and department of the branch, for the filters. */
export async function readNames(db: Db, auth: AuthContext, entries: readonly Row[]) {
  const ids = (key: Dimension) => [...new Set(entries.map(x => x[key]).filter(x => x !== null && x !== undefined))];
  const byId = async (name: string, text: string, values: unknown[]) => new Map((await many(db, name, text, [auth.branchId, ...values])).map(x => [String(x.id), x]));
  const list = (name: string, table: 'menu_category' | 'pos_department') => many(db, name, `SELECT id, name FROM ${table} WHERE branch_id = $1 ORDER BY sort_order, lower(name), id`, [auth.branchId]);
  const option = (x: Row): Option => ({ id: String(x.id), name: String(x.name) });
  const categories = (await list('item-categories', 'menu_category')).map(option);
  const departments = (await list('item-departments', 'pos_department')).map(option);
  const departmentName = new Map<string, string | null>([...departments.map(x => [x.id, x.name] as const), [DEALS, null]]);
  return {
    categories, departments, departmentName,
    items: await byId('item-names', 'SELECT id, name, kind, category_id FROM menu_item WHERE branch_id = $1 AND id = ANY($2::uuid[])', [ids('item_id')]),
    sizes: await byId('item-sizes', `SELECT z.id, z.name, NOT EXISTS (SELECT 1 FROM menu_item_size other WHERE other.menu_item_id = z.menu_item_id AND other.id <> z.id) AS only_size
      FROM menu_item_size z WHERE z.branch_id = $1 AND z.id = ANY($2::uuid[])`, [ids('size_id')]),
    addons: await byId('item-addons', `SELECT ad.id, ad.name, g.name AS group_name FROM menu_addon ad JOIN menu_addon_group g ON g.id = ad.addon_group_id
      WHERE ad.branch_id = $1 AND ad.id = ANY($2::uuid[])`, [ids('addon_id')]),
  };
}
export type Names = Awaited<ReturnType<typeof readNames>>;

/* ---------- sums ---------- */

export const isAddon = (x: Row) => x.addon_id !== null;
export const quantityOf = (list: readonly Row[]) => list.reduce((sum, x) => sum + n(x.quantity), 0);
const amountOf = (list: readonly Row[]) => addMoney(list.map(x => m(x.amount)));
export const quantityShare = (part: number, whole: number) => share(`${part}.00`, `${whole}.00`);

export function groupBy(list: readonly Row[], keyOf: (x: Row) => string): Map<string, Row[]> {
  const groups = new Map<string, Row[]>();
  for (const x of list) {
    const key = keyOf(x);
    const group = groups.get(key);
    if (group) group.push(x);
    else groups.set(key, [x]);
  }
  return groups;
}

/** The columns of a report and which one an entry belongs to; `whole` = the shares' totals (no add-on quantities, I-4). */
export interface Frame { columns: ReportColumn[]; columnOf: (x: Row) => string; whole: { quantity: number; amount: string } }

/** I-4: the quantity leaves the add-ons out, unless the row is an add-on itself (then it has no share). */
export function figures(list: readonly Row[], { columns, columnOf, whole }: Frame, addon = false): Figures {
  const counted = addon ? list : list.filter(x => !isAddon(x));
  const [quantity, amount] = [quantityOf(counted), amountOf(list)];
  const [countedBy, allBy] = columns.length > 0 ? [groupBy(counted, columnOf), groupBy(list, columnOf)] : [new Map<string, Row[]>(), new Map<string, Row[]>()];
  return {
    quantity, quantity_share: addon ? null : quantityShare(quantity, whole.quantity), amount, amount_share: share(amount, whole.amount),
    quantities: columns.map(x => quantityOf(countedBy.get(x.key) ?? [])), amounts: columns.map(x => amountOf(allBy.get(x.key) ?? [])),
  };
}
export function frame(entries: readonly Row[], columns: ReportColumn[] = [], columnOf: Frame['columnOf'] = () => ''): Frame {
  return { columns, columnOf, whole: { quantity: quantityOf(entries.filter(x => !isAddon(x))), amount: amountOf(entries) } };
}
/** One column per business date held, two days on one date together. */
export function dayColumns(days: readonly ReportDay[]): Pick<Frame, 'columns' | 'columnOf'> {
  const dateOf = new Map(days.map(x => [x.id, x.business_date]));
  const columns = [...new Set(days.map(x => x.business_date))].sort().map(key => ({ key, open: days.some(x => x.business_date === key && x.status === 'OPEN') }));
  return { columns, columnOf: x => dateOf.get(String(x.day_id))! };
}

/** I-7: nothing left of it in quantity and Rs. */
export const isEmpty = (x: Figures) => x.quantity === 0 && x.amount === '0.00';
export const isNegative = (value: string) => value.startsWith('-');
/** Most Rs first, then by name. */
export const byAmount = (a: { amount: string; name: string | null }, b: { amount: string; name: string | null }) => {
  const difference = subtractMoney(b.amount, a.amount);
  if (difference !== '0.00') return isNegative(difference) ? -1 : 1;
  return (a.name ?? '').localeCompare(b.name ?? '');
};

/** The departments of a list, most Rs first; the deals last. */
export function departmentsOf(list: readonly Row[], names: Names): Departments {
  return [...groupBy(list, x => String(x.department))].map(([key, own]) => ({ name: names.departmentName.get(key) ?? null, amount: amountOf(own) }))
    .sort((a, b) => Number(a.name === null) - Number(b.name === null) || byAmount(a, b)).map(x => x.name);
}
/** Items and deals (never add-ons), an item's sizes together. */
const itemSums = (list: readonly Row[], names: Names) => [...groupBy(list.filter(x => !isAddon(x)), x => String(x.item_id))]
  .map(([id, own]) => ({ name: String(names.items.get(id)!.name), quantity: quantityOf(own), amount: amountOf(own) }));

/** The rows of one category's entries: its items (each size of its own, or an item's sizes together), or its add-ons (I-4); most Rs first. */
export function itemRows(list: readonly Row[], addon: boolean, bySize: boolean, names: Names, shape: Frame): ItemRow[] {
  const rows = [...groupBy(list.filter(x => isAddon(x) === addon), x => String(addon ? x.addon_id : bySize ? x.size_id : x.item_id))].map(([key, own]) => {
    const item = names.items.get(String(own[0]!.item_id))!;
    const size = addon || !bySize ? null : names.sizes.get(key)!;
    const own_figures = figures(own, shape, addon);
    return {
      key, kind: addon ? 'ADDON' as const : item.kind as 'ITEM' | 'DEAL', name: String((addon ? names.addons.get(key)! : item).name), size: size === null ? null : String(size.name),
      only_size: size?.only_size === true, departments: departmentsOf(own, names), price: average(own_figures.amount, own_figures.quantity), ...own_figures,
    };
  }).filter(x => !isEmpty(x));
  // The same add-on name out of two add-on groups: the group tells them apart.
  return rows.map(row => (addon && rows.filter(x => x.name === row.name).length > 1 ? { ...row, name: `${row.name} (${String(names.addons.get(row.key)!.group_name)})` } : row))
    .sort((a, b) => byAmount(a, b) || (a.size ?? '').localeCompare(b.size ?? '') || a.key.localeCompare(b.key));
}

export function total(entries: readonly Row[], orders: number, shape: Frame): ItemsTotal {
  return { ...figures(entries, shape), orders, addon_quantity: quantityOf(entries.filter(isAddon)) };
}
export function head(query: ItemFilters, days: readonly ReportDay[], names: Names, shape: Frame) {
  return {
    from: query.from, to: query.to, order_type: query.order_type ?? null, days: dates(days), open: days.some(x => x.status === 'OPEN'), columns: shape.columns,
    category_options: names.categories, department_options: names.departments,
  };
}

/* ---------- the two reports ---------- */

/** GET /api/pos/reports/items. */
export async function itemsReport(pool: Pool, auth: AuthContext, query: ItemsQuery): Promise<ItemsReport> {
  const { view } = query;
  return read(pool, async client => {
    await client.query(RANGE_OF_ORDERS);
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const split: Dimension[] = view === 'order_type' ? ['order_type'] : view === 'day' ? ['day_id'] : [];
    const { entries, orders } = await readEntries(client, `item-sale${split.join()}`, auth, days, query, ['category_id', 'item_id', 'size_id', 'addon_id', 'department', ...split], []);
    const names = await readNames(client, auth, entries);
    const by = view === 'day' ? dayColumns(days)
      : view === 'order_type' ? { columns: ORDER_TYPES.map(key => ({ key: key as string, open: false })), columnOf: (x: Row) => String(x.order_type) } : null;
    const shape = frame(entries, by?.columns, by?.columnOf);

    const bySize = view !== 'item';
    const byCategory = groupBy(entries, x => String(x.category_id));
    // The categories in the menu's order, in each the items and then the add-ons, most Rs first.
    const groups = names.categories.filter(x => byCategory.has(x.id)).map((category): ItemGroup => {
      const list = byCategory.get(category.id)!;
      return { category_id: category.id, name: category.name, departments: departmentsOf(list, names), ...figures(list, shape), rows: [...itemRows(list, false, bySize, names, shape), ...itemRows(list, true, bySize, names, shape)] };
    }).filter(x => x.rows.length > 0);

    const items = itemSums(entries, names).sort(byAmount);
    const best = (list: typeof items, shareOf: (x: Best) => string | null): Best | null => {
      const first = list[0];
      return first ? { ...first, share: shareOf({ ...first, share: null }) } : null;
    };
    const waiter = query.waiter_id === undefined ? null : query.waiter_id === NO_WAITER ? { id: null, name: null }
      : { id: query.waiter_id, name: (await many(client, 'item-waiter', 'SELECT name FROM pos_waiter WHERE branch_id = $1 AND id = $2::uuid', [auth.branchId, query.waiter_id]))[0]?.name as string | undefined ?? null };
    return {
      view, ...head(query, days, names, shape), groups, total: total(entries, orders, shape), waiter,
      most_sold: best(items.filter(x => x.quantity > 0).sort((a, b) => b.quantity - a.quantity), x => quantityShare(x.quantity, shape.whole.quantity)),
      most_earned: best(items.filter(x => x.amount !== '0.00' && !isNegative(x.amount)), x => share(x.amount, shape.whole.amount)),
      server_time: await serverTime(client),
    };
  });
}

/** GET /api/pos/reports/categories. */
export async function categoriesReport(pool: Pool, auth: AuthContext, query: CategoriesQuery): Promise<CategoriesReport> {
  const { view } = query;
  const byDay = view === 'day';
  const group = view === 'day' ? query.group ?? 'department' : view;
  return read(pool, async client => {
    await client.query(RANGE_OF_ORDERS);
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const { entries, orders, ordersBy } = await readEntries(client, byDay ? 'category-sale-days' : 'category-sale', auth, days, query,
      ['category_id', 'department', 'item_id', 'addon_id', ...(byDay ? ['day_id'] as const : [])],
      byDay ? [] : ['category_id', 'department']);
    const names = await readNames(client, auth, entries);
    const by = byDay ? dayColumns(days) : null;
    const shape = frame(entries, by?.columns, by?.columnOf);

    const rowsOf = (dimension: 'category_id' | 'department', nameOf: (key: string) => string | null): CategoryRow[] => {
      const counts = ordersBy(dimension);
      return [...groupBy(entries, x => String(x[dimension]))].map(([key, list]) => {
        const own = figures(list, shape);
        const count = byDay ? null : counts.get(key) ?? 0;
        return {
          key, name: nameOf(key), departments: dimension === 'category_id' ? departmentsOf(list, names) : [], ...own, orders: count,
          per_order: count === null ? null : average(own.amount, count),
          top: itemSums(list, names).sort(byAmount).filter(x => x.amount !== '0.00' && !isNegative(x.amount)).slice(0, 2).map(x => ({ name: x.name, amount: x.amount })),
        };
      }).filter(x => !isEmpty(x)).sort((a, b) => Number(a.key === DEALS) - Number(b.key === DEALS) || byAmount(a, b) || a.key.localeCompare(b.key));
    };
    const categoryName = new Map(names.categories.map(x => [x.id, x.name]));
    const sum = total(entries, orders, shape);
    return {
      view, group, ...head(query, days, names, shape),
      categories: group === 'category' ? rowsOf('category_id', key => categoryName.get(key) ?? null) : [],
      departments: view === 'category' || group === 'department' ? rowsOf('department', key => names.departmentName.get(key) ?? null) : [],
      total: { ...sum, per_order: average(sum.amount, sum.orders) }, server_time: await serverTime(client),
    };
  });
}
