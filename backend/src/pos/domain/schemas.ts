import { z } from 'zod';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText } from '../../inventory/domain/paging.js';

/**
 * Request schemas of POS-1 (docs/engineering/pos-1-contract.md 5.1 – 5.6).
 * Every object is strict (unknown property -> 400 VALIDATION_ERROR).
 */

/*
 * The POS text rules (contract 5.1; POS-1 re-check, pos-2-contract 19; review
 * fix S-MINOR-1, 20; POS-3 C-a … C-d) live in platform/text/plain-text.ts
 * since PUR-1 (pur-1-contract.md 5); re-exported here unchanged.
 */
export {
  REFUSED_CHARACTERS, noRefused, refusedMessage, REFUSED_MESSAGE, hasVisible, stripEdgeJoiners, nameText, urduText,
} from '../../platform/text/plain-text.js';
import { paisa } from '../../platform/text/money.js';
import { nameText, urduText } from '../../platform/text/plain-text.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { sellTimingSchema } from './timing.js';

/**
 * The characters a name key ignores: every Default_Ignorable_Code_Point and
 * every format character (\p{Cf}) of Unicode 17 (Node 24), written out so it
 * is exactly the class of the database's pos_name_key() (migration
 * 202612140005; a unit test checks it against the two properties, an
 * integration test against the database).
 */
export const KEY_IGNORED = /[\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890\u0891\u08e2\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu;
/**
 * The characters a name key reads as one plain space (C-a, C-b): every space
 * separator (\p{Zs}) other than U+0020 and the Braille blank U+2800.
 */
export const KEY_SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u2800\u3000]/gu;
/**
 * The comparison key of a name, as the database's pos_name_key() (migration
 * 202612140005): without default-ignorable and format characters (ZWNJ / ZWJ /
 * LRM / RLM included), space characters as one plain space, runs of spaces as
 * one, no space at either end, NFC, lower case.
 */
export const nameKey = (value: string) => value.replace(KEY_IGNORED, '').replace(KEY_SPACES, ' ').replace(/ {2,}/g, ' ')
  .replace(/^ +| +$/g, '').normalize('NFC').toLowerCase();
export const PRICE_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;
/** A price as a decimal string (0 … 9 999 999.99), normalised to two decimals ("1700" -> "1700.00"). */
export const moneyText = z.string().regex(PRICE_PATTERN, 'must be a price such as "1250" or "1250.50" (0 … 9999999.99)')
  .transform(normaliseMoney);

export function normaliseMoney(value: string): string {
  const [whole, fraction = ''] = value.split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}

/** Money string -> integer paisa (exact; no floating point); one definition in platform/text/money. */
export { paisa };

export const sortOrder = z.number().int().min(0).max(9999);
/** A uuid, lower-cased (ids are compared as text in the service); one definition in platform/validation. */
export { idSchema };
export const codeText = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,19}$/, 'code: 1 … 20 letters, digits, ". _ / -", starting with a letter or digit').nullable();

const atLeastOne = <T extends Record<string, unknown>>(value: T) => Object.values(value).some(field => field !== undefined);
const AT_LEAST_ONE = 'At least one editable field is required';

/* ---------- lists ---------- */

const activeParam = z.enum(['true', 'false']).transform(value => value === 'true');
/**
 * A text part of a cursor. A NUL cannot be sent to PostgreSQL (it answered 500),
 * so a forged cursor holding one is refused like any other broken cursor (400).
 */
const CURSOR_MESSAGE = 'cursor is not valid; use the X-Next-Cursor value of the previous page';
const cursorText = z.string().max(400).refine(value => !value.includes('\u0000'), CURSOR_MESSAGE);
/** Keyset of the setup lists, categories and add-on groups: sort_order, lower(name), id. */
const orderedCursor = cursorParam(z.tuple([z.number().int().min(0).max(9999), cursorText, z.uuid()]));

export const setupListQuerySchema = z.object({
  active: activeParam.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: orderedCursor.optional(),
}).strict();
/** Mahir 9.2: the tables list also takes a hall ("none": tables without a hall). */
export const tableListQuerySchema = setupListQuerySchema.extend({
  hall_id: z.union([z.literal('none'), idSchema]).optional(),
  /** Keyset of the tables list: the hall's order (10000 = no hall) and lower(name), then as every setup list. */
  cursor: cursorParam(z.tuple([z.number().int().min(0).max(10000), cursorText, z.number().int().min(0).max(9999), cursorText, z.uuid()])).optional(),
}).strict();
export type SetupListQuery = Omit<z.infer<typeof setupListQuerySchema>, 'cursor'> & { hall_id?: string | undefined; cursor?: (string | number)[] | undefined };

