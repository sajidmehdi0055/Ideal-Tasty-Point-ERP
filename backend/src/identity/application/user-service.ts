import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { IdentityConfig } from '../config.js';
import { hashPassword } from '../crypto/password.js';
import {
  branchIdSchema, createUserSchema, customRoleOf, displayNameSchema, passwordFieldSchema, patchUserSchema, resetPasswordSchema,
  toUserSummary, userIdSchema, usernameSchema, type Role, type UserRecord, type UserSummary,
} from '../domain/user.js';
import {
  checkKitchenLinkOnCreate, checkRoleMatchesBase, checkStationLinkOnCreate, isRoleChange, isStationChange, planKitchenLink, planStationLink, planUserUpdate,
} from '../domain/user-rules.js';
import { roleInactive, roleNotFound, type CustomRole } from '../domain/custom-role.js';
import { isSessionNever } from '../domain/session-class.js';
import { passwordTooShort, type RequestMeta } from './auth-service.js';
import type { AuditActor, IdentityRepository, IdentityTransaction, SessionListRow, StandardLifetimes } from './identity-repository.js';

/** Users and permissions need `users.manage`, which only Owners have (ADR-0015). */
export function requireUserManager(value: unknown): AuthContext {
  return requirePermission(value, 'users.manage');
}

function userNotFound(): AppError {
  return new AppError(404, 'USER_NOT_FOUND', 'User not found');
}

function sessionNotFound(): AppError {
  return new AppError(404, 'SESSION_NOT_FOUND', 'Login not found');
}

/** A login as the Owner's "Devices and logins" shows it (8.3a). */
export interface SessionView {
  id: string;
  session_class: SessionListRow['session_class'];
  device_label: string | null;
  push_on: boolean;
  lock_screen_ack: boolean;
  login_expired: boolean;
  user_agent: string | null;
  created_at: string;
  last_used_at: string;
  /** null = no end (a department screen, pos-2-contract.md 5.4: "Until signed out"). */
  idle_expires_at: string | null;
  absolute_expires_at: string | null;
}

/** A login in the list of all users (Mahir 7.3): whose it is, and whether it is the one asking. */
export type UserSessionRow = SessionView & {
  user: { id: string; display_name: string; role: Role; custom_role: { id: string; name: string } | null };
  current: boolean;
};

const endTime = (value: Date): string | null => (isSessionNever(value) ? null : value.toISOString());

function toSessionView(row: SessionListRow): SessionView {
  return {
    id: row.id, session_class: row.session_class, device_label: row.device_label, push_on: row.push_on, lock_screen_ack: row.lock_screen_ack, login_expired: row.login_expired,
    user_agent: row.user_agent, created_at: row.created_at.toISOString(), last_used_at: row.last_used_at.toISOString(),
    idle_expires_at: endTime(row.idle_expires_at), absolute_expires_at: endTime(row.absolute_expires_at),
  };
}

function usernameTaken(): AppError {
  return new AppError(409, 'USERNAME_TAKEN', 'This username is already in use');
}

const isActiveOwner = (user: UserRecord | null): boolean => user !== null && user.active && user.role === 'OWNER';

function parseUserId(id: unknown): string {
  return userIdSchema.parse(id);
}

interface NewAccount {
  username: string;
  display_name: string;
  role: Role;
  branch_id: string;
  kitchen_location_id: string | null;
  pos_department_id: string | null;
  custom_role_id: string | null;
  must_change_password: boolean;
}

/**
 * ADR-0019 D-02: the kitchen of a Kitchen user is a KITCHEN location of the
 * user's branch (409 KITCHEN_LOCATION_INVALID, also for an unknown id) and
 * active (409 LOCATION_INACTIVE). Locked FOR SHARE until the transaction ends,
 * so it cannot be deactivated meanwhile.
 */
