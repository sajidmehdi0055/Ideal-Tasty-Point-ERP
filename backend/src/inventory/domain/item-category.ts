import { AppError } from '../../errors.js';
import type { NamedListEntry, NamedListErrors } from './branch-named-list.js';

/**
 * Item categories (Mahir parity slice 4.1, contract D-12, 5.1): a branch named list (branch-named-list.ts, shared
 * with the recipe groups of 5.2). Same shape and guards as the brand master, plus branch.
 */
export {
  namedListInputSchema as itemCategoryInputSchema, namedListPatchSchema as itemCategoryPatchSchema,
  namedListIdSchema as itemCategoryIdSchema, namedListQuerySchema as itemCategoryListQuerySchema,
  type NamedListInput as ItemCategoryInput, type NamedListPatch as ItemCategoryPatch, type NamedListQuery as ItemCategoryListQuery,
} from './branch-named-list.js';

/** `item_count`: items of the branch in this category (active or not). */
export type ItemCategory = NamedListEntry<'item_count'>;

export const ITEM_CATEGORY_ERRORS: NamedListErrors = {
  duplicate: existingId => new AppError(409, 'DUPLICATE_ITEM_CATEGORY_NAME', 'A category with this name already exists',
    existingId ? { existing_id: existingId } : {}),
  notFound: () => new AppError(404, 'ITEM_CATEGORY_NOT_FOUND', 'Item category not found'),
};
