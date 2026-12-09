import { randomUUID } from 'node:crypto';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { IdentityConfig } from '../config.js';
import { signAccessToken, verifyAccessToken } from '../crypto/jwt.js';
import { hashPassword, verifyDummy, verifyPassword } from '../crypto/password.js';
import { hashRefreshToken, isWellFormedRefreshToken, newRefreshToken } from '../crypto/tokens.js';
import {
  changePasswordSchema, isLocked, loginSchema, toCurrentUser, USERNAME_PATTERN, type LoginResult, type UserRecord,
} from '../domain/user.js';
import { addMinutes, earliest } from '../domain/user-rules.js';
import { effectivePermissions } from '../domain/permissions.js';
import type { AuditActor, AuditEvent, IdentityRepository, PermissionGrants, SessionRecord } from './identity-repository.js';

export interface RequestMeta { ip: string | null; userAgent: string | null }

/** A login/refresh/change-password outcome: the JSON body plus the refresh cookie to set. */
export interface IssuedSession {
  result: LoginResult;
  refreshToken: string;
  refreshMaxAgeSeconds: number;
}

/** The verified caller behind a Bearer access token. */
export interface ResolvedSession {
  user: UserRecord;
  session: SessionRecord;
  /** Effective permission codes in catalog order (ADR-0015). */
  permissions: string[];
  context: AuthContext;
  /** When the presented access token expires (an open notification stream closes with `reauth` then). */
  accessExpiresAt: Date;
}

export function permissionsOf(user: Pick<UserRecord, 'role'>, grants: PermissionGrants): string[] {
  return effectivePermissions(user.role, grants.rolePermissions, grants.overrides);
}

/** Activity on a session is written at most once per minute. */
const TOUCH_INTERVAL_MS = 60_000;

export function invalidCredentials(): AppError {
  return new AppError(401, 'INVALID_CREDENTIALS', 'Username or password is incorrect');
}

function accountLocked(lockedUntil: Date): AppError {
  return new AppError(423, 'ACCOUNT_LOCKED', 'Too many wrong passwords; the account is locked for now', {
    locked_until: lockedUntil.toISOString(),
  });
}

export function passwordTooShort(minLength: number): AppError {
  return new AppError(400, 'PASSWORD_TOO_SHORT', `Password must be at least ${minLength} characters`);
}

export function actorOf(user: Pick<UserRecord, 'id' | 'role' | 'branch_id'>): AuditActor {
  return { userId: user.id, role: user.role, branchId: user.branch_id };
}

/** Who a wrong-password attempt is recorded for, and how. */
interface FailedAttempt {
  userId: string;
  reason: 'WRONG_PASSWORD' | 'WRONG_CURRENT_PASSWORD';
  actor: AuditActor | null;
  usernameAttempted: string | null;
  source: 'login' | 'change-password';
  /** When the attempt sets the lock, also end every session of the user. */
  revokeSessionsOnLock: boolean;
}

export class AuthService {
  constructor(
    private readonly repository: IdentityRepository,
    private readonly config: IdentityConfig,
    private readonly clock: () => Date,
  ) {}

  private async issue(user: UserRecord, session: Pick<SessionRecord, 'id' | 'absolute_expires_at'>, refreshToken: string, now: Date): Promise<IssuedSession> {
    const lifetime = this.config.accessTokenMinutes * 60;
    const permissions = permissionsOf(user, await this.repository.findPermissionGrants(user.id, user.role));
    return {
      result: {
        access_token: signAccessToken({ sub: user.id, sid: session.id }, this.config.jwtSecret, now, lifetime),
        expires_in: lifetime,
        user: toCurrentUser(user, permissions),
      },
      refreshToken,
      refreshMaxAgeSeconds: Math.floor((session.absolute_expires_at.getTime() - now.getTime()) / 1000),
    };
  }

  private idleExpiry(now: Date, absolute: Date): Date {
    return earliest(addMinutes(now, this.config.sessionIdleMinutes), absolute);
  }

