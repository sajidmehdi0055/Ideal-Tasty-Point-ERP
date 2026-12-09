import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  purchaseOrderIdSchema, purchaseOrderInputSchema, purchaseOrderListQuerySchema, purchaseOrderPatchSchema, purchaseOrderReasonSchema,
} from '../domain/purchase-order.js';
import type { PurchaseOrderRepository } from './purchase-order-repository.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';

const notFound = () => new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found');

export class PurchaseOrderService {
  constructor(private readonly repository: PurchaseOrderRepository) {}

  async create(body: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.manage');
    const order = await this.repository.create(purchaseOrderInputSchema.parse(body), auth);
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

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.view');
    const parsed = purchaseOrderListQuerySchema.parse(query ?? {});
    // A cursor without a limit pages with the default size.
    return this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth);
  }

  async get(id: unknown, context: unknown) {
    const auth = requirePermission(context, 'po.view');
    const order = await this.repository.get(purchaseOrderIdSchema.parse(id), auth);
    if (!order) throw notFound();
    return order;
  }
}