export const itemListQuerySchema = z.object({
  kind: z.enum(['ITEM', 'DEAL']).optional(),
  category_id: idSchema.optional(),
  department_id: idSchema.optional(),
  active: activeParam.optional(),
  /** POS-2 (pos-2-contract.md 6.9): "not available today" items (false) to switch back. */
  available: activeParam.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([cursorText, z.uuid()])).optional(),
}).strict();
export type ItemListQuery = z.infer<typeof itemListQuerySchema>;

const sizeKeyset = z.tuple([z.literal('SIZE'), cursorText, z.uuid(), z.number().int().min(0).max(9999), cursorText, z.uuid()]);
const addonKeyset = z.tuple([z.literal('ADDON'), z.number().int().min(0).max(9999), cursorText, z.uuid(),
  z.number().int().min(0).max(9999), cursorText, z.uuid()]);
/** Mahir 3.2 (D-3): a deal choice option's extra amount: lower(deal name), deal id, part sort order, option sort order, option id. */
const dealOptionKeyset = z.tuple([z.literal('DEAL_OPTION'), cursorText, z.uuid(), z.number().int().min(0).max(9999),
  z.number().int().min(0).max(9999), z.uuid()]);

export const priceListQuerySchema = z.object({
  target: z.enum(['SIZE', 'ADDON', 'DEAL_OPTION']).default('SIZE'),
  item_kind: z.enum(['ITEM', 'DEAL']).optional(),
  category_id: idSchema.optional(),
  active: activeParam.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.union([sizeKeyset, addonKeyset, dealOptionKeyset])).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.target !== 'SIZE' && (value.item_kind !== undefined || value.category_id !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['target'], message: 'item_kind and category_id apply to target=SIZE only' });
  }
  if (value.cursor && value.cursor[0] !== value.target) {
    ctx.addIssue({ code: 'custom', path: ['cursor'], message: CURSOR_MESSAGE });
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

/* ---------- departments, counters, tables, waiters, ready notes, categories ---------- */

/**
 * Mahir parity 1.4 (contract 3, 5.1): waiters are a setup list like tables (names only, no login).
 * Mahir parity 1.5 (mahir-1.5-remarks-contract.md 3, 5.1, D-3): ready notes too (note text 1 … 40, + an optional Urdu text).
 */
export const SETUP_NAME_MAX = { DEPARTMENT: 60, COUNTER: 40, TABLE: 40, WAITER: 40, READY_NOTE: 40, VARIANT: 40, HALL: 40, CUSTOMER_GROUP: 40 } as const;
export type SetupKind = keyof typeof SETUP_NAME_MAX;

/** Mahir 1.5 (5.1) and 3.1 (D-1): a ready note and a variant have an Urdu text (at most 40; empty -> null). */
const setupUrdu = urduText(SETUP_NAME_MAX.READY_NOTE).optional();
/** Mahir 3.1 (D-1): a variant's letter, 1 … 3 letters or digits; empty -> null (no letter). */
export const variantLetter = z.string().trim().transform(value => (value === '' ? null : value))
  .pipe(z.string().regex(/^[A-Za-z0-9]{1,3}$/, 'letter: 1 … 3 letters or digits').nullable()).nullable();

/** Mahir 9.2 (H-1, H-2): a table's hall and seats; null = none. */
const tablePlace = { hall_id: idSchema.nullable().optional(), seats: z.number().int().min(1).max(99).nullable().optional() };
/** Mahir 9.2 (H-5): the full list of a waiter's halls. */
const waiterHalls = { hall_ids: z.array(idSchema).max(100).refine(ids => new Set(ids).size === ids.length, 'hall_ids: each id once').optional() };

export const setupCreateSchema = (kind: SetupKind): z.ZodType<SetupCreate> => {
  const fields = { name: nameText(SETUP_NAME_MAX[kind]), sort_order: sortOrder.optional() };
  if (kind === 'VARIANT') return z.object({ ...fields, name_ur: setupUrdu, letter: variantLetter.optional() }).strict();
  if (kind === 'TABLE') return z.object({ ...fields, ...tablePlace }).strict();
  return kind === 'READY_NOTE' ? z.object({ ...fields, name_ur: setupUrdu }).strict() : z.object(fields).strict();
};
const setupPatchFields = (kind: SetupKind) => ({
  name: nameText(SETUP_NAME_MAX[kind]).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
});
export const setupPatchSchema = (kind: SetupKind): z.ZodType<SetupPatch> => {
  // RCP-1 (rcp-1-prd-0-contract.md 6.2, 8.6): a department's stock location, or null to clear it.
  if (kind === 'DEPARTMENT') {
    return z.object({ ...setupPatchFields(kind), stock_location_id: idSchema.nullable().optional() }).strict().refine(atLeastOne, AT_LEAST_ONE);
  }
  if (kind === 'READY_NOTE') return z.object({ ...setupPatchFields(kind), name_ur: setupUrdu }).strict().refine(atLeastOne, AT_LEAST_ONE);
  if (kind === 'VARIANT') {
    return z.object({ ...setupPatchFields(kind), name_ur: setupUrdu, letter: variantLetter.optional() }).strict().refine(atLeastOne, AT_LEAST_ONE);
  }
  if (kind === 'TABLE') return z.object({ ...setupPatchFields(kind), ...tablePlace }).strict().refine(atLeastOne, AT_LEAST_ONE);
  if (kind === 'WAITER') return z.object({ ...setupPatchFields(kind), ...waiterHalls }).strict().refine(atLeastOne, AT_LEAST_ONE);
  return z.object(setupPatchFields(kind)).strict().refine(atLeastOne, AT_LEAST_ONE);
};
export type SetupCreate = {
  name: string; sort_order?: number | undefined;
  /** Ready notes and variants only (Mahir 1.5 5.1, 3.1 D-1). */
  name_ur?: string | null | undefined;
  /** Variants only (Mahir 3.1 D-1). */
  letter?: string | null | undefined;
  /** Tables only (Mahir 9.2). */
  hall_id?: string | null | undefined;
  seats?: number | null | undefined;
};
export type SetupPatch = {
  name?: string | undefined; sort_order?: number | undefined; active?: boolean | undefined;
  /** Ready notes and variants only (Mahir 1.5 5.1, 3.1 D-1); null clears it. */
  name_ur?: string | null | undefined;
  /** Variants only (Mahir 3.1 D-1); null clears it. */
  letter?: string | null | undefined;
  /** Departments only (RCP-1 8.6). */
  stock_location_id?: string | null | undefined;
  /** Tables only (Mahir 9.2); null clears. */
  hall_id?: string | null | undefined;
  seats?: number | null | undefined;
  /** Waiters only (Mahir 9.2): the full list. */
  hall_ids?: string[] | undefined;
};

/** Mahir 9.2 (H-3): tables "<prefix> <from>" to "<prefix> <to>", at most 100 in one save. */
export const TABLE_BULK_ADD_MAX = 100;
export const tableBulkAddSchema = z.object({
  prefix: nameText(SETUP_NAME_MAX.TABLE - 2), from: z.number().int().min(1).max(9999), to: z.number().int().min(1).max(9999), ...tablePlace,
}).strict().superRefine((value, ctx) => {
  if (value.to < value.from || value.to - value.from >= TABLE_BULK_ADD_MAX) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: `from to to: at least 1 and at most ${TABLE_BULK_ADD_MAX} tables` });
  }
  if (`${value.prefix} ${value.to}`.length > SETUP_NAME_MAX.TABLE) {
    ctx.addIssue({ code: 'custom', path: ['prefix'], message: `a table name has at most ${SETUP_NAME_MAX.TABLE} characters` });
  }
});
export type TableBulkAdd = z.infer<typeof tableBulkAddSchema>;
/** Mahir 9.2 (H-4): hall and / or seats of up to 200 chosen tables. */
export const tableBulkPatchSchema = z.object({
  ids: z.array(idSchema).min(1).max(200).refine(ids => new Set(ids).size === ids.length, 'ids: each id once'), ...tablePlace,
}).strict().refine(value => value.hall_id !== undefined || value.seats !== undefined, 'Give hall_id or seats');
export type TableBulkPatch = z.infer<typeof tableBulkPatchSchema>;

