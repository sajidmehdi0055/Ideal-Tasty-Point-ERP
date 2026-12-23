import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  builtInRevision, checkNotBuiltInName, createCustomRoleSchema, customRevision, isEditableRole, previewRoleSchema, roleChanged, roleInUse,
  roleNotFound, updateCustomRoleSchema, type CustomRole,
} from '../domain/custom-role.js';
import { effectivePermissions, inCatalogOrder, isKnownPermission } from '../domain/permissions.js';
import type { RequestMeta } from './auth-service.js';
import type { IdentityRepository, StandardLifetimes } from './identity-repository.js';
import { checkRoleList } from './permission-checks.js';
import { requireUserManager } from './user-service.js';

/** What saving `permissions` would change, per person of the role (contract 5.4). Codes in catalog order. */
export interface RolePreview {
  added: string[];
  removed: string[];
  staff: { id: string; display_name: string; active: boolean; gains: string[]; loses: string[]; keeps_by_allow: string[] }[];
  /** Of the role as stored now; the save must still see the same one. */
  revision: string;
}

export const roleNotEditable = () =>
  new AppError(409, 'ROLE_NOT_EDITABLE', 'Only the Manager, Store Keeper, Kitchen, Cashier, Accountant, Department screen and custom roles can be edited');

/** A custom role id of the path, or null when `value` is not one. */
export function customRoleIdOf(value: unknown): string | null {
  const id = z.uuid().safeParse(value);
  return id.success ? id.data.toLowerCase() : null;
}

function auditState(role: Omit<CustomRole, 'id' | 'base_role'>, codes: readonly string[]) {
  return { name: role.name, description: role.description, active: role.active, permissions: [...codes] };
}

