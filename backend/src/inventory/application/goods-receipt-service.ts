import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { goodsReceiptIdSchema, goodsReceiptInputSchema, goodsReceiptListQuerySchema } from '../domain/goods-receipt.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import type { GoodsReceiptView } from '../domain/goods-receipt.js';
import type { GoodsReceiptRepository } from './goods-receipt-repository.js';

/** Mahir 4.1 (5.5, 7.2): the lines' `cost` only for callers with item.cost.view (key absent otherwise). */
function withCostVisibility(receipt: GoodsReceiptView, auth: AuthContext): GoodsReceiptView {
  if (hasPermission(auth, 'item.cost.view')) return receipt;
  return {
    ...receipt,
    lines: receipt.lines.map(line => {
      if (!('cost' in line)) return line;
      const copy = { ...line };
      delete copy.cost;
      return copy;
    }),
  };
}

export class GoodsReceiptService {
  constructor(private readonly repository: GoodsReceiptRepository) {}

  async create(body: unknown, context: unknown, idempotencyKey?: unknown) {
    const auth = requirePermission(context, 'receipt.create');
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey))) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 1–128 letters, digits, underscores or hyphens');
    }
    const input = goodsReceiptInputSchema.parse(body);
    const receipt = idempotencyKey === undefined
      ? await this.repository.create(input, auth)
      : await this.repository.create(input, auth, idempotencyKey as string);
    if (!receipt) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
    return withCostVisibility(receipt, auth);
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'receipt.view');
    const { summary: wantSummary, ...parsed } = goodsReceiptListQuerySchema.parse(query ?? {});
    // A cursor without a limit pages with the default size.
    const page = await this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth);
    if (!wantSummary) return { page, summary: null };
    if (!this.repository.counts) throw new Error('Receipt counts are not available in this repository');
    return { page, summary: await this.repository.counts(auth) };
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'receipt.view');
    const receipt = await this.repository.get(goodsReceiptIdSchema.parse(id), auth);
    if (!receipt) throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Goods receipt not found');
    return withCostVisibility(receipt, auth);
  }
}
