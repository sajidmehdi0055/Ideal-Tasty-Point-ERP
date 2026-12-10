import { safeStorageGet } from './safe-storage';

/**
 * The POS send kept for a reload (sessionStorage `pos.pending_send`,
 * pos-2-contract.md 11.7) belongs to the user and branch that pressed Send
 * (review fix S-MINOR-3, contract 20). This small shell-side part lets the
 * sign-in code drop it without importing the POS feature chunk: it is removed
 * on sign-out and when a different user signs in on this browser tab.
 */
export const PENDING_SEND_KEY = 'pos.pending_send';

function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function clearPendingSendStorage(): void {
  try {
    session()?.removeItem(PENDING_SEND_KEY);
  } catch {
    // Best-effort only.
  }
}

/** The owner recorded in the kept send, or null when there is none (or it cannot be read). */
function pendingOwner(): { userId?: unknown; branchId?: unknown } | null {
  const store = session();
  const raw = store ? safeStorageGet(store, PENDING_SEND_KEY) : null;
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as { userId?: unknown; branchId?: unknown } | null;
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

/** Removes the kept send unless it belongs to exactly this user and branch. */
export function keepPendingSendOnlyFor(userId: string, branchId: string): void {
  const owner = pendingOwner();
  if (owner && (owner.userId !== userId || owner.branchId !== branchId)) clearPendingSendStorage();
}
