import type { Pool } from 'pg';
import { z } from 'zod';
import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, num, text, type Cell } from '../../platform/text/csv.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import {
  costHistoryExportSchema, costHistoryReportSchema, endOfKarachiDay, STOCK_REPORT_COLUMNS, STOCK_REPORT_MAX_ROWS, stockReportQuerySchema,
  stockValueQuerySchema, dailyMovementQuerySchema, dayMovementQuerySchema, karachiDay, type CostHistoryReportRow, type DailyMovementReport,
  type DailyMovementRow, type DayMovementReport, type DayMovementRow, type StockReport, type StockReportColumn, type StockReportRow, type StockValueLine,
  type StockValueReport,
} from '../domain/stock-reports.js';
import { PgStockReportRepository } from '../persistence/pg-stock-report-repository.js';

const tooLarge = () => new AppError(400, 'STOCK_REPORT_TOO_LARGE', `At most ${STOCK_REPORT_MAX_ROWS} rows in one report; narrow the filters`, { max_rows: STOCK_REPORT_MAX_ROWS });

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
/** "2026-12-21 01:00:00" in Karachi time, the day the report goes by (the ISO instant would read as the UTC day in Excel). */
const karachiTime = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Karachi' });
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
const futureDay = (path: string, input: string) =>
  new z.ZodError([{ code: 'custom', path: [path], message: `${path} must not be in the future`, input }]);

/** "-12.50" → -1250n (paisa); the Rs columns are numeric(20,2) text. */
const paisa = (value: string) => {
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  const amount = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -amount : amount;
};
const rupees = (amount: bigint) => {
  const absolute = amount < 0n ? -amount : amount;
  return `${amount < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
};

/** Mahir 6.1 stock reports (docs/engineering/mahir-6.1-stock-value-contract.md): permission, then query, then read. */
export class StockReportService {
  constructor(private readonly pool: Pool | undefined, private readonly now: () => Date = () => new Date()) {}

  private repository(): PgStockReportRepository {
    if (!this.pool) throw new Error('The stock reports need the database pool of the notifications module');
    return new PgStockReportRepository(this.pool);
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
    const to = endOfKarachiDay(query.date_to);
    if (to.getTime() - 24 * 60 * 60 * 1000 > this.now().getTime()) {
      throw new z.ZodError([{ code: 'custom', path: ['date_to'], message: 'date_to must not be in the future', input: query.date_to }]);
    }
    const from = new Date(Date.parse(`${query.date_from}T00:00:00+05:00`));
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

  /** Mahir 6.3 item view (contract M-5, M-7): stock.view and item.cost.view, as 6.2. */
  async dailyMovement(context: unknown, rawQuery: unknown): Promise<DailyMovementReport> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'item.cost.view');
    const query = dailyMovementQuerySchema.parse(rawQuery ?? {});
    const today = karachiDay(this.now());
    if (query.date_to > today) throw futureDay('date_to', query.date_to);
    const result = await this.repository().dailyMovement(query, today, auth);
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
    const today = karachiDay(this.now());
    if (query.day > today) throw futureDay('day', query.day);
    const rows = await this.repository().dayMovement(query, STOCK_REPORT_MAX_ROWS, auth);
    if (rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    let sum = 0n;
    for (const row of rows) if (row.closing_value !== null) sum += paisa(row.closing_value);
    return {
      day: query.day, location_id: query.location_id ?? null, state: query.day === today ? 'TODAY' : 'CLOSED', rows,
      totals: { closing_value: rupees(sum), no_rate_rows: rows.filter(row => row.closing_value === null).length },
    };
  }

  async dayMovementCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.dayMovement(context, rawQuery);
    return { filename: 'day-stock-movement.csv', body: csvFile(DAY_MOVEMENT_HEADERS, report.rows.map(dayMovementCells)) };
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
