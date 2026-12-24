import type { FastifyInstance } from 'fastify';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import { sendCsv } from '../../http/send-csv.js';
import type { FoodCostService } from '../application/food-cost-service.js';

const REPORT = '/api/inventory/reports/food-cost';
const TARGETS = '/api/inventory/food-cost/targets';

/** Mahir 6.5 (docs/engineering/mahir-6.5-food-cost-contract.md 6); permissions and roles in the service. */
export function registerFoodCostRoutes(app: FastifyInstance, service: FoodCostService, authProvider: AuthContextProvider) {
  app.get(REPORT, async request => service.report(requireAuthenticated(await authProvider(request)), request.query));
  app.get(`${REPORT}/export.csv`, async (request, reply) =>
    sendCsv(reply, await service.reportCsv(requireAuthenticated(await authProvider(request)), request.query)));
  app.get(TARGETS, async request => service.targets(requireAuthenticated(await authProvider(request)), request.query));
  app.put(TARGETS, async request => service.saveTargets(requireAuthenticated(await authProvider(request)), request.body));
}
