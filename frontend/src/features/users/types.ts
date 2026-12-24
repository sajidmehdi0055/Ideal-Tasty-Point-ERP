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
  /** Not sent with `custom_role_id`: the server takes the base of that role. */
  role?: Role;
  /** Mahir 7.1: a custom role. */
  custom_role_id?: string;
  /** ADR-0019 D-02: required for a Kitchen user, never sent for other roles. */
  kitchen_location_id?: string;
  /** POS-2 5.4: required for a Department screen (STATION), never sent for other roles. */
  pos_department_id?: string;
  temporary_password: string;
}

export interface UpdateUserInput {
  display_name?: string;
  role?: Role;
  /** Mahir 7.1: a custom role (the server sets `role` to its base); null = back to the built-in role. */
  custom_role_id?: string | null;
  active?: boolean;
  /** ADR-0019 D-02: the Kitchen user's kitchen (required when the role changes to Kitchen). */
  kitchen_location_id?: string;
  /** POS-2 5.4: the Department screen's department (required when the role changes to STATION). */
  pos_department_id?: string;
}

/** Contract field rules: username 3–50 of letters, digits, `.`, `_`, `-`; display name 1–100 (trimmed). */
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 50;
export const USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;
export const DISPLAY_NAME_MAX_LENGTH = 100;
