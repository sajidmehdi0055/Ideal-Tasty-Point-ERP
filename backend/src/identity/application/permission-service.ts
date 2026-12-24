import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  ALL_PERMISSION_CODES, effectivePermissions, inCatalogOrder, isKnownPermission, OVERRIDE_EFFECTS, PERMISSION_CATALOG,
  type PermissionDefinition, type PermissionOverride,
} from '../domain/permissions.js';
import { builtInRevision, builtInRoleSchema, isEditableRole, roleChanged } from '../domain/custom-role.js';
import { customRoleOf, userIdSchema, type Role, type UserRecord } from '../domain/user.js';
import type { RequestMeta } from './auth-service.js';
import { CustomRoleService, customRoleIdOf, roleNotEditable, type RolePreview } from './custom-role-service.js';
import type { IdentityRepository, StandardLifetimes } from './identity-repository.js';
import { requireUserManager } from './user-service.js';
import { checkCodes, checkOwnerManagerOnly, checkRoleList, checkStationCodes } from './permission-checks.js';
import { readRoleList, type RoleListEntry } from './role-list.js';

export interface PermissionMatrix {
  catalog: PermissionDefinition[];
  roles: { OWNER: string[]; MANAGER: string[]; STORE_KEEPER: string[]; KITCHEN: string[]; CASHIER: string[]; ACCOUNTANT: string[]; STATION: string[] };
  /** Mahir 7.1: every role with its staff and last change, built-in first. */
  role_list: RoleListEntry[];
}

export interface UserPermissions {
  user_id: string;
  role: Role;
  custom_role: { id: string; name: string } | null;
  /** The list that applies: the custom role's when the user has one. */
  role_permissions: string[];
  overrides: PermissionOverride[];
  effective: string[];
}

/** Mahir 7.2: one active person and his rights, the same as his UserPermissions. */
export type PersonPermissions = Omit<UserPermissions, 'user_id'> & { id: string; display_name: string };

const codeSchema = z.string().min(1).max(100);
const userOverridesSchema = z.object({
  overrides: z.array(z.object({ code: codeSchema, effect: z.enum(OVERRIDE_EFFECTS) }).strict()).max(200)
    .refine(list => new Set(list.map(o => o.code)).size === list.length, 'Each permission may appear only once'),
}).strict();

function overrideOrder(list: PermissionOverride[]): PermissionOverride[] {
  const index = new Map(ALL_PERMISSION_CODES.map((code, position) => [code, position]));
  return [...list].sort((a, b) => (index.get(a.code) ?? 999) - (index.get(b.code) ?? 999));
}

function actorOf(context: AuthContext) {
  return { userId: context.userId, role: context.role, branchId: context.branchId };
}

/** Owner-editable permission matrix, custom roles and per-user overrides (identity-1b-contract.md, mahir-7.1-custom-roles-contract.md). */
export class PermissionService {
  private readonly customRoles: CustomRoleService;

  constructor(
    private readonly repository: IdentityRepository,
    private readonly clock: () => Date,
    /** What an approval phone falls back to when its approver code is lost (design 4.5; approver.ts). */
    private readonly standard: StandardLifetimes = { idleMinutes: 30, maxHours: 12 },
  ) {
    this.customRoles = new CustomRoleService(repository, clock, standard);
  }

  async matrix(context: unknown): Promise<PermissionMatrix> {
    requireUserManager(context);
    return this.readMatrix();
  }

  private async readMatrix(): Promise<PermissionMatrix> {
    const roles = await this.repository.listRolePermissions();
    return {
      catalog: PERMISSION_CATALOG.map(definition => ({ ...definition, requires: [...definition.requires] })),
      roles: {
        OWNER: [...ALL_PERMISSION_CODES], MANAGER: inCatalogOrder(roles.MANAGER),
        STORE_KEEPER: inCatalogOrder(roles.STORE_KEEPER), KITCHEN: inCatalogOrder(roles.KITCHEN),
        CASHIER: inCatalogOrder(roles.CASHIER), ACCOUNTANT: inCatalogOrder(roles.ACCOUNTANT), STATION: inCatalogOrder(roles.STATION),
      },
      role_list: await readRoleList(this.repository, roles),
    };
  }

  /** POST /api/permissions/roles: a new custom role (a copy is the same call, pre-filled by the screen). */
  async createRole(context: unknown, body: unknown, meta: RequestMeta): Promise<PermissionMatrix> {
    await this.customRoles.create(requireUserManager(context), body, meta);
    return this.readMatrix();
  }

  previewRole(context: unknown, roleParam: unknown, body: unknown): Promise<RolePreview> {
    return this.customRoles.preview(context, roleParam, body);
  }

