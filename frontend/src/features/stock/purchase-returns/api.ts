import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type {
  PurchaseReturnDraft,
  PurchaseReturnInput,
  PurchaseReturnListQuery,
  PurchaseReturnSummary,
  PurchaseReturnTotals,
  PurchaseReturnView,
} from './types';

export const PURCHASE_RETURNS_PATH = '/api/inventory/purchase-returns';
export const PURCHASE_RETURN_SUMMARY_HEADER = 'X-Purchase-Return-Summary';

/** `GET …/draft?receipt_id=` (purchase.return): what can still go back, with the server's per-pack value. */
export function getPurchaseReturnDraft(receiptId: string): Promise<PurchaseReturnDraft> {
  return apiClient.get<PurchaseReturnDraft>(`${PURCHASE_RETURNS_PATH}/draft${queryString({ receipt_id: receiptId })}`);
}

/**
 * `POST /api/inventory/purchase-returns` (purchase.return). One
 * `Idempotency-Key` per form: a retry of the same body returns the same return.
 */
export function createPurchaseReturn(input: PurchaseReturnInput, idempotencyKey: string): Promise<PurchaseReturnView> {
  return apiClient.post<PurchaseReturnView>(PURCHASE_RETURNS_PATH, input, { headers: { 'Idempotency-Key': idempotencyKey } });
}

/** `GET …/:id` (receipt.view + purchase.view): one saved return. */
export function getPurchaseReturn(id: string): Promise<PurchaseReturnView> {
  return apiClient.get<PurchaseReturnView>(`${PURCHASE_RETURNS_PATH}/${encodeURIComponent(id)}`);
}

/** `GET /api/inventory/purchase-returns` (receipt.view + purchase.view) — one page, newest first. */
export async function listPurchaseReturnPage(
  query: PurchaseReturnListQuery = {},
): Promise<PageResult<PurchaseReturnSummary> & { totals: PurchaseReturnTotals | null }> {
  const page = await getPage<PurchaseReturnSummary>(`${PURCHASE_RETURNS_PATH}${queryString({ ...query })}`);
  const header = page.headers.get(PURCHASE_RETURN_SUMMARY_HEADER);
  return { rows: page.rows, nextCursor: page.nextCursor, totals: header ? (JSON.parse(header) as PurchaseReturnTotals) : null };
}
