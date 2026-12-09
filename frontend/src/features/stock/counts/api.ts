import { apiClient } from '../../../lib/api-client';
import type {
  PendingTransferIn, StockCount, StockCountEntry, StockCountMovement, StockCountStartInput, StockCountStatus, StockCountSummary,
} from './types';

const COUNTS_PATH = '/api/inventory/counts';
const countPath = (id: string) => `${COUNTS_PATH}/${encodeURIComponent(id)}`;

/** `GET /api/inventory/counts` (count.view), newest first. */
export function listCounts(query: { status?: StockCountStatus; location_id?: string } = {}): Promise<StockCountSummary[]> {
  const params = new URLSearchParams();
  if (query.status) params.set('status', query.status);
  if (query.location_id) params.set('location_id', query.location_id);
  const text = params.toString();
  return apiClient.get<StockCountSummary[]>(`${COUNTS_PATH}${text ? `?${text}` : ''}`);
}

/** `GET /api/inventory/counts/:id` (count.view). Book figures only for count.finalise. */
export function getCount(id: string): Promise<StockCount> {
  return apiClient.get<StockCount>(countPath(id));
}

/** `POST /api/inventory/counts` (count.enter): without item_ids = whole location, with = chosen items. */
export function startCount(input: StockCountStartInput): Promise<StockCount> {
  return apiClient.post<StockCount>(COUNTS_PATH, input);
}

/** `GET /api/inventory/counts/pending-transfers?location_id=` (count.enter): transfers waiting to be received there. */
export function listPendingTransfersIn(locationId: string): Promise<PendingTransferIn[]> {
  return apiClient.get<PendingTransferIn[]>(`${COUNTS_PATH}/pending-transfers?location_id=${encodeURIComponent(locationId)}`);
}

/** `POST /api/inventory/counts/:id/lines` (count.enter, while counting). */
export function addCountLines(id: string, itemIds: string[]): Promise<StockCount> {
  return apiClient.post<StockCount>(`${countPath(id)}/lines`, { item_ids: itemIds });
}

/** `PUT /api/inventory/counts/:id/entries` (count.enter): partial save, one or more lines. */
export function saveCountEntries(id: string, entries: StockCountEntry[]): Promise<StockCount> {
  return apiClient.put<StockCount>(`${countPath(id)}/entries`, { entries });
}

/** `POST /api/inventory/counts/:id/submit` (count.enter): every line needs a quantity. */
export function submitCount(id: string): Promise<StockCount> {
  return apiClient.post<StockCount>(`${countPath(id)}/submit`, {});
}

/** `GET /api/inventory/counts/:id/lines/:lineId/movements` (count.finalise). */
export function listMovementsSinceCount(id: string, lineId: string): Promise<StockCountMovement[]> {
  return apiClient.get<StockCountMovement[]>(`${countPath(id)}/lines/${encodeURIComponent(lineId)}/movements`);
}

/** `POST /api/inventory/counts/:id/send-back` (count.finalise): the chosen lines are counted again. */
export function sendBackCount(id: string, reason: string, lineIds: string[]): Promise<StockCount> {
  return apiClient.post<StockCount>(`${countPath(id)}/send-back`, { reason, line_ids: lineIds });
}

/** `POST /api/inventory/counts/:id/finalise` (count.finalise) with the round that was reviewed. */
export function finaliseCount(id: string, round: number, note?: string): Promise<StockCount> {
  return apiClient.post<StockCount>(`${countPath(id)}/finalise`, { round, ...(note ? { note } : {}) });
}

/** `POST /api/inventory/counts/:id/cancel` (count.finalise). */
export function cancelCount(id: string, reason: string): Promise<StockCount> {
  return apiClient.post<StockCount>(`${countPath(id)}/cancel`, { reason });
}
