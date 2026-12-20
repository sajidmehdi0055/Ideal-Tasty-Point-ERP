import type { Pool } from 'pg';
import { z } from 'zod';
import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, num, text, type Cell } from '../../platform/text/csv.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import {
  costHistoryExportSchema, costHistoryReportSchema, endOfKarachiDay, STOCK_REPORT_MAX_ROWS, stockValueQuerySchema,
  type CostHistoryReportRow, type StockValueLine, type StockValueReport,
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
