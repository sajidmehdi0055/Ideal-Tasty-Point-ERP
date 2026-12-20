import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type {
  PurchaseDemandCounts,
  PurchaseDemandInput,
  PurchaseDemandItemLevels,
  PurchaseDemandListQuery,
  PurchaseDemandSummary,
  PurchaseDemandView,
} from './types';

export const PURCHASE_DEMANDS_PATH = '/api/inventory/purchase-demands';
export const PURCHASE_DEMAND_SUMMARY_HEADER = 'X-Purchase-Demand-Summary';
const demandPath = (id: string) => `${PURCHASE_DEMANDS_PATH}/${encodeURIComponent(id)}`;

/** `GET /api/inventory/purchase-demands` (purchase.demand.view) — one page, newest first, with the open counts header. */
export async function listPurchaseDemandPage(
  query: PurchaseDemandListQuery = {},
): Promise<PageResult<PurchaseDemandSummary> & { counts: PurchaseDemandCounts | null }> {
  const page = await getPage<PurchaseDemandSummary>(`${PURCHASE_DEMANDS_PATH}${queryString({ ...query })}`);
  const header = page.headers.get(PURCHASE_DEMAND_SUMMARY_HEADER);
  return { rows: page.rows, nextCursor: page.nextCursor, counts: header ? (JSON.parse(header) as PurchaseDemandCounts) : null };
}

/**
 * `GET /api/inventory/purchase-demands/item-levels?item_ids=` (item.view + stock.view or
 * purchase.demand.create; PKQ-146): Stock / Reorder level / Suggested of the items on the
 * demand form, base unit, no price.
 */
export function getPurchaseDemandItemLevels(itemIds: string[]): Promise<PurchaseDemandItemLevels[]> {
  return apiClient.get<PurchaseDemandItemLevels[]>(`${PURCHASE_DEMANDS_PATH}/item-levels${queryString({ item_ids: itemIds.join(',') })}`);
}

/** `GET /api/inventory/purchase-demands/:id` — lines with the server-derived progress. */
export function getPurchaseDemand(id: string): Promise<PurchaseDemandView> {
  return apiClient.get<PurchaseDemandView>(demandPath(id));
}

/** `POST /api/inventory/purchase-demands` (purchase.demand.create). One `Idempotency-Key` per form. */
export function createPurchaseDemand(input: PurchaseDemandInput, idempotencyKey: string): Promise<PurchaseDemandView> {
  return apiClient.post<PurchaseDemandView>(PURCHASE_DEMANDS_PATH, input, { headers: { 'Idempotency-Key': idempotencyKey } });
}

/** `POST …/cancel` — its writer while nothing is ordered or rejected, or po.manage (O-12). */
export async function cancelPurchaseDemand(id: string, reason: string): Promise<void> {
  await apiClient.post<unknown>(`${demandPath(id)}/cancel`, { reason });
}

/** `POST …/lines/:lineId/reject` (po.manage): closes the line's whole open remainder; final (D-6). */
export function rejectPurchaseDemandLine(id: string, lineId: string, reason: string): Promise<PurchaseDemandView> {
  return apiClient.post<PurchaseDemandView>(`${demandPath(id)}/lines/${encodeURIComponent(lineId)}/reject`, { reason });
}
