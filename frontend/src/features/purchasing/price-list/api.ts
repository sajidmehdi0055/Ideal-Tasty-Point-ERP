import { apiClient, downloadCsv } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';
import { IN_FORCE_MAX_PACKS, type InForceRates, type PriceFilters, type PriceHistory, type PriceInput, type PriceList } from './types';

/** Mahir 4.4 Part B API client (docs/engineering/mahir-4.4b-price-list-contract.md 4). */
const PRICES = '/api/inventory/supplier-prices';

const filterQuery = (filters: PriceFilters) => queryString({ view: filters.view, item_id: filters.item_id, supplier_id: filters.supplier_id });

export function listPrices(filters: PriceFilters): Promise<PriceList> {
  return apiClient.get<PriceList>(`${PRICES}${filterQuery(filters)}`);
}

export function downloadPricesCsv(filters: PriceFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${PRICES}/export.csv${filterQuery(filters)}`, 'price-list.csv');
}

export function getPriceHistory(supplierId: string, packId: string): Promise<PriceHistory> {
  return apiClient.get<PriceHistory>(`${PRICES}/history${queryString({ supplier_id: supplierId, pack_variant_id: packId })}`);
}

/** The agreed rate in force today of these packs (only packs with a rate come back). */
export function getInForceRates(supplierId: string, packIds: readonly string[]): Promise<InForceRates> {
  return apiClient.get<InForceRates>(`${PRICES}/in-force${queryString({ supplier_id: supplierId, pack_variant_id: packIds.slice(0, IN_FORCE_MAX_PACKS).join(',') })}`);
}

/** Set, change or (rate null) stop a rate; one `Idempotency-Key` per write. */
export function savePrice(input: PriceInput, key: string): Promise<PriceHistory> {
  return apiClient.post<PriceHistory>(PRICES, input, { headers: { 'Idempotency-Key': key } });
}
