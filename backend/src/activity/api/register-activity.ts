import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendCsv } from '../../http/send-csv.js';
import { sendPage } from '../../platform/http/paging-reply.js';
import type { ActivityService } from '../application/activity-service.js';

/** Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 7, 8). Read only; nothing is cached by the browser. */
export function registerActivityRoutes(app: FastifyInstance, service: ActivityService, authProvider: AuthContextProvider) {
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store');
  app.get('/api/activity', async (request, reply) => {
    noStore(reply);
    return sendPage(reply, await service.list(await authProvider(request), request.query));
  });
  app.get('/api/activity/counts', async (request, reply) => {
    noStore(reply);
    return service.counts(await authProvider(request), request.query);
  });
  app.get('/api/activity/people', async (request, reply) => {
    noStore(reply);
    return service.people(await authProvider(request), request.query);
  });
  app.get('/api/activity/export.csv', async (request, reply) => {
    noStore(reply);
    return sendCsv(reply, await service.exportCsv(await authProvider(request), request.query));
  });
  app.get('/api/activity/order-trail', async (request, reply) => {
    noStore(reply);
    return service.orderTrail(await authProvider(request), request.query);
  });
}
