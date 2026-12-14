import { z } from 'zod';
import { cursorParam, dateParam, timestampText } from '../../inventory/domain/paging.js';
import { freeText } from '../../platform/text/plain-text.js';
import { paisaText, toPaisa } from './decimal.js';
import { idSchema } from './schemas.js';

/**
 * Request schemas of PUR-2 (docs/engineering/pur-2-contract.md 8). Every
 * object is strict (unknown property -> 400 VALIDATION_ERROR). Money is a
 * decimal string with at most two decimals, one entry 0.01 … 99 999 999.99
 * (2.1), normalised to two decimals ("20000" -> "20000.00"). Free text uses
 * the POS rules (freeText(300)).
 */
export const MAX_ENTRY_PAISA = 9_999_999_999n;
const MONEY = /^-?(0|[1-9]\d{0,7})(\.\d{1,2})?$/;

/** Paisa of a text that passed MONEY; null otherwise (zod runs every check, also after a failed regex). */
const paisaOrNull = (value: string, pattern: RegExp): bigint | null => (pattern.test(value) ? toPaisa(value) : null);

const moneyText = z.string().trim().regex(MONEY, 'a rupee amount such as "20000" or "450.50" (at most 2 decimals)');
/** > 0, at most 99 999 999.99. */
export const positiveMoney = moneyText.refine(v => (paisaOrNull(v, MONEY) ?? 0n) > 0n, 'must be greater than 0')
  .transform(v => paisaText(toPaisa(v)));
/** Signed, ≠ 0 (an adjustment). */
export const signedMoney = moneyText.refine(v => (paisaOrNull(v, MONEY) ?? 0n) !== 0n, 'must not be 0').transform(v => paisaText(toPaisa(v)));
/** Signed, any (the balance the settler saw; it may be beyond one entry's limit). */
export const balanceMoney = z.string().trim().regex(/^-?(0|[1-9]\d{0,11})(\.\d{1,2})?$/, 'a rupee amount such as "4200.00" or "-300.00"')
  .transform(v => paisaText(toPaisa(v)));

/** Optional text: blank or absent -> null. */
const blankToNull = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? null : value);
const optionalText = (field: string) => z.preprocess(blankToNull, freeText(300, field).nullable()).optional().transform(v => v ?? null);

/** 8.3 expense: the reason is checked by the service (400 REASON_REQUIRED when missing or shorter than 3). */
export const expenseSchema = z.object({
  amount: positiveMoney,
  reason: optionalText('Reason'),
  spent_on: dateParam,
}).strict();
export type ExpenseBody = z.infer<typeof expenseSchema>;

/** 8.6 advance. */
export const advanceSchema = z.object({
  amount: positiveMoney,
  source: z.enum(['HAND', 'POS_DRAWER']),
  note: optionalText('Note').refine(v => v === null || v.length >= 3, 'Note needs at least 3 characters'),
}).strict();
export type AdvanceBody = z.infer<typeof advanceSchema>;

/** 8.7 settlement. */
export const settlementSchema = z.object({
  expected_balance: balanceMoney,
  amount: positiveMoney,
  note: optionalText('Note'),
}).strict();
export type SettlementBody = z.infer<typeof settlementSchema>;

/** 8.8 adjustment: the reason is checked by the service (400 REASON_REQUIRED). */
export const adjustmentSchema = z.object({
  amount: signedMoney,
  reason: optionalText('Reason'),
}).strict();
export type AdjustmentBody = z.infer<typeof adjustmentSchema>;

/** 8.11 review: `adjustment` exactly when ADJUSTED. */
export const reviewSchema = z.object({
  outcome: z.enum(['ACCEPTED', 'ADJUSTED']),
  state: z.string().regex(/^[0-9a-f]{64}$/, 'state: the token of the row you saw'),
  note: optionalText('Note'),
  adjustment: z.object({
    purchaser_id: idSchema,
    amount: signedMoney,
    reason: optionalText('Reason'),
  }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.outcome === 'ADJUSTED') !== (value.adjustment !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['adjustment'], message: 'adjustment is given exactly when the outcome is ADJUSTED' });
  }
});
export type ReviewBody = z.infer<typeof reviewSchema>;

const intParam = (min: number, max: number) => z.string().regex(/^[0-9]+$/, 'must be a positive integer').transform(Number)
  .pipe(z.number().int().min(min).max(max));

export const CASH_ENTRY_KINDS = ['ADVANCE', 'PURCHASE', 'PURCHASE_CANCELLED', 'EXPENSE', 'RETURNED', 'PAID_TO_PURCHASER', 'ADJUSTMENT'] as const;
const kindList = z.string().transform(value => value.split(',').map(part => part.trim()))
  .pipe(z.array(z.enum(CASH_ENTRY_KINDS)).min(1).max(7));

/** Entries cursor: [created_at as PostgreSQL text, id]. */
export const entryCursor = cursorParam(z.tuple([timestampText, z.uuid()]));

/** 8.4 own account. */
export const accountQuerySchema = z.object({
  limit: intParam(1, 100).default(50),
  cursor: entryCursor.optional(),
}).strict();

/** 8.5 account detail. */
export const accountDetailQuerySchema = z.object({
  kind: kindList.optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  limit: intParam(1, 100).default(50),
  cursor: entryCursor.optional(),
}).strict();
export type EntriesQuery = { kind?: readonly string[] | undefined; date_from?: string | undefined; date_to?: string | undefined;
  limit: number; cursor?: [string, string] | undefined };

/** Matching cursor: [order date, PO number, line no]. */
export const matchCursor = cursorParam(z.tuple([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.string().max(40), z.number().int().min(1)]));

/** 8.9 matching list. */
export const matchingQuerySchema = z.object({
  status: z.enum(['NEEDS_REVIEW', 'DIFFERENCE', 'WAITING', 'ALL']).default('NEEDS_REVIEW'),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  purchaser_id: idSchema.optional(),
  purchase_order_id: idSchema.optional(),
  limit: intParam(1, 100).default(50),
  cursor: matchCursor.optional(),
}).strict();
export type MatchingQuery = z.infer<typeof matchingQuerySchema>;
