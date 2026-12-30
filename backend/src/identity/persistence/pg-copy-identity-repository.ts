import type { Pool, PoolClient } from 'pg';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import { pushDeviceSql } from '../../notifications/persistence/push-device-sql.js';
import type { IdentityTransaction, NewSession, PermissionGrants, RefreshTokenMatch, SessionRecord, UserChanges } from '../application/identity-repository.js';
import type { Role, UserRecord } from '../domain/user.js';
import { PgIdentityRepository, PgIdentityTransaction } from './pg-identity-repository.js';

/**
 * Sign-in on the VPS's read-only copy (ADR-0028). Users, roles and permissions are the restaurant's, copied; the
 * logins are the VPS's own: with the search_path of the copy, `user_session`, its history and `identity_audit` are the
 * tables of the local schema (scripts/sync/copy.sql). Nothing here writes a copied row.
 *
 * - Only `roles` can sign in: for everyone else the user does not exist here.
 * - Wrong passwords and locks are counted here on their own. A lock set at the restaurant holds here too.
 * - A login ends when the restaurant changes the password or the user, or signs him out everywhere: his number of such
 *   events there is remembered at sign-in. Counted, not dated, so the two servers' clocks do not matter.
 */
interface LoginState { failed_login_count: number; locked_until: Date | null; last_login_at: Date | null }

const LOCAL_FIELDS: ReadonlySet<string> = new Set(['failed_login_count', 'locked_until', 'last_login_at']);
const PASSWORD_KEY = `encode(sha256(convert_to(u.password_hash, 'UTF8')), 'hex')`;

function withState(user: UserRecord, state: LoginState | undefined): UserRecord {
  const locks = [user.locked_until, state?.locked_until ?? null].filter((at): at is Date => at !== null);
  return {
    ...user, failed_login_count: state?.failed_login_count ?? 0,
    locked_until: locks.length > 0 ? new Date(Math.max(...locks.map(at => at.getTime()))) : null,
  };
}

async function stateOf(db: Pool | PoolClient, userId: string): Promise<LoginState | undefined> {
  return (await db.query<LoginState>('SELECT failed_login_count, locked_until, last_login_at FROM login_state WHERE user_id = $1', [userId])).rows[0];
}

/** The restaurant's events that end a user's logins (`u`); an append-only log, so the number only grows. */
const eventsOf = (sharedSchema: string) => `(SELECT count(*) FROM ${sharedSchema}.identity_audit a WHERE a.target_user_id = u.id
  AND a.event_type IN ('SESSIONS_REVOKED', 'PASSWORD_RESET', 'PASSWORD_CHANGED', 'USER_UPDATED'))`;

/** Whether the restaurant ended this login. `sharedSchema` is the schema of the copied tables. */
async function endedAtRestaurant(db: Pool | PoolClient, sharedSchema: string, sessionId: string): Promise<boolean> {
  const result = await db.query<{ ended: boolean }>(
    `SELECT s.password_key IS DISTINCT FROM ${PASSWORD_KEY} OR s.restaurant_events IS DISTINCT FROM ${eventsOf(sharedSchema)} AS ended
     FROM user_session s JOIN app_user u ON u.id = s.user_id WHERE s.id = $1`,
    [sessionId],
  );
  return result.rows[0]?.ended ?? true;
}

class CopyIdentityTransaction extends PgIdentityTransaction {
  constructor(client: PoolClient, private readonly roles: ReadonlySet<Role>, private readonly sharedSchema: string) {
    super(client, pushDeviceSql);
  }

  override async lockUser(id: string): Promise<UserRecord | null> {
    // The copied row cannot be locked with a read-only login; the local row takes its place.
    await this.client.query('INSERT INTO login_state (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
    await this.client.query('SELECT 1 FROM login_state WHERE user_id = $1 FOR UPDATE', [id]);
    return this.findUserById(id);
  }

  override async findUserById(id: string): Promise<UserRecord | null> {
    const user = await super.findUserById(id);
    return user && this.roles.has(user.role) ? withState(user, await stateOf(this.client, id)) : null;
  }

  override async updateUser(id: string, changes: UserChanges): Promise<UserRecord> {
    const fields = Object.entries(changes).filter(([, value]) => value !== undefined);
    if (fields.some(([name]) => !LOCAL_FIELDS.has(name))) throw new Error('The copy never changes a user');
    // Names from the fixed list above, never from input.
    await this.client.query(
      `INSERT INTO login_state (user_id, ${fields.map(([name]) => name).join(', ')}) VALUES ($1, ${fields.map((_, i) => `$${i + 2}`).join(', ')})
       ON CONFLICT (user_id) DO UPDATE SET ${fields.map(([name]) => `${name} = EXCLUDED.${name}`).join(', ')}`,
      [id, ...fields.map(([, value]) => value)],
    );
    const user = await this.findUserById(id);
    if (!user) throw new Error('User update did not return a record');
    return user;
  }

  override async insertSession(session: NewSession): Promise<void> {
    await super.insertSession(session);
    await this.client.query(`UPDATE user_session s SET password_key = ${PASSWORD_KEY}, restaurant_events = ${eventsOf(this.sharedSchema)} FROM app_user u WHERE s.id = $1 AND u.id = s.user_id`, [session.id]);
  }

  override async lockSessionByRefreshHash(hash: string): Promise<RefreshTokenMatch | null> {
    const found = await super.lockSessionByRefreshHash(hash);
    return found && !await endedAtRestaurant(this.client, this.sharedSchema, found.session.id) ? found : null;
  }
}

export class PgCopyIdentityRepository extends PgIdentityRepository {
  private readonly roles: ReadonlySet<Role>;

  constructor(pool: Pool, roles: readonly Role[], private readonly sharedSchema = 'public') {
    super(pool);
    if (!/^[a-z_][a-z0-9_]*$/.test(sharedSchema)) throw new Error('Not a schema name');
    this.roles = new Set(roles);
  }

  override async transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T> {
    return inTransaction(this.pool, 'BEGIN', client => work(new CopyIdentityTransaction(client, this.roles, this.sharedSchema)));
  }

  private async visible(user: UserRecord | null): Promise<UserRecord | null> {
    return user && this.roles.has(user.role) ? withState(user, await stateOf(this.pool, user.id)) : null;
  }

  override async findUserByUsername(username: string): Promise<UserRecord | null> {
    return this.visible(await super.findUserByUsername(username));
  }

  override async findUserById(id: string): Promise<UserRecord | null> {
    return this.visible(await super.findUserById(id));
  }

  override async findSessionWithUser(sessionId: string): Promise<{ session: SessionRecord; user: UserRecord; grants: PermissionGrants } | null> {
    const found = await super.findSessionWithUser(sessionId);
    if (!found) return null;
    const [user, ended] = await Promise.all([this.visible(found.user), endedAtRestaurant(this.pool, this.sharedSchema, sessionId)]);
    return user && !ended ? { ...found, user } : null;
  }
}
