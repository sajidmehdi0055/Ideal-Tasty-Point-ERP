import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Approver, ApproverCheck } from '../../auth/approver-check.js';
import type { RequestMeta } from '../../http/request-meta.js';
import { OncePerWindow, SlidingWindowLimiter } from '../../http/session-rate-limit.js';
import type { IdentityConfig } from '../config.js';
import { signAccessToken, verifyAccessToken } from '../crypto/jwt.js';
import { hashPassword, verifyDummy, verifyPassword } from '../crypto/password.js';
import { hashRefreshToken, isWellFormedRefreshToken, newRefreshToken } from '../crypto/tokens.js';
import {
  changePasswordSchema, isLocked, loginSchema, toCurrentUser, USERNAME_PATTERN, type LoginResult, type UserRecord,
} from '../domain/user.js';
import { addMinutes, earliest } from '../domain/user-rules.js';
import { effectivePermissions } from '../domain/permissions.js';
import {
  approvalPhoneEligible, APPROVAL_PHONE_MAX_DAYS, APPROVAL_PHONE_MAX_IDLE_HOURS, isSessionNever, sessionClassMatchesRole, SESSION_NEVER,
  STATION_REFRESH_COOKIE_MAX_AGE_SECONDS, type SessionClass,
} from '../domain/session-class.js';
import type { AuditActor, AuditEvent, IdentityRepository, PermissionGrants, SessionRecord, StandardLifetimes } from './identity-repository.js';
import type { QuickTestSessions } from '../quick-login.js';
import { newTestUnlock, testUnlockMatches, testUnlockOwnerId } from '../test-unlock.js';

export type { RequestMeta };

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

/** A session checked by id (lock-screen action, design 4.4 step 5): the caller's own context, or why not. */
export type SessionById =
  | { ok: true; user: UserRecord; session: SessionRecord; permissions: string[]; context: AuthContext }
  | { ok: false };

export function permissionsOf(user: Pick<UserRecord, 'role'>, grants: PermissionGrants): string[] {
  return effectivePermissions(user.role, grants.rolePermissions, grants.overrides);
}

/** Activity on a session is written at most once per minute. */
const TOUCH_INTERVAL_MS = 60_000;

function sessionMismatch(): AppError {
  return new AppError(403, 'SESSION_MISMATCH', 'The login cookie and the access token belong to different logins');
}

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

/** 403 STATION_NOT_ALLOWED (pos-2-contract.md 4.4, 6.13): a department screen calling what it may not. */
export function stationNotAllowed(): AppError {
  return new AppError(403, 'STATION_NOT_ALLOWED', 'A department screen cannot do this');
}

/** The AuthContext of a verified session: role, branch and links from the database, never from the token. */
function contextOf(user: UserRecord, permissions: readonly string[], sessionId: string): AuthContext {
  return {
    userId: user.id, role: user.role, branchId: user.branch_id, permissions: new Set(permissions),
    kitchenLocationId: user.kitchen_location_id, sessionId, posDepartmentId: user.pos_department_id,
  };
}

/** One quick-login button (test copy only): never more than these four fields. */
export interface QuickLoginUser { id: string; username: string; display_name: string; role: UserRecord['role'] }

const quickLoginSchema = z.object({ user_id: z.uuid() }).strict();

/** Internal invariant: the quick-login routes exist only when it is switched on, so this is never reached through HTTP. */
function quickLoginOff(): Error {
  return new Error('Quick login is not switched on in this process');
}

/** Who a wrong-password attempt is recorded for, and how. */
interface FailedAttempt {
  userId: string;
  reason: 'WRONG_PASSWORD' | 'WRONG_CURRENT_PASSWORD';
  actor: AuditActor | null;
  usernameAttempted: string | null;
  source: 'login' | 'change-password' | 'counter-approval';
  /** When the attempt sets the lock, also end every session of the user. */
  revokeSessionsOnLock: boolean;
  /** Extra audit details (the counter approval's purpose and order). */
  details?: Record<string, unknown>;
}

/** Mahir 1.8: the check's one definition is the port of auth/approver-check.ts. */
export type { ApproverCheck };
export type VerifiedApprover = Approver;

