import { ApiError, apiClient, getAccessToken, refreshSession, SERVER_UNREACHABLE_MESSAGE } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import type { PurchaseListQuery } from './extra-types';
import type {
  AssignedOrder,
  AssignedOrderRow,
  PhotoRef,
  PoPurchases,
  Purchase,
  PurchaseCreateInput,
  PurchaseListSummary,
  PurchaserOption,
  PurchaseRow,
  PurchaseSaveInput,
  ReceivablePurchases,
  ShopOption,
} from './types';

/** Purchaser API (pur-1-contract 8.3 – 8.14). Every path is under /api/purchaser. */
export const PURCHASER_API = '/api/purchaser';
const enc = encodeURIComponent;

/** 8.3 My orders (purchaser.po.view). */
export function listMyOrders(): Promise<AssignedOrderRow[]> {
  return apiClient.get<AssignedOrderRow[]>(`${PURCHASER_API}/orders`);
}

/** 8.4 One of my open assigned orders, with prices / stock only when the permissions are held (keys absent otherwise). */
export function getMyOrder(poId: string): Promise<AssignedOrder> {
  return apiClient.get<AssignedOrder>(`${PURCHASER_API}/orders/${enc(poId)}`);
}

/** 8.5 Active suppliers by name (purchaser.purchase.record). */
export function searchShops(search: string, limit = 20): Promise<ShopOption[]> {
  return apiClient.get<ShopOption[]>(`${PURCHASER_API}/shops${queryString({ search, limit })}`);
}

/** 8.8 Record (submit: true) or start a draft (submit: false). One Idempotency-Key per form (13.4). */
export function createPurchase(input: PurchaseCreateInput, idempotencyKey: string): Promise<Purchase> {
  return apiClient.post<Purchase>(`${PURCHASER_API}/purchases`, input, { headers: { 'Idempotency-Key': idempotencyKey } });
}

/** 8.9 Save my draft (revision checked: 409 PURCHASE_STALE). */
export function saveDraft(id: string, input: PurchaseSaveInput): Promise<Purchase> {
  return apiClient.put<Purchase>(`${PURCHASER_API}/purchases/${enc(id)}`, input);
}

/** 8.10 Submit my stored draft. */
export function submitDraft(id: string, revision: number): Promise<Purchase> {
  return apiClient.post<Purchase>(`${PURCHASER_API}/purchases/${enc(id)}/submit`, { revision });
}

/** 8.11 Cancel: a draft (reason null) or a submitted purchase (reason 3 … 300). */
export function cancelPurchase(id: string, reason: string | null): Promise<Purchase> {
  return apiClient.post<Purchase>(`${PURCHASER_API}/purchases/${enc(id)}/cancel`, { reason });
}

/** 8.11 Manager link to a goods receipt (purchaser.purchase.manage). */
export function linkReceipt(id: string, goodsReceiptId: string): Promise<Purchase> {
  return apiClient.post<Purchase>(`${PURCHASER_API}/purchases/${enc(id)}/link-receipt`, { goods_receipt_id: goodsReceiptId });
}

/** 8.12 One page of purchases; `summary: true` adds the X-Purchaser-Purchase-Summary header (scope=all only). */
export async function listPurchases(
  query: PurchaseListQuery = {},
): Promise<PageResult<PurchaseRow> & { summary: PurchaseListSummary | null }> {
  const page = await getPage<PurchaseRow>(`${PURCHASER_API}/purchases${queryString({ ...query })}`);
  const header = page.headers.get('X-Purchaser-Purchase-Summary');
  let summary: PurchaseListSummary | null = null;
  if (header) {
    try {
      summary = JSON.parse(header) as PurchaseListSummary;
    } catch {
      summary = null;
    }
  }
  return { rows: page.rows, nextCursor: page.nextCursor, summary };
}

/** 8.12 One purchase: own (any state) or view_all (submitted ones). */
export function getPurchase(id: string): Promise<Purchase> {
  return apiClient.get<Purchase>(`${PURCHASER_API}/purchases/${enc(id)}`);
}

/** 8.12 The PO page tab (purchaser.purchase.view_all). */
export function getPoPurchases(poId: string): Promise<PoPurchases> {
  return apiClient.get<PoPurchases>(`${PURCHASER_API}/purchase-orders/${enc(poId)}`);
}

/** 8.13 The PO's submitted purchases for the receive dialog (receipt.create). */
export function getReceivable(poId: string): Promise<ReceivablePurchases> {
  return apiClient.get<ReceivablePurchases>(`${PURCHASER_API}/purchase-orders/${enc(poId)}/receivable`);
}

/** 8.14 Active purchasers of the branch for the assign picker (po.assign). */
export function listPurchasers(): Promise<PurchaserOption[]> {
  return apiClient.get<PurchaserOption[]>(`${PURCHASER_API}/purchasers`);
}

// ---------------------------------------------------------------------------
// Photos (7.1, 7.5, 8.6, 8.7): the image is the request body, and a photo is
// read as bytes. The shared JSON client cannot do either (it always sends
// JSON and parses JSON), so these two calls use fetch with the session's
// bearer token, and refresh it once on a 401 like the client does.
// ---------------------------------------------------------------------------

async function errorFrom(response: Response): Promise<ApiError> {
  let body: Record<string, unknown> | undefined;
  try {
    const text = await response.text();
    body = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
  } catch {
    body = undefined;
  }
  if (!body && response.status >= 500) return new ApiError(response.status, 'NETWORK_ERROR', SERVER_UNREACHABLE_MESSAGE);
  const retryAfter = response.headers.get('Retry-After');
  const details = { ...(body ?? {}), ...(retryAfter !== null ? { retry_after: retryAfter } : {}) };
  return new ApiError(
    response.status,
    typeof body?.error === 'string' ? body.error : 'UNKNOWN_ERROR',
    typeof body?.message === 'string' ? body.message : 'Something went wrong.',
    undefined,
    details,
  );
}

async function authorizedFetch(path: string, init: RequestInit, retried = false): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getAccessToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', SERVER_UNREACHABLE_MESSAGE);
  }
  if (response.status === 401 && !retried) {
    const error = await errorFrom(response.clone());
    if (error.code === 'UNAUTHENTICATED') {
      await refreshSession();
      return authorizedFetch(path, init, true);
    }
  }
  return response;
}

/** 8.6 Upload one photo's bytes (purchaser.purchase.record). `201 { photo }`, `200` on a replay of the same key. */
export async function uploadPhoto(body: Blob, mediaType: string, idempotencyKey: string): Promise<PhotoRef> {
  const response = await authorizedFetch(`${PURCHASER_API}/photos`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': mediaType, 'Idempotency-Key': idempotencyKey },
  });
  if (!response.ok) throw await errorFrom(response);
  const answer = (await response.json()) as { photo: PhotoRef };
  return answer.photo;
}

/**
 * 8.7 A photo's bytes. `cache: 'no-store'` (7.5, review MINOR-1): nothing is
 * kept by the browser's HTTP cache; the screen holds an object URL in memory
 * only (photo-url.ts).
 */
export async function fetchPhoto(id: string): Promise<Blob> {
  const response = await authorizedFetch(`${PURCHASER_API}/photos/${enc(id)}`, { method: 'GET', cache: 'no-store' });
  if (!response.ok) throw await errorFrom(response);
  return response.blob();
}
