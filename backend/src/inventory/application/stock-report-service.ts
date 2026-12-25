import type { Pool } from 'pg';
import { z } from 'zod';
import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, karachiDateTime, num, text, type Cell } from '../../platform/text/csv.js';
import { karachiToday } from '../../platform/text/karachi-date.js';
import { money, signedPaisa } from '../../platform/text/money.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import {
  costHistoryExportSchema, costHistoryReportSchema, endOfKarachiDay, ingredientUsageQuerySchema, ingredientWhereUsedQuerySchema,
  purchaseReportQuerySchema, STOCK_REPORT_COLUMNS, STOCK_REPORT_MAX_ROWS, stockReportQuerySchema, stockValueQuerySchema, type CostHistoryReportRow,
  type IngredientUsageDish, type IngredientUsageReport, type IngredientUsageRow, type IngredientWhereUsed, type IngredientWhereUsedRow,
  type PurchaseDayRow, type PurchaseItemRow, type PurchaseReport, type PurchaseSupplierRow,
  type StockReport, type StockReportColumn, type StockReportRow, type StockValueLine, type StockValueReport,
} from '../domain/stock-reports.js';
import {
  dailyMovementQuerySchema, dayMovementQuerySchema, type DailyMovementReport, type DailyMovementRow, type DayMovementReport, type DayMovementRow,
} from '../domain/stock-reports.js';
import { PgStockReportRepository } from '../persistence/pg-stock-report-repository.js';
import { requireBillView } from './purchase-bill-service.js';

/** More rows than one report shows (never a cut list); also the food cost report (6.5). */
export const tooLarge = () => new AppError(400, 'STOCK_REPORT_TOO_LARGE', `At most ${STOCK_REPORT_MAX_ROWS} rows in one report; narrow the filters`, { max_rows: STOCK_REPORT_MAX_ROWS });

const STOCK_VALUE_COLUMNS = ['item_code', 'item_name', 'category', 'location', 'status', 'quantity', 'unit', 'rate', 'rate_source', 'value',
  'sold', 'transferred', 'adjusted', 'wasted'] as const;
const stockValueCells = (line: StockValueLine): Cell[] => [
  text(line.item_code), text(line.item_name), text(line.category_name),
  text(line.status === 'IN_TRANSIT' ? `${line.from_location_name} -> ${line.to_location_name}` : line.location_name), text(line.status),
  num(line.quantity), text(line.base_uom), num(line.unit_cost), text(line.cost_source), num(line.value),
  num(line.sold), num(line.transferred), num(line.adjusted), num(line.wasted),
];

const COST_HISTORY_COLUMNS = ['time', 'source', 'item_code', 'item_name', 'unit', 'receipt_date', 'gr_number', 'return_number', 'supplier', 'location',
  'stock_before', 'average_before', 'quantity', 'rate', 'average_after', 'user'] as const;
/** "2026-12-21 01:00:00" in Karachi time, the day the report goes by (the shared helper of platform/text/csv.ts). */
const karachiTime = karachiDateTime;
const costHistoryCells = (row: CostHistoryReportRow): Cell[] => [
  text(karachiTime(row.created_at)), text(row.source), text(row.item_code), text(row.item_name), text(row.base_uom), text(row.receipt_date), text(row.gr_number),
  text(row.return_number), text(row.supplier_name), text(row.location_name), num(row.stock_before), num(row.avg_before), num(row.quantity),
  num(row.unit_rate), num(row.avg_after), text(row.actor_name),
];

const REPORT_HEADERS = ['item_code', 'item_name', 'category', 'location', 'unit', ...STOCK_REPORT_COLUMNS, 'in_transit', 'rate', 'rate_source',
  ...STOCK_REPORT_COLUMNS.map(column => `${column}_rs`)];
const reportCells = (row: StockReportRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.location_name), text(row.base_uom),
  ...STOCK_REPORT_COLUMNS.map(column => num(row.quantity[column])), num(row.in_transit), num(row.unit_cost ?? null), text(row.cost_source ?? null),
  ...STOCK_REPORT_COLUMNS.map(column => num(row.value?.[column] ?? null)),
];

