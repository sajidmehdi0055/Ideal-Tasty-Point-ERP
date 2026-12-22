import { apiClient, downloadCsv } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type {
  PurchaseListQuery,
  PurchaseOrderInput,
  PurchaseOrderListQuery,
  PurchaseOrderPatch,
  PurchaseOrderStatus,
  PurchaseOrderStatusCounts,
  PurchaseOrderSummary,
  PurchaseOrderView,
  PurchaseRecordInput,
  PurchaseRecordView,
  PurchaseSummary,
  RateComparisonQuery,
  RateComparisonResult,
} from './types';

const PURCHASES_PATH = '/api/inventory/purchases';
const PURCHASE_ORDERS_PATH = '/api/inventory/purchase-orders';

// Master-data reads are owned by their master features; re-exported so the
// purchasing screens (and their tests' `vi.mock('../api')`) keep one import.
export { listSuppliers } from '../suppliers/api';
export { listBrands } from '../catalog-settings/brands/api';
export { listPackVariants } from '../catalog-settings/pack-variants/api';

/**
 * `GET /api/inventory/purchases` — one page of the branch's purchases, newest
 * purchase date first, with names; filters and search run on the server.
 * `summary: true` adds the whole-history figures (X-Purchase-Summary).
 */
export async function listPurchasePage(
  query: PurchaseListQuery = {},
): Promise<PageResult<PurchaseRecordView> & { summary: PurchaseSummary | null }> {
  const page = await getPage<PurchaseRecordView>(`${PURCHASES_PATH}${queryString({ ...query })}`);
  const header = page.headers.get('X-Purchase-Summary');
  return { rows: page.rows, nextCursor: page.nextCursor, summary: header ? (JSON.parse(header) as PurchaseSummary) : null };
}

/** `POST /api/inventory/purchases` (purchase.record). Create-only: there is no edit or void endpoint. */
export function createPurchase(input: PurchaseRecordInput): Promise<PurchaseRecordView> {
  return apiClient.post<PurchaseRecordView>(PURCHASES_PATH, input);
}

const comparisonQuery = (query: RateComparisonQuery) =>
  queryString({ item_id: query.item_id, brand_id: query.brand_id, pack_variant_id: query.pack_variant_id, date_from: query.date_from, date_to: query.date_to });

/** `GET /api/inventory/purchases/rate-comparison?item_id&brand_id&pack_variant_id[&date_from&date_to]` (purchase.view). */
export function getRateComparison(query: RateComparisonQuery): Promise<RateComparisonResult> {
  return apiClient.get<RateComparisonResult>(`${PURCHASES_PATH}/rate-comparison${comparisonQuery(query)}`);
}

/** Mahir 4.4 Part B: the same comparison as a CSV file. */
export function downloadRateComparisonCsv(query: RateComparisonQuery): Promise<{ blob: Blob; filename: string }> {
  return downloadCsv(`${PURCHASES_PATH}/rate-comparison/export.csv${comparisonQuery(query)}`, 'rate-comparison.csv');
}

/** `GET /api/inventory/purchase-orders[?status=]` — every matching PO (no paging), for pickers. */
export function listPurchaseOrders(query: { status?: PurchaseOrderStatus } = {}): Promise<PurchaseOrderSummary[]> {
  const suffix = query.status ? `?status=${encodeURIComponent(query.status)}` : '';
  return apiClient.get<PurchaseOrderSummary[]>(`${PURCHASE_ORDERS_PATH}${suffix}`);
}

/**
 * `GET /api/inventory/purchase-orders` — one page with server filters and
 * search (ADR-0021). `summary: true` adds the count per status (tiles).
 */
export async function listPurchaseOrderPage(
  query: PurchaseOrderListQuery = {},
): Promise<PageResult<PurchaseOrderSummary> & { counts: PurchaseOrderStatusCounts | null }> {
  const page = await getPage<PurchaseOrderSummary>(`${PURCHASE_ORDERS_PATH}${queryString({ ...query })}`);
  const header = page.headers.get('X-Purchase-Order-Summary');
  return { rows: page.rows, nextCursor: page.nextCursor, counts: header ? (JSON.parse(header) as PurchaseOrderStatusCounts) : null };
}

export function getPurchaseOrder(id: string): Promise<PurchaseOrderView> {
  return apiClient.get<PurchaseOrderView>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}`);
}

export function createPurchaseOrder(input: PurchaseOrderInput): Promise<PurchaseOrderView> {
  return apiClient.post<PurchaseOrderView>(PURCHASE_ORDERS_PATH, input);
}

export function updatePurchaseOrder(id: string, patch: PurchaseOrderPatch): Promise<PurchaseOrderView> {
  return apiClient.patch<PurchaseOrderView>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}`, patch);
}

/** Only an ISSUED order (no receipts) can be cancelled; the reason is mandatory. */
export function cancelPurchaseOrder(id: string, reason: string): Promise<PurchaseOrderView> {
  return apiClient.post<PurchaseOrderView>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}/cancel`, { reason });
}

/** Only a PARTIALLY_RECEIVED order can be closed (short-closed); the reason is mandatory. */
export function closePurchaseOrder(id: string, reason: string): Promise<PurchaseOrderView> {
  return apiClient.post<PurchaseOrderView>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}/close`, { reason });
}
