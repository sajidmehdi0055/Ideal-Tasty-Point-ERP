import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { ProductionService } from '../application/production-service.js';
import { sendPage } from './paging-reply.js';

/**
 * Production (docs/engineering/mahir-5.4-production-contract.md 4), replacing PRD-0's batch routes (8.8). No
 * DELETE: a draft is cancelled, a finalized production is corrected only by a linked reversal (3.17, 3.22).
 */
export function registerProductionRoutes(app: FastifyInstance, service: ProductionService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/productions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.list(request.query, context));
  });

  app.get<{ Params: { id: string } }>('/api/inventory/productions/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.get('/api/inventory/production-items', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.items(request.query, context);
  });

  app.get('/api/inventory/production-plan', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.plan(request.query, context);
  });

  app.post('/api/inventory/productions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.create(request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(row);
  });

  app.put<{ Params: { id: string } }>('/api/inventory/productions/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.edit(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/productions/:id/finalize', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.finalize(request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(200).send(row);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/productions/:id/cancel', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.cancel(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/productions/:id/reverse', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.reverse(request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(row);
  });
}
