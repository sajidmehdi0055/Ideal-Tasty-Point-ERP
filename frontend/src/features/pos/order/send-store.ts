import { clearPendingSendStorage, keepPendingSendOnlyFor, PENDING_SEND_KEY } from '../../../lib/pending-send-owner';
import { safeStorageGet, safeStorageSet } from '../../../lib/safe-storage';
import type { AddLinesBody, CreateOrderBody, PaymentInput } from '../types';

/**
 * The send in progress (docs/engineering/pos-2-contract.md 11.7): the
 * `Idempotency-Key` and the exact body are kept in sessionStorage from the
 * moment Send is pressed until the server's answer, so a reload during a send
 * can retry it safely (the same key and body get the first answer, never a
 * second order). Cleared on success and on any 4xx answer. It carries the
 * user and branch that pressed Send (review fix S-MINOR-3, contract 20): an
 * entry of anyone else is ignored and removed, and sign-out / a different
 * user's sign-in remove it (lib/pending-send-owner.ts).
 */
export { PENDING_SEND_KEY };

interface PendingOwner {
  userId: string;
  branchId: string;
}

export type PendingSend = PendingOwner &
  (
    // Mahir 1.7 (F-1): `printAfter` = "Send & Print": the unpaid bill prints once the send succeeds (also after a retry or a reload).
    | { key: string; kind: 'CREATE'; orderId: null; label: string; body: CreateOrderBody; printAfter?: true }
    | { key: string; kind: 'ADD_LINES'; orderId: string; label: string; body: AddLinesBody }
    // POS-3 13.9: Pay & Send and pay later are kept the same way (the key and the exact body with the payment).
    | { key: string; kind: 'PAY_AND_SEND'; orderId: null; label: string; body: CreateOrderBody & { payment: PaymentInput } }
    | { key: string; kind: 'PAY'; orderId: string; label: string; body: PaymentInput }
  );

export type PendingPay = Extract<PendingSend, { kind: 'PAY_AND_SEND' | 'PAY' }>;
const KINDS = new Set(['CREATE', 'ADD_LINES', 'PAY_AND_SEND', 'PAY']);

export function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingSend(pending: PendingSend): void {
  const store = storage();
  if (store) safeStorageSet(store, PENDING_SEND_KEY, JSON.stringify(withoutApproverPassword(pending)));
}

/**
 * Mahir 1.8 (mahir-1.8-discount-popup-contract.md 4 S-4, 9 F-6): a copy of the send without the approver's password
 * (`approver.password`, `discount.approver.password`); the user name stays, so a retry with the same key asks only
 * for the password again (409 `APPROVER_PASSWORD_REQUIRED`). Used at the storage boundary and for a send kept for Retry.
 */
export function withoutApproverPassword<T extends PendingSend>(pending: T): T {
  return { ...pending, body: stripBody(pending.body) };
}

function stripBody<B>(body: B): B {
  if (!isRecord(body)) return body;
  const copy: Record<string, unknown> = { ...body };
  if (isRecord(copy.approver)) copy.approver = withoutPassword(copy.approver);
  if (isRecord(copy.discount) && isRecord(copy.discount.approver)) copy.discount = { ...copy.discount, approver: withoutPassword(copy.discount.approver) };
  return copy as B;
}

function withoutPassword(approver: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...approver };
  delete rest.password;
  return rest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The kept send of this user and branch; an entry of anyone else (or without an owner) is removed. */
export function loadPendingSend(owner: PendingOwner): PendingSend | null {
  keepPendingSendOnlyFor(owner.userId, owner.branchId);
  const store = storage();
  const raw = store ? safeStorageGet(store, PENDING_SEND_KEY) : null;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<PendingSend> | null;
    if (!value || typeof value.key !== 'string' || !KINDS.has(String(value.kind)) || typeof value.body !== 'object') {
      return null;
    }
    return value as PendingSend;
  } catch {
    return null;
  }
}

export function clearPendingSend(): void {
  clearPendingSendStorage();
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