/** Mahir 6.4: one line per ingredient and, with dishes, one per dish row under it (column "dish"). */
const USAGE_HEADERS = ['item_code', 'item_name', 'category', 'unit', 'dish', 'order_types', 'sold', 'per_unit', 'came_in', 'used', 'used_production',
  'wasted', 'count_diff', 'count_part', 'balance', 'rate', 'rate_source', 'used_rs', 'balance_rs'] as const;
/** The dish name as on the screen: "Pizza · Large", an add-on "Toppings · Extra cheese", the production row "Batch banane mein". */
export const dishName = (dish: Pick<IngredientUsageDish, 'target_kind' | 'item_name' | 'size_name'>) =>
  (dish.target_kind === 'PRODUCTION' ? 'Batch banane mein' : [dish.item_name, dish.size_name].filter(Boolean).join(' · '));
const usageCells = (row: IngredientUsageRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.base_uom), text(null), text(null), num(null), num(null),
  num(row.came_in), num(row.used), num(row.used_production), num(row.wasted), num(row.count_diff), num(row.count_part), num(row.balance),
  num(row.unit_cost), text(row.cost_source), num(row.used_value), num(row.balance_value),
];
const dishCells = (row: IngredientUsageRow, dish: IngredientUsageDish): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.base_uom), text(dishName(dish)), text(dish.order_types?.join(' ') ?? null),
  num(dish.sold), num(dish.per_unit), num(null), num(dish.used), num(null), num(null), num(null), num(null), num(null), num(null), text(null),
  num(dish.used_value), num(null),
];
const WHERE_USED_HEADERS = ['kind', 'item_name', 'size_name', 'department', 'active', 'version_no', 'per_unit', 'unit', 'order_types', 'batch_output', 'sold'] as const;
const whereUsedCells = (unit: string) => (row: IngredientWhereUsedRow): Cell[] => [
  text(row.kind), text(row.item_name), text(row.size_name), text(row.department_name), text(row.active ? 'yes' : 'no'), num(row.version_no),
  num(row.per_unit), text(unit), text(row.order_types?.join(' ') ?? null),
  text(row.output_quantity === null ? null : `${row.output_quantity} ${row.output_uom ?? ''}`.trim()), num(row.sold),
];

/** Mahir 6.3 (contract 4): CSV = JSON, every column (adjust in and out separately). */
const DAILY_MOVEMENT_HEADERS = ['period_start', 'period_end', 'state', 'item_code', 'item_name', 'unit', ...STOCK_REPORT_COLUMNS, 'rate', 'rate_source',
  'closing_rs'];
const dailyMovementCells = (report: DailyMovementReport) => (row: DailyMovementRow): Cell[] => [
  text(row.period_start), text(row.period_end), text(row.state), text(report.item.item_code), text(report.item.item_name), text(report.item.base_uom),
  ...STOCK_REPORT_COLUMNS.map(column => num(row.quantity[column])), num(row.unit_cost), text(row.cost_source), num(row.closing_value),
];
const DAY_MOVEMENT_HEADERS = ['item_code', 'item_name', 'category', 'unit', ...STOCK_REPORT_COLUMNS, 'rate', 'rate_source', 'closing_rs'];
const dayMovementCells = (row: DayMovementRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.base_uom), ...STOCK_REPORT_COLUMNS.map(column => num(row.quantity[column])),
  num(row.unit_cost), text(row.cost_source), num(row.closing_value),
];

/** Mahir 6.7 CSV, one layout per view (numbers as in the JSON answer). */
const PURCHASE_ITEM_HEADERS = ['item_code', 'item_name', 'category', 'unit', 'bought', 'returned', 'bought_rs', 'returned_rs', 'net_rs', 'average_rate',
  'lowest_rate', 'highest_rate', 'receipts', 'suppliers'] as const;
