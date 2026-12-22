import type { LegacyRole, PermissionCode, Role } from '../../lib/auth-types';

/** Types from docs/engineering/identity-1b-contract.md; CASHIER and STATION added by POS-2 (pos-2-contract 4.1), ACCOUNTANT by Mahir 4.4. */
export type EditableRole = 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN' | 'CASHIER' | 'ACCOUNTANT' | 'STATION';
export const EDITABLE_ROLES: readonly EditableRole[] = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT', 'STATION'];

/**
 * POS-2 4.3: a Department screen (STATION) can only hold Kitchen screen
 * permissions (`kds.*`); the server refuses anything else (400 STATION_KDS_ONLY).
 */
export function stationMayHold(code: PermissionCode): boolean {
  return code.startsWith('kds.');
}
export const STATION_KDS_ONLY_HINT = 'Department screens can only have Kitchen screen permissions';

/**
 * Mahir 4.3 O-14 (PKQ-145 "Sirf Owner aur Manager"): codes only an Owner or a Manager can hold. The server refuses
 * them for any other role or user (400 MANAGER_ONLY_PERMISSION); the catalog it sends does not mark them, so this
 * list mirrors backend OWNER_MANAGER_ONLY_CODES (identity/domain/permissions.ts).
 */
export const OWNER_MANAGER_ONLY_CODES: ReadonlySet<PermissionCode> = new Set<PermissionCode>(['purchase.return', 'supplier.price.manage']);
export function ownerManagerOnlyBlocks(role: Role, code: PermissionCode): boolean {
  return OWNER_MANAGER_ONLY_CODES.has(code) && role !== 'OWNER' && role !== 'MANAGER';
}
export const OWNER_MANAGER_ONLY_HINT = 'Sirf Owner aur Manager';

export interface PermissionInfo {
  code: PermissionCode;
  group: string;
  label: string;
  owner_only: boolean;
  /** ADR-0015 "Required permissions": codes this one only works with. */
  requires: PermissionCode[];
}

export interface PermissionMatrix {
  catalog: PermissionInfo[];
  /** KITCHEN is missing from a server older than ADR-0019 S1, CASHIER / STATION before POS-2, ACCOUNTANT before Mahir 4.4; treated as empty lists. Any other role in the answer is ignored. */
  roles: Record<Exclude<Role, 'KITCHEN' | 'CASHIER' | 'ACCOUNTANT' | 'STATION' | LegacyRole>, PermissionCode[]> & {
    KITCHEN?: PermissionCode[];
    CASHIER?: PermissionCode[];
    ACCOUNTANT?: PermissionCode[];
    STATION?: PermissionCode[];
  };
}

export type OverrideEffect = 'GRANT' | 'DENY';

export interface PermissionOverride {
  code: PermissionCode;
  effect: OverrideEffect;
}

export interface UserPermissions {
  user_id: string;
  role: Role;
  role_permissions: PermissionCode[];
  overrides: PermissionOverride[];
  effective: PermissionCode[];
}

export interface PermissionGroup {
  group: string;
  items: PermissionInfo[];
}

/** Catalog entries grouped in catalog order (ADR-0015 order comes from the server). */
export function groupCatalog(catalog: readonly PermissionInfo[]): PermissionGroup[] {
  const groups: PermissionGroup[] = [];
  for (const item of catalog) {
    const last = groups[groups.length - 1];
    const existing = last?.group === item.group ? last : groups.find(group => group.group === item.group);
    if (existing) existing.items.push(item);
    else groups.push({ group: item.group, items: [item] });
  }
  return groups;
}
