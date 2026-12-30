import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../../errors.js';
import { isUniqueViolation } from '../../platform/pg-errors.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import type {
  BuiltInRoleChange, CustomRoleDetails, EndReason, GrantsUser, PermissionGrants, RoleStaffCount, RoleStaffMember, AuditEvent, IdentityRepository, IdentityTransaction, KitchenLinkLocation, NewSession, NewUser, RefreshTokenMatch, SessionListRow, SessionRecord, SessionWithUser, StandardLifetimes, StationLinkDepartment, UserChanges, UserWithGrants,
} from '../application/identity-repository.js';
import { roleNameTaken, type CustomRole } from '../domain/custom-role.js';
import { EDITABLE_ROLES, effectivePermissions, type EditableRole, type PermissionOverride } from '../domain/permissions.js';
import type { Role, UserRecord } from '../domain/user.js';
import { approvalPhoneUserEligible, type ApprovalPhoneEndReason } from '../domain/session-class.js';
import type { ApprovalDevice, PushDevicePort } from '../application/push-device-port.js';
import { pushDeviceSql } from '../../notifications/persistence/push-device-sql.js';
import { endApprovalPhoneSql } from './approval-phone-sql.js';
import { fromDbTime, toDbTime } from './session-time.js';

// kitchen_location_name: the linked kitchen's name (ADR-0019 D-02); the unqualified
// kitchen_location_id inside the subquery is app_user's column.
const USER_COLUMNS = `id, username, display_name, role, branch_id, kitchen_location_id,
  (SELECT sl.name FROM stock_location sl WHERE sl.id = kitchen_location_id) AS kitchen_location_name,
  pos_department_id, (SELECT pd.name FROM pos_department pd WHERE pd.id = pos_department_id) AS pos_department_name,
  custom_role_id, (SELECT cr.name FROM custom_role cr WHERE cr.id = custom_role_id) AS custom_role_name,
  password_hash, must_change_password, active,
  failed_login_count, locked_until, last_login_at, password_changed_at, created_at, updated_at`;
const SESSION_COLUMNS = 'id, user_id, created_at, last_used_at, idle_expires_at, absolute_expires_at, revoked_at, revoked_reason, session_class, class_changed_at';

const OVERRIDES_SELECT = `
  (SELECT coalesce(json_agg(json_build_object('code', o.permission_code, 'effect', o.effect) ORDER BY o.permission_code), '[]')
     FROM user_permission_override o WHERE o.user_id = u.id) AS overrides`;

/**
 * Role codes and per-user overrides of user `u` (used in the session query and on their own). The database function
 * identity_role_codes is the one rule for which list applies: the custom role's, or else the built-in role's (Mahir 7.1).
 */
const GRANTS_SELECT = `
  identity_role_codes(u.role, u.custom_role_id) AS role_permissions,
  ${OVERRIDES_SELECT}`;

const CUSTOM_ROLE_COLUMNS = 'id, name, description, base_role, active';
async function findCustomRole(db: Pool | PoolClient, id: string): Promise<CustomRole | null> {
  return (await db.query<CustomRole>(`SELECT ${CUSTOM_ROLE_COLUMNS} FROM custom_role WHERE id = $1`, [id])).rows[0] ?? null;
}

/** custom_role_name_unique -> 409 ROLE_NAME_TAKEN. */
async function refuseTakenName(write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (isUniqueViolation(error)) throw roleNameTaken();
    throw error;
  }
}

function toGrants(row: { role_permissions: string[]; overrides: PermissionOverride[] }, role: string): PermissionGrants {
  return { rolePermissions: role === 'OWNER' ? [] : row.role_permissions, overrides: row.overrides };
}

const USER_UPDATABLE = new Set<keyof UserChanges>([
  'display_name', 'role', 'active', 'kitchen_location_id', 'pos_department_id', 'custom_role_id', 'password_hash', 'must_change_password', 'failed_login_count',
  'locked_until', 'last_login_at', 'password_changed_at',
]);

/** Builds `col = $n` pairs from a whitelist; column names never come from input. */
function setClause<K extends string>(changes: Partial<Record<K, unknown>>, allowed: Set<K>, firstIndex: number) {
  const columns: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(changes) as [K, unknown][]) {
    if (value === undefined) continue;
    if (!allowed.has(key)) throw new Error(`Column ${key} is not updatable`);
    columns.push(`${key} = $${firstIndex + values.length}`);
    values.push(value);
  }
  return { columns, values };
}

