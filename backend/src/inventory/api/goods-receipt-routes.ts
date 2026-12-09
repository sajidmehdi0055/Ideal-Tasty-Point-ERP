import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { GoodsReceiptService } from '../application/goods-receipt-service.js';
import { RECEIPT_SUMMARY_HEADER } from '../domain/goods-receipt.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';

export function registerGoodsReceiptRoutes(app: FastifyInstance, service: GoodsReceiptService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/receipts', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context, request.headers['idempotency-key']));
  });

  // Receipts are create-only: no PATCH/DELETE. A wrong quantity is corrected
  // with a stock ADJUSTMENT carrying a reason (owner decision, ADR-0009 O-04).
  // ADR-0021 (A5): optional paging (limit / cursor -> X-Next-Cursor) and server filters;
  // summary=true adds X-Receipt-Summary (tiles).
  app.get('/api/inventory/receipts', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    if (summary) setSummaryHeader(reply, RECEIPT_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/receipts/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });
}
