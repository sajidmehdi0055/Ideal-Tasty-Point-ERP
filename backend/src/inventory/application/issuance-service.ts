import type { Pool } from 'pg';
import { AppError } from '../../errors.js';
import { hasPermission, requireAuthenticated, requirePermission } from '../../auth/context.js';
import { csvFile, CSV_EXPORT_MAX_ROWS, num, text, type Cell } from '../../platform/text/csv.js';
import {
  DEPARTMENT_STOCK_COLUMNS, departmentStockQuerySchema, karachiToday, resolveDayRange, stationCategoryDepartmentIdSchema,
  stationCategoryPutSchema, stationStockQuerySchema, type DepartmentStockReport, type DepartmentStockRow, type StationCategorySetup,
  type StationStock,
} from '../domain/issuance.js';
import { PgIssuanceRepository } from '../persistence/pg-issuance-repository.js';

/** 400 ISSUANCE_EXPORT_TOO_LARGE above CSV_EXPORT_MAX_ROWS rows (as SUPPLIER_EXPORT_TOO_LARGE): narrow the filters. */
export function refuseLargeExport(rows: number): void {
  if (rows > CSV_EXPORT_MAX_ROWS) {
    throw new AppError(400, 'ISSUANCE_EXPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows in one file; narrow the dates or filters`,
      { max_rows: CSV_EXPORT_MAX_ROWS });
  }
}

const DEPARTMENT_STOCK_CSV = ['item_code', 'item_name', 'category', 'unit', ...DEPARTMENT_STOCK_COLUMNS, 'closing'] as const;
const departmentStockCells = (row: DepartmentStockRow, withCost: boolean): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.base_uom),
  ...DEPARTMENT_STOCK_COLUMNS.map(column => num(row[column])), num(row.closing),
  ...(withCost ? [num(row.unit_cost ?? null), num(row.closing_value ?? null)] : []),
];

/**
 * Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 4.3 – 4.5): Department ka stock, Mera stock and the
 * station-categories setup. Permission first, then the query, then the read. On the shared pool of the notifications
 * module; without it (unit apps) the permission checks still answer and an allowed read fails loudly.
 */
export class IssuanceService {
  constructor(private readonly pool: Pool | undefined, private readonly now: () => Date = () => new Date()) {}

  private repository(): PgIssuanceRepository {
    if (!this.pool) throw new Error('The issuance views need the database pool of the notifications module');
    return new PgIssuanceRepository(this.pool);
  }

  /** 4.3: stock.view; Rs keys only with item.cost.view (PKQ-181), absent otherwise. */
  async departmentStock(context: unknown, rawQuery: unknown): Promise<DepartmentStockReport> {
    const auth = requirePermission(context, 'stock.view');
    const query = departmentStockQuerySchema.parse(rawQuery ?? {});
    const range = resolveDayRange(query, karachiToday(this.now()), true);
    return this.repository().departmentStock(query.location_id, range.date_from, range.date_to, hasPermission(auth, 'item.cost.view'), auth);
  }

  async departmentStockCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const report = await this.departmentStock(context, rawQuery);
    refuseLargeExport(report.rows.length);
    const withCost = report.closing_value_total !== undefined;
    const columns = withCost ? [...DEPARTMENT_STOCK_CSV, 'rate', 'closing_rs'] : DEPARTMENT_STOCK_CSV;
    return { filename: 'department-stock.csv', body: csvFile(columns, report.rows.map(row => departmentStockCells(row, withCost))) };
  }

  /** 4.4: a STATION with its department and kds.ticket.view; any other role 403 STATION_ONLY. Today, Karachi. */
  async stationStock(context: unknown, rawQuery: unknown): Promise<StationStock> {
    const caller = requireAuthenticated(context);
    if (caller.role !== 'STATION' || !caller.posDepartmentId) throw new AppError(403, 'STATION_ONLY', 'Only a department screen sees its own stock');
    const auth = requirePermission(caller, 'kds.ticket.view');
    stationStockQuerySchema.parse(rawQuery ?? {});
    return this.repository().stationStock(auth.posDepartmentId!, karachiToday(this.now()), auth);
  }

  /** 4.5 GET: pos.setup. */
  async stationCategories(context: unknown, departmentId: unknown): Promise<StationCategorySetup> {
    const auth = requirePermission(context, 'pos.setup');
    const id = stationCategoryDepartmentIdSchema.safeParse(departmentId);
    if (!id.success) throw new AppError(404, 'POS_DEPARTMENT_NOT_FOUND', 'Department not found');
    return this.repository().stationCategories(id.data, auth);
  }

  /** 4.5 PUT: pos.setup; body { version_no, category_ids }. */
  async saveStationCategories(context: unknown, departmentId: unknown, body: unknown): Promise<StationCategorySetup> {
    const auth = requirePermission(context, 'pos.setup');
    const id = stationCategoryDepartmentIdSchema.safeParse(departmentId);
    if (!id.success) throw new AppError(404, 'POS_DEPARTMENT_NOT_FOUND', 'Department not found');
    return this.repository().saveStationCategories(id.data, stationCategoryPutSchema.parse(body), auth);
  }
}
