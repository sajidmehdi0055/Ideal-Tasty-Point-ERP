import { z } from 'zod';
import { AppError } from '../../errors.js';
import { idSchema } from '../../platform/validation/schemas.js';
import type { NamedListEntry, NamedListErrors } from './branch-named-list.js';

/**
 * Mahir parity slice 5.2 recipe groups (docs/engineering/mahir-5.2-recipe-tools-contract.md 1, 3.1): a branch named
 * list (Biryani, Pizza, BBQ) shared in code with the item categories; one optional group per recipe head, set
 * insert-only (menu_recipe_group_assignment), no version and no approval.
 */
export type RecipeGroup = NamedListEntry<'recipe_count'>;

/** A recipe's group as the recipe answers show it. */
export interface RecipeGroupRef { id: string; name: string; active: boolean }

export const RECIPE_GROUP_ERRORS: NamedListErrors = {
  duplicate: existingId => new AppError(409, 'DUPLICATE_RECIPE_GROUP_NAME', 'A recipe group with this name already exists',
    existingId ? { existing_id: existingId } : {}),
  notFound: () => new AppError(404, 'RECIPE_GROUP_NOT_FOUND', 'Recipe group not found'),
};

/** 409 RECIPE_GROUP_INACTIVE: a switched-off group is never given to a recipe. */
export const recipeGroupInactive = () => new AppError(409, 'RECIPE_GROUP_INACTIVE', 'A switched-off recipe group cannot be given to a recipe');

/** PUT /recipes/:targetId/group and /batch-recipes/:itemId/group: a group of the branch, or null for "No group". */
export const recipeGroupSetSchema = z.object({ group_id: idSchema.nullable() }).strict();
export type RecipeGroupSetInput = z.infer<typeof recipeGroupSetSchema>;

/** The list filter `group_id`: a group, or `none` for recipes without a group. */
export const recipeGroupFilterSchema = z.union([z.literal('none'), idSchema]);
