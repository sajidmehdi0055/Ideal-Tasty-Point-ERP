import { z } from 'zod';
import { AppError } from '../../errors.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { dateParam } from './paging.js';
import { STOCK_REPORT_MAX_DAYS } from './stock-reports.js';

/**
 * Mahir slice 4.5, issuance (docs/engineering/mahir-4.5-issuance-contract.md). Read-only views over transfers, demands and
 * the stock ledger, and the station-categories setup (the only write).
 */

/** The calendar day (YYYY-MM-DD) that `now` falls in, Asia/Karachi (PKQ-164; no daylight saving). */
export const karachiToday = (now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

export interface DayRange { date_from: string | null; date_to: string | null }

/**
 * Contract 4: date_from ≤ date_to ≤ today, at most STOCK_REPORT_MAX_DAYS days, else 400 DATE_RANGE_INVALID. With
 * `defaultToday` a missing end is today (4.1b, 4.1c, 4.3); without it a missing end is open (the transfer list, as before).
 */
export function resolveDayRange(query: { date_from?: string | undefined; date_to?: string | undefined }, today: string, defaultToday: true): { date_from: string; date_to: string };
export function resolveDayRange(query: { date_from?: string | undefined; date_to?: string | undefined }, today: string, defaultToday: boolean): DayRange;
export function resolveDayRange(query: { date_from?: string | undefined; date_to?: string | undefined }, today: string, defaultToday: boolean): DayRange {
  const date_to = query.date_to ?? (defaultToday ? today : null);
  const date_from = query.date_from ?? (defaultToday ? date_to : null);
  const invalid = (message: string) => new AppError(400, 'DATE_RANGE_INVALID', message);
  if (date_to !== null && date_to > today) throw invalid('date_to must not be after today');
  if (date_from !== null && date_from > today) throw invalid('date_from must not be after today');
  if (date_from !== null && date_to !== null) {
    if (date_from > date_to) throw invalid('date_from must be on or before date_to');
    if ((Date.parse(date_to) - Date.parse(date_from)) / 86_400_000 >= STOCK_REPORT_MAX_DAYS) throw invalid(`At most ${STOCK_REPORT_MAX_DAYS} days`);
  }
  return { date_from, date_to };
}

// 4.1b Per item, 4.1c per department pair.
export interface TransferItemRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  /** Lines of transfers that are not CANCELLED. */
  sent_quantity: string;
  /** Σ RECEIVE received_quantity. */
  received_quantity: string;
  /** Lines of SENT transfers. */
  in_transit_quantity: string;
  cancelled_quantity: string;
}

export interface TransferPairRow {
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  /** Transfers that are not CANCELLED. */
  transfer_count: number;
  in_transit_count: number;
  received_count: number;
  cancelled_count: number;
  in_transit_line_count: number;
}

// 4.2 "Abhi bhejna hai".
export const pendingLinesQuerySchema = z.object({
  kitchen_location_id: idSchema.optional(),
  /** Where the goods would come from: only for `source_on_hand` (with stock.view). */
  source_location_id: idSchema.optional(),
}).strict();
export type PendingLinesQuery = z.infer<typeof pendingLinesQuerySchema>;

export interface PendingLine {
  requisition_id: string;
  requisition_number: string;
  requisition_created_at: string;
  kitchen_location_id: string;
  kitchen_location_name: string;
  line_id: string;
  line_no: number;
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  requested_quantity: string;
  /** "Maanga": what may be sent (the decision, or the request when no approval is needed). */
  allowed_quantity: string;
  sent_quantity: string;
  closed_quantity: string;
  /** = stock_requisition_line_progress.can_send_quantity (no second formula). */
  pending_quantity: string;
  /** Σ ledger at source_location_id; null unless the caller has stock.view and gave a source. */
  source_on_hand: string | null;
}

// 4.3 Department ka stock, 4.4 Mera stock: one ledger mapping (contract 2).
/**
 * Every ledger movement type in exactly one column, with the sign that shows it (Σ quantity_delta × sign) inside the period.
 * `opening` also takes every movement before the period; `closing` = every movement before the period end. A DB test reads
 * the live stock_movement_movement_type_check and fails on a type that is not here.
 */
export const DEPARTMENT_STOCK_COLUMN_TYPES = {
  opening: { sign: 1, types: ['OPENING'] },
  received: { sign: 1, types: ['TRANSFER_IN', 'RECEIPT', 'PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL'] },
  sold: { sign: -1, types: ['SALE', 'SALE_REVERSAL'] },
  production_used: { sign: -1, types: ['PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL'] },
  wastage: { sign: -1, types: ['WASTAGE'] },
  sent_on: { sign: -1, types: ['TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'TRANSFER_RETURN', 'PURCHASE_RETURN'] },
  adjusted: { sign: 1, types: ['ADJUSTMENT'] },
} as const;
export type DepartmentStockColumn = keyof typeof DEPARTMENT_STOCK_COLUMN_TYPES;
export const DEPARTMENT_STOCK_COLUMNS = Object.keys(DEPARTMENT_STOCK_COLUMN_TYPES) as DepartmentStockColumn[];
export const DEPARTMENT_STOCK_TYPES: readonly string[] = Object.values(DEPARTMENT_STOCK_COLUMN_TYPES).flatMap(column => column.types);

export const departmentStockQuerySchema = z.object({
  location_id: idSchema,
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
}).strict();

export interface DepartmentStockRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  opening: string;
  received: string;
  sold: string;
  production_used: string;
  wastage: string;
  sent_on: string;
  adjusted: string;
  closing: string;
  /** Only with item.cost.view (PKQ-181): current average (readItemUnitCosts), and closing × it. Absent otherwise. */
  unit_cost?: string | null;
  closing_value?: string | null;
}

export interface DepartmentStockReport {
  location_id: string;
  location_name: string;
  department_name: string | null;
  date_from: string;
  date_to: string;
  rows: DepartmentStockRow[];
  /** Only with item.cost.view. */
  closing_value_total?: string;
}

/** 4.4: no query parameter at all (none can name another department or location). */
export const stationStockQuerySchema = z.object({}).strict();

/** Never a price, cost, value, location id or another department (a test checks this key list). */
export interface StationStockRow {
  item_id: string;
  item_name: string;
  item_name_ur: string | null;
  base_uom: string;
  category_name: string | null;
  received_today: string;
  used_today: string;
  now: string;
}

export interface StationStock {
  department_name: string;
  location_name: string | null;
  day: string;
  categories_set: boolean;
  rows: StationStockRow[];
}

// 4.5 Setup.
export const STATION_CATEGORY_MAX = 200;
export const stationCategoryDepartmentIdSchema = idSchema;
export const stationCategoryPutSchema = z.object({
  /** The version the screen showed (0 = never set). */
  version_no: z.number().int().min(0).max(2_147_483_646),
  category_ids: z.array(idSchema).max(STATION_CATEGORY_MAX).superRefine((ids, ctx) => {
    const seen = new Set<string>();
    ids.forEach((id, i) => {
      if (seen.has(id)) ctx.addIssue({ code: 'custom', path: [i], message: 'Each category may appear only once' });
      seen.add(id);
    });
  }),
}).strict();
export type StationCategoryPut = z.infer<typeof stationCategoryPutSchema>;

export interface StationCategorySetup {
  department_id: string;
  version_no: number;
  category_ids: string[];
  /** Active categories of the branch and inactive ones that are selected, by name. */
  categories: { id: string; name: string; active: boolean }[];
  changed_by_name: string | null;
  changed_at: string | null;
}
