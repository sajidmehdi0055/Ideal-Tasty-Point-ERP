import { z } from 'zod';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText } from '../../inventory/domain/paging.js';

/**
 * Request schemas of POS-1 (docs/engineering/pos-1-contract.md 5.1 – 5.6).
 * Every object is strict (unknown property -> 400 VALIDATION_ERROR).
 */

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const noControl = (value: string) => !CONTROL_CHARACTERS.test(value);
const CONTROL_MESSAGE = 'control characters are not allowed';

/** Required English text: trimmed, 1 … max characters. */
export const nameText = (max: number) => z.string().trim().min(1).max(max).refine(noControl, CONTROL_MESSAGE);
/** Optional Urdu text: trimmed, empty -> null, same max. */
export const urduText = (max: number) => z.string().trim().max(max).refine(noControl, CONTROL_MESSAGE)
  .transform(value => (value === '' ? null : value)).nullable();

export const PRICE_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;
/** A price as a decimal string (0 … 9 999 999.99), normalised to two decimals ("1700" -> "1700.00"). */
export const moneyText = z.string().regex(PRICE_PATTERN, 'must be a price such as "1250" or "1250.50" (0 … 9999999.99)')
  .transform(normaliseMoney);

export function normaliseMoney(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}

/** Money string -> integer paisa (exact; no floating point). */
export function paisa(value: string): bigint {
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
}

export const sortOrder = z.number().int().min(0).max(9999);
/** A uuid, lower-cased (ids are compared as text in the service). */
export const idSchema = z.uuid().transform(value => value.toLowerCase());
export const codeText = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$/, 'code: 1 … 20 letters, digits, ". _ / -", starting with a letter or digit').nullable();

const atLeastOne = <T extends Record<string, unknown>>(value: T) => Object.values(value).some(field => field !== undefined);
const AT_LEAST_ONE = 'At least one editable field is required';

/* ---------- lists ---------- */

const activeParam = z.enum(['true', 'false']).transform(value => value === 'true');
/** Keyset of the setup lists, categories and add-on groups: sort_order, lower(name), id. */
const orderedCursor = cursorParam(z.tuple([z.number().int().min(0).max(9999), z.string().max(400), z.uuid()]));

export const setupListQuerySchema = z.object({
  active: activeParam.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: orderedCursor.optional(),
}).strict();
export type SetupListQuery = z.infer<typeof setupListQuerySchema>;

export const itemListQuerySchema = z.object({
  kind: z.enum(['ITEM', 'DEAL']).optional(),
  category_id: idSchema.optional(),
  department_id: idSchema.optional(),
  active: activeParam.optional(),
  /** POS-2 (pos-2-contract.md 6.9): "not available today" items (false) to switch back. */
  available: activeParam.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([z.string().max(400), z.uuid()])).optional(),
}).strict();
export type ItemListQuery = z.infer<typeof itemListQuerySchema>;

const sizeKeyset = z.tuple([z.literal('SIZE'), z.string().max(400), z.uuid(), z.number().int().min(0).max(9999), z.string().max(400), z.uuid()]);
const addonKeyset = z.tuple([z.literal('ADDON'), z.number().int().min(0).max(9999), z.string().max(400), z.uuid(),
  z.number().int().min(0).max(9999), z.string().max(400), z.uuid()]);

export const priceListQuerySchema = z.object({
  target: z.enum(['SIZE', 'ADDON']).default('SIZE'),
  item_kind: z.enum(['ITEM', 'DEAL']).optional(),
  category_id: idSchema.optional(),
  active: activeParam.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.union([sizeKeyset, addonKeyset])).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.target === 'ADDON' && (value.item_kind !== undefined || value.category_id !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: 'item_kind and category_id apply to target=SIZE only' });
  }
  if (value.cursor && value.cursor[0] !== value.target) {
    ctx.addIssue({ code: 'custom', path: ['cursor'], message: 'cursor is not valid; use the X-Next-Cursor value of the previous page' });
  }
});
export type PriceListQuery = z.infer<typeof priceListQuerySchema>;

