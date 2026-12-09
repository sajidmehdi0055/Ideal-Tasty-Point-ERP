import { z } from 'zod';

export const ROLES = ['OWNER', 'MANAGER', 'STORE_KEEPER'] as const;
export type Role = typeof ROLES[number];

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

export const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(1).max(200),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
}).strict();

export const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  new_password: passwordFieldSchema,
}).strict();

export const createUserSchema = z.object({
  username: usernameSchema,
  display_name: displayNameSchema,
  role: z.enum(ROLES),
  branch_id: branchIdSchema.optional(),
  temporary_password: passwordFieldSchema,
}).strict();

export const patchUserSchema = z.object({
  display_name: displayNameSchema.optional(),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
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

function toUserBasics(user: UserRecord): UserBasics {
  return {
    id: user.id, username: user.username, display_name: user.display_name, role: user.role,
    branch_id: user.branch_id, must_change_password: user.must_change_password,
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
