import type { AuthContext } from '../../auth/context.js';
import type { InventorySettings, InventorySettingsPatch } from '../domain/inventory-settings.js';

/** The caller's branch Inventory settings (mahir-5.6-expiry-label-contract.md 4). */
export interface InventorySettingsRepository {
  get(auth: AuthContext): Promise<InventorySettings>;
  /** Writes and audits the changed keys only; equal to the stored values -> nothing written. */
  update(patch: InventorySettingsPatch, auth: AuthContext): Promise<InventorySettings>;
}
