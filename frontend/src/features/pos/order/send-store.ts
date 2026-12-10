import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import type { AddLinesBody, CreateOrderBody } from '../types';

/**
 * The send in progress (docs/engineering/pos-2-contract.md 11.7): the
 * `Idempotency-Key` and the exact body are kept in sessionStorage from the
 * moment Send is pressed until the server's answer, so a reload during a send
 * can retry it safely (the same key and body get the first answer, never a
 * second order). Cleared on success and on any 4xx answer.
 */
export const PENDING_SEND_KEY = 'pos.pending_send';

export type PendingSend =
  | { key: string; kind: 'CREATE'; orderId: null; label: string; body: CreateOrderBody }
  | { key: string; kind: 'ADD_LINES'; orderId: string; label: string; body: AddLinesBody };

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingSend(pending: PendingSend): void {
  const store = storage();
  if (store) safeStorageSet(store, PENDING_SEND_KEY, JSON.stringify(pending));
}

export function loadPendingSend(): PendingSend | null {
  const store = storage();
  const raw = store ? safeStorageGet(store, PENDING_SEND_KEY) : null;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingSend> | null;
    if (!value || typeof value.key !== 'string' || (value.kind !== 'CREATE' && value.kind !== 'ADD_LINES') || typeof value.body !== 'object') {
      return null;
    }
    return value as PendingSend;
  } catch {
    return null;
  }
}

export function clearPendingSend(): void {
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(PENDING_SEND_KEY);
  } catch {
    // Best-effort only.
  }
}

/** The counter this device sells at (11.2, O-15: chosen once per device until POS-3's shift). */
export const COUNTER_STORAGE_KEY = 'pos.counter_id';

export function loadCounterId(): string | null {
  try {
    return safeStorageGet(window.localStorage, COUNTER_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveCounterId(counterId: string): void {
  try {
    safeStorageSet(window.localStorage, COUNTER_STORAGE_KEY, counterId);
  } catch {
    // Best-effort only.
  }
}
