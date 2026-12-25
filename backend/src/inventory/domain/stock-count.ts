import { z } from 'zod';
import { hasVisible, plainText } from '../../platform/text/plain-text.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { dateParam } from './paging.js';

// ADR-0019 D-04 / design 3.5 and 5. Quantities are in the item's Base UOM and
// travel as decimal strings end to end (never JSON numbers), matching
// NUMERIC(18,6) storage. A counted quantity may be 0.
const DECIMAL = /^\d{1,12}(\.\d{1,6})?$/;

const countedQuantitySchema = z.string()
  .regex(DECIMAL, 'counted_quantity must be a plain decimal string, e.g. "12" or "12.5", or null');

// Ids are compared with the lowercase text PostgreSQL returns.

const noNul = (value: string) => !value.includes('\u0000');
const reasonSchema = z.string().trim().min(1, 'reason is required').max(500).refine(noNul, 'NUL characters are invalid');
const headerNoteSchema = z.string().trim().min(1).max(500).refine(noNul, 'NUL characters are invalid');
const lineNoteSchema = z.string().trim().min(1).max(200).refine(noNul, 'NUL characters are invalid');

export const MAX_COUNT_REQUEST_LINES = 100;
export const STOCK_COUNT_STATUSES = ['COUNTING', 'SUBMITTED', 'FINALISED', 'CANCELLED'] as const;
export type StockCountStatus = typeof STOCK_COUNT_STATUSES[number];
/** LIST = the location's daily count list (Mahir 4.7, PKQ-205). */
export type StockCountScope = 'ALL' | 'SELECTED' | 'LIST';
/** Mahir 4.7 D-1: "Roz ki" / "Achanak". Counts started before 4.7 have none (null, "Purani ginti"). */
export const COUNT_TYPES = ['DAILY', 'SURPRISE'] as const;
export type CountType = typeof COUNT_TYPES[number];

/** Each id once (design 3: "each item or line once"). */
function uniqueIds(label: string) {
  return z.array(idSchema).min(1).max(MAX_COUNT_REQUEST_LINES).superRefine((ids, ctx) => {
    const seen = new Set<string>();
    ids.forEach((id, i) => {
      if (seen.has(id)) ctx.addIssue({ code: 'custom', path: [i], message: `Each ${label} may appear only once` });
      seen.add(id);
    });
  });
}

/**
 * Without item_ids = scope ALL; with = SELECTED (OQ-10); use_daily_list = LIST (Mahir 4.7 D-4, not with item_ids).
 * count_type defaults to SURPRISE, business_date to today (Asia/Karachi); the date rule is D-3 (service and database).
 */
export const stockCountStartSchema = z.object({
  location_id: idSchema,
  item_ids: uniqueIds('item').optional(),
  note: headerNoteSchema.optional(),
  count_type: z.enum(COUNT_TYPES).optional(),
  business_date: dateParam.optional(),
  use_daily_list: z.literal(true).optional(),
}).strict().refine(value => !(value.use_daily_list && value.item_ids), { message: 'Send item_ids or use_daily_list, not both', path: ['use_daily_list'] });

export const stockCountAddLinesSchema = z.object({ item_ids: uniqueIds('item') }).strict();

/**
 * Partial save allowed. `counted_quantity: null` empties the line. `note`:
 * left out = unchanged, null = removed.
 */
export const stockCountEntriesSchema = z.object({
  entries: z.array(z.object({
    line_id: idSchema,
    counted_quantity: countedQuantitySchema.nullable(),
    note: lineNoteSchema.nullable().optional(),
  }).strict()).min(1).max(MAX_COUNT_REQUEST_LINES).superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((entry, i) => {
      if (seen.has(entry.line_id)) ctx.addIssue({ code: 'custom', path: [i, 'line_id'], message: 'Each count line may appear only once' });
      seen.add(entry.line_id);
    });
  }),
}).strict();

export const stockCountSubmitSchema = z.object({}).strict();

/**
 * The finaliser chooses the lines to recount; there is no default set (Master
 * decision 2). A missing or empty list answers 400 RECOUNT_LINES_REQUIRED (service).
 */
export const stockCountSendBackSchema = z.object({
  reason: reasonSchema,
  line_ids: z.array(idSchema).max(10000).optional(),
}).strict();

/** A reason note (Mahir 4.7 D-6): absent, null or without a visible character = none; else plain text 1 … 500. */
const reasonNoteSchema = z.string().max(2000).nullable().optional()
  .transform(value => (value === undefined || value === null || !hasVisible(value) ? null : value))
  .pipe(plainText('Note', 1, 500).nullable());