/** S-3: one answer for every refusal except a locked account, so a user name cannot be probed. Never 401 (the browser would sign the caller out). */
function approverNotAccepted(): AppError {
  return new AppError(403, 'APPROVER_NOT_ACCEPTED', 'The user name or password is wrong, or this user may not approve this');
}
function approverLocked(lockedUntil: Date): AppError {
  return new AppError(423, 'APPROVER_LOCKED', 'Too many wrong passwords; this account is locked for now', { locked_until: lockedUntil.toISOString() });
}
function approverTooManyTries(): AppError {
  return new AppError(429, 'APPROVER_TOO_MANY_TRIES', 'Too many wrong approver tries from this login; wait a little and try again');
}

export class AuthService {
  /** S-5: failed approver checks per calling user, with the login lock's own settings (in-process). */
  private readonly approverFailures: SlidingWindowLimiter;
  /** S-7: one TOO_MANY_TRIES row per calling user per window. */
  private readonly approverThrottleLog: OncePerWindow;

  constructor(
    private readonly repository: IdentityRepository,
    private readonly config: IdentityConfig,
    private readonly clock: () => Date,
    /** Set only when the test-copy quick login is active (identity/quick-login.ts). */
    private readonly quickTest?: QuickTestSessions,
  ) {
    const windowMs = config.lockoutMinutes * 60_000;
    this.approverFailures = new SlidingWindowLimiter(config.lockoutThreshold, windowMs, () => clock().getTime());
    this.approverThrottleLog = new OncePerWindow(windowMs, () => clock().getTime());
  }

  /**
   * The user as this session sees it: for a quick test login session (test
   * copy only) the forced first password change is waived; every other
   * session sees the stored row unchanged.
   */
  private viewFor(user: UserRecord, sessionId: string): UserRecord {
    return user.must_change_password && this.quickTest?.has(sessionId) ? { ...user, must_change_password: false } : user;
  }

  private async issue(stored: UserRecord, session: Pick<SessionRecord, 'id' | 'absolute_expires_at'>, refreshToken: string, now: Date): Promise<IssuedSession> {
    const user = this.viewFor(stored, session.id);
    const lifetime = this.config.accessTokenMinutes * 60;
    const permissions = permissionsOf(user, await this.repository.findPermissionGrants(user));
    return {
      result: {
        access_token: signAccessToken({ sub: user.id, sid: session.id }, this.config.jwtSecret, now, lifetime),
        expires_in: lifetime,
        user: toCurrentUser(user, permissions),
      },
      refreshToken,
      // A department screen (no absolute expiry) re-sets its cookie to 400 days at every login, refresh and password change.
      refreshMaxAgeSeconds: isSessionNever(session.absolute_expires_at)
        ? STATION_REFRESH_COOKIE_MAX_AGE_SECONDS
        : Math.floor((session.absolute_expires_at.getTime() - now.getTime()) / 1000),
    };
  }

  /** Idle expiry after use: 30 min (setting) for a standard session, 12 h (setting, at most 12) for an approval phone. */
  private idleExpiry(now: Date, absolute: Date, sessionClass: SessionClass = 'STANDARD'): Date {
    // ADR-0023 D-02 (updated 2026-12-11): a department screen has no idle expiry; the statements never write it.
    if (sessionClass === 'STATION_SCREEN') return SESSION_NEVER;
    if (sessionClass === 'APPROVAL_PHONE') {
      const hours = Math.min(this.config.approvalPhoneIdleHours ?? APPROVAL_PHONE_MAX_IDLE_HOURS, APPROVAL_PHONE_MAX_IDLE_HOURS);
      return earliest(new Date(now.getTime() + hours * 3_600_000), absolute);
    }
    return earliest(addMinutes(now, this.config.sessionIdleMinutes), absolute);
  }

  private get standard(): StandardLifetimes {
    return { idleMinutes: this.config.sessionIdleMinutes, maxHours: this.config.sessionMaxHours };
  }

  /**
   * The per-use backstop of 4.5: an APPROVAL_PHONE session that is no longer
   * eligible falls back to the standard rule now (in place, audited); the
   * caller then judges it by the returned (possibly shortened) lifetimes.
   */
  private async approvalPhoneAtUse(session: SessionRecord, user: UserRecord, permissions: string[], now: Date): Promise<SessionRecord> {
    if (session.session_class !== 'APPROVAL_PHONE' || session.revoked_at) return session;
    if (approvalPhoneEligible(user, permissions, await this.repository.approvalDeviceOf(session.id))) return session;
    await this.repository.endApprovalPhone(session.id, 'NOT_ELIGIBLE_AT_USE', now, this.standard);
    const absolute = earliest(session.absolute_expires_at, new Date(session.created_at.getTime() + this.config.sessionMaxHours * 3_600_000));
    const idle = earliest(earliest(session.idle_expires_at, addMinutes(session.last_used_at, this.config.sessionIdleMinutes)), absolute);
    return { ...session, session_class: 'STANDARD', class_changed_at: now, absolute_expires_at: absolute, idle_expires_at: idle };
  }

