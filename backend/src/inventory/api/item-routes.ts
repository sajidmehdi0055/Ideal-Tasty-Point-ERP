import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { ItemService } from '../application/item-service.js';
import { ITEM_VALUE_SUMMARY_HEADER } from '../domain/item-levels.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';

export const ITEM_LIST_TRUNCATED_HEADER = 'x-result-truncated';

export function registerItemRoutes(app: FastifyInstance, service: ItemService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/items', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context));
  });

  app.patch<{ Params: { id: string } }>('/api/inventory/items/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.update(request.params.id, request.body, context);
  });

  // The body stays a plain JSON array of Item; when more items matched than
  // `limit`, only the first `limit` are sent and this header says so.
  // Mahir 4.1 (5.2): `levels=true` adds levels; for cost viewers X-Item-Value-Summary (D-13).
  app.get('/api/inventory/items', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const result = await service.list(request.query, context);
    if (result.truncated) reply.header(ITEM_LIST_TRUNCATED_HEADER, 'true');
    if (result.summary) setSummaryHeader(reply, ITEM_VALUE_SUMMARY_HEADER, result.summary);
    return result.items;
  });

  app.get<{ Params: { id: string } }>('/api/inventory/items/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context, request.query);
  });

  // Mahir 4.1 (5.3): the average cost history, newest first (X-Next-Cursor).
  app.get<{ Params: { id: string } }>('/api/inventory/items/:id/cost-history', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.costHistory(request.params.id, request.query, context));
  });
}
