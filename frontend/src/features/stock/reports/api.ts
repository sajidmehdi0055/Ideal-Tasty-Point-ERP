import { apiClient, downloadCsv } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type { CostHistoryFilters, CostHistoryRow, CostHistoryUser, StockValueFilters, StockValueReport } from './types';

/** Mahir 6.1 API client (docs/engineering/mahir-6.1-stock-value-contract.md 2): reads only. */
const BASE = '/api/inventory/reports';

export function getStockValue(filters: StockValueFilters): Promise<StockValueReport> {
  return apiClient.get<StockValueReport>(`${BASE}/stock-value${queryString({ ...filters })}`);
}

export function downloadStockValueCsv(filters: StockValueFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/stock-value/export.csv${queryString({ ...filters })}`, 'stock-value.csv');
}

export function listCostHistory(filters: CostHistoryFilters, page: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<CostHistoryRow>> {
  return getPage<CostHistoryRow>(`${BASE}/cost-history${queryString({ ...filters, limit: page.limit, cursor: page.cursor })}`);
}

export function downloadCostHistoryCsv(filters: CostHistoryFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/cost-history/export.csv${queryString({ ...filters })}`, 'average-cost-history.csv');
}

export function listCostHistoryUsers(): Promise<CostHistoryUser[]> {
  return apiClient.get<CostHistoryUser[]>(`${BASE}/cost-history/users`);
}