const purchaseItemCells = (row: PurchaseItemRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.base_uom), num(row.bought_quantity), num(row.returned_quantity),
  num(row.bought_value), num(row.returned_value), num(row.net_value), num(row.average_rate), num(row.lowest_rate), num(row.highest_rate),
  num(row.receipts), num(row.suppliers),
];
const PURCHASE_SUPPLIER_HEADERS = ['supplier', 'item_code', 'item_name', 'unit', 'bought', 'average_rate', 'bought_rs', 'returned_rs'] as const;
const purchaseSupplierCells = (row: PurchaseSupplierRow): Cell[][] => row.items.map(item => [
  text(row.supplier_name), text(item.item_code), text(item.item_name), text(item.base_uom), num(item.bought_quantity), num(item.average_rate),
  num(item.bought_value), num(item.returned_value),
]);
const PURCHASE_DAY_HEADERS = ['day', 'receipts', 'unbilled_receipts', 'items_rs', 'discount', 'tax', 'charges', 'bill_total', 'returns_rs', 'net_rs'] as const;
const purchaseDayCells = (row: PurchaseDayRow): Cell[] => [
  text(row.day), num(row.receipts), num(row.unbilled_receipts), num(row.items_value), num(row.discount), num(row.tax), num(row.charges),
  num(row.bill_total), num(row.returned_value), num(row.net_value),
];

/** "-12.50" → -1250n (paisa) and back; the Rs columns are numeric(20,2) text (platform/text/money). */
const paisa = signedPaisa;
const rupees = money;

/** Mahir 6.1 stock reports (docs/engineering/mahir-6.1-stock-value-contract.md): permission, then query, then read. */
export class StockReportService {
  constructor(private readonly pool: Pool | undefined, private readonly now: () => Date = () => new Date()) {}

  private repository(): PgStockReportRepository {
    if (!this.pool) throw new Error('The stock reports need the database pool of the notifications module');
    return new PgStockReportRepository(this.pool);
  }

  /** 6.2 D-1 / 6.4 U-1 / 6.3 M-5, M-6: the borders of a range of calendar days (Asia/Karachi); date_to (`field`) not after today. */
  private days(query: { date_from: string; date_to: string }, field = 'date_to'): { from: Date; to: Date } {
    const to = endOfKarachiDay(query.date_to);
    if (to.getTime() - 24 * 60 * 60 * 1000 > this.now().getTime()) {
      throw new z.ZodError([{ code: 'custom', path: [field], message: `${field} must not be in the future`, input: query.date_to }]);
    }
    return { from: new Date(Date.parse(`${query.date_from}T00:00:00+05:00`)), to };
  }

