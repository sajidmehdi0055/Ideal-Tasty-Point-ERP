import { z } from 'zod';

/**
 * POS-5 events for the transactional outbox (docs/engineering/pos-5-contract.md
 * 11): the three approval requests (NEED / ACTION, Approve / Reject in the app
 * only) and their resolves, "day closed", "rider written off" and "card /
 * JazzCash refunded in cash" (INFO). The Notifications module renders them and
 * never reads POS tables.
 *
 * Privacy: the NEED facts carry the figures and the reason (in-app payload
 * only, C.0.4 exception like POS-3 O-10); titles, bodies and lock-screen texts
 * never carry an amount or a reason. Strict: an unknown key fails the business
 * call (a programming error).
 */
const id = z.uuid();
const name = z.string().min(1).max(120);
const amount = z.string().regex(/^[0-9]{1,12}\.[0-9]{2}$/);
const at = z.iso.datetime({ offset: true });

export const DISCOUNT_APPROVAL_NEEDED = 'pos.discount_approval_needed';
export const CANCEL_APPROVAL_NEEDED = 'pos.cancel_approval_needed';
export const REFUND_APPROVAL_NEEDED = 'pos.refund_approval_needed';
/** Mahir 1.11 Amendment 1 (contract 13.4): a Cashier's blacklist of a customer waits for a Manager / Owner. */
export const BLACKLIST_APPROVAL_NEEDED = 'pos.blacklist_approval_needed';
export const NEED_EVENT_OF = {
  DISCOUNT: DISCOUNT_APPROVAL_NEEDED, CANCEL: CANCEL_APPROVAL_NEEDED, REFUND: REFUND_APPROVAL_NEEDED, BLACKLIST: BLACKLIST_APPROVAL_NEEDED,
} as const;
export const RESOLVED_EVENT_OF = {
  DISCOUNT: 'pos.discount_approval_resolved', CANCEL: 'pos.cancel_approval_resolved', REFUND: 'pos.refund_approval_resolved',
  BLACKLIST: 'pos.blacklist_approval_resolved',
} as const;
export const DAY_CLOSED = 'pos.day_closed';
export const RIDER_WRITTEN_OFF = 'pos.rider_written_off';
export const REFUND_CASH_PAYOUT = 'pos.refund_cash_payout';

export const approvalNeededFacts = z.object({
  request_id: id,
  request_number: z.number().int().positive(),
  kind: z.enum(['DISCOUNT', 'CANCEL', 'REFUND']),
  order_number: z.number().int().positive(),
  token_no: z.number().int().positive().nullable(),
  table_name: name.nullable(),
  counter_name: name,
  requested_by_name: name,
  bill_number: z.number().int().positive().nullable(),
  summary: z.string().min(1).max(600),
  amount,
  bill_total_before: amount,
  bill_total_after: amount,
  reason: z.string().min(3).max(200),
  /** DISCOUNT / CANCEL of an order with an unpaid-bill print (M-3, N-1). */
  unpaid_bill_printed: z.object({ printed_at: at, total: amount }).strict().nullable(),
}).strict();
export type ApprovalNeededFacts = z.infer<typeof approvalNeededFacts>;

/**
 * Mahir 1.11 Amendment 1 (contract 13.4): the NEED facts of a BLACKLIST request (no order, no money). The customer's
 * name and the reason are in-app payload only; the lock screen shows neither.
 */
export const blacklistApprovalNeededFacts = z.object({
  request_id: id,
  request_number: z.number().int().positive(),
  kind: z.literal('BLACKLIST'),
  customer_name: name,
  requested_by_name: name,
  reason: z.string().min(3).max(200),
}).strict();
export type BlacklistApprovalNeededFacts = z.infer<typeof blacklistApprovalNeededFacts>;

export const APPROVAL_OUTCOMES = ['APPROVED', 'REJECTED', 'WITHDRAWN', 'STALE'] as const;
export const approvalResolvedFacts = z.object({
  request_id: id,
  request_number: z.number().int().positive(),
  outcome: z.enum(APPROVAL_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();
export type ApprovalResolvedFacts = z.infer<typeof approvalResolvedFacts>;

export const dayClosedFacts = z.object({
  day_id: id,
  business_date: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/),
  closed_by_name: name,
  closed_at: at,
}).strict();

export const riderWrittenOffFacts = z.object({
  writeoff_id: id,
  writeoff_number: z.number().int().positive(),
  rider_name: name,
  written_by_name: name,
  orders_count: z.number().int().min(0),
  total: amount,
  before_due_confirmed: z.boolean(),
  reason: z.string().min(3).max(200),
}).strict();

export const refundCashPayoutFacts = z.object({
  refund_id: id,
  /** The refund's business day: the notification's link only (/pos/reports/day?day=…&refund=…), never in the payload. */
  day_id: id,
  refund_number: z.number().int().positive(),
  bill_number: z.number().int().positive(),
  order_number: z.number().int().positive(),
  counter_name: name.nullable(),
  refunded_by_name: name,
  approved_by_name: name.nullable(),
  approval_request_number: z.number().int().positive().nullable(),
  parts: z.array(z.object({ method_name: name, amount }).strict()).min(1).max(5),
  cash_paid_out: amount,
  reason: z.string().min(3).max(200),
}).strict();

/** "AR-12": the approval request number as shown on screens and notifications. */
export const approvalRequestLabel = (n: number) => `AR-${n}`;