  async setRole(context: unknown, roleParam: unknown, body: unknown, meta: RequestMeta): Promise<PermissionMatrix> {
    const actor = requireUserManager(context);
    const customRoleId = customRoleIdOf(roleParam);
    if (customRoleId) {
      await this.customRoles.update(actor, customRoleId, body, meta);
      return this.readMatrix();
    }
    if (typeof roleParam !== 'string' || !isEditableRole(roleParam)) throw roleNotEditable();
    const role = roleParam;
    const input = builtInRoleSchema.parse(body);
    checkRoleList(role, input.permissions);
    const now = this.clock();
    await this.repository.transaction(async tx => {
      await tx.lockForRoleWrite(actor.userId, role);
      const stored = await tx.lockRolePermissions(role);
      if (input.revision !== undefined && input.revision !== builtInRevision(role, stored)) throw roleChanged();
      const before = new Set(stored);
      const after = new Set(input.permissions);
      const added = inCatalogOrder([...after].filter(code => !before.has(code)));
      const removed = inCatalogOrder([...before].filter(code => !after.has(code)));
      // Stored codes no longer in the catalog are dropped on save and named in the audit row.
      const removedUnknown = [...before].filter(code => !isKnownPermission(code)).sort();
      if (added.length === 0 && removed.length === 0 && removedUnknown.length === 0) return;
      await tx.setRolePermissions(role, added, [...removed, ...removedUnknown], actor.userId, now);
      // 4.5: an approval phone whose user no longer holds ANY approver code (requisition.approve,
      // pos.credit.approve) falls back in the same transaction; each user is re-checked with holdsApproverCode.
      // Any removal can do that: a personal Allow of an approver code falls with a code it requires.
      if (removed.length > 0) await tx.endIneligibleApprovalPhones({ role }, 'PERMISSION_CHANGED', now, this.standard);
      await tx.appendAudit({
        event_type: 'PERMISSIONS_CHANGED', actor: actorOf(actor), target_user_id: null, ip: meta.ip,
        details: { scope: 'ROLE', role, added, removed, ...(removedUnknown.length > 0 ? { removed_unknown: removedUnknown } : {}) },
      });
    });
    return this.readMatrix();
  }

  async userPermissions(context: unknown, id: unknown): Promise<UserPermissions> {
    requireUserManager(context);
    const userId = userIdSchema.parse(id);
    const user = await this.repository.findUserById(userId);
    if (!user) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    const grants = await this.repository.findPermissionGrants(user);
    return this.describe(user, grants.rolePermissions, grants.overrides);
  }

  /** GET /api/permissions/who (Mahir 7.2): every active user with his rights and where they come from. */
  async who(context: unknown): Promise<{ people: PersonPermissions[] }> {
    requireUserManager(context);
    const people = (await this.repository.listActiveUsersWithGrants()).map(({ user, grants }) => {
      const { user_id: id, ...permissions } = this.describe(user, grants.rolePermissions, grants.overrides);
      return { id, display_name: user.display_name, ...permissions };
    });
    return { people: people.sort((a, b) => a.display_name.localeCompare(b.display_name) || (a.id < b.id ? -1 : 1)) };
  }

  private describe(user: Pick<UserRecord, 'id' | 'role' | 'custom_role_id' | 'custom_role_name'>, rolePermissions: string[], overrides: PermissionOverride[]): UserPermissions {
    const role = user.role;
    return {
      user_id: user.id,
      role,
      custom_role: customRoleOf(user),
      role_permissions: role === 'OWNER' ? [...ALL_PERMISSION_CODES] : inCatalogOrder(rolePermissions),
      overrides: overrideOrder(overrides).map(o => ({ code: o.code, effect: o.effect })),
      effective: effectivePermissions(role, rolePermissions, overrides),
    };
  }

  async setUserOverrides(context: unknown, id: unknown, body: unknown, meta: RequestMeta): Promise<UserPermissions> {
    const actor = requireUserManager(context);
    const userId = userIdSchema.parse(id);
    const input = userOverridesSchema.parse(body);
    checkCodes(input.overrides.map(o => o.code));
    const now = this.clock();
    const user = await this.repository.transaction(async tx => {
      // Same order as UserService.update (Owners, then the person): the new rows name the acting Owner (foreign key),
      // so the other way round deadlocks with an edit of the same person.
      await tx.lockActiveOwnerIds();
      const target = await tx.lockUser(userId);
      if (!target) throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
      if (target.role === 'OWNER') {
        throw new AppError(409, 'OWNER_PERMISSIONS_FIXED', 'An Owner always has every permission');
      }
      // Allow or Block, either way (4.3 point 3).
      if (target.role === 'STATION') checkStationCodes(input.overrides.map(o => o.code));
      // A Block of them stays allowed for anyone (it changes nothing outside a Manager).
      if (target.role !== 'MANAGER') checkOwnerManagerOnly(input.overrides.filter(o => o.effect === 'GRANT').map(o => o.code));
      const before = await tx.findOverrides(userId);
      const key = (o: PermissionOverride) => `${o.code}:${o.effect}`;
      const beforeKeys = new Set(before.map(key));
      const afterKeys = new Set(input.overrides.map(key));
      const added = overrideOrder(input.overrides.filter(o => !beforeKeys.has(key(o))));
      const removed = overrideOrder(before.filter(o => isKnownPermission(o.code) && !afterKeys.has(key(o))));
      // Stored overrides of codes no longer in the catalog are dropped on save and named in the audit row.
      const removedUnknown = before.filter(o => !isKnownPermission(o.code)).sort((a, b) => a.code.localeCompare(b.code));
      if (added.length > 0 || removed.length > 0 || removedUnknown.length > 0) {
        await tx.setOverrides(userId, [...removed, ...removedUnknown].map(o => o.code), added, actor.userId, now);
        await tx.endIneligibleApprovalPhones({ userId }, 'PERMISSION_CHANGED', now, this.standard);
        await tx.appendAudit({
          event_type: 'PERMISSIONS_CHANGED', actor: actorOf(actor), target_user_id: userId, ip: meta.ip,
          details: {
            scope: 'USER', user_id: userId, role: target.role, added, removed,
            ...(removedUnknown.length > 0 ? { removed_unknown: removedUnknown } : {}),
          },
        });
      }
      return target;
    });
    const grants = await this.repository.findPermissionGrants(user);
    return this.describe(user, grants.rolePermissions, grants.overrides);
  }
}
