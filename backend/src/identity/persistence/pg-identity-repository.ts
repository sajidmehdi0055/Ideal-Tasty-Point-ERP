import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../../errors.js';
import type {
  AuditEvent, IdentityRepository, IdentityTransaction, NewSession, NewUser, RevokeReason, SessionChanges, SessionRecord, UserChanges,
} from '../application/identity-repository.js';
import type { UserRecord } from '../domain/user.js';

const USER_COLUMNS = `id, username, display_name, role, branch_id, password_hash, must_change_password, active,
  failed_login_count, locked_until, last_login_at, password_changed_at, created_at, updated_at`;
const SESSION_COLUMNS = 'id, user_id, created_at, last_used_at, idle_expires_at, absolute_expires_at, revoked_at, revoked_reason';
const UNIQUE_VIOLATION = '23505';

const USER_UPDATABLE = new Set<keyof UserChanges>([
  'display_name', 'role', 'active', 'password_hash', 'must_change_password', 'failed_login_count',
  'locked_until', 'last_login_at', 'password_changed_at',
]);
const SESSION_UPDATABLE = new Set<keyof SessionChanges>([
  'refresh_token_hash', 'previous_refresh_token_hash', 'last_used_at', 'idle_expires_at',
]);

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION;
}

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
    `INSERT INTO identity_audit (id, event_type, actor_user_id, target_user_id, username_attempted, ip, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [randomUUID(), event.event_type, event.actor_user_id, event.target_user_id,
      event.username_attempted ?? null, event.ip, event.details ? JSON.stringify(event.details) : null],
  );
}

class PgIdentityTransaction implements IdentityTransaction {
  constructor(private readonly client: PoolClient) {}

  async lockUser(id: string): Promise<UserRecord | null> {
    const result = await this.client.query<UserRecord>(`SELECT ${USER_COLUMNS} FROM app_user WHERE id = $1 FOR UPDATE`, [id]);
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

  async lockActiveOwnerIds(): Promise<string[]> {
    const result = await this.client.query<{ id: string }>(
      `SELECT id FROM app_user WHERE role = 'OWNER' AND active ORDER BY id FOR UPDATE`,
    );
    return result.rows.map(row => row.id);
  }

  async insertUser(user: NewUser, now: Date): Promise<UserRecord> {
    try {
      // created_at/updated_at come from the column defaults (no INSERT grant on them).
      void now;
      const result = await this.client.query<UserRecord>(
        `INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password, password_changed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${USER_COLUMNS}`,
        [user.id, user.username, user.display_name, user.role, user.branch_id, user.password_hash,
          user.must_change_password, user.password_changed_at],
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
    return row;
  }

  async insertSession(session: NewSession): Promise<void> {
    await this.client.query(
      `INSERT INTO user_session (id, user_id, refresh_token_hash, created_at, last_used_at, idle_expires_at, absolute_expires_at, user_agent, ip)
       VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8)`,
      [session.id, session.user_id, session.refresh_token_hash, session.created_at, session.idle_expires_at,
        session.absolute_expires_at, session.user_agent, session.ip],
    );
  }

  async lockSessionByRefreshHash(hash: string) {
    const result = await this.client.query<SessionRecord & { refresh_token_hash: string }>(
      `SELECT ${SESSION_COLUMNS}, refresh_token_hash FROM user_session
       WHERE refresh_token_hash = $1 OR previous_refresh_token_hash = $1
       ORDER BY created_at LIMIT 1 FOR UPDATE`,
      [hash],
    );
    const row = result.rows[0];
    if (!row) return null;
    const { refresh_token_hash: current, ...session } = row;
    return { session, matched: current === hash ? 'CURRENT' as const : 'PREVIOUS' as const };
  }

  async lockSession(id: string): Promise<SessionRecord | null> {
    const result = await this.client.query<SessionRecord>(`SELECT ${SESSION_COLUMNS} FROM user_session WHERE id = $1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async updateSession(id: string, changes: SessionChanges): Promise<void> {
    const { columns, values } = setClause(changes, SESSION_UPDATABLE, 2);
    if (columns.length === 0) return;
    await this.client.query(`UPDATE user_session SET ${columns.join(', ')} WHERE id = $1`, [id, ...values]);
  }

  async revokeSession(id: string, reason: RevokeReason, now: Date): Promise<boolean> {
    const result = await this.client.query(
      'UPDATE user_session SET revoked_at = $2, revoked_reason = $3 WHERE id = $1 AND revoked_at IS NULL',
      [id, now, reason],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async revokeUserSessions(userId: string, reason: RevokeReason, now: Date, exceptSessionId?: string): Promise<number> {
    const result = await this.client.query(
      `UPDATE user_session SET revoked_at = $2, revoked_reason = $3
       WHERE user_id = $1 AND revoked_at IS NULL AND ($4::uuid IS NULL OR id <> $4::uuid)`,
      [userId, now, reason, exceptSessionId ?? null],
    );
    return result.rowCount ?? 0;
  }

  async appendAudit(event: AuditEvent): Promise<void> {
    await appendAudit(this.client, event);
  }
}

export class PgIdentityRepository implements IdentityRepository {
  constructor(private readonly pool: Pool) {}

  async transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let rollbackFailed = false;
    try {
      await client.query('BEGIN');
      const result = await work(new PgIdentityTransaction(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        rollbackFailed = true;
        throw new AggregateError([error, rollbackError], 'Transaction and rollback failed');
      }
      throw error;
    } finally {
      client.release(rollbackFailed);
    }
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

  async findSessionWithUser(sessionId: string): Promise<{ session: SessionRecord; user: UserRecord } | null> {
    const result = await this.pool.query<{ session: Record<string, unknown>; account: Record<string, unknown> }>(
      `SELECT row_to_json(s) AS session, row_to_json(u) AS account
       FROM (SELECT ${SESSION_COLUMNS} FROM user_session WHERE id = $1) s
       JOIN (SELECT ${USER_COLUMNS} FROM app_user) u ON u.id = s.user_id`,
      [sessionId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { session: reviveSession(row.session), user: reviveUser(row.account) };
  }

  async touchSession(sessionId: string, now: Date, idleExpiresAt: Date): Promise<void> {
    await this.pool.query(
      `UPDATE user_session SET last_used_at = $2, idle_expires_at = $3
       WHERE id = $1 AND revoked_at IS NULL AND last_used_at < $2`,
      [sessionId, now, idleExpiresAt],
    );
  }

  async appendAudit(event: AuditEvent): Promise<void> {
    await appendAudit(this.pool, event);
  }
}

const date = (value: unknown): Date => new Date(String(value));
const nullableDate = (value: unknown): Date | null => (value === null || value === undefined ? null : date(value));

function reviveSession(raw: Record<string, unknown>): SessionRecord {
  return {
    id: String(raw.id), user_id: String(raw.user_id), created_at: date(raw.created_at), last_used_at: date(raw.last_used_at),
    idle_expires_at: date(raw.idle_expires_at), absolute_expires_at: date(raw.absolute_expires_at),
    revoked_at: nullableDate(raw.revoked_at), revoked_reason: (raw.revoked_reason ?? null) as SessionRecord['revoked_reason'],
  };
}

function reviveUser(raw: Record<string, unknown>): UserRecord {
  return {
    id: String(raw.id), username: String(raw.username), display_name: String(raw.display_name),
    role: raw.role as UserRecord['role'], branch_id: String(raw.branch_id), password_hash: String(raw.password_hash),
    must_change_password: raw.must_change_password === true, active: raw.active === true,
    failed_login_count: Number(raw.failed_login_count), locked_until: nullableDate(raw.locked_until),
    last_login_at: nullableDate(raw.last_login_at), password_changed_at: nullableDate(raw.password_changed_at),
    created_at: date(raw.created_at), updated_at: date(raw.updated_at),
  };
}
