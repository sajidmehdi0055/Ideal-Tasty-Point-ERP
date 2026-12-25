import type { BadgeTone } from '../../../design-system/components';

/**
 * Stock count types (ADR-0019 D-04), exactly as in
 * docs/engineering/stock-count-contract.md. Quantities are decimal strings in
 * the item's base unit. The book figures exist only in a finaliser's response
 * (`count.finalise`); a counter never receives them (blind count, OQ-6).
 */
export type StockCountStatus = 'COUNTING' | 'SUBMITTED' | 'FINALISED' | 'CANCELLED';
export type StockCountScope = 'ALL' | 'SELECTED' | 'LIST';
/** Mahir 4.7 D-1: "Roz ki" / "Achanak". Null on a count started before 4.7 ("Purani ginti"). */
export type StockCountType = 'DAILY' | 'SURPRISE';
type Money = string; // 2 decimals, signed where it is a difference (negative = kam)

/** Mahir 4.7 design (Main.dc.html "Halat"). */
export const COUNT_STATUS_LABELS: Record<StockCountStatus, string> = {
  COUNTING: 'Ginti chal rahi',
  SUBMITTED: 'Jama, OK ka intezar',
  FINALISED: 'Post ho gayi',
  CANCELLED: 'Radd',
};

export const COUNT_STATUS_TONES: Record<StockCountStatus, BadgeTone> = {
  COUNTING: 'neutral',
  SUBMITTED: 'info',
  FINALISED: 'success',
  CANCELLED: 'neutral',
};

export const COUNT_TYPE_LABELS: Record<StockCountType, string> = { DAILY: 'Roz ki', SURPRISE: 'Achanak' };
/** D-1: a count started before 4.7 has no type. */
export const OLD_COUNT_LABEL = 'Purani ginti';

export interface StockCountLineResult {
  book_at_finalise: string;
  difference_quantity: string;
  adjustment_movement_id: string | null;
  created_at: string;
}

export interface StockCountLine {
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
  /** Chosen by the finaliser for this round of recount. */
  to_recount: boolean;
  // Finaliser only (count.finalise):
  book_at_count?: string | null;
  book_now?: string;
  moved_since_count?: string | null;
  movements_since_count?: number | null;
  difference_quantity?: string | null;
  balance_after_finalise?: string | null;
  adjustment_blocked?: boolean;
  incoming_transfers_pending?: number;
  result?: StockCountLineResult | null;
  // Mahir 4.7 (contract 5.1), finaliser only:
  /** The chosen reason: the draft while SUBMITTED, the stored one once posted. */
  reason?: { id: string; name: string; note: string | null } | null;
  /** `item.cost.view` only. Posted: stored at posting; SUBMITTED: today's cost, `value_estimated` true. */
  unit_cost?: Money | null;
  difference_value?: Money | null;
  value_estimated?: boolean;
  /** D-11: a stock adjustment was posted at this location after the line was counted. */
  adjusted_since_count?: boolean;
}

export interface StockCount {
  id: string;
  count_number: string;
  branch_id: string;
  location_id: string;
  location_name: string;
  scope: StockCountScope;
  status: StockCountStatus;
  /** Mahir 4.7 D-1: both null on an old count. */
  count_type?: StockCountType | null;
  business_date?: string | null;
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
  /** Live data (L2): bumped on every change of the count; newer wins. Absent from older servers. */
  live_version?: string;
  lines: StockCountLine[];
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
  /** Live data (L2): bumped on every change of the count; newer wins. Absent from older servers. */
  live_version?: string;
  submitted_at: string | null;
  finalised_at: string | null;
  /** Mahir 4.7: both null on an old count. */
  count_type?: StockCountType | null;
  business_date?: string | null;
  /** Only with count.finalise + item.cost.view (contract 5.1). */
  difference_line_count?: number | null;
  short_value?: Money | null;
  over_value?: Money | null;
  value_estimated?: boolean;
}

