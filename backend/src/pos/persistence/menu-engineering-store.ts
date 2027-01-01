import type { Pool } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { readMenuUnitCosts } from '../../inventory/application/menu-cost-read-contract.js';
import { paisa, signedPaisa } from '../../platform/text/money.js';
import { money } from '../domain/bill-math.js';
import type { ClosedDayCache } from '../domain/closed-day-cache.js';
import { DEALS, type ItemRow } from '../domain/item-sales.js';
import {
  categorySum, earnsFrom, figuresOf, groupOf, MENU_PLACES, profitOf, sellsFrom, type CategorySum, type MenuAddon, type MenuCostState, type MenuEngineeringQuery,
  type MenuEngineeringReport, type MenuPlace, type MenuRow, type Sold,
} from '../domain/menu-engineering.js';
import { ORDER_TYPES, type OrderType } from '../domain/order-types.js';
import { addMoney, average, share, type ReportDay } from '../domain/sales-report.js';
import { frame, groupBy, head, itemRows, RANGE_OF_ORDERS, readEntries, readNames, type Names } from './item-sales-store.js';
import { m, n } from './report-store.js';
import { dates } from './sales-list-store.js';
import { many, read, readDays, readDaysBefore, serverTime, type Db, type Row } from './sales-report-store.js';

/**
 * Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md): "Menu engineering", in one REPEATABLE READ READ ONLY
 * transaction, as at each day's close (else now). The sale is Item sale's own entries and rows (M-1); what a unit costs
 * comes from Inventory's menu cost read contract (M-5). What the bill's tax takes of a price is not sale here (contract 10).
 */

type Costs = Awaited<ReturnType<typeof readMenuUnitCosts>>;

/** One entry of Item sale by order type: an item, a deal, a part of a deal (its own size and net pieces) or an add-on. Ids and figures only. */
interface SoldEntry {
  order_type: OrderType; item_id: string; size_id: string; part_size_id: string | null; addon_id: string | null; quantity: number; part_quantity: number; paisa: bigint;
  /** What of `paisa` is the tax of its bill or slip (T-2 to T-4). */
  tax: bigint;
}
export type SoldDay = readonly SoldEntry[];

/** What each day sold. A closed day is read once and kept; an open day is read every time and never kept. */
async function soldOfDays(db: Db, auth: AuthContext, days: readonly ReportDay[], closedDays: ClosedDayCache<SoldDay>): Promise<Map<string, SoldDay>> {
  const kept = (day: ReportDay) => (day.status === 'CLOSED' ? closedDays.get(day.id) : undefined);
  const sold = new Map(days.map((day): [string, SoldDay] => [day.id, kept(day) ?? []]));
  const missing = days.filter(day => kept(day) === undefined);
  if (missing.length === 0) return sold;
  const { entries } = await readEntries(db, 'menu-engineering', auth, missing, { from: '', to: '' }, ['day_id', 'order_type', 'item_id', 'size_id', 'part_size_id', 'addon_id'], null, true);
  const byDay = groupBy(entries, x => String(x.day_id));
  const id = (value: unknown) => (value === null ? null : String(value));
  for (const day of missing) {
    const list = (byDay.get(day.id) ?? []).map((x): SoldEntry => ({
      order_type: x.order_type as OrderType, item_id: String(x.item_id), size_id: String(x.size_id), part_size_id: id(x.part_size_id), addon_id: id(x.addon_id),
      quantity: n(x.quantity), part_quantity: n(x.part_quantity), paisa: signedPaisa(m(x.amount)), tax: signedPaisa(m(x.tax)),
    }));
    sold.set(day.id, list);
    if (day.status === 'CLOSED') closedDays.set(day.id, list);
  }
  return sold;
}

/** The entries of a period, its days together, as Item sale's rows are made of; `amount` is without `tax`. */
function entriesOf(days: readonly ReportDay[], sold: ReadonlyMap<string, SoldDay>, orderType: OrderType | undefined): Row[] {
  const sums = new Map<string, SoldEntry>();
  for (const day of days) {
    for (const x of sold.get(day.id)!) {
      if (orderType !== undefined && x.order_type !== orderType) continue;
      const key = `${x.order_type}${x.size_id}${x.part_size_id}${x.addon_id}`;
      const sum = sums.get(key);
      if (!sum) sums.set(key, { ...x });
      else {
        sum.quantity += x.quantity;
        sum.part_quantity += x.part_quantity;
        sum.paisa += x.paisa;
        sum.tax += x.tax;
      }
    }
  }
  return [...sums.values()].map(({ paisa: amount, tax, ...x }) => ({ ...x, amount: money(amount - tax), tax: money(tax) }));
}
/** What an entry uses the recipe of: an add-on itself, the size of a deal's part, an item's size; a deal's own line of none. */
const recipeOf = (x: Row, names: Names): string | null => {
  if (x.addon_id !== null) return String(x.addon_id);
  if (x.part_size_id !== null) return String(x.part_size_id);
  return names.items.get(String(x.item_id))!.kind === 'DEAL' ? null : String(x.size_id);
};

