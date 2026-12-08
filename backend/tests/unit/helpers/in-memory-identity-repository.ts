import { AppError } from '../../../src/errors.js';
import type {
  AuditEvent, IdentityRepository, IdentityTransaction, NewSession, NewUser, RefreshTokenMatch, RevokeReason, SessionRecord, UserChanges,
} from '../../../src/identity/application/identity-repository.js';
import type { UserRecord } from '../../../src/identity/domain/user.js';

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

  async transaction<T>(work: (tx: IdentityTransaction) => Promise<T>): Promise<T> {
    const snapshot = {
      users: new Map([...this.users].map(([id, user]) => [id, { ...user }])),
      sessions: new Map([...this.sessions].map(([id, session]) => [id, { ...session }])),
      audit: [...this.audit],
      history: new Map(this.history),
    };
    try {
      return await work(this.tx());
    } catch (error) {
      this.users = snapshot.users;
      this.sessions = snapshot.sessions;
      this.audit = snapshot.audit;
      this.history = snapshot.history;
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
      lockActiveOwnerIds: async () => [...this.users.values()].filter(u => u.role === 'OWNER' && u.active).map(u => u.id).sort(),
      insertUser: async (user: NewUser, now: Date) => {
        if (this.byUsername(user.username)) throw new AppError(409, 'USERNAME_TAKEN', 'This username is already in use');
        const record: UserRecord = {
          ...user, active: true, failed_login_count: 0, locked_until: null, last_login_at: null, created_at: now, updated_at: now,
        };
        this.users.set(record.id, record);
        return copyUser(record);
      },
      updateUser: async (id: string, changes: UserChanges, now: Date) => {
        const user = this.users.get(id);
        if (!user) throw new Error('missing user');
        const updated = { ...user, ...Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)), updated_at: now };
        this.users.set(id, updated);
        return copyUser(updated);
      },
      insertSession: async (session: NewSession) => {
        if ([...this.sessions.values()].some(s => s.refresh_token_hash === session.refresh_token_hash)) throw new Error('duplicate hash');
        this.sessions.set(session.id, {
          id: session.id, user_id: session.user_id, created_at: session.created_at, last_used_at: session.created_at,
          idle_expires_at: session.idle_expires_at, absolute_expires_at: session.absolute_expires_at,
          revoked_at: null, revoked_reason: null, refresh_token_hash: session.refresh_token_hash,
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
      appendAudit: async (event: AuditEvent) => { this.audit.push(event); },
    };
  }

  async findUserByUsername(username: string) { const user = this.byUsername(username); return user ? copyUser(user) : null; }
  async findUserById(id: string) { const user = this.users.get(id); return user ? copyUser(user) : null; }
  async listUsers() { return [...this.users.values()].map(copyUser); }
  async findSessionWithUser(sessionId: string) {
    const session = this.sessions.get(sessionId);
    const user = session ? this.users.get(session.user_id) : undefined;
    return session && user ? { session: copySession(session), user: copyUser(user) } : null;
  }
  async touchSession(sessionId: string, now: Date, idleExpiresAt: Date) {
    const session = this.sessions.get(sessionId);
    if (!session || session.revoked_at) return;
    this.touches += 1;
    this.sessions.set(sessionId, { ...session, last_used_at: now, idle_expires_at: idleExpiresAt });
  }
  async appendAudit(event: AuditEvent) { this.audit.push(event); }
}
