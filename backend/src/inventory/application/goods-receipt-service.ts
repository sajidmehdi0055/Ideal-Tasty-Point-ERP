import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { goodsReceiptIdSchema, goodsReceiptInputSchema, goodsReceiptListQuerySchema } from '../domain/goods-receipt.js';
import { PAGE_DEFAULT_LIMIT, type Page } from '../domain/paging.js';
import type { GoodsReceiptSummary, GoodsReceiptView } from '../domain/goods-receipt.js';
import { checkBillInput } from '../domain/purchase-bill.js';
import type { GoodsReceiptRepository } from './goods-receipt-repository.js';

/**
 * Mahir 4.1 (5.5, 7.2): the lines' `cost` only for callers with item.cost.view; Mahir 4.2 (5.2, D-8): the `bill`
 * and the lines' `bill_shares` only for callers with purchase.view; Mahir 4.4 (contract 5): their `landed_amount` only
 * with item.cost.view as well (keys absent otherwise).
 */
function withVisibility(receipt: GoodsReceiptView, auth: AuthContext): GoodsReceiptView {
  const cost = hasPermission(auth, 'item.cost.view');
  const bill = hasPermission(auth, 'purchase.view');
  if (cost && bill) return receipt;
  const copy = { ...receipt };
  if (!bill) delete copy.bill;
  copy.lines = receipt.lines.map(line => {
    const visible = { ...line };
    if (!cost) delete visible.cost;
    if (!bill) delete visible.bill_shares;
    else if (!cost && visible.bill_shares) {
      visible.bill_shares = { ...visible.bill_shares };
      delete visible.bill_shares.landed_amount;
    }
    return visible;
  });
  return copy;
}

/** Mahir 4.2 (5.2): the summaries' bill figures only for purchase.view. */
function summaryVisibility(page: Page<GoodsReceiptSummary>, auth: AuthContext): Page<GoodsReceiptSummary> {
  if (hasPermission(auth, 'purchase.view')) return page;
  return {
    ...page,
    rows: page.rows.map(row => {
      const copy = { ...row };
      delete copy.gr_number;
      delete copy.bill_total;
      delete copy.payment_status;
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
    // Mahir 4.2 (D-8): a bill block needs purchase.view as well; without one the receipt gets a zero bill.
    if (input.bill !== undefined) {
      requirePermission(auth, 'purchase.view');
      checkBillInput(input.bill);
    }
    const receipt = idempotencyKey === undefined
      ? await this.repository.create(input, auth)
      : await this.repository.create(input, auth, idempotencyKey as string);
    if (!receipt) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
    return withVisibility(receipt, auth);
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'receipt.view');
    const { summary: wantSummary, ...parsed } = goodsReceiptListQuerySchema.parse(query ?? {});
    // A cursor without a limit pages with the default size.
    const page = summaryVisibility(
      await this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth), auth);
    if (!wantSummary) return { page, summary: null };
    if (!this.repository.counts) throw new Error('Receipt counts are not available in this repository');
    return { page, summary: await this.repository.counts(auth) };
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'receipt.view');
    const receipt = await this.repository.get(goodsReceiptIdSchema.parse(id), auth);
    if (!receipt) throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Goods receipt not found');
    return withVisibility(receipt, auth);
  }
}
