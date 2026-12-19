import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthService } from '../application/auth-service.js';
import { refreshCookie } from './cookies.js';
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
