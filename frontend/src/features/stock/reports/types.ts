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

/** Mahir 6.2 (docs/engineering/mahir-6.2-stock-report-contract.md). */
export const STOCK_REPORT_COLUMNS = ['opening', 'purchase', 'production', 'transfer_in', 'adjust_in', 'purchase_return', 'transfer_out',
  'production_used', 'sold', 'wasted', 'adjust_out', 'closing'] as const;
export type StockReportColumn = (typeof STOCK_REPORT_COLUMNS)[number];
export type ItemType = 'RAW_MATERIAL' | 'WIP_SEMI_FINISHED' | 'FINISHED_SELLING_PRODUCT' | 'DIRECT_PURCHASE_SALE';

export interface StockReportFilters {
  date_from: string;
  date_to: string;
  view?: 'ITEM' | 'LOCATION' | undefined;
  location_id?: string | undefined;
  category_id?: string | undefined;
  item_type?: ItemType | undefined;
  search?: string | undefined;
  include_idle?: 'true' | undefined;
}

export interface StockReportRow {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  location_id: string | null;
  location_name: string | null;
  quantity: Record<StockReportColumn, string>;
  in_transit: string;
  unit_cost?: string | null;
  cost_source?: 'AVERAGE' | 'DEFAULT' | null;
  value?: Record<StockReportColumn, string> | null;
}

