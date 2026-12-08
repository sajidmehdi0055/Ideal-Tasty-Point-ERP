import { ApiError, SERVER_UNREACHABLE_MESSAGE } from '../../lib/api-client';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../lib/auth-types';
import { formatDateTime } from '../../lib/format';
import type { BadgeTone } from '../../design-system/components';
import type { UserSummary } from './types';

/** Page-level message for a failed read or an unexpected write error on the Users screen. */
export function describeUsersError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return SERVER_UNREACHABLE_MESSAGE;
  if (error.status === 401) return 'Not signed in — your session has ended. Sign in again.';
  if (error.status === 403) return 'Only an Owner can manage users.';
  if (error.code === 'USER_NOT_FOUND' || error.status === 404) {
    return 'This user no longer exists. Close this dialog and refresh the list.';
  }
  return error.message;
}

export const PASSWORD_TOO_SHORT_MESSAGE = `This password is too short. Use at least ${PASSWORD_MIN_LENGTH} characters.`;

/** Client check for a temporary password the Owner types (create and reset). */
export function validateTemporaryPassword(password: string): string | undefined {
  if (!password) return 'Type a temporary password.';
  if (password.length < PASSWORD_MIN_LENGTH) return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  if (password.length > PASSWORD_MAX_LENGTH) return `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  return undefined;
}

export interface UserStatus {
  label: string;
  tone: BadgeTone;
}

/** Status column: Inactive, Locked until … (Asia/Karachi), or Active. */
export function userStatus(user: UserSummary, now: Date = new Date()): UserStatus {
  if (!user.active) return { label: 'Inactive', tone: 'neutral' };
  if (user.locked_until) {
    const until = new Date(user.locked_until);
    if (!Number.isNaN(until.getTime()) && until.getTime() > now.getTime()) {
      return { label: `Locked until ${formatDateTime(until)}`, tone: 'warning' };
    }
  }
  return { label: 'Active', tone: 'success' };
}
