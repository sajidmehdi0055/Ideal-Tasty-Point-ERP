import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { RecipeService } from '../application/recipe-service.js';
import { sendPage } from './paging-reply.js';

/**
 * RCP-1 recipes and the Owner's approval of recipe changes
 * (docs/engineering/rcp-1-prd-0-contract.md 8.3, 8.4). No DELETE route:
 * nothing of a recipe is ever deleted (3.22). The decision route is a P1a
 * notification action (notifications/api/action-audit.ts).
 */
export function registerRecipeRoutes(app: FastifyInstance, service: RecipeService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/recipes', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.list(request.query, context));
  });

  app.get('/api/inventory/recipes/summary', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.summary(context);
  });

  app.get<{ Params: { id: string } }>('/api/inventory/recipes/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.detail(request.params.id, context);
  });

  app.put<{ Params: { id: string } }>('/api/inventory/recipes/:id', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { result, replay } = await service.save(request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return result;
  });

  app.get<{ Params: { id: string } }>('/api/inventory/recipes/:id/versions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.versions(request.params.id, request.query, context));
  });

  app.get<{ Params: { id: string } }>('/api/inventory/recipe-versions/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.review(request.params.id, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/recipe-versions/:id/decision', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.decide(request.params.id, request.body, context);
  });

  app.post<{ Params: { id: string } }>('/api/inventory/recipe-versions/:id/withdraw', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.withdraw(request.params.id, request.body, context);
  });

  app.get('/api/inventory/recipe-changes', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.changes(request.query, context));
  });

  app.get('/api/inventory/recipe-rates', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.rates(request.query, context);
  });
}
