import { BUILT_IN_ROLE_LABELS, builtInRevision, customRevision, type CustomRoleBase } from '../domain/custom-role.js';
import { ALL_PERMISSION_CODES, EDITABLE_ROLES, effectivePermissions, inCatalogOrder, type EditableRole } from '../domain/permissions.js';
import type { CustomRoleDetails, IdentityRepository } from './identity-repository.js';

/** One role of GET /api/permissions `role_list` (mahir-7.1-custom-roles-contract.md 5.1). */
export interface RoleListEntry {
  /** 'CASHIER' or the id of a custom role; also the `:role` of PUT and preview. */
  key: string;
  kind: 'BUILT_IN' | 'CUSTOM';
  name: string;
  description: string | null;
  base_role: 'OWNER' | EditableRole | CustomRoleBase;
  active: boolean;
  editable: boolean;
  permissions: string[];
  /** Effective codes after the filters. */
  permission_count: number;
  staff_active: number;
  staff_inactive: number;
  last_changed_at: string | null;
  last_changed_by_name: string | null;
  revision: string;
}

/** Built-in roles first (Owner, then the matrix order), then custom roles by name, switched-off ones included. */
export async function readRoleList(repository: IdentityRepository, builtIn: Record<EditableRole, string[]>): Promise<RoleListEntry[]> {
  const [changes, custom, staff] = await Promise.all([
    repository.listBuiltInRoleChanges(), repository.listCustomRoles(), repository.countStaffByRole(),
  ]);
  const staffOf = (role: string, customRoleId: string | null) => {
    const row = staff.find(s => s.role === role && s.custom_role_id === customRoleId);
    return { staff_active: row?.active ?? 0, staff_inactive: row?.inactive ?? 0 };
  };
  const editable = EDITABLE_ROLES.map((role): RoleListEntry => {
    const change = changes.find(c => c.role === role);
    return {
      key: role, kind: 'BUILT_IN', name: BUILT_IN_ROLE_LABELS[role], description: null, base_role: role, active: true, editable: true,
      permissions: inCatalogOrder(builtIn[role]), permission_count: effectivePermissions(role, builtIn[role], []).length,
      ...staffOf(role, null), last_changed_at: change?.changed_at.toISOString() ?? null, last_changed_by_name: change?.changed_by_name ?? null,
      revision: builtInRevision(role, builtIn[role]),
    };
  });
  const owner: RoleListEntry = {
    key: 'OWNER', kind: 'BUILT_IN', name: BUILT_IN_ROLE_LABELS.OWNER, description: null, base_role: 'OWNER', active: true, editable: false,
    permissions: [...ALL_PERMISSION_CODES], permission_count: ALL_PERMISSION_CODES.length, ...staffOf('OWNER', null),
    last_changed_at: null, last_changed_by_name: null, revision: builtInRevision('OWNER', ALL_PERMISSION_CODES),
  };
  return [owner, ...editable, ...custom.map((role: CustomRoleDetails): RoleListEntry => ({
    key: role.id, kind: 'CUSTOM', name: role.name, description: role.description, base_role: role.base_role, active: role.active, editable: true,
    permissions: inCatalogOrder(role.codes), permission_count: effectivePermissions(role.base_role, role.codes, []).length,
    ...staffOf(role.base_role, role.id), last_changed_at: role.updated_at.toISOString(), last_changed_by_name: role.updated_by_name,
    revision: customRevision(role, role.codes),
  }))];
}
