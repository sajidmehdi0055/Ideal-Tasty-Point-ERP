import { apiClient } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';
import type { ItemCategory, ItemCategoryPatch } from './types';

const BASE_PATH = '/api/inventory/item-categories';

/** `GET /api/inventory/item-categories[?active=&search=]` (item.view): the branch's categories. */
export function listItemCategories(query: { active?: boolean; search?: string } = {}): Promise<ItemCategory[]> {
  return apiClient.get<ItemCategory[]>(`${BASE_PATH}${queryString({ active: query.active, search: query.search?.trim() })}`);
}

/** `POST` (item.edit). 409 DUPLICATE_ITEM_CATEGORY_NAME when the name is taken in the branch. */
export function createItemCategory(input: { name: string }): Promise<ItemCategory> {
  return apiClient.post<ItemCategory>(BASE_PATH, input);
}

/** `PATCH /:id { name?, active? }` (item.edit). */
export function updateItemCategory(id: string, patch: ItemCategoryPatch): Promise<ItemCategory> {
  return apiClient.patch<ItemCategory>(`${BASE_PATH}/${encodeURIComponent(id)}`, patch);
}
