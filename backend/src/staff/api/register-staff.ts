import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requestMeta } from '../../http/request-meta.js';
import { sendCsv } from '../../http/send-csv.js';
import type { StaffService } from '../application/staff-service.js';

type WithId = { Params: { id: string } };

/**
 * Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 5). Phone numbers: nothing is kept by the browser, and a
 * phone typed into the search is in the address, so these requests are not written to the request log (errors still are).
 */
export function registerStaffRoutes(app: FastifyInstance, service: StaffService, authProvider: AuthContextProvider) {
  void app.register(async routes => {
    routes.addHook('onRequest', async (_request, reply) => { reply.header('cache-control', 'no-store'); });

    routes.get('/api/staff', async request => service.list(await authProvider(request), request.query));
    routes.get('/api/staff.csv', async (request, reply) => sendCsv(reply, await service.exportCsv(await authProvider(request), request.query)));
    routes.get('/api/staff/choices', async request => service.choices(await authProvider(request)));
    routes.get<WithId>('/api/staff/:id', async request => service.get(await authProvider(request), request.params.id));
    routes.post('/api/staff', async (request, reply) => {
      const { staff, replay } = await service.create(await authProvider(request), request.body, request.headers['idempotency-key']);
      if (replay) reply.header('idempotent-replay', 'true');
      return reply.code(201).send(staff);
    });
    routes.patch<WithId>('/api/staff/:id', async request => service.patch(await authProvider(request), request.params.id, request.body));
    routes.post<WithId>('/api/staff/:id/leave', async request => service.leave(await authProvider(request), request.params.id, request.body, requestMeta(request)));
    routes.post<WithId>('/api/staff/:id/back', async request => service.back(await authProvider(request), request.params.id, request.body));

    routes.get('/api/staff/positions', async request => service.positions(await authProvider(request)));
    routes.post('/api/staff/positions', async (request, reply) => reply.code(201).send(await service.createPosition(await authProvider(request), request.body)));
    routes.patch<WithId>('/api/staff/positions/:id', async request => service.patchPosition(await authProvider(request), request.params.id, request.body));
  }, { logLevel: 'warn' });
}
