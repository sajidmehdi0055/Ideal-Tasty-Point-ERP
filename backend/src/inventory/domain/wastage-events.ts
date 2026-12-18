import { z } from 'zod';
import { WASTAGE_KINDS, WASTAGE_REASONS, type WastageReason } from './wastage.js';

/**
 * Mahir 5.5 events for the transactional outbox (docs/engineering/mahir-5.5-wastage-contract.md 4): a pending
 * wastage waits for an Owner / Manager (holders of wastage.approve), and its resolve on the decision — the RCP-1
 * recipe-approval pattern. Privacy rule of events.ts (2.3): no value (Rs), no balance and no note; the reason is
 * the fixed code. Open only (a reject needs a note): no buttons, no lock-screen token. Strict: an unknown key fails
 * the business call (a programming error).
 */
const id = z.uuid();
const name = z.string().min(1).max(120);
const at = z.iso.datetime({ offset: true });

export const WASTAGE_APPROVAL_NEEDED = 'wastage.approval_needed';
export const WASTAGE_APPROVAL_RESOLVED = 'wastage.approval_resolved';

export const wastageNeededFacts = z.object({
  wastage_id: id,
  wastage_number: z.string().regex(/^WST-\d{6,}$/),
  kind: z.enum(WASTAGE_KINDS),
  /** RAW / WIP: the stock item; FOOD: the menu item. */
  item_name: name,
  /** FOOD: the size; else null. */
  size_name: name.nullable(),
  quantity: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/),
  unit: z.string().min(1).max(60),
  location_name: name,
  reason: z.enum(WASTAGE_REASONS),
  recorded_by_name: name,
}).strict();
export type WastageNeededFacts = z.infer<typeof wastageNeededFacts>;

export const WASTAGE_OUTCOMES = ['APPROVED', 'REJECTED'] as const;
export const wastageResolvedFacts = z.object({
  wastage_id: id,
  outcome: z.enum(WASTAGE_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();
export type WastageResolvedFacts = z.infer<typeof wastageResolvedFacts>;

/** The reason as the notification writes it (the screen shows its own bilingual labels). */
export const WASTAGE_REASON_LABEL: Readonly<Record<WastageReason, string>> = {
  SPOILED: 'Spoiled', DROPPED: 'Dropped', EXPIRED: 'Expired', BURNT: 'Burnt', OTHER: 'Other',
};
