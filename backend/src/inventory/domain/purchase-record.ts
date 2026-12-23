import { z } from 'zod';
import { num, text, type Cell } from '../../platform/text/csv.js';
import { positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { isValidCalendarDate } from './calendar-date.js';
import { cursorParam, dateParam, limitParam, searchParam, timestampText } from './paging.js';

// Transported as decimal strings end-to-end (never JSON numbers), same as
// Pack Variant's conversion_factor, so the NUMERIC(18,6) "never float"
// guarantee holds at the API boundary too, not only at rest.

function todayBusinessDateString(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export { isValidCalendarDate } from './calendar-date.js';

const purchaseDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'purchase_date must be a plain calendar date string, e.g. "2026-09-20"')
  .refine(isValidCalendarDate, 'purchase_date must be a valid calendar date')
  // Backdated/historical entries are explicitly allowed; only future dates are rejected.
  .refine(value => value <= todayBusinessDateString(), 'purchase_date cannot be in the future');

export const purchaseRecordInputSchema = z.object({
  supplier_id: z.uuid(),
  item_id: z.uuid(),
  brand_id: z.uuid(),
  pack_variant_id: z.uuid(),
  quantity: positiveDecimalSchema('quantity'),
  rate: positiveDecimalSchema('rate'),
  purchase_date: purchaseDateSchema,
}).strict();

export const purchaseRecordIdSchema = z.uuid();
export type PurchaseRecordInput = z.infer<typeof purchaseRecordInputSchema>;
export interface PurchaseRecord {
  id: string;
  supplier_id: string;
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  quantity: string;
  rate: string;
  purchase_date: string;
  created_at: string;
}

/**
 * GET /api/inventory/purchases (ADR-0021, audit slice A2). Without `limit` and
 * `cursor` the whole history is returned as before; with either, one page
 * (default 100, at most 500) and X-Next-Cursor when more follow. Filters and
 * search always run on the server. Order: purchase_date, created_at, id, newest first.
 */
export const purchaseListQuerySchema = z.object({
  supplier_id: z.uuid().optional(),
  item_id: z.uuid().optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  /** Item name or code, supplier name, brand name or pack unit name (case-insensitive substring). */
  search: searchParam.optional(),
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([dateParam, timestampText, z.uuid()])).optional(),
  /** `true`: also send the whole-history figures in the X-Purchase-Summary header (the screen's tiles). */
  summary: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict().refine(
  value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] },
);
export type PurchaseListQuery = z.infer<typeof purchaseListQuerySchema>;

/** Display fields on every purchase record response (list and create), so a screen needs no lookups. */
export interface PurchaseRecordView extends PurchaseRecord {
  supplier_name: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  brand_name: string;
  pack_uom_name: string;
  conversion_factor: string;
}

/** `X-Purchase-Summary` header (JSON) of GET /api/inventory/purchases?summary=true: whole-history figures of the branch. */
export const PURCHASE_SUMMARY_HEADER = 'x-purchase-summary';
export interface PurchaseSummary {
  record_count: number;
  item_count: number;
  pack_variant_count: number;
  supplier_count: number;
  latest: { purchase_date: string; rate: string } | null;
}

export const rateComparisonQuerySchema = z.object({
  item_id: z.uuid(),
  brand_id: z.uuid(),
  pack_variant_id: z.uuid(),
  /** Mahir 4.4 Part B (contract 4, D-8): filter only supplier_breakdown, by purchase_date (inclusive). */
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
}).strict();
export type RateComparisonQuery = z.infer<typeof rateComparisonQuerySchema>;

/**
 * One supplier of the pack (purchases within the dates). Mahir 4.4 Part B: with supplier.price.view a supplier with an
 * agreed rate today and no purchase in the dates is listed too (purchase_count 0, the rates and the date null), and
 * `agreed_rate` (in force today) is present; without that code the key is absent.
 */
export interface SupplierRateBreakdownEntry {
  supplier_id: string;
  supplier_name: string;
  purchase_count: number;
  latest_rate: string | null;
  average_rate: string | null;
  min_rate: string | null;
  max_rate: string | null;
  last_purchase_date: string | null;
  agreed_rate?: string | null;
}

/** The rate comparison as a file (Mahir 4.4 Part B, contract 4, 5): the screen's columns; "Agreed rate" only with supplier.price.view. */
export function rateComparisonCsvColumns(withAgreed: boolean): string[] {
  return ['Supplier', ...(withAgreed ? ['Agreed rate'] : []), 'Last rate', 'Lowest rate', 'Highest rate', 'Average rate', 'Purchases', 'Last purchase'];
}
export function rateComparisonCells(entry: SupplierRateBreakdownEntry, withAgreed: boolean): Cell[] {
  return [
    text(entry.supplier_name), ...(withAgreed ? [num(entry.agreed_rate)] : []), num(entry.latest_rate), num(entry.min_rate), num(entry.max_rate),
    num(entry.average_rate), num(entry.purchase_count), text(entry.last_purchase_date),
  ];
}

/**
 * Header stats: "last 3 purchases" of the pack, whatever the dates (D-8: receiving's last-rate badge reads current_rate).
 * Any stat that cannot yet be computed (fewer than 2-3 purchase records exist
 * for the combination) is null rather than erroring.
 */
export interface RateComparisonResult {
  item_id: string;
  brand_id: string;
  pack_variant_id: string;
  records_considered: number;
  current_rate: string | null;
  previous_rate: string | null;
  average_rate_last_3: string | null;
  current_rate_per_base_uom: string | null;
  percentage_change: string | null;
  supplier_breakdown: SupplierRateBreakdownEntry[];
}
