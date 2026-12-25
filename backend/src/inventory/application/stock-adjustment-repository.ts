import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  AdjustmentAccess, AdjustmentCreate, AdjustmentDecisionInput, AdjustmentDocument, AdjustmentFilters, AdjustmentLineQuery, AdjustmentLineRow,
  AdjustmentListQuery, AdjustmentReason, AdjustmentSummary, ReasonCreate, ReasonUpdate,
} from '../domain/stock-adjustment.js';
import type { RetryIdentity } from './recipe-repository.js';

/**
 * Mahir 4.6 stock adjustment (docs/engineering/mahir-4.6-adjustment-contract.md 5). Branch scoped; a Kitchen login
 * sees and writes only at its kitchen set, a Store Keeper writes only at a store (else 404 / empty). The role of
 * every rule is read from the caller's user row; the database repeats every rule.
 */
export interface StockAdjustmentRepository {
  /** Seeds the branch's 13 starting reasons before its first read. */
  listReasons(includeClosed: boolean, auth: AuthContext): Promise<AdjustmentReason[]>;
  createReason(input: ReasonCreate, auth: AuthContext): Promise<AdjustmentReason>;
  /** Null when the reason is unknown or of another branch (404). */
  updateReason(id: string, input: ReasonUpdate, auth: AuthContext): Promise<AdjustmentReason | null>;
  /** POSTED at once for an Owner / Manager holding stock.adjust, else PENDING with the notification. */
  create(input: AdjustmentCreate, retry: RetryIdentity, auth: AuthContext, access: AdjustmentAccess): Promise<{ row: AdjustmentDocument; replay: boolean }>;
  decide(id: string, input: AdjustmentDecisionInput, retry: RetryIdentity, auth: AuthContext, access: AdjustmentAccess):
    Promise<{ row: AdjustmentDocument; replay: boolean }>;
  list(query: AdjustmentListQuery, auth: AuthContext, access: AdjustmentAccess): Promise<Page<AdjustmentDocument>>;
  get(id: string, auth: AuthContext, access: AdjustmentAccess): Promise<AdjustmentDocument | null>;
  listLines(query: AdjustmentLineQuery, auth: AuthContext, access: AdjustmentAccess): Promise<Page<AdjustmentLineRow>>;
  summary(filters: AdjustmentFilters, auth: AuthContext, access: AdjustmentAccess): Promise<AdjustmentSummary>;
}
