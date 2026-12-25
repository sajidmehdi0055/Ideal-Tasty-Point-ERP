import { z } from 'zod';
import { boolParam, idSchema } from '../../platform/validation/schemas.js';
import { cursorParam, searchParam, timestampText } from './paging.js';
import { codePoints, hasVisible, noRefused, plainText, stripVariationSelectors } from '../../platform/text/plain-text.js';
import { recipeGroupFilterSchema, type RecipeGroupRef } from './recipe-group.js';
import { toMicro } from './recipe-totals.js';

/**
 * RCP-1 menu recipes (docs/engineering/rcp-1-prd-0-contract.md 5, 8.2 – 8.4).
 * Request schemas are strict (unknown property -> 400 VALIDATION_ERROR); the
 * answer shapes below are the contract with the frontend (8.2): a change
 * needs the Master.
 *
 * Mahir 5.3 (docs/engineering/mahir-5.3-batch-recipe-contract.md 3): the same
 * shapes also carry the batch recipe of a WIP item (target kind BATCH): a
 * batch header per version, waste % per line, the stock quantity per line.
 */

export type Qty = string;
export type Money = string;
export const RECIPE_TARGET_KINDS = ['SIZE', 'ADDON', 'BATCH'] as const;
export type RecipeTargetKind = typeof RECIPE_TARGET_KINDS[number];
/** What a path id names (5.3): a menu size / add-on (`/recipes/:id`) or a WIP item (`/batch-recipes/:itemId`). */
export interface RecipeTargetRef { kind: 'MENU' | 'BATCH'; id: string }
/** The reference of a stored head of this kind. */
export const refOfKind = (kind: RecipeTargetKind, id: string): RecipeTargetRef => ({ kind: kind === 'BATCH' ? 'BATCH' : 'MENU', id });
export const RECIPE_VERSION_STATUSES = ['PENDING', 'ACTIVE', 'REPLACED', 'REJECTED', 'WITHDRAWN'] as const;
export type RecipeVersionStatus = typeof RECIPE_VERSION_STATUSES[number];
export const RECIPE_STATES = ['MISSING', 'DONE', 'WAITING'] as const;
export type RecipeState = typeof RECIPE_STATES[number];

/** 0 … 40 lines per version [technical, 5.1]. */
export const MAX_RECIPE_LINES = 40;
/** Typo guard of the database (quantity ≤ 100 000). */
export const MAX_QUANTITY = 100_000;
/** 5.3 typo guards [technical, 7.8]: extra cost ≤ Rs 10 000 000, instructions ≤ 2 000 characters, cost nesting depth 10. */
export const MAX_EXTRA_COST = 10_000_000;
export const MAX_INSTRUCTIONS = 2000;
export const MAX_BATCH_COST_DEPTH = 10;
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
  /** 5.2: a recipe group, or `none` (no group). */
  group_id: recipeGroupFilterSchema.optional(),
  active: boolParam.default(true),
  search: searchParam.optional(),
  limit: recipeLimitParam.default(RECIPE_PAGE_DEFAULT),
  /** (lower(item name), size sort, target id) of the last row. */
  cursor: cursorParam(z.tuple([z.string().max(200), z.number().int(), z.uuid()])).optional(),
}).strict().superRefine((query, ctx) => {
  if (query.kind === 'BATCH' && query.department_id !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['department_id'], message: 'A batch recipe has no department' });
  }
});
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
export type MenuRecipeSaveInput = z.infer<typeof recipeSaveSchema>;

/** 5.3: waste % "0" … "99.99", up to two decimals. */
export const wastePctSchema = z.string().regex(/^[0-9]{1,2}(\.[0-9]{1,2})?$/, 'waste_pct must be a percentage from "0" to "99.99" with up to 2 decimals');

/** Rupees as a decimal string, "0" … max, up to two decimals. */
export const moneySchema = (field: string, max = MAX_EXTRA_COST) => z.string()
  .regex(/^[0-9]{1,8}(\.[0-9]{1,2})?$/, `${field} must be an amount such as "150" or "150.50"`)
  .refine(value => Number(value) <= max, `${field} must be at most ${max}`);

/**
 * 5.3 instructions: plain text with line breaks ("\r\n" -> "\n"), variation
 * selectors removed, trimmed, 1 … 2 000 characters; each line follows the
 * plain-text rules; blank -> null.
 */
