import { ApiError, SERVER_UNREACHABLE_MESSAGE } from '../../lib/api-client';
import type { PermissionInfo } from './types';

function listOf(codes: unknown, catalog: readonly PermissionInfo[]): string {
  if (!Array.isArray(codes) || codes.length === 0) return 'some permissions';
  return codes
    .map(code => {
      const known = catalog.find(item => item.code === code);
      return `“${known ? known.label : String(code)}”`;
    })
    .join(', ');
}

/** 409 ROLE_CHANGED: someone else saved this role while it was open here. */
export function isRoleChanged(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'ROLE_CHANGED';
}

/** Message for a failed permission read or save (role matrix or a user's overrides). */
export function describePermissionError(error: unknown, catalog: readonly PermissionInfo[] = []): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  switch (error.code) {
    case 'NETWORK_ERROR':
      return SERVER_UNREACHABLE_MESSAGE;
    case 'UNKNOWN_PERMISSION':
      return `The server does not know ${listOf(error.details?.codes, catalog)}. Reload the page and try again.`;
    case 'OWNER_ONLY_PERMISSION':
      return `${listOf(error.details?.codes, catalog)} can only belong to Owners and cannot be given or blocked here.`;
    case 'PERMISSION_REQUIRES': {
      const missing = Array.isArray(error.details?.missing) ? (error.details.missing as { code?: unknown; requires?: unknown }[]) : [];
      if (missing.length === 0) return 'Some permissions need others that are not ticked. Tick what they need and try again.';
      const parts = missing.map(entry => `${listOf([entry.code], catalog)} needs ${listOf(entry.requires, catalog)}`);
      return `${parts.join('; ')}. Tick what they need and try again.`;
    }
    case 'MANAGER_ONLY_PERMISSION':
      return `${listOf(error.details?.codes, catalog)} can only belong to the Owner and the Manager (Sirf Owner aur Manager). Untick it for other roles and save again.`;
    case 'STATION_KDS_ONLY':
      return 'Department screens can only have Kitchen screen permissions. Untick the others and save again.';
    case 'ROLE_NOT_EDITABLE':
      return 'The Owner role always has every permission and cannot be changed.';
    case 'ROLE_CHANGED':
      return 'Someone else changed this role in the meantime, so nothing was saved. Your ticks are still on the screen. Loading it again shows the latest version and drops your own unsaved changes.';
    case 'ROLE_NAME_TAKEN':
      return 'Another role already has this name. Choose another one.';
    case 'ROLE_IN_USE': {
      const users = Array.isArray(error.details?.users) ? error.details.users.map(String).join(', ') : '';
      return `Active people still have this role${users ? `: ${users}` : ''}. Give them another role first (Users → Edit).`;
    }
    case 'ROLE_INACTIVE':
      return 'This role is switched off. Choose an active role, or switch it on first.';
    case 'ROLE_NOT_FOUND':
      return 'This role no longer exists. Go back to the list of roles.';
    case 'OWNER_PERMISSIONS_FIXED':
      return 'An Owner always has every permission, so their permissions cannot be changed.';
    case 'USER_NOT_FOUND':
      return 'This user no longer exists. Close this dialog and refresh the list.';
    case 'VALIDATION_ERROR':
      return error.issues?.[0]?.message ?? error.message;
  }
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.status === 403) return 'Only an Owner can change permissions.';
  return error.message;
}
