import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContext, AuthContextProvider } from '../../auth/context.js';
import { requirePermission } from '../../auth/context.js';
import type { ImportService } from '../application/import-service.js';

/** ADR-0017: files up to 5 MB, sent as JSON text; the JSON envelope gets 1 MB on top. Only these routes. */
export const IMPORT_BODY_LIMIT = 6 * 1024 * 1024;

/**
 * POST /api/admin/imports/preview and /commit (data.import, Owner only).
 * The permission is checked in onRequest, before the (large) body is read, so
 * other users cannot make the server parse a 6 MB body.
 */
export function registerImportRoutes(app: FastifyInstance, service: ImportService, authProvider: AuthContextProvider) {
  const contexts = new WeakMap<FastifyRequest, AuthContext>();
  const options = {
    bodyLimit: IMPORT_BODY_LIMIT,
    onRequest: async (request: FastifyRequest) => {
      contexts.set(request, requirePermission(await authProvider(request), 'data.import'));
    },
  };

  app.post('/api/admin/imports/preview', options, async request => service.preview(request.body, contexts.get(request)));

  app.post('/api/admin/imports/commit', options, async (request, reply) =>
    reply.code(201).send(await service.commit(request.body, contexts.get(request))));
}
