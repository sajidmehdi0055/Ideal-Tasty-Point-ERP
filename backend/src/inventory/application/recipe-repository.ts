import type { AuthContext } from '../../auth/context.js';
import type { Page } from '../domain/paging.js';
import type {
  RecipeChangeRow, RecipeChangesQuery, RecipeDecisionInput, RecipeDetail, RecipeListQuery, RecipeListRow, RecipeRate, RecipeReview,
  RecipeSaveInput, RecipeSaveResult, RecipeSummary, RecipeVersionSummary, RecipeVersionsQuery,
} from '../domain/recipe.js';

/** What the caller's permissions allow (the service decides them; the repository reads the user row for the role). */
export interface RecipeAccess {
  /** purchase.view: the cost fields (5.5); omitted otherwise. */
  withCost: boolean;
  /** recipe.manage */
  canManage: boolean;
  /** recipe.approve (Owner-only) */
  canApprove: boolean;
}

export interface RetryIdentity { key: string; hash: string }

/**
 * RCP-1 recipes (docs/engineering/rcp-1-prd-0-contract.md 5, 8.3, 8.4).
 * Every method is branch-scoped (another branch -> null = 404) and reads the
 * caller's app_user row for his role (8.1, M-1). Errors are AppErrors with
 * the codes of 8.3 / 8.4 / 8.9.
 */
export interface RecipeRepository {
  list(query: RecipeListQuery, auth: AuthContext): Promise<Page<RecipeListRow>>;
  summary(auth: AuthContext): Promise<RecipeSummary>;
  detail(targetId: string, auth: AuthContext, access: RecipeAccess): Promise<RecipeDetail | null>;
  /** 2.4 "Save a recipe". `replay`: the stored version of the same key and body, as it is now. */
  save(targetId: string, input: RecipeSaveInput, retry: RetryIdentity, auth: AuthContext, access: RecipeAccess):
    Promise<{ result: RecipeSaveResult; replay: boolean }>;
  /** Null when the target is unknown / of another branch (404); an empty page when it has no recipe yet. */
  versions(targetId: string, query: RecipeVersionsQuery, auth: AuthContext): Promise<Page<RecipeVersionSummary> | null>;
  review(versionId: string, auth: AuthContext, access: RecipeAccess): Promise<RecipeReview | null>;
  /** `onlyOf`: only the changes this user proposed (recipe.manage without recipe.approve, or `mine=true`). */
  changes(query: RecipeChangesQuery, onlyOf: string | null, auth: AuthContext): Promise<Page<RecipeChangeRow>>;
  decide(versionId: string, input: RecipeDecisionInput, auth: AuthContext, access: RecipeAccess): Promise<RecipeReview>;
  withdraw(versionId: string, auth: AuthContext, access: RecipeAccess): Promise<RecipeReview>;
  rates(itemIds: string[], auth: AuthContext): Promise<RecipeRate[]>;
}
