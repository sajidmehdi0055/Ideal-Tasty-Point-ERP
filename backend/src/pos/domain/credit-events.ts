import { z } from 'zod';

/**
 * POS events for the transactional outbox (docs/engineering/pos-3-contract.md
 * 9.2, 11): the over-limit credit approval (PKQ-32). The Notifications module
 * renders them (notifications/domain/templates.ts) and never reads POS tables.
 *
 * Privacy (O-10, resolved by the Security design review): the NEED facts may
 * carry the amounts, the customer name and the cashier's note (shown in the
 * in-app panel only; the title, body and lock screen carry no amount). The
 * RESOLVE facts carry only the outcome and who (no amount, no customer).
 * Strict: an unknown key fails the business call (a programming error).
 */
const id = z.uuid();
const name = z.string().min(1).max(120);
const amount = z.string().regex(/^[0-9]{1,12}\.[0-9]{2}$/);
const at = z.iso.datetime({ offset: true });

export const CREDIT_APPROVAL_NEEDED = 'pos.credit_approval_needed';
export const CREDIT_APPROVAL_RESOLVED = 'pos.credit_approval_resolved';

export const creditApprovalNeededFacts = z.object({
  request_id: id,
  request_number: z.number().int().positive(),
  customer_name: name,
  order_number: z.number().int().positive(),
  token_no: z.number().int().positive().nullable(),
  table_name: name.nullable(),
  counter_name: name,
  requested_by_name: name,
  bill_total: amount,
  credit_amount: amount,
  outstanding_before: amount,
  advance_before: amount,
  credit_limit: amount,
  over_by: amount,
  note: z.string().min(1).max(200).nullable(),
}).strict();
export type CreditApprovalNeededFacts = z.infer<typeof creditApprovalNeededFacts>;

export const CREDIT_OUTCOMES = ['APPROVED', 'REJECTED', 'CANCELLED'] as const;
/**
 * The resolve facts: request id and number, outcome and who (O-10). `at` is
 * the time of the decision, which the notification shows ("Approved by
 * Imran · 10:42") and every resolve event of P1a carries (contract 18).
 */
export const creditApprovalResolvedFacts = z.object({
  request_id: id,
  request_number: z.number().int().positive(),
  outcome: z.enum(CREDIT_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();
export type CreditApprovalResolvedFacts = z.infer<typeof creditApprovalResolvedFacts>;

/** "CR-12": the credit request number as shown on screens and notifications. */
export const creditRequestLabel = (n: number) => `CR-${n}`;
