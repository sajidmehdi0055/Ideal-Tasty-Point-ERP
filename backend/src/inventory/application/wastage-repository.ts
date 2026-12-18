import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  WastageAccess, WastageCreate, WastageDecision, WastageDetail, WastageFilters, WastageListQuery, WastagePreview, WastagePreviewQuery, WastageRow,
  WastageSummary,
} from '../domain/wastage.js';
import type { RetryIdentity } from './recipe-repository.js';

/**
 * Mahir 5.5 wastage (docs/engineering/mahir-5.5-wastage-contract.md). Branch scoped; a Kitchen login sees and writes
 * only at its kitchen set (its kitchen and that kitchen's freezers; else 404 / empty). The role of every rule is read
 * from the caller's user row (M-1); the database repeats every rule.
 */
export interface WastageRepository {
  create(input: WastageCreate, retry: RetryIdentity, auth: AuthContext, access: WastageAccess): Promise<{ row: WastageDetail; replay: boolean }>;
  decide(id: string, input: WastageDecision, retry: RetryIdentity, auth: AuthContext, access: WastageAccess): Promise<{ row: WastageDetail; replay: boolean }>;
  list(query: WastageListQuery, auth: AuthContext, access: WastageAccess): Promise<Page<WastageRow>>;
  /** At most `max + 1` rows (the caller refuses more than `max`). */
  exportRows(filters: WastageFilters, max: number, auth: AuthContext, access: WastageAccess): Promise<WastageRow[]>;
  summary(date: string | null, auth: AuthContext, access: WastageAccess): Promise<WastageSummary>;
  preview(query: WastagePreviewQuery, auth: AuthContext, access: WastageAccess): Promise<WastagePreview>;
  get(id: string, auth: AuthContext, access: WastageAccess): Promise<WastageDetail | null>;
}
