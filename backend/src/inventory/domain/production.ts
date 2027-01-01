import { z } from 'zod';
import { AppError } from '../../errors.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, timestampText } from './paging.js';
import { plainText } from '../../platform/text/plain-text.js';
import { MAX_QUANTITY, quantitySchema, RECIPE_PAGE_DEFAULT, recipeLimitParam, type Money, type Person, type Qty, type StoredRateSource } from './recipe.js';
import { toMicro } from './recipe-totals.js';
import type { ShelfLifeUnit } from './shelf-life.js';

/**
 * Mahir parity slice 5.4, production (docs/engineering/mahir-5.4-production-contract.md), extending PRD-0's batch
 * entry in place (rcp-1-prd-0-contract.md 7, 8.8). A production is saved as a draft (every edit a new revision),
 * then finalized once: + each output, − each used input at the same Store or Kitchen location, costs stamped by the
 * database (PKQ-110). RECIPE makes the one WIP item of a batch recipe scaled to "Kitna banana hai"; MANUAL makes
 * 1 … 10 outputs, each with a typed cost share % totalling exactly 100.00 (PKQ-121). An input may go below zero
 * (PKQ-122). A finalized production is taken back as a whole by one linked reversal with a reason; PRD-0 rows
 * (mode null) stay readable and reversible under their old rules.
 */
export const batchIdSchema = idSchema;

export const PRODUCTION_MODES = ['RECIPE', 'MANUAL'] as const;
export type ProductionMode = typeof PRODUCTION_MODES[number];
/** The list filter: REVERSED = a finalized production that was taken back. */
export const PRODUCTION_LIST_STATUSES = ['DRAFT', 'FINALIZED', 'REVERSED', 'CANCELLED'] as const;
export type ProductionStatus = 'DRAFT' | 'FINALIZED' | 'CANCELLED';
/** Typo guards (contract 8 D-10). */
export const MAX_PRODUCTION_LINES = 60;
export const MAX_PRODUCTION_OUTPUTS = 10;

/** An input as used: 0 (not used) … 100 000, up to 6 decimals. */
const usedQuantitySchema = z.string()
  .regex(/^[0-9]{1,6}(\.[0-9]{1,6})?$/, 'quantity must be a decimal string with up to 6 decimals, e.g. "0.15" (0 = not used)')
  .refine(value => Number(value) <= MAX_QUANTITY, `quantity must be at most ${MAX_QUANTITY}`);

/** Hundredths of a share text ("70" -> 7000n, "33.33" -> 3333n). */
export const shareHundredths = (share: string): bigint => (toMicro(share) + 5_000n) / 10_000n;

/** A cost share %: "0.01" … "100", up to two decimals (PKQ-121). */
export const shareSchema = z.string()
  .regex(/^[0-9]{1,3}(\.[0-9]{1,2})?$/, 'share_pct must be a percentage from "0.01" to "100" with up to 2 decimals')
  .refine(value => shareHundredths(value) >= 1n && shareHundredths(value) <= 10_000n, 'share_pct must be from 0.01 to 100');

const lineInputSchema = z.object({
  item_id: idSchema,
  pack_variant_id: idSchema.nullable().optional(),
  quantity: usedQuantitySchema,
  /** RECIPE: the recipe line this row follows (each line of the version exactly once); MANUAL: none. */
  recipe_line_no: z.number().int().min(1).max(MAX_PRODUCTION_LINES).optional(),
}).strict();

const outputInputSchema = z.object({
  item_id: idSchema,
  pack_variant_id: idSchema.nullable().optional(),
  /** null / absent in a draft; required at Finalize. */
  quantity: quantitySchema().nullable().optional(),
  /** MANUAL only. */
  share_pct: shareSchema.optional(),
}).strict();

const noteSchema = plainText('Note', 1, 200);
const outputsSchema = z.array(outputInputSchema).min(1).max(MAX_PRODUCTION_OUTPUTS);
const linesSchema = z.array(lineInputSchema).min(1).max(MAX_PRODUCTION_LINES);

export type ProductionLineInput = z.infer<typeof lineInputSchema>;
export type ProductionOutputInput = z.infer<typeof outputInputSchema>;

interface ModeShape {
  recipe_version_id?: string | undefined; make_quantity?: string | undefined;
  outputs: readonly ProductionOutputInput[]; lines: readonly ProductionLineInput[];
}

