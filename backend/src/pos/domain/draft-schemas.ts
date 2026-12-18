import { z } from 'zod';
import { freeText, MAX_PRODUCED_LINES, ORDER_TYPES, shownMoney } from './order-schemas.js';
import { idSchema } from './schemas.js';
import type { DraftLine, DraftSnapshot } from './draft-types.js';

/**
 * Request schemas of Mahir parity slice 1.6 (docs/engineering/mahir-1.6-hold-drafts-contract.md 5.1 – 5.3). Every
 * object is strict (unknown property -> 400 VALIDATION_ERROR); plain-text rules of freeText everywhere, blank -> null.
 * The ids are only shape-checked: they are hints the Counter reads back, never resolved here (D-8, D-13).
 */

/** Hold body limits (5.1): top lines as an order request (50), every line as the produced lines of one (200). */
export const MAX_DRAFT_TOP_LINES = 50;
export const MAX_DRAFT_LINES = 250;

const optionalText = (max: number, field: string) => freeText(max, field).nullable().optional();
const requiredText = (max: number, field: string) => freeText(max, field)
  .refine(value => value !== null, `${field}: 1 … ${max} characters`).transform(value => value as string);
const optionalId = idSchema.nullable().optional();

const draftAddonSchema = z.object({
  addon_id: idSchema,
  name: requiredText(80, 'Add-on name'),
  unit_price: shownMoney,
}).strict();

export const draftLineSchema = z.object({
  line_kind: z.enum(['ITEM', 'DEAL', 'DEAL_PART']),
  menu_item_id: idSchema,
  menu_item_size_id: optionalId,
  deal_part_id: optionalId,
  item_name: requiredText(120, 'Item name'),
  size_name: optionalText(40, 'Size name'),
  quantity: z.number().int().min(1).max(999),
  unit_price: shownMoney,
  addons: z.array(draftAddonSchema).max(10).optional(),
  instruction: optionalText(140, 'Instruction'),
}).strict().superRefine((line, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (line.line_kind !== 'DEAL' && line.menu_item_size_id == null) issue('menu_item_size_id', 'Only a deal line has no size');
  if (line.line_kind === 'DEAL_PART' && line.deal_part_id == null) issue('deal_part_id', 'A deal part names its part');
  if (line.line_kind !== 'DEAL_PART' && line.deal_part_id != null) issue('deal_part_id', 'Only a deal part names a part');
  if (line.line_kind !== 'DEAL_PART' && line.quantity > 99) issue('quantity', 'Quantity: a whole number 1 … 99');
}).transform((line): DraftLine => ({
  line_kind: line.line_kind,
  menu_item_id: line.menu_item_id,
  menu_item_size_id: line.menu_item_size_id ?? null,
  deal_part_id: line.deal_part_id ?? null,
  item_name: line.item_name,
  size_name: line.size_name ?? null,
  quantity: line.quantity,
  unit_price: line.unit_price,
  addons: line.addons ?? [],
  instruction: line.instruction ?? null,
}));

const draftLines = z.array(draftLineSchema).min(1).max(MAX_DRAFT_LINES).superRefine((lines, ctx) => {
  const top = lines.filter(line => line.line_kind !== 'DEAL_PART').length;
  if (top > MAX_DRAFT_TOP_LINES) ctx.addIssue({ code: 'custom', message: `At most ${MAX_DRAFT_TOP_LINES} items or deals in a held order` });
  if (lines.length > MAX_PRODUCED_LINES) ctx.addIssue({ code: 'custom', message: `At most ${MAX_PRODUCED_LINES} lines in a held order (deal parts included)` });
  lines.forEach((line, index) => {
    if (line.line_kind !== 'DEAL_PART') return;
    if (index === 0) ctx.addIssue({ code: 'custom', path: [0, 'line_kind'], message: 'The first line is not a deal part' });
    else if (lines[index - 1]!.line_kind === 'ITEM') {
      ctx.addIssue({ code: 'custom', path: [index, 'line_kind'], message: 'A deal part follows its deal' });
    }
  });
});

const coversField = z.number().int('Covers: a whole number 1 … 99').min(1, 'Covers: a whole number 1 … 99').max(99, 'Covers: a whole number 1 … 99')
  .nullable().optional();

/** 5.1 Hold. The cart may be half filled: no order-type rule and no phone pattern here (every Send check runs again). */
export const draftHoldSchema = z.object({
  pos_counter_id: idSchema,
  order_type: z.enum(ORDER_TYPES),
  customer_id: optionalId,
  customer_name: optionalText(60, 'Customer name'),
  customer_phone: optionalText(40, 'Customer phone'),
  delivery_address_id: optionalId,
  delivery_address: optionalText(300, 'Delivery address'),
  delivery_area_id: optionalId,
  pos_table_id: optionalId,
  waiter_id: optionalId,
  covers: coversField,
  order_reference: optionalText(30, 'Reference'),
  kitchen_remark: optionalText(140, 'Kitchen remarks'),
  bill_remark: optionalText(140, 'Bill remarks'),
  lines: draftLines,
}).strict();
export type DraftHoldInput = z.infer<typeof draftHoldSchema>;

/** The stored snapshot (5.1): the parsed body without pos_counter_id, every field present, plus "v": 1. */
export function draftSnapshotOf(input: DraftHoldInput): DraftSnapshot {
  return {
    v: 1,
    order_type: input.order_type,
    customer_id: input.customer_id ?? null,
    customer_name: input.customer_name ?? null,
    customer_phone: input.customer_phone ?? null,
    delivery_address_id: input.delivery_address_id ?? null,
    delivery_address: input.delivery_address ?? null,
    delivery_area_id: input.delivery_area_id ?? null,
    pos_table_id: input.pos_table_id ?? null,
    waiter_id: input.waiter_id ?? null,
    covers: input.covers ?? null,
    order_reference: input.order_reference ?? null,
    kitchen_remark: input.kitchen_remark ?? null,
    bill_remark: input.bill_remark ?? null,
    lines: input.lines,
  };
}

/** 5.3 Resume / discard. */
export const draftEndSchema = z.object({ pos_counter_id: idSchema }).strict();

/** 5.2 List: exactly one of pos_counter_id or all=true. */
export const draftListQuerySchema = z.object({
  pos_counter_id: idSchema.optional(),
  all: z.literal('true').optional(),
}).strict().refine(query => (query.pos_counter_id === undefined) !== (query.all === undefined),
  'Send either pos_counter_id or all=true');
export type DraftListQuery = { counterId: string } | { all: true };
