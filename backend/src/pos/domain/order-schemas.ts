import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors.js';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText } from '../../inventory/domain/paging.js';
import { hasVisible, idSchema, noRefused, normaliseMoney, refusedMessage } from './schemas.js';

/** U+FE0E / U+FE0F (text / emoji presentation), added by phone keyboards after an emoji or a symbol. */
export const stripVariationSelectors = (value: string) => value.replace(/[\ufe0e\ufe0f]/gu, '');

/**
 * Request schemas of POS-2 (docs/engineering/pos-2-contract.md 6.1, 6.4 –
 * 6.11). Every object is strict (unknown property -> 400 VALIDATION_ERROR).
 */

/**
 * Optional text (6.1): trimmed, 1 … max characters; the refused characters of
 * names (controls, separators, U+2800, the default-ignorable and format
 * characters other than ZWNJ / ZWJ / LRM / RLM; review fix S-MINOR-2,
 * contract 20) are refused, except the emoji / text variation selectors
 * U+FE0E / U+FE0F that phone keyboards add, which are removed (POS-3 C-c);
 * text without any visible character (empty, or only white space / ZWNJ / RLM
 * …) -> null, so a required field (delivery name and address) then answers
 * 400. The refusal names the field (C-d).
 */
export const freeText = (max: number, field: string) => z.string().overwrite(stripVariationSelectors).trim().max(max)
  .refine(noRefused, refusedMessage(field))
  .transform(value => (hasVisible(value) ? value : null));
const optionalText = (max: number, field: string) => freeText(max, field).nullable().optional();
/** The phone as typed, trimmed; empty -> null. */
const phoneText = z.string().trim().max(40).transform(value => (value === '' ? null : value))
  .pipe(z.string().regex(/^[+]?[0-9][0-9 -]{5,18}[0-9]$/, 'phone: digits, spaces or "-", 7 … 20 characters, may start with "+"').nullable())
  .nullable().optional();
/** Money the screen showed ("1250", "1250.5", "1250.50"), normalised to two decimals; 0 … 99 999 999 999.99. */
const shownMoney = z.string().regex(/^(0|[1-9][0-9]{0,10})(\.[0-9]{1,2})?$/, 'must be an amount such as "1250" or "1250.50"').transform(normaliseMoney);

/** Ids, each once. */
const uniqueIds = (max: number, label: string) => z.array(idSchema).max(max).refine(ids => new Set(ids).size === ids.length, `${label}: each id once`);

export const ORDER_TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY'] as const;

const cartItemLine = z.object({
  kind: z.literal('ITEM'),
  size_id: idSchema,
  quantity: z.number().int().min(1).max(99),
  addon_ids: uniqueIds(10, 'addon_ids').optional(),
  instruction: optionalText(140, 'Instruction'),
  expected_line_total: shownMoney,
}).strict();

const dealPartChoice = z.object({
  part_id: idSchema,
  size_id: idSchema,
  quantity: z.number().int().min(1).max(999),
  addon_ids: uniqueIds(10, 'addon_ids').optional(),
  instruction: optionalText(140, 'Instruction'),
}).strict();

const cartDealLine = z.object({
  kind: z.literal('DEAL'),
  item_id: idSchema,
  quantity: z.number().int().min(1).max(99),
  parts: z.array(dealPartChoice).min(1).max(40),
  expected_line_total: shownMoney,
}).strict();

export const cartLineSchema = z.discriminatedUnion('kind', [cartItemLine, cartDealLine]);
export type CartLine = z.infer<typeof cartLineSchema>;
export type CartItemLine = z.infer<typeof cartItemLine>;
export type CartDealLine = z.infer<typeof cartDealLine>;

/** Produced order lines of one request (deal parts included), 6.5. */
export const MAX_PRODUCED_LINES = 200;

const cartLines = z.array(cartLineSchema).min(1).max(50).superRefine((lines, ctx) => {
  const produced = lines.reduce((n, line) => n + (line.kind === 'ITEM' ? 1 : 1 + line.parts.length), 0);
  if (produced > MAX_PRODUCED_LINES) {
    ctx.addIssue({ code: 'custom', message: `At most ${MAX_PRODUCED_LINES} order lines per request (deal parts included)` });
  }
});

/** POS-4 (pos-4-contract.md 6.4): a delivery charge (0 … 100 000) and the area's charge the screen showed. */
const deliveryMoney = z.string().regex(/^[0-9]{1,12}(\.[0-9]{1,2})?$/, 'must be an amount such as "150" or "150.50"').transform(normaliseMoney)
  .transform(value => value.replace(/^0+(?=[0-9])/, ''));
const codePoints = (value: string) => [...value].length;