  /**
   * One wrong password (login or change-password): the same atomic counter,
   * threshold and lock. A locked account is never counted or extended.
   */
  private async recordWrongPassword(attempt: FailedAttempt, meta: RequestMeta, now: Date): Promise<{ lockedUntil: Date | null; newlyLocked: boolean }> {
    const failed = (reason: string, extra: Record<string, unknown> = {}): AuditEvent => ({
      event_type: 'LOGIN_FAILED', actor: attempt.actor, target_user_id: attempt.userId,
      username_attempted: attempt.usernameAttempted, ip: meta.ip, details: { reason, source: attempt.source, ...attempt.details, ...extra },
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
        ip: meta.ip,
        details: { source: attempt.source, ...attempt.details, failed_attempts: count, locked_until: lockedUntil.toISOString(), sessions_revoked: sessionsRevoked },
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

    return this.openSession(user, meta, now, { attempted, failed, details: {} });
  }

  /**
   * The successful end of a sign-in (password login and the test-copy quick
   * login): one transaction that re-checks the LOCKED user row (still active,
   * password unchanged, not locked), resets the counter, opens the session
   * (a department screen gets its STATION_SCREEN session and replaces its
   * other open one, ADR-0023) and writes LOGIN_SUCCEEDED; then the tokens.
   */
  private async openSession(
    user: UserRecord, meta: RequestMeta, now: Date,
    audit: { attempted: string | null; failed: (target: string | null, reason: string) => AuditEvent; details: Record<string, unknown> },
    afterCommit?: (sessionId: string) => void,
  ): Promise<IssuedSession> {
    const { attempted, failed } = audit;
    const standardAbsolute = new Date(now.getTime() + this.config.sessionMaxHours * 3_600_000);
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
      // Mahir 7.4 part 2: this person's run-out logins are marked ended (a failure below rolls it back).
      await tx.endExpiredSessions(current.id, now);
      // pos-2-contract.md 5.2 (security review MINOR 5): the class comes from the LOCKED current row. A department
      // screen login first ends the user's other open screen session (one per login), then inserts its own.
      const station = current.role === 'STATION';
      const absolute = station ? SESSION_NEVER : standardAbsolute;
      if (station) {
        const replaced = await tx.revokeOpenStationSessions(current.id, now);
        if (replaced.length > 0) {
          await tx.appendAudit({
            event_type: 'SESSIONS_REVOKED', actor: actorOf(current), target_user_id: current.id, ip: meta.ip,
            details: { reason: 'REPLACED_BY_LOGIN', session_ids: replaced, new_session_id: sessionId },
          });
        }
      }
      await tx.insertSession({
        id: sessionId, user_id: current.id, refresh_token_hash: hashRefreshToken(refreshToken), created_at: now,
        idle_expires_at: station ? SESSION_NEVER : this.idleExpiry(now, absolute), absolute_expires_at: absolute,
        user_agent: meta.userAgent, ip: meta.ip, ...(station ? { session_class: 'STATION_SCREEN' as const } : {}),
      });
      await tx.appendAudit({
        event_type: 'LOGIN_SUCCEEDED', actor: actorOf(current), target_user_id: current.id,
        username_attempted: attempted, ip: meta.ip, details: { session_id: sessionId, ...audit.details },
      });
      return { kind: 'OK' as const, user: updated, absolute };
    });
    if (outcome.kind === 'INVALID') throw invalidCredentials();
    if (outcome.kind === 'LOCKED') throw accountLocked(outcome.lockedUntil);
    afterCommit?.(sessionId);
    return this.issue(outcome.user, { id: sessionId, absolute_expires_at: outcome.absolute }, refreshToken, now);
  }