/** M-5 to M-7: per order type its net pieces x the unit cost of that type; known only when every one sold is. */
function costOf(entries: readonly Row[], names: Names, costs: Costs): { state: MenuCostState; cost: bigint } {
  const states = new Set<MenuCostState>();
  let cost = 0n;
  for (const x of entries) {
    const target = recipeOf(x, names);
    const quantity = n(x.part_size_id === null ? x.quantity : x.part_quantity);
    if (target === null || quantity === 0) continue;
    const unit = costs.get(target)!.get(x.order_type as OrderType)!;
    states.add(unit.state);
    if (unit.state === 'KNOWN') cost += BigInt(quantity) * paisa(unit.cost);
  }
  return { state: states.has('NO_RECIPE') ? 'NO_RECIPE' : states.has('NO_RATE') ? 'NO_RATE' : 'KNOWN', cost };
}

interface Measured extends Sold { row: ItemRow; category_id: string; state: MenuCostState; group: MenuPlace | null }
/** The items and deals of a period with their group (M-9), and the sums each category compares with. */
function measure(entries: readonly Row[], names: Names, costs: Costs) {
  const own = groupBy(entries.filter(x => x.addon_id === null), x => String(x.size_id));
  const rows = itemRows(entries, false, true, names, frame(entries)).map((row): Measured => {
    const list = own.get(row.key)!;
    const category_id = row.kind === 'DEAL' ? DEALS : String(names.items.get(String(list[0]!.item_id))!.category_id);
    const { state, cost } = costOf(list, names, costs);
    return { row, category_id, state: row.quantity === 0 ? 'NOTHING_LEFT' : state, group: null, quantity: row.quantity, sale: signedPaisa(row.amount), cost };
  });
  const sums = new Map<string, CategorySum>();
  for (const category of new Set(rows.map(x => x.category_id))) {
    const compared = rows.filter(x => x.category_id === category && x.state === 'KNOWN');
    if (compared.length === 0) continue;
    const sum = categorySum(compared);
    sums.set(category, sum);
    for (const x of compared) x.group = groupOf(x, sum);
  }
  return { rows, sums };
}

/** M-2: every add-on, apart from the items. */
function addonsOf(entries: readonly Row[], names: Names, costs: Costs): MenuEngineeringReport['addons'] {
  const own = groupBy(entries.filter(x => x.addon_id !== null), x => String(x.addon_id));
  const found = itemRows(entries, true, true, names, frame(entries)).map(row => ({ row, sale: signedPaisa(row.amount), ...costOf(own.get(row.key)!, names, costs) }));
  const sale = found.reduce((sum, x) => sum + x.sale, 0n);
  const cost = found.reduce((sum, x) => sum + x.cost, 0n);
  const without_cost = found.filter(x => x.state !== 'KNOWN').length;
  return {
    sale: money(sale), cost: without_cost > 0 ? null : money(cost), profit: without_cost > 0 ? null : money(sale - cost), without_cost,
    rows: found.map(({ row, state, ...x }): MenuAddon => {
      const known = state === 'KNOWN';
      const profit = money(x.sale - x.cost);
      return {
        key: row.key, name: row.name, state, quantity: row.quantity, sale: row.amount, price: row.price, cost: known ? average(money(x.cost), row.quantity) : null,
        profit_each: known ? average(profit, row.quantity) : null, profit: known ? profit : null,
      };
    }),
  };
}

/** M-15: which of these sizes were made after the last of the days before was closed. */
async function readNewSizes(db: Db, auth: AuthContext, sizes: readonly string[], before: readonly ReportDay[]): Promise<Set<string>> {
  if (sizes.length === 0 || before.length === 0 || before.some(x => x.status === 'OPEN')) return new Set();
  const rows = await many(db, 'menu-new-sizes', `SELECT z.id FROM menu_item_size z WHERE z.branch_id = $1 AND z.id = ANY($2::uuid[])
    AND z.created_at > (SELECT max(d.closed_at) FROM pos_business_day d WHERE d.branch_id = $1 AND d.id = ANY($3::uuid[]))`, [auth.branchId, sizes, before.map(x => x.id)]);
  return new Set(rows.map(x => String(x.id)));
}

/** Most profit first, the rows apart after them by their Rs; then by name. */
const byProfit = (a: Measured, b: Measured) => {
  if ((a.group === null) !== (b.group === null)) return a.group === null ? 1 : -1;
  const [x, y] = a.group === null ? [a.sale, b.sale] : [profitOf(a), profitOf(b)];
  return x === y ? a.row.name.localeCompare(b.row.name) || (a.row.size ?? '').localeCompare(b.row.size ?? '') || a.row.key.localeCompare(b.row.key) : x > y ? -1 : 1;
};

