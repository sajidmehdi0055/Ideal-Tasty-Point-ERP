import { z } from 'zod';
import { idSchema } from '../../platform/validation/schemas.js';
import { money } from '../../platform/text/money.js';
import { plainText } from '../../platform/text/plain-text.js';
import { cursorParam, dateParam, timestampText } from './paging.js';
import { quantitySchema, RECIPE_ORDER_TYPES, RECIPE_PAGE_DEFAULT, recipeLimitParam, type Money, type Person, type Qty, type RecipeOrderType, type StoredRateSource } from './recipe.js';
import { toMicro } from './recipe-totals.js';

/**
 * Mahir parity slice 5.5, wastage (docs/engineering/mahir-5.5-wastage-contract.md):
 * raw (any non-WIP stock item), WIP (a WIP / batch item) and food (a menu
 * item size, whole plates, for one order type) is written, waits PENDING and
 * lowers stock only when an Owner or Manager approves it (PKQ-111). An
 * entry written by an Owner or Manager holding wastage.approve is approved
 * in the same save (D-3). Decided once, never edited, reversed or deleted.
 */
export const WASTAGE_KINDS = ['RAW', 'WIP', 'FOOD'] as const;
export type WastageKind = typeof WASTAGE_KINDS[number];
/** Fixed list (D-9): Kharab ho gaya, Gir gaya, Expiry guzar gayi, Jal gaya, Doosri (note required). */
export const WASTAGE_REASONS = ['SPOILED', 'DROPPED', 'EXPIRED', 'BURNT', 'OTHER'] as const;
export type WastageReason = typeof WASTAGE_REASONS[number];
export const WASTAGE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type WastageStatus = typeof WASTAGE_STATUSES[number];
/** FOOD: whole plates 1 … 1 000 (D-13); RAW / WIP: quantitySchema (> 0 … 100 000). */
export const MAX_FOOD_PLATES = 1000;
/** The order type of food wastage when none is chosen (D-1). */
export const DEFAULT_FOOD_ORDER_TYPE: RecipeOrderType = 'DINE_IN';
/** PKQ-111 / D-4: only these roles decide, whoever holds wastage.approve. */
export const WASTAGE_DECIDER_ROLES: readonly string[] = ['OWNER', 'MANAGER'];
export const isWastageDecider = (role: string) => WASTAGE_DECIDER_ROLES.includes(role);

/** D-3: an Owner or Manager holding wastage.approve who writes wastage approves it in the same save. */
export const selfApproves = (role: string, canApprove: boolean) => canApprove && isWastageDecider(role);

/** A note as sent (raw); the service applies the plain-text rule after the required-note check (WASTAGE_NOTE_REQUIRED). */
const rawNote = z.string().max(800).nullable().optional();
export const createNoteSchema = plainText('Note', 1, 200);
export const decisionNoteSchema = plainText('Note', 3, 200);

/** What is wasted, the fields of the body and of the preview query: kind-dependent (RAW / WIP an item, FOOD a size). */
const whatShape = {
  kind: z.enum(WASTAGE_KINDS),
  location_id: idSchema.optional(),
  item_id: idSchema.optional(),
  pack_variant_id: idSchema.nullable().optional(),
  menu_item_size_id: idSchema.optional(),
  order_type: z.enum(RECIPE_ORDER_TYPES).optional(),
  quantity: quantitySchema(),
};
type WhatInput = { kind: WastageKind; item_id?: string | undefined; pack_variant_id?: string | null | undefined;
  menu_item_size_id?: string | undefined; order_type?: string | undefined; quantity: string };

function checkWhat(value: WhatInput, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (value.kind === 'FOOD') {
    if (value.menu_item_size_id === undefined) issue('menu_item_size_id', 'menu_item_size_id is required for food wastage');
    if (value.item_id !== undefined) issue('item_id', 'food wastage names a menu item size, not a stock item');
    if (value.pack_variant_id !== undefined && value.pack_variant_id !== null) issue('pack_variant_id', 'food wastage has no pack');
    if (!/^[0-9]{1,6}(\.[0-9]{1,6})?$/.test(value.quantity) || toMicro(value.quantity) % 1_000_000n !== 0n || Number(value.quantity) > MAX_FOOD_PLATES) {
      issue('quantity', `food wastage is whole plates, 1 … ${MAX_FOOD_PLATES}`);
    }
    return;
  }
  if (value.item_id === undefined) issue('item_id', 'item_id is required for raw / WIP wastage');
  if (value.menu_item_size_id !== undefined) issue('menu_item_size_id', 'only food wastage names a menu item size');
  if (value.order_type !== undefined) issue('order_type', 'only food wastage has an order type');
}

export const wastageCreateSchema = z.object({ ...whatShape, reason: z.enum(WASTAGE_REASONS), note: rawNote }).strict().superRefine(checkWhat);
export type WastageCreateInput = z.infer<typeof wastageCreateSchema>;
/** The body after the service's note rule: note null or plain text 1 … 200. */
export type WastageCreate = Omit<WastageCreateInput, 'note'> & { note: string | null };

export const wastagePreviewQuerySchema = z.object(whatShape).strict().superRefine(checkWhat);
export type WastagePreviewQuery = z.infer<typeof wastagePreviewQuerySchema>;

export const wastageDecisionSchema = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: rawNote }).strict();
export type WastageDecisionInput = z.infer<typeof wastageDecisionSchema>;
export interface WastageDecision { decision: 'APPROVE' | 'REJECT'; note: string | null }

