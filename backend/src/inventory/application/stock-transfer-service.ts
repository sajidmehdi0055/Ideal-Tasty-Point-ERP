import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  stockTransferCancelSchema, stockTransferIdSchema, stockTransferInputSchema, stockTransferListQuerySchema, stockTransferReceiveSchema,
  type StockTransferStatusCounts, type StockTransferSummary,
} from '../domain/stock-transfer.js';
import { PAGE_DEFAULT_LIMIT, type Page } from '../domain/paging.js';
import type { StockTransferRepository } from './stock-transfer-repository.js';

const notFound = () => new AppError(404, 'TRANSFER_NOT_FOUND', 'Stock transfer not found');

export class StockTransferService {
  constructor(private readonly repository: StockTransferRepository) {}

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
    const { summary: wantSummary, ...parsed } = stockTransferListQuerySchema.parse(query ?? {});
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
