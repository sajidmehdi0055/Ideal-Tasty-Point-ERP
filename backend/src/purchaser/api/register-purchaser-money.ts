import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import { sendPage, setSummaryHeader } from '../../inventory/api/paging-reply.js';
import { NEXT_CURSOR_HEADER, RESULT_TRUNCATED_HEADER } from '../../inventory/domain/paging.js';
import type { PurchaserMoneyService } from '../application/purchaser-money-service.js';

type UserParams = { Params: { userId: string } };
type LineParams = { Params: { poLineId: string } };

export const MATCH_SUMMARY_HEADER = 'x-purchaser-match-summary';

/** An object answer whose entries are paged: X-Next-Cursor as for lists. */
function withCursor<T>(reply: FastifyReply, page: { view: T; next_cursor: string | null }): T {
  if (page.next_cursor) {
    reply.header(NEXT_CURSOR_HEADER, page.next_cursor);
    reply.header(RESULT_TRUNCATED_HEADER, 'true');
  }
  return page.view;
}

/** PUR-2 routes (docs/engineering/pur-2-contract.md 8.3 – 8.11). Money POSTs: 201, a replay 200. */
export function registerPurchaserMoneyRoutes(app: FastifyInstance, service: PurchaserMoneyService, authProvider: AuthContextProvider) {
  const auth = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));
  const key = (request: FastifyRequest) => request.headers['idempotency-key'];

  app.post('/api/purchaser/expenses', async (request, reply) => {
    const result = await service.expense(request.body, key(request), await auth(request));
    return reply.code(result.replay ? 200 : 201).send(result.answer);
  });
  app.get('/api/purchaser/account', async (request, reply) => withCursor(reply, await service.ownAccount(request.query, await auth(request))));
  app.get('/api/purchaser/accounts', async request => service.accounts(await auth(request)));
  app.get<UserParams>('/api/purchaser/accounts/:userId', async (request, reply) =>
    withCursor(reply, await service.accountDetail(request.params.userId, request.query, await auth(request))));
  app.post<UserParams>('/api/purchaser/accounts/:userId/advances', async (request, reply) => {
    const result = await service.advance(request.params.userId, request.body, key(request), await auth(request));
    return reply.code(result.replay ? 200 : 201).send(result.answer);
  });
  app.get('/api/purchaser/advance-recipients', async request => service.advanceRecipients(await auth(request)));
  app.post<UserParams>('/api/purchaser/accounts/:userId/settlements', async (request, reply) => {
    const result = await service.settle(request.params.userId, request.body, key(request), await auth(request));
    return reply.code(result.replay ? 200 : 201).send(result.answer);
  });
  app.post<UserParams>('/api/purchaser/accounts/:userId/adjustments', async (request, reply) => {
    const result = await service.adjust(request.params.userId, request.body, key(request), await auth(request));
    return reply.code(result.replay ? 200 : 201).send(result.answer);
  });
  app.get('/api/purchaser/matching', async (request, reply) => {
    const { rows, next_cursor: next, summary } = await service.matching(request.query, await auth(request));
    setSummaryHeader(reply, MATCH_SUMMARY_HEADER, summary);
    return sendPage(reply, { rows, next_cursor: next });
  });
  app.get<LineParams>('/api/purchaser/matching/:poLineId', async request => service.matchLine(request.params.poLineId, await auth(request)));
  app.post<LineParams>('/api/purchaser/matching/:poLineId/review', async (request, reply) => {
    const result = await service.review(request.params.poLineId, request.body, key(request), await auth(request));
    return reply.code(result.replay ? 200 : 201).send(result.answer);
  });
}
