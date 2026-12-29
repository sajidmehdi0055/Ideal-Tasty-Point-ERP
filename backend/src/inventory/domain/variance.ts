import { z } from 'zod';
import { idSchema } from '../../platform/validation/schemas.js';
import { dateParam, searchParam } from './paging.js';
import { COUNT_TYPES, type CountType } from './stock-count.js';
import type { StockReportColumn } from './stock-reports.js';

/** Mahir slice 6.6 (docs/engineering/mahir-6.6-daily-variance-contract.md): Daily variance and one item over several days. Read-only. */

/** V-5: the 6.2 columns of each variance column; every column (so every ledger type) in exactly one (unit test). */
export const VARIANCE_COLUMNS = {
  came_in: ['purchase', 'production', 'transfer_in', 'adjust_in'],
  went_out: ['purchase_return', 'transfer_out', 'production_used', 'adjust_out'],
  wasted: ['wasted'],
  recipe: ['sold'],
} as const satisfies Record<string, readonly Exclude<StockReportColumn, 'opening' | 'closing'>[]>;
export type VarianceColumn = keyof typeof VARIANCE_COLUMNS;

export const VARIANCE_SHOW = ['DIFFERENCE', 'SHORT', 'OVER', 'NOT_COUNTED'] as const;
export type VarianceShow = typeof VARIANCE_SHOW[number];

export const dailyVarianceQuerySchema = z.object({
  day: dateParam,
  location_id: idSchema.optional(),
  count_type: z.enum(COUNT_TYPES).optional(),
  category_id: idSchema.optional(),
  search: searchParam.optional(),
  show: z.enum(VARIANCE_SHOW).optional(),
}).strict();
export type DailyVarianceQuery = z.infer<typeof dailyVarianceQuerySchema>;

/** V-11: at most CLOSING_DAY_MAX_DAYS days (the service). */
export const itemVarianceQuerySchema = z.object({
  item_id: idSchema,
  location_id: idSchema,
  date_from: dateParam,
  date_to: dateParam,
  count_type: z.enum(COUNT_TYPES).optional(),
}).strict().refine(value => value.date_from <= value.date_to, { message: 'date_from must not be after date_to', path: ['date_from'] });
export type ItemVarianceQuery = z.infer<typeof itemVarianceQuerySchema>;

export interface VarianceItem { id: string; item_code: string; item_name: string; base_uom: string; category_name: string | null }
export interface VariancePlace { id: string; name: string }

/** A counted line, or (NOT_COUNTED, V-8) an item of the daily list that was not counted. Quantities in the base unit. */
export interface VarianceRow {
  status: 'COUNTED' | 'NOT_COUNTED';
  /** The day of the count (V-2). */
  day: string;
  item: VarianceItem;
  place: VariancePlace;
  /** null: not counted. `type` null = a count started before 4.7. */
  count: { id: string; number: string; type: CountType | null; status: 'SUBMITTED' | 'FINALISED' } | null;
  counted_at: string | null;
  /** The last posted count of the item at the place, and its day (V-3); null: never counted before (V-4). */
  last_counted_at: string | null;
  last_day: string | null;
  first_count: boolean;
  /** Last count; first_count: the system stock at 00:00 of the day. */
  opening: string;
  came_in: string;
  went_out: string;
  wasted: string;
  recipe: string;
  /** Should be = opening + came_in − went_out − wasted − recipe. */
  book: string;
  counted: string | null;
  /** V-7: recipe − difference. */
  used: string | null;
  difference: string | null;
  /** V-6: |difference| ÷ recipe × 100, one decimal; null when the recipe need is zero or less. */
  difference_pct: string | null;
  difference_value: string | null;
  reason: string | null;
  /** A waiting (SUBMITTED) count: Rs at today's cost. */
  estimated: boolean;
}

/** Rs of the rows shown that have a cost (V-9); short_value is zero or negative, as in Din ka hisaab. */
export interface VarianceTotals {
  short_value: string;
  over_value: string;
  net_value: string;
  short_rows: number;
  over_rows: number;
  /** Rows with a difference and no Rs (no cost, or posted before 4.7). */
  no_cost_rows: number;
  estimated_included: boolean;
}

export interface DailyVarianceReport {
  as_at: string;
  day: string;
  location_id: string | null;
  rows: VarianceRow[];
  totals: VarianceTotals;
  /** Different items with a "Nahi gina" row for the filters (one item at two places counts once), whatever `show` is. */
  not_counted: number;
}

/** V-11: the sums over the rows. */
export interface ItemVarianceSums {
  came_in: string;
  went_out: string;
  wasted: string;
  recipe: string;
  used: string;
  difference: string;
  difference_pct: string | null;
}

export interface ItemVarianceReport {
  as_at: string;
  date_from: string;
  date_to: string;
  item: VarianceItem;
  place: VariancePlace;
  rows: VarianceRow[];
  totals: VarianceTotals & ItemVarianceSums & {
    /** The first row's opening and the last row's count; null when the rows do not follow each other (a count between them is left out). */
    opening: string | null;
    counted: string | null;
  };
  /** Counts of the other kind in these days, left out by the kind filter. */
  left_out: number;
}
