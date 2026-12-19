import { z } from 'zod';

/**
 * Mahir parity slice 5.6 (docs/engineering/mahir-5.6-expiry-label-contract.md 1.1, 2, 4; PKQ-112): the Inventory
 * settings of a branch, one row made on the first change; no row = every default (the expiry label OFF).
 * Later Inventory switches add a key here.
 */
export const INVENTORY_SETTING_KEYS = ['expiry_label_enabled'] as const;
export type InventorySettingKey = typeof INVENTORY_SETTING_KEYS[number];

export interface InventorySettingValues { expiry_label_enabled: boolean }
export const INVENTORY_SETTING_DEFAULTS: Readonly<InventorySettingValues> = { expiry_label_enabled: false };

export interface InventorySettings extends InventorySettingValues {
  updated_at: string | null;
  updated_by: { id: string; name: string } | null;
}

/** PATCH /api/inventory/settings: at least one key. */
export const inventorySettingsPatchSchema = z.object({
  expiry_label_enabled: z.boolean().optional(),
}).strict().refine(value => INVENTORY_SETTING_KEYS.some(key => value[key] !== undefined), 'Send at least one setting');
export type InventorySettingsPatch = z.infer<typeof inventorySettingsPatchSchema>;
