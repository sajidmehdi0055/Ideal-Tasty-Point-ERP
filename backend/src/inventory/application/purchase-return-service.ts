import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { PAGE_DEFAULT_LIMIT } from '../domain/paging.js';
import {
  invalidReturn, purchaseReturnDraftQuerySchema, purchaseReturnIdSchema, purchaseReturnInputSchema, purchaseReturnListQuerySchema,
  type PurchaseReturnDraft, type PurchaseReturnView,
} from '../domain/purchase-return.js';
import { requireBillView } from './purchase-bill-service.js';
import type { PurchaseReturnRepository } from './purchase-return-repository.js';

const notFound = () => new AppError(404, 'PURCHASE_RETURN_NOT_FOUND', 'Purchase return not found');
const receiptNotFound = () => new AppError(404, 'GOODS_RECEIPT_NOT_FOUND', 'Goods receipt not found');

/** D-13: the cost figures only with item.cost.view (keys absent otherwise). */
function viewVisibility(view: PurchaseReturnView, auth: AuthContext): PurchaseReturnView {
  if (hasPermission(auth, 'item.cost.view')) return view;
  return { ...view, lines: view.lines.map(line => { const copy = { ...line }; delete copy.cost; return copy; }) };
}

function draftVisibility(draft: PurchaseReturnDraft, auth: AuthContext): PurchaseReturnDraft {
  if (hasPermission(auth, 'item.cost.view')) return draft;
  return { ...draft, lines: draft.lines.map(line => { const copy = { ...line }; delete copy.landed_unit_cost; return copy; }) };
}

/**
 * Mahir 4.3 (contract D-8..D-13, 5.3): return goods of a receipt (purchase.return, Owner and Manager only, PKQ-145;
 * the code is never effective for another role, permissions.ts O-14, and the database refuses another role);
 * see returns with receipt.view + purchase.view (the bills' rule).
 */
export class PurchaseReturnService {
  constructor(private readonly repository: PurchaseReturnRepository) {}

  async draft(query: unknown, context: unknown): Promise<PurchaseReturnDraft> {
    const auth = requirePermission(context, 'purchase.return');
    const { receipt_id: receiptId } = purchaseReturnDraftQuerySchema.parse(query ?? {});
    const draft = await this.repository.draft(receiptId.toLowerCase(), auth);
    if (!draft) throw receiptNotFound();
    return draftVisibility(draft, auth);
  }

  async create(body: unknown, context: unknown, keyHeader: string | string[] | undefined): Promise<PurchaseReturnView> {
    const auth = requirePermission(context, 'purchase.return');
    const key = idempotencyKeyOf(keyHeader);
    const parsed = purchaseReturnInputSchema.parse(body);
    const input = {
      receipt_id: parsed.receipt_id.toLowerCase(),
      lines: parsed.lines.map(line => ({ ...line, goods_receipt_line_id: line.goods_receipt_line_id.toLowerCase() })),
    };
    const seen = new Set<string>();
    input.lines.forEach((line, i) => {
      if (seen.has(line.goods_receipt_line_id)) throw invalidReturn('DUPLICATE_LINE', { line_index: i, goods_receipt_line_id: line.goods_receipt_line_id });
      seen.add(line.goods_receipt_line_id);
    });
    const saved = await this.repository.create(input, auth, key, requestHash('POST /api/inventory/purchase-returns', input));
    if (!saved) throw receiptNotFound();
    return viewVisibility(saved, auth);
  }

  async list(query: unknown, context: unknown) {
    const auth = requireBillView(context);
    const { summary: wantSummary, ...parsed } = purchaseReturnListQuerySchema.parse(query ?? {});
    const paged = parsed.cursor && parsed.limit === undefined ? { ...parsed, limit: PAGE_DEFAULT_LIMIT } : parsed;
    const page = await this.repository.list(paged, auth);
    return { page, summary: wantSummary ? await this.repository.summary(parsed, auth) : null };
  }

  async get(id: unknown, context: unknown): Promise<PurchaseReturnView> {
    const auth = requireBillView(context);
    const parsed = purchaseReturnIdSchema.safeParse(id);
    if (!parsed.success) throw notFound();
    const view = await this.repository.get(parsed.data.toLowerCase(), auth);
    if (!view) throw notFound();
    return viewVisibility(view, auth);
  }
}