  /**
   * One wrong password (login or change-password): the same atomic counter,
   * threshold and lock. A locked account is never counted or extended.
   */
  private async recordWrongPassword(attempt: FailedAttempt, meta: RequestMeta, now: Date): Promise<{ lockedUntil: Date | null; newlyLocked: boolean }> {
    const failed = (reason: string, extra: Record<string, unknown> = {}): AuditEvent => ({
      event_type: 'LOGIN_FAILED', actor: attempt.actor, target_user_id: attempt.userId,
      username_attempted: attempt.usernameAttempted, ip: meta.ip, details: { reason, source: attempt.source, ...extra },
    });
    return this.repository.transaction(async tx => {
      const current = await tx.lockUser(attempt.userId);
      if (!current) throw new Error('User disappeared during a password check');
      if (isLocked(current, now) && current.locked_until) {
        await tx.appendAudit(failed('ACCOUNT_LOCKED'));
        return { lockedUntil: current.locked_until, newlyLocked: false };
      }
      const count = current.failed_login_count + 1;
      await tx.appendAudit(failed(attempt.reason, { failed_login_count: count }));
      if (count < this.config.lockoutThreshold) {
        await tx.updateUser(current.id, { failed_login_count: count }, now);
        return { lockedUntil: null, newlyLocked: false };
      }
      const lockedUntil = addMinutes(now, this.config.lockoutMinutes);
      // The counter starts again from zero once the lock has been set.
      await tx.updateUser(current.id, { failed_login_count: 0, locked_until: lockedUntil }, now);
      const sessionsRevoked = attempt.revokeSessionsOnLock ? await tx.revokeUserSessions(current.id, 'ACCOUNT_LOCKED', now) : 0;
      await tx.appendAudit({
        event_type: 'ACCOUNT_LOCKED', actor: attempt.actor, target_user_id: current.id, username_attempted: attempt.usernameAttempted,
        ip: meta.ip, details: { source: attempt.source, failed_attempts: count, locked_until: lockedUntil.toISOString(), sessions_revoked: sessionsRevoked },
      });
      return { lockedUntil, newlyLocked: true };
    });
  }

  async login(body: unknown, meta: RequestMeta): Promise<IssuedSession> {
    const input = loginSchema.parse(body);
    const now = this.clock();
    // Only a well-formed username is kept in the log: a password typed into the username field is not.
    const formatValid = USERNAME_PATTERN.test(input.username);
    const attempted = formatValid ? input.username : null;
    const failed = (target: string | null, reason: string): AuditEvent => ({
      event_type: 'LOGIN_FAILED', actor: null, target_user_id: target, username_attempted: attempted, ip: meta.ip,
      details: formatValid ? { reason, source: 'login' } : { reason, source: 'login', username_format_invalid: true },
    });

    const user = formatValid ? await this.repository.findUserByUsername(input.username) : null;
    if (!user || !user.active) {
      // Same work and same answer as a wrong password: do not reveal which usernames exist.
      await verifyDummy(input.password);
      await this.repository.appendAudit(failed(user?.id ?? null, user ? 'INACTIVE' : 'UNKNOWN_USER'));
      throw invalidCredentials();
    }
    if (isLocked(user, now) && user.locked_until) {
      // Answered without checking the password and without extending the lock.
      await this.repository.appendAudit(failed(user.id, 'ACCOUNT_LOCKED'));
      throw accountLocked(user.locked_until);
    }

    if (!await verifyPassword(input.password, user.password_hash)) {
      const outcome = await this.recordWrongPassword({
        userId: user.id, reason: 'WRONG_PASSWORD', actor: null, usernameAttempted: attempted, source: 'login', revokeSessionsOnLock: false,
      }, meta, now);
      // The attempt that sets the lock still answers like any wrong password.
      if (outcome.lockedUntil && !outcome.newlyLocked) throw accountLocked(outcome.lockedUntil);
      throw invalidCredentials();
    }

    const absolute = new Date(now.getTime() + this.config.sessionMaxHours * 3_600_000);
    const sessionId = randomUUID();
    const refreshToken = newRefreshToken();
    const outcome = await this.repository.transaction(async tx => {
      const current = await tx.lockUser(user.id);
      if (!current || !current.active || current.password_hash !== user.password_hash) {
        await tx.appendAudit(failed(user.id, current?.active === false ? 'INACTIVE' : 'PASSWORD_CHANGED_DURING_LOGIN'));
        return { kind: 'INVALID' as const };
      }
      if (isLocked(current, now) && current.locked_until) {
        await tx.appendAudit(failed(current.id, 'ACCOUNT_LOCKED'));
        return { kind: 'LOCKED' as const, lockedUntil: current.locked_until };
      }
      const updated = await tx.updateUser(current.id, { failed_login_count: 0, locked_until: null, last_login_at: now }, now);
      await tx.insertSession({
        id: sessionId, user_id: current.id, refresh_token_hash: hashRefreshToken(refreshToken), created_at: now,
        idle_expires_at: this.idleExpiry(now, absolute), absolute_expires_at: absolute,
        user_agent: meta.userAgent, ip: meta.ip,
      });
      await tx.appendAudit({
        event_type: 'LOGIN_SUCCEEDED', actor: actorOf(current), target_user_id: current.id,
        username_attempted: attempted, ip: meta.ip, details: { session_id: sessionId },
      });
      return { kind: 'OK' as const, user: updated };
    });
    if (outcome.kind === 'INVALID') throw invalidCredentials();
    if (outcome.kind === 'LOCKED') throw accountLocked(outcome.lockedUntil);
    return this.issue(outcome.user, { id: sessionId, absolute_expires_at: absolute }, refreshToken, now);
  }

