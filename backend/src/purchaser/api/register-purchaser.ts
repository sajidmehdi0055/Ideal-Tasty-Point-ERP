import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { PurchaserService } from '../application/purchaser-service.js';

type PoParams = { Params: { poId: string } };

/** PUR-1 JSON routes (docs/engineering/pur-1-contract.md 8.3 – 8.14); normal JSON body limit. */
export function registerPurchaserRoutes(app: FastifyInstance, service: PurchaserService, authProvider: AuthContextProvider) {
  const auth = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));

  app.get('/api/purchaser/orders', async request => service.myOrders(await auth(request)));
  app.get<PoParams>('/api/purchaser/orders/:poId', async request => service.order(request.params.poId, await auth(request)));
  app.get('/api/purchaser/shops', async request => service.shops(request.query, await auth(request)));
  app.get('/api/purchaser/purchasers', async request => service.purchasers(await auth(request)));
}
