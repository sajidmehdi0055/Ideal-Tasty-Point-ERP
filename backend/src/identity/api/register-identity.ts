import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContext, AuthContextProvider } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { AuthService, type ApproverCheck, type RequestMeta, type ResolvedSession, type VerifiedApprover } from '../application/auth-service.js';
import type { IdentityRepository } from '../application/identity-repository.js';
import { UserService } from '../application/user-service.js';
import { PermissionService } from '../application/permission-service.js';
import type { IdentityConfig } from '../config.js';
import { registerAuthRoutes } from './auth-routes.js';
import { registerUserRoutes } from './user-routes.js';
import { registerPermissionRoutes } from './permission-routes.js';
import { registerStationGuard, StationRefusalLog } from './station-guard.js';
import { registerOwnerLoginRoutes, registerQuickLoginRoutes } from './quick-login-routes.js';
import { QuickTestSessions } from '../quick-login.js';

export interface IdentityOptions {
  repository: IdentityRepository;
  config: IdentityConfig;
  clock?: () => Date;
  /**
   * TEST COPY ONLY: true only after resolveQuickLogin (identity/quick-login.ts)
   * passed every start-up guard. Registers the password-free quick-login routes.
   * 'owner' only after resolveOwnerLogin: the routes answer only where an Owner signed in with his password.
   */
  quickTestLogin?: boolean | 'owner';
}

/** Who opened a live stream and until when its access token is valid (used by the notification stream). */
export interface StreamSession { context: AuthContext; sessionId: string | null; expiresAt: Date }

/** Authenticates a long-lived stream and re-checks it later without touching the session. */
export interface StreamSessionAuth {
  open(request: FastifyRequest): Promise<StreamSession>;
  recheck(session: StreamSession): Promise<AuthContext | null>;
}

export interface RegisteredIdentity {
  provider: AuthContextProvider;
  /**
   * The memoised, UNGATED session resolver (one verification per request,
   * pos-2-contract.md 4.4): the station guard uses it first, the route's own
   * provider reuses the same promise.
   */
  resolveSession: (request: FastifyRequest) => Promise<ResolvedSession | null>;
  /** STATION_ACCESS_REFUSED rows (4.4 step 9), shared with the POS KDS service and the stream (OTHER_DEPARTMENT, stream refusals). */
  stationRefusals: StationRefusalLog;
  streamAuth: StreamSessionAuth;
  /** The caller and their login (session) id, for routes bound to "this device" (P1b push subscriptions). Same gate as provider. */
  sessionOf: (request: FastifyRequest) => Promise<{ context: AuthContext; sessionId: string } | null>;
  /** A login by id without a token (lock-screen Approve, design 4.4 step 5). */
  sessionById: (sessionId: string) => Promise<{ ok: true; context: AuthContext } | { ok: false }>;
  /** The standard lifetimes an approval phone falls back to. */
  standard: { idleMinutes: number; maxHours: number };
  /** Mahir 1.8 (mahir-1.8-discount-popup-contract.md 7): an approver's password checked on the caller's screen; no session or token. */
  verifyApprover: (check: ApproverCheck, meta: RequestMeta) => Promise<VerifiedApprover>;
  /** Mahir 11.5: PATCH /api/users/:id inside another module's transaction (UserService.updateIn: same checks, locks and audit). */
  updateUserIn: UserService['updateIn'];
}

/**
 * Registers /api/auth/*, /api/users/* and /api/permissions* and returns the real AuthContext
 * provider. That provider is the one central place that enforces
 * must_change_password: for such a user it answers 403
 * PASSWORD_CHANGE_REQUIRED on every route that uses it (all Inventory and
 * user-management routes). Only /api/auth/me, change-password and logout
 * bypass it, through the ungated session resolver.
 */
export function registerIdentity(app: FastifyInstance, options: IdentityOptions): RegisteredIdentity {
  const clock = options.clock ?? (() => new Date());
  const auth = new AuthService(options.repository, options.config, clock, options.quickTestLogin ? new QuickTestSessions() : undefined);
  const users = new UserService(options.repository, options.config, clock);

  // One verification per request, however many times it is asked for.
  const resolved = new WeakMap<FastifyRequest, Promise<ResolvedSession | null>>();
  const resolveSession = (request: FastifyRequest): Promise<ResolvedSession | null> => {
    let pending = resolved.get(request);
    if (!pending) {
      pending = auth.resolveAccess(request.headers.authorization);
      resolved.set(request, pending);
    }
    return pending;
  };

  // ADR-0023 D-01 / 4.4: the STATION route guard, before any route is registered.
  const stationRefusals = new StationRefusalLog(
    event => options.repository.appendAudit(event),
    () => app.log.error('Could not write a STATION_ACCESS_REFUSED row'),
  );
  registerStationGuard(app, async request => {
    const session = await resolveSession(request);
    return session ? {
      userId: session.user.id, role: session.user.role, branchId: session.user.branch_id, sessionId: session.session.id,
      mustChangePassword: session.user.must_change_password,
    } : null;
  }, stationRefusals);

  const provider: AuthContextProvider = async request => {
    const session = await resolveSession(request);
    if (!session) return null;
    if (session.user.must_change_password) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password before continuing');
    }
    return session.context;
  };

  const streamAuth: StreamSessionAuth = {
    // Opening a stream is not activity: the token and session are checked without touching the session.
    open: async request => {
      const session = await auth.resolveStreamAccess(request.headers.authorization);
      if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Valid authorization context required');
      if (session.user.must_change_password) {
        throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password before continuing');
      }
      return { context: session.context, sessionId: session.session.id, expiresAt: session.accessExpiresAt };
    },
    recheck: async session => (session.sessionId ? auth.recheckSession(session.sessionId) : null),
  };

  const testLogin = options.quickTestLogin === 'owner' ? registerOwnerLoginRoutes(app, auth, options.config.cookieSecure) : undefined;
  registerAuthRoutes(app, auth, resolveSession, options.config.cookieSecure, testLogin);
  if (options.quickTestLogin === true) registerQuickLoginRoutes(app, auth, options.config.cookieSecure);
  registerUserRoutes(app, users, provider);
  registerPermissionRoutes(app, new PermissionService(options.repository, clock, {
    idleMinutes: options.config.sessionIdleMinutes, maxHours: options.config.sessionMaxHours,
  }), provider);
  const sessionOf = async (request: FastifyRequest) => {
    const session = await resolveSession(request);
    if (!session) return null;
    if (session.user.must_change_password) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password before continuing');
    return { context: session.context, sessionId: session.session.id };
  };
  const sessionById = async (sessionId: string) => {
    const found = await auth.resolveSessionById(sessionId);
    return found.ok ? { ok: true as const, context: found.context } : { ok: false as const };
  };
  return {
    provider, resolveSession, stationRefusals, streamAuth, sessionOf, sessionById,
    standard: { idleMinutes: options.config.sessionIdleMinutes, maxHours: options.config.sessionMaxHours },
    verifyApprover: (check, meta) => auth.verifyApprover(check, meta),
    updateUserIn: (...args) => users.updateIn(...args),
  };
}
