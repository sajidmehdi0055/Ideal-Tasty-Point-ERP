import type { ItemCategory } from '../domain/item-category.js';
import { ITEM_CATEGORY_ERRORS } from '../domain/item-category.js';
import { BranchNamedListService } from './branch-named-list-service.js';
import type { ItemCategoryRepository } from './item-category-repository.js';

/** Item categories (Mahir 4.1, contract 5.1): list with item.view, create and edit with item.edit. */
export const itemCategoryService = (repository: ItemCategoryRepository | null) => new BranchNamedListService<ItemCategory>(repository,
  { label: 'Item categories', view: 'item.view', manage: 'item.edit', errors: ITEM_CATEGORY_ERRORS });