export const instructionsSchema = z.string().max(4 * MAX_INSTRUCTIONS)
  .overwrite(value => stripVariationSelectors(value.replace(/\r\n?/g, '\n'))).trim()
  .refine(value => value.split('\n').every(noRefused), 'Instructions have a hidden or special character; please retype them.')
  .refine(value => codePoints(value) <= MAX_INSTRUCTIONS, `Instructions: at most ${MAX_INSTRUCTIONS} characters`)
  .transform(value => (hasVisible(value) ? value : null))
  .nullable().optional().transform(value => value ?? null);

const batchRecipeLineInput = z.object({
  item_id: idSchema,
  pack_variant_id: idSchema.nullable(),
  quantity: quantitySchema(),
  waste_pct: wastePctSchema.default('0'),
}).strict();

/** 5.3 `BatchRecipeSaveBody`: 1 … 40 lines (no "uses no stock"), output per batch in the base unit, extra cost (default 0). */
export const batchRecipeSaveSchema = z.object({
  base_version_id: idSchema.nullable(),
  lines: z.array(batchRecipeLineInput).min(1, 'A batch recipe has at least one line')
    .max(MAX_RECIPE_LINES, `A recipe has at most ${MAX_RECIPE_LINES} lines`),
  output_quantity: quantitySchema('output_quantity'),
  extra_cost: moneySchema('extra_cost').default('0'),
  instructions: instructionsSchema,
  change_note: plainText('Reason for the change', 3, 300).optional(),
}).strict();
export type BatchRecipeSaveInput = z.infer<typeof batchRecipeSaveSchema>;

export type RecipeSaveInput = MenuRecipeSaveInput | BatchRecipeSaveInput;
export const isBatchSave = (input: RecipeSaveInput): input is BatchRecipeSaveInput => 'output_quantity' in input;

/** A save line as stored: order types only on menu lines, waste % only on batch lines. */
export interface SaveLine { item_id: string; pack_variant_id: string | null; quantity: string; order_types: RecipeOrderType[] | null; waste_pct: string | null }
export interface BatchHeaderInput { output_quantity: string; extra_cost: string; instructions: string | null }

/** One shape for both bodies (the repository writes this). */
export function saveRows(input: RecipeSaveInput): { lines: SaveLine[]; batch: BatchHeaderInput | null } {
  if (isBatchSave(input)) {
    return {
      lines: input.lines.map(l => ({ item_id: l.item_id, pack_variant_id: l.pack_variant_id, quantity: l.quantity, order_types: null, waste_pct: l.waste_pct })),
      batch: { output_quantity: input.output_quantity, extra_cost: input.extra_cost, instructions: input.instructions },
    };
  }
  return {
    lines: input.lines.map(l => ({ item_id: l.item_id, pack_variant_id: l.pack_variant_id, quantity: l.quantity, order_types: l.order_types ?? null, waste_pct: null })),
    batch: null,
  };
}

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
  /** 5.3 (additive): `output_quantity` of a batch version in force (in the unit `target.name`); null on menu rows. */
  active_version: { id: string; version_no: number; line_count: number; effective_from: string; uses_no_stock: boolean; output_quantity: Qty | null } | null;
  waiting_change: { id: string; version_no: number; proposed_by_name: string; proposed_at: string } | null;
  has_inactive_item: false;
  /** 5.2 (additive): the recipe's current group; null without one. */
  group: RecipeGroupRef | null;
}

export interface RecipeSummary {
  sizes: { total_active: number; missing: number; waiting: number };
  addons: { total_active: number; with_recipe: number; waiting: number };
  /** 5.3: the branch's WIP items. */
  batches: { total_active: number; with_recipe: number; waiting: number };
}

export type StockItemType = 'RAW_MATERIAL' | 'WIP_SEMI_FINISHED' | 'FINISHED_SELLING_PRODUCT' | 'DIRECT_PURCHASE_SALE';

/** 5.3: `rate_source` PURCHASE (last purchase rate), BATCH_RECIPE (unit cost of the item's batch recipe in force), null (no rate). */
export interface LineCost { rate_per_base: Money | null; rate_date: string | null; line_cost: Money | null; rate_source: 'PURCHASE' | 'BATCH_RECIPE' | null }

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
  /** 5.3: waste % of a batch line ("2"); null on menu lines. */
  waste_pct: string | null;
  /** 5.3: what the line takes from stock = quantity_base × (1 + waste % / 100) (= quantity_base on menu lines). */
  quantity_stock_base: Qty;
  cost?: LineCost;
}

