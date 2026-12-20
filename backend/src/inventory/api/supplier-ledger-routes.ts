import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApproverVerifier, CounterApproval } from '../../auth/approver-check.js';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import { requestMeta } from '../../http/request-meta.js';
import type { SupplierLedgerService } from '../application/supplier-ledger-service.js';
import { SUPPLIER_PAYMENT_SUMMARY_HEADER } from '../domain/supplier-ledger.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';

export const sendCsv = (reply: FastifyReply, csv: { filename: string; body: string }) =>
  reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${csv.filename}"`).send(csv.body);

/**
 * Mahir 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 5): supplier payments, balances and statement. No
 * PATCH / DELETE: a payment is decided, cleared or reversed by its own record, never edited. `verifier`: Identity's
 * check of the Owner's password (absent without Identity: 503 APPROVER_CHECK_UNAVAILABLE).
 */
export function registerSupplierLedgerRoutes(
  app: FastifyInstance, service: SupplierLedgerService, authProvider: AuthContextProvider, verifier?: ApproverVerifier,
): void {
  const caller = async (request: FastifyRequest) => requireAuthenticated(await authProvider(request));
  const key = (request: FastifyRequest) => request.headers['idempotency-key'];
  const counter = (request: FastifyRequest): CounterApproval => ({ verifier, meta: requestMeta(request) });

  app.get('/api/inventory/supplier-payments/options', async request => service.options(await caller(request)));
  app.get('/api/inventory/supplier-payments', async (request, reply) => {
    const { page, summary } = await service.list(request.query, await caller(request));
    if (summary) setSummaryHeader(reply, SUPPLIER_PAYMENT_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });
  app.get('/api/inventory/supplier-payments/export.csv', async (request, reply) => sendCsv(reply, await service.exportCsv(request.query, await caller(request))));
  app.get<{ Params: { id: string } }>('/api/inventory/supplier-payments/:id', async request => service.get(request.params.id, await caller(request)));
  app.post('/api/inventory/supplier-payments', async (request, reply) =>
    reply.code(201).send(await service.create(request.body, await caller(request), key(request), counter(request))));
  app.post<{ Params: { id: string } }>('/api/inventory/supplier-payments/:id/decision', async request =>
    service.decide(request.params.id, undefined, request.body, await caller(request), key(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/supplier-payments/:id/reversal', async (request, reply) =>
    reply.code(201).send(await service.reverse(request.params.id, request.body, await caller(request), key(request), counter(request))));
  app.post<{ Params: { id: string; reversalId: string } }>('/api/inventory/supplier-payments/:id/reversal/:reversalId/decision', async request =>
    service.decide(request.params.id, request.params.reversalId, request.body, await caller(request), key(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/supplier-payments/:id/cheque', async request =>
    service.cheque({ payment: request.params.id }, request.body, await caller(request), key(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/supplier-payments/receiving/:id/cheque', async request =>
    service.cheque({ bill: request.params.id }, request.body, await caller(request), key(request)));

  app.get('/api/inventory/supplier-balances', async request => service.balances(request.query, await caller(request)));
  app.get('/api/inventory/supplier-balances/export.csv', async (request, reply) => sendCsv(reply, await service.balancesCsv(request.query, await caller(request))));
  app.get<{ Params: { id: string } }>('/api/inventory/supplier-balances/:id/total', async request => service.total(request.params.id, await caller(request)));
  app.get<{ Params: { id: string } }>('/api/inventory/supplier-balances/:id/statement', async request =>
    service.statement(request.params.id, request.query, await caller(request)));
  app.get<{ Params: { id: string } }>('/api/inventory/supplier-balances/:id/statement.csv', async (request, reply) =>
    sendCsv(reply, await service.statementCsv(request.params.id, request.query, await caller(request))));
  app.get<{ Params: { id: string } }>('/api/inventory/supplier-balances/:id/opening', async request =>
    service.openings(request.params.id, await caller(request)));
  app.post<{ Params: { id: string } }>('/api/inventory/supplier-balances/:id/opening', async (request, reply) =>
    reply.code(201).send(await service.saveOpening(request.params.id, request.body, await caller(request), key(request))));
}
