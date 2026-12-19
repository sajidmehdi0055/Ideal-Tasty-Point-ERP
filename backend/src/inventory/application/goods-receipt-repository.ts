import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type { GoodsReceiptCounts, GoodsReceiptInput, GoodsReceiptListQuery, GoodsReceiptSummary, GoodsReceiptView } from '../domain/goods-receipt.js';

export interface GoodsReceiptRepository {
  /**
   * Creates the receipt, and for every line one purchase record (rate
   * history) and one RECEIPT stock movement, all in one transaction.
   * Returns null when the location or any line's item is missing or belongs
   * to another branch (404, never leaking cross-branch existence).
   * Throws AppError: 400 INVALID_REFERENCE (unknown supplier, pack variant not
   * matching item+brand), 400 INVALID_RECEIPT_DATE (future business date),
   * 400 INVALID_QUANTITY (base quantity rounds to zero or is too large),
   * 409 SUPPLIER_INACTIVE / LOCATION_INACTIVE / ITEM_INACTIVE /
   * PACK_VARIANT_INACTIVE / BRAND_INACTIVE / UOM_INACTIVE, 409 RECEIPT_BEFORE_OPENING.
   * With purchase_order_id (S-06, ADR-0010): 404 PURCHASE_ORDER_NOT_FOUND,
   * 409 PO_NOT_OPEN, 400 PO_SUPPLIER_MISMATCH, 400 PO_LINE_MISMATCH,
   * 409 RECEIPT_BEFORE_ORDER; the PO status is updated in the same transaction.
   * Mahir 4.2 (mahir-4.2-purchase-bill-contract.md D-1..D-5): the purchase bill (`input.bill`, else a zero bill)
   * and its GR number are written in the same transaction and the item cost uses each line's landed amount;
   * 400 INVALID_BILL (`reason`, `line_no`) before any write.
   */
  create(input: GoodsReceiptInput, auth: AuthContext, idempotencyKey?: string): Promise<GoodsReceiptView | null>;
  /**
   * Branch-scoped (via location), newest receipt date first; optional filters.
   * One page when `query.limit` or `query.cursor` is set, otherwise every match.
   */
  list(query: Omit<GoodsReceiptListQuery, 'summary'>, auth: AuthContext): Promise<Page<GoodsReceiptSummary>>;
  /** Tile numbers (`?summary=true`). Optional so light test doubles may leave it out. */
  counts?(auth: AuthContext, now?: Date): Promise<GoodsReceiptCounts>;
  /** Null when missing or in another branch. */
  get(id: string, auth: AuthContext): Promise<GoodsReceiptView | null>;
}
