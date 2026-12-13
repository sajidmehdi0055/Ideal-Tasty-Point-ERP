import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { goodsReceiptIdSchema, goodsReceiptInputSchema, goodsReceiptListQuerySchema } from '../domain/goods-receipt.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import type { GoodsReceiptRepository } from './goods-receipt-repository.js';

export class GoodsReceiptService {
  constructor(private readonly repository: GoodsReceiptRepository) {}

  async create(body: unknown, context: unknown, idempotencyKey?: unknown) {
    const auth = requirePermission(context, 'receipt.create');
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey))) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 1–128 letters, digits, underscores or hyphens');
    }
    const input = goodsReceiptInputSchema.parse(body);
    if (input.purchaser_purchase_ids && input.purchaser_purchase_ids.length > 0 && input.purchase_order_id === undefined) {
      throw new AppError(400, 'PURCHASER_LINK_NEEDS_PO', 'Purchaser entries are linked only to a receipt against their purchase order');
    }
    const receipt = idempotencyKey === undefined
      ? await this.repository.create(input, auth)
      : await this.repository.create(input, auth, idempotencyKey as string);
    if (!receipt) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
    return receipt;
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
    return receipt;
  }
}
