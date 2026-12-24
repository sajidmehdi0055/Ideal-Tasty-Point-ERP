import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { RepeatOrderService } from '../application/repeat-order-service.js';

/**
 * Mahir 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 4): repeating orders and their drafts. No
 * PATCH / DELETE: a change or a stop is a new version. Confirm is POST /api/inventory/purchase-orders with repeat_draft_id.
 */
export function registerRepeatOrderRoutes(app: FastifyInstance, service: RepeatOrderService, authProvider: AuthContextProvider): void {
  const caller = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));
  const BASE = '/api/inventory/repeating-orders';
  type Id = { Params: { id: string } };
  type DraftId = { Params: { draftId: string } };

  app.get(BASE, async request => service.board(request.query, await caller(request)));
  app.get(`${BASE}/open-count`, async request => service.openCount(await caller(request)));
  app.get<DraftId>(`${BASE}/drafts/:draftId`, async request => service.draft(request.params.draftId, await caller(request)));
  app.post<DraftId>(`${BASE}/drafts/:draftId/skip`, async request =>
    service.skip(request.params.draftId, request.body, await caller(request), request.headers['idempotency-key']));
  app.get<Id>(`${BASE}/:id`, async request => service.get(request.params.id, await caller(request)));
  app.post(BASE, async (request, reply) =>
    reply.code(201).send(await service.create(request.body, await caller(request), request.headers['idempotency-key'])));
  app.put<Id>(`${BASE}/:id`, async request =>
    service.change(request.params.id, request.body, await caller(request), request.headers['idempotency-key']));
  app.post<Id>(`${BASE}/:id/stop`, async request =>
    service.stop(request.params.id, request.body, await caller(request), request.headers['idempotency-key']));
}
