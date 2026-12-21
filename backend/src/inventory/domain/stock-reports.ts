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

/** A range of calendar days (PKQ-164): both days given, in order, at most STOCK_REPORT_MAX_DAYS (6.2 and 6.7). */
type DayRange = { date_from: string; date_to: string };
const daysInOrder = (query: DayRange) => query.date_from <= query.date_to;
const IN_ORDER_ISSUE = { path: ['date_to'], message: 'date_from must be on or before date_to' };
const daysAtMost = (query: DayRange) => (Date.parse(query.date_to) - Date.parse(query.date_from)) / 86_400_000 < STOCK_REPORT_MAX_DAYS;
const AT_MOST_ISSUE = { path: ['date_to'], message: `At most ${STOCK_REPORT_MAX_DAYS} days` };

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
}).strict().refine(daysInOrder, IN_ORDER_ISSUE).refine(daysAtMost, AT_MOST_ISSUE);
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

/** Mahir 6.7 Purchase reports (docs/engineering/mahir-6.7-purchase-reports-contract.md). Rs as numeric(20,2) text, quantities and rates 6 decimals. */
export const PURCHASE_REPORT_VIEWS = ['ITEM', 'SUPPLIER', 'DATE'] as const;
export type PurchaseReportView = typeof PURCHASE_REPORT_VIEWS[number];

export const purchaseReportQuerySchema = z.object({
  date_from: dateParam,
  date_to: dateParam,
  view: z.enum(PURCHASE_REPORT_VIEWS).optional(),
  /** D-6: the receipt's (and a return's own) supplier and receiving location. */
  supplier_id: z.uuid().optional(),
  location_id: z.uuid().optional(),
  category_id: z.uuid().optional(),
  search: searchParam.optional(),
}).strict().refine(daysInOrder, IN_ORDER_ISSUE).refine(daysAtMost, AT_MOST_ISSUE);
export type PurchaseReportQuery = z.infer<typeof purchaseReportQuerySchema>;

/** D-3: one item. Quantities in the base unit; rates per base unit, null when nothing was bought. */
export interface PurchaseItemRow {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  bought_quantity: string;
  returned_quantity: string;
  bought_value: string;
  returned_value: string;
  net_value: string;
  average_rate: string | null;
  lowest_rate: string | null;
  highest_rate: string | null;
  receipts: number;
  suppliers: number;
}

/** D-4: one supplier, and under it each item. */
export interface PurchaseSupplierItem {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  bought_quantity: string;
  average_rate: string | null;
  bought_value: string;
  returned_value: string;
}
export interface PurchaseSupplierRow {
  supplier_id: string;
  supplier_name: string;
  bought_value: string;
  returned_value: string;
  net_value: string;
  items: PurchaseSupplierItem[];
}

/** D-5: one calendar day with a receipt or a return. Bill figures only from billed receipts; returned_value after discount and tax. */
export interface PurchaseDayFigures {
  receipts: number;
  unbilled_receipts: number;
  items_value: string;
  discount: string;
  tax: string;
  charges: string;
  bill_total: string;
  returned_value: string;
  net_value: string;
}
export interface PurchaseDayRow extends PurchaseDayFigures { day: string }

/** The cards and the Kul row of the Item and Supplier views (D-3): Rs before the bills' discount, tax and charges. */
export interface PurchaseTotals {
  bought_value: string;
  returned_value: string;
  net_value: string;
  receipts: number;
  suppliers: number;
  returns: number;
}

interface PurchaseReportBase { date_from: string; date_to: string }
export type PurchaseReport = PurchaseReportBase & (
  | { view: 'ITEM'; rows: PurchaseItemRow[]; totals: PurchaseTotals }
  | { view: 'SUPPLIER'; rows: PurchaseSupplierRow[]; totals: PurchaseTotals }
  | { view: 'DATE'; rows: PurchaseDayRow[]; totals: PurchaseDayFigures & { returns: number } });
