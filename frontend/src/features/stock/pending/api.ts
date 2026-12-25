import { apiClient, downloadCsv } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';

/**
 * Mahir 4.5 (issuance contract 4.2): "Abhi bhejna hai" — demand lines (OPEN / PARTLY_SENT demands) that may still
 * be sent, oldest demand first. `requisition.view`, Kitchen scope as the demand list. Figures from the server.
 */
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
  /** "Maanga": what the kitchen may get (approved quantity). */
  allowed_quantity: string;
  sent_quantity: string;
  closed_quantity: string;
  /** = can_send_quantity of the line. */
  pending_quantity: string;
  /** Σ ledger at the chosen source; absent or null without `stock.view` or without a source. */
  source_on_hand?: string | null;
}

export interface PendingFilters {
  kitchen_location_id?: string;
  source_location_id?: string;
}

const PATH = '/api/inventory/requisitions/pending-lines';

export function listPendingLines(filters: PendingFilters = {}): Promise<PendingLine[]> {
  return apiClient.get<PendingLine[]>(`${PATH}${queryString({ ...filters })}`);
}

export function downloadPendingCsv(filters: PendingFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${PATH}/export.csv${queryString({ ...filters })}`, 'abhi-bhejna-hai.csv');
}
