import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idSchema, shopsQuerySchema } from '../domain/schemas.js';
import type { PgPurchaserRepository } from '../persistence/pg-purchaser-repository.js';

const poNotFound = () => new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found');

/** PUR-1 service: permission first (403), then the request shape (400), then the repository (pur-1-contract.md 8). */
export class PurchaserService {
  constructor(readonly repository: PgPurchaserRepository) {}

  /** 8.3 My orders. */
  async myOrders(context: unknown) {
    const auth = requirePermission(context, 'purchaser.po.view');
    return this.repository.myOrders(auth);
  }

  /** 8.4 The order; any PO not assigned to him, not open or of another branch answers 404. */
  async order(poId: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.po.view');
    const parsed = idSchema.safeParse(poId);
    if (!parsed.success) throw poNotFound();
    const order = await this.repository.order(auth, parsed.data);
    if (!order) throw poNotFound();
    return order;
  }

  /** 8.5 Shops. */
  async shops(query: unknown, context: unknown) {
    requirePermission(context, 'purchaser.purchase.record');
    const parsed = shopsQuerySchema.parse(query ?? {});
    return this.repository.shops(parsed.search ?? '', parsed.limit ?? 20);
  }

  /** 8.14 Purchasers for the assign picker. */
  async purchasers(context: unknown) {
    const auth = requirePermission(context, 'po.assign');
    return this.repository.purchasers(auth);
  }
}
