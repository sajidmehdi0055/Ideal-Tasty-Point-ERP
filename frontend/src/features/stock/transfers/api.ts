import { apiClient } from '../../../lib/api-client';
import type { StockTransfer, StockTransferInput, StockTransferReceiveInput } from './types';

export { listTransfers } from '../api';

const TRANSFERS_PATH = '/api/inventory/transfers';
const transferPath = (id: string) => `${TRANSFERS_PATH}/${encodeURIComponent(id)}`;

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
