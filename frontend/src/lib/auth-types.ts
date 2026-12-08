/**
 * Identity 1A types — exactly as in docs/engineering/identity-1a-contract.md.
 * Kept in their own file so both the API client and the AuthProvider can use
 * them without importing each other.
 */
export type Role = 'OWNER' | 'MANAGER' | 'STORE_KEEPER';

export const ROLES: readonly Role[] = ['OWNER', 'MANAGER', 'STORE_KEEPER'];

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  STORE_KEEPER: 'Store Keeper',
};

export interface CurrentUser {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  branch_id: string;
  must_change_password: boolean;
}

export interface LoginResult {
  access_token: string;
  expires_in: number;
  user: CurrentUser;
}

/**
 * The contract's default `AUTH_PASSWORD_MIN_LENGTH` (ADR-0014). The server
 * setting is the final check; the client only uses this for early feedback.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

/** Inventory permission rule kept until slice 1B: Owner and Manager can edit; Store Keeper cannot. */
export function canEditInventory(role: Role): boolean {
  return role === 'OWNER' || role === 'MANAGER';
}
