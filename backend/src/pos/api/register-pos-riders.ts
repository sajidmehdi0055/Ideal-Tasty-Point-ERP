import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import type { PosRiderRepository } from '../application/rider-repository.js';
import { RiderService } from '../application/rider-service.js';

type IdParams = { Params: { id: string } };
const REPLAY_HEADER = 'idempotent-replay';

/**
 * POS-4 routes (docs/engineering/pos-4-contract.md 6.4.1 – 6.8). No DELETE
 * route: nothing of POS-4 is ever deleted. A STATION is refused by the POS-2
 * route guard on every one of them (only /api/kds/* is open to it).
 */
export function registerPosRiderRoutes(app: FastifyInstance, repository: PosRiderRepository, authProvider: AuthContextProvider) {
  const service = new RiderService(repository);
  const auth = (request: FastifyRequest) => authProvider(request);
  const replayed = (reply: FastifyReply, replay: boolean) => { if (replay) reply.header(REPLAY_HEADER, 'true'); };

  /* Delivery areas and riders (6.5). The static /riders/outstanding route wins over /riders/:id. */
  app.get('/api/pos/delivery-areas', async request => service.areas(await auth(request), request.query));
  app.post('/api/pos/delivery-areas', async (request, reply) => reply.code(201).send(await service.createArea(await auth(request), request.body)));
  app.patch<IdParams>('/api/pos/delivery-areas/:id', async request => service.patchArea(await auth(request), request.params.id, request.body));
  app.get('/api/pos/riders', async request => service.riders(await auth(request), request.query));
  app.post('/api/pos/riders', async (request, reply) => reply.code(201).send(await service.createRider(await auth(request), request.body)));
  app.patch<IdParams>('/api/pos/riders/:id', async request => service.patchRider(await auth(request), request.params.id, request.body));

  /* Hand-over (6.6) and payment received (6.7). */
  app.post<IdParams>('/api/pos/riders/:id/handovers', async (request, reply) => {
    const { replay, ...answer } = await service.handOver(await auth(request), request.params.id, request.body, request.headers['idempotency-key']);
    replayed(reply, replay);
    return reply.code(201).send(answer);
  });
  app.post<IdParams>('/api/pos/riders/:id/receipts', async (request, reply) => {
    const { replay, ...answer } = await service.receive(await auth(request), request.params.id, request.body, request.headers['idempotency-key']);
    replayed(reply, replay);
    return reply.code(201).send(answer);
  });

  /* The delivery charge of one order (6.4.1, PKQ-41). */
  app.put<IdParams>('/api/pos/orders/:id/delivery-charge', async request =>
    service.changeDeliveryCharge(await auth(request), request.params.id, request.body));

  /* Mahir parity 1.11 (mahir-1.11-customer-delivery-contract.md 5 B3, B4): the planned rider and the area / address correction. */
  app.put<IdParams>('/api/pos/orders/:id/planned-rider', async request => service.setPlannedRider(await auth(request), request.params.id, request.body));
  app.put<IdParams>('/api/pos/orders/:id/delivery', async request => service.correctDelivery(await auth(request), request.params.id, request.body));

  /* Reads (6.8). The static /orders/handover-candidates route (review fix Nit-2, 22) wins over /orders/:id. */
  app.get('/api/pos/orders/handover-candidates', async request => service.handoverCandidates(await auth(request)));
  app.get('/api/pos/riders/outstanding', async request => service.outstandingList(await auth(request)));
  app.get<IdParams>('/api/pos/riders/:id/outstanding', async request => service.outstanding(await auth(request), request.params.id));
  app.get('/api/pos/rider-handovers', async (request, reply) => sendPage(reply, await service.handovers(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/rider-slips/:id', async request => service.slip(await auth(request), request.params.id));
  app.get('/api/pos/rider-receipts', async (request, reply) => sendPage(reply, await service.receipts(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/rider-receipts/:id', async request => service.receipt(await auth(request), request.params.id));

  /* Mahir parity 2.8 (mahir-2-order-lists-contract.md 5, owner answer 4): "Delivered" (no money) and the Dispatcher read. */
  app.post<IdParams>('/api/pos/rider-handovers/:id/delivered', async (request, reply) => {
    const { replay, handover } = await service.markDelivered(await auth(request), request.params.id, request.body, request.headers['idempotency-key']);
    replayed(reply, replay);
    return reply.code(200).send({ handover });
  });
  /* UI Counter 8: "Rider wapas", the time he came back (no money). */
  app.post<IdParams>('/api/pos/riders/:id/return', async request => ({ rider: await service.returnRider(await auth(request), request.params.id, request.body) }));
  app.get('/api/pos/dispatcher', async request => service.dispatcher(await auth(request), request.query));

  /* Mahir parity 9.3 (mahir-9.3-rider-hub-contract.md 3): the rider hub's reads. */
  app.get('/api/pos/rider-hub/performance', async request => service.riderPerformance(await auth(request), request.query));
  app.get('/api/pos/rider-hub/performance.csv', async (request, reply) => {
    const body = await service.riderPerformanceCsv(await auth(request), request.query);
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="rider-performance.csv"').send(body);
  });
  app.get('/api/pos/rider-hub/returned', async request => service.riderReturned(await auth(request), request.query));
}
