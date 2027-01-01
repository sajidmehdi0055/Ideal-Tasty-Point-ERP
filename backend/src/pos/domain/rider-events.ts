import { z } from 'zod';

/**
 * POS-4 events for the transactional outbox (docs/engineering/pos-4-contract.md
 * 9.3, PKQ-40): the "rider late" alert, scheduled at the hand-over's due time
 * (outbox `notBefore`), and its resolve when the rider's money is received.
 * The Notifications module renders them and never reads POS tables.
 *
 * Privacy (O-18): no amount and no customer, in the need or the resolve.
 * Strict: an unknown key fails the business call (a programming error).
 */
const id = z.uuid();
const name = z.string().min(1).max(120);
const at = z.iso.datetime({ offset: true });

export const RIDER_OVERDUE = 'pos.rider_overdue';
export const RIDER_OVERDUE_RESOLVED = 'pos.rider_overdue_resolved';

export const riderOverdueFacts = z.object({
  handover_id: id,
  rider_id: id,
  rider_name: name,
  order_number: z.number().int().positive(),
  token_no: z.number().int().positive().nullable(),
  area_name: name,
  handed_by_name: name,
  handed_at: at,
  due_at: at,
}).strict();
export type RiderOverdueFacts = z.infer<typeof riderOverdueFacts>;

/**
 * The resolve facts: which hand-over, outcome (RECEIVED), who, when and at
 * which POS (the receiving counter: "Received at POS 2 by Ali · 15:05";
 * build note 19.2 item 16). No amount, no customer.
 */
export const riderOverdueResolvedFacts = z.object({
  handover_id: id,
  /** POS-5 (pos-5-contract.md 11): a cancelled or written-off hand-over, (UI Counter 7) one whose order was put in Due, or (UI Counter 8) one whose rider came back, resolves its alert too (counter_name null). */
  outcome: z.enum(['RECEIVED', 'CANCELLED', 'WRITTEN_OFF', 'DUE', 'RETURNED']),
  by_name: name.nullable(),
  at,
  counter_name: name.nullable(),
}).strict();
export type RiderOverdueResolvedFacts = z.infer<typeof riderOverdueResolvedFacts>;

/** "14:30": a time of day in the restaurant's time zone (Asia/Karachi), as the screens show it. */
export function localClock(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}
