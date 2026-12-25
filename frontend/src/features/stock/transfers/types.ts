// Mirrors backend/src/inventory/domain/stock-transfer.ts (S-07, ADR-0011).
// Quantities are decimal strings in the item's Base UOM, never JSON numbers.
// The list summary type lives in ../types (used by the Stock Ledger tile).
import type { StockTransferStatus } from '../types';

export type { StockTransferStatus, StockTransferSummary } from '../types';

/**
 * `X-Transfer-Summary` (first page with `summary=true`): visible transfers per status, Kitchen scope applied;
 * Mahir 4.5 (issuance contract 4.1a) adds `received_today` (received with today's settlement, Asia/Karachi).
 */
export type StockTransferStatusCounts = Record<StockTransferStatus, number> & { received_today?: number };

/** Server filters of `GET /api/inventory/transfers` (ADR-0021 batch 2). */
export interface StockTransferListQuery {
  status?: StockTransferStatus;
  origin?: 'demand' | 'direct';
  search?: string;
  /** Mahir 4.5 (issuance contract 4.1a): `YYYY-MM-DD`, on `created_at` (Asia/Karachi). */
  from_location_id?: string;
  to_location_id?: string;
  date_from?: string;
  date_to?: string;
  limit?: number;
  cursor?: string;
  summary?: boolean;
}

export const MAX_TRANSFER_LINES = 100;
/** reason / variance_reason: trimmed, 1–500 characters. */
export const MAX_TRANSFER_REASON_CHARS = 500;

/** SENT = in transit (backend README S-07); RECEIVED and CANCELLED are final. */
/** Mahir 4.5 (issuance contract 4.1a, design Main): the screen words of the three statuses. */
export const TRANSFER_STATUS_LABELS: Record<StockTransferStatus, string> = {
  SENT: 'Raste mein',
  RECEIVED: 'Mil gaya',
  CANCELLED: 'Radd',
};

/** Filters of the two summary views (issuance contract 4.1b, 4.1c); the server defaults the days to today. */
export interface TransferViewFilters {
  status?: StockTransferStatus;
  from_location_id?: string;
  to_location_id?: string;
  date_from?: string;
  date_to?: string;
  search?: string;
}

/** `GET /api/inventory/transfers/by-item` — figures from the server, base unit. */
export interface TransferItemRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  sent_quantity: string;
  received_quantity: string;
  in_transit_quantity: string;
  cancelled_quantity: string;
}

/** `GET /api/inventory/transfers/by-pair`. */
export interface TransferPairRow {
  from_location_id: string;
  from_location_name: string;
  to_location_id: string;
  to_location_name: string;
  transfer_count: number;
  in_transit_count: number;
  received_count: number;
  cancelled_count: number;
  in_transit_line_count: number;
}

export type TransferView = 'transfer' | 'item' | 'pair';

export interface StockTransferLine {
  id: string;
  line_no: number;
  item_id: string;
  sent_quantity: string;
  out_movement_id: string;
  /** null until the transfer is received (and for a cancelled transfer: the full sent quantity returned). */
  received_quantity: string | null;
  variance_quantity: string | null;
  variance_reason: string | null;
  in_movement_id: string | null;
  return_movement_id: string | null;
  /** ADR-0018: received − sent when more arrived than was sent (taken out of the source); null otherwise. */
  excess_quantity: string | null;
  excess_movement_id: string | null;
  /** ADR-0019 D-03: the demand line this line was sent for; null on a direct transfer. */
  stock_requisition_line_id?: string | null;
  /** ADR-0021 (batch 2) display fields; absent from older servers. */
  item_code?: string;
  item_name?: string;
  base_uom?: string;
}

export interface StockTransfer {
  id: string;
  transfer_number: string;
  branch_id: string;
  from_location_id: string;
  to_location_id: string;
  status: StockTransferStatus;
  status_reason: string | null;
  /** ADR-0019 D-03: the kitchen demand this transfer was sent from; null on a direct transfer (older servers: absent). */
  stock_requisition_id?: string | null;
  requisition_number?: string | null;
  /** ADR-0021 (batch 2) display fields; absent from older servers. */
  from_location_name?: string;
  to_location_name?: string;
  created_at: string;
  updated_at: string;
  /** Live data (live-data-events design 4.3): bumped on every change of the record; newer wins. Absent from older servers. */
  live_version?: string;
  lines: StockTransferLine[];
}

export interface StockTransferInput {
  /** ADR-0018 D-02: only after the user chose "Save anyway" on the below-zero warning. */
  confirmNegative?: boolean;
  from_location_id: string;
  to_location_id: string;
  lines: { item_id: string; quantity: string }[];
}

export interface StockTransferReceiveInput {
  confirmNegative?: boolean;
  lines: { line_id: string; received_quantity: string; variance_reason?: string }[];
}

/**
 * ADR-0018 D-02: one line of `409 STOCK_WILL_GO_NEGATIVE` (`lines` in the error
 * body). Mirrors NegativeStockLine in backend/src/inventory/domain/stock-transfer.ts.
 */
export interface NegativeStockLine {
  line_no: number;
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  location_id: string;
  location_name: string;
  /** Left out (with `will_go_negative: true`) for a caller without `stock.view` (security review 2026-12-09). */
  current_balance?: string;
  balance_after?: string;
  will_go_negative?: true;
}
