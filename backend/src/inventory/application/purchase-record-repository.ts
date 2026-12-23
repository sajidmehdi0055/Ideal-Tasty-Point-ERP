import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  PurchaseListQuery, PurchaseRecordInput, PurchaseRecordView, PurchaseSummary, RateComparisonQuery, RateComparisonResult,
} from '../domain/purchase-record.js';

export interface PurchaseRecordRepository {
  /**
   * Returns null when item_id does not exist in auth's branch (surfaced as
   * 404, never leaking cross-branch existence). Throws AppError(400,
   * INVALID_REFERENCE) when pack_variant_id does not exist, or exists but
   * does not belong to the given item_id/brand_id combination, or the
   * supplier does not exist. 409 SUPPLIER_INACTIVE / ITEM_INACTIVE /
   * PACK_VARIANT_INACTIVE / BRAND_INACTIVE / UOM_INACTIVE (ADR-0016 D-02).
   */
  create(input: PurchaseRecordInput, auth: AuthContext): Promise<PurchaseRecordView | null>;
  /**
   * Scoped to purchase records whose item belongs to auth.branchId; never
   * returns another branch's data. One page when `query.limit` or
   * `query.cursor` is set, otherwise every matching record (next_cursor null).
   */
  list(query: Omit<PurchaseListQuery, 'summary'>, auth: AuthContext): Promise<Page<PurchaseRecordView>>;
  /** Whole-history figures of the branch (the screen's tiles, `?summary=true`). Optional so light test doubles may leave it out. */
  summary?(auth: AuthContext): Promise<PurchaseSummary>;
  /**
   * Returns null when item_id does not exist in auth's branch (surfaced as
   * 404). Throws AppError(400, INVALID_REFERENCE) for the same pack-variant
   * mismatch reasons as create. Never errors merely because fewer than 3 (or
   * zero) purchase records exist yet -- callers get nulls for what cannot be
   * computed. `withAgreed` (the caller holds supplier.price.view, Mahir 4.4 Part B): each breakdown entry gets
   * `agreed_rate` and suppliers with an agreed rate today and no purchase in the dates are added.
   */
  getRateComparison(query: RateComparisonQuery, auth: AuthContext, withAgreed?: boolean): Promise<RateComparisonResult | null>;
}