  async stockValue(context: unknown, rawQuery: unknown): Promise<StockValueReport> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'item.cost.view');
    const query = stockValueQuerySchema.parse(rawQuery ?? {});
    const before = query.as_of === undefined ? null : endOfKarachiDay(query.as_of);
    const now = this.now();
    if (before !== null && before.getTime() - 24 * 60 * 60 * 1000 > now.getTime()) {
      throw new z.ZodError([{ code: 'custom', path: ['as_of'], message: 'as_of must not be in the future', input: query.as_of }]);
    }
    // Today's end is still to come: the same as now.
    const result = await this.repository().stockValue(query, before !== null && before > now ? null : before, STOCK_REPORT_MAX_ROWS, auth);
    if (result.lines.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    return { as_of: query.as_of ?? null, ...result };
  }

  async stockValueCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.stockValue(context, rawQuery);
    return { filename: 'stock-value.csv', body: csvFile(STOCK_VALUE_COLUMNS, report.lines.map(stockValueCells)) };
  }

  /** Mahir 6.2 Stock report (contract D-1..D-6): stock.view and item.cost.view, as Stock value. */
  async stockReport(context: unknown, rawQuery: unknown): Promise<StockReport> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'item.cost.view');
    const query = stockReportQuerySchema.parse(rawQuery ?? {});
    const { from, to } = this.days(query);
    const rows = await this.repository().stockReport(query, from, to, true, STOCK_REPORT_MAX_ROWS, auth);
    if (rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    const sums = new Map<StockReportColumn, bigint>(STOCK_REPORT_COLUMNS.map(column => [column, 0n]));
    for (const row of rows) for (const column of STOCK_REPORT_COLUMNS) if (row.value) sums.set(column, sums.get(column)! + paisa(row.value[column]));
    return {
      date_from: query.date_from, date_to: query.date_to, view: query.view ?? 'ITEM', rows,
      totals: {
        value: Object.fromEntries(STOCK_REPORT_COLUMNS.map(column => [column, rupees(sums.get(column)!)])) as Record<StockReportColumn, string>,
        no_rate_rows: rows.filter(row => !row.value).length,
      },
    };
  }

  async stockReportCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.stockReport(context, rawQuery);
    return { filename: 'stock-report.csv', body: csvFile(REPORT_HEADERS, report.rows.map(reportCells)) };
  }

  /** Mahir 6.4 Ingredient usage (contract U-1..U-7, U-9): stock.view and item.cost.view, as 6.1 / 6.2. */
  async ingredientUsage(context: unknown, rawQuery: unknown): Promise<IngredientUsageReport> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'item.cost.view');
    const query = ingredientUsageQuerySchema.parse(rawQuery ?? {});
    const { from, to } = this.days(query);
    const { rows, noRecipe } = await this.repository().ingredientUsage(query, from, to, STOCK_REPORT_MAX_ROWS, auth);
    if (rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    const priced = rows.filter(row => row.used_value !== null);
    return {
      date_from: query.date_from, date_to: query.date_to, location_id: query.location_id ?? null, rows,
      totals: {
        used_value: rupees(priced.reduce((sum, row) => sum + paisa(row.used_value!), 0n)),
        balance_value: rupees(priced.reduce((sum, row) => sum + paisa(row.balance_value!), 0n)),
        rows: rows.length, no_rate_rows: rows.length - priced.length,
      },
      no_recipe_dishes: noRecipe,
    };
  }

  async ingredientUsageCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.ingredientUsage(context, rawQuery);
    const lines = report.rows.flatMap(row => [usageCells(row), ...(row.dishes ?? []).map(dish => dishCells(row, dish))]);
    return { filename: 'ingredient-usage.csv', body: csvFile(USAGE_HEADERS, lines) };
  }

  /** Mahir 6.4 Recipe mein kahan (U-8, U-9): recipe.view, as the Recipe screens [Q-5]; sold counts within the caller's locations. */
  async ingredientWhereUsed(context: unknown, rawQuery: unknown): Promise<IngredientWhereUsed> {
    const auth = requirePermission(context, 'recipe.view');
    const query = ingredientWhereUsedQuerySchema.parse(rawQuery ?? {});
    const { from, to } = this.days(query);
    return { date_from: query.date_from, date_to: query.date_to, ...(await this.repository().whereUsed(query, from, to, auth)) };
  }

  async ingredientWhereUsedCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.ingredientWhereUsed(context, rawQuery);
    return { filename: 'recipe-where-used.csv', body: csvFile(WHERE_USED_HEADERS, report.rows.map(whereUsedCells(report.item.base_uom))) };
  }

  /** Mahir 6.3 item view (contract M-5, M-7): stock.view and item.cost.view, as 6.2. */
  async dailyMovement(context: unknown, rawQuery: unknown): Promise<DailyMovementReport> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'item.cost.view');
    const query = dailyMovementQuerySchema.parse(rawQuery ?? {});
    const { from, to } = this.days(query);
    const result = await this.repository().dailyMovement(query, from, to, karachiToday(this.now()), auth);
    return { item: result.item, location_id: query.location_id ?? null, date_from: query.date_from, date_to: query.date_to, group: query.group ?? 'DAY', rows: result.rows };
  }

  async dailyMovementCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.dailyMovement(context, rawQuery);
    return { filename: 'daily-stock-movement.csv', body: csvFile(DAILY_MOVEMENT_HEADERS, report.rows.map(dailyMovementCells(report))) };
  }

  /** Mahir 6.3 day view (contract M-6, M-7). */
  async dayMovement(context: unknown, rawQuery: unknown): Promise<DayMovementReport> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'item.cost.view');
    const query = dayMovementQuerySchema.parse(rawQuery ?? {});
    const { from, to } = this.days({ date_from: query.day, date_to: query.day }, 'day');
    const rows = await this.repository().dayMovement(query, from, to, STOCK_REPORT_MAX_ROWS, auth);
    if (rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    const priced = rows.filter(row => row.closing_value !== null);
    return {
      day: query.day, location_id: query.location_id ?? null, state: query.day === karachiToday(this.now()) ? 'TODAY' : 'CLOSED', rows,
      totals: { closing_value: rupees(priced.reduce((sum, row) => sum + paisa(row.closing_value!), 0n)), no_rate_rows: rows.length - priced.length },
    };
  }

  async dayMovementCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.dayMovement(context, rawQuery);
    return { filename: 'day-stock-movement.csv', body: csvFile(DAY_MOVEMENT_HEADERS, report.rows.map(dayMovementCells)) };
  }

  /** Mahir 6.7 Purchase reports (contract D-1..D-7): receipt.view and purchase.view, as the Purchase bills list. */
  async purchaseReport(context: unknown, rawQuery: unknown): Promise<PurchaseReport> {
    const auth = requireBillView(context);
    const query = purchaseReportQuerySchema.parse(rawQuery ?? {});
    this.days(query); // D-1: date_to not after today (the instants are not needed: receipts and returns go by their dates).
    const range = { date_from: query.date_from, date_to: query.date_to };
    const repository = this.repository();
    switch (query.view ?? 'ITEM') {
      case 'ITEM': {
        const result = await repository.purchaseByItem(query, STOCK_REPORT_MAX_ROWS, auth);
        if (result.rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
        return { ...range, view: 'ITEM', ...result };
      }
      case 'SUPPLIER': {
        const result = await repository.purchaseBySupplier(query, STOCK_REPORT_MAX_ROWS, auth);
        if (result.rows.reduce((lines, row) => lines + row.items.length, 0) > STOCK_REPORT_MAX_ROWS) throw tooLarge();
        return { ...range, view: 'SUPPLIER', ...result };
      }
      case 'DATE':
        // At most 366 days, so never above the row limit.
        return { ...range, view: 'DATE', ...await repository.purchaseByDay(query, auth) };
    }
  }

  async purchaseReportCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.purchaseReport(context, rawQuery);
    switch (report.view) {
      case 'ITEM': return { filename: 'purchases-by-item.csv', body: csvFile(PURCHASE_ITEM_HEADERS, report.rows.map(purchaseItemCells)) };
      case 'SUPPLIER': return { filename: 'purchases-by-supplier.csv', body: csvFile(PURCHASE_SUPPLIER_HEADERS, report.rows.flatMap(purchaseSupplierCells)) };
      case 'DATE': return { filename: 'purchases-by-day.csv', body: csvFile(PURCHASE_DAY_HEADERS, report.rows.map(purchaseDayCells)) };
    }
  }

  private costAuth(context: unknown): { auth: AuthContext; withGrNumber: boolean } {
    const auth = requirePermission(context, 'item.cost.view');
    return { auth, withGrNumber: hasPermission(auth, 'purchase.view') };
  }

  async costHistory(context: unknown, rawQuery: unknown) {
    const { auth, withGrNumber } = this.costAuth(context);
    const { cursor, limit, ...filters } = costHistoryReportSchema.parse(rawQuery ?? {});
    return this.repository().costHistory(filters, cursor ?? null, limit ?? PAGE_DEFAULT_LIMIT, withGrNumber, auth);
  }

  async costHistoryCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const { auth, withGrNumber } = this.costAuth(context);
    const page = await this.repository().costHistory(costHistoryExportSchema.parse(rawQuery ?? {}), null, STOCK_REPORT_MAX_ROWS, withGrNumber, auth);
    if (page.next_cursor !== null) throw tooLarge();
    return { filename: 'average-cost-history.csv', body: csvFile(COST_HISTORY_COLUMNS, page.rows.map(costHistoryCells)) };
  }

  async costHistoryUsers(context: unknown, rawQuery: unknown) {
    const { auth } = this.costAuth(context);
    z.object({}).strict().parse(rawQuery ?? {});
    return this.repository().costHistoryUsers(auth);
  }
}
