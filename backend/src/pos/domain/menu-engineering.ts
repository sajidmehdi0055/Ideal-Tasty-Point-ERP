import { z } from 'zod';
import { formatRs } from '../../platform/text/money.js';
import { money } from './bill-math.js';
import { DEALS, type Option } from './item-sales.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { average, range, share, subtractMoney } from './sales-report.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md): the query, the shapes and the group rule of "Menu
 * engineering": how each item sells and earns beside the other items of its own category. Money is a decimal string,
 * computed as integer paisa; a % has one decimal and is null against 0.
 */
type Money = string;

/** At most this many closed days are kept in memory (contract 3). */
export const CLOSED_DAYS_KEPT = 400;

/** M-9 to M-11, M-1: on the page, in its print and in its CSV. */
export const RULE_NOTE = 'Har item ka muqabla apni category ke items se hota hai. "Zyada bikta hai" = category ki ausat bikri ke 70% ya us se zyada. "Achha munafa" = fi item bachat category ki ausat bachat ke barabar ya zyada; nuqsan mein bikne wala item kabhi Star nahi hota. Jis category mein muqable ke liye ek hi item ho, us par "Muqabla nahi" likha hai. Bachat = bikri ki ausat qeemat − recipe ki lagat. Discount (bill ya item ka), delivery charge aur tax is mein nahi.';
/** "Rs 2,000.00": with its paisa, so that the line adds up as it reads. */
const rupees = (value: Money) => { const text = formatRs(value); return text.includes('.') ? text : `${text}.00`; };
/** T-6: only where a tax was taken out (T-7). */
export const taxNote = ({ item_sale, tax }: Pick<MenuEngineeringReport, 'item_sale' | 'tax'>): string | null =>
  tax === '0.00' ? null : `Item sale ${rupees(item_sale)} − bill ka tax ${rupees(tax)} = ${rupees(subtractMoney(item_sale, tax))} (poori report)`;
/** M-8 (PKQ-185). */
export const COST_NOTE = 'Lagat aaj ki recipe aur aaj ke average rate se hai, bikne wale din ki nahi; pichli muddat bhi isi lagat se hai.';

/** Sells and earns; sells only; earns only; neither (M-9). */
export const MENU_GROUPS = ['STAR', 'SELLS', 'EARNS', 'NEITHER'] as const;
/** ALONE: the only item its category compares, so it is in none of the four (M-12, PKQ-360). */
export const MENU_PLACES = [...MENU_GROUPS, 'ALONE'] as const;
export type MenuPlace = (typeof MENU_PLACES)[number];
export const GROUP_NAMES: Readonly<Record<MenuPlace, string>> = {
  STAR: 'Star', SELLS: 'Bikta hai, munafa kam', EARNS: 'Munafa hai, bikta kam', NEITHER: 'Dono kam', ALONE: 'Muqabla nahi',
};

export const menuEngineeringQuerySchema = range({
  view: z.enum(['summary', 'items']), order_type: z.enum(ORDER_TYPES).optional(), category_id: z.union([z.literal(DEALS), idSchema]).optional(),
  group: z.enum([...MENU_PLACES, 'APART']).optional(),
}).superRefine((value, ctx) => {
  if (value.group !== undefined && value.view !== 'items') ctx.addIssue({ code: 'custom', path: ['group'], message: 'group goes with view=items only' });
});
export interface MenuEngineeringQuery {
  view: 'summary' | 'items'; from: string; to: string; order_type?: OrderType | undefined; category_id?: string | undefined; group?: MenuPlace | 'APART' | undefined;
}

/** M-7: why a row has no cost; NOTHING_LEFT = everything was cancelled and only Rs of an old cancellation are left (M-4). */
export type MenuCostState = 'KNOWN' | 'NO_RECIPE' | 'NO_RATE' | 'NOTHING_LEFT';