const filterShape = {
  /** Absent = "Sab" (entries of every status and the POS-5 spare rows). */
  status: z.enum(WASTAGE_STATUSES).optional(),
  kind: z.enum(WASTAGE_KINDS).optional(),
  location_id: idSchema.optional(),
  reason: z.enum(WASTAGE_REASONS).optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
};
const datesInOrder = (value: { date_from?: string | undefined; date_to?: string | undefined }) =>
  !value.date_from || !value.date_to || value.date_from <= value.date_to;
const datesMessage = { message: 'date_from must not be after date_to', path: ['date_from'] };

export const wastageListQuerySchema = z.object({
  ...filterShape,
  limit: recipeLimitParam.default(RECIPE_PAGE_DEFAULT),
  /** (at, id) of the last row; at = PostgreSQL timestamptz text in UTC. */
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(datesInOrder, datesMessage);
export type WastageListQuery = z.infer<typeof wastageListQuerySchema>;

export const wastageExportQuerySchema = z.object(filterShape).strict().refine(datesInOrder, datesMessage);
export type WastageFilters = z.infer<typeof wastageExportQuerySchema>;

export const wastageSummaryQuerySchema = z.object({ date: dateParam.optional() }).strict();

/** What the caller may see and do, from his effective permissions. */
export interface WastageAccess {
  /** purchase.view: Rs figures (RCP-1 5.5). */
  canSeeCost: boolean;
  /** stock.view: "Stock abhi" of preview and pending lines. */
  canSeeStock: boolean;
  /** wastage.approve (decisions further need an Owner / Manager user row). */
  canApprove: boolean;
}

/* ---------- money of a line (the database rule, exactly) ---------- */

/** round(text, 6) as millionths, half away from zero (PostgreSQL numeric round), for a non-negative decimal string. */
function roundedMicro(text: string): bigint {
  const [whole = '0', fraction = ''] = text.split('.');
  const kept = BigInt(whole) * 1_000_000n + BigInt((fraction + '000000').slice(0, 6));
  return (fraction[6] ?? '0') >= '5' ? kept + 1n : kept;
}

/** Cents of round(quantity_base × round(rate, 6), 2): the stored rate is numeric(18,6), the cost numeric(14,2). */
export function lineCostCents(quantityBase: string, rate: string): bigint {
  const product = toMicro(quantityBase) * roundedMicro(rate);
  return (product + 5_000_000_000n) / 10_000_000_000n;
}

/** A rate per base unit as money for showing (2 decimals, half away from zero); costs are counted with the rate itself. */
export const rateMoney = (rate: string): Money => money((roundedMicro(rate) + 5_000n) / 10_000n);

/** Cents as money text (the one helper of platform/text/money: a negative value keeps its sign). */
export const centsText: (cents: bigint) => Money = money;

/* ---------- answer shapes (contract 4) ---------- */

export interface WastageItemRef { id: string; code: string; name: string; name_ur: string | null; base_uom: string }

export interface WastageRow {
  source: 'ENTRY' | 'SPARE';
  id: string;
  wastage_number: string | null;
  kind: WastageKind | null;
  status: WastageStatus | 'SPARE';
  at: string;
  business_date: string;
  location: { id: string; name: string } | null;
  department_name: string | null;
  item: WastageItemRef | null;
  size: { id: string; item_name: string; size_name: string } | null;
  order_type: RecipeOrderType | null;
  quantity: Qty;
  pack_label: string | null;
  quantity_base: Qty | null;
  reason: WastageReason | null;
  note: string | null;
  spare_reason: string | null;
  order_number: number | null;
  recorded_by: Person | null;
  decided_by: Person | null;
  decided_at: string | null;
  decision_note: string | null;
  can_decide: boolean;
  /** purchase.view only; never for SPARE. APPROVED: the stored total (null while a line has no rate); PENDING: today's rates. */
  value?: Money | null;
  value_is_estimate?: boolean;
}

export interface WastageDetailLine {
  line_no: number;
  item: WastageItemRef;
  quantity_base: Qty;
  /** PENDING, stock.view: the balance at the entry's location now. */
  stock_now?: Qty;
  /** purchase.view. */
  rate?: Money | null;
  rate_source?: StoredRateSource | null;
  cost?: Money | null;
  covered_by_count: { count_number: string } | null;
}

export interface WastageDetail extends WastageRow {
  recipe: { version_id: string; version_no: number } | null;
  /** purchase.view: lines without a rate. */
  unpriced_lines?: number;
  lines: WastageDetailLine[];
}

export interface WastagePreview {
  recipe: { version_id: string; version_no: number } | null;
  lines: { item: WastageItemRef; quantity_base: Qty; stock_now?: Qty; rate?: Money | null; cost?: Money | null }[];
  total?: Money | null;
  unpriced_lines?: number;
}

export interface WastageSummary {
  date: string;
  entries_today: number;
  pending_count: number;
  top_reason_week: WastageReason | null;
  value_today?: Money;
}

/** The export's fixed columns (the order export's cell rules); value columns only with purchase.view. */
export const WASTAGE_CSV_COLUMNS: readonly string[] = ['at', 'business_date', 'source', 'wastage_number', 'kind', 'status', 'location', 'department',
  'item_code', 'item', 'size', 'order_type', 'quantity', 'unit', 'quantity_base', 'base_uom', 'reason', 'note', 'spare_reason', 'order_number',
  'recorded_by', 'decided_by', 'decided_at', 'decision_note'];
export const WASTAGE_CSV_VALUE_COLUMNS: readonly string[] = ['value', 'value_is_estimate'];
