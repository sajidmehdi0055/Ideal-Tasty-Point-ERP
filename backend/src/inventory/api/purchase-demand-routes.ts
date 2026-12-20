import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { PurchaseDemandService } from '../application/purchase-demand-service.js';
import { PURCHASE_DEMAND_SUMMARY_HEADER } from '../domain/purchase-demand.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';

/**
 * Mahir 4.3 (mahir-4.3-purchase-demand-return-contract.md 5.1): purchase demands. No PATCH / DELETE: a demand is
 * never edited or deleted (cancel, reject a line, or make a PO from it through POST /api/inventory/purchase-orders).
 */
export function registerPurchaseDemandRoutes(app: FastifyInstance, service: PurchaseDemandService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/purchase-demands', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context, request.headers['idempotency-key']));
  });

  // Always with X-Purchase-Demand-Summary (open and partly ordered counts).
  app.get('/api/inventory/purchase-demands', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    setSummaryHeader(reply, PURCHASE_DEMAND_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  // O-1 (PKQ-146, confirmed by the owner): levels of the items on the demand form.
  app.get('/api/inventory/purchase-demands/item-levels', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.itemLevels(request.query, context);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/purchase-demands/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/purchase-demands/:id/cancel', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.cancel(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string; lineId: string } }>('/api/inventory/purchase-demands/:id/lines/:lineId/reject', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.reject(request.params.id, request.params.lineId, request.body, context);
  });
}
