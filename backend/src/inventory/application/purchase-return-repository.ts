import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  PurchaseReturnDraft, PurchaseReturnInput, PurchaseReturnListQuery, PurchaseReturnRow, PurchaseReturnSummary, PurchaseReturnView,
} from '../domain/purchase-return.js';

/** Mahir 4.3 (contract 5.3, B-4): purchase returns of the caller's branch (`auth.branchId`). */
export interface PurchaseReturnRepository {
  /** What can be returned of a receipt (every optional field filled). Null when missing / other branch; 409 RECEIPT_HAS_NO_BILL. */
  draft(receiptId: string, auth: AuthContext): Promise<PurchaseReturnDraft | null>;
  /**
   * Writes a return (RT-… per branch) or returns the one saved earlier under the same Idempotency-Key (same request
   * hash; another body: 409 IDEMPOTENCY_CONFLICT). Null when the receipt is missing / other branch. Throws 409
   * RECEIPT_HAS_NO_BILL, 400 INVALID_RETURN (LINE_NOT_OF_RECEIPT, QUANTITY_OVER_RETURNABLE, QUANTITY_TOO_SMALL),
   * 409 PURCHASE_RETURN_STOCK_SHORT.
   */
  create(input: PurchaseReturnInput, auth: AuthContext, requestKey: string, requestHash: string): Promise<PurchaseReturnView | null>;
  list(query: Omit<PurchaseReturnListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseReturnRow>>;
  summary(query: Omit<PurchaseReturnListQuery, 'summary'>, auth: AuthContext): Promise<PurchaseReturnSummary>;
  /** Every optional field filled; null when missing / other branch. */
  get(id: string, auth: AuthContext): Promise<PurchaseReturnView | null>;
}