  /**
   * Rotates the refresh token. Null means 401 SESSION_EXPIRED (missing,
   * expired, revoked or reused). Any earlier token of the session counts as
   * reuse and ends the session, except one replaced less than
   * AUTH_REFRESH_GRACE_SECONDS ago (several tabs refreshing at once): that one
   * is rotated again like the current token.
   */
  async refresh(presented: string | undefined, meta: RequestMeta): Promise<IssuedSession | null> {
    if (!presented || !isWellFormedRefreshToken(presented)) return null;
    const presentedHash = hashRefreshToken(presented);
    const now = this.clock();
    const refreshToken = newRefreshToken();
    const outcome = await this.repository.transaction(async tx => {
      const found = await tx.lockSessionByRefreshHash(presentedHash);
      if (!found) return null;
      const { session } = found;
      const user = await tx.findUserById(session.user_id);
      let graceUsedSeconds: number | null = null;
      if (found.matched === 'HISTORY') {
        const age = now.getTime() - found.rotatedAt.getTime();
        graceUsedSeconds = Math.floor(age / 1000);
        // No grace for a token replaced by a security rotation, or replaced
        // before the latest password change (it belongs to the old password).
        const changedAt = user?.password_changed_at ?? null;
        const predatesPasswordChange = changedAt !== null && found.rotatedAt.getTime() <= changedAt.getTime();
        const graceAllowed = found.graceAllowed && !predatesPasswordChange;
        if (!graceAllowed || age >= this.config.refreshGraceSeconds * 1000) {
          // An old token came back: assume it was stolen and end the whole session.
          const revoked = await tx.revokeSession(session.id, 'REFRESH_REUSE', now);
          await tx.appendAudit({
            event_type: 'REFRESH_REUSE_DETECTED', actor: null, target_user_id: session.user_id,
            ip: meta.ip, details: { session_id: session.id, session_revoked: revoked, token_age_seconds: graceUsedSeconds, grace_allowed: graceAllowed },
          });
          return null;
        }
      }
      if (session.revoked_at || now >= session.idle_expires_at || now >= session.absolute_expires_at) return null;
      if (!user || !user.active) return null;
      await tx.rotateRefreshToken(session.id, hashRefreshToken(refreshToken), now, this.idleExpiry(now, session.absolute_expires_at), true);
      if (graceUsedSeconds !== null) {
        await tx.appendAudit({
          event_type: 'REFRESH_GRACE_USED', actor: actorOf(user), target_user_id: user.id,
          ip: meta.ip, details: { session_id: session.id, token_age_seconds: graceUsedSeconds },
        });
      }
      return { user, session };
    });
    if (!outcome) return null;
    return this.issue(outcome.user, outcome.session, refreshToken, now);
  }

