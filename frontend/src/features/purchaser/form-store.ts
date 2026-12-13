import { PUR1_FORM_PREFIX } from '../../lib/pending-send-owner';
import { safeStorageGet, safeStorageSet } from '../../lib/safe-storage';
import type { PaymentValue } from './extra-types';
import type { StoredSlot } from './use-photo-slots';

/**
 * The half-entered purchase form survives the 30-minute idle logout
 * (pur-1-contract 13.4): kept in sessionStorage under
 * `itp.pur1.form.<poId|purchaseId>` on every change, restored after he signs
 * in again, cleared on success and on sign-out (21). It holds only what he typed, the ids of
 * uploaded photos and the retry keys — no token, no server data.
 */
export const FORM_STORE_PREFIX = PUR1_FORM_PREFIX;

export interface StoredLine {
  quantity: string;
  rate: string;
}

export interface StoredForm {
  v: 1;
  /** The purchaser who typed it; another login in the same tab never sees it. */
  userId: string;
  /** The one Idempotency-Key of this form (8.8), created when the form opened. */
  formKey: string;
  /** Set once a draft exists (after "Save draft" or for an edited draft): later saves are PUT. */
  purchaseId: string | null;
  revision: number | null;
  shopMode: 'list' | 'typed';
  supplier: { id: string; name: string } | null;
  shopName: string;
  purchasedOn: string;
  billNo: string;
  payment: PaymentValue;
  /** By pack variant id, so the entries follow a changed PO (409 PO_CHANGED re-maps by pack). */
  lines: Record<string, StoredLine>;
  noBill: boolean;
  noBillReason: string;
  note: string;
  photos: StoredSlot[];
}

export function formStoreKey(id: string): string {
  return `${FORM_STORE_PREFIX}${id}`;
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function loadStoredForm(id: string, userId: string): StoredForm | null {
  const target = storage();
  if (!target) return null;
  const raw = safeStorageGet(target, formStoreKey(id));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredForm>;
    if (parsed.v !== 1 || parsed.userId !== userId || typeof parsed.formKey !== 'string') return null;
    return parsed as StoredForm;
  } catch {
    return null;
  }
}

export function saveStoredForm(id: string, form: StoredForm): void {
  const target = storage();
  if (target) safeStorageSet(target, formStoreKey(id), JSON.stringify(form));
}

export function clearStoredForm(...ids: readonly (string | null | undefined)[]): void {
  const target = storage();
  if (!target) return;
  for (const id of ids) {
    if (!id) continue;
    try {
      target.removeItem(formStoreKey(id));
    } catch {
      // Best-effort only.
    }
  }
}