/** Mahir 3.1 (D-6): the 10 fixed category colour keys (the frontend maps each to a theme colour); null = no colour. */
export const CATEGORY_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink', 'grey'] as const;
export type CategoryColor = typeof CATEGORY_COLORS[number];
const categoryColor = z.enum(CATEGORY_COLORS).nullable();

export const categoryCreateSchema = z.object({
  name: nameText(80),
  name_ur: urduText(80).optional(),
  sort_order: sortOrder.optional(),
  color: categoryColor.optional(),
  /** Mahir 3.4 (D-1, D-4): the category's selling days and hours; null / absent = none. */
  timing: sellTimingSchema.optional(),
}).strict();
/** Name, Urdu name, order, on / off: categories and add-on groups. */
const namedPatchFields = {
  name: nameText(80).optional(),
  name_ur: urduText(80).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
};
export const categoryPatchSchema = z.object({ ...namedPatchFields, color: categoryColor.optional(), timing: sellTimingSchema.optional() }).strict()
  .refine(atLeastOne, AT_LEAST_ONE);
export type CategoryCreate = z.infer<typeof categoryCreateSchema>;
export type CategoryPatch = z.infer<typeof categoryPatchSchema>;

/** Mahir 3.1 (D-7): the new order of the moved categories (each id once), applied in one write. */
export const categoryOrderSchema = z.object({
  categories: z.array(z.object({ id: idSchema, sort_order: sortOrder }).strict()).min(1).max(500).refine(
    rows => new Set(rows.map(row => row.id)).size === rows.length, 'categories: each id once',
  ),
}).strict();
export type CategoryOrder = z.infer<typeof categoryOrderSchema>;

