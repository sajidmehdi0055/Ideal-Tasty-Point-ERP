import { z } from 'zod';

// ADR-0019 D-04 / design 3.5 and 5. Quantities are in the item's Base UOM and
// travel as decimal strings end to end (never JSON numbers), matching
// NUMERIC(18,6) storage. A counted quantity may be 0.
const DECIMAL = /^\d{1,12}(\.\d{1,6})?$/;

const countedQuantitySchema = z.string()
  .regex(DECIMAL, 'counted_quantity must be a plain decimal string, e.g. "12" or "12.5", or null');

// Ids are compared with the lowercase text PostgreSQL returns.
const idSchema = z.uuid().transform(value => value.toLowerCase());

const noNul = (value: string) => !value.includes('\u0000');
const reasonSchema = z.string().trim().min(1, 'reason is required').max(500).refine(noNul, 'NUL characters are invalid');
const headerNoteSchema = z.string().trim().min(1).max(500).refine(noNul, 'NUL characters are invalid');
const lineNoteSchema = z.string().trim().min(1).max(200).refine(noNul, 'NUL characters are invalid');

export const MAX_COUNT_REQUEST_LINES = 100;
export const STOCK_COUNT_STATUSES = ['COUNTING', 'SUBMITTED', 'FINALISED', 'CANCELLED'] as const;
export type StockCountStatus = typeof STOCK_COUNT_STATUSES[number];
export type StockCountScope = 'ALL' | 'SELECTED';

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

/** Without item_ids = scope ALL; with = SELECTED (OQ-10). */
export const stockCountStartSchema = z.object({
  location_id: idSchema,
  item_ids: uniqueIds('item').optional(),
  note: headerNoteSchema.optional(),
}).strict();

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

export const stockCountFinaliseSchema = z.object({
  round: z.number().int().min(1),
  note: headerNoteSchema.optional(),
}).strict();

export const stockCountCancelSchema = z.object({ reason: reasonSchema }).strict();

export const stockCountListQuerySchema = z.object({
  status: z.enum(STOCK_COUNT_STATUSES).optional(),
  location_id: idSchema.optional(),
}).strict();

export const stockCountPendingQuerySchema = z.object({ location_id: idSchema }).strict();

export const stockCountIdSchema = idSchema;

export type StockCountStartInput = z.infer<typeof stockCountStartSchema>;
export type StockCountEntriesInput = z.infer<typeof stockCountEntriesSchema>;
export type StockCountSendBackInput = { reason: string; line_ids: string[] };
export type StockCountFinaliseInput = z.infer<typeof stockCountFinaliseSchema>;
export type StockCountListQuery = z.infer<typeof stockCountListQuerySchema>;

/** Reserved reason prefix of count adjustments (design 1.5 item 6). */
export const COUNT_REASON_PREFIX = 'Stock count ';
export function isReservedCountReason(reason: string): boolean {
  return /^stock count cnt-/i.test(reason.trim());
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
}

export interface StockCountSummary {
  id: string;
  count_number: string;
  location_id: string;
  location_name: string;
  scope: StockCountScope;
  status: StockCountStatus;
  round: number;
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
}

/** A movement on the item + location after the line was counted (finaliser only). */
export interface StockCountMovementSince {
  id: string;
  movement_type: string;
  quantity_delta: string;
  reason: string | null;
  created_at: string;
  /** Transfer number, count number or supplier bill number of the document behind it, when there is one. */
  document_type: 'TRANSFER' | 'RECEIPT' | 'COUNT' | null;
  document_number: string | null;
}

/** A transfer still waiting to be received at the location (Start dialog, OQ-8). No quantities. */
export interface PendingTransferIn {
  id: string;
  transfer_number: string;
  from_location_name: string;
  created_at: string;
}
