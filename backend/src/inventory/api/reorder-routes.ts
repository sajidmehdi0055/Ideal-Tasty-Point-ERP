import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { ItemService } from '../application/item-service.js';

/** Mahir 4.1 (contract 5.4): items to order again (status OUT / LOW / REORDER), one answer, no paging. */
export function registerReorderRoutes(app: FastifyInstance, service: ItemService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/reorder-list', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.reorderList(request.query, context);
  });
}
