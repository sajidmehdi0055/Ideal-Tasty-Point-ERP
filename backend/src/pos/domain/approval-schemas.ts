import { z } from 'zod';
import { cursorParam, limitParam, PAGE_DEFAULT_LIMIT, timestampText } from '../../inventory/domain/paging.js';
import { jsonbTextBytes } from './order-live.js';
import { moneyPositive, moneyZero, optionalNote, requiredNote } from './pay-schemas.js';
import { idSchema, noRefused, paisa, refusedMessage } from './schemas.js';
import { approverSchema } from './order-schemas.js';

/** Mahir 1.8 (contract 6, B-3): defined with the order schemas (import order), used here for the discount route too. */
export { approverSchema, withoutApproverPassword, type ApproverInput } from './order-schemas.js';

/**
 * Request schemas of POS-5 (docs/engineering/pos-5-contract.md 6.1 – 6.16).
 * Every object is strict (unknown property -> 400 VALIDATION_ERROR). Money is
 * a decimal string, normalised to 2 decimals. Reasons 3 … 200 characters,
 * decision notes 1 … 200 (POS-3 free-text rules).
 */

const reason = requiredNote(3, 200, 'Reason');

/**
 * pos-5-contract.md 21.4 (QA F3): a request's `action` (the normalised body) is at most 4 096 bytes in the database
 * (CHECK on pos_approval_request.action, jsonb text). A bigger one answers 400 VALIDATION_ERROR instead of 500.
 * Measured on the action itself, right before the insert (the body is normalised first: lines covering everything
 * become scope ORDER, so the body alone would refuse requests that fit).
 */
export const MAX_ACTION_BYTES = 4096;
export const TOO_MANY_ITEMS = 'Too many items in one request — split it';
export const actionTooBig = (action: unknown, margin = 0) => jsonbTextBytes(action) + margin > MAX_ACTION_BYTES;
/** The field named by the 400: the cancelled lines (a refund's `cancel.lines` when it has them), else a refund's parts. */
export function actionField(kind: 'DISCOUNT' | 'CANCEL' | 'REFUND', action: { cancel?: { lines?: unknown } | null | undefined }): (string | number)[] {
  if (kind === 'CANCEL') return ['lines'];
  return action.cancel?.lines !== undefined ? ['cancel', 'lines'] : ['parts'];
}
const PAY_KINDS = ['CASH', 'CARD', 'ONLINE', 'CREDIT', 'BANK'] as const;

/* ---------- discounts (6.4) ---------- */

export const discountSchema = z.object({
  line_id: idSchema.nullable(),
  kind: z.enum(['AMOUNT', 'PERCENT']),
  value: moneyPositive,
  reason,
  expected_amount: moneyZero,
  printed_bill_ack: z.boolean().optional(),
  /** Mahir 1.8 (D-2): a Cashier's discount approved at the counter by the approver typing his password (mode COUNTER). */
  approver: approverSchema.optional(),
}).strict().superRefine((value, ctx) => {
  if (value.kind === 'PERCENT' && paisa(value.value) > 10_000n) ctx.addIssue({ code: 'custom', path: ['value'], message: 'A percent is 0.01 … 100.00' });
  if (value.kind === 'AMOUNT' && paisa(value.value) > 10_000_000n) ctx.addIssue({ code: 'custom', path: ['value'], message: 'An amount is at most 100000.00' });
});
export type DiscountBody = z.infer<typeof discountSchema>;

export const removeDiscountSchema = z.object({ reason }).strict();

/* ---------- cancellations (6.5) ---------- */

const cancelLines = z.array(z.object({ line_id: idSchema, quantity: z.number().int().min(1).max(999) }).strict()).min(1).max(50)
  .refine(lines => new Set(lines.map(line => line.line_id)).size === lines.length, 'lines: each line once');

/**
 * Master addition (pos-5-contract.md 20 c): "Did the food come back to the
 * counter?" — required when a cancelled line is AFTER_DONE or the order is out
 * with a rider (true: a spare, false: none), refused otherwise; checked under
 * the locks (cancel-write.ts planCancellation), where the stage is known.
 */
const foodCameBack = z.boolean().optional();

const cancelSpec = z.object({
  scope: z.enum(['LINES', 'ORDER']),
  lines: cancelLines.optional(),
  food_came_back: foodCameBack,
}).strict();

const checkScope = (value: { scope: 'LINES' | 'ORDER'; lines?: unknown[] | undefined }, ctx: z.RefinementCtx, prefix: (string | number)[] = []) => {
  if (value.scope === 'LINES' && value.lines === undefined) ctx.addIssue({ code: 'custom', path: [...prefix, 'lines'], message: 'LINES needs the lines to cancel' });
  if (value.scope === 'ORDER' && value.lines !== undefined) ctx.addIssue({ code: 'custom', path: [...prefix, 'lines'], message: 'ORDER cancels everything: no lines' });
};

