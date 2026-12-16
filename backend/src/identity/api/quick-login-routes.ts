import type { FastifyInstance } from 'fastify';
import type { AuthService } from '../application/auth-service.js';
import { refreshCookie } from './cookies.js';
import { requestMeta } from './auth-routes.js';

export const QUICK_LOGIN_USERS_PATH = '/api/auth/quick-login/users';
export const QUICK_LOGIN_PATH = '/api/auth/quick-login';

/**
 * TEST COPY ONLY (identity/quick-login.ts). Registered only when quick login
 * passed every start-up guard; otherwise these paths do not exist (404).
 * GET lists the active users for the buttons; POST { user_id } signs in as
 * that user and answers exactly like POST /api/auth/login (body and cookie).
 */
export function registerQuickLoginRoutes(app: FastifyInstance, auth: AuthService, cookieSecure: boolean) {
  app.get(QUICK_LOGIN_USERS_PATH, async () => ({ users: await auth.quickLoginUsers() }));

  app.post(QUICK_LOGIN_PATH, async (request, reply) => {
    const issued = await auth.quickLogin(request.body, requestMeta(request));
    return reply.header('set-cookie', refreshCookie(issued.refreshToken, issued.refreshMaxAgeSeconds, cookieSecure)).send(issued.result);
  });
}
