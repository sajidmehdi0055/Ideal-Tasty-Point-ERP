/** Mahir 6.1 (docs/engineering/mahir-6.1-stock-value-contract.md 2). */
export type StockValueStatus = 'IN_STOCK' | 'OUT' | 'MINUS' | 'IN_TRANSIT';

export interface StockValueFilters {
  search?: string | undefined;
  location_id?: string | undefined;
  category_id?: string | undefined;
  unit?: string | undefined;
  status?: StockValueStatus | 'NO_RATE' | undefined;
  as_of?: string | undefined;
}

export interface StockValueLine {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  location_id: string | null;
  location_name: string | null;
  from_location_name: string | null;
  to_location_name: string | null;
  status: StockValueStatus;
  quantity: string;
  unit_cost: string | null;
  cost_source: 'AVERAGE' | 'DEFAULT' | null;
  value: string | null;
  sold: string | null;
  transferred: string | null;
  adjusted: string | null;
  wasted: string | null;
}

export interface StockValueSummary {
  total_value: string;
  lines: number;
  valued_lines: number;
  out_lines: number;
  minus_lines: number;
  minus_value: string;
  no_rate_lines: number;
  by_location: { location_id: string | null; location_name: string | null; value: string }[];
}

export interface StockValueReport {
  as_of: string | null;
  lines: StockValueLine[];
  summary: StockValueSummary;
}

export type CostHistorySource = 'START' | 'RECEIPT' | 'PURCHASE_RETURN';

export interface CostHistoryFilters {
  search?: string | undefined;
  location_id?: string | undefined;
  source?: CostHistorySource | undefined;
  user_id?: string | undefined;
  date_from?: string | undefined;
  date_to?: string | undefined;
}

export interface CostHistoryRow {
  id: string;
  created_at: string;
  source: CostHistorySource;
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  receipt_id: string | null;
  receipt_date: string | null;
  /** Only with purchase.view. */
  gr_number?: string | null;
  return_number: string | null;
  supplier_name: string | null;
  location_id: string | null;
  location_name: string | null;
  stock_before: string | null;
  avg_before: string | null;
  quantity: string | null;
  unit_rate: string | null;
  avg_after: string;
  actor_id: string | null;
  actor_name: string | null;
}

export interface CostHistoryUser {
  id: string;
  name: string;
}