  /** Revokes the session named by the refresh cookie and/or the access token. Unknown tokens are ignored. */
  async logout(presented: string | undefined, resolved: ResolvedSession | null, meta: RequestMeta): Promise<void> {
    const now = this.clock();
    await this.repository.transaction(async tx => {
      const sessions = new Map<string, SessionRecord>();
      if (presented && isWellFormedRefreshToken(presented)) {
        const found = await tx.lockSessionByRefreshHash(hashRefreshToken(presented));
        if (found) sessions.set(found.session.id, found.session);
      }
      if (resolved && !sessions.has(resolved.session.id)) {
        const session = await tx.lockSession(resolved.session.id);
        if (session) sessions.set(session.id, session);
      }
      for (const session of sessions.values()) {
        if (await tx.revokeSession(session.id, 'LOGOUT', now)) {
          const user = await tx.findUserById(session.user_id);
          await tx.appendAudit({
            event_type: 'LOGOUT', actor: user ? actorOf(user) : null, target_user_id: session.user_id,
            ip: meta.ip, details: { session_id: session.id },
          });
        }
      }
    });
  }

  /**
   * Verifies a Bearer token and loads session + user. Null when the token is
   * missing, invalid or expired, the session is revoked or expired, or the
   * user is inactive. Role and branch always come from the database.
   */
  async resolveAccess(authorization: string | undefined): Promise<ResolvedSession | null> {
    return this.verifyAccess(authorization, true);
  }

  /**
   * The same checks as resolveAccess (token signature and expiry, session,
   * user, fresh permissions) WITHOUT touching the session: for opening a
   * notification stream, which is never activity (P1 design 3.1, ADR-0014
   * idle logout), so a reconnecting tab cannot stretch the idle life.
   */
  async resolveStreamAccess(authorization: string | undefined): Promise<ResolvedSession | null> {
    return this.verifyAccess(authorization, false);
  }

  private async verifyAccess(authorization: string | undefined, touch: boolean): Promise<ResolvedSession | null> {
    if (!authorization) return null;
    const match = /^Bearer[ ]+([A-Za-z0-9_.-]+)$/i.exec(authorization.trim());
    if (!match?.[1]) return null;
    const now = this.clock();
    const claims = verifyAccessToken(match[1], this.config.jwtSecret, now);
    if (!claims) return null;
    const found = await this.repository.findSessionWithUser(claims.sid);
    if (!found) return null;
    const { session, user, grants } = found;
    if (session.user_id !== claims.sub || session.revoked_at) return null;
    if (now >= session.idle_expires_at || now >= session.absolute_expires_at) return null;
    if (!user.active) return null;
    if (touch && now.getTime() - session.last_used_at.getTime() >= TOUCH_INTERVAL_MS) {
      const idle = this.idleExpiry(now, session.absolute_expires_at);
      await this.repository.touchSession(session.id, now, idle);
      session.last_used_at = now;
      session.idle_expires_at = idle;
    }
    const permissions = permissionsOf(user, grants);
    return {
      user, session, permissions, accessExpiresAt: new Date(claims.exp * 1000),
      context: {
        userId: user.id, role: user.role, branchId: user.branch_id, permissions: new Set(permissions),
        kitchenLocationId: user.kitchen_location_id,
      },
    };
  }