/** The finaliser's reason per line with a difference (Mahir 4.7 D-6), each line once, at most 100. */
export const countReasonLinesSchema = z.array(z.object({
  line_id: idSchema,
  reason_id: idSchema,
  note: reasonNoteSchema,
}).strict()).min(1).max(MAX_COUNT_REQUEST_LINES).superRefine((lines, ctx) => {
  const seen = new Set<string>();
  lines.forEach((line, i) => {
    if (seen.has(line.line_id)) ctx.addIssue({ code: 'custom', path: [i, 'line_id'], message: 'Each count line may appear only once' });
    seen.add(line.line_id);
  });
});
export const stockCountReasonsSchema = z.object({ lines: countReasonLinesSchema }).strict();
export type CountLineReasonInput = z.infer<typeof countReasonLinesSchema>[number];

/** `reasons` (Mahir 4.7): saved first, in the same transaction (contract 4 "Write order of Post"). */
export const stockCountFinaliseSchema = z.object({
  round: z.number().int().min(1),
  note: headerNoteSchema.optional(),
  reasons: countReasonLinesSchema.optional(),
}).strict();

export const stockCountCancelSchema = z.object({ reason: reasonSchema }).strict();

const datesInOrder = (value: { date_from?: string | undefined; date_to?: string | undefined }) =>
  !value.date_from || !value.date_to || value.date_from <= value.date_to;
const datesMessage = { message: 'date_from must not be after date_to', path: ['date_from'] };

/** Dates (Mahir 4.7) are the count's business date; a count started before 4.7: its creation day in Asia/Karachi. */
export const stockCountListQuerySchema = z.object({
  status: z.enum(STOCK_COUNT_STATUSES).optional(),
  location_id: idSchema.optional(),
  count_type: z.enum(COUNT_TYPES).optional(),
  business_date: dateParam.optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
}).strict().refine(datesInOrder, datesMessage);

/** Daily count list (Mahir 4.7 D-4). */
export const dailyListQuerySchema = z.object({ location_id: idSchema }).strict();
export const dailyListUpdateSchema = z.object({
  location_id: idSchema,
  add: uniqueIds('item').optional(),
  remove: uniqueIds('item').optional(),
}).strict().superRefine((value, ctx) => {
  const add = value.add ?? [];
  const remove = value.remove ?? [];
  if (add.length + remove.length === 0) ctx.addIssue({ code: 'custom', path: ['add'], message: 'Send items to add or to remove' });
  if (add.length + remove.length > MAX_COUNT_REQUEST_LINES) {
    ctx.addIssue({ code: 'custom', path: ['add'], message: `At most ${MAX_COUNT_REQUEST_LINES} items in one change` });
  }
  if (add.some(id => remove.includes(id))) ctx.addIssue({ code: 'custom', path: ['remove'], message: 'An item is either added or removed' });
});
export type DailyListUpdate = z.infer<typeof dailyListUpdateSchema>;

/** Din ka hisaab (Mahir 4.7 D-12, 5.3): one business date or a range of at most 31 days; default today. */
export const CLOSING_DAY_MAX_DAYS = 31;
export const closingDayQuerySchema = z.object({
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  location_id: idSchema.optional(),
  count_type: z.enum(COUNT_TYPES).optional(),
}).strict().refine(datesInOrder, datesMessage);

export const stockCountPendingQuerySchema = z.object({ location_id: idSchema }).strict();

export const stockCountIdSchema = idSchema;

export type StockCountStartInput = z.infer<typeof stockCountStartSchema>;
export type StockCountEntriesInput = z.infer<typeof stockCountEntriesSchema>;
export type StockCountSendBackInput = { reason: string; line_ids: string[] };
export type StockCountFinaliseInput = z.infer<typeof stockCountFinaliseSchema>;
export type StockCountListQuery = z.infer<typeof stockCountListQuerySchema>;

/* ---------- Mahir 4.7: business day (PKQ-164, PKQ-207) ---------- */

const KARACHI_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** The calendar day (YYYY-MM-DD) and the clock time (seconds since midnight) in Asia/Karachi at `now`. */
export function karachiClock(now: Date): { today: string; seconds: number } {
  const parts = Object.fromEntries(KARACHI_PARTS.formatToParts(now).map(part => [part.type, part.value]));
  return { today: `${parts.year}-${parts.month}-${parts.day}`, seconds: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second) };
}