/** 5.3: the header of a batch recipe version. */
export interface BatchHeader { output_quantity: Qty; output_uom: string; extra_cost: Money; instructions: string | null }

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
  /** 5.3: the batch header; null on menu versions. */
  batch: BatchHeader | null;
  /** 5.3, with the cost only, batch versions only: null figures while a line has no rate. */
  batch_cost?: { total: Money | null; unit_cost: Money | null };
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
  /** 5.2 (additive): the recipe's current group; null without one. */
  group: RecipeGroupRef | null;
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
  /** 5.3 (additive): waste % before / after (null on menu lines or the absent side). */
  before_waste_pct: string | null;
  after_waste_pct: string | null;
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
  /** 5.3: the batch header (output, extra cost or instructions) differs from the base (a first batch version: true). */
  header_changed: boolean;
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

/** Two waste percentages (null = a menu line) are equal; "2" = "2.00". */
export const sameWaste = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? null) === null || (b ?? null) === null ? (a ?? null) === (b ?? null) : sameDecimal(a!, b!);

type ComparableLine = { item_id: string; pack_variant_id: string | null; quantity: string; order_types: readonly string[] | null; waste_pct?: string | null };

/** The lines of a body equal the base's: same items, packs, quantities, order types (5.1) and waste % (5.3), in any order (3.10). */
export function sameLines(a: readonly ComparableLine[], b: readonly ComparableLine[]): boolean {
  if (a.length !== b.length) return false;
  const byItem = new Map(b.map(line => [line.item_id, line]));
  return a.every(line => {
    const other = byItem.get(line.item_id);
    return other !== undefined && other.pack_variant_id === line.pack_variant_id && sameDecimal(other.quantity, line.quantity)
      && sameOrderTypes(other.order_types, line.order_types) && sameWaste(other.waste_pct, line.waste_pct);
  });
}

type ComparableHeader = { output_quantity: string; extra_cost: string; instructions: string | null };

/** 5.3: a batch body's header equals the base's (output and extra cost as decimals, instructions as text). */
export const sameBatchHeader = (body: ComparableHeader, base: ComparableHeader) =>
  sameDecimal(body.output_quantity, base.output_quantity) && sameDecimal(body.extra_cost, base.extra_cost)
  && (body.instructions ?? null) === (base.instructions ?? null);

/** 5.3 RecipeChangeRow.header_changed: a batch version's header against its base (none: a new header). */
export const batchHeaderChanged = (version: ComparableHeader | null, base: ComparableHeader | null) =>
  version !== null && (base === null || !sameBatchHeader(version, base));

/**
 * 5.3 cost of one batch: null while a line has no rate; otherwise total =
 * line costs + extra cost and unit cost = total ÷ output (unrounded; the
 * caller rounds for the answer).
 */
export function batchCost(lineCosts: readonly (number | null)[], extraCost: number, output: number): { total: number; unit: number } | null {
  if (lineCosts.some(cost => cost === null) || !(output > 0)) return null;
  const total = lineCosts.reduce<number>((sum, cost) => sum + cost!, 0) + extraCost;
  return { total, unit: total / output };
}

/**
 * 5.3 the cost of one batch as the recipe screen shows it, exact (cents as bigint, the output a numeric(18,6)
 * string; no floating point): null while a line has no rate or the output is not above 0; total = line costs +
 * extra cost; unit = total ÷ output rounded to the cent, half away from zero (as PostgreSQL rounds a numeric).
 */
export function batchCostCents(lineCosts: readonly (bigint | null)[], extraCost: bigint, output: string): { total: bigint; unit: bigint } | null {
  const outputMicro = toMicro(output);
  if (lineCosts.some(cost => cost === null) || outputMicro <= 0n) return null;
  const total = lineCosts.reduce<bigint>((sum, cost) => sum + cost!, 0n) + extraCost;
  const abs = total < 0n ? -total : total;
  const unit = (2n * abs * 1_000_000n + outputMicro) / (2n * outputMicro);
  return { total, unit: total < 0n ? -unit : unit };
}

/**
 * One batch version in force as the nested cost needs it: output, extra cost, its lines with a rate (null for none or a WIP item;
 * the last purchase rate, or the rate of another setting of recipe-sql, 6.5). `wip_fallback`: the item's own rate of a WIP line,
 * used when its batch recipe gives no figure (6.5 F-5 only; absent elsewhere).
 */
