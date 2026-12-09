import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { RequisitionService } from '../application/requisition-service.js';

// ADR-0019 D-03: kitchen demands. No PATCH/DELETE route: a demand is never
// edited after saving (cancel and make it again) and never deleted.
export function registerRequisitionRoutes(app: FastifyInstance, service: RequisitionService, authProvider: AuthContextProvider) {
  app.post('/api/inventory/requisitions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return reply.code(201).send(await service.create(request.body, context));
  });

  app.get('/api/inventory/requisitions', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.list(request.query, context);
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
