import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { PurchaseRecordService } from '../application/purchase-record-service.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';
import { sendCsv } from './supplier-ledger-routes.js';
import { PURCHASE_SUMMARY_HEADER } from '../domain/purchase-record.js';

export function registerPurchaseRecordRoutes(app: FastifyInstance, service: PurchaseRecordService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/purchases', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context));
  });

  // Read-only, create-only entity: no PATCH route exists. Correcting/reversing
  // a purchase record is an explicitly deferred, undecided business rule.
  // ADR-0021: display fields on every row; optional paging (limit / cursor ->
  // X-Next-Cursor) and server filters. Without limit / cursor: whole history,
  // as before. `summary=true` adds the tiles' figures as an X-Purchase-Summary
  // header, so the screen needs one request.
  app.get('/api/inventory/purchases', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    if (summary) setSummaryHeader(reply, PURCHASE_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  app.get('/api/inventory/purchases/rate-comparison', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.rateComparison(request.query, context);
  });

  // Mahir 4.4 Part B (contract 4): the same comparison as a file.
  app.get('/api/inventory/purchases/rate-comparison/export.csv', async (request, reply) =>
    sendCsv(reply, await service.rateComparisonCsv(request.query, requireAuthenticated(await authProvider(request)))));
}
