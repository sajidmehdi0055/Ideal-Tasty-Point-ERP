import { z } from 'zod';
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
