import type { FastifyInstance } from 'fastify';
import type { AuthContextProvider } from '../../auth/context.js';
import type { InventorySettingsService } from '../application/inventory-settings-service.js';

/** Mahir 5.6 (docs/engineering/mahir-5.6-expiry-label-contract.md 4): the branch's Inventory settings. No DELETE. */
export function registerInventorySettingsRoutes(app: FastifyInstance, service: InventorySettingsService, authProvider: AuthContextProvider) {
  app.get('/api/inventory/settings', async request => service.get(await authProvider(request)));
  app.patch('/api/inventory/settings', async request => service.update(await authProvider(request), request.body));
}
