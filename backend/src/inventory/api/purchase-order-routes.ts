import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { PurchaseOrderService } from '../application/purchase-order-service.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';
import { PURCHASE_ORDER_SUMMARY_HEADER } from '../domain/purchase-order.js';

// ADR-0010: Owner/Manager only (existing pattern). No DELETE route: a PO is
// cancelled (no receipt yet) or closed (after receipts), never deleted.
export function registerPurchaseOrderRoutes(app: FastifyInstance, service: PurchaseOrderService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/purchase-orders', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context));
  });

  // ADR-0021: optional paging / filters; `summary=true` adds the count per
  // status as an X-Purchase-Order-Summary header (the screen's tiles).
  app.get('/api/inventory/purchase-orders', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    if (summary) setSummaryHeader(reply, PURCHASE_ORDER_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/purchase-orders/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.patch<{ Params: { id: string } }>('/api/inventory/purchase-orders/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.update(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/purchase-orders/:id/cancel', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.cancel(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/purchase-orders/:id/close', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.close(request.params.id, request.body, context);
  });

  // PUR-1 (pur-1-contract.md 9.1): po.assign; body { purchaser_id: uuid | null }.
  app.post<{ Params: { id: string } }>('/api/inventory/purchase-orders/:id/assign', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.assign(request.params.id, request.body, context);
  });
}