  /**
   * Mahir 1.8 step-up check (contract 4 S-1 … S-8): is this the password of an
   * active user of the caller's branch, not the caller, who may approve
   * (`permission`, effective permissions), is not a STATION / KITCHEN user and
   * need not change his password? Answers only id and name: no session, no
   * token, no cookie, no last_login_at (S-1). The same scrypt check, wrong
   * password counter and lock as login (S-2); every refusal but a lock is one
   * 403 after one scrypt run (S-3); a locked account answers 423 without a
   * password check. Failed checks are counted per calling user; when the
   * window is full the answer is 429 before any password work (S-5). Every
   * outcome is audited, never with the password (S-7). Never reads the quick
   * login sessions (S-8).
   */
  async verifyApprover(check: ApproverCheck, meta: RequestMeta): Promise<VerifiedApprover> {
    const now = this.clock();
    const { caller } = check;
    const actor: AuditActor = { userId: caller.userId, role: caller.role, branchId: caller.branchId };
    const throttleKey = caller.userId;
    // Only a well-formed user name is kept in the log: a password typed into the user name field is not.
    const formatValid = USERNAME_PATTERN.test(check.username);
    const attempted = formatValid ? check.username : null;
    // Mahir 1.10: shift_id only for a cash handover, so a discount's audit keeps its 1.8 shape.
    // Mahir 1.11 Amendment 1: customer_id only for a blacklist; Mahir 4.4: supplier_id only for a supplier payment (the same pattern).
    const about = {
      purpose: check.purpose, order_id: check.orderId, ...(check.shiftId !== null ? { shift_id: check.shiftId } : {}),
      ...(check.customerId !== undefined ? { customer_id: check.customerId } : {}),
      ...(check.supplierId !== undefined ? { supplier_id: check.supplierId } : {}),
    };
    const context = { source: 'counter-approval', ...about };
    const failed = (target: string | null, reason: string): AuditEvent => ({
      event_type: 'LOGIN_FAILED', actor, target_user_id: target, username_attempted: attempted, ip: meta.ip,
      details: { reason, ...context, ...(formatValid ? {} : { username_format_invalid: true }) },
    });
    const refuse = async (target: string | null, reason: string, error: AppError = approverNotAccepted()): Promise<AppError> => {
      await this.repository.appendAudit(failed(target, reason));
      return error;
    };

    // S-5: the try is counted before any password work (parallel tries cannot pass the limit together);
    // only a success gives it back. An unexpected error keeps it counted.
    if (!this.approverFailures.hit(throttleKey)) {
      if (this.approverThrottleLog.take(throttleKey) !== null) await this.repository.appendAudit(failed(null, 'TOO_MANY_TRIES'));
      throw approverTooManyTries();
    }
    const user = formatValid ? await this.repository.findUserByUsername(check.username) : null;
    if (!user || !user.active) {
      // Same work and same answer as a wrong password.
      await verifyDummy(check.password);
      throw await refuse(user?.id ?? null, user ? 'INACTIVE' : 'UNKNOWN_USER');
    }
    if (isLocked(user, now) && user.locked_until) {
      // Answered without checking the password and without extending the lock, as login does.
      throw await refuse(user.id, 'ACCOUNT_LOCKED', approverLocked(user.locked_until));
    }
    if (!await verifyPassword(check.password, user.password_hash)) {
      const outcome = await this.recordWrongPassword({
        userId: user.id, reason: 'WRONG_PASSWORD', actor, usernameAttempted: attempted, source: 'counter-approval', revokeSessionsOnLock: false,
        details: about,
      }, meta, now);
      // The attempt that sets the lock still answers like any wrong password.
      if (outcome.lockedUntil && !outcome.newlyLocked) throw approverLocked(outcome.lockedUntil);
      throw approverNotAccepted();
    }
    const permissions = permissionsOf(user, await this.repository.findPermissionGrants(user));
    const ineligible = (candidate: UserRecord): string | null => {
      if (candidate.id === caller.userId) return 'SELF';
      if (candidate.branch_id !== caller.branchId) return 'OTHER_BRANCH';
      if (candidate.role === 'STATION' || candidate.role === 'KITCHEN' || !permissions.includes(check.permission)) return 'NOT_APPROVER';
      if (candidate.must_change_password) return 'PASSWORD_CHANGE_REQUIRED';
      return null;
    };
    const refused = ineligible(user);
    if (refused) throw await refuse(user.id, refused);

    // As openSession: the LOCKED row is re-checked (still active, same password, not locked); the counter is reset.
    const outcome = await this.repository.transaction(async tx => {
      const current = await tx.lockUser(user.id);
      if (!current || !current.active || current.password_hash !== user.password_hash) {
        await tx.appendAudit(failed(user.id, current?.active === false ? 'INACTIVE' : 'PASSWORD_CHANGED_DURING_CHECK'));
        return { kind: 'INVALID' as const };
      }
      if (isLocked(current, now) && current.locked_until) {
        await tx.appendAudit(failed(current.id, 'ACCOUNT_LOCKED'));
        return { kind: 'LOCKED' as const, lockedUntil: current.locked_until };
      }
      const changed = ineligible(current);
      if (changed) {
        await tx.appendAudit(failed(current.id, changed));
        return { kind: 'INVALID' as const };
      }
      if (current.failed_login_count !== 0 || current.locked_until !== null) {
        await tx.updateUser(current.id, { failed_login_count: 0, locked_until: null }, now);
      }
      await tx.appendAudit({
        event_type: 'APPROVER_VERIFIED', actor, target_user_id: current.id, username_attempted: attempted, ip: meta.ip,
        details: { ...about, caller_session_id: caller.sessionId ?? null },
      });
      return { kind: 'OK' as const, user: current };
    });
    if (outcome.kind === 'INVALID') throw approverNotAccepted();
    if (outcome.kind === 'LOCKED') throw approverLocked(outcome.lockedUntil);
    this.approverFailures.release(throttleKey);
    return { id: outcome.user.id, display_name: outcome.user.display_name };
  }

