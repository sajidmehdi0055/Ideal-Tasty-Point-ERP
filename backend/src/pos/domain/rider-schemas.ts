import { z } from 'zod';
import { boolParam } from '../../platform/validation/schemas.js';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT, timestampText } from '../../inventory/domain/paging.js';
import { moneyZero, optionalNote, requiredNote } from './pay-schemas.js';
import { idSchema, nameText, noRefused, paisa, refusedMessage, sortOrder, urduText } from './schemas.js';

/**
 * Request schemas of POS-4 (docs/engineering/pos-4-contract.md 6.4 – 6.10).
 * Every object is strict (unknown property -> 400 VALIDATION_ERROR). Money is
 * a decimal string with at most 2 decimals, normalised to 2 decimals.
 */

/** O-11 typo guard: a delivery charge or the change for a rider at most Rs 100 000. */
export const RIDER_MONEY_MAX = '100000.00';
const upTo100k = (field: string) => moneyZero.refine(value => paisa(value) <= paisa(RIDER_MONEY_MAX), `${field} can be at most Rs 100,000`);
const uniqueIds = (min: number, max: number, label: string) => z.array(idSchema).min(min).max(max)
  .refine(ids => new Set(ids).size === ids.length, `${label}: each id once`);
const PHONE = /^[+]?[0-9][0-9 -]{5,18}[0-9]$/;
const phoneText = z.string().trim().regex(PHONE, 'phone: digits, spaces or "-", 7 … 20 characters, may start with "+"');

/* ---------- delivery areas and riders (6.5) ---------- */

export const areaCreateSchema = z.object({
  name: nameText(40),
  name_ur: urduText(60).optional(),
  delivery_charge: upTo100k('Delivery charge'),
  return_minutes: z.number().int().min(5).max(720),
  sort_order: sortOrder.optional(),
}).strict();
export type AreaCreateInput = z.infer<typeof areaCreateSchema>;

export const areaPatchSchema = z.object({
  name: nameText(40).optional(),
  name_ur: urduText(60).optional(),
  delivery_charge: upTo100k('Delivery charge').optional(),
  return_minutes: z.number().int().min(5).max(720).optional(),
  sort_order: sortOrder.optional(),
  active: z.boolean().optional(),
}).strict();
export type AreaPatchInput = z.infer<typeof areaPatchSchema>;

export const activeQuerySchema = z.object({ active: boolParam.optional() }).strict();

export const riderCreateSchema = z.object({
  name: nameText(40),
  phone: phoneText,
  note: optionalNote(3, 200, 'Note'),
}).strict();
export type RiderCreateInput = z.infer<typeof riderCreateSchema>;

export const riderPatchSchema = z.object({
  name: nameText(40).optional(),
  phone: phoneText.optional(),
  note: optionalNote(3, 200, 'Note'),
  active: z.boolean().optional(),
}).strict();
export type RiderPatchInput = z.infer<typeof riderPatchSchema>;

/* ---------- hand-over (6.6) and rider receipt (6.7) ---------- */

export const handoverSchema = z.object({
  order_ids: uniqueIds(1, 10, 'order_ids'),
  change_amount: upTo100k('Change').default('0.00'),
  confirm_not_ready: z.boolean().optional(),
}).strict();
export type HandoverInput = z.infer<typeof handoverSchema>;

/** UI Counter 8: the hand-overs the window "Rider wapas" showed. */
export const riderReturnSchema = z.object({ handover_ids: uniqueIds(1, 200, 'handover_ids') }).strict();

/** A payment reference: trimmed, 1 … 40 characters, no hidden characters; empty -> null (as POS-3). */
const referenceText = z.string().trim().max(40).refine(noRefused, refusedMessage('Reference'))
  .transform(value => (value === '' ? null : value)).nullable().optional();

export const receiptSchema = z.object({
  handovers: z.array(z.object({
    handover_id: idSchema,
    method_id: idSchema.optional(),
    reference: referenceText,
  }).strict()).max(50).refine(rows => new Set(rows.map(row => row.handover_id)).size === rows.length, 'handovers: each hand-over once'),
  change_slip_ids: uniqueIds(0, 20, 'change_slip_ids'),
  expected_total: moneyZero,
  note: optionalNote(3, 200, 'Note'),
}).strict().refine(value => value.handovers.length + value.change_slip_ids.length > 0,
  { message: 'Select at least one order or one change slip', path: ['handovers'] });
export type ReceiptInput = z.infer<typeof receiptSchema>;

/* ---------- delivery charge change (6.4.1, PKQ-41) ---------- */

export const chargeChangeSchema = z.object({
  delivery_charge: upTo100k('Delivery charge'),
  expected_delivery_charge: moneyZero,
  reason: requiredNote(3, 200, 'Reason'),
  /** POS-5 (pos-5-contract.md 6.16, re-check N-1): "I know an unpaid bill was printed" (a decrease after a print). */
  printed_bill_ack: z.boolean().optional(),
}).strict();
export type ChargeChangeInput = z.infer<typeof chargeChangeSchema>;

/** Mahir 1.11 (B3, D-10): the planned rider of one order (null = cleared) and the plan the screen showed. */
export const plannedRiderSchema = z.object({
  rider_id: idSchema.nullable(),
  expected_rider_id: idSchema.nullable(),
}).strict();
export type PlannedRiderInput = z.infer<typeof plannedRiderSchema>;

/**
 * Mahir 1.11 (B4, D-11, D-12): the area / address correction of one order after send, with the values the screen
 * showed (`expected`) and, when the area changes, the new area's charge it showed.
 */
export const deliveryCorrectionSchema = z.object({
  delivery_area_id: idSchema,
  delivery_address: requiredNote(1, 300, 'Address'),
  reason: requiredNote(3, 200, 'Reason'),
  expected: z.object({
    delivery_area_id: idSchema,
    delivery_address: z.string().max(300),
    delivery_charge: moneyZero,
  }).strict(),
  expected_new_area_charge: moneyZero.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.delivery_area_id !== value.expected.delivery_area_id && value.expected_new_area_charge === undefined) {
    ctx.addIssue({ code: 'custom', path: ['expected_new_area_charge'], message: "Send the new area's charge the screen showed" });
  }
});
export type DeliveryCorrectionInput = z.infer<typeof deliveryCorrectionSchema>;

/* ---------- reads (6.8) ---------- */

export const handoversQuerySchema = z.object({
  day_id: idSchema.optional(),
  rider_id: idSchema.optional(),
  status: z.enum(['OUT', 'SETTLED']).optional(),
  late: boolParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type HandoversQuery = z.infer<typeof handoversQuerySchema>;

export const receiptsQuerySchema = z.object({
  day_id: idSchema.optional(),
  rider_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type ReceiptsQuery = z.infer<typeof receiptsQuerySchema>;

/** Mahir parity 2.8: GET /api/pos/dispatcher (default day: the OPEN one, else the newest). */
export const dispatcherQuerySchema = z.object({ day_id: idSchema.optional() }).strict();
export type DispatcherQuery = z.infer<typeof dispatcherQuerySchema>;

/* ---------- day close (6.10) ---------- */

export const dayCloseSchema = z.object({
  riders_out_confirm: z.object({
    handovers: z.number().int().min(0).max(1_000_000),
    orders_due: moneyZero,
    change_slips: z.number().int().min(0).max(1_000_000),
    change_out: moneyZero,
    out_digest: z.string().regex(/^[0-9a-f]{32}$/, 'out_digest: the value the day-close answer gave'),
  }).strict().optional(),
}).strict();
export type DayCloseInput = z.infer<typeof dayCloseSchema>;
