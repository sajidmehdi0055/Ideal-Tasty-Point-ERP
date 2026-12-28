import type { LoginResult } from './auth-types';
import { COPY_AGE_HEADER, noteCopyAge } from './copy-status';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly issues?: { path: (string | number)[]; message: string }[],
    /** The whole JSON error body, for codes that carry extra fields (e.g. 423 `ACCOUNT_LOCKED` → `locked_until`). */
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** "(409 · CODE)" suffix the approved design shows after inline server errors, for support. */
export function codeSuffix(error: ApiError): string {
  return `(${error.status} · ${error.code})`;
}

interface ErrorBody {
  error: string;
  message?: string;
  issues?: { path: (string | number)[]; message: string }[];
}

export const SERVER_UNREACHABLE_MESSAGE = 'Could not reach the server. Check that the backend is running, then try again.';

function describeStatus(status: number): string {
  switch (status) {
    case 400:
      return 'The request was invalid.';
    case 401:
      return 'Not signed in.';
    case 403:
      return 'You do not have permission to do this.';
    case 404:
      return 'Not found.';
    default:
      return 'Something went wrong.';
  }
}

// ---------------------------------------------------------------------------
// Session (Identity 1A, docs/engineering/identity-1a-contract.md "Frontend
// behaviour"). The access token lives only in this module's memory — never in
// localStorage/sessionStorage. The refresh token is an HttpOnly cookie the
// browser sends to /api/auth/* by itself.
// ---------------------------------------------------------------------------

export const AUTH_PATH_PREFIX = '/api/auth/';
export const REFRESH_PATH = '/api/auth/refresh';

/** How the API client tells the AuthProvider about session changes it discovers. */
export interface AuthSessionHooks {
  /** A refresh succeeded (new token already stored here); update the signed-in user. */
  onRefreshed: (result: LoginResult) => void;
  /** A 401 could not be fixed by a refresh: show the Login screen. */
  onSessionEnded: () => void;
  /** Some API answered 403 `PASSWORD_CHANGE_REQUIRED`: show the change-password screen. */
  onPasswordChangeRequired: () => void;
}

let accessToken: string | null = null;
/** TEST SERVER ONLY (test_login): whose login this tab shows; the browser's one cookie may already be another user's. */
let testUserId: string | null = null;
let hooks: AuthSessionHooks | null = null;
let refreshInFlight: Promise<LoginResult> | null = null;
/** Bumped on sign-out, so a refresh that was already running cannot sign the user back in. */
let sessionEpoch = 0;

export function setAuthSessionHooks(next: AuthSessionHooks | null): void {
  hooks = next;
}

