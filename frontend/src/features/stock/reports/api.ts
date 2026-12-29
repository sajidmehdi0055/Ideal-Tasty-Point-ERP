import { apiClient, downloadCsv } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type { IngredientUsageFilters, IngredientUsageReport, PurchaseReport, PurchaseReportFilters, StockReport, StockReportFilters, WhereUsedFilters, WhereUsedReport } from './types';
import type { DemandSheet, DemandSheetFilters, LowStockFilters, LowStockReport } from './types';
import type { DailyVarianceFilters, DailyVarianceReport, ItemVarianceFilters, ItemVarianceReport } from './types';
import type { DailyMovementFilters, DailyMovementReport, DayMovementFilters, DayMovementReport } from './types';
import type { FoodCostFilters, FoodCostReport, FoodCostTargetChange, FoodCostTargets } from './types';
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

export function getStockReport(filters: StockReportFilters): Promise<StockReport> {
  return apiClient.get<StockReport>(`${BASE}/stock-report${queryString({ ...filters })}`);
}

export function downloadStockReportCsv(filters: StockReportFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/stock-report/export.csv${queryString({ ...filters })}`, 'stock-report.csv');
}

/** Mahir 6.4 (docs/engineering/mahir-6.4-ingredient-usage-contract.md 3). */
export function getIngredientUsage(filters: IngredientUsageFilters): Promise<IngredientUsageReport> {
  return apiClient.get<IngredientUsageReport>(`${BASE}/ingredient-usage${queryString({ ...filters })}`);
}

export function downloadIngredientUsageCsv(filters: IngredientUsageFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/ingredient-usage/export.csv${queryString({ ...filters })}`, 'ingredient-usage.csv');
}

export function getWhereUsed(filters: WhereUsedFilters): Promise<WhereUsedReport> {
  return apiClient.get<WhereUsedReport>(`${BASE}/ingredient-where-used${queryString({ ...filters })}`);
}

export function downloadWhereUsedCsv(filters: WhereUsedFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/ingredient-where-used/export.csv${queryString({ ...filters })}`, 'recipe-where-used.csv');
}

/** Mahir 6.7 (docs/engineering/mahir-6.7-purchase-reports-contract.md 2). */
export function getPurchaseReport(filters: PurchaseReportFilters): Promise<PurchaseReport> {
  return apiClient.get<PurchaseReport>(`${BASE}/purchases${queryString({ ...filters })}`);
}

export function downloadPurchaseReportCsv(filters: PurchaseReportFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/purchases/export.csv${queryString({ ...filters })}`, 'purchases.csv');
}

/** Mahir 6.3 (docs/engineering/mahir-6.3-daily-movement-contract.md 4). */
export function getDailyMovement(filters: DailyMovementFilters): Promise<DailyMovementReport> {
  return apiClient.get<DailyMovementReport>(`${BASE}/daily-movement${queryString({ ...filters })}`);
}

export function downloadDailyMovementCsv(filters: DailyMovementFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/daily-movement/export.csv${queryString({ ...filters })}`, 'daily-stock-movement.csv');
}

export function getDayMovement(filters: DayMovementFilters): Promise<DayMovementReport> {
  return apiClient.get<DayMovementReport>(`${BASE}/day-movement${queryString({ ...filters })}`);
}

export function downloadDayMovementCsv(filters: DayMovementFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/day-movement/export.csv${queryString({ ...filters })}`, 'day-stock-movement.csv');
}

/** Mahir 6.5 (docs/engineering/mahir-6.5-food-cost-contract.md 6). */
export function getFoodCost(filters: FoodCostFilters): Promise<FoodCostReport> {
  return apiClient.get<FoodCostReport>(`${BASE}/food-cost${queryString({ ...filters })}`);
}

export function downloadFoodCostCsv(filters: FoodCostFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/food-cost/export.csv${queryString({ ...filters })}`, 'food-cost.csv');
}

export function getFoodCostTargets(): Promise<FoodCostTargets> {
  return apiClient.get<FoodCostTargets>('/api/inventory/food-cost/targets');
}

export function saveFoodCostTargets(changes: FoodCostTargetChange[]): Promise<FoodCostTargets> {
  return apiClient.put<FoodCostTargets>('/api/inventory/food-cost/targets', { changes });
}

/** Mahir 6.9 (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 5). */
export function getLowStock(filters: LowStockFilters): Promise<LowStockReport> {
  return apiClient.get<LowStockReport>(`${BASE}/low-stock${queryString({ ...filters })}`);
}

export function downloadLowStockCsv(filters: LowStockFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/low-stock/export.csv${queryString({ ...filters })}`, 'low-stock.csv');
}

export function getDemandSheet(filters: DemandSheetFilters): Promise<DemandSheet> {
  return apiClient.get<DemandSheet>(`${BASE}/purchase-demand-sheet${queryString({ ...filters })}`);
}

export function downloadDemandSheetCsv(filters: DemandSheetFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/purchase-demand-sheet/export.csv${queryString({ ...filters })}`, 'purchase-demand-sheet.csv');
}

/** Mahir 6.6 (docs/engineering/mahir-6.6-daily-variance-contract.md 4). */
export function getDailyVariance(filters: DailyVarianceFilters): Promise<DailyVarianceReport> {
  return apiClient.get<DailyVarianceReport>(`${BASE}/daily-variance${queryString({ ...filters })}`);
}

export function downloadDailyVarianceCsv(filters: DailyVarianceFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/daily-variance/export.csv${queryString({ ...filters })}`, 'daily-variance.csv');
}

export function getItemVariance(filters: ItemVarianceFilters): Promise<ItemVarianceReport> {
  return apiClient.get<ItemVarianceReport>(`${BASE}/item-variance${queryString({ ...filters })}`);
}

export function downloadItemVarianceCsv(filters: ItemVarianceFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${BASE}/item-variance/export.csv${queryString({ ...filters })}`, 'item-variance.csv');
}