/** `date` (YYYY-MM-DD) plus `days` calendar days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Yesterday's daily count may be started until this time today (PKQ-207): 12:00 Asia/Karachi. */
export const LATE_DAILY_UNTIL_SECONDS = 12 * 3600;

/**
 * D-3 (repeated by the insert trigger of migration 202612310620): a SURPRISE count is for today; a DAILY count for
 * today, or for yesterday while it is still before 12:00 today (Asia/Karachi); never a future day.
 */
export function countDateAllowed(type: CountType, businessDate: string, now: Date): boolean {
  const { today, seconds } = karachiClock(now);
  if (businessDate === today) return true;
  return type === 'DAILY' && businessDate === addDays(today, -1) && seconds < LATE_DAILY_UNTIL_SECONDS;
}

/** Days from `from` to `to`, both included. */
export function daysInRange(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
}

/** Reserved reason prefix of count adjustments (design 1.5 item 6). */
export const COUNT_REASON_PREFIX = 'Stock count ';
export function isReservedCountReason(reason: string): boolean {
  return /^stock count cnt-/i.test(reason.trim());
}

/** The reason of a line (Mahir 4.7 D-6 / D-7): the finaliser's draft while open, the stored one after posting. */
export interface StockCountLineReason {
  id: string;
  name: string;
  note: string | null;
}

/** What finalise wrote for a line (insert-only, design 1.5). */
export interface StockCountLineResult {
  book_at_finalise: string;
  difference_quantity: string;
  adjustment_movement_id: string | null;
  created_at: string;
}

/**
 * A count line as the repository returns it: everything, book values
 * included. Never sent as is: the serializer (stock-count-view.ts) picks the
 * fields by permission.
 */
export interface StockCountLineRecord {
  id: string;
  line_no: number;
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  counted_quantity: string | null;
  counted_at: string | null;
  counted_by: string | null;
  counted_by_name: string | null;
  note: string | null;
  recount_round: number | null;
  // Book values (finaliser only).
  book_at_count: string | null;
  book_now: string;
  moved_since_count: string | null;
  movements_since_count: number | null;
  difference_quantity: string | null;
  balance_after_finalise: string | null;
  adjustment_blocked: boolean;
  incoming_transfers_pending: number;
  result: StockCountLineResult | null;
  // Mahir 4.7 (finaliser only; the Rs fields further need item.cost.view).
  reason: StockCountLineReason | null;
  /** Posted: stored at posting (D-8; null on results before 4.7 or without a cost). Open: today's cost. */
  unit_cost: string | null;
  /** Posted: round(difference x unit cost, 2), stored. Open (counted line): today's cost x difference, value_estimated true. */
  difference_value: string | null;
  value_estimated: boolean;
  /** D-11: a 4.6 stock adjustment moved this item here after it was counted. */
  adjusted_since_count: boolean;
}

export interface StockCountRecord {
  id: string;
  count_number: string;
  branch_id: string;
  location_id: string;
  location_name: string;
  scope: StockCountScope;
  status: StockCountStatus;
  round: number;
  /** Mahir 4.7 D-1: null on a count started before 4.7. */
  count_type: CountType | null;
  business_date: string | null;
  status_reason: string | null;
  recount_reason: string | null;
  note: string | null;
  started_by: string;
  started_by_name: string | null;
  submitted_by: string | null;
  submitted_by_name: string | null;
  submitted_at: string | null;
  finalised_by: string | null;
  finalised_by_name: string | null;
  finalised_at: string | null;
  created_at: string;
  updated_at: string;
  /** ADR-0021 D-02 (live data L2): grows with every change; a screen drops an event or answer that is not newer. */
  live_version: string;
  lines: StockCountLineRecord[];
  /** Start of a LIST count only: daily-list items left out (inactive, or no stock record here; D-4). */
  skipped?: { item_id: string; item_name: string }[];
}

export interface StockCountSummary {
  id: string;
  count_number: string;
  location_id: string;
  location_name: string;
  scope: StockCountScope;
  status: StockCountStatus;
  round: number;
  count_type: CountType | null;
  business_date: string | null;
  line_count: number;
  counted_line_count: number;
  started_by: string;
  started_by_name: string | null;
  created_at: string;
  updated_at: string;
  submitted_at: string | null;
  finalised_at: string | null;
  /** Live data (L2): see StockCountRecord.live_version. */
  live_version: string;
  /**
   * Mahir 4.7, sent only with count.finalise + item.cost.view (stock-count-view.ts). SUBMITTED: today's cost
   * (value_estimated true); FINALISED: the stored values; COUNTING / CANCELLED: null. short_value is negative (kam).
   */
  difference_line_count: number | null;
  short_value: string | null;
  over_value: string | null;
  value_estimated: boolean | null;
}