export interface StockCountStartInput {
  location_id: string;
  item_ids?: string[];
  note?: string;
  /** Mahir 4.7 (contract 5.1): default SURPRISE for today. */
  count_type?: StockCountType;
  business_date?: string;
  /** Scope LIST: the location's daily count list (not with item_ids). */
  use_daily_list?: true;
}

/** `POST /` answer: for a LIST start, the list's items that were left out (no stock record, switched off). */
export interface StartedStockCount extends StockCount {
  skipped?: { item_id: string; item_name: string }[];
}

export interface CountReasonLineInput {
  line_id: string;
  reason_id: string;
  note?: string | null;
}

/** `GET /reasons` (contract 5.2): the 4.6 reason pattern, a list of its own. */
export interface CountReason {
  id: string;
  name: string;
  direction: 'DOWN' | 'UP' | 'BOTH';
  note_required: boolean;
  active: boolean;
  sort_order: number;
  seeded: boolean;
  can_close?: boolean;
  /** False once the reason is used, also only as a draft on a waiting count (name / direction / note rule fixed). */
  can_rename?: boolean;
  /** Posted lines that carry it. */
  used_count: number;
}
export interface CountReasonCreate { name: string; direction: CountReason['direction']; note_required?: boolean }
export interface CountReasonPatch { name?: string; direction?: CountReason['direction']; note_required?: boolean; active?: boolean; sort_order?: number }

/** `GET /daily-list?location_id=` (contract 5.2). */
export interface DailyListItem {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  active: boolean;
}

/**
 * `GET /day` (contract 5.3, D-12), as backend/src/inventory/domain/stock-count.ts answers it.
 * Rs fields only with `item.cost.view`; `short_value` is negative (kam).
 */
export type ClosingDayRowStatus = 'FINALISED' | 'SUBMITTED' | 'STARTED' | 'NOT_COUNTED';
export interface ClosingDayRow {
  business_date: string;
  location_id: string;
  location_name: string;
  status: ClosingDayRowStatus;
  count_type: StockCountType | null;
  count_id: string | null;
  count_number: string | null;
  difference_lines: number | null;
  short_value?: Money | null;
  over_value?: Money | null;
  net_value?: Money | null;
  value_estimated?: boolean | null;
  /** The line with the largest |Rs| (ties: first line). */
  top_item: { item_id: string; item_name: string; base_uom: string; difference_quantity: string; difference_value?: Money | null } | null;
}
export interface ClosingDayReason {
  /** Null = no reason: `name` says "Wajah baqi" (waiting lines) or "Purani ginti" (lines posted before 4.7). */
  reason_id: string | null;
  name: string;
  lines: number;
  short_value?: Money | null;
  over_value?: Money | null;
  last_7_days_value?: Money | null;
}
export interface ClosingDay {
  from: string;
  to: string;
  rows: ClosingDayRow[];
  by_reason: ClosingDayReason[];
  totals: {
    short_value?: Money | null;
    over_value?: Money | null;
    net_value?: Money | null;
    difference_lines: number;
    not_counted_locations: number;
    estimated_included?: boolean;
  };
}
export interface ClosingDayQuery {
  date_from?: string | undefined;
  date_to?: string | undefined;
  location_id?: string | undefined;
  count_type?: StockCountType | undefined;
}

export interface StockCountEntry {
  line_id: string;
  counted_quantity: string | null;
  note?: string | null;
}

export interface StockCountMovement {
  id: string;
  movement_type: string;
  quantity_delta: string;
  reason: string | null;
  created_at: string;
  document_type: 'TRANSFER' | 'RECEIPT' | 'COUNT' | 'ADJUSTMENT' | null;
  document_number: string | null;
}

export interface PendingTransferIn {
  id: string;
  transfer_number: string;
  from_location_name: string;
  created_at: string;
}

export const MAX_COUNT_REASON_CHARS = 500;
export const MAX_COUNT_NOTE_CHARS = 200;
export const MAX_COUNT_HEADER_NOTE_CHARS = 500;

/** "Stock count CNT-000123" — the reason finalise writes on its adjustments (design 1.5). */
export const COUNT_REASON_PATTERN = /^Stock count (CNT-\d+)$/;
