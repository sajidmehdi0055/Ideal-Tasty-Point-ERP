import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { PurchaseReturnService } from '../application/purchase-return-service.js';
import { PURCHASE_RETURN_SUMMARY_HEADER } from '../domain/purchase-return.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';

/**
 * Mahir 4.3 (mahir-4.3-purchase-demand-return-contract.md 5.3): purchase returns. No PATCH / DELETE: a return is
 * never edited or deleted (insert-only; a reversal is PKQ-147, not in 4.3).
 */
export function registerPurchaseReturnRoutes(app: FastifyInstance, service: PurchaseReturnService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/purchase-returns/draft', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.draft(request.query, context);
  });

  app.post('/api/inventory/purchase-returns', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context, request.headers['idempotency-key']));
  });

  app.get('/api/inventory/purchase-returns', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    if (summary) setSummaryHeader(reply, PURCHASE_RETURN_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/purchase-returns/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });
}
