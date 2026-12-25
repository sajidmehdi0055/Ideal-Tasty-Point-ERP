import { apiClient, downloadCsv } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type {
  AdjustmentCreate, AdjustmentDocument, AdjustmentFilters, AdjustmentLineRow, AdjustmentReason, AdjustmentSummary, AdjustmentView, ReasonCreate, ReasonPatch,
} from './types';

/**
 * Mahir 4.6 API client (docs/engineering/mahir-4.6-adjustment-contract.md 5).
 * Create and both decisions carry an `Idempotency-Key`, kept for Retry.
 */
const ADJUSTMENTS = '/api/inventory/stock-adjustments';
const keyed = (idempotencyKey: string) => ({ headers: { 'Idempotency-Key': idempotencyKey } });
type Page = { limit?: number; cursor?: string | null };

export function listAdjustmentReasons(includeClosed = false): Promise<AdjustmentReason[]> {
  return apiClient.get<AdjustmentReason[]>(`${ADJUSTMENTS}/reasons${queryString({ include_closed: includeClosed || undefined })}`);
}

export function createAdjustmentReason(body: ReasonCreate): Promise<AdjustmentReason> {
  return apiClient.post<AdjustmentReason>(`${ADJUSTMENTS}/reasons`, body);
}

export function updateAdjustmentReason(id: string, patch: ReasonPatch): Promise<AdjustmentReason> {
  return apiClient.patch<AdjustmentReason>(`${ADJUSTMENTS}/reasons/${encodeURIComponent(id)}`, patch);
}

export function listAdjustments(filters: AdjustmentFilters, page: Page = {}): Promise<PageResult<AdjustmentDocument>> {
  return getPage<AdjustmentDocument>(`${ADJUSTMENTS}${queryString({ ...filters, limit: page.limit, cursor: page.cursor })}`);
}

export function listAdjustmentLines(filters: AdjustmentFilters, page: Page = {}): Promise<PageResult<AdjustmentLineRow>> {
  return getPage<AdjustmentLineRow>(`${ADJUSTMENTS}/lines${queryString({ ...filters, limit: page.limit, cursor: page.cursor })}`);
}

export function getAdjustmentSummary(filters: AdjustmentFilters = {}): Promise<AdjustmentSummary> {
  return apiClient.get<AdjustmentSummary>(`${ADJUSTMENTS}/summary${queryString({ ...filters })}`);
}

export function getAdjustment(id: string): Promise<AdjustmentDocument> {
  return apiClient.get<AdjustmentDocument>(`${ADJUSTMENTS}/${encodeURIComponent(id)}`);
}

export function createAdjustment(body: AdjustmentCreate, idempotencyKey: string): Promise<AdjustmentDocument> {
  return apiClient.post<AdjustmentDocument>(ADJUSTMENTS, body, keyed(idempotencyKey));
}

export function approveAdjustment(id: string, idempotencyKey: string): Promise<AdjustmentDocument> {
  return apiClient.post<AdjustmentDocument>(`${ADJUSTMENTS}/${encodeURIComponent(id)}/approve`, {}, keyed(idempotencyKey));
}

export function rejectAdjustment(id: string, reason: string, idempotencyKey: string): Promise<AdjustmentDocument> {
  return apiClient.post<AdjustmentDocument>(`${ADJUSTMENTS}/${encodeURIComponent(id)}/reject`, { reason }, keyed(idempotencyKey));
}

export function downloadAdjustmentsCsv(view: AdjustmentView, filters: AdjustmentFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${ADJUSTMENTS}/export.csv${queryString({ view, ...filters })}`, `stock-adjustments-${view}.csv`);
}