async function appendAudit(db: Pool | PoolClient, event: AuditEvent): Promise<void> {
  await db.query(
    `INSERT INTO identity_audit (id, event_type, actor_user_id, actor_role, actor_branch_id, target_user_id, username_attempted, ip, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [randomUUID(), event.event_type, event.actor?.userId ?? null, event.actor?.role ?? null, event.actor?.branchId ?? null,
      event.target_user_id, event.username_attempted ?? null, event.ip, event.details ? JSON.stringify(event.details) : null],
  );
}

/** User fields whose change can end or narrow a user's live streams (live data design 6.4). */
const STREAM_RELEVANT: readonly (keyof UserChanges)[] = [
  'role', 'active', 'kitchen_location_id', 'pos_department_id', 'custom_role_id', 'password_hash', 'must_change_password', 'locked_until',
];

/** A revoke reason -> why the session's push subscriptions are disabled (design 3.2). */
const DEVICE_REASON: Record<EndReason, 'LOGGED_OUT' | 'SESSIONS_REVOKED' | 'PASSWORD_RESET' | 'USER_DEACTIVATED'> = {
  LOGOUT: 'LOGGED_OUT', REFRESH_REUSE: 'SESSIONS_REVOKED', PASSWORD_CHANGED: 'SESSIONS_REVOKED', PASSWORD_RESET: 'PASSWORD_RESET',
  USER_DEACTIVATED: 'USER_DEACTIVATED', REVOKED_BY_OWNER: 'SESSIONS_REVOKED', ACCOUNT_LOCKED: 'SESSIONS_REVOKED',
  STATION_CHANGED: 'SESSIONS_REVOKED', REPLACED_BY_LOGIN: 'SESSIONS_REVOKED',
};

/** A session row as node-postgres returns it ('infinity' expiries arrive as the number Infinity). */
function sessionOf(row: Record<string, unknown>): SessionRecord {
  return reviveSession(row);
}

/** Exported for the VPS's read-only copy only (pg-copy-identity-repository.ts). */
export class PgIdentityTransaction implements IdentityTransaction {
  constructor(protected readonly client: PoolClient, private readonly devices: PushDevicePort) {}

  /**
   * NOTIFY identity_changed '<kind>:<id>' in this transaction (delivered at
   * COMMIT): every API process re-checks the matching open streams at once
   * instead of within 60 s. Ids only, never content.
   */
  private async identityChanged(payload: string): Promise<void> {
    await this.client.query("SELECT pg_notify('identity_changed', $1)", [payload]);
  }

  // The user rows are locked FOR NO KEY UPDATE (Mahir 7.4, F-1): as strong as FOR UPDATE against every other writer of
  // the row, but a foreign key that only names the user (a security-log row, a session) does not wait for it. So a path
  // that holds a session and then writes the log (logout) cannot deadlock with one that holds the user and then ends the
  // sessions. Identity never changes a user's id and never deletes a user.
  async lockUser(id: string): Promise<UserRecord | null> {
    const result = await this.client.query<UserRecord>(`SELECT ${USER_COLUMNS} FROM app_user WHERE id = $1 FOR NO KEY UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const result = await this.client.query<UserRecord>(`SELECT ${USER_COLUMNS} FROM app_user WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const result = await this.client.query<UserRecord>(`SELECT ${USER_COLUMNS} FROM app_user WHERE lower(username) = lower($1)`, [username]);
    return result.rows[0] ?? null;
  }

  async lockKitchenLinkLocation(id: string): Promise<KitchenLinkLocation | null> {
    const result = await this.client.query<KitchenLinkLocation>(
      'SELECT id, name, branch_id, location_type, active FROM stock_location WHERE id = $1 FOR SHARE', [id],
    );
    return result.rows[0] ?? null;
  }

  async lockStationDepartment(id: string): Promise<StationLinkDepartment | null> {
    const result = await this.client.query<StationLinkDepartment>(
      'SELECT id, name, branch_id, active FROM pos_department WHERE id = $1 FOR SHARE', [id],
    );
    return result.rows[0] ?? null;
  }

  async lockActiveOwnerIds(): Promise<string[]> {
    const result = await this.client.query<{ id: string }>(
      `SELECT id FROM app_user WHERE role = 'OWNER' AND active ORDER BY id FOR NO KEY UPDATE`,
    );
    return result.rows.map(row => row.id);
  }

  async insertUser(user: NewUser, now: Date): Promise<UserRecord> {
    try {
      // created_at/updated_at come from the column defaults (no INSERT grant on them).
      void now;
      const result = await this.client.query<UserRecord>(
        `INSERT INTO app_user (id, username, display_name, role, branch_id, kitchen_location_id, pos_department_id, password_hash,
           must_change_password, password_changed_at, custom_role_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING ${USER_COLUMNS}`,
        [user.id, user.username, user.display_name, user.role, user.branch_id, user.kitchen_location_id, user.pos_department_id,
          user.password_hash, user.must_change_password, user.password_changed_at, user.custom_role_id],
      );
      const row = result.rows[0];
      if (!row) throw new Error('User insert did not return a record');
      return row;
    } catch (error) {
      if (isUniqueViolation(error)) throw new AppError(409, 'USERNAME_TAKEN', 'This username is already in use');
      throw error;
    }
  }

  async updateUser(id: string, changes: UserChanges, now: Date): Promise<UserRecord> {
    const { columns, values } = setClause(changes, USER_UPDATABLE, 3);
    const result = await this.client.query<UserRecord>(
      `UPDATE app_user SET ${[...columns, 'updated_at = $2'].join(', ')} WHERE id = $1 RETURNING ${USER_COLUMNS}`,
      [id, now, ...values],
    );
    const row = result.rows[0];
    if (!row) throw new Error('User update did not return a record');
    if (STREAM_RELEVANT.some(key => changes[key] !== undefined)) await this.identityChanged(`user:${id}`);
    return row;
  }

  async insertSession(session: NewSession): Promise<void> {
    const values = [session.id, session.user_id, session.refresh_token_hash, session.created_at, toDbTime(session.idle_expires_at),
      toDbTime(session.absolute_expires_at), session.user_agent, session.ip];
    // Only a STATION login writes the class (pos-2-contract.md 2.3: INSERT (session_class)); every other login keeps the default.
    await this.client.query(session.session_class
      ? `INSERT INTO user_session (id, user_id, refresh_token_hash, created_at, last_used_at, idle_expires_at, absolute_expires_at, user_agent, ip, session_class)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9)`
      : `INSERT INTO user_session (id, user_id, refresh_token_hash, created_at, last_used_at, idle_expires_at, absolute_expires_at, user_agent, ip)
         VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8)`,
    session.session_class ? [...values, session.session_class] : values);
  }

  async lockSessionByRefreshHash(hash: string): Promise<RefreshTokenMatch | null> {
    // 1. Find the session without a lock. 2. Lock it by id (waits for a
    // concurrent rotation). 3. Re-read in a new statement, which sees that
    // rotation's commit: a single locking query would re-check its WHERE
    // against the old snapshot and miss a token rotated in the meantime.
    const candidate = await this.client.query<{ id: string }>(
      `SELECT id FROM user_session WHERE refresh_token_hash = $1
       UNION SELECT session_id FROM user_session_refresh_history WHERE token_hash = $1 LIMIT 1`,
      [hash],
    );
    const id = candidate.rows[0]?.id;
    if (!id) return null;
    const locked = await this.client.query<Record<string, unknown> & { refresh_token_hash: string }>(
      `SELECT ${SESSION_COLUMNS}, refresh_token_hash FROM user_session WHERE id = $1 FOR UPDATE`, [id],
    );
    const row = locked.rows[0];
    if (!row) return null;
    const { refresh_token_hash: current, ...raw } = row;
    const session = sessionOf(raw);
    if (current === hash) return { session, matched: 'CURRENT' };
    const history = await this.client.query<{ rotated_at: Date; grace_allowed: boolean }>(
      'SELECT rotated_at, grace_allowed FROM user_session_refresh_history WHERE token_hash = $1 AND session_id = $2', [hash, id],
    );
    const old = history.rows[0];
    return old ? { session, matched: 'HISTORY', rotatedAt: old.rotated_at, graceAllowed: old.grace_allowed } : null;
  }

  async lockSession(id: string): Promise<SessionRecord | null> {
    const result = await this.client.query<Record<string, unknown>>(`SELECT ${SESSION_COLUMNS} FROM user_session WHERE id = $1 FOR UPDATE`, [id]);
    const row = result.rows[0];
    return row ? sessionOf(row) : null;
  }

  async rotateRefreshToken(id: string, newHash: string, now: Date, idleExpiresAt: Date, graceAllowed: boolean): Promise<void> {
    const history = await this.client.query(
      `INSERT INTO user_session_refresh_history (token_hash, session_id, rotated_at, grace_allowed)
       SELECT refresh_token_hash, id, $2, $3 FROM user_session WHERE id = $1`,
      [id, now, graceAllowed],
    );
    if (history.rowCount !== 1) throw new Error('Session to rotate does not exist');
    // A STATION_SCREEN expiry is never written from JS: it stays 'infinity' (pos-2-contract.md 5.2).
    await this.client.query(
      `UPDATE user_session SET refresh_token_hash = $2, last_used_at = $3,
         idle_expires_at = CASE WHEN session_class = 'STATION_SCREEN' THEN idle_expires_at ELSE $4::timestamptz END
       WHERE id = $1`,
      [id, newHash, now, toDbTime(idleExpiresAt)],
    );
  }

  async revokeSession(id: string, reason: EndReason, now: Date): Promise<boolean> {
    const result = await this.client.query(
      'UPDATE user_session SET revoked_at = $2, revoked_reason = $3 WHERE id = $1 AND revoked_at IS NULL',
      [id, now, reason],
    );
    if ((result.rowCount ?? 0) > 0) {
      // Revoking a session disables its phone notifications in the same transaction (design 3.2).
      await this.devices.disableForSessions(this.client, [id], DEVICE_REASON[reason]);
      await this.identityChanged(`session:${id}`);
    }
    return (result.rowCount ?? 0) > 0;
  }

  async revokeUserSessions(userId: string, reason: EndReason, now: Date, exceptSessionId?: string): Promise<number> {
    const result = await this.client.query(
      `UPDATE user_session SET revoked_at = $2, revoked_reason = $3
       WHERE user_id = $1 AND revoked_at IS NULL AND ($4::uuid IS NULL OR id <> $4::uuid)
       RETURNING id`,
      [userId, now, reason, exceptSessionId ?? null],
    );
    // Phone notifications (design 3.2): deactivation, reset and "revoke all" disable every device of
    // the user; revoking the other sessions (password change) disables only theirs.
    if (exceptSessionId) await this.devices.disableForSessions(this.client, result.rows.map(row => (row as { id: string }).id), DEVICE_REASON[reason]);
    else await this.devices.disableForUser(this.client, userId, DEVICE_REASON[reason]);
    if ((result.rowCount ?? 0) > 0) await this.identityChanged(`user:${userId}`);
    return result.rowCount ?? 0;
  }

  async endExpiredSessions(userId: string, now: Date): Promise<number> {
    // The rows are locked (person first, already held) so that a refresh which slid an expiry meanwhile is re-read.
    const expired = await this.client.query<{ id: string }>(
      `SELECT id FROM user_session WHERE user_id = $1 AND revoked_at IS NULL AND (idle_expires_at <= $2 OR absolute_expires_at <= $2)
       ORDER BY id FOR NO KEY UPDATE`,
      [userId, now],
    );
    const ids = expired.rows.map(row => row.id);
    // A login whose device still receives alerts stays open: it is listed and the Owner can end it.
    const devices = await this.devices.devicesOf(this.client, ids);
    const ended = ids.filter(id => !devices.has(id));
    if (ended.length === 0) return 0;
    const result = await this.client.query(
      `UPDATE user_session SET revoked_at = $2, revoked_reason = 'EXPIRED' WHERE id = ANY($1::uuid[])`,
      [ended, now],
    );
    return result.rowCount ?? 0;
  }

  async revokeOpenStationSessions(userId: string, now: Date): Promise<string[]> {
    const result = await this.client.query<{ id: string }>(
      `UPDATE user_session SET revoked_at = $2, revoked_reason = 'REPLACED_BY_LOGIN'
       WHERE user_id = $1 AND session_class = 'STATION_SCREEN' AND revoked_at IS NULL
       RETURNING id`,
      [userId, now],
    );
    const ids = result.rows.map(row => row.id).sort();
    if (ids.length > 0) {
      await this.devices.disableForSessions(this.client, ids, DEVICE_REASON.REPLACED_BY_LOGIN);
      for (const id of ids) await this.identityChanged(`session:${id}`);
    }
    return ids;
  }

  async appendAudit(event: AuditEvent): Promise<void> {
    await appendAudit(this.client, event);
  }

  approvalDeviceOf(sessionId: string): Promise<ApprovalDevice | null> {
    return this.devices.approvalDeviceOf(this.client, sessionId);
  }

  async enterApprovalPhone(sessionId: string, newHash: string, now: Date, absoluteExpiresAt: Date, idleExpiresAt: Date): Promise<void> {
    const history = await this.client.query(
      `INSERT INTO user_session_refresh_history (token_hash, session_id, rotated_at, grace_allowed)
       SELECT refresh_token_hash, id, $2, true FROM user_session WHERE id = $1`,
      [sessionId, now],
    );
    if (history.rowCount !== 1) throw new Error('Session to rotate does not exist');
    await this.client.query(
      `UPDATE user_session SET session_class = 'APPROVAL_PHONE', class_changed_at = $3, absolute_expires_at = $4,
         last_used_at = $3, idle_expires_at = $5, refresh_token_hash = $2
       WHERE id = $1 AND revoked_at IS NULL`,
      [sessionId, newHash, now, absoluteExpiresAt, idleExpiresAt],
    );
  }

  endApprovalPhone(sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes): Promise<boolean> {
    return endApprovalPhoneSql(this.client, sessionId, reason, now, standard);
  }

  async endIneligibleApprovalPhones(
    scope: { userId: string } | { role: string }, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes,
  ): Promise<number> {
    const byUser = 'userId' in scope;
    const result = await this.client.query<{
      session_id: string; active: boolean; must_change_password: boolean; role: Role; role_permissions: string[]; overrides: PermissionOverride[];
    }>(
      `SELECT s.id AS session_id, u.active, u.must_change_password, u.role, ${GRANTS_SELECT}
       FROM user_session s JOIN app_user u ON u.id = s.user_id
       WHERE s.session_class = 'APPROVAL_PHONE' AND s.revoked_at IS NULL AND ${byUser ? 'u.id = $1::uuid' : 'u.role = $1'}
       ORDER BY s.id FOR UPDATE OF s`,
      [byUser ? scope.userId : scope.role],
    );
    let ended = 0;
    for (const row of result.rows) {
      const permissions = effectivePermissions(row.role, toGrants(row, row.role).rolePermissions, row.overrides);
      if (approvalPhoneUserEligible(row, permissions)) continue;
      if (await endApprovalPhoneSql(this.client, row.session_id, reason, now, standard)) ended += 1;
    }
    return ended;
  }

  async lockForRoleWrite(actorUserId: string, phonesOf: EditableRole | null): Promise<void> {
    // The acting Owner: KEY SHARE, what the foreign keys of granted_by, updated_by and the security log take.
    await this.client.query('SELECT 1 FROM app_user WHERE id = $1 FOR KEY SHARE', [actorUserId]);
    if (phonesOf) {
      // The people whose approval phones this write may end: SHARE, so a change of one of them (lockUser: a reset or
      // sign-out that ends the same sessions) runs before or after this write, never inside it. Taken first, a role
      // write never waits for a user row while it holds the role or a session.
      await this.client.query(
        `SELECT 1 FROM app_user u WHERE u.role = $1 AND EXISTS (
           SELECT 1 FROM user_session s WHERE s.user_id = u.id AND s.session_class = 'APPROVAL_PHONE' AND s.revoked_at IS NULL)
         ORDER BY u.id FOR SHARE OF u`,
        [phonesOf],
      );
    }
  }

  findCustomRole(id: string): Promise<CustomRole | null> {
    return findCustomRole(this.client, id);
  }

  async lockCustomRole(id: string, mode: 'UPDATE' | 'SHARE'): Promise<CustomRole | null> {
    const result = await this.client.query<CustomRole>(
      `SELECT ${CUSTOM_ROLE_COLUMNS} FROM custom_role WHERE id = $1 FOR ${mode === 'UPDATE' ? 'UPDATE' : 'SHARE'}`, [id],
    );
    return result.rows[0] ?? null;
  }

  async customRoleCodes(id: string): Promise<string[]> {
    const result = await this.client.query<{ permission_code: string }>(
      'SELECT permission_code FROM custom_role_permission WHERE custom_role_id = $1 ORDER BY permission_code', [id],
    );
    return result.rows.map(row => row.permission_code);
  }

  async activeUsersOfCustomRole(id: string): Promise<string[]> {
    const result = await this.client.query<{ display_name: string }>(
      'SELECT display_name FROM app_user WHERE custom_role_id = $1 AND active ORDER BY display_name, id', [id],
    );
    return result.rows.map(row => row.display_name);
  }

  async insertCustomRole(role: CustomRole, codes: string[], actorUserId: string, now: Date): Promise<void> {
    await refuseTakenName(() => this.client.query(
      'INSERT INTO custom_role (id, name, description, base_role, created_by, updated_by) VALUES ($1, $2, $3, $4, $5, $5)',
      [role.id, role.name, role.description, role.base_role, actorUserId],
    ));
    await this.addCustomRoleCodes(role.id, codes, actorUserId, now);
  }

  async updateCustomRole(role: CustomRole, added: string[], removed: string[], actorUserId: string, now: Date): Promise<void> {
    await refuseTakenName(() => this.client.query(
      'UPDATE custom_role SET name = $2, description = $3, active = $4, updated_at = $5, updated_by = $6 WHERE id = $1',
      [role.id, role.name, role.description, role.active, now, actorUserId],
    ));
    if (added.length > 0 || removed.length > 0) await this.identityChanged(`role:${role.base_role}`);
    if (removed.length > 0) {
      await this.client.query('DELETE FROM custom_role_permission WHERE custom_role_id = $1 AND permission_code = ANY($2::text[])', [role.id, removed]);
    }
    await this.addCustomRoleCodes(role.id, added, actorUserId, now);
  }

  private async addCustomRoleCodes(id: string, codes: string[], actorUserId: string, now: Date): Promise<void> {
    if (codes.length === 0) return;
    await this.client.query(
      `INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_at, granted_by)
       SELECT $1, code, $3, $4 FROM unnest($2::text[]) AS code`,
      [id, codes, now, actorUserId],
    );
  }

  async lockRolePermissions(role: EditableRole): Promise<string[]> {
    // Transaction-scoped advisory lock: concurrent edits of one role run one after the other.
    await this.client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`identity.role_permission.${role}`]);
    const result = await this.client.query<{ permission_code: string }>(
      'SELECT permission_code FROM role_permission WHERE role = $1 ORDER BY permission_code', [role],
    );
    return result.rows.map(row => row.permission_code);
  }

  async setRolePermissions(role: EditableRole, added: string[], removed: string[], actorUserId: string, now: Date): Promise<void> {
    if (added.length > 0 || removed.length > 0) {
      await this.identityChanged(`role:${role}`);
      await this.client.query(
        `INSERT INTO role_permission_change (role, changed_at, changed_by) VALUES ($1, $2, $3)
         ON CONFLICT (role) DO UPDATE SET changed_at = excluded.changed_at, changed_by = excluded.changed_by`,
        [role, now, actorUserId],
      );
    }
    if (removed.length > 0) {
      await this.client.query('DELETE FROM role_permission WHERE role = $1 AND permission_code = ANY($2::text[])', [role, removed]);
    }
    if (added.length > 0) {
      await this.client.query(
        `INSERT INTO role_permission (role, permission_code, granted_at, granted_by)
         SELECT $1, code, $3, $4 FROM unnest($2::text[]) AS code`,
        [role, added, now, actorUserId],
      );
    }
  }

  async findOverrides(userId: string): Promise<PermissionOverride[]> {
    const result = await this.client.query<PermissionOverride>(
      'SELECT permission_code AS code, effect FROM user_permission_override WHERE user_id = $1 ORDER BY permission_code', [userId],
    );
    return result.rows;
  }

  async setOverrides(userId: string, removedCodes: string[], added: PermissionOverride[], actorUserId: string, now: Date): Promise<void> {
    if (removedCodes.length > 0 || added.length > 0) await this.identityChanged(`user:${userId}`);
    if (removedCodes.length > 0) {
      await this.client.query('DELETE FROM user_permission_override WHERE user_id = $1 AND permission_code = ANY($2::text[])', [userId, removedCodes]);
    }
    if (added.length > 0) {
      await this.client.query(
        `INSERT INTO user_permission_override (user_id, permission_code, effect, set_at, set_by)
         SELECT $1, code, effect, $4, $5 FROM unnest($2::text[], $3::text[]) AS t(code, effect)`,
        [userId, added.map(o => o.code), added.map(o => o.effect), now, actorUserId],
      );
    }
  }
}

export class PgIdentityRepository implements IdentityRepository {
  constructor(protected readonly pool: Pool, private readonly devices: PushDevicePort = pushDeviceSql) {}

  async transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T> {
    return inTransaction(this.pool, 'BEGIN', client => work(new PgIdentityTransaction(client, this.devices)));
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const result = await this.pool.query<UserRecord>(`SELECT ${USER_COLUMNS} FROM app_user WHERE lower(username) = lower($1)`, [username]);
    return result.rows[0] ?? null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const result = await this.pool.query<UserRecord>(`SELECT ${USER_COLUMNS} FROM app_user WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async listUsers(): Promise<UserRecord[]> {
    const result = await this.pool.query<UserRecord>(`SELECT ${USER_COLUMNS} FROM app_user ORDER BY display_name, username`);
    return result.rows;
  }

  async findSessionWithUser(sessionId: string): Promise<{ session: SessionRecord; user: UserRecord; grants: PermissionGrants } | null> {
    const result = await this.pool.query<{
      session: Record<string, unknown>; account: Record<string, unknown>; role_permissions: string[]; overrides: PermissionOverride[];
    }>(
      `SELECT row_to_json(s) AS session, row_to_json(u) AS account, ${GRANTS_SELECT}
       FROM (SELECT ${SESSION_COLUMNS} FROM user_session WHERE id = $1) s
       JOIN (SELECT ${USER_COLUMNS} FROM app_user) u ON u.id = s.user_id`,
      [sessionId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const user = reviveUser(row.account);
    return { session: reviveSession(row.session), user, grants: toGrants(row, user.role) };
  }

  async findPermissionGrants(user: GrantsUser): Promise<PermissionGrants> {
    const result = await this.pool.query<{ role_permissions: string[]; overrides: PermissionOverride[] }>(
      `SELECT ${GRANTS_SELECT} FROM (SELECT $1::uuid AS id, $2::text AS role, $3::uuid AS custom_role_id) u`, [user.id, user.role, user.custom_role_id],
    );
    const row = result.rows[0];
    if (!row) throw new Error('Permission query returned no row');
    return toGrants(row, user.role);
  }

  async listActiveUsersWithGrants(): Promise<UserWithGrants[]> {
    const result = await this.pool.query<UserWithGrants['user'] & { role_permissions: string[]; overrides: PermissionOverride[] }>(
      `SELECT u.id, u.display_name, u.role, u.custom_role_id, cr.name AS custom_role_name, ${GRANTS_SELECT}
       FROM app_user u LEFT JOIN custom_role cr ON cr.id = u.custom_role_id WHERE u.active`,
    );
    return result.rows.map(({ role_permissions, overrides, ...user }) => ({ user, grants: toGrants({ role_permissions, overrides }, user.role) }));
  }

  async listRolePermissions(): Promise<Record<EditableRole, string[]>> {
    const result = await this.pool.query<{ role: EditableRole; permission_code: string }>(
      'SELECT role, permission_code FROM role_permission WHERE role = ANY($1::text[]) ORDER BY role, permission_code', [[...EDITABLE_ROLES]],
    );
    const roles: Record<EditableRole, string[]> = { MANAGER: [], STORE_KEEPER: [], KITCHEN: [], CASHIER: [], ACCOUNTANT: [], STATION: [] };
    for (const row of result.rows) roles[row.role].push(row.permission_code);
    return roles;
  }

  async listBuiltInRoleChanges(): Promise<BuiltInRoleChange[]> {
    const result = await this.pool.query<BuiltInRoleChange>(
      `SELECT c.role, c.changed_at, u.display_name AS changed_by_name FROM role_permission_change c LEFT JOIN app_user u ON u.id = c.changed_by`,
    );
    return result.rows;
  }

  async listCustomRoles(): Promise<CustomRoleDetails[]> {
    const result = await this.pool.query<CustomRoleDetails>(
      `SELECT r.id, r.name, r.description, r.base_role, r.active, identity_role_codes(r.base_role, r.id) AS codes, r.updated_at,
         u.display_name AS updated_by_name
       FROM custom_role r JOIN app_user u ON u.id = r.updated_by ORDER BY lower(r.name), r.id`,
    );
    return result.rows;
  }

  findCustomRole(id: string): Promise<CustomRole | null> {
    return findCustomRole(this.pool, id);
  }

  async countStaffByRole(): Promise<RoleStaffCount[]> {
    const result = await this.pool.query<RoleStaffCount>(
      `SELECT role, custom_role_id, (count(*) FILTER (WHERE active))::int AS active, (count(*) FILTER (WHERE NOT active))::int AS inactive
       FROM app_user GROUP BY role, custom_role_id`,
    );
    return result.rows;
  }

  async listRoleStaff(role: Role, customRoleId: string | null): Promise<RoleStaffMember[]> {
    const result = await this.pool.query<RoleStaffMember>(
      `SELECT u.id, u.display_name, u.active, ${OVERRIDES_SELECT}
       FROM app_user u WHERE u.role = $1 AND u.custom_role_id IS NOT DISTINCT FROM $2::uuid ORDER BY u.display_name, u.id`,
      [role, customRoleId],
    );
    return result.rows;
  }

  async touchSession(sessionId: string, now: Date, idleExpiresAt: Date): Promise<void> {
    // A STATION_SCREEN session only records its last use (pos-2-contract.md 5.2): its 'infinity' expiry is never replaced.
    await this.pool.query(
      `UPDATE user_session SET last_used_at = $2,
         idle_expires_at = CASE WHEN session_class = 'STATION_SCREEN' THEN idle_expires_at ELSE $3::timestamptz END
       WHERE id = $1 AND revoked_at IS NULL AND last_used_at < $2`,
      [sessionId, now, toDbTime(idleExpiresAt)],
    );
  }

  async appendAudit(event: AuditEvent): Promise<void> {
    await appendAudit(this.pool, event);
  }

  approvalDeviceOf(sessionId: string): Promise<ApprovalDevice | null> {
    return this.devices.approvalDeviceOf(this.pool, sessionId);
  }

  endApprovalPhone(sessionId: string, reason: ApprovalPhoneEndReason, now: Date, standard: StandardLifetimes): Promise<boolean> {
    return this.transaction(tx => tx.endApprovalPhone(sessionId, reason, now, standard));
  }

  async listActiveSessions(userId: string, now: Date): Promise<SessionListRow[]> {
    return (await this.activeSessions(userId, now)).map(row => row.session);
  }

  async listAllActiveSessions(now: Date): Promise<SessionWithUser[]> {
    return this.activeSessions(null, now);
  }

  /** The one rule for which logins are listed, of one user or (null) of everyone. */
  private async activeSessions(userId: string | null, now: Date): Promise<SessionWithUser[]> {
    const result = await this.pool.query<{
      id: string; session_class: SessionListRow['session_class']; user_agent: string | null; created_at: Date; last_used_at: Date;
      idle_expires_at: unknown; absolute_expires_at: unknown;
      user_id: string; display_name: string; role: Role; custom_role_id: string | null; custom_role_name: string | null;
    }>(
      `SELECT s.id, s.session_class, s.user_agent, s.created_at, s.last_used_at, s.idle_expires_at, s.absolute_expires_at,
              s.user_id, u.display_name, u.role, u.custom_role_id, cr.name AS custom_role_name
       FROM user_session s JOIN app_user u ON u.id = s.user_id LEFT JOIN custom_role cr ON cr.id = u.custom_role_id
       WHERE s.revoked_at IS NULL${userId === null ? '' : ' AND s.user_id = $1'}
       ORDER BY s.last_used_at DESC`,
      userId === null ? [] : [userId],
    );
    const devices = await this.devices.devicesOf(this.pool, result.rows.map(row => row.id));
    // Active logins, plus expired ones whose device still receives alerts (the Owner can End those too).
    return result.rows.flatMap(({ user_id, display_name, role, custom_role_id, custom_role_name, ...raw }) => {
      const row = { ...raw, idle_expires_at: fromDbTime(raw.idle_expires_at), absolute_expires_at: fromDbTime(raw.absolute_expires_at) };
      const device = devices.get(row.id);
      const expired = row.idle_expires_at <= now || row.absolute_expires_at <= now;
      if (expired && device === undefined) return [];
      return [{
        session: {
          ...row, device_label: device?.deviceLabel ?? null, push_on: device !== undefined, lock_screen_ack: device?.lockScreenAck ?? false,
          login_expired: expired,
        },
        user: { id: user_id, display_name, role, custom_role_id, custom_role_name },
      }];
    });
  }

  async listUsersWithPermission(branchId: string, code: string): Promise<{ userId: string; role: Role; kitchenLocationId: string | null }[]> {
    const result = await this.pool.query<{ id: string; role: Role; kitchen_location_id: string | null; role_permissions: string[]; overrides: PermissionOverride[] }>(
      `SELECT u.id, u.role, u.kitchen_location_id, ${GRANTS_SELECT}
       FROM app_user u WHERE u.active AND u.branch_id = $1 ORDER BY u.id`,
      [branchId],
    );
    return result.rows
      .filter(row => effectivePermissions(row.role, toGrants(row, row.role).rolePermissions, row.overrides).includes(code))
      .map(row => ({ userId: row.id, role: row.role, kitchenLocationId: row.kitchen_location_id }));
  }
}

const date = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)));
const nullableDate = (value: unknown): Date | null => (value === null || value === undefined ? null : date(value));

