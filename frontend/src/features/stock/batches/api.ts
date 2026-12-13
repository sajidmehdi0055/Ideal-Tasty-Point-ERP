import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type { BatchBody, BatchItem, BatchRow, ReverseBody } from './types';

/**
 * PRD-0 API client (docs/engineering/rcp-1-prd-0-contract.md 8.8). Both
 * writes need an `Idempotency-Key` (8.1): one per open form, kept for a retry.
 */
const BATCHES = '/api/inventory/batches';

export function recordBatch(body: BatchBody, idempotencyKey: string): Promise<BatchRow> {
  return apiClient.post<BatchRow>(BATCHES, body, { headers: { 'Idempotency-Key': idempotencyKey } });
}

export function reverseBatch(batchId: string, body: ReverseBody, idempotencyKey: string): Promise<BatchRow> {
  return apiClient.post<BatchRow>(`${BATCHES}/${encodeURIComponent(batchId)}/reverse`, body, { headers: { 'Idempotency-Key': idempotencyKey } });
}

export interface BatchQuery {
  location_id?: string | undefined;
  item_id?: string | undefined;
  date_from?: string | undefined;
  date_to?: string | undefined;
  kind?: 'BATCH' | 'REVERSAL' | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}

export function listBatches(query: BatchQuery): Promise<PageResult<BatchRow>> {
  return getPage<BatchRow>(`${BATCHES}${queryString({ ...query })}`);
}

/** Active WIP items, those recorded at that kitchen in the last 14 days first (a Kitchen login: his kitchen). */
export function listBatchItems(locationId: string | undefined): Promise<BatchItem[]> {
  return apiClient.get<BatchItem[]>(`/api/inventory/batch-items${queryString({ location_id: locationId })}`);
}