async function checkKitchenLocation(tx: IdentityTransaction, locationId: string, branchId: string): Promise<void> {
  const location = await tx.lockKitchenLinkLocation(locationId);
  if (!location || location.location_type !== 'KITCHEN' || location.branch_id !== branchId) {
    throw new AppError(409, 'KITCHEN_LOCATION_INVALID', 'The kitchen must be a Kitchen location of the same branch');
  }
  if (!location.active) throw new AppError(409, 'LOCATION_INACTIVE', `${location.name} is inactive; choose an active kitchen`);
}

/**
 * ADR-0023 D-01 (pos-2-contract.md 5.4): the department of a department
 * screen is an active POS department of the user's branch (409
 * STATION_DEPARTMENT_INVALID, also for an unknown id). Locked FOR SHARE until
 * the transaction ends, so it cannot be switched off meanwhile.
 */
async function checkStationDepartment(tx: IdentityTransaction, departmentId: string, branchId: string): Promise<void> {
  const department = await tx.lockStationDepartment(departmentId);
  if (!department || department.branch_id !== branchId || !department.active) {
    throw new AppError(409, 'STATION_DEPARTMENT_INVALID', 'The department must be an active department of the same branch');
  }
}

/**
 * Mahir 7.1: the custom role a person is given or comes back on, locked FOR
 * SHARE until the transaction ends: an edit or switch-off running at the same
 * time is waited for, a later one waits for us. Call after the user row is
 * locked (order: app_user, custom_role, user_session).
 */
async function lockCustomRoleToUse(tx: IdentityTransaction, roleId: string): Promise<CustomRole> {
  const role = await tx.lockCustomRole(roleId, 'SHARE');
  if (!role) throw roleNotFound();
  if (!role.active) throw roleInactive(role.name);
  return role;
}

/** Shared by the API and the create-owner CLI: duplicate check, insert and USER_CREATED in one transaction. */
async function insertAccount(
  tx: IdentityTransaction, account: NewAccount, passwordHash: string, actor: AuditActor | null,
  meta: RequestMeta, source: 'api' | 'cli', now: Date,
): Promise<UserRecord> {
  if (await tx.findUserByUsername(account.username)) throw usernameTaken();
  if (account.custom_role_id) await lockCustomRoleToUse(tx, account.custom_role_id);
  if (account.kitchen_location_id) await checkKitchenLocation(tx, account.kitchen_location_id, account.branch_id);
  if (account.pos_department_id) await checkStationDepartment(tx, account.pos_department_id, account.branch_id);
  const user = await tx.insertUser({
    id: randomUUID(), username: account.username, display_name: account.display_name, role: account.role,
    branch_id: account.branch_id, kitchen_location_id: account.kitchen_location_id, pos_department_id: account.pos_department_id,
    custom_role_id: account.custom_role_id, password_hash: passwordHash, must_change_password: account.must_change_password,
    password_changed_at: account.must_change_password ? null : now,
  }, now);
  await tx.appendAudit({
    event_type: 'USER_CREATED', actor, target_user_id: user.id, ip: meta.ip,
    details: {
      source, username: user.username, display_name: user.display_name, role: user.role, branch_id: user.branch_id,
      ...(user.kitchen_location_id ? { kitchen_location_id: user.kitchen_location_id } : {}),
      ...(user.pos_department_id ? { pos_department_id: user.pos_department_id } : {}),
      ...(user.custom_role_id ? { custom_role_id: user.custom_role_id, custom_role_name: user.custom_role_name } : {}),
    },
  });
  return user;
}

