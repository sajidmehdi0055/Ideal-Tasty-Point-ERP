import { apiClient } from '../../../lib/api-client';
import { queryString } from '../../../lib/paging';
import type { ReorderRow } from './types';

/** `GET /api/inventory/reorder-list?category_id=&search=` (stock.view + po.view): every OUT / LOW / REORDER item, no paging. */
export async function getReorderList(query: { category_id?: string; search?: string } = {}): Promise<ReorderRow[]> {
  const { rows } = await apiClient.get<{ rows: ReorderRow[] }>(
    `/api/inventory/reorder-list${queryString({ category_id: query.category_id, search: query.search?.trim() })}`,
  );
  return rows;
}
