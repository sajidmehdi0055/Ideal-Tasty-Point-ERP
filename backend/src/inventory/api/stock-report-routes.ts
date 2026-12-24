import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import type { StockReportService } from '../application/stock-report-service.js';
import { sendPage } from './paging-reply.js';

const BASE = '/api/inventory/reports';

function sendCsv(reply: FastifyReply, csv: { filename: string; body: string }) {
  return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);
}

/** Mahir 6.1 (docs/engineering/mahir-6.1-stock-value-contract.md 2): GET only; permissions in the service. */
export function registerStockReportRoutes(app: FastifyInstance, service: StockReportService, authProvider: AuthContextProvider) {
  app.get(`${BASE}/stock-value`, async request => service.stockValue(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/stock-value/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.stockValueCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/stock-report`, async request => service.stockReport(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/stock-report/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.stockReportCsv(requireAuthenticated(await authProvider(request)), request.query)));
  // Mahir 6.4 (docs/engineering/mahir-6.4-ingredient-usage-contract.md 3).
  app.get(`${BASE}/ingredient-usage`, async request => service.ingredientUsage(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/ingredient-usage/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.ingredientUsageCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/ingredient-where-used`, async request => service.ingredientWhereUsed(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/ingredient-where-used/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.ingredientWhereUsedCsv(requireAuthenticated(await authProvider(request)), request.query)));
  // Mahir 6.3 (docs/engineering/mahir-6.3-daily-movement-contract.md 4).
  app.get(`${BASE}/daily-movement`, async request => service.dailyMovement(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/daily-movement/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.dailyMovementCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/day-movement`, async request => service.dayMovement(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/day-movement/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.dayMovementCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/cost-history`, async (request, reply) =>
    sendPage(reply, await service.costHistory(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/cost-history/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.costHistoryCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/cost-history/users`, async request => service.costHistoryUsers(requireAuthenticated(await authProvider(request)), request.query));
}