  /** TEST COPY ONLY: the active users the quick-login buttons show (id, username, name, role; nothing else). */
  async quickLoginUsers(): Promise<QuickLoginUser[]> {
    if (!this.quickTest) throw quickLoginOff();
    return (await this.repository.listUsers())
      .filter(user => user.active)
      .map(user => ({ id: user.id, username: user.username, display_name: user.display_name, role: user.role }));
  }

  /**
   * TEST COPY ONLY (resolveQuickLogin guards): signs in as the chosen active
   * user without a password. The same checks after the password (active, not
   * locked), the same session, cookie and LOGIN_SUCCEEDED row as a password
   * login, the row marked quick_test_login: true. The forced first password
   * change is skipped for this session only (QuickTestSessions).
   */
  async quickLogin(body: unknown, meta: RequestMeta, unlockedBy?: string): Promise<IssuedSession> {
    if (!this.quickTest) throw quickLoginOff();
    const quickTest = this.quickTest;
    const input = quickLoginSchema.parse(body);
    const details = { quick_test_login: true, ...(unlockedBy ? { unlocked_by: unlockedBy } : {}) };
    const now = this.clock();
    const failed = (target: string | null, reason: string): AuditEvent => ({
      event_type: 'LOGIN_FAILED', actor: null, target_user_id: target, username_attempted: null, ip: meta.ip,
      details: { reason, source: 'quick-test-login', ...details },
    });
    const user = await this.repository.findUserById(input.user_id);
    if (!user || !user.active) {
      await this.repository.appendAudit(failed(user?.id ?? null, user ? 'INACTIVE' : 'UNKNOWN_USER'));
      throw invalidCredentials();
    }
    if (isLocked(user, now) && user.locked_until) {
      await this.repository.appendAudit(failed(user.id, 'ACCOUNT_LOCKED'));
      throw accountLocked(user.locked_until);
    }
    return this.openSession(user, meta, now, { attempted: null, failed, details }, id => quickTest.add(id));
  }

  /** TEST SERVER ONLY (TEST_OWNER_LOGIN): for a browser where this Owner just gave his password; null for anybody else. */
  async newTestUnlock(userId: string): Promise<string | null> {
    if (!this.quickTest) throw quickLoginOff();
    const user = await this.repository.findUserById(userId);
    return user && user.active && user.role === 'OWNER' && !user.must_change_password
      ? newTestUnlock(this.config.jwtSecret, user, this.clock()) : null;
  }