/**
 * The fields a mode allows (400 VALIDATION_ERROR): RECIPE names its version (on create) and "Kitna banana hai",
 * exactly one output without a share; MANUAL names no recipe, no make quantity and no recipe line numbers.
 */
export function modeIssues(mode: ProductionMode, value: ModeShape, creating: boolean): { path: (string | number)[]; message: string }[] {
  const issues: { path: (string | number)[]; message: string }[] = [];
  if (mode === 'RECIPE') {
    if (creating && value.recipe_version_id === undefined) issues.push({ path: ['recipe_version_id'], message: 'recipe_version_id is required for recipe production' });
    if (creating && value.make_quantity === undefined) issues.push({ path: ['make_quantity'], message: 'make_quantity is required for recipe production' });
    if (value.outputs.length !== 1) issues.push({ path: ['outputs'], message: 'recipe production makes exactly one item' });
    value.outputs.forEach((output, index) => {
      if (output.share_pct !== undefined) issues.push({ path: ['outputs', index, 'share_pct'], message: 'recipe production has no cost share' });
    });
    return issues;
  }
  if (value.recipe_version_id !== undefined) issues.push({ path: ['recipe_version_id'], message: 'manual production has no recipe' });
  if (value.make_quantity !== undefined) issues.push({ path: ['make_quantity'], message: 'manual production has no make_quantity' });
  value.lines.forEach((line, index) => {
    if (line.recipe_line_no !== undefined) issues.push({ path: ['lines', index, 'recipe_line_no'], message: 'manual production has no recipe lines' });
  });
  return issues;
}

export const productionCreateSchema = z.object({
  location_id: idSchema.optional(),
  mode: z.enum(PRODUCTION_MODES),
  recipe_version_id: idSchema.optional(),
  make_quantity: quantitySchema('make_quantity').optional(),
  outputs: outputsSchema,
  note: noteSchema.optional(),
  lines: linesSchema,
  finalize: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  for (const issue of modeIssues(value.mode, value, true)) ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
});
export type ProductionCreateInput = z.infer<typeof productionCreateSchema>;

/** The whole draft again; outputs[0].item_id = the draft's item (400 PRODUCTION_OUTPUT_FIXED). */
export const productionEditSchema = z.object({
  revision: z.number().int().min(0),
  make_quantity: quantitySchema('make_quantity').optional(),
  outputs: outputsSchema,
  note: noteSchema.nullable().optional(),
  lines: linesSchema,
}).strict();
export type ProductionEditInput = z.infer<typeof productionEditSchema>;

export const productionRevisionSchema = z.object({ revision: z.number().int().min(0) }).strict();

/** `reason` missing or blank -> 400 REASON_REQUIRED (the service); otherwise plain text of 3 … 200 characters. */
export const reverseBodySchema = z.object({ reason: z.string().max(800).optional() }).strict();
export const reasonSchema = plainText('Reason', 3, 200);

export const productionListQuerySchema = z.object({
  status: z.enum(PRODUCTION_LIST_STATUSES).optional(),
  location_id: idSchema.optional(),
  item_id: idSchema.optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  limit: recipeLimitParam.default(RECIPE_PAGE_DEFAULT),
  /** (business_date, created_at, id) of the last row. */
  cursor: cursorParam(z.tuple([dateParam, timestampText, z.uuid()])).optional(),
}).strict().refine(value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] });
export type ProductionListQuery = z.infer<typeof productionListQuerySchema>;

export const productionItemsQuerySchema = z.object({ location_id: idSchema.optional(), mode: z.enum(PRODUCTION_MODES) }).strict();
export type ProductionItemsQuery = z.infer<typeof productionItemsQuerySchema>;

export const productionPlanQuerySchema = z.object({
  item_id: idSchema,
  make_quantity: quantitySchema('make_quantity'),
  location_id: idSchema.optional(),
}).strict();
export type ProductionPlanQuery = z.infer<typeof productionPlanQuerySchema>;

/** Owner and Manager reverse any production any day (PKQ-76, MINOR-6) and finalize approval items at a kitchen (Q-046). */
export const BATCH_OWNER_MANAGER_ROLES: readonly string[] = ['OWNER', 'MANAGER'];
export const isOwnerOrManager = (role: string) => BATCH_OWNER_MANAGER_ROLES.includes(role);