/** Quantity, Rs and profit of one or more rows with a known cost. */
export interface MenuFigures {
  quantity: number; sale: Money; cost: Money; cost_pct: string | null; profit: Money;
  /** Of the whole report's profit, whatever is shown; null when that is 0 or less (M-10). */
  share: string | null;
  /** Profit ÷ quantity. */
  profit_each: Money | null;
}
export interface MenuRow {
  /** The size's id (a deal has one size). */
  key: string; kind: 'ITEM' | 'DEAL'; category_id: string; category: string; name: string; size: string | null; only_size: boolean;
  state: MenuCostState; quantity: number; sale: Money;
  /** Rs ÷ quantity, cost ÷ quantity, profit ÷ quantity: each rounded by itself (M-11). Null without a known cost, as profit and share. */
  price: Money | null; cost: Money | null; cost_pct: string | null; profit_each: Money | null; profit: Money | null; share: string | null;
  /** Null = apart (M-4, M-7). */
  group: MenuPlace | null;
  /** M-15: its group in the period before; null = none to show (no such period, or no known cost then). */
  previous_group: MenuPlace | 'NEW' | 'NOT_SOLD' | null;
}
export interface MenuAddon { key: string; name: string; state: MenuCostState; quantity: number; sale: Money; price: Money | null; cost: Money | null; profit_each: Money | null; profit: Money | null }
export interface MenuCategory extends MenuFigures {
  key: string; name: string; items: number; counts: Record<MenuPlace, number>;
  /** M-11, the lines of the chart: the smallest quantity that sells, and the profit per piece that earns (the average, never below 0). */
  sells_from: number; earns_from: Money;
}
export interface MenuEngineeringReport {
  view: MenuEngineeringQuery['view']; from: string; to: string; order_type: OrderType | null; category_id: string | null; group: MenuEngineeringQuery['group'] | null;
  days: number; open: boolean; category_options: Option[];
  /** The days before that the column "Pichli muddat" is of: `days` of the `wanted` ones were held; null = none (M-13). */
  previous: { from: string; to: string; days: number; wanted: number } | null;
  /** Of the rows shown that have a known cost; `no_recipe` and `no_rate` count the others. */
  totals: MenuFigures & { items: number; no_recipe: number; no_rate: number; profit_pct: string | null };
  /** Of the rows shown, the four and ALONE last; `rows` = their keys, most profit first. */
  groups: { key: MenuPlace; items: number; profit: Money; share: string | null; rows: string[] }[];
  /** With a known cost, most profit first. */
  categories: MenuCategory[];
  /** Most profit first, the ones apart last. */
  rows: MenuRow[];
  apart: { items: number; sale: Money };
  /** M-2: of the whole report, whatever category or group is shown; cost and profit null while one has no known cost. */
  addons: { sale: Money; cost: Money | null; profit: Money | null; without_cost: number; rows: MenuAddon[] };
  /** T-6, of the whole report: Item sale's total, and the tax in it that every figure above is without. */
  item_sale: Money; tax: Money;
  server_time: string;
}

/* ---------- the group rule (M-9 to M-12): whole numbers only ---------- */

/** What was sold of a row: Rs and cost in paisa. */
export interface Sold { quantity: number; sale: bigint; cost: bigint }
export const profitOf = (x: Sold): bigint => x.sale - x.cost;
/** Of a category's rows with a known cost and a quantity above 0: how many, how much, the profit. */
export interface CategorySum { items: number; quantity: number; profit: bigint }

export function categorySum(rows: readonly Sold[]): CategorySum {
  return { items: rows.length, quantity: rows.reduce((sum, x) => sum + x.quantity, 0), profit: rows.reduce((sum, x) => sum + profitOf(x), 0n) };
}
/** At least 70 % of the average quantity; at least the average profit per piece, and never a loss (PKQ-358). Compared unrounded; equal counts. A single item is compared with nothing (PKQ-360). */
export function groupOf(x: Sold, all: CategorySum): MenuPlace {
  if (all.items === 1) return 'ALONE';
  const sells = 10n * BigInt(x.quantity) * BigInt(all.items) >= 7n * BigInt(all.quantity);
  const earns = profitOf(x) >= 0n && profitOf(x) * BigInt(all.quantity) >= all.profit * BigInt(x.quantity);
  return sells ? (earns ? 'STAR' : 'SELLS') : earns ? 'EARNS' : 'NEITHER';
}
/** The profit per piece from which an item earns: the average, or 0 when that is a loss (PKQ-358). */
export const earnsFrom = ({ quantity, profit }: CategorySum): Money => average(money(profit < 0n ? 0n : profit), quantity)!;
/** The smallest whole quantity that sells: ceil(7Q / 10N). */
export const sellsFrom = ({ items, quantity }: CategorySum): number => {
  const by = 10n * BigInt(items);
  return Number((7n * BigInt(quantity) + by - 1n) / by);
};

/** The figures of one or more rows; `whole` = the report's profit. */
export function figuresOf(rows: readonly Sold[], whole: bigint): MenuFigures {
  const [sale, cost] = [rows.reduce((sum, x) => sum + x.sale, 0n), rows.reduce((sum, x) => sum + x.cost, 0n)];
  const quantity = rows.reduce((sum, x) => sum + x.quantity, 0);
  const profit = money(sale - cost);
  return {
    quantity, sale: money(sale), cost: money(cost), cost_pct: share(money(cost), money(sale)), profit, share: share(profit, money(whole)), profit_each: average(profit, quantity),
  };
}
