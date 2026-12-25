import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  Requisition, RequisitionCloseLinesInput, RequisitionCreateInput, RequisitionDecisionInput, RequisitionListQuery,
  RequisitionCounts, RequisitionSendInput, RequisitionSummary,
} from '../domain/requisition.js';
import type { StockTransfer } from '../domain/stock-transfer.js';
import type { PendingLine, PendingLinesQuery } from '../domain/issuance.js';

/**
 * Kitchen demand (ADR-0019 D-03). Every method is branch-scoped and, for a
 * Kitchen user, limited to their own kitchen (a demand elsewhere answers null
 * = 404 REQUISITION_NOT_FOUND). Errors are AppErrors with the codes of the
 * design (docs/engineering/phase4-kitchen-demand-count-design.md 3.3).
 */
export interface RequisitionRepository {
  /** Null when the kitchen or an item is missing / in another branch. */
  create(input: RequisitionCreateInput, auth: AuthContext): Promise<Requisition | null>;
  /** Newest first; one page when `limit` or `cursor` is set, otherwise every match. */
  list(query: Omit<RequisitionListQuery, 'summary'>, auth: AuthContext): Promise<Page<RequisitionSummary>>;
  /** Tab counts (`?summary=true`); optional so light test doubles may leave it out. */
  counts?(auth: AuthContext): Promise<RequisitionCounts>;
  get(id: string, auth: AuthContext): Promise<Requisition | null>;
  /**
   * Mahir 4.5 (4.2): lines with something to send (progress view can_send_quantity > 0) of OPEN / PARTLY_SENT demands, oldest
   * first; `sourceOnHand` adds the ledger balance at `source_location_id` (404 LOCATION_NOT_FOUND outside the branch or the
   * Kitchen set). Optional so light test doubles may leave it out.
   */
  pendingLines?(query: PendingLinesQuery, sourceOnHand: boolean, auth: AuthContext): Promise<PendingLine[]>;
  decide(id: string, input: RequisitionDecisionInput, auth: AuthContext, via?: Record<string, unknown>): Promise<Requisition | null>;
  /** Null when the demand is not found; throws 404 NOT_FOUND for a location outside the branch. */
  send(id: string, input: RequisitionSendInput, auth: AuthContext): Promise<{ requisition: Requisition; transfer: StockTransfer } | null>;
  closeLines(id: string, input: RequisitionCloseLinesInput, auth: AuthContext): Promise<Requisition | null>;
  /** `anyDemand`: the caller holds requisition.cancel; otherwise only the creator may cancel (403 FORBIDDEN). */
  cancel(id: string, reason: string, auth: AuthContext, anyDemand: boolean): Promise<Requisition | null>;
}