/** A movement on the item + location after the line was counted (finaliser only). */
export interface StockCountMovementSince {
  id: string;
  movement_type: string;
  quantity_delta: string;
  reason: string | null;
  created_at: string;
  /** Transfer number, count number, supplier bill number or ADJ- number (4.6 posting, Mahir 4.7 D-11) of the document behind it. */
  document_type: 'TRANSFER' | 'RECEIPT' | 'COUNT' | 'ADJUSTMENT' | null;
  document_number: string | null;
}

/** A transfer still waiting to be received at the location (Start dialog, OQ-8). No quantities. */
export interface PendingTransferIn {
  id: string;
  transfer_number: string;
  from_location_name: string;
  created_at: string;
}

/* ---------- Mahir 4.7: reasons, daily list, Din ka hisaab ---------- */

/** A count-difference reason (D-5), as GET /reasons answers it. */
export interface CountReason {
  id: string;
  name: string;
  direction: 'DOWN' | 'UP' | 'BOTH';
  note_required: boolean;
  active: boolean;
  sort_order: number;
  seeded: boolean;
  /** False for "Doosri wajah" (seed OTHER): never closed (DB CHECK stock_count_reason_other_fixed). */
  can_close: boolean;
  /** Posted lines that use it. */
  used_count: number;
  /** False once any line (posted or still waiting) has chosen it: name, direction and note rule then stay (COUNT_REASON_IN_USE). */
  can_rename: boolean;
}

export interface DailyListItem {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  active: boolean;
}

export type ClosingDayStatus = 'FINALISED' | 'SUBMITTED' | 'STARTED' | 'NOT_COUNTED';

/** One row of Din ka hisaab: a posted / waiting count, or a day x active location without a submitted daily count. */
export interface ClosingDayRow {
  business_date: string;
  location_id: string;
  location_name: string;
  /** STARTED: only a COUNTING daily count ("shuru hui, jama nahi"); NOT_COUNTED: none. */
  status: ClosingDayStatus;
  count_id: string | null;
  count_number: string | null;
  /** null = a count started before 4.7. */
  count_type: CountType | null;
  difference_lines: number | null;
  /** Rs (item.cost.view): kam (negative), zyada, net; SUBMITTED = estimate (value_estimated). */
  short_value?: string | null;
  over_value?: string | null;
  net_value?: string | null;
  value_estimated?: boolean | null;
  /** The line with the largest |value| (ties: line number). */
  top_item: { item_id: string; item_name: string; base_uom: string; difference_quantity: string; difference_value?: string | null } | null;
}

export interface ClosingDayReason {
  /** null: no reason ("Wajah baqi" on waiting lines, "Purani ginti" on lines posted before 4.7). */
  reason_id: string | null;
  name: string;
  lines: number;
  short_value?: string;
  over_value?: string;
  /** Posted value of this reason over [date_to - 6, date_to]; null for the null reason. */
  last_7_days_value?: string | null;
}

export interface ClosingDay {
  from: string;
  to: string;
  rows: ClosingDayRow[];
  by_reason: ClosingDayReason[];
  totals: {
    short_value?: string;
    over_value?: string;
    net_value?: string;
    difference_lines: number;
    /** Day x location rows NOT_COUNTED or STARTED. */
    not_counted_locations: number;
    estimated_included?: boolean;
  };
}

export interface ClosingDayInput {
  branchId: string;
  from: string;
  to: string;
  /** null = every location. */
  locationIds: string[] | null;
  /** null = every type (counts before 4.7 included). */
  types: CountType[] | null;
  /** The kitchen set of a Kitchen login (allowedLocationIds); null = no limit. */
  allowedLocations: string[] | null;
}

export const CLOSING_DAY_CSV: readonly string[] = ['business_date', 'location', 'status', 'count_type', 'count_number', 'difference_lines', 'top_item',
  'top_item_quantity', 'unit'];
export const CLOSING_DAY_CSV_VALUE: readonly string[] = ['short_value', 'over_value', 'net_value', 'value_estimated', 'top_item_value'];
export const COUNT_LIST_CSV: readonly string[] = ['count_number', 'count_type', 'business_date', 'location', 'scope', 'status', 'round', 'lines',
  'counted_lines', 'started_by', 'created_at', 'submitted_at', 'finalised_at'];
export const COUNT_LIST_CSV_VALUE: readonly string[] = ['difference_lines', 'short_value', 'over_value', 'value_estimated'];