/** Mahir 3.1 (D-4): "Link sizes by name" takes no options (an empty object or no body). */
export const linkSizesSchema = z.object({}).strict();

/* ---------- items and deals ---------- */

const sizeInput = z.object({
  name: nameText(40),
  name_ur: urduText(40).optional(),
  price: moneyText,
  sort_order: sortOrder.optional(),
  /** Mahir 3.1 (D-3): the variant the size was made from (an active variant of the branch), or null / absent for a free name. */
  variant_id: idSchema.nullable().optional(),
}).strict();
export type SizeInput = z.infer<typeof sizeInput>;

/** Ids, each once. */
const uniqueIds = (max: number, label: string) => z.array(idSchema).max(max).refine(
  ids => new Set(ids).size === ids.length, `${label}: each id once`,
);

/** Mahir 3.2 (D-3, 5): a deal choice option's extra amount, 0 … 999999 (a price: "100" or "99.50"). */
export const EXTRA_PRICE_MAX = '999999.00';
export const extraPriceText = moneyText.refine(value => paisa(value) <= paisa(EXTRA_PRICE_MAX), 'an extra amount is at most 999999');

export const dealPartInput = z.object({
  id: idSchema.optional(),
  label: nameText(80),
  label_ur: urduText(80).optional(),
  quantity: z.number().int().min(1).max(99),
  kind: z.enum(['FIXED', 'CHOICE']),
  // Exactly one of the two (checked by the service, 400 VALIDATION_ERROR). FIXED exactly 1, CHOICE 2 … 30, each once:
  // checked by the service (400 DEAL_PART_OPTIONS_INVALID).
  /** The options as sizes (before Mahir 3.2): a new option gets extra 0, a kept option keeps its extra. */
  option_size_ids: z.array(idSchema).min(1).max(30).optional(),
  /** Mahir 3.2 (D-3): the options with their extra amount (an extra above 0 only on a CHOICE part). */
  options: z.array(z.object({ size_id: idSchema, extra_price: extraPriceText }).strict()).min(1).max(30).optional(),
}).strict();
export type DealPartInput = z.infer<typeof dealPartInput>;

/** The preparation time of an item (item-preparation-time-contract.md 4): whole minutes, 1 to 240; null = the general kitchen limit. */
export const prepMinutes = z.number().int().min(1).max(240).nullable();

const itemHeader = {
  code: codeText.optional(),
  name: nameText(120),
  name_ur: urduText(120).optional(),
  category_id: idSchema,
  sort_order: sortOrder.optional(),
  /** Mahir 3.4 (D-1, D-4): the item's or deal's own selling days and hours (replaces its category's); null / absent = none. */
  timing: sellTimingSchema.optional(),
};

