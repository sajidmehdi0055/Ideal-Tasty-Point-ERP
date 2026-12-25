import type { Pool } from 'pg';
import { hasPermission, requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, num, text, type Cell } from '../../platform/text/csv.js';
import {
  demandSheetQuerySchema, LOW_STOCK_STATUS_ORDER, lowStockQuerySchema, NO_SUPPLIER, type DemandSheet, type DemandSheetRow, type LowStockReport,
  type LowStockRow,
} from '../domain/low-stock.js';
import type { ReorderSheetRow } from '../domain/item-levels.js';
import { STOCK_REPORT_MAX_ROWS } from '../domain/stock-reports.js';
import { PgLowStockRepository } from '../persistence/pg-low-stock-repository.js';
import type { ItemRepository } from './item-repository.js';
import { tooLarge } from './stock-report-service.js';

const lowStockHeaders = (onOrder: boolean) => ['item_code', 'item_name', 'category', 'place', 'unit', 'stock', 'alert', 'reorder', 'max',
  ...(onOrder ? ['on_order'] : []), 'needed', 'status'];
const lowStockCells = (onOrder: boolean) => (row: LowStockRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.place.name), text(row.base_uom), num(row.stock), num(row.alert_qty),
  num(row.reorder_qty), num(row.max_qty), ...(onOrder ? [num(row.on_order)] : []), num(row.suggested_qty), text(row.status),
];

const SHEET_HEADERS = ['item_code', 'item_name', 'category', 'supplier', 'supplier_active', 'unit', 'in_store', 'reorder', 'max', 'on_order', 'status',
  'needed', 'to_buy', 'packs', 'brand', 'pack', 'pack_size', 'pack_active'] as const;
const yesNo = (value: boolean | undefined) => text(value === undefined ? null : value ? 'yes' : 'no');
const sheetCells = (row: DemandSheetRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.category_name), text(row.supplier?.name), yesNo(row.supplier?.active), text(row.base_uom),
  num(row.store_stock), num(row.reorder_qty), num(row.max_qty), num(row.on_order), text(row.status), num(row.suggested_qty), num(row.buy_quantity),
  num(row.packs), text(row.pack?.brand_name), text(row.pack?.uom_name), num(row.pack?.conversion_factor), yesNo(row.pack?.active),
];

/** Named fields only (D-11): the reorder row carries the last rate, the sheet never does, for any caller. */
function sheetRow(row: ReorderSheetRow): DemandSheetRow {
  const last = row.last_purchase;
  return {
    item_id: row.item_id, item_code: row.item_code, item_name: row.item_name, base_uom: row.base_uom, category_name: row.category_name,
    store_stock: row.store_stock, reorder_qty: row.reorder_qty, max_qty: row.max_qty, on_order: row.on_order, status: row.status,
    suggested_qty: row.suggested_qty, buy_quantity: row.buy_quantity, packs: row.packs,
    supplier: last && { id: last.supplier_id, name: last.supplier_name, active: last.supplier_active },
    pack: last && {
      id: last.pack_variant_id, brand_name: last.brand_name, uom_name: last.pack_uom_name, conversion_factor: last.conversion_factor, active: last.pack_active,
    },
  };
}

/** Mahir 6.9 (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 5, 7): permission, then query, then read. */
export class LowStockService {
  constructor(
    private readonly pool: Pool | undefined, private readonly items: Pick<ItemRepository, 'reorderSheet'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** stock.view; what is on order only with po.view. A Kitchen user sees the own kitchen only. */
  async lowStock(context: unknown, rawQuery: unknown): Promise<LowStockReport> {
    const auth = requirePermission(context, 'stock.view');
    const query = lowStockQuerySchema.parse(rawQuery ?? {});
    if (!this.pool) throw new Error('The low stock report needs the database pool of the notifications module');
    const asAt = this.now().toISOString();
    const result = await new PgLowStockRepository(this.pool).lowStock(query, hasPermission(auth, 'po.view'), STOCK_REPORT_MAX_ROWS, auth);
    if (result.rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    return { as_at: asAt, ...result };
  }

  async lowStockCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const onOrder = hasPermission(requirePermission(context, 'stock.view'), 'po.view');
    const report = await this.lowStock(context, rawQuery);
    return { filename: 'low-stock.csv', body: csvFile(lowStockHeaders(onOrder), report.rows.map(lowStockCells(onOrder))) };
  }

  /** stock.view and po.view, as the Reorder list; not for a Kitchen user (it is about the stores). */
  async demandSheet(context: unknown, rawQuery: unknown): Promise<DemandSheet> {
    const auth = requirePermission(context, 'stock.view');
    requirePermission(auth, 'po.view');
    if (auth.role === 'KITCHEN') throw new AppError(403, 'FORBIDDEN', 'The purchase demand sheet is not for a Kitchen user');
    const { supplier_id: supplierId, ...filters } = demandSheetQuerySchema.parse(rawQuery ?? {});
    if (!this.items.reorderSheet) throw new Error('The purchase demand sheet is not available in this repository');
    const asAt = this.now().toISOString();
    const rows = (await this.items.reorderSheet(filters, auth)).map(sheetRow)
      .filter(row => supplierId === undefined || (supplierId === NO_SUPPLIER ? row.supplier === null : row.supplier?.id === supplierId));
    if (rows.length > STOCK_REPORT_MAX_ROWS) throw tooLarge();
    // By status; the list comes by item name and the sort keeps that order inside a status.
    const place = (row: DemandSheetRow) => LOW_STOCK_STATUS_ORDER.indexOf(row.status);
    return { as_at: asAt, rows: rows.sort((a, b) => place(a) - place(b)) };
  }

  async demandSheetCsv(context: unknown, rawQuery: unknown): Promise<{ filename: string; body: string }> {
    const sheet = await this.demandSheet(context, rawQuery);
    return { filename: 'purchase-demand-sheet.csv', body: csvFile(SHEET_HEADERS, sheet.rows.map(sheetCells)) };
  }
}