export const cancelSchema = z.object({
  scope: z.enum(['LINES', 'ORDER']),
  lines: cancelLines.optional(),
  reason,
  expected_amount: moneyZero,
  printed_bill_ack: z.boolean().optional(),
  food_came_back: foodCameBack,
}).strict().superRefine((value, ctx) => checkScope(value, ctx));
export type CancelBody = z.infer<typeof cancelSchema>;
export type CancelSpec = { scope: 'LINES' | 'ORDER'; lines?: { line_id: string; quantity: number }[] | undefined; food_came_back?: boolean | undefined };

/* ---------- refunds (6.6) ---------- */

/** A payment reference: trimmed, 1 … 40 characters, no hidden characters; empty -> null. */
const referenceText = z.string().trim().max(40).refine(noRefused, refusedMessage('Reference'))
  .transform(value => (value === '' ? null : value)).nullable().optional();

export const refundSchema = z.object({
  parts: z.array(z.object({
    payment_id: idSchema,
    amount: moneyPositive.refine(value => value.split('.')[0]!.length <= 10, 'amount is too large'),
    payout_kind: z.enum(PAY_KINDS).optional(),
    reference: referenceText,
  }).strict()).min(1).max(5).refine(parts => new Set(parts.map(part => part.payment_id)).size === parts.length, 'parts: each payment once'),
  reason,
  expected_refundable: moneyZero,
  cancel: cancelSpec.nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.cancel) checkScope(value.cancel, ctx, ['cancel']);
});
export type RefundBody = z.infer<typeof refundSchema>;

/* ---------- approval requests (6.7) ---------- */

export const approvalDecisionSchema = z.object({
  /** MARK_STALE (21.8): the approver closes a request whose order changed since it was asked (7.3), never approving it. */
  decision: z.enum(['APPROVE', 'REJECT', 'MARK_STALE']),
  note: optionalNote(1, 200, 'Note'),
}).strict();

export const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'STALE'] as const;
export const approvalRequestsQuerySchema = z.object({
  status: z.enum(APPROVAL_STATUSES).default('PENDING'),
  /** Mahir 1.11 Amendment 1: BLACKLIST lists the waiting blacklists (contract 13.4). */
  kind: z.enum(['DISCOUNT', 'CANCEL', 'REFUND', 'BLACKLIST']).optional(),
  /** Mahir 1.11 Amendment 1: the requests of one customer (a BLACKLIST request's; the order kinds have none). */
  customer_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type ApprovalRequestsQuery = z.infer<typeof approvalRequestsQuerySchema>;

/* ---------- rider write-off (6.9) and debt payment (6.14) ---------- */

export const writeoffSchema = z.object({
  handover_ids: z.array(idSchema).max(50).refine(ids => new Set(ids).size === ids.length, 'handover_ids: each id once'),
  change_slip_ids: z.array(idSchema).max(20).refine(ids => new Set(ids).size === ids.length, 'change_slip_ids: each id once'),
  reason,
  expected_total: moneyZero,
  before_due_confirmed: z.boolean().optional(),
}).strict().refine(value => value.handover_ids.length + value.change_slip_ids.length > 0, 'Choose at least one order or change slip');
export type WriteoffBody = z.infer<typeof writeoffSchema>;

export const debtPaymentSchema = z.object({
  amount: moneyPositive.refine(value => value.split('.')[0]!.length <= 8, 'Amount can be at most Rs 99,999,999.99'),
  expected_debt: moneyZero,
  note: optionalNote(3, 200, 'Note'),
}).strict();
export type DebtPaymentBody = z.infer<typeof debtPaymentSchema>;

/* ---------- spares (6.13) ---------- */

export const useSpareSchema = z.object({ line_id: idSchema }).strict();
export const wasteSpareSchema = z.object({ reason }).strict();
export const sparesQuerySchema = z.object({
  day_id: idSchema.optional(),
  status: z.enum(['OPEN', 'USED', 'WASTED']).optional(),
}).strict();

/* ---------- reads ---------- */

export const refundsQuerySchema = z.object({
  day_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type RefundsQuery = z.infer<typeof refundsQuerySchema>;

export const writeoffsQuerySchema = z.object({
  day_id: idSchema.optional(),
  rider_id: idSchema.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type WriteoffsQuery = z.infer<typeof writeoffsQuerySchema>;

export const REPORT_SECTIONS = ['sales', 'payments', 'shifts', 'actions', 'items', 'outstanding'] as const;
export type ReportSection = typeof REPORT_SECTIONS[number];
export const reportQuerySchema = z.object({ day_id: idSchema.optional() }).strict();
export const reportCsvQuerySchema = z.object({ day_id: idSchema.optional(), section: z.string() }).strict();
