import type { BadgeTone } from '../../../design-system/components';

/**
 * Stock count types (ADR-0019 D-04), exactly as in
 * docs/engineering/stock-count-contract.md. Quantities are decimal strings in
 * the item's base unit. The book figures exist only in a finaliser's response
 * (`count.finalise`); a counter never receives them (blind count, OQ-6).
 */
export type StockCountStatus = 'COUNTING' | 'SUBMITTED' | 'FINALISED' | 'CANCELLED';
export type StockCountScope = 'ALL' | 'SELECTED';

export const COUNT_STATUS_LABELS: Record<StockCountStatus, string> = {
  COUNTING: 'Counting',
  SUBMITTED: 'Waiting for review',
  FINALISED: 'Finalised',
  CANCELLED: 'Cancelled',
};

export const COUNT_STATUS_TONES: Record<StockCountStatus, BadgeTone> = {
  COUNTING: 'info',
  SUBMITTED: 'warning',
  FINALISED: 'success',
  CANCELLED: 'neutral',
};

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
}

export interface StockCount {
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
}

export interface StockCountStartInput {
  location_id: string;
  item_ids?: string[];
  note?: string;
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
  document_type: 'TRANSFER' | 'RECEIPT' | 'COUNT' | null;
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