  /** TEST SERVER ONLY: the Owner who opened the test login in the browser that sends this token, while he still is one. */
  async testUnlockedBy(token: string | undefined): Promise<string | null> {
    if (!this.quickTest) throw quickLoginOff();
    const ownerId = testUnlockOwnerId(token, this.clock());
    const user = ownerId ? await this.repository.findUserById(ownerId) : null;
    return user && user.active && user.role === 'OWNER' && testUnlockMatches(this.config.jwtSecret, token!, user) ? user.id : null;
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
      let current = session;
      if (user && current.session_class === 'APPROVAL_PHONE' && !current.revoked_at) {
        // 4.5: re-checked at every refresh; an ineligible approval phone is judged by the standard rule from now on.
        const permissions = permissionsOf(user, await this.repository.findPermissionGrants(user));
        if (!approvalPhoneEligible(user, permissions, await tx.approvalDeviceOf(current.id))) {
          await tx.endApprovalPhone(current.id, 'NOT_ELIGIBLE_AT_USE', now, this.standard);
          current = (await tx.lockSession(current.id)) ?? current;
        }
      }
      if (current.revoked_at || now >= current.idle_expires_at || now >= current.absolute_expires_at) return null;
      if (!user || !user.active) return null;
      // 5.2: a class / role mismatch is refused (unreachable while the database rules hold).
      if (!sessionClassMatchesRole(user.role, current.session_class)) return null;
      await tx.rotateRefreshToken(current.id, hashRefreshToken(refreshToken), now, this.idleExpiry(now, current.absolute_expires_at, current.session_class), true);
      if (graceUsedSeconds !== null) {
        await tx.appendAudit({
          event_type: 'REFRESH_GRACE_USED', actor: actorOf(user), target_user_id: user.id,
          ip: meta.ip, details: { session_id: session.id, token_age_seconds: graceUsedSeconds },
        });
      }
      return { user, session: current };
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
    const { grants } = found;
    const user = this.viewFor(found.user, found.session.id);
    let session = found.session;
    if (session.user_id !== claims.sub || session.revoked_at) return null;
    const permissions = permissionsOf(user, grants);
    if (touch && session.session_class === 'APPROVAL_PHONE' && now.getTime() - session.last_used_at.getTime() >= TOUCH_INTERVAL_MS) {
      session = await this.approvalPhoneAtUse(session, user, permissions, now);
    }
    if (now >= session.idle_expires_at || now >= session.absolute_expires_at) return null;
    if (!user.active) return null;
    if (!sessionClassMatchesRole(user.role, session.session_class)) return null;
    if (touch && now.getTime() - session.last_used_at.getTime() >= TOUCH_INTERVAL_MS) {
      const idle = this.idleExpiry(now, session.absolute_expires_at, session.session_class);
      await this.repository.touchSession(session.id, now, idle);
      session.last_used_at = now;
      session.idle_expires_at = idle;
    }
    return { user, session, permissions, accessExpiresAt: new Date(claims.exp * 1000), context: contextOf(user, permissions, session.id) };
  }

  /**
   * A session by id, without an access token (lock-screen Approve, design 4.4
   * step 5): the same checks as resolveAccess — not revoked, not past idle or
   * absolute expiry, user active and not obliged to change the password,
   * permissions read fresh, the approval-phone rule re-checked first — and,
   * like every authenticated request, it touches the session.
   */
  async resolveSessionById(sessionId: string): Promise<SessionById> {
    const found = await this.repository.findSessionWithUser(sessionId);
    if (!found) return { ok: false };
    const { grants } = found;
    const user = this.viewFor(found.user, found.session.id);
    const now = this.clock();
    const permissions = permissionsOf(user, grants);
    if (found.session.revoked_at) return { ok: false };
    const session = await this.approvalPhoneAtUse(found.session, user, permissions, now);
    if (now >= session.idle_expires_at || now >= session.absolute_expires_at) return { ok: false };
    if (!user.active || user.must_change_password) return { ok: false };
    if (!sessionClassMatchesRole(user.role, session.session_class)) return { ok: false };
    if (now.getTime() - session.last_used_at.getTime() >= TOUCH_INTERVAL_MS) {
      const idle = this.idleExpiry(now, session.absolute_expires_at, session.session_class);
      await this.repository.touchSession(session.id, now, idle);
    }
    return { ok: true, user, session, permissions, context: contextOf(user, permissions, session.id) };
  }

