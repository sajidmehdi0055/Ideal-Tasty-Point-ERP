import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import { sendPage, setSummaryHeader } from '../../inventory/api/paging-reply.js';
import type { PurchaserService } from '../application/purchaser-service.js';

type PoParams = { Params: { poId: string } };
type IdParams = { Params: { id: string } };

export const PURCHASE_SUMMARY_HEADER = 'x-purchaser-purchase-summary';

/** PUR-1 JSON routes (docs/engineering/pur-1-contract.md 8.3 – 8.14); normal JSON body limit. */
export function registerPurchaserRoutes(app: FastifyInstance, service: PurchaserService, authProvider: AuthContextProvider) {
  const auth = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));

  app.get('/api/purchaser/orders', async request => service.myOrders(await auth(request)));
  app.get<PoParams>('/api/purchaser/orders/:poId', async request => service.order(request.params.poId, await auth(request)));
  app.get('/api/purchaser/shops', async request => service.shops(request.query, await auth(request)));
  app.get('/api/purchaser/purchasers', async request => service.purchasers(await auth(request)));

  app.post('/api/purchaser/purchases', async (request, reply) => {
    const result = await service.create(request.body, request.headers['idempotency-key'], await auth(request));
    return reply.code(result.replay ? 200 : 201).send(result.purchase);
  });
  app.get('/api/purchaser/purchases', async (request, reply) => {
    const { rows, next_cursor: next, summary } = await service.list(request.query, await auth(request));
    if (summary) setSummaryHeader(reply, PURCHASE_SUMMARY_HEADER, summary);
    return sendPage(reply, { rows, next_cursor: next });
  });
  app.get<IdParams>('/api/purchaser/purchases/:id', async request => service.get(request.params.id, await auth(request)));
  app.put<IdParams>('/api/purchaser/purchases/:id', async request => service.save(request.params.id, request.body, await auth(request)));
  app.post<IdParams>('/api/purchaser/purchases/:id/submit', async request => service.submit(request.params.id, request.body, await auth(request)));
  app.post<IdParams>('/api/purchaser/purchases/:id/cancel', async request => service.cancel(request.params.id, request.body, await auth(request)));
  app.post<IdParams>('/api/purchaser/purchases/:id/link-receipt', async request =>
    service.linkReceipt(request.params.id, request.body, await auth(request)));
  app.get<PoParams>('/api/purchaser/purchase-orders/:poId', async request => service.poPurchases(request.params.poId, await auth(request)));
  app.get<PoParams>('/api/purchaser/purchase-orders/:poId/receivable', async request =>
    service.receivable(request.params.poId, await auth(request)));
}