function reviveSession(raw: Record<string, unknown>): SessionRecord {
  return {
    id: String(raw.id), user_id: String(raw.user_id), created_at: date(raw.created_at), last_used_at: date(raw.last_used_at),
    idle_expires_at: fromDbTime(raw.idle_expires_at), absolute_expires_at: fromDbTime(raw.absolute_expires_at),
    revoked_at: nullableDate(raw.revoked_at), revoked_reason: (raw.revoked_reason ?? null) as SessionRecord['revoked_reason'],
    session_class: (raw.session_class ?? 'STANDARD') as SessionRecord['session_class'], class_changed_at: nullableDate(raw.class_changed_at),
  };
}

function reviveUser(raw: Record<string, unknown>): UserRecord {
  return {
    id: String(raw.id), username: String(raw.username), display_name: String(raw.display_name),
    role: raw.role as UserRecord['role'], branch_id: String(raw.branch_id),
    kitchen_location_id: raw.kitchen_location_id == null ? null : String(raw.kitchen_location_id),
    kitchen_location_name: raw.kitchen_location_name == null ? null : String(raw.kitchen_location_name),
    pos_department_id: raw.pos_department_id == null ? null : String(raw.pos_department_id),
    pos_department_name: raw.pos_department_name == null ? null : String(raw.pos_department_name),
    custom_role_id: raw.custom_role_id == null ? null : String(raw.custom_role_id),
    custom_role_name: raw.custom_role_name == null ? null : String(raw.custom_role_name),
    password_hash: String(raw.password_hash),
    must_change_password: raw.must_change_password === true, active: raw.active === true,
    failed_login_count: Number(raw.failed_login_count), locked_until: nullableDate(raw.locked_until),
    last_login_at: nullableDate(raw.last_login_at), password_changed_at: nullableDate(raw.password_changed_at),
    created_at: date(raw.created_at), updated_at: date(raw.updated_at),
  };
}
