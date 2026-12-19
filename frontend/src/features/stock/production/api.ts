import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type { CreateBody, InventorySettings, EditBody, ProductionDetail, ProductionItem, ProductionMode, ProductionPlan, ProductionQuery, ProductionRow, ReverseBody } from './types';

/**
 * Mahir 5.4 Production API client (docs/engineering/mahir-5.4-production-contract.md 4).
 * Create, finalize and reverse need an `Idempotency-Key`: one per form, kept for a retry.
 */
const PRODUCTIONS = '/api/inventory/productions';

function withKey(idempotencyKey: string) {
  return { headers: { 'Idempotency-Key': idempotencyKey } };
}

export function listProductions(query: ProductionQuery): Promise<PageResult<ProductionRow>> {
  return getPage<ProductionRow>(`${PRODUCTIONS}${queryString({ ...query })}`);
}

export function getProduction(id: string): Promise<ProductionDetail> {
  return apiClient.get<ProductionDetail>(`${PRODUCTIONS}/${encodeURIComponent(id)}`);
}

/** RECIPE: active WIP items with a batch recipe in force; MANUAL: active raw / WIP items; used here in 14 days first. */
export function listProductionItems(locationId: string | undefined, mode: ProductionMode): Promise<ProductionItem[]> {
  return apiClient.get<ProductionItem[]>(`/api/inventory/production-items${queryString({ location_id: locationId, mode })}`);
}

export function getProductionPlan(query: { item_id: string; make_quantity: string; location_id?: string | undefined }): Promise<ProductionPlan> {
  return apiClient.get<ProductionPlan>(`/api/inventory/production-plan${queryString({ ...query })}`);
}

export function createProduction(body: CreateBody, idempotencyKey: string): Promise<ProductionDetail> {
  return apiClient.post<ProductionDetail>(PRODUCTIONS, body, withKey(idempotencyKey));
}

export function editProduction(id: string, body: EditBody): Promise<ProductionDetail> {
  return apiClient.put<ProductionDetail>(`${PRODUCTIONS}/${encodeURIComponent(id)}`, body);
}

export function finalizeProduction(id: string, revision: number, idempotencyKey: string): Promise<ProductionDetail> {
  return apiClient.post<ProductionDetail>(`${PRODUCTIONS}/${encodeURIComponent(id)}/finalize`, { revision }, withKey(idempotencyKey));
}

export function cancelProduction(id: string, revision: number): Promise<ProductionDetail> {
  return apiClient.post<ProductionDetail>(`${PRODUCTIONS}/${encodeURIComponent(id)}/cancel`, { revision });
}

export function reverseProduction(id: string, body: ReverseBody, idempotencyKey: string): Promise<ProductionDetail> {
  return apiClient.post<ProductionDetail>(`${PRODUCTIONS}/${encodeURIComponent(id)}/reverse`, body, withKey(idempotencyKey));
}

/** Mahir 5.6 (mahir-5.6-expiry-label-contract.md 4): Inventory settings of the branch (`production.batch.view` or `item.edit`). */
const SETTINGS = '/api/inventory/settings';

export function getInventorySettings(): Promise<InventorySettings> {
  return apiClient.get<InventorySettings>(SETTINGS);
}

/** `item.edit` only; an unchanged value answers 200 without a write. */
export function updateInventorySettings(body: { expiry_label_enabled: boolean }): Promise<InventorySettings> {
  return apiClient.patch<InventorySettings>(SETTINGS, body);
}
