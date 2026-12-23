import { z } from 'zod';

/** Mahir 4.4 (PKQ-162): ACCOUNTANT. POS-2 (pos-2-contract.md 4.1): CASHIER (own login per person) and STATION (one login per department screen, ADR-0023). */
/**
 * Every role a stored user may hold. PURCHASER is retired (Purchaser module
 * removed, owner decision 2026-12-15): kept here and in the database CHECK
 * because value lists are only widened, so an existing Purchaser user still
 * loads and signs in (with no permission); it can no longer be given to anyone.
 */
export const ROLES = ['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION', 'PURCHASER'] as const;
export type Role = typeof ROLES[number];
export const RETIRED_ROLE = 'PURCHASER' satisfies Role;
/** The roles a user can be created with or changed to (400 VALIDATION_ERROR otherwise). */
export const ASSIGNABLE_ROLES = ['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION'] as const satisfies readonly Role[];

/** Hard upper bound for every password field (identity-1a-contract.md). */
export const PASSWORD_MAX_LENGTH = 200;
export const USERNAME_PATTERN = /^[a-z0-9._-]{3,50}$/;

const noNul = (value: string) => !value.includes('\u0000');

/** Trimmed and lower-cased before the format check: usernames compare case-insensitively. */
export const usernameSchema = z.string().trim().toLowerCase()
  .regex(USERNAME_PATTERN, 'Username must be 3-50 characters: letters, digits, ".", "_" or "-"');
export const displayNameSchema = z.string().trim().min(1).max(100).refine(noNul, 'NUL characters are invalid');
export const branchIdSchema = z.string().trim().min(1).max(100).refine(noNul, 'NUL characters are invalid');
/** Length against AUTH_PASSWORD_MIN_LENGTH is checked separately (400 PASSWORD_TOO_SHORT). */
export const passwordFieldSchema = z.string().max(PASSWORD_MAX_LENGTH);

/** The login's two fields; also what an approver types on another user's screen (Mahir 1.8, verifyApprover). */
export const loginUsernameSchema = z.string().trim().toLowerCase().min(1).max(200);
export const loginPasswordSchema = z.string().min(1).max(PASSWORD_MAX_LENGTH);

export const loginSchema = z.object({
  username: loginUsernameSchema,
  password: loginPasswordSchema,
}).strict();

export const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  new_password: passwordFieldSchema,
}).strict();

export const createUserSchema = z.object({
  username: usernameSchema,
  display_name: displayNameSchema,
  /** Required without custom_role_id; with one the server takes its base, and a role sent too must equal it. */
  role: z.enum(ASSIGNABLE_ROLES).optional(),
  /** Mahir 7.1: a custom role (null = not sent). */
  custom_role_id: z.uuid().nullable().optional(),
  branch_id: branchIdSchema.optional(),
  /** ADR-0019 D-02: required for KITCHEN, refused for other roles (null = not sent). */
  kitchen_location_id: z.uuid().nullable().optional(),
  /** ADR-0023 D-01: required for STATION, refused for other roles (null = not sent). */
  pos_department_id: z.uuid().nullable().optional(),
  temporary_password: passwordFieldSchema,
}).strict().refine(value => value.role !== undefined || typeof value.custom_role_id === 'string', { path: ['role'], message: 'Choose a role' });

export const patchUserSchema = z.object({
  display_name: displayNameSchema.optional(),
  role: z.enum(ASSIGNABLE_ROLES).optional(),
  /** Mahir 7.1: a custom role (the server sets `role` to its base); null = back to the built-in role. */
  custom_role_id: z.uuid().nullable().optional(),
  active: z.boolean().optional(),
  /** ADR-0019 D-02: the Kitchen user's kitchen; null is only meaningful for a non-Kitchen role (no link). */
  kitchen_location_id: z.uuid().nullable().optional(),
  /** ADR-0023 D-01: the department screen's department; null is only meaningful for a non-STATION role. */
  pos_department_id: z.uuid().nullable().optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');

export const resetPasswordSchema = z.object({ temporary_password: passwordFieldSchema }).strict();
export const userIdSchema = z.uuid();

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type PatchUserInput = z.infer<typeof patchUserSchema>;

/** Stored user row. password_hash never leaves the identity module. */
export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  branch_id: string;
  /** ADR-0019 D-02: set exactly for KITCHEN users. */
  kitchen_location_id: string | null;
  /** Name of that location (read-only, joined). */
  kitchen_location_name: string | null;
  /** ADR-0023 D-01: set exactly for STATION users (the department screen's department). */
  pos_department_id: string | null;
  /** Name of that department (read-only, joined). */
  pos_department_name: string | null;
  /** Mahir 7.1: the custom role whose permission list applies; `role` is its base. Null = the built-in role itself. */
  custom_role_id: string | null;
  /** Name of that role (read-only, joined). */
  custom_role_name: string | null;
  password_hash: string;
  must_change_password: boolean;
  active: boolean;
  failed_login_count: number;
  locked_until: Date | null;
  last_login_at: Date | null;
  password_changed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** The user fields shared by CurrentUser and UserSummary. */
export interface UserBasics {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  branch_id: string;
  /** ADR-0019 D-02: the Kitchen user's kitchen, null for every other role. */
  kitchen_location: { id: string; name: string } | null;
  /** ADR-0023 D-01 (pos-2-contract.md 5.4): a department screen's department, null for every other role. */
  pos_department: { id: string; name: string } | null;
  /** Mahir 7.1: null for a user of a built-in role; `role` is then the kind of login (the base). */
  custom_role: { id: string; name: string } | null;
  must_change_password: boolean;
}

/** The signed-in user; `permissions` = effective codes in catalog order (ADR-0015). */
export interface CurrentUser extends UserBasics {
  permissions: string[];
}

export interface UserSummary extends UserBasics {
  active: boolean;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LoginResult {
  access_token: string;
  expires_in: number;
  user: CurrentUser;
}

export function customRoleOf(user: Pick<UserRecord, 'custom_role_id' | 'custom_role_name'>): { id: string; name: string } | null {
  return user.custom_role_id ? { id: user.custom_role_id, name: user.custom_role_name ?? '' } : null;
}

function toUserBasics(user: UserRecord): UserBasics {
  return {
    id: user.id, username: user.username, display_name: user.display_name, role: user.role,
    branch_id: user.branch_id,
    kitchen_location: user.kitchen_location_id ? { id: user.kitchen_location_id, name: user.kitchen_location_name ?? '' } : null,
    pos_department: user.pos_department_id ? { id: user.pos_department_id, name: user.pos_department_name ?? '' } : null,
    custom_role: customRoleOf(user),
    must_change_password: user.must_change_password,
  };
}

export function toCurrentUser(user: UserRecord, permissions: Iterable<string>): CurrentUser {
  return { ...toUserBasics(user), permissions: [...permissions] };
}

export function isLocked(user: Pick<UserRecord, 'locked_until'>, now: Date): boolean {
  return user.locked_until !== null && user.locked_until.getTime() > now.getTime();
}

export function toUserSummary(user: UserRecord, now: Date): UserSummary {
  return {
    ...toUserBasics(user),
    active: user.active,
    locked_until: isLocked(user, now) && user.locked_until ? user.locked_until.toISOString() : null,
    last_login_at: user.last_login_at ? user.last_login_at.toISOString() : null,
    created_at: user.created_at.toISOString(),
    updated_at: user.updated_at.toISOString(),
  };
}
