import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  StockTransferFilters, StockTransferInput, StockTransferListQuery, StockTransferReceiveInput, StockTransferStatusCounts, StockTransferSummary,
  StockTransferView,
} from '../domain/stock-transfer.js';
import type { TransferItemRow, TransferPairRow } from '../domain/issuance.js';

export interface StockTransferRepository {
  /**
   * Sends a transfer (ADR-0011 O-02): TRANSFER_OUT at the source for every
   * line, status SENT. Returns null when a location or item is missing or in
   * another branch (404, no leak). Throws AppError 409 LOCATION_INACTIVE /
   * ITEM_INACTIVE, 409 NO_STOCK_RECORD when an item has no ledger entry at the
   * source, and 409 STOCK_WILL_GO_NEGATIVE (details `lines`) when a line would
   * leave the source below zero and `confirmNegative` is not true (ADR-0018).
   */
  send(input: StockTransferInput, auth: AuthContext): Promise<StockTransferView | null>;
  /**
   * SENT -> RECEIVED (O-02/O-03). Null when missing/other branch. Throws 409
   * TRANSFER_STATUS_CONFLICT, 400 RECEIVE_LINES_MISMATCH (lines must cover every
   * transfer line once), 400 VARIANCE_REASON_REQUIRED / VARIANCE_REASON_NOT_ALLOWED.
   * More than sent is allowed (ADR-0018): the extra leaves the source as
   * TRANSFER_EXCESS_OUT; 409 STOCK_WILL_GO_NEGATIVE as for send.
   */
  receive(id: string, input: StockTransferReceiveInput, auth: AuthContext): Promise<StockTransferView | null>;
  /** SENT -> CANCELLED with reason, sent quantity back to the source (O-05). Null when missing/other branch; 409 TRANSFER_STATUS_CONFLICT otherwise. */
  cancel(id: string, reason: string, auth: AuthContext): Promise<StockTransferView | null>;
  /** Branch-scoped, newest first; optional status filter (SENT = in transit). */
  list(query: Omit<StockTransferListQuery, 'summary'>, auth: AuthContext): Promise<Page<StockTransferSummary>>;
  /** The caller's visible transfers per status (tiles, `?summary=true`). Optional so light test doubles may leave it out. */
  statusCounts?(auth: AuthContext): Promise<StockTransferStatusCounts>;
  /** Mahir 4.5 (4.1b): per item and route, at most `max` + 1 rows. Optional so light test doubles may leave it out. */
  byItem?(query: StockTransferFilters, max: number | null, auth: AuthContext): Promise<TransferItemRow[]>;
  /** Mahir 4.5 (4.1c): per route, at most `max` + 1 rows. Optional as byItem. */
  byPair?(query: StockTransferFilters, max: number | null, auth: AuthContext): Promise<TransferPairRow[]>;
  /** Null when missing or in another branch. */
  get(id: string, auth: AuthContext): Promise<StockTransferView | null>;
}
