import type { PermissionCode, Role } from '../../lib/auth-types';

/** Types from docs/engineering/identity-1b-contract.md. */
export type EditableRole = 'MANAGER' | 'STORE_KEEPER';
export const EDITABLE_ROLES: readonly EditableRole[] = ['MANAGER', 'STORE_KEEPER'];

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
  roles: Record<Role, PermissionCode[]>;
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
