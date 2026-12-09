import { apiClient } from '../../lib/api-client';
import type {
  Brand,
  PackVariant,
  PurchaseOrder,
  PurchaseOrderInput,
  PurchaseOrderPatch,
  PurchaseOrderStatus,
  PurchaseOrderSummary,
  PurchaseRecord,
  PurchaseRecordInput,
  RateComparisonQuery,
  RateComparisonResult,
  Supplier,
} from './types';

const SUPPLIERS_PATH = '/api/inventory/suppliers';
const BRANDS_PATH = '/api/inventory/brands';
const PACK_VARIANTS_PATH = '/api/inventory/pack-variants';
const PURCHASES_PATH = '/api/inventory/purchases';
const PURCHASE_ORDERS_PATH = '/api/inventory/purchase-orders';

/** `GET /api/inventory/suppliers` — every supplier (active and inactive), ordered by name (supplier.view). */
export function listSuppliers(): Promise<Supplier[]> {
  return apiClient.get<Supplier[]>(SUPPLIERS_PATH);
}

/** `GET /api/inventory/brands` (brand.view). */
export function listBrands(): Promise<Brand[]> {
  return apiClient.get<Brand[]>(BRANDS_PATH);
}

/** `GET /api/inventory/pack-variants` — every pack variant of the branch (pack_variant.view). */
export function listPackVariants(): Promise<PackVariant[]> {
  return apiClient.get<PackVariant[]>(PACK_VARIANTS_PATH);
}

/**
 * `GET /api/inventory/purchases` — the branch's whole purchase history, newest
 * purchase date first. The endpoint takes no query parameters (no filter, no paging).
 */
export function listPurchases(): Promise<PurchaseRecord[]> {
  return apiClient.get<PurchaseRecord[]>(PURCHASES_PATH);
}

/** `POST /api/inventory/purchases` (purchase.record). Create-only: there is no edit or void endpoint. */
export function createPurchase(input: PurchaseRecordInput): Promise<PurchaseRecord> {
  return apiClient.post<PurchaseRecord>(PURCHASES_PATH, input);
}

/** `GET /api/inventory/purchases/rate-comparison?item_id&brand_id&pack_variant_id` (purchase.view). */
export function getRateComparison(query: RateComparisonQuery): Promise<RateComparisonResult> {
  const params = new URLSearchParams({
    item_id: query.item_id,
    brand_id: query.brand_id,
    pack_variant_id: query.pack_variant_id,
  });
  return apiClient.get<RateComparisonResult>(`${PURCHASES_PATH}/rate-comparison?${params.toString()}`);
}

/** `GET /api/inventory/purchase-orders[?status=]` — the only filter the server accepts. */
export function listPurchaseOrders(query: { status?: PurchaseOrderStatus } = {}): Promise<PurchaseOrderSummary[]> {
  const suffix = query.status ? `?status=${encodeURIComponent(query.status)}` : '';
  return apiClient.get<PurchaseOrderSummary[]>(`${PURCHASE_ORDERS_PATH}${suffix}`);
}

export function getPurchaseOrder(id: string): Promise<PurchaseOrder> {
  return apiClient.get<PurchaseOrder>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}`);
}

export function createPurchaseOrder(input: PurchaseOrderInput): Promise<PurchaseOrder> {
  return apiClient.post<PurchaseOrder>(PURCHASE_ORDERS_PATH, input);
}

export function updatePurchaseOrder(id: string, patch: PurchaseOrderPatch): Promise<PurchaseOrder> {
  return apiClient.patch<PurchaseOrder>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}`, patch);
}

/** Only an ISSUED order (no receipts) can be cancelled; the reason is mandatory. */
export function cancelPurchaseOrder(id: string, reason: string): Promise<PurchaseOrder> {
  return apiClient.post<PurchaseOrder>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}/cancel`, { reason });
}

/** Only a PARTIALLY_RECEIVED order can be closed (short-closed); the reason is mandatory. */
export function closePurchaseOrder(id: string, reason: string): Promise<PurchaseOrder> {
  return apiClient.post<PurchaseOrder>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}/close`, { reason });
}