export interface StockReport {
  date_from: string;
  date_to: string;
  view: 'ITEM' | 'LOCATION';
  rows: StockReportRow[];
  totals?: { value: Record<StockReportColumn, string>; no_rate_rows: number };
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

/** Mahir 6.4 Ingredient usage (docs/engineering/mahir-6.4-ingredient-usage-contract.md 3). */
export interface IngredientUsageFilters {
  date_from: string;
  date_to: string;
  location_id?: string | undefined;
  category_id?: string | undefined;
  search?: string | undefined;
  only_short?: 'true' | undefined;
  with_dishes?: 'true' | undefined;
}

export interface IngredientUsageDish {
  target_kind: 'SIZE' | 'ADDON' | 'PRODUCTION';
  target_id: string | null;
  item_name: string | null;
  size_name: string | null;
  order_types: string[] | null;
  sold: string | null;
  per_unit: string | null;
  used: string;
  used_value: string | null;
}

export interface IngredientUsageRow {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  came_in: string;
  used: string;
  used_production: string;
  wasted: string;
  count_diff: string;
  count_part: string;
  balance: string;
  unit_cost: string | null;
  cost_source: 'AVERAGE' | 'DEFAULT' | null;
  used_value: string | null;
  balance_value: string | null;
  dishes?: IngredientUsageDish[];
}

export interface IngredientUsageReport {
  date_from: string;
  date_to: string;
  location_id: string | null;
  rows: IngredientUsageRow[];
  totals: { used_value: string; balance_value: string; rows: number; no_rate_rows: number };
  no_recipe_dishes: number;
}

/** Mahir 6.4 Recipe mein kahan. */
export interface WhereUsedFilters {
  item_id: string;
  date_from: string;
  date_to: string;
  department_id?: string | undefined;
}

export interface WhereUsedRow {
  kind: 'SIZE' | 'ADDON' | 'BATCH';
  target_id: string;
  item_name: string;
  size_name: string | null;
  department_name: string | null;
  active: boolean;
  version_no: number;
  per_unit: string;
  order_types: string[] | null;
  output_quantity: string | null;
  output_uom: string | null;
  sold: number | null;
}

export interface WhereUsedReport {
  date_from: string;
  date_to: string;
  item: { id: string; code: string; name: string; base_uom: string };
  rows: WhereUsedRow[];
}

/** Mahir 6.7 Purchase reports (docs/engineering/mahir-6.7-purchase-reports-contract.md 2). Rs with 2 decimals, quantities and rates with 6. */
export type PurchaseReportView = 'ITEM' | 'SUPPLIER' | 'DATE';

export interface PurchaseReportFilters {
  date_from: string;
  date_to: string;
  view?: PurchaseReportView | undefined;
  supplier_id?: string | undefined;
  location_id?: string | undefined;
  category_id?: string | undefined;
  search?: string | undefined;
}

export interface PurchaseItemRow {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  bought_quantity: string;
  returned_quantity: string;
  bought_value: string;
  returned_value: string;
  net_value: string;
  average_rate: string | null;
  lowest_rate: string | null;
  highest_rate: string | null;
  receipts: number;
  suppliers: number;
}

export interface PurchaseSupplierItem {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  bought_quantity: string;
  average_rate: string | null;
  bought_value: string;
  returned_value: string;
}

export interface PurchaseSupplierRow {
  supplier_id: string;
  supplier_name: string;
  bought_value: string;
  returned_value: string;
  net_value: string;
  items: PurchaseSupplierItem[];
}

export interface PurchaseDayFigures {
  receipts: number;
  unbilled_receipts: number;
  items_value: string;
  discount: string;
  tax: string;
  charges: string;
  bill_total: string;
  returned_value: string;
  net_value: string;
}

export interface PurchaseDayRow extends PurchaseDayFigures {
  day: string;
}

export interface PurchaseTotals {
  bought_value: string;
  returned_value: string;
  net_value: string;
  receipts: number;
  suppliers: number;
  returns: number;
}

export type PurchaseReport = { date_from: string; date_to: string } & (
  | { view: 'ITEM'; rows: PurchaseItemRow[]; totals: PurchaseTotals }
  | { view: 'SUPPLIER'; rows: PurchaseSupplierRow[]; totals: PurchaseTotals }
  | { view: 'DATE'; rows: PurchaseDayRow[]; totals: PurchaseDayFigures & { returns: number } }
);

/** Mahir 6.3 (docs/engineering/mahir-6.3-daily-movement-contract.md 4). */
export type DailyMovementGroup = 'DAY' | 'WEEK' | 'MONTH';
export type DayState = 'CLOSED' | 'TODAY';

export interface DailyMovementFilters {
  item_id: string;
  location_id?: string | undefined;
  date_from: string;
  date_to: string;
  group?: DailyMovementGroup | undefined;
}

export interface DailyMovementRow {
  period_start: string;
  period_end: string;
  state: DayState;
  quantity: Record<StockReportColumn, string>;
  unit_cost: string | null;
  cost_source: 'AVERAGE' | 'DEFAULT' | null;
  closing_value: string | null;
}

export interface DailyMovementReport {
  item: { id: string; item_code: string; item_name: string; base_uom: string };
  location_id: string | null;
  date_from: string;
  date_to: string;
  group: DailyMovementGroup;
  rows: DailyMovementRow[];
}

export interface DayMovementFilters {
  day: string;
  location_id?: string | undefined;
  category_id?: string | undefined;
  search?: string | undefined;
}

export interface DayMovementRow {
  item_id: string;
  item_code: string;
  item_name: string;
  category_name: string | null;
  base_uom: string;
  quantity: Record<StockReportColumn, string>;
  unit_cost: string | null;
  cost_source: 'AVERAGE' | 'DEFAULT' | null;
  closing_value: string | null;
}

export interface DayMovementReport {
  day: string;
  location_id: string | null;
  state: DayState;
  rows: DayMovementRow[];
  totals: { closing_value: string; no_rate_rows: number };
}

/** Mahir 6.5 Food cost (docs/engineering/mahir-6.5-food-cost-contract.md 6). Rs, rates and % are text from the server. */
export type FoodCostPriceType = 'DINE_IN' | 'DELIVERY' | 'TAKEAWAY';
export type FoodCostState = 'NO_RECIPE' | 'NO_RATE' | 'NO_PRICE' | 'NO_TARGET' | 'ABOVE' | 'OK';

export interface FoodCostFilters {
  price_type: FoodCostPriceType;
  department_id?: string | undefined;
  category_id?: string | undefined;
  search?: string | undefined;
  show?: 'ABOVE' | 'NO_RECIPE' | undefined;
  with_ingredients?: 'true' | undefined;
}

export interface FoodCostIngredient {
  item_id: string;
  item_name: string;
  base_uom: string;
  is_batch: boolean;
  quantity: string;
  rate: string | null;
  rate_source: 'BATCH_RECIPE' | 'AVERAGE' | 'DEFAULT' | null;
  line_cost: string | null;
  /** Only with purchase.view; `last_is_fallback`: never purchased, today's rate used. */
  last_rate?: string | null;
  last_line_cost?: string | null;
  last_is_fallback?: boolean;
}

export interface FoodCostRow {
  menu_item_size_id: string;
  item_code: string | null;
  item_name: string;
  size_name: string;
  /** No other size of this dish is on the menu (the server looks at the whole menu, not at the filtered rows). */
  only_size: boolean;
  category_name: string | null;
  department_id: string;
  department_name: string;
  price: string;
  /** Mahir 11.3: the price without the tax inside it, what the % and the margin are of; `price` stays the menu price. */
  price_before_tax?: string;
  recipe_cost: string | null;
  food_cost_pct: string | null;
  target_pct: string | null;
  margin: string | null;
  state: FoodCostState;
  lines_without_rate: number;
  /** Only with purchase.view. */
  last_cost?: string | null;
  ingredients?: FoodCostIngredient[];
}

export interface FoodCostReport {
  price_type: FoodCostPriceType;
  rows: FoodCostRow[];
  summary: { items: number; average_pct: string | null; averaged: number; above: number; no_recipe: number; no_rate: number };
}

export interface FoodCostTargetRow {
  department_id: string;
  department_name: string;
  target_pct: string | null;
  items: number;
}

export interface FoodCostTargets {
  can_edit: boolean;
  rows: FoodCostTargetRow[];
}

export interface FoodCostTargetChange {
  department_id: string;
  target_pct: string | null;
  expected_pct: string | null;
}

/** Mahir 6.9 Low stock and Purchase demand sheet (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 5). Quantities in the base unit. */
export type LowStockShow = 'NEEDED' | 'OUT' | 'LOW' | 'NO_LEVELS';
export type LowStockStatus = 'OUT' | 'LOW' | 'REORDER' | 'OK' | 'NO_LEVELS';

export interface LowStockFilters {
  /** 'STORES' or a kitchen's id. */
  place?: string | undefined;
  show?: LowStockShow | undefined;
  category_id?: string | undefined;
  search?: string | undefined;
}

export interface LowStockRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  place: { id: string; name: string };
  stock: string;
  alert_qty: string | null;
  reorder_qty: string | null;
  max_qty: string | null;
  /** Only with po.view (absent otherwise); null for a kitchen. */
  on_order?: string | null;
  suggested_qty: string | null;
  status: LowStockStatus;
}

