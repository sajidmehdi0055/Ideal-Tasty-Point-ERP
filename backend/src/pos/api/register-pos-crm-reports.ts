import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendCsv } from '../../http/send-csv.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import { CrmReportService, type CrmFile, type CrmReportRepository } from '../application/crm-report-service.js';

/** CRM-5 (docs/engineering/crm-5-reports-contract.md 3): the CRM reports and their files; reads only. */
export function registerPosCrmReportRoutes(app: FastifyInstance, repository: CrmReportRepository, authProvider: AuthContextProvider) {
  const service = new CrmReportService(repository);
  const auth = (request: FastifyRequest) => authProvider(request);
  const BASE = '/api/pos/crm-reports';
  const file = (path: string, make: (context: unknown, query: unknown) => Promise<CrmFile>) =>
    app.get(`${BASE}/${path}.csv`, async (request, reply) => {
      const { filename, body, log } = await make(await auth(request), request.query);
      app.log.info({ requestId: request.id, ...log }, 'CRM_REPORT_EXPORTED');
      return sendCsv(reply, { filename, body });
    });

  app.get(`${BASE}/returning`, async request => service.returning(await auth(request), request.query));
  app.get(`${BASE}/returning/customers`, async (request, reply) => sendPage(reply, await service.monthCustomers(await auth(request), request.query)));
  app.get(`${BASE}/top`, async request => service.top(await auth(request), request.query));
  app.get(`${BASE}/calls`, async request => service.calls(await auth(request), request.query));
  app.get(`${BASE}/feedback`, async request => service.feedback(await auth(request), request.query));
  app.get(`${BASE}/lists`, async request => service.lists(await auth(request), request.query));
  file('returning', (context, query) => service.returningCsv(context, query));
  file('top', (context, query) => service.topCsv(context, query));
  file('calls', (context, query) => service.callsCsv(context, query));
  file('feedback', (context, query) => service.feedbackCsv(context, query));
  file('lists', (context, query) => service.listsCsv(context, query));
}