/* ---------- the draft as stored (after the body rules) ---------- */

export interface DraftOutput { item_id: string; pack_variant_id: string | null; quantity: string | null; share_pct: string | null }
export interface DraftLine { item_id: string; pack_variant_id: string | null; quantity: string; recipe_line_no: number | null }
export interface ProductionDraft { outputs: DraftOutput[]; lines: DraftLine[] }

/**
 * The body rules with their own codes (contract 4): an item once among the outputs and once among the lines (400
 * DUPLICATE_PRODUCTION_ITEM), never both (409 PRODUCTION_INPUT_IS_OUTPUT); MANUAL shares: one output without a
 * share is 100; when every share is given they total exactly 100.00, and before a Finalize every share is given
 * (400 PRODUCTION_SHARES_NOT_100). RECIPE: the share is the database's (100).
 */
export function normaliseDraft(mode: ProductionMode, value: ModeShape, finalizing: boolean): ProductionDraft {
  const outputIds = value.outputs.map(output => output.item_id);
  const lineIds = value.lines.map(line => line.item_id);
  if (new Set(outputIds).size !== outputIds.length || new Set(lineIds).size !== lineIds.length) {
    throw new AppError(400, 'DUPLICATE_PRODUCTION_ITEM', 'Each item is written once among the items made and once among the inputs');
  }
  if (lineIds.some(id => outputIds.includes(id))) {
    throw new AppError(409, 'PRODUCTION_INPUT_IS_OUTPUT', 'An item made cannot also be used as an input');
  }
  const outputs: DraftOutput[] = value.outputs.map(output => ({
    item_id: output.item_id, pack_variant_id: output.pack_variant_id ?? null, quantity: output.quantity ?? null, share_pct: output.share_pct ?? null,
  }));
  if (mode === 'MANUAL') {
    if (outputs.length === 1 && outputs[0]!.share_pct === null) outputs[0]!.share_pct = '100';
    const given = outputs.filter(output => output.share_pct !== null);
    const total = given.reduce((sum, output) => sum + shareHundredths(output.share_pct!), 0n);
    if ((given.length === outputs.length && total !== 10_000n) || (finalizing && given.length !== outputs.length)) {
      throw new AppError(400, 'PRODUCTION_SHARES_NOT_100', 'The cost shares of the items made must total exactly 100%');
    }
  }
  return {
    outputs,
    lines: value.lines.map(line => ({
      item_id: line.item_id, pack_variant_id: line.pack_variant_id ?? null, quantity: line.quantity, recipe_line_no: line.recipe_line_no ?? null,
    })),
  };
}

/* ---------- numbers (the database rules, exactly) ---------- */

const MICRO = 1_000_000n;
/** a / b rounded half up to `scale` units (a, b ≥ 0, b > 0). */
const divRound = (a: bigint, b: bigint) => (2n * a + b) / (2n * b);

/** Scale of a recipe production in millionths: round(make ÷ recipe output, 6) (40 kg of a 20 kg recipe -> 2). */
export const scaleMicro = (makeQuantity: string, outputQuantity: string): bigint => divRound(toMicro(makeQuantity) * MICRO, toMicro(outputQuantity));

/** Planned base quantity of a recipe line in millionths: round(quantity_stock_base × scale, 6). */
export const plannedMicro = (quantityStockBase: string, scale: bigint): bigint => divRound(toMicro(quantityStockBase) * scale, MICRO);

/**
 * PKQ-121 cost split, in cents: output k ≥ 2 = round(total × share ÷ 100, 2); output 1 = total − the others (the
 * rounding remainder), so the outputs sum to the total. The database stamps the same figures (3.1).
 */
export function splitOutputCosts(totalCents: bigint, otherShares: readonly string[]): { first: bigint; others: bigint[] } {
  const others = otherShares.map(share => divRound(totalCents * shareHundredths(share), 10_000n));
  return { first: totalCents - others.reduce((sum, cost) => sum + cost, 0n), others };
}

/**
 * May this caller take the production back now (PRD-0 7.3, PKQ-76, MINOR-6; 5.4 1.6)? Owner / Manager: any
 * finalized production not yet reversed. Anyone else with "Record production": only on its business day (=
 * Finalize date), never one an Owner / Manager finalized (PRD-0 rows: recorded) nor one with any output item that
 * needs kitchen approval (now).
 */
