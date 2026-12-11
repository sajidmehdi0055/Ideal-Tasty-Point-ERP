import { ApiError } from '../../../lib/api-client';

/**
 * Shared by Send, Pay & Send and pay later (pos-2-contract 11.7, pos-3-contract
 * 13.4): an answer that does not come in this time shows "Retry" (the same key
 * and body get the first result, never a second order or payment).
 */
export const SEND_TIMEOUT_MS = 20_000;

/** Network error, timeout or 5xx: the request may or may not have arrived — retry with the same key and body. */
export function retryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' || error.status === 0 || error.status >= 500;
}

export function withTimeout<T>(promise: Promise<T>, ms: number = SEND_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ApiError(0, 'TIMEOUT', 'The server did not answer in time. Retry sends the same request again safely.')),
      ms,
    );
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
