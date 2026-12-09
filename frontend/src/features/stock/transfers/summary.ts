import type { StockTransfer, StockTransferSummary } from './types';

/** The list row of a transfer answered by a save (send / receive / cancel): no reload of the list. */
export function transferSummaryOf(transfer: StockTransfer, fallback: { fromLabel: string; toLabel: string }): StockTransferSummary {
  return {
    id: transfer.id,
    transfer_number: transfer.transfer_number,
    from_location_id: transfer.from_location_id,
    from_location_name: transfer.from_location_name ?? fallback.fromLabel,
    to_location_id: transfer.to_location_id,
    to_location_name: transfer.to_location_name ?? fallback.toLabel,
    status: transfer.status,
    requisition_number: transfer.requisition_number ?? null,
    line_count: transfer.lines.length,
    created_at: transfer.created_at,
    updated_at: transfer.updated_at,
    ...(transfer.live_version !== undefined ? { live_version: transfer.live_version } : {}),
  };
}
