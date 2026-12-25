import type { FastifyInstance, FastifyReply } from 'fastify';
import { requireAuthenticated, type AuthContextProvider } from '../../auth/context.js';
import type { DashboardService } from '../application/dashboard-service.js';

/** DASH-1 (docs/engineering/dash-1-contract.md 5). Read only; nothing is cached by the browser. */
export function registerDashboardRoutes(app: FastifyInstance, service: DashboardService, authProvider: AuthContextProvider) {
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store');
  app.get('/api/dashboard', async (request, reply) => {
    noStore(reply);
    return service.overview(request.query, requireAuthenticated(await authProvider(request)));
  });
  app.get('/api/dashboard/stock-alerts', async (request, reply) => {
    noStore(reply);
    return service.stockAlerts(request.query, requireAuthenticated(await authProvider(request)));
  });
  app.get('/api/dashboard/trend', async (request, reply) => {
    noStore(reply);
    return service.trend(request.query, requireAuthenticated(await authProvider(request)));
  });
}
