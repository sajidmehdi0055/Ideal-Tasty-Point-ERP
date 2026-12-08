import { ApiError, SERVER_UNREACHABLE_MESSAGE } from '../../lib/api-client';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../lib/auth-types';
import { formatDateTime } from '../../lib/format';
import { lockedOutNotice } from '../../lib/auth';

/** Login screen errors (Identity 1A contract: 401 INVALID_CREDENTIALS, 423 ACCOUNT_LOCKED). */
export function describeLoginError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong.';
  if (error.code === 'NETWORK_ERROR') return SERVER_UNREACHABLE_MESSAGE;
  if (error.code === 'INVALID_CREDENTIALS') return 'Wrong username or password.';
  if (error.code === 'ACCOUNT_LOCKED') {
    const lockedUntil = error.details?.locked_until;
    const until = typeof lockedUntil === 'string' && lockedUntil ? ` until ${formatDateTime(lockedUntil)}` : '';
    return `This account is locked${until} after too many wrong passwords. Try again then, or ask an Owner to reset the password.`;
  }
  return error.message;
}

export interface ChangePasswordValues {
  current: string;
  next: string;
  repeat: string;
}

export interface ChangePasswordErrors {
  current?: string;
  next?: string;
  repeat?: string;
  /** Not tied to one field (e.g. server unreachable). */
  form?: string;
}

const TOO_SHORT = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
const UNCHANGED = 'The new password must be different from the current one.';

/** Client-side checks before `POST /api/auth/change-password`; the server checks again. */
export function validateChangePassword({ current, next, repeat }: ChangePasswordValues): ChangePasswordErrors {
  const errors: ChangePasswordErrors = {};
  if (!current) errors.current = 'Enter your current password.';
  if (!next) errors.next = 'Enter a new password.';
  else if (next.length < PASSWORD_MIN_LENGTH) errors.next = TOO_SHORT;
  else if (next.length > PASSWORD_MAX_LENGTH) errors.next = `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
  else if (current && next === current) errors.next = UNCHANGED;
  if (!repeat) errors.repeat = 'Repeat the new password.';
  else if (next && repeat !== next) errors.repeat = 'The two new passwords do not match.';
  return errors;
}

/** Server answers from `POST /api/auth/change-password`, placed on the field they belong to. */
export function mapChangePasswordError(error: unknown): ChangePasswordErrors {
  if (!(error instanceof ApiError)) return { form: 'Something went wrong.' };
  switch (error.code) {
    case 'INVALID_CREDENTIALS':
      return { current: 'The current password is wrong.' };
    case 'PASSWORD_TOO_SHORT':
      return { next: `This password is too short. ${TOO_SHORT}` };
    case 'PASSWORD_UNCHANGED':
      return { next: UNCHANGED };
    case 'VALIDATION_ERROR': {
      const errors: ChangePasswordErrors = {};
      for (const issue of error.issues ?? []) {
        if (issue.path[0] === 'current_password') errors.current = issue.message;
        if (issue.path[0] === 'new_password') errors.next = issue.message;
      }
      return Object.keys(errors).length > 0 ? errors : { form: error.message };
    }
    case 'NETWORK_ERROR':
      return { form: SERVER_UNREACHABLE_MESSAGE };
    case 'ACCOUNT_LOCKED':
      // The AuthProvider signs the user out and the Login screen explains it; this only shows if the form is still open.
      return { form: lockedOutNotice(error.details?.locked_until) };
    default:
      return { form: error.message };
  }
}
