import { z } from 'zod';

/**
 * Inventory events for the transactional outbox (P1 notifications design 6.1,
 * owner NQ-1: the six first events, and their resolve events, 2.6).
 *
 * Privacy rule (2.3): facts hold only what every eligible recipient may always
 * see: ids, document numbers, item code and name, location names, units,
 * quantities that are part of the document (requested, sent, received), names
 * of people, times and counts of lines. NEVER stock balances, book quantities,
 * counted quantities or count differences, prices or typed reasons. Every
 * schema is strict: an unknown key fails the business call (a programming
 * error, caught by tests), never silently.
 */

const id = z.uuid();
const name = z.string().min(1).max(120);
const docNumber = z.string().regex(/^[A-Z]{3}-\d{6,}$/);
const quantity = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const unit = z.string().min(1).max(40);
const at = z.iso.datetime({ offset: true });

/** At most this many lines are listed in an event; more → "Open" only (6.1). */
export const MAX_EVENT_LINES = 10;

export const approvalNeededFacts = z.object({
  requisition_id: id,
  requisition_number: docNumber,
  kitchen_name: name,
  created_by_name: name.nullable(),
  needed_by: at.nullable(),
  waiting_lines: z.array(z.object({
    line_id: id, item_code: z.string().min(1).max(40), item_name: name, requested_quantity: quantity, unit,
  }).strict()).max(MAX_EVENT_LINES),
  waiting_count: z.number().int().min(1),
}).strict();

export const APPROVAL_OUTCOMES = ['APPROVED', 'REJECTED', 'MIXED', 'NOT_NEEDED', 'CLOSED', 'CANCELLED'] as const;
export const approvalResolvedFacts = z.object({
  requisition_id: id,
  requisition_number: docNumber,
  outcome: z.enum(APPROVAL_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();

export const readyToSendFacts = z.object({
  requisition_id: id,
  requisition_number: docNumber,
  kitchen_name: name,
  lines_ready: z.number().int().min(1),
  needed_by: at.nullable(),
}).strict();

export const READY_OUTCOMES = ['SENT', 'CLOSED', 'CANCELLED', 'NOT_NEEDED'] as const;
export const readyResolvedFacts = z.object({
  requisition_id: id,
  requisition_number: docNumber,
  outcome: z.enum(READY_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();

/** No balance: the Minus stock screen shows it to people allowed to see it. */
export const wentNegativeFacts = z.object({
  item_id: id,
  item_code: z.string().min(1).max(40),
  item_name: name,
  location_id: id,
  location_name: name,
  document_number: docNumber,
}).strict();

export const excessReceivedFacts = z.object({
  transfer_id: id,
  transfer_number: docNumber,
  from_name: name,
  to_name: name,
  received_by_name: name.nullable(),
  lines: z.array(z.object({ item_name: name, sent_quantity: quantity, received_quantity: quantity, unit }).strict())
    .min(1).max(MAX_EVENT_LINES),
  excess_line_count: z.number().int().min(1),
}).strict();

export const transferArrivedFacts = z.object({
  transfer_id: id,
  transfer_number: docNumber,
  from_name: name,
  to_name: name,
  requisition_number: docNumber.nullable(),
  line_count: z.number().int().min(1),
}).strict();

export const ARRIVAL_OUTCOMES = ['RECEIVED', 'CANCELLED'] as const;
export const arrivalResolvedFacts = z.object({
  transfer_id: id,
  transfer_number: docNumber,
  outcome: z.enum(ARRIVAL_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();

/** Blind count (design 5.6): line count and round only, never a quantity. */
export const countSubmittedFacts = z.object({
  count_id: id,
  count_number: docNumber,
  location_name: name,
  round: z.number().int().min(1),
  line_count: z.number().int().min(0),
  submitted_by_name: name.nullable(),
}).strict();

export const REVIEW_OUTCOMES = ['SENT_BACK', 'FINALISED', 'CANCELLED'] as const;
export const reviewResolvedFacts = z.object({
  count_id: id,
  count_number: docNumber,
  outcome: z.enum(REVIEW_OUTCOMES),
  by_name: name.nullable(),
  at,
}).strict();

/**
 * Mahir 4.1 (contract 5.6, D-11): an item's store total crossed below its alert level. No quantity, no
 * level (as `stock.went_negative`): the Reorder list shows them to people allowed to see stock.
 * Mahir 6.9 (4a): a kitchen's own stock crossed its own alert level; both kitchen keys or neither.
 */
export const belowAlertFacts = z.object({
  item_id: id,
  item_code: z.string().min(1).max(40),
  item_name: name,
  kitchen_id: id.optional(),
  kitchen_name: name.optional(),
}).strict().refine(facts => (facts.kitchen_id === undefined) === (facts.kitchen_name === undefined), 'kitchen_id and kitchen_name go together');

/** Every Inventory event type with its record type and fact schema. */
export const INVENTORY_EVENTS = {
  'requisition.approval_needed': { entityType: 'REQUISITION', facts: approvalNeededFacts },
  'requisition.approval_resolved': { entityType: 'REQUISITION', facts: approvalResolvedFacts },
  'requisition.ready_to_send': { entityType: 'REQUISITION', facts: readyToSendFacts },
  'requisition.ready_resolved': { entityType: 'REQUISITION', facts: readyResolvedFacts },
  'stock.went_negative': { entityType: 'STOCK_POSITION', facts: wentNegativeFacts },
  'stock.below_alert': { entityType: 'STOCK_POSITION', facts: belowAlertFacts },
  'transfer.excess_received': { entityType: 'TRANSFER', facts: excessReceivedFacts },
  'transfer.arrived': { entityType: 'TRANSFER', facts: transferArrivedFacts },
  'transfer.arrival_resolved': { entityType: 'TRANSFER', facts: arrivalResolvedFacts },
  'count.submitted': { entityType: 'COUNT', facts: countSubmittedFacts },
  'count.review_resolved': { entityType: 'COUNT', facts: reviewResolvedFacts },
} as const;

export type InventoryEventType = keyof typeof INVENTORY_EVENTS;
export type InventoryEventFacts<T extends InventoryEventType> = z.infer<(typeof INVENTORY_EVENTS)[T]['facts']>;

/** Clips a display text to `max` characters (names are free text of any length in the masters). */
export function clip(value: string, max = 120): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/** "12.500000" → "12.5", "12.000000" → "12" (decimal strings from numeric(18,6)). */
export function trimQuantity(value: string): string {
  if (!value.includes('.')) return value;
  const trimmed = value.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' ? '0' : trimmed;
}
