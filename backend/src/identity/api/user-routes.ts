import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import type { UserService } from '../application/user-service.js';
import { requestMeta } from '../../http/request-meta.js';

/** /api/users/* — Owner only; the gated provider answers 403 PASSWORD_CHANGE_REQUIRED first when needed. */
export function registerUserRoutes(app: FastifyInstance, users: UserService, authProvider: AuthContextProvider) {
  app.get('/api/users', async request => users.list(await authProvider(request)));

  app.post('/api/users', async (request, reply) => {
    const context = await authProvider(request);
    return reply.code(201).send(await users.create(context, request.body, requestMeta(request)));
  });

  app.patch<{ Params: { id: string } }>('/api/users/:id', async request => {
    const context = await authProvider(request);
    return users.update(context, request.params.id, request.body, requestMeta(request));
  });

  app.post<{ Params: { id: string } }>('/api/users/:id/reset-password', async request => {
    const context = await authProvider(request);
    return users.resetPassword(context, request.params.id, request.body, requestMeta(request));
  });

  // Mahir 7.3: the logins of all users (a fixed path, so it is matched before /api/users/:id). Never kept: it changes at any time.
  app.get('/api/users/sessions', async (request, reply) => {
    const answer = await users.listAllSessions(await authProvider(request));
    return reply.header('cache-control', 'no-store').send(answer);
  });

  // Devices and logins (P1 notifications design 4.5): list, and end one device's login.
  app.get<{ Params: { id: string } }>('/api/users/:id/sessions', async request => users.listSessions(await authProvider(request), request.params.id));

  app.post<{ Params: { id: string; sessionId: string } }>('/api/users/:id/sessions/:sessionId/revoke', async (request, reply) => {
    const context = await authProvider(request);
    await users.revokeSession(context, request.params.id, request.params.sessionId, requestMeta(request));
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>('/api/users/:id/revoke-sessions', async (request, reply) => {
    const context = await authProvider(request);
    await users.revokeSessions(context, request.params.id, requestMeta(request));
    return reply.code(204).send();
  });
}
