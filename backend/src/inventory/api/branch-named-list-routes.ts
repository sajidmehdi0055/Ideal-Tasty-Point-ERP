import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { BranchNamedListService } from '../application/branch-named-list-service.js';

/**
 * A branch named list at `path` (contract 3.1): GET (list), POST (create), PATCH /:id (rename, switch off / on).
 * Never deleted. Item categories (4.1) at /api/inventory/item-categories, recipe groups (5.2) at /api/inventory/recipe-groups.
 */
export function registerBranchNamedListRoutes<Entry>(
  app: FastifyInstance, path: string, service: BranchNamedListService<Entry>, authProvider: AuthContextProvider,
) {
  app.get(path, async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.list(request.query, context);
  });

  app.post(path, async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context));
  });

  app.patch<{ Params: { id: string } }>(`${path}/:id`, async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.update(request.params.id, request.body, context);
  });
}