export const createOrderSchema = z.object({
  pos_counter_id: idSchema,
  order_type: z.enum(ORDER_TYPES),
  pos_table_id: idSchema.nullable().optional(),
  customer_name: optionalText(60, 'Customer name'),
  customer_phone: phoneText,
  delivery_address: optionalText(300, 'Delivery address'),
  menu_version: z.string().regex(/^[0-9]{1,19}$/, 'menu_version: the selling menu version'),
  expected_total: shownMoney,
  lines: cartLines,
  /** POS-4 (6.4): required for DELIVERY, refused for other types. */
  delivery_area_id: idSchema.optional(),
  expected_delivery_charge: deliveryMoney.optional(),
  /** PKQ-41 (6.4): the cashier lowers or removes the charge in the cart (DELIVERY only; pos.delivery.charge.edit). */
  delivery_charge_change: z.object({
    delivery_charge: deliveryMoney.refine(value => value.split('.')[0]!.length <= 6 && Number(value) <= 100000, 'Delivery charge can be at most Rs 100,000'),
    reason: freeText(200, 'Reason').refine(value => value !== null && codePoints(value) >= 3 && codePoints(value) <= 200, 'Reason: 3 … 200 characters')
      .transform(value => value as string),
  }).strict().optional(),
  /**
   * POS-5 (pos-5-contract.md 5.2, O-17): an order discount given with the order, only by a holder of
   * pos.discount.approve (a Cashier asks after Send); written right after the order insert.
   */
  discount: z.object({
    kind: z.enum(['AMOUNT', 'PERCENT']),
    value: shownMoney.refine(value => value !== '0.00', 'must be more than 0'),
    reason: freeText(200, 'Reason').refine(value => value !== null && codePoints(value) >= 3 && codePoints(value) <= 200, 'Reason: 3 … 200 characters')
      .transform(value => value as string),
    expected_amount: shownMoney,
  }).strict().superRefine((value, ctx) => {
    const [whole, fraction = ''] = value.value.split('.');
    const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (value.kind === 'PERCENT' && hundredths > 10_000) ctx.addIssue({ code: 'custom', path: ['value'], message: 'A percent is 0.01 … 100.00' });
    if (value.kind === 'AMOUNT' && hundredths > 10_000_000) ctx.addIssue({ code: 'custom', path: ['value'], message: 'An amount is at most 100000.00' });
  }).optional(),
}).strict().superRefine((value, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const has = (field: unknown) => field !== undefined && field !== null;
  if (value.order_type === 'DINE_IN') {
    if (!has(value.pos_table_id)) issue('pos_table_id', 'A dine-in order needs a table');
    for (const field of ['customer_name', 'customer_phone', 'delivery_address'] as const) {
      if (has(value[field])) issue(field, 'A dine-in order has no customer details');
    }
  } else {
    if (has(value.pos_table_id)) issue('pos_table_id', 'Only a dine-in order has a table');
    if (value.order_type === 'TAKEAWAY' && has(value.delivery_address)) issue('delivery_address', 'A takeaway order has no delivery address');
    if (value.order_type === 'DELIVERY') {
      for (const field of ['customer_name', 'customer_phone', 'delivery_address'] as const) {
        if (!has(value[field])) issue(field, 'A delivery order needs the customer name, phone and address');
      }
    }
  }
  // POS-4 (6.4): the delivery area and the charge the screen showed, for DELIVERY only.
  if (value.order_type === 'DELIVERY') {
    if (!has(value.delivery_area_id)) issue('delivery_area_id', 'A delivery order needs its delivery area');
    if (!has(value.expected_delivery_charge)) issue('expected_delivery_charge', 'Send the delivery charge the screen showed');
  } else {
    for (const field of ['delivery_area_id', 'expected_delivery_charge', 'delivery_charge_change'] as const) {
      if (has(value[field])) issue(field, 'Only a delivery order has a delivery area and charge');
    }
  }
  if (value.delivery_charge_change && value.expected_delivery_charge !== undefined
    && value.delivery_charge_change.delivery_charge === value.expected_delivery_charge) {
    issue('delivery_charge_change', 'The delivery charge is already this amount; nothing to change');
  }
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const addLinesSchema = z.object({
  menu_version: z.string().regex(/^[0-9]{1,19}$/, 'menu_version: the selling menu version'),
  expected_batch_total: shownMoney,
  lines: cartLines,
}).strict();
export type AddLinesInput = z.infer<typeof addLinesSchema>;

export const doneSchema = z.object({ confirm_not_ready: z.boolean().optional() }).strict();

export const lineIdsSchema = z.object({
  line_ids: z.array(idSchema).min(1).max(200).refine(ids => new Set(ids).size === ids.length, 'line_ids: each id once').optional(),
}).strict();

export const settingsSchema = z.object({ late_after_minutes: z.number().int().min(1).max(240) }).strict();
export const availabilitySchema = z.object({ available: z.boolean() }).strict();
export const boardQuerySchema = z.object({ department_id: idSchema.optional() }).strict();

export const ORDER_STATES = ['IN_KITCHEN', 'READY', 'DONE'] as const;
/** Keyset of the order board: (created_at text, id) for IN_KITCHEN / READY, (done_at text, id) for DONE. */
export const ordersQuerySchema = z.object({
  state: z.enum(ORDER_STATES),
  day_id: idSchema.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type OrdersQuery = z.infer<typeof ordersQuerySchema>;

export const daysQuerySchema = z.object({
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type DaysQuery = z.infer<typeof daysQuerySchema>;

/* ---------- Idempotency-Key (6.1) ---------- */

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** The Idempotency-Key header: 400 IDEMPOTENCY_KEY_REQUIRED / INVALID_IDEMPOTENCY_KEY. */
export function idempotencyKeyOf(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined || value === '') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with this request');
  if (!IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key: 1 … 128 letters, digits, "_" or "-"');
  }
  return value;
}

/** JSON with object keys sorted at every level (arrays keep their order). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** request_hash (6.1): SHA-256 hex of the canonical JSON of { route, body }. */
export function requestHash(route: string, body: unknown): string {
  return createHash('sha256').update(canonicalJson({ route, body })).digest('hex');
}