  /**
   * Re-checks an open session for a notification stream (P1 notifications
   * design 3.1): session not revoked or expired, user active and not obliged
   * to change the password, permissions read fresh. Does NOT touch the session:
   * an open stream is not activity and never extends the idle life.
   */
  async recheckSession(sessionId: string): Promise<AuthContext | null> {
    const found = await this.repository.findSessionWithUser(sessionId);
    if (!found) return null;
    const { session, user, grants } = found;
    const now = this.clock();
    if (session.revoked_at || now >= session.idle_expires_at || now >= session.absolute_expires_at) return null;
    if (!user.active || user.must_change_password) return null;
    return {
      userId: user.id, role: user.role, branchId: user.branch_id, permissions: new Set(permissionsOf(user, grants)),
      kitchenLocationId: user.kitchen_location_id,
    };
  }

  async changePassword(resolved: ResolvedSession, body: unknown, meta: RequestMeta): Promise<IssuedSession> {
    const input = changePasswordSchema.parse(body);
    const { user } = resolved;
    const now = this.clock();
    if (isLocked(user, now) && user.locked_until) {
      // Answered without checking the password, like a login while locked.
      await this.repository.appendAudit({
        event_type: 'LOGIN_FAILED', actor: actorOf(user), target_user_id: user.id, ip: meta.ip,
        details: { reason: 'ACCOUNT_LOCKED', source: 'change-password' },
      });
      throw accountLocked(user.locked_until);
    }
    if (input.new_password.length < this.config.passwordMinLength) throw passwordTooShort(this.config.passwordMinLength);
    if (!await verifyPassword(input.current_password, user.password_hash)) {
      const outcome = await this.recordWrongPassword({
        userId: user.id, reason: 'WRONG_CURRENT_PASSWORD', actor: actorOf(user), usernameAttempted: null,
        source: 'change-password', revokeSessionsOnLock: true,
      }, meta, now);
      if (outcome.lockedUntil) throw accountLocked(outcome.lockedUntil);
      throw invalidCredentials();
    }
    if (input.new_password === input.current_password) {
      throw new AppError(400, 'PASSWORD_UNCHANGED', 'The new password must differ from the current one');
    }
    const passwordHash = await hashPassword(input.new_password);
    const refreshToken = newRefreshToken();
    const outcome = await this.repository.transaction(async tx => {
      const current = await tx.lockUser(user.id);
      if (!current || !current.active) return { kind: 'UNAUTHENTICATED' as const };
      // The password was replaced (e.g. reset) after it was verified above.
      if (current.password_hash !== user.password_hash) return { kind: 'INVALID' as const };
      if (isLocked(current, now) && current.locked_until) return { kind: 'LOCKED' as const, lockedUntil: current.locked_until };
      const session = await tx.lockSession(resolved.session.id);
      if (!session || session.revoked_at || now >= session.idle_expires_at || now >= session.absolute_expires_at) {
        return { kind: 'UNAUTHENTICATED' as const };
      }
      const updated = await tx.updateUser(current.id, {
        password_hash: passwordHash, must_change_password: false, password_changed_at: now, failed_login_count: 0,
      }, now);
      const revoked = await tx.revokeUserSessions(current.id, 'PASSWORD_CHANGED', now, session.id);
      // Security rotation: the pre-change token gets no grace.
      await tx.rotateRefreshToken(session.id, hashRefreshToken(refreshToken), now, this.idleExpiry(now, session.absolute_expires_at), false);
      await tx.appendAudit({
        event_type: 'PASSWORD_CHANGED', actor: actorOf(current), target_user_id: current.id,
        ip: meta.ip, details: { session_id: session.id, other_sessions_revoked: revoked },
      });
      return { kind: 'OK' as const, user: updated, session };
    });
    if (outcome.kind === 'INVALID') throw invalidCredentials();
    if (outcome.kind === 'LOCKED') throw accountLocked(outcome.lockedUntil);
    if (outcome.kind === 'UNAUTHENTICATED') throw new AppError(401, 'UNAUTHENTICATED', 'Valid authorization context required');
    return this.issue(outcome.user, outcome.session, refreshToken, now);
  }
}
