import { z } from 'zod';
import { boolParam, requiredText } from '../../platform/validation/schemas.js';
import { urduText } from '../../platform/text/plain-text.js';
import { defaultPriceSchema, kitchenLevelsSchema, levelQuantitySchema, type ItemKitchenLevel, type ItemLevels, type KitchenLevelInput } from './item-levels.js';
import { checkShelfLife, shelfLifeFields, type ShelfLifeUnit } from './shelf-life.js';

export const PRIMARY_ITEM_TYPES = [
  'RAW_MATERIAL', 'WIP_SEMI_FINISHED', 'FINISHED_SELLING_PRODUCT', 'DIRECT_PURCHASE_SALE',
] as const;

/** The item keys; itemInputSchema / itemPatchSchema add the cross-key checks (Zod cannot make a refined object partial). */
const itemFieldsSchema = z.object({
  item_name: requiredText,
  primary_item_type: z.enum(PRIMARY_ITEM_TYPES),
  base_uom: requiredText,
  // Explicit "Generic / No Brand" is the approved non-branded value.
  brand: requiredText,
  // ADR-0019 D-01 "Needs approval before sending to a kitchen" (default No).
  // Setting it needs item.edit, also on create (checked by the service).
  needs_kitchen_approval: z.boolean().optional(),
  // PUR-1 (pur-1-contract.md 9.4, PKQ-78): optional Urdu name, POS urduText rules (empty -> null).
  name_ur: urduText(120).optional(),
  // Mahir 4.1 (contract 5.2): one optional category of the branch; null removes it.
  category_id: z.uuid().nullable().optional(),
  // Mahir 4.1 (D-6): stock levels in the base unit; null removes one. Setting them needs item.edit.
  alert_qty: levelQuantitySchema('alert_qty').optional(),
  reorder_qty: levelQuantitySchema('reorder_qty').optional(),
  max_qty: levelQuantitySchema('max_qty').optional(),
  // Mahir 4.1 (D-3, D-9): Rs per base unit; setting it needs item.edit and item.cost.view.
  default_price: defaultPriceSchema.optional(),
  // Mahir 5.6 (contract 1.2, 4): shelf life, value and unit together; setting it needs item.edit.
  ...shelfLifeFields,
}).strict();

export const itemInputSchema = itemFieldsSchema.superRefine(checkShelfLife);

// Mahir 6.9 (contract 5): the levels per kitchen, only on an existing item; needs item.edit and stock.view.
export const itemPatchSchema = itemFieldsSchema.partial().extend({ kitchen_levels: kitchenLevelsSchema.optional() }).superRefine(checkShelfLife).refine(
  value => Object.values(value).some(field => field !== undefined), 'At least one editable field is required',
);
export const itemIdSchema = z.uuid();

/** GET /api/inventory/items: default and maximum number of items returned per request. */
export const ITEM_LIST_DEFAULT_LIMIT = 200;
export const ITEM_LIST_MAX_LIMIT = 500;
export const ITEM_SEARCH_MAX_LENGTH = 100;
export const itemListQuerySchema = z.object({
  // Blank search means "no filter". Matched case-insensitively against item_name OR item_code.
  search: z.string().trim().max(ITEM_SEARCH_MAX_LENGTH)
    .refine(value => !value.includes('\u0000'), 'NUL characters are invalid')
    .transform(value => value === '' ? undefined : value).optional(),
  active: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
  limit: z.string().regex(/^[0-9]+$/, 'limit must be a positive integer').transform(Number)
    .pipe(z.number().int().min(1).max(ITEM_LIST_MAX_LIMIT)).default(ITEM_LIST_DEFAULT_LIMIT),
  // Mahir 4.1 (5.2): items of one category; `levels=true` adds each item's levels (needs stock.view).
  category_id: z.uuid().optional(),
  levels: z.enum(['true', 'false']).transform(value => value === 'true').optional(),
}).strict();
/** GET /api/inventory/items/:id: `levels=true` adds the item's levels, `kitchen_levels=true` (Mahir 6.9) those per kitchen (stock.view). */
export const itemGetQuerySchema = itemListQuerySchema.pick({ levels: true }).extend({ kitchen_levels: boolParam.optional() });
export type ItemListQuery = z.infer<typeof itemListQuerySchema>;
export type ItemInput = z.infer<typeof itemInputSchema>;
/** What an item PATCH may change. */
export type ItemPatch = Partial<ItemInput> & { kitchen_levels?: KitchenLevelInput[] };
type ItemSettingKey = 'needs_kitchen_approval' | 'name_ur' | 'category_id' | 'alert_qty' | 'reorder_qty' | 'max_qty' | 'default_price'
  | 'shelf_life_value' | 'shelf_life_unit';
export interface Item extends Omit<ItemInput, ItemSettingKey> {
  needs_kitchen_approval: boolean;
  /** PUR-1 (9.4): the item's Urdu name, null when it has none. */
  name_ur: string | null;
  /** Mahir 4.1 (5.2): category and levels (base unit); null when not set. */
  category_id: string | null;
  category_name: string | null;
  alert_qty: string | null;
  reorder_qty: string | null;
  max_qty: string | null;
  /** Mahir 5.6 (4): the shelf life, both null when the item has none. */
  shelf_life_value: number | null;
  shelf_life_unit: ShelfLifeUnit | null;
  /** Only for callers with item.cost.view (key absent otherwise). */
  default_price?: string | null | undefined;
  /** Only with `levels=true` (stock.view). */
  levels?: ItemLevels;
  /** Mahir 6.9: only with `kitchen_levels=true` (stock.view) or when the PATCH set them; the kitchens the caller may see. */
  kitchen_levels?: ItemKitchenLevel[];
  id: string;
  item_code: string;
  branch_id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}