  /**
   * POST /api/auth/session/approval-phone (design 4.5): this login becomes an
   * approval phone. Needs the access token AND the same session's refresh
   * cookie; a rotated-away cookie is handled exactly as in refresh (reuse
   * detection, grace). In one transaction: eligibility, then one UPDATE with
   * the class, login + 7 days, idle last use + 12 h and a rotated refresh
   * token (the cookie must get the longer Max-Age), and the audit row.
   * Calling it again on an approval phone is a plain refresh.
   */
  async approvalPhone(resolved: ResolvedSession, presented: string | undefined, meta: RequestMeta): Promise<IssuedSession & { sessionClass: SessionClass }> {
    if (!presented || !isWellFormedRefreshToken(presented)) throw sessionMismatch();
    const now = this.clock();
    const refreshToken = newRefreshToken();
    const outcome = await this.repository.transaction(async tx => {
      const found = await tx.lockSessionByRefreshHash(hashRefreshToken(presented));
      if (!found) return { kind: 'MISMATCH' as const };
      if (found.session.id !== resolved.session.id) return { kind: 'MISMATCH' as const };
      if (found.matched === 'HISTORY') return { kind: 'REFRESH' as const };
      const session = found.session;
      if (session.revoked_at || now >= session.idle_expires_at || now >= session.absolute_expires_at) return { kind: 'MISMATCH' as const };
      if (session.session_class === 'APPROVAL_PHONE') return { kind: 'REFRESH' as const };
      const user = await tx.findUserById(session.user_id);
      if (!user) return { kind: 'MISMATCH' as const };
      const permissions = permissionsOf(user, await this.repository.findPermissionGrants(user));
      const device = await tx.approvalDeviceOf(session.id);
      if (!approvalPhoneEligible(user, permissions, device)) return { kind: 'NOT_ELIGIBLE' as const };
      const days = Math.min(this.config.approvalPhoneMaxDays ?? APPROVAL_PHONE_MAX_DAYS, APPROVAL_PHONE_MAX_DAYS);
      const absolute = new Date(session.created_at.getTime() + days * 86_400_000);
      const idle = this.idleExpiry(now, absolute, 'APPROVAL_PHONE');
      await tx.enterApprovalPhone(session.id, hashRefreshToken(refreshToken), now, absolute, idle);
      await tx.appendAudit({
        event_type: 'APPROVAL_PHONE_STARTED', actor: actorOf(user), target_user_id: user.id, ip: meta.ip,
        details: { session_id: session.id, subscription_id: device?.subscriptionId ?? null, device_label: device?.deviceLabel ?? null },
      });
      return { kind: 'OK' as const, user, session: { ...session, session_class: 'APPROVAL_PHONE' as const, absolute_expires_at: absolute } };
    });
    if (outcome.kind === 'MISMATCH') throw sessionMismatch();
    if (outcome.kind === 'NOT_ELIGIBLE') {
      throw new AppError(403, 'APPROVAL_PHONE_NOT_ELIGIBLE',
        'This phone cannot stay logged in longer: it needs an Owner or Manager who can approve demands, with phone notifications and the screen-lock tick on this login');
    }
    if (outcome.kind === 'REFRESH') {
      const refreshed = await this.refresh(presented, meta);
      if (!refreshed) throw sessionMismatch();
      const again = await this.repository.findSessionWithUser(resolved.session.id);
      return { ...refreshed, sessionClass: again?.session.session_class ?? 'STANDARD' };
    }
    return { ...(await this.issue(outcome.user, outcome.session, refreshToken, now)), sessionClass: 'APPROVAL_PHONE' };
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
    const { session, grants } = found;
    const user = this.viewFor(found.user, session.id);
    const now = this.clock();
    if (session.revoked_at || now >= session.idle_expires_at || now >= session.absolute_expires_at) return null;
    if (!user.active || user.must_change_password) return null;
    if (!sessionClassMatchesRole(user.role, session.session_class)) return null;
    return contextOf(user, permissionsOf(user, grants), session.id);
  }

  async changePassword(resolved: ResolvedSession, body: unknown, meta: RequestMeta): Promise<IssuedSession> {
    // ADR-0023 D-01 (pos-2-contract.md 5.2): a department screen changes its password only at the
    // first-login must-change step; afterwards only an Owner resets it. Second check after the route guard.
    if (resolved.user.role === 'STATION' && !resolved.user.must_change_password) throw stationNotAllowed();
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
      await tx.rotateRefreshToken(session.id, hashRefreshToken(refreshToken), now, this.idleExpiry(now, session.absolute_expires_at, session.session_class), false);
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