export class UserService {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly config: IdentityConfig,
    private readonly clock: () => Date,
  ) {}

  private get standard(): StandardLifetimes {
    return { idleMinutes: this.config.sessionIdleMinutes, maxHours: this.config.sessionMaxHours };
  }

  /** GET /api/users/:id/sessions (design 4.5): the user's active logins with their phone; never a token or hash. */
  async listSessions(context: unknown, id: unknown): Promise<SessionView[]> {
    requireUserManager(context);
    const userId = parseUserId(id);
    if (!await this.repository.findUserById(userId)) throw userNotFound();
    const rows = await this.repository.listActiveSessions(userId, this.clock());
    return rows.map(toSessionView);
  }

  /** GET /api/users/sessions (Mahir 7.3): the logins of every user, the same rows and fields as listSessions. */
  async listAllSessions(context: unknown): Promise<{ sessions: UserSessionRow[] }> {
    const actor = requireUserManager(context);
    const sessions = (await this.repository.listAllActiveSessions(this.clock())).map(({ session, user }): UserSessionRow => ({
      ...toSessionView(session),
      user: { id: user.id, display_name: user.display_name, role: user.role, custom_role: customRoleOf(user) },
      current: session.id === actor.sessionId,
    }));
    // The repository gives them last used first; the sort is stable, so that order stays within a person.
    return {
      sessions: sessions.sort((a, b) => a.user.display_name.localeCompare(b.user.display_name)
        || (a.user.id === b.user.id ? 0 : a.user.id < b.user.id ? -1 : 1) || Number(b.current) - Number(a.current)),
    };
  }

  /**
   * POST /api/users/:id/sessions/:sessionId/revoke (design 4.5, "End
   * session"): revokes that one login (REVOKED_BY_OWNER) and disables its
   * phone notifications in the same transaction; identity_changed closes its
   * open streams at once; its lock-screen tokens then fail the session check.
   */
  async revokeSession(context: unknown, id: unknown, sessionIdParam: unknown, meta: RequestMeta): Promise<void> {
    const actor = requireUserManager(context);
    const userId = parseUserId(id);
    const sessionId = z.uuid().safeParse(sessionIdParam);
    const now = this.clock();
    await this.repository.transaction(async tx => {
      if (!await tx.lockUser(userId)) throw userNotFound();
      const session = sessionId.success ? await tx.lockSession(sessionId.data) : null;
      if (!session || session.user_id !== userId || session.revoked_at) throw sessionNotFound();
      if (!await tx.revokeSession(session.id, 'REVOKED_BY_OWNER', now)) throw sessionNotFound();
      await tx.appendAudit({
        event_type: 'SESSION_REVOKED', actor, target_user_id: userId, ip: meta.ip,
        details: { session_id: session.id, session_class: session.session_class },
      });
    });
  }

  private checkLength(password: string): void {
    if (password.length < this.config.passwordMinLength) throw passwordTooShort(this.config.passwordMinLength);
  }

  async list(context: unknown): Promise<UserSummary[]> {
    requireUserManager(context);
    const now = this.clock();
    const users = await this.repository.listUsers();
    return users
      .sort((a, b) => a.display_name.localeCompare(b.display_name) || a.username.localeCompare(b.username))
      .map(user => toUserSummary(user, now));
  }

  async create(context: unknown, body: unknown, meta: RequestMeta): Promise<UserSummary> {
    const actor = requireUserManager(context);
    const input = createUserSchema.parse(body);
    const customRoleId = input.custom_role_id ?? null;
    // The base never changes, so it can be read before the transaction; the role itself is checked under its lock.
    const customRole = customRoleId ? await this.repository.findCustomRole(customRoleId) : null;
    if (customRoleId && !customRole) throw roleNotFound();
    if (customRole) checkRoleMatchesBase(input.role, customRole.base_role);
    const role = customRole?.base_role ?? input.role;
    if (!role) throw new Error('Role missing after validation');
    const kitchenLocationId = checkKitchenLinkOnCreate(role, input.kitchen_location_id);
    const posDepartmentId = checkStationLinkOnCreate(role, input.pos_department_id);
    this.checkLength(input.temporary_password);
    const passwordHash = await hashPassword(input.temporary_password);
    const now = this.clock();
    const user = await this.repository.transaction(async tx => {
      if (customRoleId) await tx.lockForRoleWrite(actor.userId, null);
      return insertAccount(tx, {
        username: input.username, display_name: input.display_name, role,
        branch_id: input.branch_id ?? actor.branchId, kitchen_location_id: kitchenLocationId, pos_department_id: posDepartmentId,
        custom_role_id: customRoleId, must_change_password: true,
      }, passwordHash, actor, meta, 'api', now);
    });
    return toUserSummary(user, now);
  }

  async update(context: unknown, id: unknown, body: unknown, meta: RequestMeta): Promise<UserSummary> {
    requireUserManager(context);
    const attempt = (ownersFirst: true | null) => this.repository.transaction(tx => this.updateIn(tx, context, id, body, meta, ownersFirst));
    const user = await attempt(null) ?? await attempt(true);
    if (!user) throw new Error('User update was not decided with the Owners locked');
    return user;
  }

  /**
   * The body of `update` in the caller's transaction (Mahir 11.5: "Kaam chhor diya" switches the login off together with
   * the staff record, the rider and the waiter). Lock order (Mahir 7.4): the active Owners, then the person, then
   * custom_role, then user_session. The Owners are locked, in one fixed order, only to change an active Owner (the
   * last-Owner rule: concurrent demotions cannot both succeed or deadlock). A change of anyone else holds no Owner's row:
   * a write of another module that locks its own user and then the Owner who approved it would wait for that row while this
   * change waits for that user (F-2). `ownersFirst` null: decided from a read without a lock; the answer null: that read
   * was overtaken, so the caller runs its whole transaction again with true.
   */
  async updateIn(tx: IdentityTransaction, context: unknown, id: unknown, body: unknown, meta: RequestMeta, ownersFirst: true | null): Promise<UserSummary | null> {
    const actor = requireUserManager(context);
    const userId = parseUserId(id);
    const input = patchUserSchema.parse(body);
    const now = this.clock();
    const lockOwners = ownersFirst ?? isActiveOwner(await tx.findUserById(userId));
    const activeOwnerIds = lockOwners ? await tx.lockActiveOwnerIds() : [];
    const before = await tx.lockUser(userId);
    if (!before) throw userNotFound();
    if (!lockOwners && isActiveOwner(before)) return null;
    let patch = input;
    if (typeof input.custom_role_id === 'string') {
      const known = await tx.findCustomRole(input.custom_role_id);
      if (!known) throw roleNotFound();
      checkRoleMatchesBase(input.role, known.base_role);
      // The stored id: the same role written in capitals is not a role change (which would clear Allow / Block).
      patch = { ...input, role: known.base_role, custom_role_id: known.id };
    }
    const changes = planUserUpdate(actor.userId, before, patch, activeOwnerIds);
    // Given a custom role, or coming back on the one they kept: it must be active.
    const customRoleId = changes.custom_role_id ?? (changes.active === true && !isRoleChange(changes) ? before.custom_role_id : null);
    if (customRoleId) await lockCustomRoleToUse(tx, customRoleId);
    const linkToCheck = planKitchenLink(before, patch, changes);
    if (linkToCheck) await checkKitchenLocation(tx, linkToCheck, before.branch_id);
    const departmentToCheck = planStationLink(before, patch, changes);
    if (departmentToCheck) await checkStationDepartment(tx, departmentToCheck, before.branch_id);
    if (Object.keys(changes).length === 0) return toUserSummary(before, now);
    const after = await tx.updateUser(userId, changes, now);
    let sessionsRevoked = changes.active === false ? await tx.revokeUserSessions(userId, 'USER_DEACTIVATED', now) : 0;
    // pos-2-contract.md 5.2: a role change to or from STATION, or a new department, ends every open session
    // in the same transaction (DB backstop: deferred identity_check_station_change).
    if (isStationChange(before, changes)) sessionsRevoked += await tx.revokeUserSessions(userId, 'STATION_CHANGED', now);
    // A new role (also another custom role of the same base) starts from that role's permissions: personal Allow/Block settings are cleared.
    const roleChange = isRoleChange(changes);
    const overridesCleared = roleChange ? await tx.findOverrides(userId) : [];
    if (overridesCleared.length > 0) await tx.setOverrides(userId, overridesCleared.map(o => o.code), [], actor.userId, now);
    // 4.5: a role change away from Owner / Manager (or losing every approver code with it, approver.ts) ends approval phones now.
    if (roleChange) await tx.endIneligibleApprovalPhones({ userId }, 'ROLE_CHANGED', now, this.standard);
    const customRoleName = (user: UserRecord) => (changes.custom_role_id !== undefined ? { custom_role_name: user.custom_role_name } : {});
    const changed = Object.keys(changes) as (keyof typeof changes)[];
    await tx.appendAudit({
      event_type: 'USER_UPDATED', actor, target_user_id: userId, ip: meta.ip,
      details: {
        before: { ...Object.fromEntries(changed.map(key => [key, before[key]])), ...customRoleName(before) },
        after: { ...Object.fromEntries(changed.map(key => [key, after[key]])), ...customRoleName(after) },
        sessions_revoked: sessionsRevoked,
        ...(roleChange ? { overrides_cleared: overridesCleared } : {}),
      },
    });
    return toUserSummary(after, now);
  }

  async resetPassword(context: unknown, id: unknown, body: unknown, meta: RequestMeta): Promise<UserSummary> {
    const actor = requireUserManager(context);
    const userId = parseUserId(id);
    if (userId === actor.userId) {
      // An Owner changes their own password with change-password, which checks the current one.
      throw new AppError(409, 'CANNOT_RESET_SELF', 'Use "Change password" for your own account');
    }
    const input = resetPasswordSchema.parse(body);
    this.checkLength(input.temporary_password);
    const passwordHash = await hashPassword(input.temporary_password);
    const now = this.clock();
    const user = await this.repository.transaction(async tx => {
      const before = await tx.lockUser(userId);
      if (!before) throw userNotFound();
      const after = await tx.updateUser(userId, {
        password_hash: passwordHash, must_change_password: true, failed_login_count: 0, locked_until: null, password_changed_at: now,
      }, now);
      const sessionsRevoked = await tx.revokeUserSessions(userId, 'PASSWORD_RESET', now);
      await tx.appendAudit({
        event_type: 'PASSWORD_RESET', actor, target_user_id: userId, ip: meta.ip,
        details: { was_locked: before.locked_until !== null && before.locked_until > now, sessions_revoked: sessionsRevoked },
      });
      return after;
    });
    return toUserSummary(user, now);
  }

  async revokeSessions(context: unknown, id: unknown, meta: RequestMeta): Promise<void> {
    const actor = requireUserManager(context);
    const userId = parseUserId(id);
    const now = this.clock();
    await this.repository.transaction(async tx => {
      if (!await tx.lockUser(userId)) throw userNotFound();
      const sessionsRevoked = await tx.revokeUserSessions(userId, 'REVOKED_BY_OWNER', now);
      await tx.appendAudit({
        event_type: 'SESSIONS_REVOKED', actor, target_user_id: userId, ip: meta.ip,
        details: { sessions_revoked: sessionsRevoked },
      });
    });
  }
}

export const ownerAccountSchema = z.object({
  username: usernameSchema,
  display_name: displayNameSchema,
  branch_id: branchIdSchema,
  password: passwordFieldSchema,
}).strict();

/**
 * Creates an active OWNER that does not have to change its password
 * (`npm run user:create-owner`). Audited as USER_CREATED with no actor and
 * source "cli". Refuses an existing username (409 USERNAME_TAKEN).
 */
export async function createOwnerAccount(
  repository: IdentityRepository, input: unknown, passwordMinLength: number, now: Date,
): Promise<UserRecord> {
  const account = ownerAccountSchema.parse(input);
  if (account.password.length < passwordMinLength) throw passwordTooShort(passwordMinLength);
  const passwordHash = await hashPassword(account.password);
  return repository.transaction(tx => insertAccount(tx, {
    username: account.username, display_name: account.display_name, role: 'OWNER', branch_id: account.branch_id,
    kitchen_location_id: null, pos_department_id: null, custom_role_id: null, must_change_password: false,
  }, passwordHash, null, { ip: null, userAgent: null }, 'cli', now));
}
