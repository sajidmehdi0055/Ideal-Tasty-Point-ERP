import { AppError } from '../../../src/errors.js';
import type {
  AuditEvent, BuiltInRoleChange, GrantsUser, IdentityRepository, PermissionGrants, IdentityTransaction, KitchenLinkLocation, NewSession, NewUser, RefreshTokenMatch, RevokeReason, SessionRecord,
  StandardLifetimes, StationLinkDepartment, UserChanges,
} from '../../../src/identity/application/identity-repository.js';
import { roleNameTaken, type CustomRole } from '../../../src/identity/domain/custom-role.js';
import type { ApprovalDevice } from '../../../src/identity/application/push-device-port.js';
import { approvalPhoneUserEligible, type ApprovalPhoneEndReason } from '../../../src/identity/domain/session-class.js';
import type { Role, UserRecord } from '../../../src/identity/domain/user.js';
import {
  ACCOUNTANT_STARTING_CODES, CASHIER_STARTING_CODES, effectivePermissions, GRANTABLE_CODES, KITCHEN_STARTING_CODES, STATION_STARTING_CODES, type EditableRole, type PermissionOverride,
} from '../../../src/identity/domain/permissions.js';

interface StoredSession extends SessionRecord {
  refresh_token_hash: string;
}

const copyUser = (user: UserRecord): UserRecord => ({ ...user });
const copySession = (session: StoredSession): SessionRecord => {
  const { refresh_token_hash: _current, ...rest } = session;
  void _current;
  return { ...rest };
};

/** Fake IdentityRepository for route tests; a failed transaction restores the previous state. */
export class InMemoryIdentityRepository implements IdentityRepository {
  users = new Map<string, UserRecord>();
  sessions = new Map<string, StoredSession>();
  audit: AuditEvent[] = [];
  /** Rotation history: token hash -> session and rotation time. */
  history = new Map<string, { sessionId: string; rotatedAt: Date; graceAllowed: boolean }>();
  touches = 0;
  /** Seeded like the migrations: Manager every grantable code, Store Keeper none, Kitchen its starting codes. */
  rolePermissions: Record<EditableRole, Set<string>> = {
    MANAGER: new Set(GRANTABLE_CODES.filter(code => code !== 'dashboard.supplier.view')), STORE_KEEPER: new Set(), KITCHEN: new Set(KITCHEN_STARTING_CODES),
    CASHIER: new Set(CASHIER_STARTING_CODES), ACCOUNTANT: new Set(ACCOUNTANT_STARTING_CODES), STATION: new Set(STATION_STARTING_CODES),
  };
  /** Stock locations the kitchen-link check can see (ADR-0019 D-02). */
  locations = new Map<string, KitchenLinkLocation>();
  /** POS departments the department-screen link check can see (ADR-0023 D-01). */
  departments = new Map<string, StationLinkDepartment>();

  /** The joined kitchen_location_name, as the Pg repository returns it. */
  private withLocationName(user: UserRecord): UserRecord {
    return {
      ...user, kitchen_location_name: user.kitchen_location_id ? this.locations.get(user.kitchen_location_id)?.name ?? null : null,
      pos_department_name: user.pos_department_id ? this.departments.get(user.pos_department_id)?.name ?? null : null,
      custom_role_name: user.custom_role_id ? this.customRoles.get(user.custom_role_id)?.name ?? null : null,
    };
  }

  private customRole(id: string): CustomRole | null {
    const found = this.customRoles.get(id);
    return found ? { id: found.id, name: found.name, description: found.description, base_role: found.base_role, active: found.active } : null;
  }

  private saveCustomRole(role: CustomRole, codes: string[], updated_by: string, updated_at: Date): void {
    const taken = [...this.customRoles.values()].some(r => r.id !== role.id && r.name.toLowerCase() === role.name.toLowerCase());
    if (taken) throw roleNameTaken();
    this.customRoles.set(role.id, { ...role, codes: [...codes].sort(), updated_at, updated_by });
  }
  overrides = new Map<string, PermissionOverride[]>();
  /** Custom roles (Mahir 7.1) with their codes. */
  customRoles = new Map<string, CustomRole & { codes: string[]; updated_at: Date; updated_by: string }>();
  roleChanges = new Map<EditableRole, { changed_at: Date; changed_by: string }>();
  /** Push devices with the screen-lock tick, by session (what the Notifications port would answer). */
  approvalDevices = new Map<string, ApprovalDevice>();

