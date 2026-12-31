import { apiClient } from '../../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../../lib/paging';
import * as brandsApi from '../../catalog-settings/brands/api';
import * as packVariantsApi from '../../catalog-settings/pack-variants/api';
import * as purchasingApi from '../../purchasing/api';
import { getSupplierTotal } from '../../purchasing/supplier-ledger/api';
import * as suppliersApi from '../../suppliers/api';
import * as itemsApi from '../../items/api';
import { fetchBytes, uploadBytes } from '../../../shared/files/file-transfer';
import * as purchaseBillsApi from '../purchase-bills/api';
import type { Item } from '../../items/types';
import type { RateComparisonQuery, RateComparisonResult } from '../../purchasing/types';
import type {
  BillFile,
  Brand,
  GoodsReceipt,
  GoodsReceiptCounts,
  GoodsReceiptListQuery,
  GoodsReceiptInput,
  GoodsReceiptSummary,
  MoneyAccount,
  PackVariant,
  PurchaseOrder,
  PurchaseOrderSummary,
  Supplier,
} from './types';

const RECEIPTS_PATH = '/api/inventory/receipts';

/**
 * `GET /api/inventory/receipts` — one page with server filters and search
 * (ADR-0021 batch 2). `summary: true` adds the tile numbers.
 */
export async function listReceiptPage(
  query: GoodsReceiptListQuery = {},
): Promise<PageResult<GoodsReceiptSummary> & { counts: GoodsReceiptCounts | null }> {
  const page = await getPage<GoodsReceiptSummary>(`${RECEIPTS_PATH}${queryString({ ...query })}`);
  const header = page.headers.get('X-Receipt-Summary');
  return { rows: page.rows, nextCursor: page.nextCursor, counts: header ? (JSON.parse(header) as GoodsReceiptCounts) : null };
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

// Reads owned by other features, narrowed to the fields receiving uses. They
// stay exported here so the receiving screens (and their tests'
// `vi.mock('../api')`) keep one import.

/** `GET /api/inventory/purchase-orders` (po.view). All statuses; the form keeps the open ones. */
export function listPurchaseOrders(): Promise<PurchaseOrderSummary[]> {
  return purchasingApi.listPurchaseOrders();
}

/** `GET /api/inventory/purchase-orders/:id` — current lines with received / pending / excess (po.view). */
export function getPurchaseOrder(id: string): Promise<PurchaseOrder> {
  return purchasingApi.getPurchaseOrder(id);
}

/** `GET /api/inventory/suppliers` (supplier.view, required by receipt.view). */
export function listSuppliers(): Promise<Supplier[]> {
  return suppliersApi.listSuppliers();
}

/** `GET /api/inventory/pack-variants` — branch-scoped (pack_variant.view). */
export function listPackVariants(): Promise<PackVariant[]> {
  return packVariantsApi.listPackVariants();
}

/** `GET /api/inventory/brands` (brand.view). */
export function listBrands(): Promise<Brand[]> {
  return brandsApi.listBrands();
}

/** `GET /api/inventory/purchases/rate-comparison` (purchase.view): the last rate of this item + brand + pack (Mahir 4.1 F-4). */
export function getRateComparison(query: RateComparisonQuery): Promise<RateComparisonResult> {
  return purchasingApi.getRateComparison(query);
}

/** `GET /api/inventory/items/:id?levels=true` (stock.view): the item's average cost now (Mahir 4.1 F-4, item.cost.view). */
export function getItemWithLevels(id: string): Promise<Item> {
  return itemsApi.getItem(id, { levels: true });
}

// --- Mahir 4.2 purchase bill (contract 5.3, 5.4) ---

function billFilesPath(billId: string): string {
  return `${purchaseBillsApi.PURCHASE_BILLS_PATH}/${encodeURIComponent(billId)}/files`;
}

/** The supplier's total balance before this bill (Mahir 4.4: supplier.balance.total or supplier.balance.view). */
export function getSupplierBalance(supplierId: string): Promise<string> {
  return getSupplierTotal(supplierId);
}

/** `GET /api/inventory/purchase-bills/payment-accounts` (receipt.create + purchase.view): the active banks and wallets for the money given (Mahir 10.4a). */
export async function getPaymentAccounts(): Promise<MoneyAccount[]> {
  return (await apiClient.get<{ accounts: MoneyAccount[] }>(`${purchaseBillsApi.PURCHASE_BILLS_PATH}/payment-accounts`)).accounts;
}

/** `POST /api/inventory/purchase-bills/:id/files` — the file's bytes as the body (receipt.create + purchase.view). `201 BillFile`. */
export function uploadBillFile(billId: string, body: Blob, mediaType: string, idempotencyKey: string): Promise<BillFile> {
  return uploadBytes<BillFile>(billFilesPath(billId), body, mediaType, idempotencyKey);
}

/** `GET /api/inventory/purchase-bills/:id/files/:fileId` — the file's bytes (receipt.view + purchase.view). */
export function fetchBillFile(billId: string, fileId: string): Promise<Blob> {
  return fetchBytes(`${billFilesPath(billId)}/${encodeURIComponent(fileId)}`);
}
