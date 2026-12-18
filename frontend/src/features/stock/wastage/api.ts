import { apiClient, downloadCsv } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type { WastageCreate, WastageDecision, WastageDetail, WastageFilters, WastagePreview, WastagePreviewQuery, WastageRow, WastageSummary } from './types';

/**
 * Mahir 5.5 API client (docs/engineering/mahir-5.5-wastage-contract.md 4).
 * Both writes carry an `Idempotency-Key`: one per open form / decision, kept for Retry.
 */
const WASTAGE = '/api/inventory/wastage';

export function listWastage(filters: WastageFilters, page: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<WastageRow>> {
  return getPage<WastageRow>(`${WASTAGE}${queryString({ ...filters, limit: page.limit, cursor: page.cursor })}`);
}

export function getWastageSummary(): Promise<WastageSummary> {
  return apiClient.get<WastageSummary>(`${WASTAGE}/summary`);
}

export function previewWastage(query: WastagePreviewQuery): Promise<WastagePreview> {
  return apiClient.get<WastagePreview>(`${WASTAGE}/preview${queryString({ ...query })}`);
}

export function getWastage(id: string): Promise<WastageDetail> {
  return apiClient.get<WastageDetail>(`${WASTAGE}/${encodeURIComponent(id)}`);
}

export function createWastage(body: WastageCreate, idempotencyKey: string): Promise<WastageDetail> {
  return apiClient.post<WastageDetail>(WASTAGE, body, { headers: { 'Idempotency-Key': idempotencyKey } });
}

export function decideWastage(id: string, body: WastageDecision, idempotencyKey: string): Promise<WastageDetail> {
  return apiClient.post<WastageDetail>(`${WASTAGE}/${encodeURIComponent(id)}/decision`, body, { headers: { 'Idempotency-Key': idempotencyKey } });
}

/** The filtered list as CSV (at most 5 000 rows: `400 WASTAGE_EXPORT_TOO_LARGE`). */
export function downloadWastageCsv(filters: WastageFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${WASTAGE}/export.csv${queryString({ ...filters })}`, 'wastage.csv');
}
