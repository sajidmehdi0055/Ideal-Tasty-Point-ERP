import { apiClient } from '../../../lib/api-client';
import { getMaster } from '../../../lib/master-data';
import type {
  Brand,
  GoodsReceipt,
  GoodsReceiptInput,
  GoodsReceiptSummary,
  PackVariant,
  PurchaseOrder,
  PurchaseOrderSummary,
  Supplier,
} from './types';

const RECEIPTS_PATH = '/api/inventory/receipts';
const PURCHASE_ORDERS_PATH = '/api/inventory/purchase-orders';

/** `GET /api/inventory/receipts` — branch-scoped summaries, newest receipt date first (receipt.view). */
export function listReceipts(): Promise<GoodsReceiptSummary[]> {
  return apiClient.get<GoodsReceiptSummary[]>(RECEIPTS_PATH);
}

/** `GET /api/inventory/receipts/:id` — the receipt with its lines (receipt.view). */
export function getReceipt(id: string): Promise<GoodsReceipt> {
  return apiClient.get<GoodsReceipt>(`${RECEIPTS_PATH}/${encodeURIComponent(id)}`);
}

/**
 * `POST /api/inventory/receipts` (receipt.create). Always sends the
 * `Idempotency-Key` header (README "Receipt retry protection"): the caller
 * makes one key per receive-goods form and re-sends the same key and the same
 * body when the user retries, so a retry after a lost answer never creates a
 * second receipt.
 */
export function createReceipt(input: GoodsReceiptInput, idempotencyKey: string): Promise<GoodsReceipt> {
  return apiClient.post<GoodsReceipt>(RECEIPTS_PATH, input, { headers: { 'Idempotency-Key': idempotencyKey } });
}

/** `GET /api/inventory/purchase-orders` (po.view). All statuses; the form keeps the open ones. */
export function listPurchaseOrders(): Promise<PurchaseOrderSummary[]> {
  return apiClient.get<PurchaseOrderSummary[]>(PURCHASE_ORDERS_PATH);
}

/** `GET /api/inventory/purchase-orders/:id` — current lines with received / pending / excess (po.view). */
export function getPurchaseOrder(id: string): Promise<PurchaseOrder> {
  return apiClient.get<PurchaseOrder>(`${PURCHASE_ORDERS_PATH}/${encodeURIComponent(id)}`);
}

/** `GET /api/inventory/suppliers` (supplier.view, required by receipt.view). */
export function listSuppliers(): Promise<Supplier[]> {
  return getMaster<Supplier[]>('suppliers');
}

/** `GET /api/inventory/pack-variants` — branch-scoped (pack_variant.view). */
export function listPackVariants(): Promise<PackVariant[]> {
  return apiClient.get<PackVariant[]>('/api/inventory/pack-variants');
}

/** `GET /api/inventory/brands` (brand.view). */
export function listBrands(): Promise<Brand[]> {
  return getMaster<Brand[]>('brands');
}
