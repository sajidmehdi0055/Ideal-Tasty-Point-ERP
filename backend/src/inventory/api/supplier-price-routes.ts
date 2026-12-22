import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { SupplierPriceService } from '../application/supplier-price-service.js';
import { sendCsv } from './supplier-ledger-routes.js';

/**
 * Mahir 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 4): the price list. No PATCH / DELETE: a change or
 * a stop is a new version from a date, the old ones stay.
 */
export function registerSupplierPriceRoutes(app: FastifyInstance, service: SupplierPriceService, authProvider: AuthContextProvider): void {
  const caller = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));

  app.get('/api/inventory/supplier-prices', async request => service.list(request.query, await caller(request)));
  app.get('/api/inventory/supplier-prices/export.csv', async (request, reply) => sendCsv(reply, await service.exportCsv(request.query, await caller(request))));
  app.get('/api/inventory/supplier-prices/history', async request => service.history(request.query, await caller(request)));
  app.get('/api/inventory/supplier-prices/in-force', async request => service.inForce(request.query, await caller(request)));
  app.post('/api/inventory/supplier-prices', async (request, reply) =>
    reply.code(201).send(await service.save(request.body, await caller(request), request.headers['idempotency-key'])));
}
