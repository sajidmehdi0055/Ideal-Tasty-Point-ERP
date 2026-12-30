import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendCsv } from '../../http/send-csv.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import { CustomerService } from '../application/customer-service.js';
import type { PosPaymentRepository } from '../application/payment-repository.js';

type IdParams = { Params: { id: string } };

/**
 * Customer levels, the labels of the filters, the group of customers and the customer file (Mahir parity 9.4,
 * docs/engineering/mahir-9.4-groups-levels-contract.md 6). The groups' own list is a setup list (register-pos.ts).
 */
export function registerPosCustomerLabelRoutes(app: FastifyInstance, repository: PosPaymentRepository, authProvider: AuthContextProvider) {
  const customers = new CustomerService(repository);
  const auth = (request: FastifyRequest) => authProvider(request);

  app.get('/api/pos/customer-levels', async (request, reply) => sendPage(reply, await customers.levels(await auth(request), request.query)));
  app.post('/api/pos/customer-levels', async (request, reply) => reply.code(201).send(await customers.createLevel(await auth(request), request.body)));
  app.patch<IdParams>('/api/pos/customer-levels/:id', async request => customers.updateLevel(await auth(request), request.params.id, request.body));
  app.get('/api/pos/customer-labels', async request => customers.labels(await auth(request)));
  // CRM-2 (crm-2-customer-lists-contract.md 4).
  app.get('/api/pos/customer-lists', async request => customers.lists(await auth(request)));
  app.get('/api/pos/customer-list-settings', async request => customers.listLimits(await auth(request)));
  app.patch('/api/pos/customer-list-settings', async request => customers.updateListLimits(await auth(request), request.body));
  app.post('/api/pos/customers/group', async request => customers.setGroup(await auth(request), request.body));

  // Contract 6: one log line with person, filters and row count. The request's own log lines are off (logLevel), because
  // they carry the address with the search text (a name or a phone).
  app.get('/api/pos/customers.csv', { logLevel: 'warn' }, async (request, reply) => {
    const { filename, body, log } = await customers.exportCsv(await auth(request), request.query);
    app.log.info({ requestId: request.id, ...log }, 'CUSTOMERS_EXPORTED');
    return sendCsv(reply, { filename, body });
  });
}
