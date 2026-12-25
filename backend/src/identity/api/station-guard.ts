import type { FastifyInstance, FastifyRequest } from 'fastify';
import { OncePerWindow } from '../../http/session-rate-limit.js';
import type { AuditEvent } from '../application/identity-repository.js';

/**
 * The department-screen route guard (ADR-0023 D-01; pos-2-contract.md 4.4,
 * rewritten after security review M-1). Deny by default for the STATION role
 * only: every other caller passes at once, untouched.
 */

/** The caller as the guard needs it (from Identity's ungated, memoised session resolver). */
export interface GuardSession {
  userId: string;
  role: string;
  branchId: string;
  sessionId: string;
  mustChangePassword: boolean;
}

/** Never throws in practice; a rejection (database down) lets the request through to fail as it would without the guard. */
export type GuardResolver = (request: FastifyRequest) => Promise<GuardSession | null>;

export type RefusalReason = 'ROUTE_NOT_ALLOWED' | 'MUST_CHANGE_PASSWORD' | 'OTHER_DEPARTMENT';

/** Who was refused: enough to write the security-log row. */
export interface RefusedCaller { userId: string; branchId: string; sessionId: string }

/** Exempt: they need no access, and logout must always work (step 6). */
const EXEMPT = new Set(['POST /api/auth/login', 'POST /api/auth/quick-login', 'POST /api/auth/refresh', 'POST /api/auth/logout']);
/** A must-change STATION may call only these (step 7; the regression of M-1). */
const MUST_CHANGE_ALLOWED = new Set(['GET /api/auth/me', 'POST /api/auth/change-password']);
/**
 * Allowed for a STATION that need not change its password (the table of 4.4).
 * The stream is never resolved by the guard (step 2). New routes are refused
 * unless added here.
 */
export const STATION_ALLOWED_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/auth/me',
  'GET /api/notifications/stream',
  'GET /api/kds/board',
  'GET /api/kds/tickets/:id',
  'POST /api/kds/tickets/:id/ready',
  'POST /api/kds/tickets/:id/recall',
  // POS-5 (pos-5-contract.md 16 item 2, Security review MINOR-2): "Seen" on a cancel, "Use spare".
  'POST /api/kds/tickets/:id/ack-cancel',
  'POST /api/kds/spares/:id/use',
  // Mahir 4.5 (mahir-4.5-issuance-contract.md 4.4): "Mera stock", the station's own location only (403 STATION_ONLY otherwise).
  'GET /api/inventory/station-stock',
]);
const STREAM = 'GET /api/notifications/stream';

/**
 * STATION_ACCESS_REFUSED rows, at most one per (session, method, route) per
 * minute with `refused_count` (security review MINOR 6). Written outside any
 * business transaction; a failure to write is logged and never changes the
 * answer. Never the query string, body or token.
 */
export class StationRefusalLog {
  private readonly windows: OncePerWindow;

  constructor(
    private readonly append: (event: AuditEvent) => Promise<void>,
    private readonly onError: (error: unknown) => void,
    now: () => number = Date.now,
  ) {
    this.windows = new OncePerWindow(60_000, now);
  }

  /** Records one refusal (rate-limited); resolves when the row (if any) is written or its failure logged. */
  async refuse(caller: RefusedCaller, method: string, route: string, reason: RefusalReason, ip: string | null = null): Promise<void> {
    const count = this.windows.take(`${caller.sessionId} ${method} ${route}`);
    if (count === null) return;
    try {
      await this.append({
        event_type: 'STATION_ACCESS_REFUSED', actor: { userId: caller.userId, role: 'STATION', branchId: caller.branchId },
        target_user_id: caller.userId, ip,
        details: { method, route, session_id: caller.sessionId, reason, refused_count: count },
      });
    } catch (error) {
      this.onError(error);
    }
  }
}

function refuse(code: 'STATION_NOT_ALLOWED' | 'PASSWORD_CHANGE_REQUIRED') {
  return code === 'STATION_NOT_ALLOWED'
    ? { error: code, message: 'A department screen cannot do this' }
    : { error: code, message: 'Change your password before continuing' };
}

/**
 * One root `onRequest` hook, registered before any route (before body
 * parsing: a refused request's body is never read). The algorithm of 4.4.
 */
export function registerStationGuard(app: FastifyInstance, resolve: GuardResolver, log: StationRefusalLog): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!request.headers.authorization) return;
    const route = request.routeOptions.url;
    const key = route === undefined ? undefined : `${request.method} ${route}`;
    if (key === STREAM) return;
    let session: GuardSession | null;
    try {
      session = await resolve(request);
    } catch {
      return;
    }
    if (!session || session.role !== 'STATION') return;
    if (key !== undefined && EXEMPT.has(key)) return;
    const ip = request.ip ? request.ip.slice(0, 100) : null;
    const caller = { userId: session.userId, branchId: session.branchId, sessionId: session.sessionId };
    // The pattern, never the raw URL or query string; an unmatched route is refused like any other.
    const loggedRoute = route ?? '(no route)';
    if (session.mustChangePassword) {
      if (key !== undefined && MUST_CHANGE_ALLOWED.has(key)) return;
      await log.refuse(caller, request.method, loggedRoute, 'MUST_CHANGE_PASSWORD', ip);
      return reply.code(403).send(refuse('PASSWORD_CHANGE_REQUIRED'));
    }
    if (key !== undefined && STATION_ALLOWED_ROUTES.has(key)) return;
    await log.refuse(caller, request.method, loggedRoute, 'ROUTE_NOT_ALLOWED', ip);
    return reply.code(403).send(refuse('STATION_NOT_ALLOWED'));
  });
}
