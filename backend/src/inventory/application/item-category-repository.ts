import type { AuthContext } from '../../auth/context.js';
import type { ItemCategory, ItemCategoryInput, ItemCategoryListQuery, ItemCategoryPatch } from '../domain/item-category.js';

/** Item categories of the caller's branch (Mahir 4.1, contract 5.1); another branch's category is not found. */
export interface ItemCategoryRepository {
  /** 409 DUPLICATE_ITEM_CATEGORY_NAME (with existing_id) when the branch has the name already (any case). */
  create(input: ItemCategoryInput, auth: AuthContext): Promise<ItemCategory>;
  /** Null when missing or in another branch; the same values write nothing. 409 DUPLICATE_ITEM_CATEGORY_NAME on a taken name. */
  update(id: string, patch: ItemCategoryPatch, auth: AuthContext): Promise<ItemCategory | null>;
  list(query: ItemCategoryListQuery, auth: AuthContext): Promise<ItemCategory[]>;
}
