import type { AuthContext } from '../../auth/context.js';
import type {
  PendingTransferIn, StockCountEntriesInput, StockCountFinaliseInput, StockCountListQuery, StockCountMovementSince,
  StockCountRecord, StockCountSendBackInput, StockCountStartInput, StockCountSummary,
} from '../domain/stock-count.js';

/**
 * Stock count persistence (ADR-0019 D-04). Every method is branch-scoped and,
 * for a Kitchen user, limited to the kitchen set. A count that does not exist,
 * is in another branch or outside the kitchen set gives null (404
 * COUNT_NOT_FOUND). Records carry book values; the service decides what leaves
 * the API (stock-count-view.ts).
 */
export interface StockCountRepository {
  /**
   * null when the location (or a chosen item) is not in the caller's branch /
   * kitchen set. Throws AppError: 409 LOCATION_INACTIVE, ITEM_INACTIVE,
   * COUNT_ALREADY_OPEN, NO_STOCK_RECORD; 400 NO_ITEMS_TO_COUNT.
   */
  start(input: StockCountStartInput, auth: AuthContext): Promise<StockCountRecord | null>;
  list(query: StockCountListQuery, auth: AuthContext): Promise<StockCountSummary[]>;
  get(id: string, auth: AuthContext): Promise<StockCountRecord | null>;
  /** COUNTING only. Throws 404 NOT_FOUND for an item of another branch, 409 ITEM_INACTIVE / ITEM_ALREADY_IN_COUNT / NO_STOCK_RECORD. */
  addLines(id: string, itemIds: string[], auth: AuthContext): Promise<StockCountRecord | null>;
  /** COUNTING only; one UPDATE per line in item-id order. 400 UNKNOWN_COUNT_LINE for a line of another count. */
  saveEntries(id: string, input: StockCountEntriesInput, auth: AuthContext): Promise<StockCountRecord | null>;
  /** COUNTING -> SUBMITTED; 400 COUNT_INCOMPLETE while a line has no quantity. */
  submit(id: string, auth: AuthContext): Promise<StockCountRecord | null>;
  /** SUBMITTED -> COUNTING (round + 1): empties exactly the chosen lines. */
  sendBack(id: string, input: StockCountSendBackInput, auth: AuthContext): Promise<StockCountRecord | null>;
  /**
   * SUBMITTED -> FINALISED in one transaction (lock order of design 1.6):
   * 409 COUNT_CHANGED, LOCATION_INACTIVE, ITEM_INACTIVE, PENDING_TRANSFERS_TO_LOCATION,
   * COUNT_ADJUSTMENT_NEGATIVE; 403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY
   * (Q-046) when a finaliser other than Owner / Manager would write a gain of
   * an approval item at a kitchen or its freezer.
   */
  finalise(id: string, input: StockCountFinaliseInput, auth: AuthContext): Promise<StockCountRecord | null>;
  cancel(id: string, reason: string, auth: AuthContext): Promise<StockCountRecord | null>;
  /** Movements of the line's item + location after it was counted (ledger_seq > ledger_seq_at_count). */
  movementsSince(id: string, lineId: string, auth: AuthContext): Promise<StockCountMovementSince[] | null>;
  /** Transfers waiting to be received at the location (Start dialog warning, OQ-8); null when the location is not found. */
  pendingTransfersIn(locationId: string, auth: AuthContext): Promise<PendingTransferIn[] | null>;
}