export interface BatchCostSource {
  output_quantity: number;
  extra_cost: number;
  lines: { item_id: string; quantity_stock_base: number; is_wip: boolean; purchase_rate: number | null; wip_fallback?: number | null }[];
}

/**
 * 5.3 the one rate rule of a batch line (contract 5.5), used for the lines
 * shown (recipe-sql readLines) and inside nested unit costs
 * (batchUnitCosts): a WIP item costs the unit cost of its batch recipe in
 * force, else it has no rate (a purchase rate of a WIP item is never used);
 * any other item costs its last purchase rate, else no rate. `batchUnit` is
 * called only for a WIP item. `wipFallback` (6.5 F-5, PKQ-212): the rate of a
 * WIP item whose batch recipe gives no figure; without it there is none.
 */
export function batchLineRate(
  isWip: boolean, purchaseRate: number | null, batchUnit: () => number | null, wipFallback: number | null = null,
): { rate: number; source: 'PURCHASE' | 'BATCH_RECIPE' | 'WIP_FALLBACK' } | null {
  if (isWip) {
    const unit = batchUnit();
    if (unit !== null) return { rate: unit, source: 'BATCH_RECIPE' };
    return wipFallback === null ? null : { rate: wipFallback, source: 'WIP_FALLBACK' };
  }
  return purchaseRate === null ? null : { rate: purchaseRate, source: 'PURCHASE' };
}

/**
 * 5.3 unit cost of WIP items from their batch recipes in force, recursively
 * (a WIP line costs its own batch's unit cost). Loads level by level (one
 * query per level, each item once: the per-request memo) down to
 * MAX_BATCH_COST_DEPTH levels below the asked items; an item not loaded (no
 * batch recipe in force, or deeper than the limit) has no rate (null). The
 * graph has no cycle (database); an item met again while it is being
 * computed counts as null all the same. Unit costs are unrounded.
 */
export async function batchUnitCosts(
  itemIds: readonly string[], load: (ids: string[]) => Promise<Map<string, BatchCostSource>>,
): Promise<Map<string, number | null>> {
  const sources = new Map<string, BatchCostSource>();
  const seen = new Set<string>();
  let level = [...new Set(itemIds)];
  for (let depth = 0; depth < MAX_BATCH_COST_DEPTH && level.length > 0; depth += 1) {
    for (const id of level) seen.add(id);
    const loaded = await load(level);
    for (const [id, source] of loaded) sources.set(id, source);
    level = [...new Set([...loaded.values()].flatMap(source => source.lines.filter(line => line.is_wip).map(line => line.item_id)))]
      .filter(id => !seen.has(id));
  }
  const memo = new Map<string, number | null>();
  const busy = new Set<string>();
  const unitOf = (id: string): number | null => {
    if (memo.has(id)) return memo.get(id)!;
    const source = sources.get(id);
    if (!source || busy.has(id)) return null;
    busy.add(id);
    const costs = source.lines.map(line => {
      const rate = batchLineRate(line.is_wip, line.purchase_rate, () => unitOf(line.item_id), line.wip_fallback ?? null);
      return rate === null ? null : line.quantity_stock_base * rate.rate;
    });
    busy.delete(id);
    const unit = batchCost(costs, source.extra_cost, source.output_quantity)?.unit ?? null;
    memo.set(id, unit);
    return unit;
  };
  return new Map(itemIds.map(id => [id, unitOf(id)]));
}

/** "0.15 kg" / "1 BOX of 10 PCS": a line as typed. */
export const lineLabel = (line: Pick<RecipeLine, 'quantity' | 'pack_label' | 'base_uom'>) =>
  `${line.quantity} ${line.pack_label ?? line.base_uom}`;

/**
 * A version against its base (8.2 RecipeLineDiff): added (before null),
 * removed (after null), changed (another base quantity or another pack /
 * typed quantity, other order types, 5.1, or another waste %, 5.3), items in name order;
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
      && sameOrderTypes(a.order_types, b.order_types) && sameWaste(a.waste_pct, b.waste_pct)) continue;
    const any = (a ?? b)!;
    rows.push({
      item_id: id, item_name: any.item_name, base_uom: any.base_uom,
      before_base: b ? b.quantity_base : null, after_base: a ? a.quantity_base : null,
      before_label: b ? lineLabel(b) : null, after_label: a ? lineLabel(a) : null,
      before_order_types: b ? b.order_types : null, after_order_types: a ? a.order_types : null,
      before_waste_pct: b ? b.waste_pct : null, after_waste_pct: a ? a.waste_pct : null,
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
