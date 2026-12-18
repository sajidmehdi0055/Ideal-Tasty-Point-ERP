import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import type { BranchNamedListService } from '../application/branch-named-list-service.js';
import type { ItemCategory } from '../domain/item-category.js';
import { registerBranchNamedListRoutes } from './branch-named-list-routes.js';

/** Mahir 4.1 (contract 5.1): item categories of the caller's branch; never deleted (switched off). A branch named list. */
export function registerItemCategoryRoutes(app: FastifyInstance, service: BranchNamedListService<ItemCategory>, authProvider: AuthContextProvider) {
  registerBranchNamedListRoutes(app, '/api/inventory/item-categories', service, authProvider);
}
