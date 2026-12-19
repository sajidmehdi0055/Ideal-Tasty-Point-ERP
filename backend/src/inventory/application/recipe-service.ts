import { hasPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import {
  batchRecipeSaveSchema, duplicateLines, recipeChangesQuerySchema, recipeDecisionSchema, recipeIdSchema, recipeListQuerySchema, recipeRatesQuerySchema,
  recipeSaveSchema, recipeVersionsQuerySchema, recipeWithdrawSchema, type RecipeSaveInput, type RecipeTargetRef,
} from '../domain/recipe.js';
import { RECIPE_GROUP_ERRORS, recipeGroupSetSchema, type RecipeGroup } from '../domain/recipe-group.js';
import { BranchNamedListService } from './branch-named-list-service.js';
import type { RecipeAccess, RecipeRepository } from './recipe-repository.js';

const targetNotFound = () => new AppError(404, 'RECIPE_TARGET_NOT_FOUND', 'Menu size, add-on or WIP item not found');
const versionNotFound = () => new AppError(404, 'RECIPE_VERSION_NOT_FOUND', 'Recipe version not found');

/** A path id: not a uuid -> the same 404 as an unknown one (nothing leaked). */
function pathId(value: unknown, notFound: () => AppError): string {
  const parsed = recipeIdSchema.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
}

/**
 * RCP-1 recipes (docs/engineering/rcp-1-prd-0-contract.md 8.3, 8.4): login ->
 * permission (403) -> Idempotency-Key and body (400) -> branch (404) ->
 * rules (409). The role used for every rule is read from the caller's user
 * row by the repository, never the session's label (8.1, M-1).
 *
 * Mahir 5.3: the detail, save and versions of a target take its kind
 * (`MENU` for /recipes/:id, `BATCH` for /batch-recipes/:itemId); one set of
 * methods serves both, only the save body differs.
 */
export class RecipeService {
  constructor(private readonly repository: RecipeRepository) {}

  private access(auth: AuthContext): RecipeAccess {
    return {
      withCost: hasPermission(auth, 'purchase.view'),
      canManage: hasPermission(auth, 'recipe.manage'),
      canApprove: hasPermission(auth, 'recipe.approve'),
    };
  }

  async list(query: unknown, context: unknown) {
    const auth = requirePermission(context, 'recipe.view');
    return this.repository.list(recipeListQuerySchema.parse(query ?? {}), auth);
  }

  async summary(context: unknown) {
    const auth = requirePermission(context, 'recipe.view');
    return this.repository.summary(auth);
  }

  async detail(kind: RecipeTargetRef['kind'], targetId: unknown, context: unknown) {
    const auth = requirePermission(context, 'recipe.view');
    const detail = await this.repository.detail({ kind, id: pathId(targetId, targetNotFound) }, auth, this.access(auth));
    if (!detail) throw targetNotFound();
    return detail;
  }

  /** 8.3 PUT: `replay` answers the stored version as it is now (Idempotent-Replay: true). */
  async save(kind: RecipeTargetRef['kind'], targetId: unknown, body: unknown, keyHeader: string | string[] | undefined, context: unknown) {
    const auth = requirePermission(context, 'recipe.manage');
    const key = idempotencyKeyOf(keyHeader);
    const input: RecipeSaveInput = kind === 'BATCH' ? batchRecipeSaveSchema.parse(body) : recipeSaveSchema.parse(body);
    const duplicate = duplicateLines(input.lines);
    if (duplicate) throw new AppError(400, 'DUPLICATE_RECIPE_ITEM', 'The same stock item is in the recipe twice; keep one line', { lines: duplicate });
    if (input.base_version_id !== null && !input.change_note) throw new AppError(400, 'CHANGE_NOTE_REQUIRED', 'Write the reason for the change');
    const target = pathId(targetId, targetNotFound);
    const hash = requestHash(`${kind === 'BATCH' ? 'BATCH_RECIPE' : 'RECIPE'}:${target}`, body);
    return this.repository.save({ kind, id: target }, input, { key, hash }, auth, this.access(auth));
  }

  async versions(kind: RecipeTargetRef['kind'], targetId: unknown, query: unknown, context: unknown) {
    const auth = requirePermission(context, 'recipe.view');
    const input = recipeVersionsQuerySchema.parse(query ?? {});
    const page = await this.repository.versions({ kind, id: pathId(targetId, targetNotFound) }, input, auth);
    if (!page) throw targetNotFound();
    return page;
  }

  async review(versionId: unknown, context: unknown) {
    const auth = requirePermission(context, 'recipe.view');
    const review = await this.repository.review(pathId(versionId, versionNotFound), auth, this.access(auth));
    if (!review) throw versionNotFound();
    return review;
  }

  /** 8.4: every change with recipe.approve (Owner); only his own with recipe.manage (or `mine=true`). */
  async changes(query: unknown, context: unknown) {
    const auth = hasPermission(requirePermission(context, 'recipe.view'), 'recipe.approve')
      ? requirePermission(context, 'recipe.approve')
      : requirePermission(context, 'recipe.manage');
    const input = recipeChangesQuerySchema.parse(query ?? {});
    const onlyOf = input.mine || !hasPermission(auth, 'recipe.approve') ? auth.userId : null;
    return this.repository.changes(input, onlyOf, auth);
  }

  async decide(versionId: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'recipe.approve');
    const input = recipeDecisionSchema.parse(body);
    return this.repository.decide(pathId(versionId, versionNotFound), input, auth, this.access(auth));
  }

  async withdraw(versionId: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'recipe.manage');
    recipeWithdrawSchema.parse(body ?? {});
    return this.repository.withdraw(pathId(versionId, versionNotFound), auth, this.access(auth));
  }

  /**
   * 5.2 (contract 3.1): set or clear the group of a recipe (size, add-on or batch); recipe.manage, no approval.
   * Idempotent by value: the same group again answers it and writes nothing.
   */
  async setGroup(kind: RecipeTargetRef['kind'], targetId: unknown, body: unknown, context: unknown) {
    const auth = requirePermission(context, 'recipe.manage');
    const input = recipeGroupSetSchema.parse(body);
    return this.repository.setGroup({ kind, id: pathId(targetId, targetNotFound) }, input.group_id, auth);
  }

  /** 5.2: the recipe groups list (recipe.view to see, recipe.manage to create, rename, switch off / on). */
  groups(): BranchNamedListService<RecipeGroup> {
    return new BranchNamedListService(this.repository.groups ?? null,
      { label: 'Recipe groups', view: 'recipe.view', manage: 'recipe.manage', errors: RECIPE_GROUP_ERRORS });
  }

  /** 8.3: rates need recipe.view and purchase.view (403 without either). */
  async rates(query: unknown, context: unknown) {
    const auth = requirePermission(requirePermission(context, 'recipe.view'), 'purchase.view');
    const input = recipeRatesQuerySchema.parse(query ?? {});
    return this.repository.rates([...new Set(input.item_ids)], auth);
  }
}
