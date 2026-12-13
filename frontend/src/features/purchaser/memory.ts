import { getSessionEpoch } from '../../lib/api-client';

/**
 * What the purchaser's screens last loaded, held in memory only (PKQ-12,
 * pur-1-contract 13.2 / 13.3): a list opened before he leaves stays readable
 * in the bazaar while the tab is not reloaded. Nothing goes to storage (plain
 * HTTP, no offline storage); a sign-out (new session epoch) forgets it all.
 */
interface Remembered<T> {
  value: T;
  /** When it was read (ISO time on this device). */
  at: string;
}

const store = new Map<string, Remembered<unknown>>();
let epoch = getSessionEpoch();

function current(): Map<string, Remembered<unknown>> {
  const now = getSessionEpoch();
  if (now !== epoch) {
    epoch = now;
    store.clear();
  }
  return store;
}

export function remember<T>(key: string, value: T, at: Date = new Date()): void {
  current().set(key, { value, at: at.toISOString() });
}

export function recall<T>(key: string): Remembered<T> | undefined {
  return current().get(key) as Remembered<T> | undefined;
}

export function forget(key: string): void {
  current().delete(key);
}

/** Tests only. */
export function forgetAll(): void {
  store.clear();
}
