import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { ProductionService } from '../application/production-service.js';
import { sendPage } from './paging-reply.js';

/**
 * PRD-0 batches (docs/engineering/rcp-1-prd-0-contract.md 8.8). No PATCH or
 * DELETE: a batch is corrected only by a linked reversal (3.17, 3.22).
 */
export function registerProductionRoutes(app: FastifyInstance, service: ProductionService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/batches', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.record(request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(row);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/batches/:id/reverse', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.reverse(request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(row);
  });

  app.get('/api/inventory/batches', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.list(request.query, context));
  });

  app.get<{ Params: { id: string } }>('/api/inventory/batches/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.get('/api/inventory/batch-items', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.items(request.query, context);
  });
}
