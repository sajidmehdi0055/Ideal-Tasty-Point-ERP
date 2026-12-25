import { apiClient, downloadCsv } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';

/** Mahir 4.5 (issuance contract 4.3): one location's stock over a range of days, base unit; `stock.view`. */
export interface DepartmentStockFilters {
  location_id: string;
  date_from: string;
  date_to: string;
}

export interface DepartmentStockRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  opening: string;
  received: string;
  sold: string;
  production_used: string;
  wastage: string;
  sent_on: string;
  adjusted: string;
  closing: string;
  /** Only with `item.cost.view` (PKQ-181): absent otherwise, never null-filled. */
  unit_cost?: string | null;
  closing_value?: string | null;
}

export interface DepartmentStockReport {
  location_id: string;
  location_name: string;
  department_name: string | null;
  date_from: string;
  date_to: string;
  rows: DepartmentStockRow[];
  /** Only with `item.cost.view`. */
  closing_value_total?: string;
}

const PATH = '/api/inventory/reports/department-stock';

export function getDepartmentStock(filters: DepartmentStockFilters): Promise<DepartmentStockReport> {
  return apiClient.get<DepartmentStockReport>(`${PATH}${queryString({ ...filters })}`);
}

export function downloadDepartmentStockCsv(filters: DepartmentStockFilters): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${PATH}/export.csv${queryString({ ...filters })}`, 'department-ka-stock.csv');
}
