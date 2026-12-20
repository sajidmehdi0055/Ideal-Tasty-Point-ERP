import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  DemandItemLevels, PurchaseDemandInput, PurchaseDemandListQuery, PurchaseDemandRow, PurchaseDemandSummary, PurchaseDemandView,
} from '../domain/purchase-demand.js';

/** Mahir 4.3 (contract 5.1, B-1): purchase demands of the caller's branch (`auth.branchId`). */
export interface PurchaseDemandRepository {
  /**
   * Writes a demand (number DM-… per branch) with its lines and audit, or returns the demand saved earlier under the
   * same Idempotency-Key (same request hash; another body: 409 IDEMPOTENCY_CONFLICT). Null when the location or an
   * item is missing or in another branch (404, nothing leaked). Throws 400 INVALID_DEMAND (ITEM_INACTIVE,
   * PACK_INACTIVE, PACK_NOT_OF_ITEM, LOCATION_NOT_STORE), 400 INVALID_QUANTITY, 409 LOCATION_INACTIVE, BRAND_INACTIVE, UOM_INACTIVE.
   */
  create(input: PurchaseDemandInput, auth: AuthContext, requestKey: string, requestHash: string): Promise<PurchaseDemandView | null>;
  /** Newest first; one page when `limit` or `cursor` is set, otherwise every match. */
  list(query: PurchaseDemandListQuery, auth: AuthContext): Promise<Page<PurchaseDemandRow>>;
  summary(auth: AuthContext): Promise<PurchaseDemandSummary>;
  /** Every optional field filled; the service removes what the caller may not see. Null when missing / other branch. */
  get(id: string, auth: AuthContext): Promise<PurchaseDemandView | null>;
  /**
   * Cancels the demand with a reason: by its writer, or by anyone when `anyDemand` (po.manage). Null when missing /
   * other branch; 403 FORBIDDEN (another user's demand); 409 DEMAND_NOT_CANCELLABLE (cancelled, ordered or rejected).
   */
  cancel(id: string, reason: string, auth: AuthContext, anyDemand: boolean): Promise<PurchaseDemandView | null>;
  /** Rejects the line's whole open remainder (D-6). Null when the demand is missing; 404 DEMAND_LINE_NOT_FOUND; 409 DEMAND_CANCELLED, DEMAND_LINE_NOT_OPEN. */
  reject(id: string, lineId: string, reason: string, auth: AuthContext): Promise<PurchaseDemandView | null>;
  /** O-1: store stock, reorder level and suggested quantity of the branch's items (others left out). */
  itemLevels(itemIds: string[], auth: AuthContext): Promise<DemandItemLevels[]>;
}
