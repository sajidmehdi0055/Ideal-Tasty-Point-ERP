import { ApiError, codeSuffix } from '../../lib/api-client';
import { NO_PERMISSION_MESSAGE } from '../../lib/auth-types';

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

// Kept here so the many stock / purchasing screens keep their one import; the helper lives in lib/api-client.ts.
export { codeSuffix };
