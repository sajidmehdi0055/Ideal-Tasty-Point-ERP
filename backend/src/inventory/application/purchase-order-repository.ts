import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  PurchaseOrderInput, PurchaseOrderListQuery, PurchaseOrderPatch, PurchaseOrderStatusCounts, PurchaseOrderSummary, PurchaseOrderView,
} from '../domain/purchase-order.js';

export interface PurchaseOrderRepository {
  /**
   * Creates an ISSUED purchase order (owner decision O-01) in the caller's branch.
   * Returns null when any line's item is missing or in another branch (404, no leak).
   * Throws AppError: 400 INVALID_REFERENCE (unknown supplier, pack variant not
   * matching item+brand), 400 INVALID_ORDER_DATE (future business date),
   * 409 SUPPLIER_INACTIVE / ITEM_INACTIVE / PACK_VARIANT_INACTIVE / BRAND_INACTIVE / UOM_INACTIVE.
   */
  create(input: PurchaseOrderInput, auth: AuthContext): Promise<PurchaseOrderView | null>;
  /**
   * Edits a PO that has no receipt yet (O-05). Null when the PO is missing or in
   * another branch. Throws 409 PO_NOT_EDITABLE, 404 NOT_FOUND for a line item
   * outside the branch, plus the create errors.
   */
  update(id: string, patch: PurchaseOrderPatch, auth: AuthContext): Promise<PurchaseOrderView | null>;
  /** ISSUED -> CANCELLED with reason (O-07). Null when missing/other branch; 409 PO_STATUS_CONFLICT otherwise. */
  cancel(id: string, reason: string, auth: AuthContext): Promise<PurchaseOrderView | null>;
  /** PARTIALLY_RECEIVED -> CLOSED with reason (O-06/O-07). Null when missing/other branch; 409 PO_STATUS_CONFLICT otherwise. */
  close(id: string, reason: string, auth: AuthContext): Promise<PurchaseOrderView | null>;
  /**
   * Branch-scoped, newest order date first; optional filters. One page when
   * `query.limit` or `query.cursor` is set, otherwise every match (next_cursor null).
   */
  list(query: Omit<PurchaseOrderListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseOrderSummary>>;
  /** The branch's PO count per status (the screen's tiles, `?summary=true`). Optional so light test doubles may leave it out. */
  statusCounts?(auth: AuthContext): Promise<PurchaseOrderStatusCounts>;
  /** Null when missing or in another branch. */
  get(id: string, auth: AuthContext): Promise<PurchaseOrderView | null>;
  /**
   * PUR-1 (pur-1-contract.md 9.1): set, change or remove (null) the assigned
   * purchaser of an open PO. Null when missing / other branch; 409 PO_NOT_OPEN,
   * 409 PURCHASER_NOT_ASSIGNABLE. Optional so light test doubles may leave it out.
   */
  assign?(id: string, purchaserId: string | null, auth: AuthContext): Promise<PurchaseOrderView | null>;
}
