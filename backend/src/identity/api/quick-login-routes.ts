import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService, IssuedSession } from '../application/auth-service.js';
import { parseCookies, REFRESH_COOKIE, refreshCookie, TEST_UNLOCK_COOKIE, testUnlockCookie } from './cookies.js';
import { TEST_UNLOCK_SECONDS } from '../test-unlock.js';
import { requestMeta } from '../../http/request-meta.js';

export const QUICK_LOGIN_USERS_PATH = '/api/auth/quick-login/users';
export const QUICK_LOGIN_PATH = '/api/auth/quick-login';

/**
 * TEST COPY ONLY (identity/quick-login.ts). Registered only when quick login
 * passed every start-up guard; otherwise these paths do not exist (404).
 * GET lists the active users for the buttons; POST { user_id } signs in as
 * that user and answers exactly like POST /api/auth/login (body and cookie).
 */
/**
 * Only a request addressed to the loopback name itself (Host 127.0.0.1, [::1] or
 * localhost, any port). Blocks DNS rebinding: another web site open in the same
 * browser that points its own name at 127.0.0.1 sends its own name as Host.
 */
const LOOPBACK_HOST = /^(127\.0\.0\.1|\[::1\]|localhost)(:\d{1,5})?$/i;
export function isLoopbackHostHeader(host: string | undefined): boolean {
  return typeof host === 'string' && LOOPBACK_HOST.test(host);
}

export function registerQuickLoginRoutes(app: FastifyInstance, auth: AuthService, cookieSecure: boolean) {
  const loopbackOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!isLoopbackHostHeader(request.headers.host)) {
      return reply.code(403).send({ error: { code: 'QUICK_LOGIN_HOST_REFUSED', message: 'Quick login answers only at http://127.0.0.1 or http://localhost.' } });
    }
  };
  app.get(QUICK_LOGIN_USERS_PATH, { onRequest: loopbackOnly }, async () => ({ users: await auth.quickLoginUsers() }));

  app.post(QUICK_LOGIN_PATH, { onRequest: loopbackOnly }, async (request, reply) => {
    const issued = await auth.quickLogin(request.body, requestMeta(request));
    return reply.header('set-cookie', refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure)).send(issued.result);
  });
}

/** TEST SERVER ONLY: what the ordinary sign-in routes add while TEST_OWNER_LOGIN is on. */
export interface TestLogin {
  /** After a sign-in: are the buttons open in this browser, and the cookie that opens them (an Owner gave his password). */
  after(request: FastifyRequest, issued: IssuedSession, passwordGiven: boolean): Promise<{ open: boolean; cookie?: string }>;
  /** "Log out" closes the buttons in this browser too; "change login" (?switch=1) keeps them. */
  afterLogout(request: FastifyRequest): string | undefined;
}

/**
 * TEST SERVER ONLY (TEST_OWNER_LOGIN, resolveOwnerLogin): the same two routes for a server on the internet. They
 * answer only a browser that holds an Owner's test unlock (HttpOnly, SameSite=Strict); to anybody else they do not exist.
 */
export function registerOwnerLoginRoutes(app: FastifyInstance, auth: AuthService, cookieSecure: boolean): TestLogin {
  const unlockedBy = (request: FastifyRequest) => auth.testUnlockedBy(parseCookies(request.headers.cookie).get(TEST_UNLOCK_COOKIE));

  app.get(QUICK_LOGIN_USERS_PATH, async (request, reply) => {
    if (!await unlockedBy(request)) return reply.callNotFound();
    return { users: await auth.quickLoginUsers() };
  });

  app.post(QUICK_LOGIN_PATH, async (request, reply) => {
    const owner = await unlockedBy(request);
    if (!owner) return reply.callNotFound();
    const issued = await auth.quickLogin(request.body, requestMeta(request), owner);
    // The login this browser had until now would stay open behind the new one.
    await auth.logout(parseCookies(request.headers.cookie).get(REFRESH_COOKIE), null, requestMeta(request));
    return reply.header('set-cookie', refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure))
      .send({ ...issued.result, test_login: true });
  });

  return {
    after: async (request, issued, passwordGiven) => {
      const token = passwordGiven ? await auth.newTestUnlock(issued.result.user.id) : null;
      if (token) return { open: true, cookie: testUnlockCookie(token, TEST_UNLOCK_SECONDS, cookieSecure) };
      return { open: await unlockedBy(request) !== null };
    },
    afterLogout: request => (request.query as { switch?: string }).switch === '1' ? undefined : testUnlockCookie('', 0, cookieSecure),
  };
}
