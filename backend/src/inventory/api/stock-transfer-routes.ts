import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import { TRANSFER_SUMMARY_HEADER } from '../domain/stock-transfer.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';
import { sendCsv } from './supplier-ledger-routes.js';
import type { StockTransferService } from '../application/stock-transfer-service.js';

// ADR-0011: Owner/Manager only (existing pattern). No PATCH/DELETE route: a
// transfer is received or cancelled (before receipt), never edited or deleted.
export function registerStockTransferRoutes(app: FastifyInstance, service: StockTransferService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/transfers', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.send(request.body, context));
  });

  // ADR-0021 (A6): optional paging / filters; summary=true adds X-Transfer-Summary.
  app.get('/api/inventory/transfers', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    if (summary) setSummaryHeader(reply, TRANSFER_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  // Mahir 4.5 (mahir-4.5-issuance-contract.md 4.1b, 4.1c): per item, per department pair, and the CSV of each view.
  app.get('/api/inventory/transfers/by-item', async request => service.byItem(request.query, requireAuthenticated(await authProvider(request))));
  app.get('/api/inventory/transfers/by-pair', async request => service.byPair(request.query, requireAuthenticated(await authProvider(request))));
  app.get('/api/inventory/transfers/export.csv', async (request, reply) =>
    sendCsv(reply, await service.exportCsv(request.query, requireAuthenticated(await authProvider(request)))));

  app.get<{ Params: { id: string } }>('/api/inventory/transfers/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/transfers/:id/receive', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.receive(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/transfers/:id/cancel', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.cancel(request.params.id, request.body, context);
  });
}
