import { z } from 'zod';
import { boolParam, idSchema } from '../../platform/validation/schemas.js';
import { cursorParam, searchParam, timestampText } from './paging.js';
import { plainText } from '../../platform/text/plain-text.js';

/**
 * RCP-1 menu recipes (docs/engineering/rcp-1-prd-0-contract.md 5, 8.2 – 8.4).
 * Request schemas are strict (unknown property -> 400 VALIDATION_ERROR); the
 * answer shapes below are the contract with the frontend (8.2): a change
 * needs the Master.
 */

export type Qty = string;
export type Money = string;
export const RECIPE_TARGET_KINDS = ['SIZE', 'ADDON'] as const;
export type RecipeTargetKind = typeof RECIPE_TARGET_KINDS[number];
export const RECIPE_VERSION_STATUSES = ['PENDING', 'ACTIVE', 'REPLACED', 'REJECTED', 'WITHDRAWN'] as const;
export type RecipeVersionStatus = typeof RECIPE_VERSION_STATUSES[number];
export const RECIPE_STATES = ['MISSING', 'DONE', 'WAITING'] as const;
export type RecipeState = typeof RECIPE_STATES[number];

/** 0 … 40 lines per version [technical, 5.1]. */
export const MAX_RECIPE_LINES = 40;
/** Typo guard of the database (quantity ≤ 100 000). */
export const MAX_QUANTITY = 100_000;
/** Recipe lists page in 1 … 200 rows, 50 by default (8.1). */
export const RECIPE_PAGE_DEFAULT = 50;
export const RECIPE_PAGE_MAX = 200;

export const recipeIdSchema = idSchema;

/** A quantity as a decimal string, 1 … 6 digits and up to 6 decimals, > 0, ≤ 100 000 (8.1). */
export const quantitySchema = (field = 'quantity') => z.string()
  .regex(/^[0-9]{1,6}(\.[0-9]{1,6})?$/, `${field} must be a decimal string with up to 6 decimals, e.g. "0.15"`)
  .refine(value => Number(value) > 0, `${field} must be greater than 0`)
  .refine(value => Number(value) <= MAX_QUANTITY, `${field} must be at most ${MAX_QUANTITY}`);

/** `limit` 1 … 200 (8.1), as a query-string integer. */
export const recipeLimitParam = z.string().regex(/^[0-9]+$/, 'limit must be a positive integer').transform(Number)
  .pipe(z.number().int().min(1).max(RECIPE_PAGE_MAX));

export const recipeListQuerySchema = z.object({
  kind: z.enum(RECIPE_TARGET_KINDS).default('SIZE'),
  state: z.enum(RECIPE_STATES).optional(),
  department_id: idSchema.optional(),
  active: boolParam.default(true),
  search: searchParam.optional(),
  limit: recipeLimitParam.default(RECIPE_PAGE_DEFAULT),
  /** (lower(item name), size sort, target id) of the last row. */
  cursor: cursorParam(z.tuple([z.string().max(200), z.number().int(), z.uuid()])).optional(),
}).strict();
export type RecipeListQuery = z.infer<typeof recipeListQuerySchema>;

export const recipeVersionsQuerySchema = z.object({
  limit: recipeLimitParam.default(RECIPE_PAGE_DEFAULT),
  cursor: cursorParam(z.tuple([z.number().int().positive()])).optional(),
}).strict();
export type RecipeVersionsQuery = z.infer<typeof recipeVersionsQuerySchema>;