export function setAccessToken(token: string | null, testUser: string | null = null): void {
  testUserId = testUser;
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

/** Changes on every sign-out: session caches (lib/master-data.ts) drop what an earlier session read. */
export function getSessionEpoch(): number {
  return sessionEpoch;
}

/** Forget the access token and cancel the effect of any refresh still running. */
export function clearSession(): void {
  testUserId = null;
  accessToken = null;
  sessionEpoch += 1;
}

/**
 * `POST /api/auth/refresh`, shared: concurrent callers get the same request,
 * so the rotating refresh cookie is presented only once. Stores the new
 * access token and tells the AuthProvider. Rejects with the ApiError
 * (401 `SESSION_EXPIRED`, or `NETWORK_ERROR` when the server is unreachable).
 */
export function refreshSession(): Promise<LoginResult> {
  if (refreshInFlight) return refreshInFlight;
  const epoch = sessionEpoch;
  const attempt = (async () => {
    const { data } = await withRefreshLock(() => send<LoginResult>(REFRESH_PATH, { method: 'POST' }, false));
    if (epoch !== sessionEpoch) throw new ApiError(401, 'SESSION_EXPIRED', 'Signed out.');
    // Another tab opened somebody else: a request of this tab's screen must not go out under his name.
    if (data.test_login && testUserId !== null && testUserId !== data.user.id) throw new ApiError(401, 'SESSION_EXPIRED', 'Another user is signed in now.');
    accessToken = data.access_token;
    if (data.test_login) testUserId = data.user.id;
    hooks?.onRefreshed(data);
    return data;
  })();
  const shared: Promise<LoginResult> = attempt.finally(() => {
    if (refreshInFlight === shared) refreshInFlight = null;
  });
  refreshInFlight = shared;
  return shared;
}

/**
 * A POST to an /api/auth/ route that rotates the refresh cookie and answers
 * like a login (P1b `POST /api/auth/session/approval-phone`). It runs under
 * the same cross-tab refresh lock and after any refresh in flight, so no tab
 * presents a cookie this call rotated away; the new access token is stored and
 * the AuthProvider told, exactly as after a refresh. No automatic refresh
 * inside (the lock is not re-entrant): a 401 is the caller's to show.
 */
export async function rotateSessionVia<T extends LoginResult>(path: string): Promise<T> {
  if (refreshInFlight) await refreshInFlight.catch(() => undefined);
  const epoch = sessionEpoch;
  const { data } = await withRefreshLock(() => send<T>(path, { method: 'POST' }, false));
  if (epoch !== sessionEpoch) throw new ApiError(401, 'SESSION_EXPIRED', 'Signed out.');
  accessToken = data.access_token;
  hooks?.onRefreshed(data);
  return data;
}

export const REFRESH_LOCK_NAME = 'itp-erp-auth-refresh';

/**
 * Refresh-token rotation ends the whole session when an old refresh cookie is
 * used twice, and every tab shares the cookie jar. The Web Locks API makes
 * tabs refresh one after another, so a second tab sends the cookie the first
 * one already rotated. Without `navigator.locks` (old browsers, jsdom) only
 * the in-tab single flight above applies.
 */
function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks && typeof locks.request === 'function') return locks.request(REFRESH_LOCK_NAME, () => task());
  return task();
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  return (await send<T>(path, init, true)).data;
}

/** Names the client always sets itself; a caller can never replace them (any letter case). */
const CLIENT_OWNED_HEADERS = new Set(['authorization', 'content-type']);

function callerHeaders(extra: Record<string, string> | undefined): Record<string, string> {
  if (!extra) return {};
  return Object.fromEntries(Object.entries(extra).filter(([name]) => !CLIENT_OWNED_HEADERS.has(name.toLowerCase())));
}

async function send<T>(path: string, init: RequestInit, allowRefresh: boolean): Promise<{ data: T; headers: Headers; status: number }> {
  const tokenUsed = accessToken;
  const headers: Record<string, string> = {};
  // Only when there is a body: Fastify rejects an empty body declared as JSON.
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (tokenUsed) headers.Authorization = `Bearer ${tokenUsed}`;
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      // Caller headers first, without Authorization / Content-Type: the client's own values always win.
      headers: { ...callerHeaders(init.headers as Record<string, string> | undefined), ...headers },
      // The refresh cookie is scoped to /api/auth; send it with those calls.
      ...(path.startsWith(AUTH_PATH_PREFIX) ? { credentials: 'same-origin' as const } : {}),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', SERVER_UNREACHABLE_MESSAGE);
  }
  // Only the VPS's copy sends it (ADR-0028); some test doubles have no headers at all.
  noteCopyAge((response.headers as Headers | undefined)?.get(COPY_AGE_HEADER));

  if (response.status === 204) return { data: undefined as T, headers: response.headers, status: 204 };
  // A conditional GET (If-None-Match, lib/master-data.ts) whose copy is still current: no body.
  if (response.status === 304) return { data: undefined as T, headers: response.headers, status: 304 };

  const text = await response.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    // A 5xx without a JSON body did not come from the ERP API (e.g. the Vite
    // dev proxy or a gateway when the backend is down): report it as such.
    if (response.status >= 500) throw new ApiError(response.status, 'NETWORK_ERROR', SERVER_UNREACHABLE_MESSAGE);
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'The server returned an unexpected response.');
  }
  // Same for an empty 5xx body: the ERP API always sends a JSON error body.
  if (body === undefined && response.status >= 500) {
    throw new ApiError(response.status, 'NETWORK_ERROR', SERVER_UNREACHABLE_MESSAGE);
  }

  if (!response.ok) {
    const errorBody = (body ?? {}) as Partial<ErrorBody>;
    const error = new ApiError(
      response.status,
      errorBody.error ?? 'UNKNOWN_ERROR',
      errorBody.message ?? describeStatus(response.status),
      errorBody.issues,
      body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : undefined,
    );

    if (allowRefresh && error.status === 401 && error.code === 'UNAUTHENTICATED' && path !== REFRESH_PATH) {
      // Another call already refreshed while this one was on the way: just repeat it.
      if (accessToken && accessToken !== tokenUsed) return send<T>(path, init, false);
      try {
        await refreshSession();
      } catch (refreshError) {
        // Server unreachable: say so, and keep the user signed in (the cookie may still be valid).
        if (refreshError instanceof ApiError && refreshError.code === 'NETWORK_ERROR') throw refreshError;
        clearSession();
        hooks?.onSessionEnded();
        throw error;
      }
      return send<T>(path, init, false);
    }

    if (error.status === 403 && error.code === 'PASSWORD_CHANGE_REQUIRED') hooks?.onPasswordChangeRequired();
    throw error;
  }

  return { data: body as T, headers: response.headers, status: response.status };
}