/** Create, edit, switch off / on and preview of roles (mahir-7.1-custom-roles-contract.md). Owner only (users.manage). */
export class CustomRoleService {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly clock: () => Date,
    private readonly standard: StandardLifetimes,
  ) {}

  async create(actor: AuthContext, body: unknown, meta: RequestMeta): Promise<void> {
    const input = createCustomRoleSchema.parse(body);
    checkNotBuiltInName(input.name);
    checkRoleList(input.base_role, input.permissions);
    const role: CustomRole = {
      id: randomUUID(), name: input.name, description: input.description ?? null, base_role: input.base_role, active: true,
    };
    const codes = inCatalogOrder(input.permissions);
    const now = this.clock();
    await this.repository.transaction(async tx => {
      await tx.lockForRoleWrite(actor.userId, null);
      await tx.insertCustomRole(role, codes, actor.userId, now);
      await tx.appendAudit({
        event_type: 'PERMISSIONS_CHANGED', actor: { userId: actor.userId, role: actor.role, branchId: actor.branchId }, target_user_id: null, ip: meta.ip,
        details: {
          scope: 'CUSTOM_ROLE', action: 'CREATED', role_id: role.id, base_role: role.base_role, before: null, after: auditState(role, codes),
          added: codes, removed: [],
        },
      });
    });
  }

  async update(actor: AuthContext, roleId: string, body: unknown, meta: RequestMeta): Promise<void> {
    const input = updateCustomRoleSchema.parse(body);
    const known = await this.repository.findCustomRole(roleId);
    if (!known) throw roleNotFound();
    checkNotBuiltInName(input.name);
    // The base never changes, so the caps can be checked before the lock.
    checkRoleList(known.base_role, input.permissions);
    const now = this.clock();
    await this.repository.transaction(async tx => {
      // Lock order everywhere: app_user, custom_role, user_session (contract 4).
      await tx.lockForRoleWrite(actor.userId, known.base_role);
      const before = await tx.lockCustomRole(roleId, 'UPDATE');
      if (!before) throw roleNotFound();
      const stored = await tx.customRoleCodes(roleId);
      if (customRevision(before, stored) !== input.revision) throw roleChanged();
      const after: CustomRole = { ...before, name: input.name, description: input.description, active: input.active };
      const wanted = new Set(input.permissions);
      const had = new Set(stored);
      const added = inCatalogOrder(input.permissions.filter(code => !had.has(code)));
      const removed = inCatalogOrder(stored.filter(code => !wanted.has(code)));
      // Stored codes no longer in the catalog are dropped on save and named in the audit row.
      const removedUnknown = stored.filter(code => !isKnownPermission(code)).sort();
      const listChanged = added.length > 0 || removed.length > 0 || removedUnknown.length > 0;
      if (!listChanged && after.name === before.name && after.description === before.description && after.active === before.active) return;
      if (before.active && !after.active) {
        const users = await tx.activeUsersOfCustomRole(roleId);
        if (users.length > 0) throw roleInUse(users);
      }
      await tx.updateCustomRole(after, added, [...removed, ...removedUnknown], actor.userId, now);
      // Any removal can end an approver code (also a personal Allow whose requirement fell): each person is re-checked.
      if (removed.length > 0) await tx.endIneligibleApprovalPhones({ role: before.base_role }, 'PERMISSION_CHANGED', now, this.standard);
      const action = before.active === after.active ? 'UPDATED' : after.active ? 'SWITCHED_ON' : 'SWITCHED_OFF';
      await tx.appendAudit({
        event_type: 'PERMISSIONS_CHANGED', actor: { userId: actor.userId, role: actor.role, branchId: actor.branchId }, target_user_id: null, ip: meta.ip,
        details: {
          scope: 'CUSTOM_ROLE', action, role_id: roleId, base_role: before.base_role,
          before: auditState(before, inCatalogOrder(stored).concat(removedUnknown)), after: auditState(after, inCatalogOrder(input.permissions)),
          added, removed, ...(removedUnknown.length > 0 ? { removed_unknown: removedUnknown } : {}),
        },
      });
    });
  }

  /** Writes nothing: the same effectivePermissions() as a request, before and after, for every person of the role. */
  async preview(context: unknown, roleParam: unknown, body: unknown): Promise<RolePreview> {
    requireUserManager(context);
    const { role, customRoleId, stored, revision } = await this.current(roleParam);
    const input = previewRoleSchema.parse(body);
    checkRoleList(role, input.permissions);
    const wanted = new Set(input.permissions);
    const had = new Set(stored);
    const removed = inCatalogOrder(stored.filter(code => !wanted.has(code)));
    const staff = (await this.repository.listRoleStaff(role, customRoleId)).map(person => {
      const before = new Set(effectivePermissions(role, stored, person.overrides));
      const after = new Set(effectivePermissions(role, input.permissions, person.overrides));
      const allowed = new Set(person.overrides.filter(o => o.effect === 'GRANT').map(o => o.code));
      return {
        id: person.id, display_name: person.display_name, active: person.active,
        gains: inCatalogOrder([...after].filter(code => !before.has(code))),
        loses: inCatalogOrder([...before].filter(code => !after.has(code))),
        keeps_by_allow: removed.filter(code => allowed.has(code) && after.has(code)),
      };
    });
    return { added: inCatalogOrder(input.permissions.filter(code => !had.has(code))), removed, staff, revision };
  }

  private async current(roleParam: unknown) {
    if (typeof roleParam === 'string' && isEditableRole(roleParam)) {
      const stored = (await this.repository.listRolePermissions())[roleParam];
      return { role: roleParam, customRoleId: null, stored, revision: builtInRevision(roleParam, stored) };
    }
    const id = customRoleIdOf(roleParam);
    if (!id) throw roleNotEditable();
    const custom = (await this.repository.listCustomRoles()).find(r => r.id === id);
    if (!custom) throw roleNotFound();
    return { role: custom.base_role, customRoleId: id, stored: custom.codes, revision: customRevision(custom, custom.codes) };
  }
}
