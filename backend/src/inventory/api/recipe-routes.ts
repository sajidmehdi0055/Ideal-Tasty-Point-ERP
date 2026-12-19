import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import { requireAuthenticated } from '../../auth/context.js';
import type { RecipeService } from '../application/recipe-service.js';
import { registerBranchNamedListRoutes } from './branch-named-list-routes.js';
import { sendPage } from './paging-reply.js';

/**
 * RCP-1 recipes and the Owner's approval of recipe changes
 * (docs/engineering/rcp-1-prd-0-contract.md 8.3, 8.4). No DELETE route:
 * nothing of a recipe is ever deleted (3.22). The decision route is a P1a
 * notification action (notifications/api/action-audit.ts).
 *
 * Mahir 5.3 (docs/engineering/mahir-5.3-batch-recipe-contract.md 3): the batch
 * recipe of a WIP item at /batch-recipes/:itemId (detail, save, versions) uses
 * the same service methods with the target kind BATCH; its versions are
 * reviewed, decided and withdrawn through the recipe-versions routes.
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
    return service.detail('MENU', request.params.id, context);
  });

  app.put<{ Params: { id: string } }>('/api/inventory/recipes/:id', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { result, replay } = await service.save('MENU', request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return result;
  });

  app.get<{ Params: { id: string } }>('/api/inventory/recipes/:id/versions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.versions('MENU', request.params.id, request.query, context));
  });

  app.get<{ Params: { id: string } }>('/api/inventory/batch-recipes/:id', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.detail('BATCH', request.params.id, context);
  });

  app.put<{ Params: { id: string } }>('/api/inventory/batch-recipes/:id', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    const { result, replay } = await service.save('BATCH', request.params.id, request.body, request.headers['idempotency-key'], context);
    if (replay) reply.header('idempotent-replay', 'true');
    return result;
  });

  app.get<{ Params: { id: string } }>('/api/inventory/batch-recipes/:id/versions', async (request, reply) => {
    const context = requireAuthenticated(await authProvider(request));
    return sendPage(reply, await service.versions('BATCH', request.params.id, request.query, context));
  });

  // 5.2 (mahir-5.2-recipe-tools-contract.md 3.1): recipe groups and the group of a recipe (no version, no approval).
  registerBranchNamedListRoutes(app, '/api/inventory/recipe-groups', service.groups(), authProvider);

  app.put<{ Params: { id: string } }>('/api/inventory/recipes/:id/group', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.setGroup('MENU', request.params.id, request.body, context);
  });

  app.put<{ Params: { id: string } }>('/api/inventory/batch-recipes/:id/group', async request => {
    const context = requireAuthenticated(await authProvider(request));
    return service.setGroup('BATCH', request.params.id, request.body, context);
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
