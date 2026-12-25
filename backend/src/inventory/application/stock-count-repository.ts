import type { AuthContext } from '../../auth/context.js';
import type { ReasonCreate, ReasonUpdate } from '../domain/stock-adjustment.js';
import type {
  ClosingDay, CountLineReasonInput, CountReason, DailyListItem, DailyListUpdate, PendingTransferIn, StockCountEntriesInput,
  StockCountFinaliseInput, StockCountListQuery, StockCountMovementSince, StockCountRecord, StockCountSendBackInput, StockCountStartInput,
  StockCountSummary,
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
   * COUNT_ALREADY_OPEN, NO_STOCK_RECORD, DAILY_COUNT_EXISTS (Mahir 4.7); 400 NO_ITEMS_TO_COUNT, DAILY_LIST_EMPTY,
   * COUNT_DATE_NOT_ALLOWED (the database's clock). `count_type` is resolved by the service (default SURPRISE);
   * `business_date` absent = the database's today.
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
   * an approval item at a kitchen or its freezer. Mahir 4.7: `input.reasons` are saved first (setReasons rules);
   * 409 COUNT_REASON_REQUIRED { line_ids } before any write; the database stamps reason and Rs on every result.
   */
  finalise(id: string, input: StockCountFinaliseInput, auth: AuthContext): Promise<StockCountRecord | null>;
  cancel(id: string, reason: string, auth: AuthContext): Promise<StockCountRecord | null>;
  /** Movements of the line's item + location after it was counted (ledger_seq > ledger_seq_at_count). */
  movementsSince(id: string, lineId: string, auth: AuthContext): Promise<StockCountMovementSince[] | null>;
  /** Transfers waiting to be received at the location (Start dialog warning, OQ-8); null when the location is not found. */
  pendingTransfersIn(locationId: string, auth: AuthContext): Promise<PendingTransferIn[] | null>;

  /* ---------- Mahir 4.7 (docs/engineering/mahir-4.7-closing-contract.md 5) ---------- */

  /**
   * SUBMITTED only: the finaliser's reason per line with a difference (D-6), audited SET_REASONS. 409 COUNT_STATUS_CONFLICT,
   * COUNT_REASON_CLOSED, COUNT_REASON_DIRECTION, COUNT_REASON_NO_DIFFERENCE; 400 COUNT_REASON_NOTE_REQUIRED, UNKNOWN_COUNT_LINE;
   * 404 COUNT_REASON_NOT_FOUND (unknown or another branch's reason).
   */
  setReasons(id: string, lines: CountLineReasonInput[], auth: AuthContext): Promise<StockCountRecord | null>;
  /** Seeds the branch's 10 starting reasons before its first read. */
  listReasons(includeClosed: boolean, auth: AuthContext): Promise<CountReason[]>;
  createReason(input: ReasonCreate, auth: AuthContext): Promise<CountReason>;
  /** null when unknown or of another branch (404). */
  updateReason(id: string, input: ReasonUpdate, auth: AuthContext): Promise<CountReason | null>;
  /** The location's daily count list (active and taken-off rows); null when the location is not in the branch / kitchen set. */
  dailyList(locationId: string, auth: AuthContext): Promise<DailyListItem[] | null>;
  /** Owner / Manager login (403 COUNT_LIST_OWNER_MANAGER_ONLY); 409 LOCATION_INACTIVE, ITEM_INACTIVE; null = location not found. */
  updateDailyList(input: DailyListUpdate, auth: AuthContext): Promise<DailyListItem[] | null>;
  /** Din ka hisaab (5.3) over [from, to] with every Rs figure; the service drops them without item.cost.view. */
  closingDay(query: { from: string; to: string; location_id?: string | undefined; count_type?: 'DAILY' | 'SURPRISE' | undefined }, auth: AuthContext): Promise<ClosingDay>;
}
