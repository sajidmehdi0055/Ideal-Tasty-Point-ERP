import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  purchaseOrderIdSchema, purchaseOrderInputSchema, purchaseOrderListQuerySchema, purchaseOrderPatchSchema, purchaseOrderReasonSchema,
  type PurchaseOrderStatusCounts, type PurchaseOrderSummary,
} from '../domain/purchase-order.js';
import type { PurchaseOrderRepository } from './purchase-order-repository.js';
import { PAGE_DEFAULT_LIMIT, type Page } from '../domain/paging.js';

const notFound = () => new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found');

export class PurchaseOrderService {
  constructor(private readonly repository: PurchaseOrderRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.manage');
    const input = purchaseOrderInputSchema.parse(body);
    // Mahir 4.4 Part C (D-8): a draft is confirmed as it is, not together with demand lines.
    if (input.repeat_draft_id !== undefined && input.lines.some(line => line.demand_line_ids !== undefined)) {
      throw new AppError(400, 'INVALID_PURCHASE_ORDER', 'A purchase order from a repeating-order draft cannot also cover demand lines',
        { reason: 'REPEAT_DRAFT_WITH_DEMAND' });
    }
    // Mahir 4.3 (5.2, PKQ-140): a PO made from demand lines needs to see demands as well.
    if (input.lines.some(line => line.demand_line_ids !== undefined)) requirePermission(auth, 'purchase.demand.view');
    const order = await this.repository.create(input, auth);
    if (!order) throw new AppError(404, 'NOT_FOUND', 'Referenced item not found');
    return order;
  }

  async update(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.manage');
    const orderId = purchaseOrderIdSchema.parse(id);
    const order = await this.repository.update(orderId, purchaseOrderPatchSchema.parse(body), auth);
    if (!order) throw notFound();
    return order;
  }

  async cancel(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.manage');
    const orderId = purchaseOrderIdSchema.parse(id);
    const order = await this.repository.cancel(orderId, purchaseOrderReasonSchema.parse(body).reason, auth);
    if (!order) throw notFound();
    return order;
  }

  async close(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.manage');
    const orderId = purchaseOrderIdSchema.parse(id);
    const order = await this.repository.close(orderId, purchaseOrderReasonSchema.parse(body).reason, auth);
    if (!order) throw notFound();
    return order;
  }

  async list(query: unknown, context: unknown): Promise<{ page: Page<PurchaseOrderSummary>; summary: PurchaseOrderStatusCounts | null }> {
    const auth = requirePermission(context, 'po.view');
    const { summary: wantSummary, ...parsed } = purchaseOrderListQuerySchema.parse(query ?? {});
    // A cursor without a limit pages with the default size.
    const page = await this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth);
    if (!wantSummary) return { page, summary: null };
    if (!this.repository.statusCounts) throw new Error('Purchase order counts are not available in this repository');
    return { page, summary: await this.repository.statusCounts(auth) };
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.view');
    const order = await this.repository.get(purchaseOrderIdSchema.parse(id), auth);
    if (!order) throw notFound();
    return order;
  }
}
