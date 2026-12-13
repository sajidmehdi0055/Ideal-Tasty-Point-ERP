import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../errors.js';
import { cursorParam, dateParam, likePattern, timestampText } from '../../inventory/domain/paging.js';
import { freeText, nameText, noRefused, refusedMessage } from '../../platform/text/plain-text.js';

/**
 * Request schemas of PUR-1 (docs/engineering/pur-1-contract.md 8). Every
 * object is strict (unknown property -> 400 VALIDATION_ERROR). Free text uses
 * the POS text rules from Platform (review MINOR-10): a refused character ->
 * 400 VALIDATION_ERROR naming the field.
 */

export const idSchema = z.uuid().transform(value => value.toLowerCase());

/** The Idempotency-Key header (8.1): 400 IDEMPOTENCY_KEY_REQUIRED / INVALID_IDEMPOTENCY_KEY. */
export function requestKey(value: unknown): string {
  if (value === undefined || value === '') throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with this request');
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key: 1 … 128 letters, digits, "_" or "-"');
  }
  return value;
}

/** SHA-256 of a canonical JSON value (keys sorted), for retry identities. */
export function requestHash(value: unknown): string {
  const canonical = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(Object.keys(v).sort().map(key => [key, canonical((v as Record<string, unknown>)[key])]));
    }
    return v;
  };
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

/** Quantity in the PO line's pack: > 0, ≤ 1 000 000, ≤ 6 decimals (6.2 point 2). */
const QUANTITY = /^(0|[1-9]\d{0,6})(\.\d{1,6})?$/;
export const quantityText = z.string().regex(QUANTITY, 'quantity: a decimal such as "10" or "2.5" (at most 6 decimals)')
  .refine(value => Number(value) > 0 && Number(value) <= 1_000_000, 'quantity must be greater than 0 and at most 1000000');
/** Rate in rupees per pack: > 0, ≤ 100 000 000, ≤ 2 decimals. */
const RATE = /^(0|[1-9]\d{0,8})(\.\d{1,2})?$/;
export const rateText = z.string().regex(RATE, 'rate: rupees such as "450" or "450.50" (at most 2 decimals)')
  .refine(value => Number(value) > 0 && Number(value) <= 100_000_000, 'rate must be greater than 0 and at most 100000000');

/** Optional text: blank -> null; otherwise the given rule. */
const blankToNull = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value);

/** Shop (6.2 point 4): a supplier of the list, or a typed name (2 … 100 characters, nameText rules). */
export const shopSchema = z.union([
  z.object({ supplier_id: idSchema }).strict(),
  z.object({ name: nameText(100).refine(value => value.length >= 2, 'Shop name needs at least 2 characters') }).strict(),
]);

const lineSchema = z.object({
  purchase_order_line_id: idSchema,
  quantity: quantityText,
  rate: rateText,
}).strict();

/** Photo ids: the API refuses more than 4 with 400 TOO_MANY_PHOTOS (6.2 point 6), so the schema allows a few more. */
const photoIds = z.array(idSchema).max(20).refine(ids => new Set(ids).size === ids.length, 'Each photo may appear only once');

const purchaseFields = {
  shop: shopSchema.nullable().default(null),
  bill_no: z.preprocess(blankToNull, nameText(60).nullable()).default(null),
  purchased_on: dateParam,
  payment: z.enum(['CASH', 'CREDIT']).default('CASH'),
  no_bill: z.boolean().default(false),
  no_bill_reason: z.preprocess(blankToNull, freeText(300, 'Reason').nullable()).default(null),
  note: z.preprocess(blankToNull, freeText(500, 'Note').nullable()).default(null),
  lines: z.array(lineSchema).max(100).default([]),
  photo_ids: photoIds.default([]),
};

export const purchaseCreateSchema = z.object({ purchase_order_id: idSchema, submit: z.boolean(), ...purchaseFields }).strict();
export const purchaseSaveSchema = z.object({ revision: z.number().int().min(1), ...purchaseFields }).strict();
export const submitSchema = z.object({ revision: z.number().int().min(1) }).strict();
export const cancelSchema = z.object({ reason: z.preprocess(blankToNull, freeText(300, 'Reason').nullable()).default(null) }).strict();
export const linkReceiptSchema = z.object({ goods_receipt_id: idSchema }).strict();

export type PurchaseCreateBody = z.infer<typeof purchaseCreateSchema>;
export type PurchaseSaveBody = z.infer<typeof purchaseSaveSchema>;
export type PurchaseFields = Omit<PurchaseCreateBody, 'purchase_order_id' | 'submit'>;

/** `search` (8.5, 8.12): 0 … 60 characters; the refused characters of free text are refused (MINOR-10). */
export const searchText = z.string().trim().max(60).refine(noRefused, refusedMessage('Search'))
  .transform(value => (value === '' ? undefined : value));

const intParam = (min: number, max: number) => z.string().regex(/^[0-9]+$/, 'must be a positive integer').transform(Number)
  .pipe(z.number().int().min(min).max(max));

export const shopsQuerySchema = z.object({
  search: searchText.optional(),
  limit: intParam(1, 50).optional(),
}).strict();

export const PURCHASE_STATUSES = ['DRAFT', 'SUBMITTED', 'RECEIVED', 'CANCELLED'] as const;
const statusList = z.string().transform(value => value.split(',').map(part => part.trim()))
  .pipe(z.array(z.enum(PURCHASE_STATUSES)).min(1).max(4));
const trueParam = z.literal('true').transform(() => true);

/** List cursor: [created_at or submitted_at as PostgreSQL text, id]. */
export const listCursor = cursorParam(z.tuple([timestampText, z.uuid()]));

export const listQuerySchema = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  status: statusList.optional(),
  purchase_order_id: idSchema.optional(),
  purchaser_id: idSchema.optional(),
  no_bill: trueParam.optional(),
  typed_shop: trueParam.optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  search: searchText.optional(),
  limit: intParam(1, 100).default(50),
  cursor: listCursor.optional(),
  summary: trueParam.optional(),
}).strict();
export type ListQuery = z.infer<typeof listQuerySchema>;

export const searchPattern = (search: string) => likePattern(search);
