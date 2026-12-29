import type { FastifyInstance } from 'fastify';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import { sendCsv } from '../../http/send-csv.js';
import type { VarianceService } from '../application/variance-service.js';

const BASE = '/api/inventory/reports';

/** Mahir 6.6 (docs/engineering/mahir-6.6-daily-variance-contract.md 4): GET only; permissions in the service. */
export function registerVarianceRoutes(app: FastifyInstance, service: VarianceService, authProvider: AuthContextProvider) {
  app.get(`${BASE}/daily-variance`, async request => service.daily(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/daily-variance/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.dailyCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(`${BASE}/item-variance`, async request => service.item(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${BASE}/item-variance/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.itemCsv(requireAuthenticated(await authProvider(request)), request.query)));
}