export const createItemSchema = z.object({
  kind: z.literal('ITEM'),
  ...itemHeader,
  // Required for an ITEM: a missing or null value is 400 DEPARTMENT_REQUIRED (service), not a shape error.
  department_id: idSchema.nullable().optional(),
  sizes: z.array(sizeInput).min(1).max(20).refine(
    sizes => new Set(sizes.map(size => nameKey(size.name))).size === sizes.length, 'size names must differ (ignoring letter case)',
  ).optional(),
  price: moneyText.optional(),
  addon_group_ids: uniqueIds(20, 'addon_group_ids').optional(),
  prep_minutes: prepMinutes.optional(),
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
  /** Mahir 3.4 (D-4): absent = unchanged, null = removed. */
  timing: sellTimingSchema.optional(),
  /** Absent = unchanged, null = removed; refused on a deal (the writer). */
  prep_minutes: prepMinutes.optional(),
}).strict().refine(atLeastOne, AT_LEAST_ONE);
export type ItemPatch = z.infer<typeof itemPatchSchema>;

export const sizeCreateSchema = sizeInput;
export const sizePatchSchema = z.object({
  name: nameText(40).optional(),
  name_ur: urduText(40).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
  /** Mahir 3.1 (D-3): link to an active variant, or null to unlink; the size's name is never changed by it. */
  variant_id: idSchema.nullable().optional(),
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

/**
 * Mahir 3.3 (D-1, 5): an add-on group's rule. min_select 0 … 9 (1 or more = "lazmi", must choose); max_select
 * 1 … 20 or null (no limit); max never below min (400 VALIDATION_ERROR on max_select). min above the group's
 * active add-on count is the service's 409 ADDON_GROUP_MIN_TOO_HIGH (it depends on the stored add-ons).
 */
export const minSelect = z.number().int().min(0).max(9);
export const maxSelect = z.number().int().min(1).max(20).nullable();
const selectRange = (value: { min_select?: number | undefined; max_select?: number | null | undefined }, ctx: z.RefinementCtx) => {
  if (value.min_select !== undefined && value.max_select !== undefined && value.max_select !== null && value.max_select < value.min_select) {
    ctx.addIssue({ code: 'custom', path: ['max_select'], message: 'max_select cannot be below min_select' });
  }
};

export const addonGroupCreateSchema = z.object({
  name: nameText(80),
  name_ur: urduText(80).optional(),
  sort_order: sortOrder.optional(),
  addons: z.array(addonInput).max(50).refine(
    addons => new Set(addons.map(addon => nameKey(addon.name))).size === addons.length, 'add-on names must differ (ignoring letter case)',
  ).optional(),
  min_select: minSelect.optional(),
  max_select: maxSelect.optional(),
}).strict().superRefine(selectRange);
export type AddonGroupCreate = z.infer<typeof addonGroupCreateSchema>;
export const addonGroupPatchSchema = z.object({ ...namedPatchFields, min_select: minSelect.optional(), max_select: maxSelect.optional() })
  .strict().refine(atLeastOne, AT_LEAST_ONE).superRefine(selectRange);
export type AddonGroupPatch = z.infer<typeof addonGroupPatchSchema>;
/** Mahir 3.3 (D-2): the studio's one Save: the rule and the ITEMs that offer the group (exactly these, each once). */
export const addonGroupStudioSchema = z.object({
  min_select: minSelect,
  max_select: maxSelect,
  item_ids: uniqueIds(1000, 'item_ids'),
}).strict().superRefine(selectRange);
export type AddonGroupStudio = z.infer<typeof addonGroupStudioSchema>;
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
    target: z.enum(['SIZE', 'ADDON', 'DEAL_OPTION']),
    id: idSchema,
    price: moneyText,
    expected_price: moneyText,
  }).strict().superRefine((change, ctx) => {
    // Mahir 3.2 (D-3): a deal option's extra amount is at most 999999.
    if (change.target === 'DEAL_OPTION' && paisa(change.price) > paisa(EXTRA_PRICE_MAX)) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'an extra amount is at most 999999' });
    }
  })).min(1).max(500).refine(
    changes => new Set(changes.map(change => `${change.target}:${change.id}`)).size === changes.length,
    'changes: each target and id once',
  ),
}).strict();
export type PriceChanges = z.infer<typeof priceChangesSchema>;
