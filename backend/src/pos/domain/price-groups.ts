import { z } from 'zod';
import { nameText, urduText } from '../../platform/text/plain-text.js';
import type { BulkItem, BulkSize } from './bulk-edit.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { idSchema, moneyText, paisa, sortOrder } from './schemas.js';

/**
 * Mahir parity slice 3.6b (docs/engineering/mahir-3.6b-price-groups-contract.md): the request shapes of the price
 * groups and their prices per size and (3.6c, PKQ-135) per add-on, and the pure rules (order types sorted as the database stores them, the G-3
 * overlap). The selling rule itself is `sellingPrice` in cart.ts (one per side).
 */

/** Group names and Urdu names: 1 … 40 characters (as variants). */
export const PRICE_GROUP_NAME_MAX = 40;
/** P-5: entries per save (as PUT /prices). */
export const PRICE_GROUP_MAX_CHANGES = 500;

/** The order types of a group in the database's order ("C" order: pos_price_group_types_ok). */
export const sortOrderTypes = (types: readonly OrderType[]): OrderType[] => [...types].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

const orderTypes = z.array(z.enum(ORDER_TYPES)).max(ORDER_TYPES.length)
  .refine(types => new Set(types).size === types.length, 'order_types: each order type once')
  .transform(sortOrderTypes);

/** P-2: a new group (on by default, DEFAULT (Master)). */
export const priceGroupCreateSchema = z.object({
  name: nameText(PRICE_GROUP_NAME_MAX),
  name_ur: urduText(PRICE_GROUP_NAME_MAX).optional(),
  order_types: orderTypes,
  active: z.boolean().optional(),
  sort_order: sortOrder.optional(),
}).strict();
export type PriceGroupCreate = z.infer<typeof priceGroupCreateSchema>;

/** P-3: any field, at least one. */
export const priceGroupPatchSchema = z.object({
  name: nameText(PRICE_GROUP_NAME_MAX).optional(),
  name_ur: urduText(PRICE_GROUP_NAME_MAX).optional(),
  order_types: orderTypes.optional(),
  active: z.boolean().optional(),
  sort_order: sortOrder.optional(),
}).strict().refine(value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required');
export type PriceGroupPatch = z.infer<typeof priceGroupPatchSchema>;

/** A group price as sent: a price, or null (empty: the normal price applies). */
const groupPrice = moneyText.nullable();

/** What a group price is the price of: a size (3.6b) or an add-on (3.6c, PKQ-135), exactly one. */
export type PriceGroupTarget = { group_id: string; size_id: string; addon_id?: undefined } | { group_id: string; addon_id: string; size_id?: undefined };
/** The key of a group price target (one per group and size / add-on). */
export const targetKey = (target: { group_id: string; size_id?: string | undefined; addon_id?: string | undefined }): string =>
  target.size_id !== undefined ? `${target.group_id}:size:${target.size_id}` : `${target.group_id}:addon:${target.addon_id}`;
/** The target as answered: `{ group_id, size_id }` or `{ group_id, addon_id }`. */
export const targetOf = (target: { group_id: string; size_id?: string | undefined; addon_id?: string | undefined }): PriceGroupTarget =>
  target.size_id !== undefined ? { group_id: target.group_id, size_id: target.size_id } : { group_id: target.group_id, addon_id: target.addon_id! };

/**
 * P-5: many group prices in one save, each group + size (or group + add-on, 3.6c) once, with the value the screen
 * showed. Each entry names exactly one of `size_id` / `addon_id`.
 */
export const priceGroupPricesSchema = z.object({
  changes: z.array(z.object({
    group_id: idSchema,
    size_id: idSchema.optional(),
    addon_id: idSchema.optional(),
    price: groupPrice,
    expected_price: groupPrice,
  }).strict().refine(change => (change.size_id === undefined) !== (change.addon_id === undefined), 'Each change names exactly one of size_id, addon_id'))
    .min(1).max(PRICE_GROUP_MAX_CHANGES).refine(
      changes => new Set(changes.map(targetKey)).size === changes.length,
      'changes: each group and size (or add-on) once',
    ),
}).strict();
export type PriceGroupPrices = z.infer<typeof priceGroupPricesSchema>;

/** Two group prices (or empties) are the same amount. */
export const sameGroupPrice = (a: string | null, b: string | null): boolean => (a === null || b === null ? a === b : paisa(a) === paisa(b));

/** G-3: the order types of `types` already in another active group (the first such group), else null. */
export function takenOrderTypes(
  types: readonly OrderType[], others: readonly Pick<PriceGroup, 'id' | 'name' | 'order_types' | 'active'>[],
): { order_types: OrderType[]; group: { id: string; name: string } } | null {
  for (const other of others) {
    if (!other.active) continue;
    const taken = types.filter(type => other.order_types.includes(type));
    if (taken.length > 0) return { order_types: taken, group: { id: other.id, name: other.name } };
  }
  return null;
}

/** P-1: one group. */
export interface PriceGroup {
  id: string; name: string; name_ur: string | null; order_types: OrderType[]; active: boolean; sort_order: number;
  /** How many sizes have a (non-empty) price in this group. */
  price_count: number;
  created_at: string; updated_at: string;
}

/** P-4: a 3.6a grid size with its non-empty group prices by group id. */
export interface PriceGroupGridSize extends BulkSize { group_prices: Record<string, string> }
export interface PriceGroupGridItem extends Omit<BulkItem, 'sizes'> { sizes: PriceGroupGridSize[] }
/** P-4 (3.6c): an add-on with its normal price and its non-empty group prices by group id. */
export interface PriceGroupGridAddon { id: string; name: string; name_ur: string | null; price: string; active: boolean; group_prices: Record<string, string> }
/** P-4 (3.6c): an add-on group with all its add-ons (not narrowed by the item filters). */
export interface PriceGroupGridAddonGroup { id: string; name: string; name_ur: string | null; active: boolean; addons: PriceGroupGridAddon[] }
export interface PriceGroupGrid { groups: PriceGroup[]; rows: PriceGroupGridItem[]; truncated: boolean; addon_groups: PriceGroupGridAddonGroup[] }

/** P-5: the answer. */
export interface PriceGroupPricesResult {
  menu_version: string;
  changed: (PriceGroupTarget & { old_price: string | null; new_price: string | null })[];
  unchanged: PriceGroupTarget[];
}
