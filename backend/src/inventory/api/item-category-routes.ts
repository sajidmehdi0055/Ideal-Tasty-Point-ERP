import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { ItemCategoryService } from '../application/item-category-service.js';

/** Mahir 4.1 (contract 5.1): item categories of the caller's branch; never deleted (switched off). */
export function registerItemCategoryRoutes(app: FastifyInstance, service: ItemCategoryService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/item-categories', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.list(request.query, context);
  });

  app.post('/api/inventory/item-categories', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context));
  });

  app.patch<{ Params: { id: string } }>('/api/inventory/item-categories/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.update(request.params.id, request.body, context);
  });
}
