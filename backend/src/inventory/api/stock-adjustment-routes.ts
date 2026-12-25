import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { StockAdjustmentService } from '../application/stock-adjustment-service.js';
import { sendPage } from './paging-reply.js';

/**
 * Mahir 4.6 stock adjustment (docs/engineering/mahir-4.6-adjustment-contract.md 5). No PATCH or DELETE on a
 * document: it is decided once and never edited, reversed or deleted. The fixed paths are registered before `/:id`.
 * A write answers 201 (a replay of the same Idempotency-Key 200 with `idempotent-replay: true`).
 */
export function registerStockAdjustmentRoutes(app: FastifyInstance, service: StockAdjustmentService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/stock-adjustments/reasons', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.listReasons(request.query, context);
  });

  app.post('/api/inventory/stock-adjustments/reasons', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.createReason(request.body, context));
  });

  app.patch<{ Params: { id: string } }>('/api/inventory/stock-adjustments/reasons/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.updateReason(request.params.id, request.body, context);
  });

  app.get('/api/inventory/stock-adjustments', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.list(request.query, context));
  });

  app.get('/api/inventory/stock-adjustments/lines', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.listLines(request.query, context));
  });

  app.get('/api/inventory/stock-adjustments/summary', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.summary(request.query, context);
  });

  app.get('/api/inventory/stock-adjustments/export.csv', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const csv = await service.exportCsv(request.query, context);
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/stock-adjustments/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.post('/api/inventory/stock-adjustments', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.create(request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(replay ? 200 : 201).send(row);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/stock-adjustments/:id/approve', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.approve(request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(200).send(row);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/stock-adjustments/:id/reject', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { row, replay } = await service.reject(request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(200).send(row);
  });
}
