import { z } from 'zod';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText } from '../../inventory/domain/paging.js';
import { AppError } from '../../errors.js';
import { idSchema, normaliseMoney } from './schemas.js';
import { DATE_KINDS, DELIVERY_STEPS, isDeliveryLike, KITCHEN_STEPS, ORDER_TYPES, type PaymentState } from './order-types.js';
import { approverSchema, type ApproverInput } from '../../auth/approver-check.js';

export { stripVariationSelectors, freeText } from '../../platform/text/plain-text.js';
import { codePoints, freeText } from '../../platform/text/plain-text.js';

/**
 * Request schemas of POS-2 (docs/engineering/pos-2-contract.md 6.1, 6.4 –
 * 6.11). Every object is strict (unknown property -> 400 VALIDATION_ERROR).
 */

/**
 * Mahir 1.8 (mahir-1.8-discount-popup-contract.md 6): the approver a Cashier's
 * discount names. Defined once in auth/approver-check.ts (Mahir 4.4), POS
 * files import it from here; the password is never hashed into the retry row
 * (withoutApproverPassword).
 */
export { approverSchema, type ApproverInput };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A deep copy of a request body without `approver.password`,
 * `discount.approver.password` and (Mahir 1.10, H-3) `receiver.password`
 * (S-4): the request hash of a discount, a create, a Pay & Send or a cash
 * entry is computed over this, so the stored row never depends on the
 * password and a retry without it replays.
 */
export function withoutApproverPassword(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const copy = structuredClone(raw);
  const strip = (holder: unknown, field: 'approver' | 'receiver' = 'approver') => {
    if (isRecord(holder)) {
      const person = holder[field];
      if (isRecord(person)) delete person.password;
    }
  };
  strip(copy);
  strip(copy.discount);
  strip(copy, 'receiver');
  return copy;
}

export const optionalText = (max: number, field: string) => freeText(max, field).nullable().optional();
/** The longest customer phone, as typed (the order's phone pattern and the held order's plain text alike). */
export const CUSTOMER_PHONE_MAX = 40;
/**
 * Text fields an order request and a held order (draft-schemas.ts, Mahir 1.6) share: the same length limits and the
 * same messages.
 */
export const instructionField = optionalText(140, 'Instruction');
export const customerNameField = optionalText(60, 'Customer name');
export const deliveryAddressField = optionalText(300, 'Delivery address');
export const orderReferenceField = optionalText(30, 'Reference');
export const kitchenRemarkField = optionalText(140, 'Kitchen remarks');
export const billRemarkField = optionalText(140, 'Bill remarks');
/** The phone as typed, trimmed; empty -> null. */
const phoneText = z.string().trim().max(CUSTOMER_PHONE_MAX).transform(value => (value === '' ? null : value))
  .pipe(z.string().regex(/^[+]?[0-9][0-9 -]{5,18}[0-9]$/, 'phone: digits, spaces or "-", 7 … 20 characters, may start with "+"').nullable())
  .nullable().optional();
/** Money the screen showed ("1250", "1250.5", "1250.50"), normalised to two decimals; 0 … 99 999 999 999.99. */
export const shownMoney = z.string().regex(/^(0|[1-9][0-9]{0,10})(\.[0-9]{1,2})?$/, 'must be an amount such as "1250" or "1250.50"').transform(normaliseMoney);

/** Ids, each once. */
const uniqueIds = (max: number, label: string) => z.array(idSchema).max(max).refine(ids => new Set(ids).size === ids.length, `${label}: each id once`);

export { ORDER_TYPES };

/** Mahir 3.4 (D-6): "sell it anyway" outside the item's / deal's timing (menu.availability); only `true` or absent. */
const sellOutsideTime = z.literal(true).optional();

const cartItemLine = z.object({
  kind: z.literal('ITEM'),
  size_id: idSchema,
  quantity: z.number().int().min(1).max(99),
  addon_ids: uniqueIds(10, 'addon_ids').optional(),
  instruction: instructionField,
  expected_line_total: shownMoney,
  sell_outside_time: sellOutsideTime,
}).strict();

const dealPartChoice = z.object({
  part_id: idSchema,
  size_id: idSchema,
  quantity: z.number().int().min(1).max(999),
  addon_ids: uniqueIds(10, 'addon_ids').optional(),
  instruction: instructionField,
}).strict();