export const priceHistoryQuerySchema = z.object({
  size_id: idSchema.optional(),
  addon_id: idSchema.optional(),
  item_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(value => [value.size_id, value.addon_id, value.item_id].filter(id => id !== undefined).length === 1,
  { message: 'Give exactly one of size_id, addon_id or item_id', path: ['size_id'] });
export type PriceHistoryQuery = z.infer<typeof priceHistoryQuerySchema>;

/* ---------- departments, counters, tables, categories ---------- */

export const SETUP_NAME_MAX = { DEPARTMENT: 60, COUNTER: 40, TABLE: 40 } as const;
export type SetupKind = keyof typeof SETUP_NAME_MAX;

export const setupCreateSchema = (kind: SetupKind) => z.object({
  name: nameText(SETUP_NAME_MAX[kind]),
  sort_order: sortOrder.optional(),
}).strict();
export const setupPatchSchema = (kind: SetupKind) => z.object({
  name: nameText(SETUP_NAME_MAX[kind]).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
}).strict().refine(atLeastOne, AT_LEAST_ONE);
export type SetupCreate = { name: string; sort_order?: number | undefined };
export type SetupPatch = { name?: string | undefined; sort_order?: number | undefined; active?: boolean | undefined };

export const categoryCreateSchema = z.object({
  name: nameText(80),
  name_ur: urduText(80).optional(),
  sort_order: sortOrder.optional(),
}).strict();
export const categoryPatchSchema = z.object({
  name: nameText(80).optional(),
  name_ur: urduText(80).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
}).strict().refine(atLeastOne, AT_LEAST_ONE);
export type CategoryCreate = z.infer<typeof categoryCreateSchema>;
export type CategoryPatch = z.infer<typeof categoryPatchSchema>;

/* ---------- items and deals ---------- */

const sizeInput = z.object({
  name: nameText(40),
  name_ur: urduText(40).optional(),
  price: moneyText,
  sort_order: sortOrder.optional(),
}).strict();
export type SizeInput = z.infer<typeof sizeInput>;

/** Ids, each once. */
const uniqueIds = (max: number, label: string) => z.array(idSchema).max(max).refine(
  ids => new Set(ids).size === ids.length, `${label}: each id once`,
);

export const dealPartInput = z.object({
  id: idSchema.optional(),
  label: nameText(80),
  label_ur: urduText(80).optional(),
  quantity: z.number().int().min(1).max(99),
  kind: z.enum(['FIXED', 'CHOICE']),
  // FIXED exactly 1, CHOICE 2 … 30, each once: checked by the service (400 DEAL_PART_OPTIONS_INVALID).
  option_size_ids: z.array(idSchema).min(1).max(30),
}).strict();
export type DealPartInput = z.infer<typeof dealPartInput>;

const itemHeader = {
  code: codeText.optional(),
  name: nameText(120),
  name_ur: urduText(120).optional(),
  category_id: idSchema,
  sort_order: sortOrder.optional(),
};

export const createItemSchema = z.object({
  kind: z.literal('ITEM'),
  ...itemHeader,
  // Required for an ITEM: a missing or null value is 400 DEPARTMENT_REQUIRED (service), not a shape error.
  department_id: idSchema.nullable().optional(),
  sizes: z.array(sizeInput).min(1).max(20).refine(
    sizes => new Set(sizes.map(size => size.name.toLowerCase())).size === sizes.length, 'size names must differ (ignoring letter case)',
  ).optional(),
  price: moneyText.optional(),
  addon_group_ids: uniqueIds(20, 'addon_group_ids').optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.sizes === undefined) === (value.price === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['sizes'], message: 'Give either sizes or price (one price makes one size "Regular")' });
  }
});
export const createDealSchema = z.object({
  kind: z.literal('DEAL'),
  ...itemHeader,
  price: moneyText,
  parts: z.array(dealPartInput.omit({ id: true }).strict()).min(1).max(20),
}).strict();
export const createMenuItemSchema = z.discriminatedUnion('kind', [createItemSchema, createDealSchema]);
export type CreateItem = z.infer<typeof createItemSchema>;
export type CreateDeal = z.infer<typeof createDealSchema>;
export type CreateMenuItem = z.infer<typeof createMenuItemSchema>;

export const itemPatchSchema = z.object({
  code: codeText.optional(),
  name: nameText(120).optional(),
  name_ur: urduText(120).optional(),
  category_id: idSchema.optional(),
  department_id: idSchema.nullable().optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
}).strict().refine(atLeastOne, AT_LEAST_ONE);
export type ItemPatch = z.infer<typeof itemPatchSchema>;

export const sizeCreateSchema = sizeInput;
export const sizePatchSchema = z.object({
  name: nameText(40).optional(),
  name_ur: urduText(40).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
}).strict().refine(atLeastOne, AT_LEAST_ONE);
export type SizePatch = z.infer<typeof sizePatchSchema>;

export const addonGroupLinksSchema = z.object({ addon_group_ids: uniqueIds(20, 'addon_group_ids') }).strict();
export const dealPartsSchema = z.object({
  parts: z.array(dealPartInput).min(1).max(20).refine(parts => {
    const ids = parts.map(part => part.id).filter(id => id !== undefined);
    return new Set(ids).size === ids.length;
  }, 'parts: each part id once'),
}).strict();

/* ---------- add-on groups, add-ons, prices ---------- */

const addonInput = z.object({
  name: nameText(80),
  name_ur: urduText(80).optional(),
  price: moneyText,
  sort_order: sortOrder.optional(),
}).strict();
export type AddonInput = z.infer<typeof addonInput>;

export const addonGroupCreateSchema = z.object({
  name: nameText(80),
  name_ur: urduText(80).optional(),
  sort_order: sortOrder.optional(),
  addons: z.array(addonInput).max(50).refine(
    addons => new Set(addons.map(addon => addon.name.toLowerCase())).size === addons.length, 'add-on names must differ (ignoring letter case)',
  ).optional(),
}).strict();
export type AddonGroupCreate = z.infer<typeof addonGroupCreateSchema>;
export const addonGroupPatchSchema = categoryPatchSchema;
export type AddonGroupPatch = z.infer<typeof addonGroupPatchSchema>;
export const addonCreateSchema = addonInput;
export const addonPatchSchema = z.object({
  name: nameText(80).optional(),
  name_ur: urduText(80).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
}).strict().refine(atLeastOne, AT_LEAST_ONE);
export type AddonPatch = z.infer<typeof addonPatchSchema>;

export const priceChangesSchema = z.object({
  changes: z.array(z.object({
    target: z.enum(['SIZE', 'ADDON']),
    id: idSchema,
    price: moneyText,
    expected_price: moneyText,
  }).strict()).min(1).max(500).refine(
    changes => new Set(changes.map(change => `${change.target}:${change.id}`)).size === changes.length,
    'changes: each target and id once',
  ),
}).strict();
export type PriceChanges = z.infer<typeof priceChangesSchema>;