export const apiClient = {
  get: <T>(path: string) => request<T>(path, { method: 'GET' }),
  /** Same as `get`, plus the response headers (e.g. `X-Result-Truncated` on capped lists). */
  getWithHeaders: <T>(path: string) => send<T>(path, { method: 'GET' }, true),
  /**
   * Conditional GET (ADR-0021 D): with the ETag of the copy held, the server
   * answers `304` (no body) while that copy is current. `data` is undefined
   * on a 304.
   */
  getConditional: <T>(path: string, etag: string | null) =>
    send<T>(path, { method: 'GET', ...(etag ? { headers: { 'If-None-Match': etag } } : {}) }, true),
  /**
   * `body` may be left out for endpoints that take none (e.g. `/api/auth/refresh`).
   * `options.headers` adds request headers, e.g. `Idempotency-Key` on `POST /api/inventory/receipts`.
   */
  post: <T>(path: string, body?: unknown, options: { headers?: Record<string, string> } = {}) =>
    request<T>(path, {
      method: 'POST',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(options.headers ? { headers: options.headers } : {}),
    }),
  patch: <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  /** `options.headers` as for `post` (RCP-1: `Idempotency-Key` on `PUT /api/inventory/recipes/:targetId`). */
  put: <T>(path: string, body: unknown, options: { headers?: Record<string, string> } = {}) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body), ...(options.headers ? { headers: options.headers } : {}) }),
  /** A write that also needs the answer's headers (POS-1: `X-Menu-Version` on every menu save). */
  writeWithHeaders: <T>(method: 'POST' | 'PATCH' | 'PUT', path: string, body: unknown) =>
    send<T>(path, { method, body: JSON.stringify(body) }, true),
};

/**
 * A CSV body as a file through `fetch` (the JSON client cannot read it), with one refresh on an expired token.
 * Shared by the POS reports (orders, day report) and the wastage export (mahir-5.5 contract 5).
 */
export async function downloadCsv(path: string, fallbackName: string): Promise<{ blob: Blob; filename: string }> {
  const attempt = async () => {
    const token = getAccessToken();
    return fetch(path, { method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  };
  let response: Response;
  try {
    response = await attempt();
    if (response.status === 401) {
      await refreshSession();
      response = await attempt();
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, 'NETWORK_ERROR', 'The server could not be reached. Check the network and try again.');
  }
  if (!response.ok) {
    let body: { error?: string; message?: string } = {};
    try {
      body = (await response.json()) as typeof body;
    } catch {
      // not JSON
    }
    throw new ApiError(response.status, body.error ?? 'UNKNOWN_ERROR', body.message ?? 'The CSV could not be made.', undefined, body as Record<string, unknown>);
  }
  const disposition = response.headers.get('Content-Disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  return { blob: await response.blob(), filename: match?.[1] ?? fallbackName };
}

/** Hands a downloaded file to the browser ("Save as" with its name). */
export function saveDownload({ blob, filename }: { blob: Blob; filename: string }): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
