import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import { FeedbackService, type PermissionHolders, type PosFeedbackRepository, type Saved } from '../application/feedback-service.js';

type IdParams = { Params: { id: string } };

/**
 * Mahir 9.1 routes (docs/engineering/mahir-9.1-complaints-reviews-contract.md 5): complaints and reviews. No DELETE or PATCH
 * route: a complaint changes only by a step, a review never. A STATION is refused by the POS-2 route guard.
 */
export function registerPosFeedbackRoutes(
  app: FastifyInstance, repository: PosFeedbackRepository, people: PermissionHolders, authProvider: AuthContextProvider,
) {
  const service = new FeedbackService(repository, people);
  const auth = (request: FastifyRequest) => authProvider(request);
  const created = <T>(reply: FastifyReply, { value, replay }: Saved<T>) => {
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(value);
  };
  const sendCsv = (reply: FastifyReply, csv: { filename: string; body: string }) => reply.header('content-type', 'text/csv; charset=utf-8')
    .header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);

  // Static paths win over /:id.
  app.get('/api/pos/complaints', async (request, reply) => sendPage(reply, await service.complaints(await auth(request), request.query)));
  app.get('/api/pos/complaints/summary', async request => service.complaintSummary(await auth(request), request.query));
  app.get('/api/pos/complaints/export.csv', async (request, reply) => sendCsv(reply, await service.exportComplaints(await auth(request), request.query)));
  app.get('/api/pos/complaints/staff', async request => service.staff(await auth(request)));
  app.get<IdParams>('/api/pos/complaints/:id', async request => service.complaint(await auth(request), request.params.id));
  app.post('/api/pos/complaints', async (request, reply) =>
    created(reply, await service.createComplaint(await auth(request), request.body, request.headers['idempotency-key'])));
  app.post<IdParams>('/api/pos/complaints/:id/steps', async request => service.step(await auth(request), request.params.id, request.body));

  app.get('/api/pos/reviews', async (request, reply) => sendPage(reply, await service.reviews(await auth(request), request.query)));
  app.get('/api/pos/reviews/summary', async request => service.reviewSummary(await auth(request), request.query));
  app.get('/api/pos/reviews/export.csv', async (request, reply) => sendCsv(reply, await service.exportReviews(await auth(request), request.query)));
  app.post('/api/pos/reviews', async (request, reply) =>
    created(reply, await service.createReview(await auth(request), request.body, request.headers['idempotency-key'])));
}
