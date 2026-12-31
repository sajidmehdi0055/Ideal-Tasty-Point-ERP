import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { sendPage } from '../../inventory/api/paging-reply.js';
import { BillSettingsService } from '../application/bill-settings-service.js';
import { CreditRequestService } from '../application/credit-request-service.js';
import { CustomerService } from '../application/customer-service.js';
import { DueOrderService } from '../application/due-order-service.js';
import type { PosPaymentRepository } from '../application/payment-repository.js';
import { PaymentService } from '../application/payment-service.js';
import { ShiftService } from '../application/shift-service.js';
import { MENU_VERSION_HEADER } from './register-pos.js';
import type { ApproverVerifier } from '../application/approver-port.js';
import { requestMeta } from '../../http/request-meta.js';

type IdParams = { Params: { id: string } };
const REPLAY_HEADER = 'idempotent-replay';
const NOT_REVIEWED_HEADER = 'x-not-reviewed-count';

/**
 * POS-3 routes (docs/engineering/pos-3-contract.md 6.4 – 6.10). No DELETE
 * route: nothing of POS-3 is ever deleted. A STATION is refused by the POS-2
 * route guard on every one of them (only /api/kds/* is open to it).
 */
export function registerPosPaymentRoutes(
  app: FastifyInstance, repository: PosPaymentRepository, authProvider: AuthContextProvider, verifier?: ApproverVerifier,
) {
  const payments = new PaymentService(repository);
  const shifts = new ShiftService(repository);
  const customers = new CustomerService(repository);
  const credit = new CreditRequestService(repository);
  const settings = new BillSettingsService(repository);
  const due = new DueOrderService(repository);
  const auth = (request: FastifyRequest) => authProvider(request);
  const replayed = (reply: FastifyReply, replay: boolean) => { if (replay) reply.header(REPLAY_HEADER, 'true'); };

  /* Pay & Send (6.4) and pay later (6.5). */
  app.post('/api/pos/orders/pay-and-send', async (request, reply) => {
    const answer = await payments.payAndSend(await auth(request), request.body, request.headers['idempotency-key'], { verifier, meta: requestMeta(request) });
    reply.code(201).header(MENU_VERSION_HEADER, answer.menuVersion);
    replayed(reply, answer.replay);
    return reply.send({ order: answer.order, bill: answer.bill, receipt: answer.receipt, ...(answer.credit_request ? { credit_request: answer.credit_request } : {}) });
  });
  app.post<IdParams>('/api/pos/orders/:id/payments', async (request, reply) => {
    const answer = await payments.payLater(await auth(request), request.params.id, request.body, request.headers['idempotency-key']);
    reply.code(answer.status);
    replayed(reply, answer.replay);
    return answer.status === 201
      ? reply.send({ bill: answer.bill, receipt: answer.receipt, order: answer.order })
      : reply.send({ credit_request: answer.credit_request, order: answer.order });
  });

  /* UI Counter 7: into Due orders and out of it. */
  app.post<IdParams>('/api/pos/orders/:id/due', async request => ({ order: await payments.putInDue(await auth(request), request.params.id, request.body) }));
  app.post<IdParams>('/api/pos/orders/:id/due/remove', async request =>
    ({ order: await payments.takeOutOfDue(await auth(request), request.params.id, request.body) }));

  /* Bills (6.6). The static /unpaid route wins over /:id. */
  app.get('/api/pos/orders/unpaid', async (request, reply) => sendPage(reply, await payments.unpaid(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/orders/:id/bill', async request => payments.orderBill(await auth(request), request.params.id));
  app.get<IdParams>('/api/pos/bills/:id', async request => payments.getBill(await auth(request), request.params.id));
  app.post<IdParams>('/api/pos/bills/:id/reprint', async request => payments.reprint(await auth(request), request.params.id, request.body));

  /* Shifts (6.7). */
  app.post('/api/pos/shifts', async (request, reply) => reply.code(201).send(await shifts.open(await auth(request), request.body)));
  app.get('/api/pos/shifts/current', async request => ({ shift: await shifts.current(await auth(request)) }));
  app.get('/api/pos/shifts', async (request, reply) => {
    const { page, notReviewed } = await shifts.list(await auth(request), request.query);
    reply.header(NOT_REVIEWED_HEADER, String(notReviewed));
    return sendPage(reply, page);
  });
  app.get<IdParams>('/api/pos/shifts/:id', async request => shifts.get(await auth(request), request.params.id));
  app.post<IdParams>('/api/pos/shifts/:id/cash-entries', async (request, reply) => {
    const answer = await shifts.cashEntry(await auth(request), request.params.id, request.body, request.headers['idempotency-key'],
      { verifier, meta: requestMeta(request) });
    replayed(reply, answer.replay);
    return reply.code(201).send(answer.shift);
  });
  app.post<IdParams>('/api/pos/shifts/:id/close', async request => shifts.close(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/shifts/:id/review', async request => shifts.review(await auth(request), request.params.id, request.body));

  /* Customers (6.8). */
  app.get('/api/pos/customers', async (request, reply) => sendPage(reply, await customers.list(await auth(request), request.query)));
  app.post('/api/pos/customers', async (request, reply) => reply.code(201).send(await customers.create(await auth(request), request.body)));
  app.get<IdParams>('/api/pos/customers/:id', async request => customers.get(await auth(request), request.params.id));
  app.patch<IdParams>('/api/pos/customers/:id', async request => customers.update(await auth(request), request.params.id, request.body));
  app.get<IdParams>('/api/pos/customers/:id/ledger', async (request, reply) =>
    sendPage(reply, await customers.ledger(await auth(request), request.params.id, request.query)));
  /* One customer's page (CRM-1, crm-1-customer-page-contract.md 3). */
  app.get<IdParams>('/api/pos/customers/:id/summary', async request => customers.pageSummary(await auth(request), request.params.id, request.query));
  app.get<IdParams>('/api/pos/customers/:id/orders', async (request, reply) =>
    sendPage(reply, await customers.orders(await auth(request), request.params.id, request.query)));
  app.post<IdParams>('/api/pos/customers/:id/opening-balance', async (request, reply) =>
    reply.code(201).send(await customers.openingBalance(await auth(request), request.params.id, request.body)));
  app.post<IdParams>('/api/pos/customers/:id/collections', async (request, reply) => {
    const answer = await customers.collect(await auth(request), request.params.id, request.body, request.headers['idempotency-key']);
    replayed(reply, answer.replay);
    return reply.code(201).send({ collection: answer.collection, receipt: answer.receipt, customer: answer.customer });
  });

  /* Counter customer record and address book (Mahir parity 1.2, contract 3 A1 – A6). Static paths win over /:id. */
  app.get('/api/pos/customers/lookup', async request => customers.lookup(await auth(request), request.query));
  app.post('/api/pos/customers/counter', async (request, reply) => reply.code(201).send(await customers.createAtCounter(await auth(request), request.body)));
  app.get<IdParams>('/api/pos/customers/:id/addresses', async request => customers.addresses(await auth(request), request.params.id));
  app.post<IdParams>('/api/pos/customers/:id/addresses', async (request, reply) =>
    reply.code(201).send(await customers.addAddress(await auth(request), request.params.id, request.body)));
  app.patch<{ Params: { id: string; addressId: string } }>('/api/pos/customers/:id/addresses/:addressId', async request =>
    customers.updateAddress(await auth(request), request.params.id, request.params.addressId, request.body));
  app.get<IdParams>('/api/pos/customers/:id/history', async request => customers.history(await auth(request), request.params.id));
  /* Mahir parity 1.11 (mahir-1.11-customer-delivery-contract.md 5 B2): set (with a reason) or remove the blacklist. */
  app.put<IdParams>('/api/pos/customers/:id/blacklist', async (request, reply) => {
    // Amendment 1 (contract 13.4): 200 { customer } done at once; 202 { approval_request, customer } waiting for a Manager / Owner.
    const { status, ...answer } = await customers.setBlacklist(await auth(request), request.params.id, request.body, { verifier, meta: requestMeta(request) });
    return reply.code(status).send(status === 200 ? answer.customer : answer);
  });

  /* Bill settings and payment methods (6.9). */
  app.get('/api/pos/bill-settings', async request => settings.get(await auth(request)));
  app.put('/api/pos/bill-settings', async request => settings.put(await auth(request), request.body));
  app.get('/api/pos/payment-methods', async request => settings.methods(await auth(request), request.query));
  app.post('/api/pos/payment-methods', async (request, reply) => reply.code(201).send(await settings.createMethod(await auth(request), request.body)));
  app.patch<IdParams>('/api/pos/payment-methods/:id', async request => settings.patchMethod(await auth(request), request.params.id, request.body));

  /* Mahir parity 1.10 (mahir-1.10-top-bar-contract.md 6.1, 6.3): expense heads (no DELETE route) and the expense list. */
  app.get('/api/pos/expense-heads', async request => ({ items: await settings.expenseHeads(await auth(request), request.query) }));
  app.post('/api/pos/expense-heads', async (request, reply) => reply.code(201).send(await settings.createExpenseHead(await auth(request), request.body)));
  app.patch<IdParams>('/api/pos/expense-heads/:id', async request => settings.patchExpenseHead(await auth(request), request.params.id, request.body));
  app.get('/api/pos/expenses', async (request, reply) => {
    const { page, totals } = await shifts.expenses(await auth(request), request.query);
    return { items: sendPage(reply, page), next_cursor: page.next_cursor, totals };
  });

  /* Credit requests (6.10). The decision is a P1a notification action (action-audit.ts). */
  app.get('/api/pos/credit-requests', async (request, reply) => sendPage(reply, await credit.list(await auth(request), request.query)));
  app.get<IdParams>('/api/pos/credit-requests/:id', async request => credit.get(await auth(request), request.params.id));
  app.post<IdParams>('/api/pos/credit-requests/:id/decision', async request => credit.decide(await auth(request), request.params.id, request.body));
  app.post<IdParams>('/api/pos/credit-requests/:id/withdraw', async request => ({ credit_request: await credit.withdraw(await auth(request), request.params.id, request.body) }));

  /* Mahir parity 2.5, Due orders (read only; receiving money stays with Receive bill and credit collection). */
  app.get('/api/pos/due-orders/summary', async request => due.summary(await auth(request), request.query));
  app.get('/api/pos/due-orders/aging', async request => due.aging(await auth(request), request.query));
  app.get('/api/pos/due-orders', async request => due.groups(await auth(request), request.query));
}