const cartDealLine = z.object({
  kind: z.literal('DEAL'),
  item_id: idSchema,
  quantity: z.number().int().min(1).max(99),
  parts: z.array(dealPartChoice).min(1).max(40),
  expected_line_total: shownMoney,
  sell_outside_time: sellOutsideTime,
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

/**
 * Mahir parity 1.4 (mahir-1.4-waiter-covers-contract.md 5.2, 5.3, D-3, D-5): the waiter of a dine-in order (an active
 * waiter of the branch) and its covers (guests), a whole number 1 … 99; absent or null = none.
 */
const waiterField = idSchema.nullable().optional();
export const coversField = z.number().int('Covers: a whole number 1 … 99').min(1, 'Covers: a whole number 1 … 99').max(99, 'Covers: a whole number 1 … 99')
  .nullable().optional();

/** POS-4 (pos-4-contract.md 6.4): a delivery charge (0 … 100 000) and the area's charge the screen showed. */
const deliveryMoney = z.string().regex(/^[0-9]{1,12}(\.[0-9]{1,2})?$/, 'must be an amount such as "150" or "150.50"').transform(normaliseMoney)
  .transform(value => value.replace(/^0+(?=[0-9])/, ''));

export const createOrderSchema = z.object({
  pos_counter_id: idSchema,
  order_type: z.enum(ORDER_TYPES),
  /** Mahir 1.4 (D-1, D-2): optional on DINE_IN; a dine-in order without a table draws the day's token. */
  pos_table_id: idSchema.nullable().optional(),
  /** Mahir 1.4 (5.2): DINE_IN only. */
  waiter_id: waiterField,
  covers: coversField,
  customer_name: customerNameField,
  customer_phone: phoneText,
  delivery_address: deliveryAddressField,
  menu_version: z.string().regex(/^[0-9]{1,19}$/, 'menu_version: the selling menu version'),
  expected_total: shownMoney,
  lines: cartLines,
  /**
   * Mahir parity 1.2 (mahir-1.2-customer-address-contract.md 3 A9): the customer record of a takeaway or delivery
   * order (required for DELIVERY: 422 CUSTOMER_REQUIRED, see requireDeliveryCustomer). With it the server copies
   * the name and phone from the record, so customer_name / customer_phone are not sent.
   */
  customer_id: idSchema.optional(),
  /**
   * Mahir parity 1.3 (contract 6.1, D-9): the Reference / Token / Car no., any type; 1 … 30 characters, one line;
   * empty -> null; required for CAR_SERVICE (the car number). Set at send, never changed.
   */
  order_reference: orderReferenceField,
  /**
   * Mahir parity 1.5 (mahir-1.5-remarks-contract.md 5.2, D-6 – D-8, D-11): the order's kitchen remark (every kitchen
   * ticket of the order) and bill remark (bill / receipt only); any type; one plain line of at most 140 characters,
   * blank -> null. Written at send, never changed ("Add items" does not take them).
   */
  kitchen_remark: kitchenRemarkField,
  bill_remark: billRemarkField,
  /** POS-4 (6.4): required for delivery-like types (DELIVERY, MARKET_DELIVERY), refused for other types. */
  delivery_area_id: idSchema.optional(),
  expected_delivery_charge: deliveryMoney.optional(),
  /** PKQ-41 (6.4): the cashier lowers or removes the charge in the cart (DELIVERY only; pos.delivery.charge.edit). */
  /** Mahir 1.11 (D-10, A9): the planned rider ("Rider tay") of a delivery-like order; needs pos.delivery.handover. */
  planned_rider_id: idSchema.optional(),
  delivery_charge_change: z.object({
    delivery_charge: deliveryMoney.refine(value => value.split('.')[0]!.length <= 6 && Number(value) <= 100000, 'Delivery charge can be at most Rs 100,000'),
    reason: freeText(200, 'Reason').refine(value => value !== null && codePoints(value) >= 3 && codePoints(value) <= 200, 'Reason: 3 … 200 characters')
      .transform(value => value as string),
  }).strict().optional(),
  /**
   * POS-5 (pos-5-contract.md 5.2, O-17): an order discount given with the order by a holder of
   * pos.discount.approve; written right after the order insert. Mahir 1.8 (D-3): a Cashier (pos.discount.request)
   * gives it with an approver's user name and password typed at Send / Pay & Send (`approver`).
   */
  discount: z.object({
    kind: z.enum(['AMOUNT', 'PERCENT']),
    value: shownMoney.refine(value => value !== '0.00', 'must be more than 0'),
    reason: freeText(200, 'Reason').refine(value => value !== null && codePoints(value) >= 3 && codePoints(value) <= 200, 'Reason: 3 … 200 characters')
      .transform(value => value as string),
    expected_amount: shownMoney,
    approver: approverSchema.optional(),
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
    for (const field of ['customer_name', 'customer_phone', 'delivery_address', 'customer_id'] as const) {
      if (has(value[field])) issue(field, 'A dine-in order has no customer details');
    }
  } else {
    if (has(value.pos_table_id)) issue('pos_table_id', 'Only a dine-in order has a table');
    // Mahir 1.4 (5.2, D-3, D-5).
    for (const field of ['waiter_id', 'covers'] as const) {
      if (has(value[field])) issue(field, 'Only a dine-in order has a waiter and covers');
    }
    // Mahir 1.3 (B-3): TAKEAWAY and CAR_SERVICE (takeaway-like) have no address.
    if (!isDeliveryLike(value.order_type) && has(value.delivery_address)) issue('delivery_address', 'A takeaway order has no delivery address');
    if (has(value.customer_id)) {
      for (const field of ['customer_name', 'customer_phone'] as const) {
        if (has(value[field])) issue(field, 'With customer_id the name and phone are taken from the customer record');
      }
    }
    if (isDeliveryLike(value.order_type) && !has(value.delivery_address)) issue('delivery_address', 'A delivery order needs the delivery address');
  }
  // Mahir 1.3 (D-7): a Car Service order names the car.
  if (value.order_type === 'CAR_SERVICE' && !has(value.order_reference)) issue('order_reference', 'Car Service needs the car number');
  // POS-4 (6.4): the delivery area and the charge the screen showed, for delivery-like types only.
  if (isDeliveryLike(value.order_type)) {
    if (!has(value.delivery_area_id)) issue('delivery_area_id', 'A delivery order needs its delivery area');
    if (!has(value.expected_delivery_charge)) issue('expected_delivery_charge', 'Send the delivery charge the screen showed');
  } else {
    for (const field of ['delivery_area_id', 'expected_delivery_charge', 'delivery_charge_change', 'planned_rider_id'] as const) {
      if (has(value[field])) issue(field, 'Only a delivery order has a delivery area and charge');
    }
  }
  if (value.delivery_charge_change && value.expected_delivery_charge !== undefined
    && value.delivery_charge_change.delivery_charge === value.expected_delivery_charge) {
    issue('delivery_charge_change', 'The delivery charge is already this amount; nothing to change');
  }
});
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

/** PKQ-44 default (mahir-1.2 contract 3 A9): every delivery-like order names a customer record; 422 otherwise. */
export function requireDeliveryCustomer(input: CreateOrderInput): CreateOrderInput {
  if (isDeliveryLike(input.order_type) && input.customer_id === undefined) {
    throw new AppError(422, 'CUSTOMER_REQUIRED', 'A delivery order needs a customer: pick one or add one');
  }
  return input;
}

export const addLinesSchema = z.object({
  menu_version: z.string().regex(/^[0-9]{1,19}$/, 'menu_version: the selling menu version'),
  expected_batch_total: shownMoney,
  lines: cartLines,
  /** Mahir 1.4 (5.3, D-6): a dine-in order's waiter and covers, changed only with "Add items"; absent = unchanged, null = cleared. */
  waiter_id: waiterField,
  covers: coversField,
}).strict();
export type AddLinesInput = z.infer<typeof addLinesSchema>;

export const doneSchema = z.object({ confirm_not_ready: z.boolean().optional() }).strict();

export const lineIdsSchema = z.object({
  line_ids: z.array(idSchema).min(1).max(200).refine(ids => new Set(ids).size === ids.length, 'line_ids: each id once').optional(),
}).strict();

/**
 * POS-2 (6.10) + Mahir 1.3 (6.3, D-8) + Mahir 8.5 (T-5, T-9): at least one of the late colour minutes (the kitchen
 * limit), the Car Service switch and the delivery limit (written to the door; it starts at 40, PKQ-229).
 */
export const settingsSchema = z.object({
  late_after_minutes: z.number().int().min(1).max(240).optional(),
  car_service_enabled: z.boolean().optional(),
  delivery_limit_minutes: z.number().int().min(5).max(240).optional(),
}).strict().refine(value => value.late_after_minutes !== undefined || value.car_service_enabled !== undefined || value.delivery_limit_minutes !== undefined,
  'Send late_after_minutes, car_service_enabled, delivery_limit_minutes or several of them');
export type SettingsInput = z.infer<typeof settingsSchema>;
export const availabilitySchema = z.object({ available: z.boolean() }).strict();
export const boardQuerySchema = z.object({ department_id: idSchema.optional() }).strict();

export const ORDER_STATES = ['IN_KITCHEN', 'READY', 'DONE'] as const;
export const PAYMENT_STATES = ['UNPAID', 'APPROVAL_PENDING', 'WITH_RIDER', 'PAID', 'CANCELLED', 'WRITTEN_OFF'] as const satisfies readonly PaymentState[];

/**
 * Mahir parity 2.3 (docs/engineering/mahir-2-order-lists-contract.md 4): a time range of the order lists is at most
 * 31 days (the POS-6 sales-usage range).
 */
export const ORDER_LIST_MAX_RANGE_DAYS = 31;
const MAX_RANGE_MS = ORDER_LIST_MAX_RANGE_DAYS * 24 * 60 * 60 * 1000;
export const instant = z.iso.datetime({ offset: true });
/** A repeated parameter (`?x=A&x=B`) or a comma list (`?x=A,B`) of allowed values, each once. */
function listParam<T extends readonly [string, ...string[]]>(values: T) {
  return z.union([z.string(), z.array(z.string()).max(values.length)])
    .transform(value => (Array.isArray(value) ? value : [value]).flatMap(part => part.split(',')).map(part => part.trim()))
    .pipe(z.array(z.enum(values)).min(1).max(values.length).refine(list => new Set(list).size === list.length, 'each value once'));
}
/** A whole number as typed in a filter box (token, bill or order number). */
const numberParam = z.string().trim().regex(/^[0-9]{1,15}$/, 'must be a whole number').transform(Number);
const textParam = (max: number) => z.string().trim().min(1).max(max).refine(value => !value.includes('\u0000'), 'NUL characters are invalid');

/** from / to: both or neither; from before to; at most 31 days apart (else 400 VALIDATION_ERROR). */
export function checkRange(value: { from?: string | undefined; to?: string | undefined }, ctx: z.RefinementCtx) {
  if ((value.from === undefined) !== (value.to === undefined)) {
    ctx.addIssue({ code: 'custom', path: [value.from === undefined ? 'from' : 'to'], message: 'Send from and to together' });
    return;
  }
  if (value.from === undefined || value.to === undefined) return;
  const span = new Date(value.to).getTime() - new Date(value.from).getTime();
  if (!(span > 0) || span > MAX_RANGE_MS) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: `from must be before to, at most ${ORDER_LIST_MAX_RANGE_DAYS} days apart` });
  }
}

