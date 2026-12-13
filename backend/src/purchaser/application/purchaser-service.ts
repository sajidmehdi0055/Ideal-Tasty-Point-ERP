import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  cancelSchema, idSchema, linkReceiptSchema, listQuerySchema, purchaseCreateSchema, purchaseSaveSchema, requestKey, shopsQuerySchema, submitSchema,
} from '../domain/schemas.js';
import type { PgPurchaserRepository } from '../persistence/pg-purchaser-repository.js';

const poNotFound = () => new AppError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found');
const purchaseNotFound = () => new AppError(404, 'PURCHASE_NOT_FOUND', 'Purchase not found');

/** 401 without a context; 403 unless it holds at least one of the codes. */
function requireAny(context: unknown, codes: string[]): AuthContext {
  const auth = requireAuthenticated(context);
  if (!codes.some(code => hasPermission(auth, code))) {
    throw new AppError(403, 'FORBIDDEN', `This action needs one of the permissions ${codes.map(c => `"${c}"`).join(', ')}`);
  }
  return auth;
}

/** A path id: anything that is not a uuid is simply not found. */
function pathId(value: unknown, notFound: () => AppError): string {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
}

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

  /** 8.8 Record a purchase or start a draft. */
  async create(body: unknown, key: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.purchase.record');
    const idempotencyKey = requestKey(key);
    return this.repository.create(auth, purchaseCreateSchema.parse(body), idempotencyKey);
  }

  /** 8.9 Save a draft. */
  async save(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.purchase.record');
    return this.repository.save(auth, pathId(id, purchaseNotFound), purchaseSaveSchema.parse(body));
  }

  /** 8.10 Submit a draft. */
  async submit(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.purchase.record');
    return this.repository.submit(auth, pathId(id, purchaseNotFound), submitSchema.parse(body).revision);
  }

  /** 8.11 Cancel: own (purchaser.purchase.record) or any submitted (purchaser.purchase.manage). */
  async cancel(id: unknown, body: unknown, context: unknown) {
    const auth = requireAny(context, ['purchaser.purchase.record', 'purchaser.purchase.manage']);
    return this.repository.cancel(auth, pathId(id, purchaseNotFound), cancelSchema.parse(body ?? {}).reason);
  }

  /** 8.11 Manager link to a receipt. */
  async linkReceipt(id: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.purchase.manage');
    return this.repository.linkReceipt(auth, pathId(id, purchaseNotFound), linkReceiptSchema.parse(body).goods_receipt_id);
  }

  /** 8.12 List: `mine` needs purchaser.po.view, `all` purchaser.purchase.view_all. */
  async list(query: unknown, context: unknown) {
    const auth = requireAuthenticated(context);
    const parsed = listQuerySchema.parse(query ?? {});
    requirePermission(auth, parsed.scope === 'all' ? 'purchaser.purchase.view_all' : 'purchaser.po.view');
    if (parsed.summary && parsed.scope !== 'all') throw new AppError(400, 'VALIDATION_ERROR', 'summary=true needs scope=all', { field: 'summary' });
    return this.repository.list(auth, parsed);
  }

  /** 8.12 Detail. */
  async get(id: unknown, context: unknown) {
    const auth = requireAny(context, ['purchaser.po.view', 'purchaser.purchase.view_all']);
    const purchase = await this.repository.get(auth, pathId(id, purchaseNotFound));
    if (!purchase) throw purchaseNotFound();
    return purchase;
  }

  /** 8.12 The PO page Purchases tab. */
  async poPurchases(poId: unknown, context: unknown) {
    const auth = requirePermission(context, 'purchaser.purchase.view_all');
    const result = await this.repository.poPurchases(auth, pathId(poId, poNotFound));
    if (!result) throw poNotFound();
    return result;
  }

  /** 8.13 Receivable purchases for the receive dialog. */
  async receivable(poId: unknown, context: unknown) {
    const auth = requirePermission(context, 'receipt.create');
    const result = await this.repository.receivable(auth, pathId(poId, poNotFound));
    if (!result) throw poNotFound();
    return result;
  }

  /** 8.14 Purchasers for the assign picker. */
  async purchasers(context: unknown) {
    const auth = requirePermission(context, 'po.assign');
    return this.repository.purchasers(auth);
  }
}
