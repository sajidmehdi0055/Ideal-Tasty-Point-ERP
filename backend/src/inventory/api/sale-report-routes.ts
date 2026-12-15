import type { FastifyInstance } from 'fastify';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import type { SaleReportService } from '../application/sale-report-service.js';

/** POS-6 reads (docs/engineering/pos-6-contract.md 7.1, 7.2): GET only; permissions in the service. */
export function registerSaleReportRoutes(app: FastifyInstance, service: SaleReportService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/sales-without-recipe', async request => service.soldWithoutRecipe(requireAuthenticated(await authProvider(request)), request.query));
  app.get('/api/inventory/sales-usage', async request => service.salesUsage(requireAuthenticated(await authProvider(request)), request.query));
}
