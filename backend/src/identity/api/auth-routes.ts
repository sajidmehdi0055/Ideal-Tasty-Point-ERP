import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../errors.js';
import type { AuthService, RequestMeta, ResolvedSession } from '../application/auth-service.js';
import { toCurrentUser } from '../domain/user.js';
import { clearRefreshCookie, parseCookies, REFRESH_COOKIE, refreshCookie } from './cookies.js';

export type SessionResolver = (request: FastifyRequest) => Promise<ResolvedSession | null>;

export function requestMeta(request: FastifyRequest): RequestMeta {
  const userAgent = request.headers['user-agent'];
  return {
    ip: request.ip ? request.ip.slice(0, 100) : null,
    userAgent: typeof userAgent === 'string' && userAgent.length > 0 ? userAgent.slice(0, 300) : null,
  };
}

function refreshTokenOf(request: FastifyRequest): string | undefined {
  return parseCookies(request.headers.cookie).get(REFRESH_COOKIE);
}

function unauthenticated(): AppError {
  return new AppError(401, 'UNAUTHENTICATED', 'Valid authorization context required');
}

/**
 * /api/auth/* (identity-1a-contract.md). me, change-password and logout
 * use the ungated resolver, so they keep working while must_change_password
 * is true.
 */
export function registerAuthRoutes(app: FastifyInstance, auth: AuthService, resolveSession: SessionResolver, cookieSecure: boolean) {
  app.post('/api/auth/login', async (request, reply) => {
    const issued = await auth.login(request.body, requestMeta(request));
    return reply.header('set-cookie', refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure)).send(issued.result);
  });

  app.post('/api/auth/refresh', async (request, reply) => {
    const issued = await auth.refresh(refreshTokenOf(request), requestMeta(request));
    if (!issued) {
      return reply.code(401).header('set-cookie', clearRefreshCookie(cookieSecure))
        .send({ error: 'SESSION_EXPIRED', message: 'Session expired; please sign in again' });
    }
    return reply.header('set-cookie', refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure)).send(issued.result);
  });

  app.post('/api/auth/logout', async (request, reply) => {
    await auth.logout(refreshTokenOf(request), await resolveSession(request), requestMeta(request));
    return reply.code(204).header('set-cookie', clearRefreshCookie(cookieSecure)).send();
  });

  app.get('/api/auth/me', async request => {
    const resolved = await resolveSession(request);
    if (!resolved) throw unauthenticated();
    return toCurrentUser(resolved.user, resolved.permissions);
  });

  // ADR-0014 update (approval phones, design 4.5): the access token AND this session's refresh cookie.
  app.post('/api/auth/session/approval-phone', async (request, reply) => {
    const resolved = await resolveSession(request);
    if (!resolved) throw unauthenticated();
    if (resolved.user.must_change_password) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password first');
    const issued = await auth.approvalPhone(resolved, refreshTokenOf(request), requestMeta(request));
    return reply.header('set-cookie', refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure))
      .send({ ...issued.result, session_class: issued.sessionClass });
  });

  app.post('/api/auth/change-password', async (request, reply) => {
    const resolved = await resolveSession(request);
    if (!resolved) throw unauthenticated();
    const issued = await auth.changePassword(resolved, request.body, requestMeta(request));
    return reply.header('set-cookie', refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure)).send(issued.result);
  });
}
