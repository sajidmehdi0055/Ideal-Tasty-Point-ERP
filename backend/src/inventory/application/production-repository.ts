import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  ProductionCreateInput, ProductionDetail, ProductionEditInput, ProductionItem, ProductionItemsQuery, ProductionListQuery, ProductionPlan,
  ProductionPlanQuery, ProductionRow,
} from '../domain/production.js';
import type { RetryIdentity } from './recipe-repository.js';

export interface ProductionAccess {
  /** production.batch.record: `can_edit`, `can_finalize`, `can_reverse` may be true. */
  canRecord: boolean;
  /** stock.view: "Stock abhi" of drafts and plans, the figures of REVERSAL_WOULD_GO_NEGATIVE (7.3). */
  canSeeStock: boolean;
  /** purchase.view: rates and costs (RCP-1 5.5). */
  canSeeCost: boolean;
}

export interface WriteResult { row: ProductionDetail; replay: boolean }

/**
 * Production (docs/engineering/mahir-5.4-production-contract.md 2, 4; PRD-0 rcp-1-prd-0-contract.md 7, 8.8).
 * Branch scoped; a Kitchen login sees and acts only at its own main kitchen (else 404). The role is read from
 * the caller's user row (M-1).
 */
export interface ProductionRepository {
  create(input: ProductionCreateInput, retry: RetryIdentity, auth: AuthContext, access: ProductionAccess): Promise<WriteResult>;
  edit(id: string, input: ProductionEditInput, auth: AuthContext, access: ProductionAccess): Promise<ProductionDetail>;
  finalize(id: string, revision: number, retry: RetryIdentity, auth: AuthContext, access: ProductionAccess): Promise<WriteResult>;
  cancel(id: string, revision: number, auth: AuthContext, access: ProductionAccess): Promise<ProductionDetail>;
  reverse(id: string, reason: string, retry: RetryIdentity, auth: AuthContext, access: ProductionAccess): Promise<WriteResult>;
  list(query: ProductionListQuery, auth: AuthContext, access: ProductionAccess): Promise<Page<ProductionRow>>;
  get(id: string, auth: AuthContext, access: ProductionAccess): Promise<ProductionDetail | null>;
  items(query: ProductionItemsQuery, auth: AuthContext): Promise<ProductionItem[]>;
  plan(query: ProductionPlanQuery, auth: AuthContext, access: ProductionAccess): Promise<ProductionPlan>;
}
