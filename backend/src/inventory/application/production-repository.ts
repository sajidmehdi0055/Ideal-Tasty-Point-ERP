import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type { BatchInput, BatchItem, BatchListQuery, BatchRow } from '../domain/production.js';
import type { RetryIdentity } from './recipe-repository.js';

export interface BatchAccess {
  /** production.batch.record: `can_reverse` may be true. */
  canRecord: boolean;
  /** stock.view: the balance figures of REVERSAL_WOULD_GO_NEGATIVE (7.3). */
  canSeeStock: boolean;
}

/**
 * PRD-0 batches (docs/engineering/rcp-1-prd-0-contract.md 7, 8.8). Branch
 * scoped; a Kitchen login sees and acts only at its own main kitchen (else
 * 404). The role is read from the caller's user row (M-1).
 */
export interface ProductionRepository {
  record(input: BatchInput, retry: RetryIdentity, auth: AuthContext, access: BatchAccess): Promise<{ row: BatchRow; replay: boolean }>;
  reverse(batchId: string, reason: string, retry: RetryIdentity, auth: AuthContext, access: BatchAccess): Promise<{ row: BatchRow; replay: boolean }>;
  list(query: BatchListQuery, auth: AuthContext, access: BatchAccess): Promise<Page<BatchRow>>;
  get(batchId: string, auth: AuthContext, access: BatchAccess): Promise<BatchRow | null>;
  items(locationId: string | null, auth: AuthContext): Promise<BatchItem[]>;
}
