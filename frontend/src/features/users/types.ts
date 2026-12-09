import type { CurrentUser, Role } from '../../lib/auth-types';

/**
 * `UserSummary` from docs/engineering/identity-1a-contract.md. The 1B contract
 * adds `permissions` only to the auth answers, so it is not expected here.
 */
export interface UserSummary extends Omit<CurrentUser, 'permissions'> {
  active: boolean;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateUserInput {
  username: string;
  display_name: string;
  role: Role;
  temporary_password: string;
}

export interface UpdateUserInput {
  display_name?: string;
  role?: Role;
  active?: boolean;
}

/** Contract field rules: username 3–50 of letters, digits, `.`, `_`, `-`; display name 1–100 (trimmed). */
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 50;
export const USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;
export const DISPLAY_NAME_MAX_LENGTH = 100;