/**
 * The filters of the order lists (Mahir 2.3; contract 4): every one optional and ANDed. `from` / `to` are the order
 * time (created_at); `customer` is a part of the name or phone; `reference` a part of the Reference / Token / Car no.;
 * `method`, `shift_id` and `received_by` are of the order's bill (its payment parts, its shift, who took the money).
 */
const orderFilters = {
  day_id: idSchema.optional(),
  from: instant.optional(),
  to: instant.optional(),
  search: searchParam.optional(),
  order_type: listParam(ORDER_TYPES).optional(),
  payment_state: listParam(PAYMENT_STATES).optional(),
  method: idSchema.optional(),
  shift_id: idSchema.optional(),
  customer: textParam(60).optional(),
  item_id: idSchema.optional(),
  table_id: idSchema.optional(),
  waiter_id: idSchema.optional(),
  rider_id: idSchema.optional(),
  received_by: idSchema.optional(),
  placed_by: idSchema.optional(),
  area_id: idSchema.optional(),
  token: numberParam.optional(),
  bill_no: numberParam.optional(),
  order_no: numberParam.optional(),
  reference: textParam(30).optional(),
  /** UI Counter 5 (ui-counter-5-delivery-table-contract.md 3): the Delivery orders table. */
  find: textParam(60).optional(),
  assigned_rider_id: idSchema.optional(),
  date_of: z.enum(DATE_KINDS).optional(),
  kitchen_step: z.enum(KITCHEN_STEPS).optional(),
  delivery_step: z.enum(DELIVERY_STEPS).optional(),
};

