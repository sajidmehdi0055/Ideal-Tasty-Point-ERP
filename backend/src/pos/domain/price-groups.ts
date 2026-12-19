import { z } from 'zod';
import { nameText, urduText } from '../../platform/text/plain-text.js';
import type { BulkItem, BulkSize } from './bulk-edit.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { idSchema, moneyText, paisa, sortOrder } from './schemas.js';

/**
 * Mahir parity slice 3.6b (docs/engineering/mahir-3.6b-price-groups-contract.md): the request shapes of the price
 * groups and their prices per size, and the pure rules (order types sorted as the database stores them, the G-3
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

/** P-5: many group prices in one save, each group + size once, with the value the screen showed. */
export const priceGroupPricesSchema = z.object({
  changes: z.array(z.object({
    group_id: idSchema,
    size_id: idSchema,
    price: groupPrice,
    expected_price: groupPrice,
  }).strict()).min(1).max(PRICE_GROUP_MAX_CHANGES).refine(
    changes => new Set(changes.map(change => `${change.group_id}:${change.size_id}`)).size === changes.length,
    'changes: each group and size once',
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
export interface PriceGroupGrid { groups: PriceGroup[]; rows: PriceGroupGridItem[]; truncated: boolean }

/** P-5: the answer. */
export interface PriceGroupPricesResult {
  menu_version: string;
  changed: { group_id: string; size_id: string; old_price: string | null; new_price: string | null }[];
  unchanged: { group_id: string; size_id: string }[];
}
