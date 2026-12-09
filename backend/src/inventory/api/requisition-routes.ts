import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { RequisitionService } from '../application/requisition-service.js';
import { REQUISITION_SUMMARY_HEADER } from '../domain/requisition.js';
import { sendPage, setSummaryHeader } from './paging-reply.js';

// ADR-0019 D-03: kitchen demands. No PATCH/DELETE route: a demand is never
// edited after saving (cancel and make it again) and never deleted.
export function registerRequisitionRoutes(app: FastifyInstance, service: RequisitionService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/requisitions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context));
  });

  // ADR-0021 (A7): optional search / paging; summary=true adds X-Requisition-Summary (tab counts).
  app.get('/api/inventory/requisitions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { page, summary } = await service.list(request.query, context);
    if (summary) setSummaryHeader(reply, REQUISITION_SUMMARY_HEADER, summary);
    return sendPage(reply, page);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/requisitions/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.get(request.params.id, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/requisitions/:id/decisions', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.decide(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/requisitions/:id/send', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.send(request.params.id, request.body, context));
  });

  app.post<{ Params: { id: string } }>('/api/inventory/requisitions/:id/close-lines', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.closeLines(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/requisitions/:id/cancel', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.cancel(request.params.id, request.body, context);
  });
}
