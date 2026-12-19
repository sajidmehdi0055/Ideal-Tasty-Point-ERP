import { ApiError, getAccessToken, refreshSession, SERVER_UNREACHABLE_MESSAGE } from '../../lib/api-client';

/**
 * Raw-body uploads and byte downloads (restored from the removed Purchaser
 * photo code, git 3fc8ae6^ features/purchaser/api.ts, generalised). The
 * shared JSON client cannot do either — it always sends JSON and parses
 * JSON — so these calls use fetch with the session's bearer token and
 * refresh it once on a 401, as the client does.
 */

/** An ApiError from a failed answer; `details.retry_after` carries the Retry-After header. */
export async function errorFrom(response: Response): Promise<ApiError> {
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

/** POST the bytes as the request body (`Content-Type` = the file's type) with an `Idempotency-Key`; the JSON answer. */
export async function uploadBytes<T>(path: string, body: Blob, mediaType: string, idempotencyKey: string): Promise<T> {
  const response = await authorizedFetch(path, {
    method: 'POST',
    body,
    headers: { 'Content-Type': mediaType, 'Idempotency-Key': idempotencyKey },
  });
  if (!response.ok) throw await errorFrom(response);
  return (await response.json()) as T;
}

/** GET a file's bytes. `cache: 'no-store'`: nothing is kept in the browser's HTTP cache (file-url.ts holds an object URL in memory only). */
export async function fetchBytes(path: string): Promise<Blob> {
  const response = await authorizedFetch(path, { method: 'GET', cache: 'no-store' });
  if (!response.ok) throw await errorFrom(response);
  return response.blob();
}