/**
 * Keyset of the order board: (created_at text, id) for IN_KITCHEN / READY, (done_at text, id) for DONE; without a
 * state (only with from / to, Mahir 2.3) newest created first. `view=full` adds the list columns (PosOrderListRow);
 * `view=delivery` adds the delivery columns to those (DeliveryListRow).
 */
export const ordersQuerySchema = z.object({
  state: z.enum(ORDER_STATES).optional(),
  ...orderFilters,
  view: z.enum(['board', 'full', 'delivery']).default('board'),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().superRefine((value, ctx) => {
  checkRange(value, ctx);
  if (value.state === undefined && value.from === undefined) ctx.addIssue({ code: 'custom', path: ['state'], message: 'Send state, or from and to' });
});
export type OrdersQuery = z.infer<typeof ordersQuerySchema>;
/** The filters only (the summary and the CSV export). */
export const orderFiltersSchema = z.object({ state: z.enum(ORDER_STATES).optional(), ...orderFilters }).strict().superRefine((value, ctx) => {
  checkRange(value, ctx);
  if (value.state === undefined && value.from === undefined) ctx.addIssue({ code: 'custom', path: ['state'], message: 'Send state, or from and to' });
});
export type OrderFilters = z.infer<typeof orderFiltersSchema>;

/** Mahir 2.2: the cancellations of a business day (default: the open or newest day) or of a time range. */
export const cancellationsQuerySchema = z.object({
  day_id: idSchema.optional(),
  from: instant.optional(),
  to: instant.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().superRefine(checkRange);
export type CancellationsQuery = z.infer<typeof cancellationsQuerySchema>;

export const daysQuerySchema = z.object({
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type DaysQuery = z.infer<typeof daysQuerySchema>;
