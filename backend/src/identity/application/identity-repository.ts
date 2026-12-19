import type { EditableRole, PermissionOverride } from '../domain/permissions.js';
import type { ApprovalPhoneEndReason, SessionClass } from '../domain/session-class.js';
import type { Role, UserRecord } from '../domain/user.js';
import type { ApprovalDevice, SessionDevice } from './push-device-port.js';

export const AUDIT_EVENTS = [
  'LOGIN_SUCCEEDED', 'LOGIN_FAILED', 'ACCOUNT_LOCKED', 'LOGOUT', 'REFRESH_REUSE_DETECTED',
  'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_CREATED', 'USER_UPDATED', 'SESSIONS_REVOKED', 'REFRESH_GRACE_USED',
  'PERMISSIONS_CHANGED', 'APPROVAL_PHONE_STARTED', 'APPROVAL_PHONE_ENDED', 'SESSION_REVOKED',
  // POS-2 (pos-2-contract.md 4.4, 5.7): a department screen's refused request.
  'STATION_ACCESS_REFUSED',
  // Mahir 1.8 (mahir-1.8-discount-popup-contract.md 4 S-7): an approver's password accepted on another user's screen.
  'APPROVER_VERIFIED',
] as const;
export type AuditEventType = typeof AUDIT_EVENTS[number];

export const REVOKE_REASONS = [
  'LOGOUT', 'REFRESH_REUSE', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'USER_DEACTIVATED', 'REVOKED_BY_OWNER', 'ACCOUNT_LOCKED',
  // POS-2 (pos-2-contract.md 5.2, 5.6): role / department link changed; a new login of the same STATION user.
  'STATION_CHANGED', 'REPLACED_BY_LOGIN',
] as const;
export type RevokeReason = typeof REVOKE_REASONS[number];

/** Who acted, with role and branch as they were at that moment. */
export interface AuditActor { userId: string; role: string; branchId: string }

/** One security-log row. Must never contain a password, hash or token. */
export interface AuditEvent {
  event_type: AuditEventType;
  /** null when there is no actor (CLI, failed login, refresh reuse). */
  actor: AuditActor | null;
  target_user_id: string | null;
  username_attempted?: string | null;
  ip: string | null;
  details?: Record<string, unknown> | null;
}

export interface SessionRecord {
  id: string;
  user_id: string;
  created_at: Date;
  last_used_at: Date;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: RevokeReason | null;
  /** ADR-0014 update (approval phones) and ADR-0023 (STATION_SCREEN): set by the server only. */
  session_class: SessionClass;
  class_changed_at: Date | null;
}

/** One active login for the Owner's "Devices and logins" (design 4.5). Never a token or hash. */
export interface SessionListRow {
  id: string;
  session_class: SessionClass;
  device_label: string | null;
  push_on: boolean;
  lock_screen_ack: boolean;
  /** The login is past its idle or absolute expiry but not revoked; listed only while its device still receives alerts. */
  login_expired: boolean;
  user_agent: string | null;
  created_at: Date;
  last_used_at: Date;
  /** SESSION_NEVER for a STATION_SCREEN session (no end). */
  idle_expires_at: Date;
  absolute_expires_at: Date;
}

/** The standard lifetimes an approval phone falls back to. */
export interface StandardLifetimes { idleMinutes: number; maxHours: number }

export interface NewSession {
  id: string;
  user_id: string;
  refresh_token_hash: string;
  created_at: Date;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  user_agent: string | null;
  ip: string | null;
  /** Set only for a STATION user's login (5.2); other logins write no class (STANDARD by default). */
  session_class?: 'STATION_SCREEN';
}

export interface NewUser {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  branch_id: string;
  kitchen_location_id: string | null;
  /** ADR-0023 D-01: set exactly for STATION users. */
  pos_department_id: string | null;
  password_hash: string;
  must_change_password: boolean;
  password_changed_at: Date | null;
}

/** A POS department as the department-screen link check sees it (ADR-0023 D-01). */
export interface StationLinkDepartment {
  id: string;
  name: string;
  branch_id: string;
  active: boolean;
}

/** A stock location as the kitchen-link check sees it (ADR-0019 D-02). */
export interface KitchenLinkLocation {
  id: string;
  name: string;
  branch_id: string;
  location_type: string;
  active: boolean;
}

export type UserChanges = Partial<Pick<UserRecord,
  'display_name' | 'role' | 'active' | 'kitchen_location_id' | 'pos_department_id' | 'password_hash' | 'must_change_password' | 'failed_login_count'
  | 'locked_until' | 'last_login_at' | 'password_changed_at'>>;

export type RefreshTokenMatch =
  | { session: SessionRecord; matched: 'CURRENT' }
  /** An earlier token of the session; `rotatedAt` is when it was replaced; no grace when `graceAllowed` is false. */
  | { session: SessionRecord; matched: 'HISTORY'; rotatedAt: Date; graceAllowed: boolean };

/** What a user's effective permissions are computed from (ADR-0015). */
export interface PermissionGrants {
  /** Stored codes of the user's role (empty for OWNER, who always has everything). */
  rolePermissions: string[];
  overrides: PermissionOverride[];
}

