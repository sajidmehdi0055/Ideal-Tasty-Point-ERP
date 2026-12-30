import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import { ApprovalService } from '../application/approval-service.js';
import type { PosApprovalRepository } from '../persistence/pg-pos-approval-repository.js';
import type { ApproverVerifier } from '../application/approver-port.js';
import { requestMeta } from '../../http/request-meta.js';
import { sendCsv } from '../../http/send-csv.js';

type IdParams = { Params: { id: string } };
const REPLAY_HEADER = 'idempotent-replay';

/**
 * POS-5 routes (docs/engineering/pos-5-contract.md 6.4 – 6.15): discounts,
 * cancellations, refunds, approval requests, the rider write-off and debt,
 * spares, the unpaid-bill print and the day report. No DELETE route: nothing
 * of POS-5 is ever deleted. A STATION is refused by the route guard on every
 * one of them (its two POS-5 routes are under /api/kds, register-pos-orders.ts).
 */
export function registerPosApprovalRoutes(
  app: FastifyInstance, repository: PosApprovalRepository, authProvider: AuthContextProvider, verifier?: ApproverVerifier,
) {
  const service = new ApprovalService(repository);
  const auth = (request: FastifyRequest) => authProvider(request);
  /** 201 (done) or 202 (asked), and Idempotent-Replay on a replay (6.1). */
  const send = (reply: FastifyReply, answer: { status: number; replay: boolean } & Record<string, unknown>) => {
    const { status, replay, ...body } = answer;
    if (replay) reply.header(REPLAY_HEADER, 'true');
    return reply.code(status).send(body);
  };

  /* Discounts (6.4), cancellations (6.5), refunds (6.6). */
  app.post<IdParams>('/api/pos/orders/:id/discounts', async (request, reply) =>
    send(reply, await service.discount(await auth(request), request.params.id, request.body, request.headers['idempotency-key'],
      { verifier, meta: requestMeta(request) })));
  app.post<IdParams>('/api/pos/discounts/:id/remove', async request => service.removeDiscount(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/orders/:id/cancellations', async (request, reply) =>
    send(reply, await service.cancel(await auth(request), request.params.id, request.body, request.headers['idempotency-key'])));
  app.post<IdParams>('/api/pos/bills/:id/refunds', async (request, reply) =>
    send(reply, await service.refund(await auth(request), request.params.id, request.body, request.headers['idempotency-key'])));
  app.get('/api/pos/refunds', async (request, reply) => sendPage(reply, await service.listRefunds(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/refunds/:id', async request => service.getRefund(await auth(request), request.params.id));

  /* Approval requests (6.7). The decision is a P1a notification action (action-audit.ts). */
  app.get('/api/pos/approval-requests', async (request, reply) => sendPage(reply, await service.listRequests(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/approval-requests/:id', async request => service.getRequest(await auth(request), request.params.id));
  app.post<IdParams>('/api/pos/approval-requests/:id/decision', async request => service.decide(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/approval-requests/:id/withdraw', async request => service.withdraw(await auth(request), request.params.id, request.body));

  /* Rider write-off (6.9) and debt (6.14). */
  app.post<IdParams>('/api/pos/riders/:id/writeoffs', async (request, reply) => {
    const { replay, ...answer } = await service.writeOff(await auth(request), request.params.id, request.body, request.headers['idempotency-key']);
    if (replay) reply.header(REPLAY_HEADER, 'true');
    return reply.code(201).send(answer);
  });
  app.get('/api/pos/rider-writeoffs', async (request, reply) => sendPage(reply, await service.listWriteoffs(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/rider-writeoffs/:id', async request => service.getWriteoff(await auth(request), request.params.id));
  app.post<IdParams>('/api/pos/riders/:id/debt-payments', async (request, reply) => {
    const { replay, ...answer } = await service.payDebt(await auth(request), request.params.id, request.body, request.headers['idempotency-key']);
    if (replay) reply.header(REPLAY_HEADER, 'true');
    return reply.code(201).send(answer);
  });
  app.get<IdParams>('/api/pos/riders/:id/debt', async request => service.riderDebt(await auth(request), request.params.id));
  app.get<IdParams>('/api/pos/rider-debt-payments/:id', async request => service.getDebtPayment(await auth(request), request.params.id));

  /* Spares (6.13) and the unpaid-bill print (6.15). */
  app.post<IdParams>('/api/pos/spares/:id/waste', async request => service.wasteSpare(await auth(request), request.params.id, request.body));
  app.get('/api/pos/spares', async request => service.listSpares(await auth(request), request.query));
  app.post<IdParams>('/api/pos/orders/:id/unpaid-bill/print', async request => service.printUnpaid(await auth(request), request.params.id, request.body));

  /* The day report (6.11). The static day.csv route is its own path. */
  app.get('/api/pos/reports/day', async request => service.dayReport(await auth(request), request.query));
  app.get('/api/pos/reports/day.csv', async (request, reply) => sendCsv(reply, await service.dayCsv(await auth(request), request.query)));

  /* Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md 3): Z-report, registers, daily pack, each also as CSV. */
  app.get('/api/pos/reports/z', async request => service.zReport(await auth(request), request.query));
  app.get('/api/pos/reports/z.csv', async (request, reply) => sendCsv(reply, await service.zCsv(await auth(request), request.query)));
  app.get('/api/pos/reports/registers', async request => service.registersReport(await auth(request), request.query));
  app.get('/api/pos/reports/registers.csv', async (request, reply) => sendCsv(reply, await service.registersCsv(await auth(request), request.query)));
  app.get('/api/pos/reports/pack', async request => service.packReport(await auth(request), request.query));
  app.get('/api/pos/reports/pack.csv', async (request, reply) => sendCsv(reply, await service.packCsv(await auth(request), request.query)));

  /* Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md 3): Sale report, Bill wise, each also as CSV. */
  app.get('/api/pos/reports/sales', async request => service.saleReport(await auth(request), request.query));
  app.get('/api/pos/reports/sales.csv', async (request, reply) => sendCsv(reply, await service.saleCsv(await auth(request), request.query)));
  app.get('/api/pos/reports/bills', async request => service.billsReport(await auth(request), request.query));
  app.get('/api/pos/reports/bills.csv', async (request, reply) => sendCsv(reply, await service.billsCsv(await auth(request), request.query)));

  /* Mahir 8.3 (docs/engineering/mahir-8.3-item-sale-contract.md 3): Item sale, Category and department, each also as CSV. */
  app.get('/api/pos/reports/items', async request => service.itemsReport(await auth(request), request.query));
  app.get('/api/pos/reports/items.csv', async (request, reply) => sendCsv(reply, await service.itemsCsv(await auth(request), request.query)));
  app.get('/api/pos/reports/categories', async request => service.categoriesReport(await auth(request), request.query));
  app.get('/api/pos/reports/categories.csv', async (request, reply) => sendCsv(reply, await service.categoriesCsv(await auth(request), request.query)));

  /* Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md 3): the sale by hour, also as CSV. */
  app.get('/api/pos/reports/hours', async request => service.hoursReport(await auth(request), request.query));
  app.get('/api/pos/reports/hours.csv', async (request, reply) => sendCsv(reply, await service.hoursCsv(await auth(request), request.query)));

  /* Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md 3): kitchen and delivery time, waiters, each also as CSV. */
  app.get('/api/pos/reports/timing', async request => service.timingReport(await auth(request), request.query));
  app.get('/api/pos/reports/timing.csv', async (request, reply) => sendCsv(reply, await service.timingCsv(await auth(request), request.query)));
  app.get('/api/pos/reports/waiters', async request => service.waitersReport(await auth(request), request.query));
  app.get('/api/pos/reports/waiters.csv', async (request, reply) => sendCsv(reply, await service.waitersCsv(await auth(request), request.query)));

  /* Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md 3): cancellations, discounts, each also as CSV. */
  app.get('/api/pos/reports/cancellations', async request => service.cancellationsReport(await auth(request), request.query));
  app.get('/api/pos/reports/cancellations.csv', async (request, reply) => sendCsv(reply, await service.cancellationsCsv(await auth(request), request.query)));
  app.get('/api/pos/reports/discounts', async request => service.discountsReport(await auth(request), request.query));
  app.get('/api/pos/reports/discounts.csv', async (request, reply) => sendCsv(reply, await service.discountsCsv(await auth(request), request.query)));

  /* Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md 4): menu engineering, also as CSV. */
  app.get('/api/pos/reports/menu-engineering', async request => service.menuEngineeringReport(await auth(request), request.query));
  app.get('/api/pos/reports/menu-engineering.csv', async (request, reply) => sendCsv(reply, await service.menuEngineeringCsv(await auth(request), request.query)));
}
