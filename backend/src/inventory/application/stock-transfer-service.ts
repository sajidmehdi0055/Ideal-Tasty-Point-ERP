import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { csvFile, CSV_EXPORT_MAX_ROWS, num, text, type Cell } from '../../platform/text/csv.js';
import { karachiToday, resolveDayRange, type TransferItemRow, type TransferPairRow } from '../domain/issuance.js';
import {
  stockTransferCancelSchema, stockTransferExportQuerySchema, stockTransferIdSchema, stockTransferInputSchema, stockTransferListQuerySchema,
  stockTransferReceiveSchema, stockTransferViewQuerySchema, type StockTransferFilters, type StockTransferStatusCounts, type StockTransferSummary,
} from '../domain/stock-transfer.js';
import { refuseLargeExport } from './issuance-service.js';
import { PAGE_DEFAULT_LIMIT, type Page } from '../domain/paging.js';
import type { StockTransferRepository } from './stock-transfer-repository.js';

const notFound = () => new AppError(404, 'TRANSFER_NOT_FOUND', 'Stock transfer not found');

/** "2026-12-21 01:00:00" in Karachi time (the business day), never the UTC instant. */
const karachiTime = (iso: string | null) => (iso === null ? null : new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Karachi' }));
const TRANSFER_CSV = ['transfer_number', 'created_at', 'from', 'to', 'status', 'demand_number', 'lines', 'sent_by', 'settled_at', 'reason'] as const;
const transferCells = (row: StockTransferSummary): Cell[] => [
  text(row.transfer_number), text(karachiTime(row.created_at)), text(row.from_location_name), text(row.to_location_name), text(row.status),
  text(row.requisition_number), num(row.line_count), text(row.created_by_name), text(karachiTime(row.settled_at)), text(row.status_reason),
];
const ITEM_CSV = ['item_code', 'item_name', 'unit', 'from', 'to', 'sent', 'received', 'in_transit', 'cancelled'] as const;
const itemCells = (row: TransferItemRow): Cell[] => [
  text(row.item_code), text(row.item_name), text(row.base_uom), text(row.from_location_name), text(row.to_location_name),
  num(row.sent_quantity), num(row.received_quantity), num(row.in_transit_quantity), num(row.cancelled_quantity),
];
const PAIR_CSV = ['from', 'to', 'transfers', 'in_transit', 'received', 'cancelled', 'in_transit_lines'] as const;
const pairCells = (row: TransferPairRow): Cell[] => [
  text(row.from_location_name), text(row.to_location_name), num(row.transfer_count), num(row.in_transit_count), num(row.received_count),
  num(row.cancelled_count), num(row.in_transit_line_count),
];

export class StockTransferService {
  constructor(private readonly repository: StockTransferRepository, private readonly now: () => Date = () => new Date()) {}

  /** Mahir 4.5 (contract 4): the days checked (400 DATE_RANGE_INVALID); the views default to today, the list stays open. */
  private filters<T extends StockTransferFilters>(query: T, defaultToday: boolean): T {
    const range = resolveDayRange(query, karachiToday(this.now()), defaultToday);
    const { date_from: _from, date_to: _to, ...rest } = query;
    void _from; void _to;
    return { ...rest, ...(range.date_from ? { date_from: range.date_from } : {}), ...(range.date_to ? { date_to: range.date_to } : {}) } as T;
  }

  private views() {
    const { byItem, byPair } = this.repository;
    if (!byItem || !byPair) throw new Error('Transfer views are not available in this repository');
    return { byItem: byItem.bind(this.repository), byPair: byPair.bind(this.repository) };
  }

  /** 4.1b: transfer.view, Kitchen scope as the list. */
  async byItem(query: unknown, context: unknown): Promise<TransferItemRow[]> {
    const auth = requirePermission(context, 'transfer.view');
    const filters = this.filters(stockTransferViewQuerySchema.parse(query ?? {}), true);
    return this.views().byItem(filters, null, auth);
  }

  /** 4.1c: transfer.view, Kitchen scope as the list. */
  async byPair(query: unknown, context: unknown): Promise<TransferPairRow[]> {
    const auth = requirePermission(context, 'transfer.view');
    const filters = this.filters(stockTransferViewQuerySchema.parse(query ?? {}), true);
    return this.views().byPair(filters, null, auth);
  }

  /** 4.1 CSV: the chosen view with the same filters and permission; more than CSV_EXPORT_MAX_ROWS rows -> 400 ISSUANCE_EXPORT_TOO_LARGE. */
  async exportCsv(query: unknown, context: unknown): Promise<{ filename: string; body: string }> {
    const auth = requirePermission(context, 'transfer.view');
    const { view = 'transfer', ...parsed } = stockTransferExportQuerySchema.parse(query ?? {});
    if (view === 'transfer') {
      const page = await this.repository.list({ ...this.filters(parsed, false), limit: CSV_EXPORT_MAX_ROWS }, auth);
      if (page.next_cursor !== null) refuseLargeExport(CSV_EXPORT_MAX_ROWS + 1);
      return { filename: 'transfers.csv', body: csvFile(TRANSFER_CSV, page.rows.map(transferCells)) };
    }
    const filters = this.filters(parsed, true);
    if (view === 'item') {
      const rows = await this.views().byItem(filters, CSV_EXPORT_MAX_ROWS, auth);
      refuseLargeExport(rows.length);
      return { filename: 'transfers-by-item.csv', body: csvFile(ITEM_CSV, rows.map(itemCells)) };
    }
    const rows = await this.views().byPair(filters, CSV_EXPORT_MAX_ROWS, auth);
    refuseLargeExport(rows.length);
    return { filename: 'transfers-by-pair.csv', body: csvFile(PAIR_CSV, rows.map(pairCells)) };
  }

  async send(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'transfer.send');
    const transfer = await this.repository.send(stockTransferInputSchema.parse(body), auth);
    if (!transfer) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
    return transfer;
  }

  async receive(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'transfer.receive');
    const transferId = stockTransferIdSchema.parse(id);
    const transfer = await this.repository.receive(transferId, stockTransferReceiveSchema.parse(body), auth);
    if (!transfer) throw notFound();
    return transfer;
  }

  async cancel(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'transfer.cancel');
    const transferId = stockTransferIdSchema.parse(id);
    const transfer = await this.repository.cancel(transferId, stockTransferCancelSchema.parse(body).reason, auth);
    if (!transfer) throw notFound();
    return transfer;
  }

  async list(query: unknown, context: unknown): Promise<{ page: Page<StockTransferSummary>; summary: StockTransferStatusCounts | null }> {
    const auth = requirePermission(context, 'transfer.view');
    const { summary: wantSummary, ...raw } = stockTransferListQuerySchema.parse(query ?? {});
    const parsed = this.filters(raw, false);
    // A cursor without a limit pages with the default size.
    const page = await this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth);
    if (!wantSummary) return { page, summary: null };
    if (!this.repository.statusCounts) throw new Error('Transfer counts are not available in this repository');
    return { page, summary: await this.repository.statusCounts(auth) };
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'transfer.view');
    const transfer = await this.repository.get(stockTransferIdSchema.parse(id), auth);
    if (!transfer) throw notFound();
    return transfer;
  }
}
