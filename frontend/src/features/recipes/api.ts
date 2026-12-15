import { apiClient } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type { PackVariantView } from '../catalog-settings/pack-variants/types';
import type {
  DecisionBody,
  Money,
  RecipeChangeRow,
  RecipeDetail,
  RecipeListRow,
  RecipeReview,
  RecipeSaveBody,
  RecipeSaveResult,
  RecipeState,
  RecipeSummary,
  RecipeTargetKind,
  RecipeVersionSummary,
  SoldWithoutRecipe,
} from './types';

/**
 * RCP-1 API client (docs/engineering/rcp-1-prd-0-contract.md 8.3, 8.4): one
 * function per route. The save needs an `Idempotency-Key` (8.1); the decision
 * carries the P1a headers when it comes from a notification (10).
 */
const RECIPES = '/api/inventory/recipes';
const VERSIONS = '/api/inventory/recipe-versions';
const id = (value: string) => encodeURIComponent(value);

export interface RecipeListQuery {
  kind?: RecipeTargetKind | undefined;
  state?: RecipeState | undefined;
  department_id?: string | undefined;
  active?: boolean | undefined;
  search?: string | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}

export function listRecipes(query: RecipeListQuery): Promise<PageResult<RecipeListRow>> {
  return getPage<RecipeListRow>(`${RECIPES}${queryString({ ...query })}`);
}

export function getRecipeSummary(): Promise<RecipeSummary> {
  return apiClient.get<RecipeSummary>(`${RECIPES}/summary`);
}

export function getRecipe(targetId: string): Promise<RecipeDetail> {
  return apiClient.get<RecipeDetail>(`${RECIPES}/${id(targetId)}`);
}

export function saveRecipe(targetId: string, body: RecipeSaveBody, idempotencyKey: string): Promise<RecipeSaveResult> {
  return apiClient.put<RecipeSaveResult>(`${RECIPES}/${id(targetId)}`, body, { headers: { 'Idempotency-Key': idempotencyKey } });
}

export function listRecipeVersions(targetId: string, query: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<RecipeVersionSummary>> {
  return getPage<RecipeVersionSummary>(`${RECIPES}/${id(targetId)}/versions${queryString({ ...query })}`);
}

export function getRecipeReview(versionId: string): Promise<RecipeReview> {
  return apiClient.get<RecipeReview>(`${VERSIONS}/${id(versionId)}`);
}

/** `GET /api/inventory/recipe-rates` row (8.3; `recipe.view` + `purchase.view`). */
export interface RecipeRate {
  item_id: string;
  rate_per_base: Money | null;
  rate_date: string | null;
}

export function getRecipeRates(itemIds: string[]): Promise<RecipeRate[]> {
  return apiClient.get<RecipeRate[]>(`/api/inventory/recipe-rates${queryString({ item_ids: itemIds.join(',') })}`);
}

export interface RecipeChangeQuery {
  status?: 'PENDING' | 'DECIDED' | undefined;
  mine?: boolean | undefined;
  limit?: number | undefined;
  cursor?: string | null | undefined;
}

export function listRecipeChanges(query: RecipeChangeQuery): Promise<PageResult<RecipeChangeRow>> {
  return getPage<RecipeChangeRow>(`/api/inventory/recipe-changes${queryString({ ...query })}`);
}

/** Where a decision came from (P1a `X-Notification-Id` / `X-Notification-Channel`). */
export interface NotificationLink {
  id: string;
  channel: 'LIVE' | 'CENTRE' | 'PUSH';
}

export function decideRecipeChange(versionId: string, body: DecisionBody, notification?: NotificationLink): Promise<RecipeReview> {
  return apiClient.post<RecipeReview>(
    `${VERSIONS}/${id(versionId)}/decision`,
    body,
    notification ? { headers: { 'X-Notification-Id': notification.id, 'X-Notification-Channel': notification.channel } } : {},
  );
}

export function withdrawRecipeChange(versionId: string): Promise<RecipeReview> {
  return apiClient.post<RecipeReview>(`${VERSIONS}/${id(versionId)}/withdraw`, {});
}

/**
 * The item's pack variants (`GET /api/inventory/pack-variants?item_id=`,
 * `pack_variant.view`): the editor's unit select (active only) and the
 * review's "the pack is now 12" note (re-check N-4).
 */
export function listItemPacks(itemId: string, activeOnly: boolean): Promise<PackVariantView[]> {
  return apiClient.get<PackVariantView[]>(`/api/inventory/pack-variants${queryString({ item_id: itemId, ...(activeOnly ? { active: true } : {}) })}`);
}

/** POS-6 7.1 query: `from` / `to` ISO instants (≤ 31 days); `include_fixed` false by default (P6-7, NIT-11). */
export interface SoldWithoutRecipeQuery {
  from: string;
  to: string;
  kind?: 'NO_RECIPE' | 'NO_LOCATION' | undefined;
  include_fixed?: boolean | undefined;
}

/** `GET /api/inventory/sales-without-recipe` (`recipe.view`): Ready lines that deducted nothing, by size / add-on. */
export function listSoldWithoutRecipe(query: SoldWithoutRecipeQuery): Promise<SoldWithoutRecipe> {
  return apiClient.get<SoldWithoutRecipe>(`/api/inventory/sales-without-recipe${queryString({ ...query, include_fixed: query.include_fixed ? true : undefined })}`);
}
