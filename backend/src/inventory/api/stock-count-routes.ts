import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { StockCountService } from '../application/stock-count-service.js';

/** ADR-0019 D-04 stock count (design 3.5). No edit or delete route; history is kept. */
export function registerStockCountRoutes(app: FastifyInstance, service: StockCountService, authProvider: AuthContextProvider) {
  const auth = async (request: Parameters<AuthContextProvider>[0]) => requireAuthenticated(await authProvider(request));

  app.post('/api/inventory/counts', async (request, reply) => reply.code(201).send(await service.start(request.body, await auth(request))));
  app.get('/api/inventory/counts', async request => service.list(request.query, await auth(request)));
  // Static path: registered next to /counts/:id; Fastify prefers the static route.
  app.get('/api/inventory/counts/pending-transfers', async request => service.pendingTransfersIn(request.query, await auth(request)));
  app.get<{ Params: { id: string } }>('/api/inventory/counts/:id', async request => service.get(request.params.id, await auth(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/counts/:id/lines',
    async request => service.addLines(request.params.id, request.body, await auth(request)));
  app.put<{ Params: { id: string } }>('/api/inventory/counts/:id/entries',
    async request => service.saveEntries(request.params.id, request.body, await auth(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/counts/:id/submit',
    async request => service.submit(request.params.id, request.body, await auth(request)));
  app.get<{ Params: { id: string; lineId: string } }>('/api/inventory/counts/:id/lines/:lineId/movements',
    async request => service.movementsSince(request.params.id, request.params.lineId, await auth(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/counts/:id/send-back',
    async request => service.sendBack(request.params.id, request.body, await auth(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/counts/:id/finalise',
    async request => service.finalise(request.params.id, request.body, await auth(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/counts/:id/cancel',
    async request => service.cancel(request.params.id, request.body, await auth(request)));
}
