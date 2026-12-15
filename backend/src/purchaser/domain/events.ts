import { z } from 'zod';

/**
 * Purchaser events for the transactional outbox (docs/engineering/pur-1-contract.md
 * 11). The Notifications module renders them (notifications/domain/templates.ts)
 * and never reads Purchaser tables. No amount, rate, stock or typed reason
 * (C.0.4, P1a 2.3). Strict: an unknown key fails the business call.
 */
const id = z.uuid();
const name = z.string().min(1).max(120);

export const PURCHASE_SUBMITTED = 'purchaser.purchase_submitted';

export const purchaseSubmittedFacts = z.object({
  purchase_id: id,
  purchase_number: z.string().regex(/^PUR-\d{6,}$/),
  purchase_order_id: id,
  po_number: z.string().regex(/^PO-\d{6,}$/),
  purchaser_name: name,
  shop_name: z.string().min(1).max(60),
  line_count: z.number().int().min(1),
  no_bill: z.boolean(),
  purchased_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
}).strict();
export type PurchaseSubmittedFacts = z.infer<typeof purchaseSubmittedFacts>;

/** Clips a display text to `max` characters. */
export function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/* PUR-2 (pur-2-contract.md 11): no amount, quantity, rate or reason in any fact. */
export const ADVANCE_GIVEN = 'purchaser.advance_given';
export const MATCH_DIFFERENCE = 'purchaser.match_difference';

export const advanceGivenFacts = z.object({
  entry_id: id,
  purchaser_user_id: id,
  given_by_name: name,
  source: z.enum(['HAND', 'POS_DRAWER']),
}).strict();
export type AdvanceGivenFacts = z.infer<typeof advanceGivenFacts>;

export const matchDifferenceFacts = z.object({
  purchase_order_id: id,
  po_number: z.string().regex(/^PO-\d{6,}$/),
  purchase_order_line_id: id,
  item_name: z.string().min(1).max(60),
  purchaser_name: name,
}).strict();
export type MatchDifferenceFacts = z.infer<typeof matchDifferenceFacts>;
