import type { PermissionCode, Role } from '../../lib/auth-types';

/** Types from docs/engineering/identity-1b-contract.md; CASHIER and STATION added by POS-2 (pos-2-contract 4.1). */
export type EditableRole = 'MANAGER' | 'STORE_KEEPER' | 'KITCHEN' | 'CASHIER' | 'STATION' | 'PURCHASER';
/** PUR-1 (pur-1-contract 4.1, 13.7): PURCHASER added. */
export const EDITABLE_ROLES: readonly EditableRole[] = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'STATION', 'PURCHASER'];

/**
 * POS-2 4.3: a Department screen (STATION) can only hold Kitchen screen
 * permissions (`kds.*`); the server refuses anything else (400 STATION_KDS_ONLY).
 */
export function stationMayHold(code: PermissionCode): boolean {
  return code.startsWith('kds.');
}
export const STATION_KDS_ONLY_HINT = 'Department screens can only have Kitchen screen permissions';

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
  /** KITCHEN is missing from a server older than ADR-0019 S1, CASHIER / STATION before POS-2, PURCHASER before PUR-1; treated as empty lists. */
  roles: Record<Exclude<Role, 'KITCHEN' | 'CASHIER' | 'STATION' | 'PURCHASER'>, PermissionCode[]> & {
    KITCHEN?: PermissionCode[];
    CASHIER?: PermissionCode[];
    STATION?: PermissionCode[];
    PURCHASER?: PermissionCode[];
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
