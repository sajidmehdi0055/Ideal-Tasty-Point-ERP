import { hasPermission, requireAuthenticated, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { PAGE_DEFAULT_LIMIT, type Page } from '../domain/paging.js';
import {
  DEMAND_LEVELS_PERMISSIONS, demandItemLevelsQuerySchema, demandReasonSchema, invalidDemand, purchaseDemandIdSchema,
  purchaseDemandInputSchema, purchaseDemandListQuerySchema, type PurchaseDemandRow, type PurchaseDemandSummary, type PurchaseDemandView,
} from '../domain/purchase-demand.js';
import type { PurchaseDemandRepository } from './purchase-demand-repository.js';

const notFound = () => new AppError(404, 'PURCHASE_DEMAND_NOT_FOUND', 'Purchase demand not found');

/** O-1: the levels on the form and detail for any one of DEMAND_LEVELS_PERMISSIONS (PKQ-146, confirmed by the owner). */
export function canSeeDemandLevels(auth: AuthContext): boolean {
  return DEMAND_LEVELS_PERMISSIONS.some(code => hasPermission(auth, code));
}

/** 5.1: levels (O-1), last supplier and pack (po.view), last rate (purchase.view); keys absent otherwise. */
function withVisibility(view: PurchaseDemandView, auth: AuthContext): PurchaseDemandView {
  const levels = canSeeDemandLevels(auth);
  const supplier = hasPermission(auth, 'po.view');
  const rate = hasPermission(auth, 'purchase.view');
  return {
    ...view,
    lines: view.lines.map(line => {
      const copy = { ...line };
      if (!levels) delete copy.levels;
      if (!supplier) {
        delete copy.last_supplier;
        delete copy.last_pack;
      }
      if (!rate) delete copy.last_rate;
      return copy;
    }),
  };
}

/**
 * Mahir 4.3 (contract D-1..D-7, 5.1): write and see purchase demands (purchase.demand.create / .view, PKQ-140);
 * reject lines with po.manage; PO from demand lines is the PO endpoint (purchase-order-service).
 */
export class PurchaseDemandService {
  constructor(private readonly repository: PurchaseDemandRepository) {}

  async create(body: unknown, context: unknown, keyHeader: string | string[] | undefined): Promise<PurchaseDemandView> {
    const auth = requirePermission(context, 'purchase.demand.create');
    const key = idempotencyKeyOf(keyHeader);
    const input = purchaseDemandInputSchema.parse(body);
    const seen = new Set<string>();
    input.lines.forEach((line, i) => {
      if (seen.has(line.item_id)) throw invalidDemand('DUPLICATE_ITEM', { line_index: i, item_id: line.item_id });
      seen.add(line.item_id);
    });
    const saved = await this.repository.create(input, auth, key, requestHash('POST /api/inventory/purchase-demands', input));
    if (!saved) throw new AppError(404, 'NOT_FOUND', 'Referenced location or item not found');
    return withVisibility(saved, auth);
  }

  async list(query: unknown, context: unknown): Promise<{ page: Page<PurchaseDemandRow>; summary: PurchaseDemandSummary }> {
    const auth = requirePermission(context, 'purchase.demand.view');
    const parsed = purchaseDemandListQuerySchema.parse(query ?? {});
    const page = await this.repository.list(parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed, auth);
    return { page, summary: await this.repository.summary(auth) };
  }

  async get(id: unknown, context: unknown): Promise<PurchaseDemandView> {
    const auth = requirePermission(context, 'purchase.demand.view');
    const parsed = purchaseDemandIdSchema.safeParse(id);
    if (!parsed.success) throw notFound();
    const view = await this.repository.get(parsed.data.toLowerCase(), auth);
    if (!view) throw notFound();
    return withVisibility(view, auth);
  }

  /** O-12: the writer (purchase.demand.create) cancels own; po.manage cancels any. */
  async cancel(id: unknown, body: unknown, context: unknown): Promise<PurchaseDemandView> {
    const auth = requireAuthenticated(context);
    const anyDemand = hasPermission(auth, 'po.manage');
    if (!anyDemand) requirePermission(auth, 'purchase.demand.create');
    const parsed = purchaseDemandIdSchema.safeParse(id);
    const { reason } = demandReasonSchema.parse(body);
    if (!parsed.success) throw notFound();
    const view = await this.repository.cancel(parsed.data.toLowerCase(), reason, auth, anyDemand);
    if (!view) throw notFound();
    return withVisibility(view, auth);
  }

  /** D-3 / D-6: po.manage + purchase.demand.view. */
  async reject(id: unknown, lineId: unknown, body: unknown, context: unknown): Promise<PurchaseDemandView> {
    const auth = requirePermission(context, 'purchase.demand.view');
    requirePermission(auth, 'po.manage');
    const parsed = purchaseDemandIdSchema.safeParse(id);
    const line = purchaseDemandIdSchema.safeParse(lineId);
    const { reason } = demandReasonSchema.parse(body);
    if (!parsed.success) throw notFound();
    if (!line.success) throw new AppError(404, 'DEMAND_LINE_NOT_FOUND', 'Demand line not found');
    const view = await this.repository.reject(parsed.data.toLowerCase(), line.data.toLowerCase(), reason, auth);
    if (!view) throw notFound();
    return withVisibility(view, auth);
  }

  /** O-1 (PKQ-146, confirmed by the owner): Stock abhi / Reorder level / Suggested for the items on the demand form. */
  async itemLevels(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'item.view');
    if (!canSeeDemandLevels(auth)) {
      throw new AppError(403, 'FORBIDDEN', `This action needs one of the permissions ${DEMAND_LEVELS_PERMISSIONS.map(code => `"${code}"`).join(', ')}`);
    }
    const { item_ids: itemIds } = demandItemLevelsQuerySchema.parse(query ?? {});
    return this.repository.itemLevels([...new Set(itemIds.map(id => id.toLowerCase()))], auth);
  }
}
