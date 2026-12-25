import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import type { IssuanceService } from '../application/issuance-service.js';
import { sendCsv } from './supplier-ledger-routes.js';

/**
 * Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 4.3 – 4.5). GET only, except the station-categories PUT;
 * permissions in the service. `:id` of station-stock-categories is the POS department id. GET /api/inventory/station-stock is on the STATION allowed list (station-guard.ts).
 */
export function registerIssuanceRoutes(app: FastifyInstance, service: IssuanceService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/reports/department-stock', async request => service.departmentStock(await authProvider(request), request.query));
  app.get('/api/inventory/reports/department-stock/export.csv', async (request, reply) =>
    sendCsv(reply, await service.departmentStockCsv(await authProvider(request), request.query)));
  app.get('/api/inventory/station-stock', async request => service.stationStock(await authProvider(request), request.query));
  app.get<{ Params: { id: string } }>('/api/inventory/station-stock-categories/:id', async request =>
    service.stationCategories(await authProvider(request), request.params.id));
  app.put<{ Params: { id: string } }>('/api/inventory/station-stock-categories/:id', async request =>
    service.saveStationCategories(await authProvider(request), request.params.id, request.body));
}