export const recipeChangesQuerySchema = z.object({
  status: z.enum(['PENDING', 'DECIDED']).default('PENDING'),
  mine: z.literal('true').transform(() => true).optional(),
  limit: recipeLimitParam.default(RECIPE_PAGE_DEFAULT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type RecipeChangesQuery = z.infer<typeof recipeChangesQuerySchema>;

export const recipeRatesQuerySchema = z.object({
  item_ids: z.string().max(40 * 37).transform(value => value.split(',').map(part => part.trim().toLowerCase()))
    .pipe(z.array(z.uuid()).min(1).max(MAX_RECIPE_LINES)),
}).strict();

/**
 * Mahir 5.1 (docs/engineering/mahir-5.1-packing-order-type-contract.md 1.1):
 * Inventory's own copy of the POS order-type list (POS's ORDER_TYPES in
 * src/pos/domain/order-types.ts; a unit test keeps the two equal). Inventory
 * never imports POS internals.
 */
export const RECIPE_ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'] as const;
export type RecipeOrderType = typeof RECIPE_ORDER_TYPES[number];

/** Sorted ("C" order, as the database) and the full set as null (= all order types). */
export function normaliseOrderTypes(types: readonly RecipeOrderType[] | null | undefined): RecipeOrderType[] | null {
  if (types === null || types === undefined) return null;
  const sorted = [...types].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted.length === RECIPE_ORDER_TYPES.length ? null : sorted;
}

/** 5.1 contract 1.4: absent or null = all; otherwise 1 … 5 distinct valid values; stored sorted, all five as null. */
export const recipeLineOrderTypesSchema = z.array(z.enum(RECIPE_ORDER_TYPES)).min(1, 'order_types needs at least one order type, or null for all')
  .max(RECIPE_ORDER_TYPES.length)
  .refine(types => new Set(types).size === types.length, 'order_types names an order type once')
  .nullable().optional().transform(types => normaliseOrderTypes(types));

const recipeLineInput = z.object({
  item_id: idSchema,
  pack_variant_id: idSchema.nullable(),
  quantity: quantitySchema(),
  order_types: recipeLineOrderTypesSchema,
}).strict();

export const recipeSaveSchema = z.object({
  base_version_id: idSchema.nullable(),
  lines: z.array(recipeLineInput).max(MAX_RECIPE_LINES, `A recipe has at most ${MAX_RECIPE_LINES} lines`),
  uses_no_stock: z.boolean().optional(),
  change_note: plainText('Reason for the change', 3, 300).optional(),
}).strict().superRefine((body, ctx) => {
  if (body.lines.length === 0 && body.uses_no_stock !== true) {
    ctx.addIssue({ code: 'custom', path: ['uses_no_stock'], message: 'A recipe without lines needs "This item uses no stock" ticked' });
  }
  if (body.lines.length > 0 && body.uses_no_stock === true) {
    ctx.addIssue({ code: 'custom', path: ['uses_no_stock'], message: '"Uses no stock" is only for a recipe without lines' });
  }
});
export type RecipeSaveInput = z.infer<typeof recipeSaveSchema>;

export const recipeDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note: plainText('Note', 1, 300).optional(),
}).strict();
export type RecipeDecisionInput = z.infer<typeof recipeDecisionSchema>;

export const recipeWithdrawSchema = z.object({}).strict();

/** The two lines of a body naming the same item (8.3 `400 DUPLICATE_RECIPE_ITEM`, `lines: [i, j]`), or null. */
export function duplicateLines(lines: readonly { item_id: string }[]): [number, number] | null {
  const seen = new Map<string, number>();
  for (const [index, line] of lines.entries()) {
    const first = seen.get(line.item_id);
    if (first !== undefined) return [first, index];
    seen.set(line.item_id, index);
  }
  return null;
}

/* ---------- answer shapes (8.2, the contract) ---------- */

export interface RecipeTarget {
  kind: RecipeTargetKind;
  id: string;
  item_id: string | null;
  item_name: string;
  item_name_ur: string | null;
  name: string;
  name_ur: string | null;
  category_name: string | null;
  department_id: string | null;
  department_name: string | null;
  active: boolean;
}

export interface RecipeListRow {
  target: RecipeTarget;
  recipe_id: string | null;
  active_version: { id: string; version_no: number; line_count: number; effective_from: string; uses_no_stock: boolean } | null;
  waiting_change: { id: string; version_no: number; proposed_by_name: string; proposed_at: string } | null;
  has_inactive_item: false;
}

export interface RecipeSummary {
  sizes: { total_active: number; missing: number; waiting: number };
  addons: { total_active: number; with_recipe: number; waiting: number };
}

export type StockItemType = 'RAW_MATERIAL' | 'WIP_SEMI_FINISHED' | 'FINISHED_SELLING_PRODUCT' | 'DIRECT_PURCHASE_SALE';

export interface LineCost { rate_per_base: Money | null; rate_date: string | null; line_cost: Money | null }

export interface RecipeLine {
  line_no: number;
  item_id: string; item_code: string; item_name: string;
  item_type: StockItemType;
  base_uom: string;
  pack_variant_id: string | null;
  pack_label: string | null;
  quantity: Qty;
  conversion_factor: Qty;
  quantity_base: Qty;
  /** Mahir 5.1: the order types this line is deducted for; null = all (sorted). */
  order_types: RecipeOrderType[] | null;
  cost?: LineCost;
}

export interface Person { id: string; name: string; role: string }

export interface RecipeVersion {
  id: string; recipe_id: string; version_no: number; status: RecipeVersionStatus;
  base_version_id: string | null; base_version_no: number | null;
  change_note: string | null;
  proposed_by: Person; proposed_at: string;
  needs_approval: boolean;
  decided_by: Person | null; decided_at: string | null; decision_note: string | null;
  effective_from: string | null; effective_to: string | null;
  uses_no_stock: boolean;
  lines: RecipeLine[];
  cost_total?: { known: Money; lines_without_price: number };
}

export type SaveMode = 'DIRECT' | 'NEEDS_APPROVAL';

export interface RecipeDetail {
  target: RecipeTarget;
  recipe_id: string | null;
  active: RecipeVersion | null;
  waiting: RecipeVersion | null;
  save_mode: SaveMode | null;
  can_decide: boolean;
  can_withdraw: boolean;
  server_time: string;
}

export interface RecipeVersionSummary {
  id: string; version_no: number; status: RecipeVersionStatus; line_count: number; change_note: string | null;
  proposed_by_name: string; proposed_role: string; proposed_at: string;
  decided_by_name: string | null; decided_at: string | null; effective_from: string | null; effective_to: string | null;
}

export interface RecipeLineDiff {
  item_id: string; item_name: string; base_uom: string;
  before_base: Qty | null;
  after_base: Qty | null;
  before_label: string | null;
  after_label: string | null;
  /** Mahir 5.1 (additive): the line's order types before / after (null = all, or the side is absent). */
  before_order_types: RecipeOrderType[] | null;
  after_order_types: RecipeOrderType[] | null;
}

export interface RecipeReview {
  target: RecipeTarget;
  version: RecipeVersion;
  base: RecipeVersion | null;
  in_force: RecipeVersion | null;
  diff: RecipeLineDiff[];
  can_decide: boolean; can_withdraw: boolean;
  server_time: string;
}

export interface RecipeChangeRow {
  version_id: string; target: RecipeTarget; version_no: number; base_version_no: number | null;
  change_note: string | null; proposed_by_name: string; proposed_role: string; proposed_at: string;
  lines_added: number; lines_removed: number; lines_changed: number;
  status: RecipeVersionStatus;
  /** Master-agreed addition (8.2): the deciding Owner and his note, only for an approved or rejected change; null otherwise. */
  decided_by_name: string | null;
  decision_note: string | null;
}

export interface RecipeSaveResult { outcome: 'ACTIVE' | 'PENDING'; version: RecipeVersion; recipe: RecipeDetail }

export interface RecipeRate { item_id: string; rate_per_base: Money | null; rate_date: string | null }

/* ---------- rules shared by the service, the repository and the events ---------- */

/** Decimal strings compared as numbers ("0.150000" = "0.15"). */
export const sameDecimal = (a: string, b: string) => Number(a) === Number(b);

/**
 * PKQ-26 (CONFIRMED, 5.3): an Owner's version takes effect at once; a
 * Manager's only when the recipe was never in force; everyone else's waits.
 * The database applies the same rule with the role stamped from app_user.
 */
export function saveModeFor(role: string, everInForce: boolean): SaveMode {
  if (role === 'OWNER') return 'DIRECT';
  if (role === 'MANAGER' && !everInForce) return 'DIRECT';
  return 'NEEDS_APPROVAL';
}

/** Two normalised order-type sets (null = all) are equal. */
export const sameOrderTypes = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === null || b === null ? a === b : a.length === b.length && a.every((type, index) => type === b[index]);

type ComparableLine = { item_id: string; pack_variant_id: string | null; quantity: string; order_types: readonly string[] | null };

/** The lines of a body equal the base's: same items, packs, quantities and order types (5.1), in any order (3.10). */
export function sameLines(a: readonly ComparableLine[], b: readonly ComparableLine[]): boolean {
  if (a.length !== b.length) return false;
  const byItem = new Map(b.map(line => [line.item_id, line]));
  return a.every(line => {
    const other = byItem.get(line.item_id);
    return other !== undefined && other.pack_variant_id === line.pack_variant_id && sameDecimal(other.quantity, line.quantity)
      && sameOrderTypes(other.order_types, line.order_types);
  });
}

/** "0.15 kg" / "1 BOX of 10 PCS": a line as typed. */
export const lineLabel = (line: Pick<RecipeLine, 'quantity' | 'pack_label' | 'base_uom'>) =>
  `${line.quantity} ${line.pack_label ?? line.base_uom}`;

/**
 * A version against its base (8.2 RecipeLineDiff): added (before null),
 * removed (after null), changed (another base quantity or another pack /
 * typed quantity, or other order types, 5.1), items in name order;
 * unchanged items are not listed.
 */
export function diffLines(version: readonly RecipeLine[], base: readonly RecipeLine[]): RecipeLineDiff[] {
  const before = new Map(base.map(line => [line.item_id, line]));
  const after = new Map(version.map(line => [line.item_id, line]));
  const rows: RecipeLineDiff[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(id);
    const a = after.get(id);
    if (a && b && sameDecimal(a.quantity_base, b.quantity_base) && a.pack_variant_id === b.pack_variant_id && sameDecimal(a.quantity, b.quantity)
      && sameOrderTypes(a.order_types, b.order_types)) continue;
    const any = (a ?? b)!;
    rows.push({
      item_id: id, item_name: any.item_name, base_uom: any.base_uom,
      before_base: b ? b.quantity_base : null, after_base: a ? a.quantity_base : null,
      before_label: b ? lineLabel(b) : null, after_label: a ? lineLabel(a) : null,
      before_order_types: b ? b.order_types : null, after_order_types: a ? a.order_types : null,
    });
  }
  return rows.sort((x, y) => x.item_name.localeCompare(y.item_name, 'en', { sensitivity: 'base' }) || (x.item_id < y.item_id ? -1 : 1));
}

export function diffCounts(diff: readonly RecipeLineDiff[]): { lines_added: number; lines_removed: number; lines_changed: number } {
  return {
    lines_added: diff.filter(d => d.before_base === null).length,
    lines_removed: diff.filter(d => d.after_base === null).length,
    lines_changed: diff.filter(d => d.before_base !== null && d.after_base !== null).length,
  };
}

/** "Manager", "Store keeper": a role as the screens and notifications write it. */
export const roleLabel = (role: string) => {
  const words = role.toLowerCase().split('_');
  return [words[0]!.charAt(0).toUpperCase() + words[0]!.slice(1), ...words.slice(1)].join(' ');
};
