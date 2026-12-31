import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import type { PermissionHolders } from '../application/feedback-service.js';
import { FollowUpService, type FollowUpRepository } from '../application/follow-up-service.js';

type IdParams = { Params: { id: string } };

/** CRM-3 routes (docs/engineering/crm-3-follow-up-calls-contract.md 4). No PATCH or DELETE: a call changes only by a step. */
export function registerPosFollowUpRoutes(app: FastifyInstance, repository: FollowUpRepository, people: PermissionHolders, authProvider: AuthContextProvider) {
  const service = new FollowUpService(repository, people);
  const auth = (request: FastifyRequest) => authProvider(request);

  // Static paths win over /:id.
  app.get('/api/pos/follow-up-calls', async (request, reply) => sendPage(reply, await service.list(await auth(request), request.query)));
  app.get('/api/pos/follow-up-calls/summary', async request => service.summary(await auth(request), request.query));
  app.get('/api/pos/follow-up-calls/history', async (request, reply) => sendPage(reply, await service.history(await auth(request), request.query)));
  app.get('/api/pos/follow-up-calls/staff', async request => service.staff(await auth(request)));
  app.get<IdParams>('/api/pos/follow-up-calls/:id', async request => service.get(await auth(request), request.params.id));
  app.post('/api/pos/follow-up-calls', async (request, reply) => {
    const { value, replay } = await service.make(await auth(request), request.body, request.headers['idempotency-key']);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(value);
  });
  app.post<IdParams>('/api/pos/follow-up-calls/:id/answer', async request => service.answer(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/follow-up-calls/:id/change', async request => service.change(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/follow-up-calls/:id/cancel', async request => service.cancel(await auth(request), request.params.id, request.body));
  // CRM-4 (docs/engineering/crm-4-special-days-contract.md 4).
  app.get('/api/pos/special-days', async (request, reply) => sendPage(reply, await service.specialDays(await auth(request), request.query)));
  app.put<IdParams>('/api/pos/customers/:id/no-contact', async request => service.setNoContact(await auth(request), request.params.id, request.body));
}
