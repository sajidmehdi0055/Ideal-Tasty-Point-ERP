import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import { BookingService, type PosBookingRepository } from '../application/booking-service.js';

type IdParams = { Params: { id: string } };

/**
 * Mahir 9.2 routes (docs/engineering/mahir-9.2-halls-bookings-contract.md 7): the floor now and the bookings. No DELETE route:
 * a booking is cancelled by a step. A STATION is refused by the POS-2 route guard.
 */
export function registerPosBookingRoutes(app: FastifyInstance, repository: PosBookingRepository, authProvider: AuthContextProvider) {
  const service = new BookingService(repository);
  const auth = (request: FastifyRequest) => authProvider(request);

  app.get('/api/pos/floor', async request => service.floor(await auth(request)));
  // Static paths win over /:id.
  app.get('/api/pos/bookings', async (request, reply) => sendPage(reply, await service.list(await auth(request), request.query)));
  app.get('/api/pos/bookings/summary', async request => service.summary(await auth(request), request.query));
  app.get('/api/pos/bookings/free-tables', async request => service.freeTables(await auth(request), request.query));
  app.get<IdParams>('/api/pos/bookings/:id', async request => service.get(await auth(request), request.params.id));
  app.post('/api/pos/bookings', async (request, reply) => {
    const { value, replay } = await service.create(await auth(request), request.body, request.headers['idempotency-key']);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(value);
  });
  app.patch<IdParams>('/api/pos/bookings/:id', async request => service.change(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/bookings/:id/steps', async request => service.step(await auth(request), request.params.id, request.body));
}
