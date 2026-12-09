// Mirrors backend/src/inventory/domain/stock-transfer.ts (S-07, ADR-0011).
// Quantities are decimal strings in the item's Base UOM, never JSON numbers.
// The list summary type lives in ../types (used by the Stock Ledger tile).
import type { StockTransferStatus } from '../types';

export type { StockTransferStatus, StockTransferSummary } from '../types';

export const MAX_TRANSFER_LINES = 100;
/** reason / variance_reason: trimmed, 1–500 characters. */
export const MAX_TRANSFER_REASON_CHARS = 500;

/** SENT = in transit (backend README S-07); RECEIVED and CANCELLED are final. */
export const TRANSFER_STATUS_LABELS: Record<StockTransferStatus, string> = {
  SENT: 'In transit',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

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
}

export interface StockTransfer {
  id: string;
  transfer_number: string;
  branch_id: string;
  from_location_id: string;
  to_location_id: string;
  status: StockTransferStatus;
  status_reason: string | null;
  created_at: string;
  updated_at: string;
  lines: StockTransferLine[];
}

export interface StockTransferInput {
  from_location_id: string;
  to_location_id: string;
  lines: { item_id: string; quantity: string }[];
}

export interface StockTransferReceiveInput {
  lines: { line_id: string; received_quantity: string; variance_reason?: string }[];
}
