import { z } from 'zod';
import { money, paisa } from '../../platform/text/money.js';
import { searchParam } from './paging.js';
import type { RateSource } from './recipe.js';
import { fromMicro, toMicro } from './recipe-totals.js';

/**
 * Mahir slice 6.5 Food cost and margin (docs/engineering/mahir-6.5-food-cost-contract.md 5): the pure rules F-7 to F-12.
 * All figures are exact integers: money in paisa, quantities and rates in millionths, % in tenths. Half rounds up (away from zero:
 * every rounded figure here is zero or more).
 */

/** F-2 (PKQ-184): the prices the report offers. */
export const FOOD_COST_PRICE_TYPES = ['DINE_IN', 'DELIVERY', 'TAKEAWAY'] as const;
export type FoodCostPriceType = typeof FOOD_COST_PRICE_TYPES[number];

export const foodCostQuerySchema = z.object({
  price_type: z.enum(FOOD_COST_PRICE_TYPES).default('DINE_IN'),
  department_id: z.uuid().optional(),
  category_id: z.uuid().optional(),
  search: searchParam.optional(),
  /** Which rows are listed; the cards do not follow it (F-11). */
  show: z.enum(['ALL', 'ABOVE', 'NO_RECIPE']).default('ALL'),
  with_ingredients: z.enum(['true', 'false']).optional(),
}).strict();
export type FoodCostQuery = z.infer<typeof foodCostQuerySchema>;

export const FOOD_COST_TARGETS_MAX = 200;
/** A target %: more than 0, at most 100, one decimal ("30", "30.5"); null = none. */
const targetPct = z.string().regex(/^\d{1,3}(\.\d)?$/, { abort: true, message: 'must be a % with at most one decimal, e.g. "30.5"' })
  .refine(value => tenths(value) > 0n && tenths(value) <= 1000n, 'must be more than 0 and at most 100').nullable();
export const foodCostTargetsSchema = z.object({
  changes: z.array(z.object({
    department_id: z.uuid().toLowerCase(),
    target_pct: targetPct,
    /** The target the screen showed; another stored one is refused (409). */
    expected_pct: targetPct,
  }).strict()).min(1).max(FOOD_COST_TARGETS_MAX)
    .refine(changes => new Set(changes.map(change => change.department_id)).size === changes.length, 'each department only once'),
}).strict();
export type FoodCostTargetChange = z.infer<typeof foodCostTargetsSchema>['changes'][number];

export interface FoodCostTargets {
  /** The caller may change targets (Owner or Manager, PKQ-210). */
  can_edit: boolean;
  /** The departments switched on, in their order; `items` = sizes on the menu. */
  rows: { department_id: string; department_name: string; target_pct: string | null; items: number }[];
}

export type FoodCostState = 'NO_RECIPE' | 'NO_RATE' | 'NO_PRICE' | 'NO_TARGET' | 'ABOVE' | 'OK';
export type FoodCostRateSource = RateSource;

export interface FoodCostIngredient {
  item_id: string;
  item_name: string;
  base_uom: string;
  is_batch: boolean;
  quantity: string;
  rate: string | null;
  /** AVERAGE / DEFAULT of a batch item: its batch recipe gives no figure (F-5, PKQ-212). */
  rate_source: FoodCostRateSource | null;
  line_cost: string | null;
  /** The newest purchase rate (F-6), only with purchase.view; `last_is_fallback`: never purchased, today's rate used (PKQ-214). */
  last_rate?: string | null;
  last_line_cost?: string | null;
  last_is_fallback?: boolean;
}

export interface FoodCostRow {
  menu_item_size_id: string;
  item_code: string | null;
  item_name: string;
  size_name: string;
  /** The dish has no other size on the menu, whatever the filters and `show` left out: the screen need not name a "Regular" one. */
  only_size: boolean;
  category_name: string | null;
  department_id: string;
  department_name: string;
  /** The menu price; `price_before_tax` (Mahir 11.3, PKQ-213): without the tax inside it, what the % and the margin are of. */
  price: string;
  price_before_tax: string;
  recipe_cost: string | null;
  food_cost_pct: string | null;
  target_pct: string | null;
  margin: string | null;
  state: FoodCostState;
  lines_without_rate: number;
  /** Only with purchase.view. */
  last_cost?: string | null;
  ingredients?: FoodCostIngredient[];
}

/** `averaged` = how many rows the average is of (the ones with a food cost %). */
export interface FoodCostSummary { items: number; average_pct: string | null; averaged: number; above: number; no_recipe: number; no_rate: number }
export interface FoodCostReport { price_type: FoodCostPriceType; rows: FoodCostRow[]; summary: FoodCostSummary }

/** One menu row as read: its price, target and recipe version in force (null = none). */
export interface FoodCostSource extends Pick<FoodCostRow,
  'menu_item_size_id' | 'item_code' | 'item_name' | 'size_name' | 'only_size' | 'category_name' | 'department_id' | 'department_name' | 'price' | 'price_before_tax' | 'target_pct'> {
  version_id: string | null;
}
/** One recipe line that counts for the price type (F-3). */
export interface FoodCostLine { item_id: string; item_name: string; base_uom: string; is_batch: boolean; quantity: string }
/** A rate per base unit and its source; PURCHASE only among the newest purchase rates. */
export type FoodCostRates = ReadonlyMap<string, { rate: string; source: FoodCostRateSource | 'PURCHASE' } | null>;

