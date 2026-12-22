import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import {
  ALL_PERMISSION_CODES, EDITABLE_ROLES, effectivePermissions, inCatalogOrder, isKnownPermission, isOwnerManagerOnly, isOwnerOnly, isStationCode,
  missingRequirements,
  OVERRIDE_EFFECTS, PERMISSION_CATALOG, type EditableRole, type PermissionDefinition, type PermissionOverride,
} from '../domain/permissions.js';
import { userIdSchema, type Role } from '../domain/user.js';
import type { RequestMeta } from './auth-service.js';
import type { IdentityRepository, StandardLifetimes } from './identity-repository.js';
import { requireUserManager } from './user-service.js';
import { holdsApproverCode } from '../domain/approver.js';

export interface PermissionMatrix {
  catalog: PermissionDefinition[];
  roles: { OWNER: string[]; MANAGER: string[]; STORE_KEEPER: string[]; KITCHEN: string[]; CASHIER: string[]; ACCOUNTANT: string[]; STATION: string[] };
}

export interface UserPermissions {
  user_id: string;
  role: Role;
  role_permissions: string[];
  overrides: PermissionOverride[];
  effective: string[];
}

const codeSchema = z.string().min(1).max(100);
const rolePermissionsSchema = z.object({
  permissions: z.array(codeSchema).max(200)
    .refine(codes => new Set(codes).size === codes.length, 'Each permission may appear only once'),
}).strict();
const userOverridesSchema = z.object({
  overrides: z.array(z.object({ code: codeSchema, effect: z.enum(OVERRIDE_EFFECTS) }).strict()).max(200)
    .refine(list => new Set(list.map(o => o.code)).size === list.length, 'Each permission may appear only once'),
}).strict();

/** 400 UNKNOWN_PERMISSION / OWNER_ONLY_PERMISSION with the offending `codes`. */
function checkCodes(codes: string[]): void {
  const unknown = codes.filter(code => !isKnownPermission(code));
  if (unknown.length > 0) throw new AppError(400, 'UNKNOWN_PERMISSION', 'Unknown permission code', { codes: unknown });
  const ownerOnly = codes.filter(isOwnerOnly);
  if (ownerOnly.length > 0) {
    throw new AppError(400, 'OWNER_ONLY_PERMISSION', 'Owner-only permissions cannot be granted or blocked', { codes: inCatalogOrder(ownerOnly) });
  }
}

/** 400 STATION_KDS_ONLY (pos-2-contract.md 4.3): a department screen can only hold kds.* codes; nothing is saved. */
function checkStationCodes(codes: string[]): void {
  const refused = inCatalogOrder(codes.filter(code => !isStationCode(code)));
  if (refused.length > 0) {
    throw new AppError(400, 'STATION_KDS_ONLY', 'Department screens can only have Kitchen screen permissions', { codes: refused });
  }
}

/** 400 MANAGER_ONLY_PERMISSION (Mahir 4.3 O-14, PKQ-145): only a Manager (and the Owner) may hold these codes; nothing is saved. */
function checkOwnerManagerOnly(codes: string[]): void {
  const refused = inCatalogOrder(codes.filter(isOwnerManagerOnly));
  if (refused.length > 0) {
    throw new AppError(400, 'MANAGER_ONLY_PERMISSION', 'Only the Owner and the Manager can have these permissions', { codes: refused });
  }
}

function overrideOrder(list: PermissionOverride[]): PermissionOverride[] {
  const index = new Map(ALL_PERMISSION_CODES.map((code, position) => [code, position]));
  return [...list].sort((a, b) => (index.get(a.code) ?? 999) - (index.get(b.code) ?? 999));
}

function actorOf(context: AuthContext) {
  return { userId: context.userId, role: context.role, branchId: context.branchId };
}

/** Owner-editable permission matrix and per-user overrides (identity-1b-contract.md). */
export class PermissionService {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly clock: () => Date,
    /** What an approval phone falls back to when its approver code is lost (design 4.5; approver.ts). */
    private readonly standard: StandardLifetimes = { idleMinutes: 30, maxHours: 12 },
  ) {}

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
    };
  }

  async setRole(context: unknown, roleParam: unknown, body: unknown, meta: RequestMeta): Promise<PermissionMatrix> {
    const actor = requireUserManager(context);
    if (typeof roleParam !== 'string' || !(EDITABLE_ROLES as readonly string[]).includes(roleParam)) {
      throw new AppError(409, 'ROLE_NOT_EDITABLE', 'Only the Manager, Store Keeper, Kitchen, Cashier and Department screen permissions can be edited');
    }
    const role = roleParam as EditableRole;
    const input = rolePermissionsSchema.parse(body);
    checkCodes(input.permissions);
    if (role === 'STATION') checkStationCodes(input.permissions);
    if (role !== 'MANAGER') checkOwnerManagerOnly(input.permissions);
    const missing = missingRequirements(input.permissions);
    if (missing.length > 0) {
      throw new AppError(400, 'PERMISSION_REQUIRES', 'Some permissions need others that are not in the list', { missing });
    }
    const now = this.clock();
    await this.repository.transaction(async tx => {
      const before = new Set(await tx.lockRolePermissions(role));
      const after = new Set(input.permissions);
      const added = inCatalogOrder([...after].filter(code => !before.has(code)));
      const removed = inCatalogOrder([...before].filter(code => !after.has(code)));
      // Stored codes no longer in the catalog are dropped on save and named in the audit row.
      const removedUnknown = [...before].filter(code => !isKnownPermission(code)).sort();
      if (added.length === 0 && removed.length === 0 && removedUnknown.length === 0) return;
      await tx.setRolePermissions(role, added, [...removed, ...removedUnknown], actor.userId, now);
      // 4.5: an approval phone whose user no longer holds ANY approver code (requisition.approve,
      // pos.credit.approve) falls back in the same transaction; each user is re-checked with holdsApproverCode.
      if (holdsApproverCode(removed)) await tx.endIneligibleApprovalPhones({ role }, 'PERMISSION_CHANGED', now, this.standard);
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
    const grants = await this.repository.findPermissionGrants(user.id, user.role);
    return this.describe(user.id, user.role, grants.rolePermissions, grants.overrides);
  }

  private describe(userId: string, role: Role, rolePermissions: string[], overrides: PermissionOverride[]): UserPermissions {
    return {
      user_id: userId,
      role,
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
    const grants = await this.repository.findPermissionGrants(user.id, user.role);
    return this.describe(user.id, user.role, grants.rolePermissions, grants.overrides);
  }
}
