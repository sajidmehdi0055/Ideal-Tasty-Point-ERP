import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import type { PermissionService } from '../application/permission-service.js';
import { requestMeta } from '../../http/request-meta.js';

/** /api/permissions* and /api/users/:id/permissions — need users.manage (Owner only). */
export function registerPermissionRoutes(app: FastifyInstance, permissions: PermissionService, authProvider: AuthContextProvider) {
  app.get('/api/permissions', async request => permissions.matrix(await authProvider(request)));

  // Mahir 7.2: who can do what; rights change at any time, so the answer is never kept.
  app.get('/api/permissions/who', async (request, reply) => {
    const answer = await permissions.who(await authProvider(request));
    return reply.header('cache-control', 'no-store').send(answer);
  });

  app.post('/api/permissions/roles', async (request, reply) => {
    const context = await authProvider(request);
    return reply.code(201).send(await permissions.createRole(context, request.body, requestMeta(request)));
  });

  // Writes nothing: what a save would change, per person of the role.
  app.post<{ Params: { role: string } }>('/api/permissions/roles/:role/preview', async request =>
    permissions.previewRole(await authProvider(request), request.params.role, request.body));

  app.put<{ Params: { role: string } }>('/api/permissions/roles/:role', async request => {
    const context = await authProvider(request);
    return permissions.setRole(context, request.params.role, request.body, requestMeta(request));
  });

  app.get<{ Params: { id: string } }>('/api/users/:id/permissions', async request => {
    return permissions.userPermissions(await authProvider(request), request.params.id);
  });

  app.put<{ Params: { id: string } }>('/api/users/:id/permissions', async request => {
    const context = await authProvider(request);
    return permissions.setUserOverrides(context, request.params.id, request.body, requestMeta(request));
  });
}
