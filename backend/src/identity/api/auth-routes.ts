import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../errors.js';
import { requestMeta } from '../../http/request-meta.js';
import type { AuthService, IssuedSession, ResolvedSession } from '../application/auth-service.js';
import { toCurrentUser } from '../domain/user.js';
import { clearRefreshCookie, parseCookies, REFRESH_COOKIE, refreshCookie } from './cookies.js';
import type { TestLogin } from './quick-login-routes.js';

export type SessionResolver = (request: FastifyRequest) => Promise<ResolvedSession | null>;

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
export function registerAuthRoutes(app: FastifyInstance, auth: AuthService, resolveSession: SessionResolver, cookieSecure: boolean, testLogin?: TestLogin) {
  /** The refresh cookie and the body of a sign-in; on a test server also whether its login buttons are open in this browser. */
  const answer = async (request: FastifyRequest, reply: FastifyReply, issued: IssuedSession, options: { passwordGiven?: boolean; extra?: object } = {}) => {
    const cookie = refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure);
    const test = await testLogin?.after(request, issued, options.passwordGiven === true);
    return reply.header('set-cookie', test?.cookie ? [cookie, test.cookie] : cookie)
      .send({ ...issued.result, ...options.extra, ...(test?.open ? { test_login: true } : {}) });
  };

  app.post('/api/auth/login', async (request, reply) => {
    const issued = await auth.login(request.body, requestMeta(request));
    return answer(request, reply, issued, { passwordGiven: true });
  });

  app.post('/api/auth/refresh', async (request, reply) => {
    const issued = await auth.refresh(refreshTokenOf(request), requestMeta(request));
    if (!issued) {
      return reply.code(401).header('set-cookie', clearRefreshCookie(cookieSecure))
        .send({ error: 'SESSION_EXPIRED', message: 'Session expired; please sign in again' });
    }
    return answer(request, reply, issued);
  });

  app.post('/api/auth/logout', async (request, reply) => {
    await auth.logout(refreshTokenOf(request), await resolveSession(request), requestMeta(request));
    const closed = testLogin?.afterLogout(request);
    return reply.code(204).header('set-cookie', closed ? [clearRefreshCookie(cookieSecure), closed] : clearRefreshCookie(cookieSecure)).send();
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
    return answer(request, reply, issued, { extra: { session_class: issued.sessionClass } });
  });

  app.post('/api/auth/change-password', async (request, reply) => {
    const resolved = await resolveSession(request);
    if (!resolved) throw unauthenticated();
    const issued = await auth.changePassword(resolved, request.body, requestMeta(request));
    return answer(request, reply, issued, { passwordGiven: true });
  });
}
