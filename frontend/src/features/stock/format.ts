import { ApiError } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';

// Times are shown in the restaurant's zone regardless of the device's zone
// (UI-STOCK-001: "Times shown in Asia/Karachi").
const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Karachi',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** "03 Oct 2026, 10:12" (approved G2 format), built from parts so ICU locale quirks ("Sept") don't leak in. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = Object.fromEntries(DATE_TIME.formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}`;
}

/** Page-level message for a failed read or an unexpected write error. */
export function describeStockError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.status === 401) {
    return 'Not signed in — your session has ended. Sign in again.';
  }
  if (error.status === 403 && error.code === 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY') {
    // Owner decision Q-046: a rule for every role but Owner / Manager, not a missing permission.
    return `Only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer. ${codeSuffix(error)}`;
  }
  if (error.status === 403) {
    return NO_PERMISSION_MESSAGE;
  }
  if (error.status === 404) return 'This record no longer exists — refresh the page.';
  return error.message;
}

/** Error text for an Owner-only `active` change: a 403 there means "Owner only", not "Owner or Manager". */
export function describeActiveChangeError(error: unknown): string {
  if (error instanceof ApiError && error.status === 403) {
    return `Only the Owner can activate or deactivate locations. ${codeSuffix(error)}`;
  }
  return describeStockError(error);
}

/** "(409 · CODE)" suffix the approved design shows after inline server errors. */
export function codeSuffix(error: ApiError): string {
  return `(${error.status} · ${error.code})`;
}
