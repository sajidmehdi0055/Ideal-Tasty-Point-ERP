import type { FastifyInstance } from 'fastify';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import { sendCsv } from '../../http/send-csv.js';
import type { LowStockService } from '../application/low-stock-service.js';

const BASE = '/api/inventory/reports';

/** Mahir 6.9 (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 5): GET only; permissions in the service. */
export function registerLowStockRoutes(app: FastifyInstance, service: LowStockService, authProvider: AuthContextProvider) {
  app.get(`${BASE}/low-stock`, async request => service.lowStock(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/low-stock/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.lowStockCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/purchase-demand-sheet`, async request => service.demandSheet(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/purchase-demand-sheet/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.demandSheetCsv(requireAuthenticated(await authProvider(request)), request.query)));
}
