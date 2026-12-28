/**
 * Identity 1A types — exactly as in docs/engineering/identity-1a-contract.md.
 * Kept in their own file so both the API client and the AuthProvider can use
 * them without importing each other.
 */
export type Role = 'OWNER' | 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN' | 'CASHIER' | 'ACCOUNTANT' | 'STATION' | LegacyRole;

/**
 * The Purchaser module was removed (owner decision 2026-12-15). A user saved
 * earlier may still carry the PURCHASER role, so the type still accepts it and
 * it keeps a label; it is no longer offered when a role is chosen, and such a
 * user lands on the "No screens yet" page.
 */
export type LegacyRole = 'PURCHASER';

/**
 * The roles that can be chosen for a user.
 * POS-2 (docs/engineering/pos-2-contract.md 4.1, 5.4): CASHIER and STATION ("Department screen") added.
 * Mahir 4.4 (mahir-4.4-supplier-ledger-contract.md 6): ACCOUNTANT added.
 */
export const ROLES: readonly Role[] = ['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION'];

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  STORE_KEEPER: 'Store Keeper',
  KITCHEN: 'Kitchen',
  CASHIER: 'Cashier',
  ACCOUNTANT: 'Accountant',
  STATION: 'Department screen',
  PURCHASER: 'Purchaser',
};

/** The role as people know it: the custom role's name, else the built-in label (Mahir 7.1). */
export function roleNameOf(user: { role: Role; custom_role?: { name: string } | null | undefined }): string {
  return user.custom_role?.name ?? ROLE_LABELS[user.role];
}

/** A permission code from the ADR-0015 catalog, e.g. 'item.create'. */
export type PermissionCode = string;

export interface CurrentUser {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  branch_id: string;
  /** ADR-0019 D-02: the kitchen a Kitchen user works in; null for every other role (older servers: absent). */
  kitchen_location?: { id: string; name: string } | null;
  /** POS-2 5.4: the department a STATION ("Department screen") login belongs to; null for every other role (older servers: absent). */
  pos_department?: { id: string; name: string } | null;
  /** Mahir 7.1: the custom role of this person; `role` is then the kind of login (its base). Null for a built-in role (older servers: absent). */
  custom_role?: { id: string; name: string } | null;
  must_change_password: boolean;
  /** Effective permissions (Identity 1B): role permissions plus Allow, minus Block. Full catalog for an Owner. */
  permissions: PermissionCode[];
}

export interface LoginResult {
  access_token: string;
  expires_in: number;
  user: CurrentUser;
  /** TEST SERVER ONLY: the login buttons are open in this browser (an Owner signed in here with his password). */
  test_login?: boolean;
}

/**
 * The contract's default `AUTH_PASSWORD_MIN_LENGTH` (ADR-0014). The server
 * setting is the final check; the client only uses this for early feedback.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

/**
 * Identity 1B: every show / hide decision uses the user's effective
 * permissions, never the role. A user object without the field (an older
 * server answer) has no permissions.
 */
export function can(user: Pick<CurrentUser, 'permissions'> | null | undefined, code: PermissionCode): boolean {
  return Array.isArray(user?.permissions) && user.permissions.includes(code);
}

/** True when the user has at least one of the codes. */
export function canAny(user: Pick<CurrentUser, 'permissions'> | null | undefined, codes: readonly PermissionCode[]): boolean {
  return codes.some(code => can(user, code));
}

/** Text for a 403 FORBIDDEN, or a page opened without its view permission. */
export const NO_PERMISSION_MESSAGE =
  "You don't have permission for this. An Owner can give it to you in Administration → Roles & permissions.";