  private endApprovalPhoneNow(sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes): boolean {
    const session = this.sessions.get(sessionId);
    if (!session || session.revoked_at || session.session_class !== 'APPROVAL_PHONE') return false;
    const absolute = new Date(Math.min(session.absolute_expires_at.getTime(), session.created_at.getTime() + standard.maxHours * 3_600_000));
    const idle = new Date(Math.min(session.idle_expires_at.getTime(), session.last_used_at.getTime() + standard.idleMinutes * 60_000, absolute.getTime()));
    this.sessions.set(sessionId, { ...session, session_class: 'STANDARD', class_changed_at: now, absolute_expires_at: absolute, idle_expires_at: idle });
    this.audit.push({ event_type: 'APPROVAL_PHONE_ENDED', actor: null, target_user_id: session.user_id, ip: null, details: { session_id: sessionId, reason } });
    return true;
  }

  /** Same rule as identity_role_codes: the custom role's list, or else the built-in one. */
  grantsOf(user: GrantsUser): PermissionGrants {
    const role = user.role;
    const custom = user.custom_role_id ? this.customRoles.get(user.custom_role_id) : undefined;
    return {
      rolePermissions: custom ? [...custom.codes] : role === 'OWNER' || role === 'PURCHASER' ? [] : [...this.rolePermissions[role]],
      overrides: (this.overrides.get(user.id) ?? []).map(o => ({ ...o })),
    };
  }

  async transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T> {
    const snapshot = {
      users: new Map([...this.users].map(([id, user]) => [id, { ...user }])),
      sessions: new Map([...this.sessions].map(([id, session]) => [id, { ...session }])),
      audit: [...this.audit],
      history: new Map(this.history),
      rolePermissions: {
        MANAGER: new Set(this.rolePermissions.MANAGER), STORE_KEEPER: new Set(this.rolePermissions.STORE_KEEPER),
        KITCHEN: new Set(this.rolePermissions.KITCHEN), CASHIER: new Set(this.rolePermissions.CASHIER),
        ACCOUNTANT: new Set(this.rolePermissions.ACCOUNTANT), STATION: new Set(this.rolePermissions.STATION),
      },
      overrides: new Map(this.overrides),
      customRoles: new Map(this.customRoles),
      roleChanges: new Map(this.roleChanges),
    };
    try {
      return await work(this.tx());
    } catch (error) {
      this.users = snapshot.users;
      this.sessions = snapshot.sessions;
      this.audit = snapshot.audit;
      this.history = snapshot.history;
      this.rolePermissions = snapshot.rolePermissions;
      this.overrides = snapshot.overrides;
      this.customRoles = snapshot.customRoles;
      this.roleChanges = snapshot.roleChanges;
      throw error;
    }
  }

  private byUsername(username: string): UserRecord | null {
    return [...this.users.values()].find(user => user.username === username.toLowerCase()) ?? null;
  }

