import { apiClient, downloadCsv } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';
import type {
  ClosingDay, ClosingDayQuery, CountReason, CountReasonCreate, CountReasonLineInput, CountReasonPatch, DailyListItem, PendingTransferIn,
  StartedStockCount, StockCount, StockCountEntry, StockCountMovement, StockCountStartInput, StockCountStatus, StockCountSummary, StockCountType,
} from './types';

const COUNTS_PATH = '/api/inventory/counts';
const countPath = (id: string) => `${COUNTS_PATH}/${encodeURIComponent(id)}`;

export interface CountListQuery {
  status?: StockCountStatus | undefined;
  location_id?: string | undefined;
  /** Mahir 4.7 (contract 5.1). */
  count_type?: StockCountType | undefined;
  business_date?: string | undefined;
  date_from?: string | undefined;
  date_to?: string | undefined;
}

/** `GET /api/inventory/counts` (count.view), newest first. */
export function listCounts(query: CountListQuery = {}): Promise<StockCountSummary[]> {
  return apiClient.get<StockCountSummary[]>(`${COUNTS_PATH}${queryString({ ...query })}`);
}

/** `GET /api/inventory/counts/export.csv` (count.view): the list as CSV, same filters (Rs columns as the list). */
export function downloadCountsCsv(query: CountListQuery = {}): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${COUNTS_PATH}/export.csv${queryString({ ...query })}`, 'stock-counts.csv');
}

/** `GET /api/inventory/counts/:id` (count.view). Book figures only for count.finalise. */
export function getCount(id: string): Promise<StockCount> {
  return apiClient.get<StockCount>(countPath(id));
}

/** `POST /api/inventory/counts` (count.enter): without item_ids = whole location, with = chosen items. */
export function startCount(input: StockCountStartInput): Promise<StartedStockCount> {
  return apiClient.post<StartedStockCount>(COUNTS_PATH, input);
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

/**
 * `POST /api/inventory/counts/:id/finalise` (count.finalise) with the round that was reviewed. Mahir 4.7: the
 * reasons on screen go with it (saved first, in the same transaction); 409 COUNT_REASON_REQUIRED names the lines.
 */
export function finaliseCount(id: string, round: number, note?: string, reasons?: CountReasonLineInput[]): Promise<StockCount> {
  return apiClient.post<StockCount>(`${countPath(id)}/finalise`, { round, ...(note ? { note } : {}), ...(reasons && reasons.length > 0 ? { reasons } : {}) });
}

/** `PUT /:id/reasons` (count.finalise, SUBMITTED only): the reason (and note) of lines with a difference; ≤ 100. */
export function setCountReasons(id: string, lines: CountReasonLineInput[]): Promise<StockCount> {
  return apiClient.put<StockCount>(`${countPath(id)}/reasons`, { lines });
}

/** `GET /reasons` (count.view): open reasons; `includeClosed` for the settings page. */
export function listCountReasons(includeClosed = false): Promise<CountReason[]> {
  return apiClient.get<CountReason[]>(`${COUNTS_PATH}/reasons${queryString({ include_closed: includeClosed || undefined })}`);
}

/** `POST /reasons` (count.reason.manage, Owner). */
export function createCountReason(body: CountReasonCreate): Promise<CountReason> {
  return apiClient.post<CountReason>(`${COUNTS_PATH}/reasons`, body);
}

/** `PATCH /reasons/:id` (count.reason.manage, Owner). */
export function updateCountReason(id: string, patch: CountReasonPatch): Promise<CountReason> {
  return apiClient.patch<CountReason>(`${COUNTS_PATH}/reasons/${encodeURIComponent(id)}`, patch);
}

/** `GET /daily-list?location_id=` (count.view): the location's daily count list, taken-off items too. */
export function getDailyList(locationId: string): Promise<DailyListItem[]> {
  return apiClient.get<DailyListItem[]>(`${COUNTS_PATH}/daily-list${queryString({ location_id: locationId })}`);
}

/** `PUT /daily-list` (count.finalise, Owner / Manager login): add or take off items (≤ 100). */
export function updateDailyList(locationId: string, change: { add?: string[]; remove?: string[] }): Promise<DailyListItem[]> {
  return apiClient.put<DailyListItem[]>(`${COUNTS_PATH}/daily-list`, { location_id: locationId, ...change });
}

/** `GET /day` (count.finalise): Din ka hisaab, range ≤ 31 days. */
export function getClosingDay(query: ClosingDayQuery): Promise<ClosingDay> {
  return apiClient.get<ClosingDay>(`${COUNTS_PATH}/day${queryString({ ...query })}`);
}

/** `GET /day/export.csv` (same filters). */
export function downloadClosingDayCsv(query: ClosingDayQuery): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${COUNTS_PATH}/day/export.csv${queryString({ ...query })}`, 'din-ka-hisaab.csv');
}

/** `POST /api/inventory/counts/:id/cancel` (count.finalise). */
export function cancelCount(id: string, reason: string): Promise<StockCount> {
  return apiClient.post<StockCount>(`${countPath(id)}/cancel`, { reason });
}
