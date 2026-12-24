import { z } from 'zod';

/**
 * Mahir 4.6 events for the transactional outbox (docs/engineering/mahir-4.6-adjustment-contract.md 1.6): a stock
 * adjustment written for approval waits for an Owner / Manager (holders of stock.adjust), and its resolve on the
 * decision — the 5.5 wastage pattern. Privacy rule of events.ts (2.3): no value (Rs), no balance, no quantity and no
 * note. Open only (a reject needs a reason): no buttons, no lock-screen token. Strict.
 * The contract writes the type as "stock.adjustment.approval_needed"; outbox_event and notification allow exactly one
 * dot in an event type (CHECK of migration 202612100010, not widened by 202612310450), so it is written the 4.4 way
 * (supplier.payment_approval_needed).
 */
const id = z.uuid();
const name = z.string().min(1).max(120);

export const ADJUSTMENT_APPROVAL_NEEDED = 'stock.adjustment_approval_needed';
export const ADJUSTMENT_APPROVAL_RESOLVED = 'stock.adjustment_approval_resolved';

export const adjustmentNeededFacts = z.object({
  adjustment_id: id,
  adjustment_number: z.string().regex(/^ADJ-\d{6,}$/),
  location_name: name,
  line_count: z.number().int().min(1).max(100),
  written_by_name: name,
}).strict();
export type AdjustmentNeededFacts = z.infer<typeof adjustmentNeededFacts>;

export const adjustmentResolvedFacts = z.object({
  adjustment_id: id,
  outcome: z.enum(['APPROVED', 'REJECTED']),
  by_name: name.nullable(),
  at: z.iso.datetime({ offset: true }),
}).strict();
export type AdjustmentResolvedFacts = z.infer<typeof adjustmentResolvedFacts>;