/** Rounded division of two non-negative integers, half up. */
const divide = (value: bigint, by: bigint) => (2n * value + by) / (2n * by);

/** "30.5" -> 305n and back. */
export function tenths(value: string): bigint {
  const [whole = '0', fraction = '0'] = value.split('.');
  return BigInt(whole) * 10n + BigInt(fraction.slice(0, 1));
}
export const tenthsText = (value: bigint) => `${value / 10n}.${value % 10n}`;

/** F-7: round(quantity × rate, 2) in paisa (both with at most 6 decimals). */
export const lineCost = (quantity: string, rate: string) => divide(toMicro(quantity) * toMicro(rate), 10_000_000_000n);

/** F-9: round(cost ÷ price × 100, 1) in tenths; null for a price of 0. */
export const foodCostTenths = (cost: bigint, price: bigint) => (price === 0n ? null : divide(cost * 1000n, price));

/** F-10, the first that holds. F-9: above = the % as shown is greater than the target. */
export function foodCostState(row: { hasRecipe: boolean; cost: bigint | null; pct: bigint | null; target: bigint | null }): FoodCostState {
  if (!row.hasRecipe) return 'NO_RECIPE';
  if (row.cost === null) return 'NO_RATE';
  if (row.pct === null) return 'NO_PRICE';
  if (row.target === null) return 'NO_TARGET';
  return row.pct > row.target ? 'ABOVE' : 'OK';
}

/** F-7, F-8: the sum of the lines; null as soon as one has no rate (never a part total); no line = 0.00. */
const total = (costs: (bigint | null)[]) =>
  (costs.some(cost => cost === null) ? null : costs.reduce<bigint>((sum, cost) => sum + cost!, 0n));
const text = (cost: bigint | null) => (cost === null ? null : money(cost));

/** F-3 to F-8: each line's cost at these rates (null = no rate) and their sum. The one formula of a recipe's cost (Mahir 8.7 uses it too). */
export function recipeCost(lines: readonly Pick<FoodCostLine, 'item_id' | 'quantity'>[], rates: FoodCostRates): { costs: (bigint | null)[]; total: bigint | null } {
  const costs = lines.map(line => {
    const rate = rates.get(line.item_id);
    return rate ? lineCost(line.quantity, rate.rate) : null;
  });
  return { costs, total: total(costs) };
}

/** One report row from its source, the lines of its recipe, today's rates and (with purchase.view) the newest purchase rates. */
export function foodCostRow(source: FoodCostSource, lines: readonly FoodCostLine[], rates: FoodCostRates, last: FoodCostRates | null, withIngredients: boolean): FoodCostRow {
  const { version_id, ...names } = source;
  const { costs, total: recipe } = recipeCost(lines, rates);
  const newestCost = last === null ? null : recipeCost(lines, last);
  const hasRecipe = version_id !== null;
  const cost = hasRecipe ? recipe : null;
  const price = paisa(source.price_before_tax);
  const pct = cost === null ? null : foodCostTenths(cost, price);
  const row: FoodCostRow = {
    ...names, recipe_cost: text(cost), food_cost_pct: pct === null ? null : tenthsText(pct), margin: cost === null ? null : money(price - cost),
    state: foodCostState({ hasRecipe, cost, pct, target: source.target_pct === null ? null : tenths(source.target_pct) }),
    lines_without_rate: costs.filter(value => value === null).length,
  };
  if (newestCost !== null) row.last_cost = hasRecipe ? text(newestCost.total) : null;
  if (withIngredients) {
    row.ingredients = lines.map((line, index): FoodCostIngredient => {
      const rate = rates.get(line.item_id) ?? null;
      const newest = last?.get(line.item_id) ?? null;
      return {
        ...line, rate: rate && fromMicro(toMicro(rate.rate)), rate_source: rate && (rate.source as FoodCostRateSource), line_cost: text(costs[index]!),
        ...(last === null ? {} : {
          last_rate: newest && fromMicro(toMicro(newest.rate)), last_line_cost: text(newestCost!.costs[index]!),
          last_is_fallback: newest !== null && (newest.source === 'AVERAGE' || newest.source === 'DEFAULT'),
        }),
      };
    });
  }
  return row;
}

/** F-11: the cards, over every row of the filters (before `show`); the average is the plain average of the shown %. */
export function foodCostSummary(rows: readonly FoodCostRow[]): FoodCostSummary {
  const shown = rows.filter(row => row.food_cost_pct !== null).map(row => tenths(row.food_cost_pct!));
  const count = (state: FoodCostState) => rows.filter(row => row.state === state).length;
  return {
    items: rows.length,
    average_pct: shown.length === 0 ? null : tenthsText(divide(shown.reduce((sum, value) => sum + value, 0n), BigInt(shown.length))),
    averaged: shown.length, above: count('ABOVE'), no_recipe: count('NO_RECIPE'), no_rate: count('NO_RATE'),
  };
}
