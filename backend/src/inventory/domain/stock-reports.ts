import { z } from 'zod';
import { PRIMARY_ITEM_TYPES } from './item.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';

/** Mahir slice 6.1 (docs/engineering/mahir-6.1-stock-value-contract.md): Stock value and Average cost history. Read-only. */

/** At most this many lines in one Stock value answer or exported file; above it the caller narrows the filters (never a cut total). */
export const STOCK_REPORT_MAX_ROWS = 5000;

export const STOCK_VALUE_STATUSES = ['IN_STOCK', 'OUT', 'MINUS', 'IN_TRANSIT'] as const;
export type StockValueStatus = typeof STOCK_VALUE_STATUSES[number];

export const stockValueQuerySchema = z.object({
  search: searchParam.optional(),
  location_id: z.uuid().optional(),
  category_id: z.uuid().optional(),
  /** The item's base unit, by its code. */
  unit: z.string().trim().min(1).max(50).refine(value => !value.includes('\u0000'), 'NUL characters are invalid').optional(),
  status: z.enum([...STOCK_VALUE_STATUSES, 'NO_RATE']).optional(),
  /** A calendar day (Asia/Karachi): the stock at its end. Missing = now. */
  as_of: dateParam.optional(),
}).strict();
export type StockValueQuery = z.infer<typeof stockValueQuerySchema>;

export interface StockValueLine {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  /** Null for goods in transit, which are at no location. */
  location_id: string | null;
  location_name: string | null;
  from_location_name: string | null;
  to_location_name: string | null;
  status: StockValueStatus;
  quantity: string;
  unit_cost: string | null;
  cost_source: 'AVERAGE' | 'DEFAULT' | null;
  value: string | null;
  /** D-6, up to the chosen moment; null in transit. */
  sold: string | null;
  transferred: string | null;
  adjusted: string | null;
  wasted: string | null;
}

export interface StockValueSummary {
  total_value: string;
  lines: number;
  valued_lines: number;
  out_lines: number;
  minus_lines: number;
  /** Σ round(minus quantity × rate, 2): what the minus lines would take off (0.00 or negative). Not in total_value (D-3). */
  minus_value: string;
  no_rate_lines: number;
  /** Largest value first; goods in transit as one entry without a location. */
  by_location: { location_id: string | null; location_name: string | null; value: string }[];
}

export interface StockValueReport {
  as_of: string | null;
  lines: StockValueLine[];
  summary: StockValueSummary;
}