/** GET /api/pos/reports/menu-engineering, and its CSV. */
export async function menuEngineeringReport(pool: Pool, auth: AuthContext, query: MenuEngineeringQuery, closedDays: ClosedDayCache<SoldDay>): Promise<MenuEngineeringReport> {
  return read(pool, async client => {
    await client.query(RANGE_OF_ORDERS);
    const days = await readDays(client, auth.branchId, query.from, query.to);
    const wanted = dates(days);
    const before = wanted === 0 ? [] : await readDaysBefore(client, auth.branchId, query.from, wanted);
    const sold = await soldOfDays(client, auth, [...days, ...before], closedDays);
    const [entries, entriesBefore] = [entriesOf(days, sold, query.order_type), entriesOf(before, sold, query.order_type)];
    const both = [...entries, ...entriesBefore];
    const names = await readNames(client, auth, both);
    const costs = await readMenuUnitCosts(client, auth.branchId, both.flatMap(x => recipeOf(x, names) ?? []), ORDER_TYPES);

    const { rows: all, sums } = measure(entries, names, costs);
    const then = new Map(measure(entriesBefore, names, costs).rows.map(x => [x.row.key, x]));
    const soldThen = (x: Measured) => (then.get(x.row.key)?.quantity ?? 0) > 0;
    const newSizes = await readNewSizes(client, auth, all.filter(x => !soldThen(x)).map(x => x.row.key), before);
    const previousGroup = (x: Measured): MenuRow['previous_group'] => {
      if (before.length === 0) return null;
      return soldThen(x) ? then.get(x.row.key)!.group : newSizes.has(x.row.key) ? 'NEW' : 'NOT_SOLD';
    };

    const tax = addMoney(entries.map(x => m(x.tax)));
    // M-10: the averages and the shares are of the whole report; category and group only choose what is shown.
    const whole = all.reduce((sum, x) => sum + (x.group === null ? 0n : profitOf(x)), 0n);
    const shown = all.filter(x => (query.category_id === undefined || x.category_id === query.category_id)
      && (query.group === undefined || (x.group ?? 'APART') === query.group)).sort(byProfit);
    const compared = shown.filter(x => x.group !== null);
    const apart = shown.filter(x => x.group === null);
    const inGroup = (list: readonly Measured[], group: MenuPlace) => list.filter(x => x.group === group);
    const categoryName = new Map([...names.categories.map(x => [x.id, x.name] as const), [DEALS, 'Deals'] as const]);
    const totals = figuresOf(compared, whole);
    const { category_options, days: held, open } = head(query, days, names, frame(entries));
    return {
      view: query.view, from: query.from, to: query.to, order_type: query.order_type ?? null, category_id: query.category_id ?? null, group: query.group ?? null,
      days: held, open, category_options,
      previous: before.length === 0 ? null : { from: before.map(x => x.business_date).sort()[0]!, to: before.map(x => x.business_date).sort().at(-1)!, days: dates(before), wanted },
      totals: {
        ...totals, items: compared.length, no_recipe: apart.filter(x => x.state === 'NO_RECIPE').length, no_rate: apart.filter(x => x.state === 'NO_RATE').length,
        profit_pct: share(totals.profit, totals.sale),
      },
      groups: MENU_PLACES.map(key => {
        const list = inGroup(compared, key);
        const { profit, share: part } = figuresOf(list, whole);
        return { key, items: list.length, profit, share: part, rows: list.map(x => x.row.key) };
      }),
      categories: [...sums].filter(([key]) => compared.some(x => x.category_id === key)).map(([key, sum]) => {
        const list = compared.filter(x => x.category_id === key);
        return {
          key, name: categoryName.get(key)!, items: list.length, ...figuresOf(list, whole),
          counts: Object.fromEntries(MENU_PLACES.map(group => [group, inGroup(list, group).length])) as Record<MenuPlace, number>,
          sells_from: sellsFrom(sum), earns_from: earnsFrom(sum),
        };
      }).sort((a, b) => Number(signedPaisa(b.profit) - signedPaisa(a.profit)) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key)),
      rows: shown.map((x): MenuRow => {
        const known = x.group === null ? null : figuresOf([x], whole);
        return {
          key: x.row.key, kind: x.row.kind as MenuRow['kind'], category_id: x.category_id, category: categoryName.get(x.category_id)!, name: x.row.name, size: x.row.size,
          only_size: x.row.only_size, state: x.state, quantity: x.quantity, sale: x.row.amount, price: x.row.price, cost: known && average(known.cost, x.quantity),
          cost_pct: known && known.cost_pct, profit_each: known && known.profit_each, profit: known && known.profit, share: known && known.share,
          group: x.group, previous_group: previousGroup(x),
        };
      }),
      apart: { items: apart.length, sale: money(apart.reduce((sum, x) => sum + x.sale, 0n)) },
      addons: addonsOf(entries, names, costs), item_sale: addMoney([...entries.map(x => m(x.amount)), tax]), tax, server_time: await serverTime(client),
    };
  });
}
