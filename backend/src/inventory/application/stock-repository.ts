import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  MovementListQuery, NegativeStockBalance, OpeningStockInput, SavedStockAdjustment, SavedStockMovement, StockAdjustmentInput, StockBalance,
  StockMovementListRow, StockQuery,
} from '../domain/stock.js';

export interface StockRepository {
  /**
   * Returns null when the item or location does not exist in auth's branch
   * (404). Throws AppError(409) for an inactive item/location
   * (ITEM_INACTIVE / LOCATION_INACTIVE), an existing opening entry
   * (OPENING_ALREADY_EXISTS), or other earlier entries such as receipts
   * (STOCK_HISTORY_EXISTS) -- opening must be the first entry (ADR-0009).
   * Throws AppError(403, APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY) when a role
   * other than Owner / Manager enters stock of an item that needs kitchen
   * approval at a kitchen or its freezer (Q-046).
   */
  createOpening(input: OpeningStockInput, auth: AuthContext): Promise<SavedStockMovement | null>;
  /**
   * Same not-found/inactive handling as createOpening. Throws AppError(409,
   * OPENING_REQUIRED) when no opening or receipt exists yet for the item+location,
   * and AppError(409, NEGATIVE_BALANCE) when a negative adjustment would end
   * below zero (or lower a balance that is already below zero, ADR-0018).
   * Mahir 4.6: writes a one-line stock adjustment document at once (reason "Doosri wajah", note = the free text) and
   * answers its id and number too; AppError(403, ADJUSTMENT_DECIDER_NOT_MANAGER) unless the caller's user row is an
   * Owner or Manager (D-4).
   */
  createAdjustment(input: StockAdjustmentInput, auth: AuthContext): Promise<SavedStockAdjustment | null>;
  /** Branch-scoped current balances (sum of movements), optionally filtered. */
  listBalances(query: StockQuery, auth: AuthContext): Promise<StockBalance[]>;
  /** ADR-0018 D-03: branch-scoped item + location pairs below zero, oldest first. */
  listNegativeBalances(auth: AuthContext, query?: StockQuery): Promise<NegativeStockBalance[]>;
  /**
   * Branch-scoped (and Kitchen-scoped) movement history, newest first by
   * ledger_seq, one page of `query.limit` rows with display fields.
   */
  listMovements(query: MovementListQuery, auth: AuthContext): Promise<Page<StockMovementListRow>>;
}
