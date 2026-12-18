import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import type { PosDraftRepository } from '../application/draft-repository.js';
import { DraftService } from '../application/draft-service.js';

type IdParams = { Params: { id: string } };

/**
 * Mahir parity slice 1.6 routes (docs/engineering/mahir-1.6-hold-drafts-contract.md 5). No DELETE route: a held order
 * is never deleted ("Hatayen" is a status). A STATION is refused by the POS-2 route guard.
 */
export function registerPosDraftRoutes(app: FastifyInstance, repository: PosDraftRepository, authProvider: AuthContextProvider) {
  const service = new DraftService(repository);
  const auth = (request: FastifyRequest) => authProvider(request);

  app.post('/api/pos/drafts', async (request, reply) => {
    const { draft, replay } = await service.hold(await auth(request), request.body, request.headers['idempotency-key']);
    if (replay) reply.header('idempotent-replay', 'true');
    return reply.code(201).send(draft);
  });
  app.get('/api/pos/drafts', async request => ({ items: await service.list(await auth(request), request.query) }));
  app.post<IdParams>('/api/pos/drafts/:id/resume', async request => service.resume(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/drafts/:id/discard', async request => service.discard(await auth(request), request.params.id, request.body));
}