/** The first instant after a calendar day, Asia/Karachi (always +05:00, no daylight saving). */
export function endOfKarachiDay(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00+05:00`) + 24 * 60 * 60 * 1000);
}

export const COST_HISTORY_SOURCES = ['START', 'RECEIPT', 'PURCHASE_RETURN'] as const;

const costHistoryFilters = {
  search: searchParam.optional(),
  location_id: z.uuid().optional(),
  source: z.enum(COST_HISTORY_SOURCES).optional(),
  /** Compared as text with actor_id, which is stored in lower case. */
  user_id: z.uuid().toLowerCase().optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
};
const inOrder = (query: { date_from?: string | undefined; date_to?: string | undefined }) =>
  query.date_from === undefined || query.date_to === undefined || query.date_from <= query.date_to;
const ORDER_ISSUE = { path: ['date_to'], message: 'date_from must be on or before date_to' };

export const costHistoryExportSchema = z.object(costHistoryFilters).strict().refine(inOrder, ORDER_ISSUE);
export const costHistoryReportSchema = z.object({
  ...costHistoryFilters,
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(inOrder, ORDER_ISSUE);
export type CostHistoryFilters = z.infer<typeof costHistoryExportSchema>;

export interface CostHistoryReportRow {
  id: string;
  created_at: string;
  source: typeof COST_HISTORY_SOURCES[number];
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  receipt_id: string | null;
  /** The receipt's own date, also on a return (the receiving it came from). */
  receipt_date: string | null;
  /** Only with purchase.view (4.2 5.2); null for a receipt without a bill. */
  gr_number?: string | null;
  return_number: string | null;
  supplier_name: string | null;
  location_id: string | null;
  location_name: string | null;
  stock_before: string | null;
  avg_before: string | null;
  quantity: string | null;
  unit_rate: string | null;
  avg_after: string;
  actor_id: string | null;
  actor_name: string | null;
}

export interface CostHistoryUser { id: string; name: string }

/** Mahir 6.2 Stock report (docs/engineering/mahir-6.2-stock-report-contract.md). */
export const STOCK_REPORT_MAX_DAYS = 366;
export const STOCK_REPORT_COLUMNS = ['opening', 'purchase', 'production', 'transfer_in', 'adjust_in', 'purchase_return', 'transfer_out',
  'production_used', 'sold', 'wasted', 'adjust_out', 'closing'] as const;
export type StockReportColumn = typeof STOCK_REPORT_COLUMNS[number];

export const stockReportQuerySchema = z.object({
  date_from: dateParam,
  date_to: dateParam,
  view: z.enum(['ITEM', 'LOCATION']).optional(),
  location_id: z.uuid().optional(),
  category_id: z.uuid().optional(),
  item_type: z.enum(PRIMARY_ITEM_TYPES).optional(),
  search: searchParam.optional(),
  /** true: also items without any entry in the range (their opening is their closing). */
  include_idle: z.enum(['true', 'false']).optional(),
}).strict().refine(query => query.date_from <= query.date_to, { path: ['date_to'], message: 'date_from must be on or before date_to' })
  .refine(query => (Date.parse(query.date_to) - Date.parse(query.date_from)) / 86_400_000 < STOCK_REPORT_MAX_DAYS,
    { path: ['date_to'], message: `At most ${STOCK_REPORT_MAX_DAYS} days` });
export type StockReportQuery = z.infer<typeof stockReportQuerySchema>;

export interface StockReportRow {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  /** LOCATION view only; null in the ITEM view. */
  location_id: string | null;
  location_name: string | null;
  /** Quantities in the base unit (signed text, 6 decimals). */
  quantity: Record<StockReportColumn, string>;
  /** Sent from the rows's location(s) and still on the way at the end of the range. */
  in_transit: string;
  /** Only with item.cost.view: the rate at the end of the range and each column in Rs (round(quantity × rate, 2)). */
  unit_cost?: string | null;
  cost_source?: 'AVERAGE' | 'DEFAULT' | null;
  value?: Record<StockReportColumn, string> | null;
}

export interface StockReport {
  date_from: string;
  date_to: string;
  view: 'ITEM' | 'LOCATION';
  rows: StockReportRow[];
  /** Only with item.cost.view: Σ of each Rs column over the rows with a rate, and how many rows have none. */
  totals?: { value: Record<StockReportColumn, string>; no_rate_rows: number };
}

/** Mahir 6.3 Daily stock movement (docs/engineering/mahir-6.3-daily-movement-contract.md 2, 4). */
export const DAILY_MOVEMENT_GROUPS = ['DAY', 'WEEK', 'MONTH'] as const;
export type DailyMovementGroup = typeof DAILY_MOVEMENT_GROUPS[number];

/** M-5: one item, one location or all (in scope), a range of at most STOCK_REPORT_MAX_DAYS days, per day / week (Monday) / month. */
export const dailyMovementQuerySchema = z.object({
  item_id: z.uuid(),
  location_id: z.uuid().optional(),
  date_from: dateParam,
  date_to: dateParam,
  group: z.enum(DAILY_MOVEMENT_GROUPS).optional(),
}).strict().refine(query => query.date_from <= query.date_to, { path: ['date_to'], message: 'date_from must be on or before date_to' })
  .refine(query => (Date.parse(query.date_to) - Date.parse(query.date_from)) / 86_400_000 < STOCK_REPORT_MAX_DAYS,
    { path: ['date_to'], message: `At most ${STOCK_REPORT_MAX_DAYS} days` });
export type DailyMovementQuery = z.infer<typeof dailyMovementQuerySchema>;

/** M-6: one day, one location or all (in scope), category and search filters. */
export const dayMovementQuerySchema = z.object({
  day: dateParam,
  location_id: z.uuid().optional(),
  category_id: z.uuid().optional(),
  search: searchParam.optional(),
}).strict();
export type DayMovementQuery = z.infer<typeof dayMovementQuerySchema>;

/** "Band" = a day before today; "Aaj (khula)" = today (M-1). A week / month row holding today is TODAY. */
export type DayState = 'CLOSED' | 'TODAY';

export interface DailyMovementRow {
  period_start: string;
  period_end: string;
  state: DayState;
  quantity: Record<StockReportColumn, string>;
  /** M-4: the average at the end of the row's last day, else today's default price, else null. */
  unit_cost: string | null;
  cost_source: 'AVERAGE' | 'DEFAULT' | null;
  /** round(closing × unit_cost, 2); null without a rate. */
  closing_value: string | null;
}

export interface DailyMovementReport {
  item: { id: string; item_code: string; item_name: string; base_uom: string };
  location_id: string | null;
  date_from: string;
  date_to: string;
  group: DailyMovementGroup;
  rows: DailyMovementRow[];
}

export interface DayMovementRow {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  quantity: Record<StockReportColumn, string>;
  unit_cost: string | null;
  cost_source: 'AVERAGE' | 'DEFAULT' | null;
  closing_value: string | null;
}

export interface DayMovementReport {
  day: string;
  location_id: string | null;
  state: DayState;
  rows: DayMovementRow[];
  /** Σ closing_value of the rows with a rate, and how many rows have none. */
  totals: { closing_value: string; no_rate_rows: number };
}

/** Today's calendar day in Asia/Karachi (always +05:00). */
export function karachiDay(at: Date): string {
  return new Date(at.getTime() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