  private tx(): IdentityTransaction {
    const lockUser = async (id: string) => { const user = this.users.get(id); return user ? copyUser(user) : null; };
    return {
      lockUser,
      findUserById: lockUser,
      findUserByUsername: async username => { const user = this.byUsername(username); return user ? copyUser(user) : null; },
      lockKitchenLinkLocation: async (id: string) => { const location = this.locations.get(id); return location ? { ...location } : null; },
      lockStationDepartment: async (id: string) => { const department = this.departments.get(id); return department ? { ...department } : null; },
      lockActiveOwnerIds: async () => [...this.users.values()].filter(u => u.role === 'OWNER' && u.active).map(u => u.id).sort(),
      insertUser: async (user: NewUser, now: Date) => {
        if (this.byUsername(user.username)) throw new AppError(409, 'USERNAME_TAKEN', 'This username is already in use');
        const record: UserRecord = this.withLocationName({
          ...user, kitchen_location_name: null, pos_department_name: null, custom_role_name: null, active: true, failed_login_count: 0, locked_until: null, last_login_at: null,
          created_at: now, updated_at: now,
        });
        this.users.set(record.id, record);
        return copyUser(record);
      },
      updateUser: async (id: string, changes: UserChanges, now: Date) => {
        const user = this.users.get(id);
        if (!user) throw new Error('missing user');
        const updated = this.withLocationName({
          ...user, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)), updated_at: now,
        });
        this.users.set(id, updated);
        return copyUser(updated);
      },
      insertSession: async (session: NewSession) => {
        if ([...this.sessions.values()].some(s => s.refresh_token_hash === session.refresh_token_hash)) throw new Error('duplicate hash');
        this.sessions.set(session.id, {
          id: session.id, user_id: session.user_id, created_at: session.created_at, last_used_at: session.created_at,
          idle_expires_at: session.idle_expires_at, absolute_expires_at: session.absolute_expires_at,
          revoked_at: null, revoked_reason: null, refresh_token_hash: session.refresh_token_hash, session_class: session.session_class ?? 'STANDARD',
          class_changed_at: null,
        });
      },
      lockSessionByRefreshHash: async (hash: string): Promise<RefreshTokenMatch | null> => {
        for (const session of this.sessions.values()) {
          if (session.refresh_token_hash === hash) return { session: copySession(session), matched: 'CURRENT' };
        }
        const old = this.history.get(hash);
        const session = old ? this.sessions.get(old.sessionId) : undefined;
        return old && session ? { session: copySession(session), matched: 'HISTORY', rotatedAt: old.rotatedAt, graceAllowed: old.graceAllowed } : null;
      },
      lockSession: async (id: string) => { const session = this.sessions.get(id); return session ? copySession(session) : null; },
      rotateRefreshToken: async (id: string, newHash: string, now: Date, idleExpiresAt: Date, graceAllowed: boolean) => {
        const session = this.sessions.get(id);
        if (!session) throw new Error('missing session');
        this.history.set(session.refresh_token_hash, { sessionId: id, rotatedAt: now, graceAllowed });
        this.sessions.set(id, { ...session, refresh_token_hash: newHash, last_used_at: now, idle_expires_at: idleExpiresAt });
      },
      revokeSession: async (id: string, reason: RevokeReason, now: Date) => {
        const session = this.sessions.get(id);
        if (!session || session.revoked_at) return false;
        this.sessions.set(id, { ...session, revoked_at: now, revoked_reason: reason });
        return true;
      },
      revokeUserSessions: async (userId: string, reason: RevokeReason, now: Date, exceptSessionId?: string) => {
        let count = 0;
        for (const session of this.sessions.values()) {
          if (session.user_id === userId && !session.revoked_at && session.id !== exceptSessionId) {
            this.sessions.set(session.id, { ...session, revoked_at: now, revoked_reason: reason });
            count += 1;
          }
        }
        return count;
      },
      endExpiredSessions: async (userId: string, now: Date) => {
        let count = 0;
        for (const session of this.sessions.values()) {
          if (session.user_id === userId && !session.revoked_at && !this.approvalDevices.has(session.id)
            && (session.idle_expires_at <= now || session.absolute_expires_at <= now)) {
            this.sessions.set(session.id, { ...session, revoked_at: now, revoked_reason: 'EXPIRED' });
            count += 1;
          }
        }
        return count;
      },
      revokeOpenStationSessions: async (userId: string, now: Date) => {
        const ids: string[] = [];
        for (const session of this.sessions.values()) {
          if (session.user_id === userId && session.session_class === 'STATION_SCREEN' && !session.revoked_at) {
            this.sessions.set(session.id, { ...session, revoked_at: now, revoked_reason: 'REPLACED_BY_LOGIN' });
            ids.push(session.id);
          }
        }
        return ids.sort();
      },
      appendAudit: async (event: AuditEvent) => { this.audit.push(event); },
      lockRolePermissions: async (role: EditableRole) => [...this.rolePermissions[role]],
      lockForRoleWrite: async () => undefined,
      findCustomRole: async (id: string) => this.customRole(id),
      lockCustomRole: async (id: string) => this.customRole(id),
      customRoleCodes: async (id: string) => [...this.customRoles.get(id)?.codes ?? []],
      activeUsersOfCustomRole: async (id: string) =>
        [...this.users.values()].filter(u => u.custom_role_id === id && u.active).map(u => u.display_name).sort(),
      insertCustomRole: async (role: CustomRole, codes: string[], actorUserId: string, now: Date) => this.saveCustomRole(role, codes, actorUserId, now),
      updateCustomRole: async (role: CustomRole, added: string[], removed: string[], actorUserId: string, now: Date) => {
        const kept = (this.customRoles.get(role.id)?.codes ?? []).filter(code => !removed.includes(code));
        this.saveCustomRole(role, [...kept, ...added], actorUserId, now);
      },
      setRolePermissions: async (role: EditableRole, added: string[], removed: string[], actorUserId: string, now: Date) => {
        this.roleChanges.set(role, { changed_at: now, changed_by: actorUserId });
        const next = new Set(this.rolePermissions[role]);
        for (const code of removed) next.delete(code);
        for (const code of added) next.add(code);
        this.rolePermissions = { ...this.rolePermissions, [role]: next };
      },
      findOverrides: async (userId: string) => (this.overrides.get(userId) ?? []).map(o => ({ ...o })),
      setOverrides: async (userId: string, removedCodes: string[], added: PermissionOverride[]) => {
        const kept = (this.overrides.get(userId) ?? []).filter(o => !removedCodes.includes(o.code));
        this.overrides.set(userId, [...kept, ...added.map(o => ({ ...o }))]);
      },
      approvalDeviceOf: async (sessionId: string) => this.approvalDevices.get(sessionId) ?? null,
      enterApprovalPhone: async (sessionId: string, newHash: string, now: Date, absolute: Date, idle: Date) => {
        const session = this.sessions.get(sessionId);
        if (!session) throw new Error('missing session');
        const user = this.users.get(session.user_id);
        if (!user || !['OWNER', 'MANAGER'].includes(user.role)) throw new Error('guard: only an Owner or Manager');
        this.history.set(session.refresh_token_hash, { sessionId, rotatedAt: now, graceAllowed: true });
        this.sessions.set(sessionId, {
          ...session, session_class: 'APPROVAL_PHONE', class_changed_at: now, absolute_expires_at: absolute, last_used_at: now,
          idle_expires_at: idle, refresh_token_hash: newHash,
        });
      },
      endApprovalPhone: async (sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes) =>
        this.endApprovalPhoneNow(sessionId, reason, now, standard),
      endIneligibleApprovalPhones: async (scope: { userId: string } | { role: string }, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes) => {
        let ended = 0;
        for (const session of [...this.sessions.values()]) {
          const user = this.users.get(session.user_id);
          if (!user || session.session_class !== 'APPROVAL_PHONE' || session.revoked_at) continue;
          if ('userId' in scope ? user.id !== scope.userId : user.role !== scope.role) continue;
          const g = this.grantsOf(user);
          if (approvalPhoneUserEligible(user, effectivePermissions(user.role, g.rolePermissions, g.overrides))) continue;
          if (this.endApprovalPhoneNow(session.id, reason, now, standard)) ended += 1;
        }
        return ended;
      },
    };
  }

  async findUserByUsername(username: string) { const user = this.byUsername(username); return user ? copyUser(user) : null; }
  async findUserById(id: string) { const user = this.users.get(id); return user ? copyUser(user) : null; }
  async listUsers() { return [...this.users.values()].map(copyUser); }
  async findSessionWithUser(sessionId: string) {
    const session = this.sessions.get(sessionId);
    const user = session ? this.users.get(session.user_id) : undefined;
    return session && user ? { session: copySession(session), user: copyUser(user), grants: this.grantsOf(user) } : null;
  }
  async findPermissionGrants(user: GrantsUser) { return this.grantsOf(user); }
  async listActiveUsersWithGrants() {
    return [...this.users.values()].filter(u => u.active).map(u => {
      const { id, display_name, role, custom_role_id, custom_role_name } = this.withLocationName(u);
      return { user: { id, display_name, role, custom_role_id, custom_role_name }, grants: this.grantsOf(u) };
    });
  }
  async listRolePermissions() {
    return {
      MANAGER: [...this.rolePermissions.MANAGER], STORE_KEEPER: [...this.rolePermissions.STORE_KEEPER],
      KITCHEN: [...this.rolePermissions.KITCHEN], CASHIER: [...this.rolePermissions.CASHIER],
      ACCOUNTANT: [...this.rolePermissions.ACCOUNTANT], STATION: [...this.rolePermissions.STATION],
    };
  }
  async listBuiltInRoleChanges(): Promise<BuiltInRoleChange[]> {
    return [...this.roleChanges].map(([role, change]) => ({
      role, changed_at: change.changed_at, changed_by_name: this.users.get(change.changed_by)?.display_name ?? null,
    }));
  }
  async listCustomRoles() {
    return [...this.customRoles.values()].sort((a, b) => a.name.localeCompare(b.name)).map(({ updated_by, ...role }) => ({
      ...role, codes: [...role.codes], updated_by_name: this.users.get(updated_by)?.display_name ?? '',
    }));
  }
  async findCustomRole(id: string) { return this.customRole(id); }
  async countStaffByRole() {
    const rows = new Map<string, { role: Role; custom_role_id: string | null; active: number; inactive: number }>();
    for (const user of this.users.values()) {
      const key = `${user.role}:${user.custom_role_id ?? ''}`;
      const row = rows.get(key) ?? { role: user.role, custom_role_id: user.custom_role_id, active: 0, inactive: 0 };
      row[user.active ? 'active' : 'inactive'] += 1;
      rows.set(key, row);
    }
    return [...rows.values()];
  }
  async listRoleStaff(role: Role, customRoleId: string | null) {
    return [...this.users.values()].filter(u => u.role === role && u.custom_role_id === customRoleId)
      .sort((a, b) => a.display_name.localeCompare(b.display_name))
      .map(u => ({ id: u.id, display_name: u.display_name, active: u.active, overrides: (this.overrides.get(u.id) ?? []).map(o => ({ ...o })) }));
  }
  async touchSession(sessionId: string, now: Date, idleExpiresAt: Date) {
    const session = this.sessions.get(sessionId);
    if (!session || session.revoked_at) return;
    this.touches += 1;
    this.sessions.set(sessionId, { ...session, last_used_at: now, idle_expires_at: idleExpiresAt });
  }
  async appendAudit(event: AuditEvent) { this.audit.push(event); }
  async approvalDeviceOf(sessionId: string) { return this.approvalDevices.get(sessionId) ?? null; }
  async endApprovalPhone(sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes) {
    return this.endApprovalPhoneNow(sessionId, reason, now, standard);
  }
  async listActiveSessions(userId: string, now: Date) {
    return [...this.sessions.values()]
      .filter(s => s.user_id === userId && !s.revoked_at && s.idle_expires_at > now && s.absolute_expires_at > now)
      .map(s => {
        const device = this.approvalDevices.get(s.id);
        return {
          id: s.id, session_class: s.session_class, device_label: device?.deviceLabel ?? null, push_on: device !== undefined,
          lock_screen_ack: device !== undefined, user_agent: null, created_at: s.created_at, last_used_at: s.last_used_at,
          idle_expires_at: s.idle_expires_at, absolute_expires_at: s.absolute_expires_at, login_expired: false,
        };
      });
  }
  async listAllActiveSessions(now: Date) {
    const lists = await Promise.all([...this.users.values()].map(async stored => {
      const { id, display_name, role, custom_role_id, custom_role_name } = this.withLocationName(stored);
      const user = { id, display_name, role, custom_role_id, custom_role_name };
      return (await this.listActiveSessions(id, now)).map(session => ({ session, user }));
    }));
    return lists.flat().sort((a, b) => b.session.last_used_at.getTime() - a.session.last_used_at.getTime());
  }
  async listUsersWithPermission(branchId: string, code: string) {
    return [...this.users.values()]
      .filter(u => u.active && u.branch_id === branchId)
      .filter(u => { const g = this.grantsOf(u); return effectivePermissions(u.role, g.rolePermissions, g.overrides).includes(code); })
      .map(u => ({ userId: u.id, role: u.role, kitchenLocationId: u.kitchen_location_id }))
      .sort((a, b) => (a.userId < b.userId ? -1 : 1));
  }
}
