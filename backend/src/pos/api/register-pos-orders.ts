import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import type { PosOrderRepository } from '../application/order-repository.js';
import { KdsService, OrderService, type StationRefusalPort } from '../application/order-service.js';
import { MENU_VERSION_HEADER } from './register-pos.js';
import type { ApproverVerifier } from '../application/approver-port.js';
import { requestMeta } from '../../http/request-meta.js';
import { sendCsv } from '../../http/send-csv.js';

export type { StationRefusalPort };

type IdParams = { Params: { id: string } };

/**
 * POS-2 routes (docs/engineering/pos-2-contract.md 6.3 – 6.11). No DELETE
 * route: nothing of an order is ever deleted. The department-screen routes
 * (/api/kds/*) are the only POS routes a STATION may call (4.4).
 */
export function registerPosOrderRoutes(
  app: FastifyInstance, repository: PosOrderRepository, authProvider: AuthContextProvider, stationRefused: StationRefusalPort,
  verifier?: ApproverVerifier,
) {
  const orders = new OrderService(repository);
  const kds = new KdsService(repository, stationRefused);
  const auth = (request: FastifyRequest) => authProvider(request);

  app.get('/api/pos/start', async request => orders.start(await auth(request)));

  /* Business day (6.4). */
  app.post('/api/pos/days/start', async (request, reply) => reply.code(201).send(await orders.startDay(await auth(request), request.body)));
  app.post<IdParams>('/api/pos/days/:id/close', async request => orders.closeDay(await auth(request), request.params.id, request.body));
  app.get<IdParams>('/api/pos/days/:id/department-counts', async request => orders.departmentCounts(await auth(request), request.params.id));
  app.get('/api/pos/days', async (request, reply) => sendPage(reply, await orders.listDays(await auth(request), request.query)));

  /* Orders (6.5 – 6.8). */
  const sendOrder = (reply: FastifyReply, answer: Awaited<ReturnType<OrderService['createOrder']>>) => {
    reply.code(201).header(MENU_VERSION_HEADER, answer.menuVersion);
    if (answer.replay) reply.header('idempotent-replay', 'true');
    return reply.send(answer.order);
  };
  app.post('/api/pos/orders', async (request, reply) =>
    sendOrder(reply, await orders.createOrder(await auth(request), request.body, request.headers['idempotency-key'], { verifier, meta: requestMeta(request) })));
  app.post<IdParams>('/api/pos/orders/:id/lines', async (request, reply) =>
    sendOrder(reply, await orders.addLines(await auth(request), request.params.id, request.body, request.headers['idempotency-key'])));
  /* CRM-6 (crm-6-counter-kitchen-contract.md 4): a sent dine-in order's customer without new items. */
  app.put<IdParams>('/api/pos/orders/:id/customer', async request => orders.setCustomer(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/orders/:id/done', async request => orders.done(await auth(request), request.params.id, request.body));
  app.get('/api/pos/orders', async (request, reply) => sendPage(reply, await orders.listOrders(await auth(request), request.query)));
  /* Mahir parity 2.2 / 2.3 (mahir-2-order-lists-contract.md 4): read-only list totals, CSV and cancellations (static paths before /:id). */
  app.get('/api/pos/orders/summary', async request => orders.orderSummary(await auth(request), request.query));
  /* UI Counter 5: the chips of the Delivery orders table. */
  app.get('/api/pos/orders/delivery-counts', async request => orders.deliveryCounts(await auth(request), request.query));
  app.get('/api/pos/orders/export.csv', async (request, reply) => {
    return sendCsv(reply, await orders.exportOrders(await auth(request), request.query));
  });
  app.get('/api/pos/orders/cancellations', async (request, reply) => sendPage(reply, await orders.listCancellations(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/orders/:id', async request => orders.getOrder(await auth(request), request.params.id));
  /* Mahir parity 2.4: Item history (read only). */
  app.get<IdParams>('/api/pos/orders/:id/history', async request => orders.orderHistory(await auth(request), request.params.id, request.query));

  /* "Not available today" (6.9) and the late-minutes setting (6.10). */
  app.patch<IdParams>('/api/pos/menu/items/:id/availability', async (request, reply) => {
    const result = await orders.setAvailability(await auth(request), request.params.id, request.body);
    reply.header(MENU_VERSION_HEADER, result.menuVersion);
    return result.value;
  });
  app.get('/api/pos/settings', async request => orders.getSettings(await auth(request)));
  app.patch('/api/pos/settings', async request => orders.updateSettings(await auth(request), request.body));

  /* Department screens (6.11). */
  app.get('/api/kds/board', async request => kds.board(await auth(request), request.query));
  app.get<IdParams>('/api/kds/tickets/:id', async request => kds.ticket(await auth(request), request.params.id));
  const mark = (action: 'READY' | 'RECALL') => async (request: FastifyRequest<IdParams>, reply: FastifyReply) => {
    try {
      return await kds.mark(action, await auth(request), request.params.id, request.body);
    } catch (error) {
      if (error instanceof AppError && error.code === 'KDS_RATE_LIMITED') reply.header('retry-after', '1');
      throw error;
    }
  };
  app.post<IdParams>('/api/kds/tickets/:id/ready', mark('READY'));
  app.post<IdParams>('/api/kds/tickets/:id/recall', mark('RECALL'));
  /* POS-5 (pos-5-contract.md 6.8, 6.13): "Seen" on a cancel and "Use spare" (both open to a STATION of the department). */
  app.post<IdParams>('/api/kds/tickets/:id/ack-cancel', async request => kds.ackCancel(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/kds/spares/:id/use', async (request, reply) => {
    try {
      return await kds.useSpare(await auth(request), request.params.id, request.body);
    } catch (error) {
      if (error instanceof AppError && error.code === 'KDS_RATE_LIMITED') reply.header('retry-after', '1');
      throw error;
    }
  });
}