export function canReverseProduction(row: { kind: 'BATCH' | 'REVERSAL'; status: ProductionStatus; reversed: boolean; today: boolean;
  byRole: string; approvalOutput: boolean }, role: string, canRecord: boolean): boolean {
  if (!canRecord || row.kind !== 'BATCH' || row.status !== 'FINALIZED' || row.reversed) return false;
  if (isOwnerOrManager(role)) return true;
  return row.today && !isOwnerOrManager(row.byRole) && !row.approvalOutput;
}

/* ---------- answer shapes (contract 4) ---------- */

export interface ProductionItemRef { id: string; code: string; name: string; name_ur: string | null; base_uom: string }

export interface ProductionOutputRow {
  output_no: number; item: ProductionItemRef; quantity: Qty | null; quantity_base: Qty | null; pack_label: string | null; share_pct: string | null;
}

export interface ProductionRow {
  id: string; batch_number: string; kind: 'BATCH' | 'REVERSAL'; mode: ProductionMode | null; status: ProductionStatus;
  location: { id: string; name: string };
  item: ProductionItemRef;
  make_quantity_base: Qty | null; quantity: Qty | null; quantity_base: Qty | null; pack_variant_id: string | null; pack_label: string | null;
  outputs: ProductionOutputRow[];
  revision: number; note: string | null; reason: string | null;
  reversal_of: { id: string; batch_number: string } | null;
  reversed_by: { id: string; batch_number: string; at: string; by_name: string } | null;
  recorded_by: Person; finalized_by: Person | null;
  created_at: string; finalized_at: string | null; business_date: string;
  can_edit: boolean; can_finalize: boolean; can_reverse: boolean;
  /** purchase.view. */
  total_cost?: Money | null;
}

export interface ProductionDetailOutput extends ProductionOutputRow {
  pack_variant_id: string | null;
  /** Drafts, stock.view. */
  stock_now?: Qty;
  /** purchase.view. */
  cost?: Money | null;
  unit_cost?: Money | null;
  /** Mahir 5.6 (4): the item's shelf life now; null when it has none. */
  shelf_life: { value: number; unit: ShelfLifeUnit } | null;
  /** Made at + shelf life (ISO); null unless a FINALIZED BATCH whose item has a shelf life. */
  use_before: string | null;
}

export interface ProductionDetailLine {
  line_no: number; item: ProductionItemRef & { is_wip: boolean }; recipe_line_no: number | null; planned_quantity_base: Qty | null;
  pack_variant_id: string | null; pack_label: string | null; quantity: Qty; quantity_base: Qty;
  /** Drafts, stock.view. */
  stock_now?: Qty;
  /** purchase.view. */
  rate?: string | null; rate_source?: StoredRateSource | null; cost?: Money | null;
}

export interface ProductionDetail extends Omit<ProductionRow, 'outputs'> {
  recipe: { version_id: string; version_no: number; output_quantity: Qty; scale: Qty } | null;
  /** Mahir 5.6 (4): finalized_at, else created_at (PRD-0 rows). */
  made_at: string;
  outputs: ProductionDetailOutput[];
  lines: ProductionDetailLine[];
  /** Finalized, purchase.view. */
  costs?: { input_cost: Money; extra_cost: Money; total_cost: Money | null; unpriced_lines: number } | null;
}

export interface ProductionPack { id: string; label: string; conversion_factor: Qty }

export interface ProductionItem {
  item_id: string; code: string; name: string; name_ur: string | null; base_uom: string; packs: ProductionPack[];
  recipe: { version_id: string; output_quantity: Qty } | null;
  recent_make: Qty[];
}

export interface ProductionPlanLine {
  recipe_line_no: number; item: { id: string; code: string; name: string; base_uom: string; is_wip: boolean };
  planned_quantity_base: Qty; packs: ProductionPack[];
  /** stock.view, with a location. */
  stock_now?: Qty;
  /** purchase.view. */
  rate?: string | null; line_cost?: Money | null;
}

export interface ProductionPlan {
  version_id: string; version_no: number; output_quantity: Qty; scale: Qty;
  /** purchase.view: round(recipe extra cost × scale, 2). */
  extra_cost?: Money;
  lines: ProductionPlanLine[];
}
