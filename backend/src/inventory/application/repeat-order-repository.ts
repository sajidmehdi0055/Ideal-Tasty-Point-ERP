import type { AuthContext } from '../../auth/context.js';
import type {
  Draft, OpenDraftCount, RepeatDraftSkip, RepeatOrderBoard, RepeatOrderChange, RepeatOrderCreate, RepeatOrderStatus, RepeatOrderStop, ROrder, ROrderDetail,
} from '../domain/repeat-order.js';
import type { LedgerRetry } from './supplier-ledger-repository.js';

/**
 * Mahir 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 2, 4): every method works on the caller's
 * branch (`auth.branchId`); an order or draft of another branch is as missing. Every read first makes today's drafts of
 * the branch (D-1). `withAgreed` (the caller holds supplier.price.view, Part B D-7): a draft line may carry the agreed
 * rate; without it the rate is the typed one. A write under an Idempotency-Key the caller used before answers the key's
 * present order (409 IDEMPOTENCY_CONFLICT for another body).
 */
export interface RepeatOrderRepository {
  board(status: RepeatOrderStatus, withAgreed: boolean, auth: AuthContext): Promise<RepeatOrderBoard>;
  openCount(auth: AuthContext): Promise<OpenDraftCount>;
  /** Throws 404 REPEAT_ORDER_NOT_FOUND. */
  get(id: string, auth: AuthContext): Promise<ROrderDetail>;
  /** Throws 404 SUPPLIER_NOT_FOUND, PACK_VARIANT_NOT_FOUND; 409 REPEAT_ORDER_EXISTS, SUPPLIER_INACTIVE, PACK_INACTIVE. */
  create(input: RepeatOrderCreate, retry: LedgerRetry, auth: AuthContext): Promise<ROrder>;
  /** Throws 404 REPEAT_ORDER_NOT_FOUND, PACK_VARIANT_NOT_FOUND; 409 REPEAT_ORDER_CHANGED, REPEAT_ORDER_STOPPED, SUPPLIER_INACTIVE, PACK_INACTIVE. */
  change(id: string, input: RepeatOrderChange, retry: LedgerRetry, auth: AuthContext): Promise<ROrder>;
  /** Throws 404 REPEAT_ORDER_NOT_FOUND; 409 REPEAT_ORDER_CHANGED, REPEAT_ORDER_STOPPED. */
  stop(id: string, input: RepeatOrderStop, retry: LedgerRetry, auth: AuthContext): Promise<ROrder>;
  /** With lines. Throws 404 REPEAT_DRAFT_NOT_FOUND. */
  draft(draftId: string, withAgreed: boolean, auth: AuthContext): Promise<Draft>;
  /** Same user and reason again: the same answer. Throws 404 REPEAT_DRAFT_NOT_FOUND; 409 REPEAT_DRAFT_DECIDED, REPEAT_DRAFT_NOT_OPEN. */
  skip(draftId: string, input: RepeatDraftSkip, withAgreed: boolean, auth: AuthContext): Promise<Draft>;
}