/** Work inside one database transaction; row locks are held until it ends. */
export interface IdentityTransaction {
  /** SELECT ... FOR UPDATE. */
  lockUser(id: string): Promise<UserRecord | null>;
  /** Plain read without a lock (avoids lock-order deadlocks on the refresh path). */
  findUserById(id: string): Promise<UserRecord | null>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  /** Locks every active Owner row (stable order) and returns their ids. */
  lockActiveOwnerIds(): Promise<string[]>;
  /**
   * The location a Kitchen user is (to be) linked to, locked FOR SHARE so it
   * cannot be deactivated before this transaction ends. Null when missing.
   */
  lockKitchenLinkLocation(id: string): Promise<KitchenLinkLocation | null>;
  /**
   * The department a STATION user is (to be) linked to, locked FOR SHARE so
   * it cannot be switched off before this transaction ends. Null when missing.
   */
  lockStationDepartment(id: string): Promise<StationLinkDepartment | null>;
  /** Throws AppError 409 USERNAME_TAKEN on a duplicate username. */
  insertUser(user: NewUser, now: Date): Promise<UserRecord>;
  updateUser(id: string, changes: UserChanges, now: Date): Promise<UserRecord>;
  insertSession(session: NewSession): Promise<void>;
  /** Locks the session whose current refresh hash, or any earlier one, equals `hash`. */
  lockSessionByRefreshHash(hash: string): Promise<RefreshTokenMatch | null>;
  lockSession(id: string): Promise<SessionRecord | null>;
  /**
   * Moves the session's current refresh hash into the rotation history
   * (rotated_at = now) and makes `newHash` current; records activity.
   * `graceAllowed: false` (security rotations) makes any later use of the replaced token reuse.
   */
  rotateRefreshToken(id: string, newHash: string, now: Date, idleExpiresAt: Date, graceAllowed: boolean): Promise<void>;
  /** Revokes one session if it is not revoked yet; returns whether it changed. */
  revokeSession(id: string, reason: RevokeReason, now: Date): Promise<boolean>;
  /** Revokes every unrevoked session of the user (except one, if given); returns the count. */
  revokeUserSessions(userId: string, reason: RevokeReason, now: Date, exceptSessionId?: string): Promise<number>;
  /**
   * In the login transaction, after lockUser (pos-2-contract.md 5.6): ends the
   * user's open STATION_SCREEN sessions with REPLACED_BY_LOGIN, disables their
   * push devices (none in practice), NOTIFY identity_changed 'session:<id>' for
   * each (at COMMIT). Returns the ended session ids.
   */
  revokeOpenStationSessions(userId: string, now: Date): Promise<string[]>;
  appendAudit(event: AuditEvent): Promise<void>;
  /** Serialises changes to one role's permissions and returns its current codes. */
  lockRolePermissions(role: EditableRole): Promise<string[]>;
  setRolePermissions(role: EditableRole, added: string[], removed: string[], actorUserId: string, now: Date): Promise<void>;
  /** Current overrides of a user (call after lockUser, which serialises changes). */
  findOverrides(userId: string): Promise<PermissionOverride[]>;
  setOverrides(userId: string, removedCodes: string[], added: PermissionOverride[], actorUserId: string, now: Date): Promise<void>;
  /** The active push subscription with the screen-lock tick bound to this session (through the Notifications port). */
  approvalDeviceOf(sessionId: string): Promise<ApprovalDevice | null>;
  /**
   * Enters APPROVAL_PHONE (design 4.5 step 4) in ONE update: class, longer
   * absolute life and idle, and a rotated refresh token (history row with grace).
   */
  enterApprovalPhone(sessionId: string, newHash: string, now: Date, absoluteExpiresAt: Date, idleExpiresAt: Date): Promise<void>;
  /** Falls an approval phone back to the standard rule in place, with audit; false when it was not one. */
  endApprovalPhone(sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes): Promise<boolean>;
  /** Re-checks every unrevoked approval phone of a user or a role after a role / permission change; ends the ineligible ones. */
  endIneligibleApprovalPhones(scope: { userId: string } | { role: string }, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes): Promise<number>;
}

export interface IdentityRepository {
  transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  listUsers(): Promise<UserRecord[]>;
  /** Session, its user and the user's permission grants in one query. */
  findSessionWithUser(sessionId: string): Promise<{ session: SessionRecord; user: UserRecord; grants: PermissionGrants } | null>;
  findPermissionGrants(userId: string, role: Role): Promise<PermissionGrants>;
  /** Stored permissions of every editable role. */
  listRolePermissions(): Promise<Record<EditableRole, string[]>>;
  /** Records activity on an unrevoked session (sliding idle expiry). */
  touchSession(sessionId: string, now: Date, idleExpiresAt: Date): Promise<void>;
  /** A standalone security-log row (e.g. a failed login for an unknown username). */
  appendAudit(event: AuditEvent): Promise<void>;
  /**
   * Active users of the branch whose effective permissions (ADR-0015, the
   * same `effectivePermissions()` as login) include `code`, read now. The one
   * identity read of the Notifications module (P1 design 2.4).
   */
  listUsersWithPermission(branchId: string, code: string): Promise<{ userId: string; role: Role; kitchenLocationId: string | null }[]>;
  /** Approval-phone device of a session (outside a transaction: the per-use check). */
  approvalDeviceOf(sessionId: string): Promise<ApprovalDevice | null>;
  /** Falls an approval phone back in its own transaction (per-use backstop). */
  endApprovalPhone(sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes): Promise<boolean>;
  /** The user's active (unrevoked, unexpired) sessions with their push device. */
  listActiveSessions(userId: string, now: Date): Promise<SessionListRow[]>;
}

export type { SessionDevice };
