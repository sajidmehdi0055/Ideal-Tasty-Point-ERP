import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { WastageService } from '../application/wastage-service.js';
import { sendPage } from './paging-reply.js';

/**
 * Mahir 5.5 wastage (docs/engineering/mahir-5.5-wastage-contract.md 4). No PATCH or DELETE: an entry is decided
 * once and never edited, reversed or deleted (D-10). The fixed paths are registered before `/:id`.
 */
export function registerWastageRoutes(app: FastifyInstance, service: WastageService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/wastage', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.list(request.query, context));
  });

  app.get('/api/inventory/wastage/summary', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.summary(request.query, context);
  });

  app.get('/api/inventory/wastage/export.csv', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const csv = await service.exportCsv(request.query, context);
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);
  });

  app.get('/api/inventory/wastage/preview', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.preview(request.query, context);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/wastage/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.post('/api/inventory/wastage', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.create(request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(row);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/wastage/:id/decision', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.decide(request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(200).send(row);
  });
}
