import { getPage, queryString, type PageResult } from '../../../lib/paging';
import type { PurchaseBillListQuery, PurchaseBillSummary, PurchaseBillTotals } from './types';

export const PURCHASE_BILLS_PATH = '/api/inventory/purchase-bills';
export const PURCHASE_BILL_SUMMARY_HEADER = 'X-Purchase-Bill-Summary';

/**
 * `GET /api/inventory/purchase-bills` (receipt.view + purchase.view) — one
 * page, newest first; `summary: true` adds the tile figures.
 */
export async function listPurchaseBillPage(
  query: PurchaseBillListQuery = {},
): Promise<PageResult<PurchaseBillSummary> & { totals: PurchaseBillTotals | null }> {
  const page = await getPage<PurchaseBillSummary>(`${PURCHASE_BILLS_PATH}${queryString({ ...query })}`);
  const header = page.headers.get(PURCHASE_BILL_SUMMARY_HEADER);
  return { rows: page.rows, nextCursor: page.nextCursor, totals: header ? (JSON.parse(header) as PurchaseBillTotals) : null };
}

/** The supplier's balance of 4.2 bills in the branch (contract 5.3: `summary` with `supplier_id`, `limit=1`). */
export async function getSupplierBalance(supplierId: string): Promise<string> {
  const page = await listPurchaseBillPage({ supplier_id: supplierId, limit: 1, summary: true });
  if (!page.totals) throw new Error('The server sent no bill summary.');
  return page.totals.balance_total;
}
