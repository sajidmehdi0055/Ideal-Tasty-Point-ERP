import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type {
  StockTransfer,
  StockTransferInput,
  StockTransferListQuery,
  StockTransferReceiveInput,
  StockTransferStatusCounts,
  StockTransferSummary,
} from './types';

export { listTransfers } from '../api';

export const TRANSFER_SUMMARY_HEADER = 'X-Transfer-Summary';

const TRANSFERS_PATH = '/api/inventory/transfers';
const transferPath = (id: string) => `${TRANSFERS_PATH}/${encodeURIComponent(id)}`;

/**
 * `GET /api/inventory/transfers` — one page with server filters and search
 * (ADR-0021 batch 2). `summary: true` adds the count per status (tiles).
 */
export async function listTransferPage(
  query: StockTransferListQuery = {},
): Promise<PageResult<StockTransferSummary> & { counts: StockTransferStatusCounts | null }> {
  const page = await getPage<StockTransferSummary>(`${TRANSFERS_PATH}${queryString({ ...query })}`);
  const header = page.headers.get(TRANSFER_SUMMARY_HEADER);
  return { rows: page.rows, nextCursor: page.nextCursor, counts: header ? (JSON.parse(header) as StockTransferStatusCounts) : null };
}

/** `GET /api/inventory/transfers/:id` — lines with sent / received / variance (transfer.view). */
export function getTransfer(id: string): Promise<StockTransfer> {
  return apiClient.get<StockTransfer>(transferPath(id));
}

/** `POST /api/inventory/transfers` — Send: stock leaves the source at once (transfer.send). */
export function sendTransfer(input: StockTransferInput): Promise<StockTransfer> {
  return apiClient.post<StockTransfer>(TRANSFERS_PATH, input);
}

/** `POST /api/inventory/transfers/:id/receive` — every line exactly once (transfer.receive). */
export function receiveTransfer(id: string, input: StockTransferReceiveInput): Promise<StockTransfer> {
  return apiClient.post<StockTransfer>(`${transferPath(id)}/receive`, input);
}

/** `POST /api/inventory/transfers/:id/cancel` — only while in transit; stock returns to the source (transfer.cancel). */
export function cancelTransfer(id: string, reason: string): Promise<StockTransfer> {
  return apiClient.post<StockTransfer>(`${transferPath(id)}/cancel`, { reason });
}
