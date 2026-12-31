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
export const OWNER_MANAGER_ONLY_CODES: ReadonlySet<PermissionCode> = new Set<PermissionCode>(['purchase.return', 'supplier.price.manage', 'crm.followup.manage', 'staff.view', 'staff.manage']);
export function ownerManagerOnlyBlocks(role: Role, code: PermissionCode): boolean {
  return OWNER_MANAGER_ONLY_CODES.has(code) && role !== 'OWNER' && role !== 'MANAGER';
}
export const OWNER_MANAGER_ONLY_HINT = 'Sirf Owner aur Manager';

/** A permission this role (or a custom role with this base) can never hold; the server refuses it. */
export function blockedFor(role: EditableRole, item: Pick<PermissionInfo, 'code' | 'owner_only'>): boolean {
  return item.owner_only || (role === 'STATION' && !stationMayHold(item.code)) || ownerManagerOnlyBlocks(role, item.code);
}

export interface PermissionInfo {
  code: PermissionCode;
  group: string;
  label: string;
  owner_only: boolean;
  /** ADR-0015 "Required permissions": codes this one only works with. */
  requires: PermissionCode[];
}

/** Mahir 7.1: the built-in roles a custom role can be based on (contract 1; not Owner, not Department screen). */
export type CustomRoleBase = Exclude<EditableRole, 'STATION'>;
export const CUSTOM_ROLE_BASES: readonly CustomRoleBase[] = ['MANAGER', 'STORE_KEEPER', 'KITCHEN', 'CASHIER', 'ACCOUNTANT'];
export function isCustomRoleBase(value: string): value is CustomRoleBase {
  return (CUSTOM_ROLE_BASES as readonly string[]).includes(value);
}

/** Limits of a custom role's name and note (contract 2). */
export const ROLE_NAME_MAX_LENGTH = 60;
export const ROLE_DESCRIPTION_MAX_LENGTH = 300;

/** One role of GET /api/permissions `role_list` (mahir-7.1-custom-roles-contract.md 5.1). */
interface RoleListEntryBase {
  /** 'CASHIER' or the id of a custom role; also the `:role` of PUT and preview. */
  key: string;
  name: string;
  description: string | null;
  active: boolean;
  editable: boolean;
  permissions: PermissionCode[];
  permission_count: number;
  staff_active: number;
  staff_inactive: number;
  /** Null = never changed since installation. */
  last_changed_at: string | null;
  last_changed_by_name: string | null;
  /** Of the stored role; sent back with a save so a change by someone else is noticed (409 ROLE_CHANGED). */
  revision: string;
}
export type BuiltInRoleEntry = RoleListEntryBase & { kind: 'BUILT_IN'; base_role: 'OWNER' | EditableRole };
export type CustomRoleEntry = RoleListEntryBase & { kind: 'CUSTOM'; base_role: CustomRoleBase };
export type RoleListEntry = BuiltInRoleEntry | CustomRoleEntry;

export interface CreateRoleInput {
  name: string;
  description: string | null;
  base_role: CustomRoleBase;
  permissions: PermissionCode[];
}
/** The complete custom role; its base never changes, so it is not sent. */
export interface UpdateCustomRoleInput {
  name: string;
  description: string | null;
  active: boolean;
  permissions: PermissionCode[];
  revision: string;
}

/** POST /api/permissions/roles/:role/preview: what a save would change, per person. Nothing is written. */
export interface RolePreviewPerson {
  id: string;
  display_name: string;
  active: boolean;
  gains: PermissionCode[];
  loses: PermissionCode[];
  keeps_by_allow: PermissionCode[];
}
export interface RolePreview {
  added: PermissionCode[];
  removed: PermissionCode[];
  staff: RolePreviewPerson[];
  revision: string;
}

export interface PermissionMatrix {
  catalog: PermissionInfo[];
  /** Mahir 7.1: every role, built-in first, then custom roles by name. Missing from an older server. */
  role_list?: RoleListEntry[];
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
  /** Mahir 7.1: the custom role whose list applies, null for a built-in role (older servers: absent). */
  custom_role?: { id: string; name: string } | null;
  role_permissions: PermissionCode[];
  overrides: PermissionOverride[];
  effective: PermissionCode[];
}

/** One active person of GET /api/permissions/who (mahir-7.2-who-can-do-what-contract.md 1). */
export type PersonPermissions = Omit<UserPermissions, 'user_id'> & { id: string; display_name: string };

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
