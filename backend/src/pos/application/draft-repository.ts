import type { AuthContext } from '../../auth/context.js';
import type { DraftListQuery } from '../domain/draft-schemas.js';
import type { DraftEnd, DraftSnapshot, PosDraft } from '../domain/draft-types.js';

export interface DraftRetryKey { key: string; hash: string }
export interface HoldResult { draft: PosDraft; replay: boolean }

/**
 * Persistence of Mahir parity slice 1.6 (docs/engineering/mahir-1.6-hold-drafts-contract.md 4, 5). Every method is
 * scoped to auth.branchId (another branch's id is "not found"). Permissions and request shapes are checked by the
 * service first. Nothing else reads pos_order_draft.
 */
export interface PosDraftRepository {
  hold(counterId: string, snapshot: DraftSnapshot, retry: DraftRetryKey, auth: AuthContext): Promise<HoldResult>;
  list(query: DraftListQuery, auth: AuthContext): Promise<PosDraft[]>;
  end(id: string, counterId: string, to: DraftEnd, auth: AuthContext): Promise<PosDraft>;
}
