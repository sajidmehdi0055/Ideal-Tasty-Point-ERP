import type { ItemCategory } from '../domain/item-category.js';
import type { BranchNamedListRepository } from './branch-named-list-service.js';

/** Item categories of the caller's branch (Mahir 4.1, contract 5.1): the branch named list of item_category. */
export type ItemCategoryRepository = BranchNamedListRepository<ItemCategory>;
