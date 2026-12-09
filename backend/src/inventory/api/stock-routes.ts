import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { StockService } from '../application/stock-service.js';
import { sendPage } from './paging-reply.js';

export function registerStockRoutes(app: FastifyInstance, service: StockService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/stock/opening', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.createOpening(request.body, context));
  });

  // Movements are append-only: there is no PATCH/DELETE route. A wrong entry
  // is corrected by a new ADJUSTMENT with a reason (owner decision, ADR-0008).
  app.post('/api/inventory/stock/adjustments', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.createAdjustment(request.body, context));
  });

  app.get('/api/inventory/stock/balances', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.listBalances(request.query, context);
  });

  // ADR-0018 D-03: the path is the one the ADR names.
  app.get('/api/stock/negative-balances', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.listNegativeBalances(request.query, context);
  });

  // Paged (ADR-0021): one page in the body, X-Next-Cursor when more follow.
  app.get('/api/inventory/stock/movements', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.listMovements(request.query, context));
  });
}
