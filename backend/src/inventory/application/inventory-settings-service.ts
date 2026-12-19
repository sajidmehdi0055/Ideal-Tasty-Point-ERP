import { hasPermission, requireAuthenticated, requirePermission } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { inventorySettingsPatchSchema, type InventorySettings } from '../domain/inventory-settings.js';
import type { InventorySettingsRepository } from './inventory-settings-repository.js';

/**
 * Mahir 5.6 (contract 2, DEFAULT D-1): seen with production.batch.view or item.edit; changed with item.edit.
 * No new permission code.
 */
export class InventorySettingsService {
  constructor(private readonly repository: InventorySettingsRepository) {}

  get(context: unknown): Promise<InventorySettings> {
    const auth = requireAuthenticated(context);
    if (!hasPermission(auth, 'production.batch.view') && !hasPermission(auth, 'item.edit')) {
      throw new AppError(403, 'FORBIDDEN', 'This action needs the permission "production.batch.view" or "item.edit"');
    }
    return this.repository.get(auth);
  }

  update(context: unknown, body: unknown): Promise<InventorySettings> {
    const auth = requirePermission(context, 'item.edit');
    return this.repository.update(inventorySettingsPatchSchema.parse(body), auth);
  }
}