export interface LowStockReport {
  as_at: string;
  places: { id: string; name: string }[];
  counts: { out: number; low: number; reorder: number; no_levels: number };
  rows: LowStockRow[];
}

export interface DemandSheetFilters {
  /** A supplier's id, or 'NONE' = never bought before. */
  supplier_id?: string | undefined;
  category_id?: string | undefined;
  search?: string | undefined;
}

export interface DemandSheetRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  store_stock: string;
  reorder_qty: string | null;
  max_qty: string | null;
  on_order: string;
  status: LowStockStatus;
  suggested_qty: string | null;
  /** Whole packs × pack size when there is an active pack, else the suggested quantity; null = written by hand. */
  buy_quantity: string | null;
  packs: string | null;
  supplier: { id: string; name: string; active: boolean } | null;
  pack: { id: string; brand_name: string; uom_name: string; conversion_factor: string; active: boolean } | null;
}

export interface DemandSheet {
  as_at: string;
  rows: DemandSheetRow[];
}

/** Mahir 6.6 Daily variance (docs/engineering/mahir-6.6-daily-variance-contract.md 4). Quantities in the base unit. */
export type VarianceKind = 'DAILY' | 'SURPRISE';
export type VarianceShow = 'DIFFERENCE' | 'SHORT' | 'OVER' | 'NOT_COUNTED';

export interface DailyVarianceFilters {
  day: string;
  location_id?: string | undefined;
  /** Absent = both kinds, and counts from before 4.7. */
  count_type?: VarianceKind | undefined;
  category_id?: string | undefined;
  search?: string | undefined;
  show?: VarianceShow | undefined;
}

export interface VarianceRow {
  status: 'COUNTED' | 'NOT_COUNTED';
  day: string;
  item: { id: string; item_code: string; item_name: string; base_uom: string; category_name: string | null };
  place: { id: string; name: string };
  count: { id: string; number: string; type: VarianceKind | null; status: 'SUBMITTED' | 'FINALISED' } | null;
  counted_at: string | null;
  last_counted_at: string | null;
  last_day: string | null;
  /** No count before: `opening` is the system stock at the start of the day. */
  first_count: boolean;
  opening: string;
  came_in: string;
  went_out: string;
  wasted: string;
  recipe: string;
  book: string;
  counted: string | null;
  used: string | null;
  difference: string | null;
  difference_pct: string | null;
  difference_value: string | null;
  reason: string | null;
  /** A count waiting for approval: Rs at today's cost. */
  estimated: boolean;
}

/** Rs of the rows shown; short_value is zero or negative. */
export interface VarianceTotals {
  short_value: string;
  over_value: string;
  net_value: string;
  short_rows: number;
  over_rows: number;
  no_cost_rows: number;
  estimated_included: boolean;
}

export interface DailyVarianceReport {
  as_at: string;
  day: string;
  location_id: string | null;
  rows: VarianceRow[];
  totals: VarianceTotals;
  not_counted: number;
}

export interface ItemVarianceFilters {
  item_id: string;
  location_id: string;
  date_from: string;
  date_to: string;
  count_type?: VarianceKind | undefined;
}

export interface ItemVarianceReport {
  as_at: string;
  date_from: string;
  date_to: string;
  item: VarianceRow['item'];
  place: VarianceRow['place'];
  rows: VarianceRow[];
  totals: VarianceTotals & {
    came_in: string;
    went_out: string;
    wasted: string;
    recipe: string;
    used: string;
    difference: string;
    difference_pct: string | null;
    /** null when a count between the rows is left out. */
    opening: string | null;
    counted: string | null;
  };
  left_out: number;
}
