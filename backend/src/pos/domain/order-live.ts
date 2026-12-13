import { z } from 'zod';
import type { KdsTicket, PosOrderRow } from './order-types.js';

/**
 * The POS_ORDER and KDS_TICKET live fields (docs/engineering/pos-2-contract.md
 * 9.1): exactly the board row and the ticket card, strict. `live_version` is
 * added by the writer (appendPosChanges), so the schemas here have none.
 * KDS_TICKET carries no money and no customer name, phone or address (3.20).
 */
const iso = z.string().min(20).max(40);
const uuid = z.uuid();

export const posOrderLiveFields = z.object({
  id: uuid, order_number: z.number().int().positive(), business_day_id: uuid, token_no: z.number().int().positive().nullable(),
  order_type: z.enum(['DINE_IN', 'TAKEAWAY', 'DELIVERY']), table_name: z.string().nullable(), customer_name: z.string().nullable(),
  counter_name: z.string(), kitchen_status: z.enum(['IN_KITCHEN', 'READY', 'DONE']),
  tickets_total: z.number().int().min(0), tickets_ready: z.number().int().min(0),
  items_total: z.string().regex(/^[0-9]+\.[0-9]{2}$/), created_at: iso, ready_at: iso.nullable(), done_at: iso.nullable(),
  /** POS-3 (pos-3-contract.md 11): the only payment field; no amount of the bill, no customer. POS-5 (10.1): + CANCELLED, WRITTEN_OFF. */
  payment_state: z.enum(['UNPAID', 'APPROVAL_PENDING', 'WITH_RIDER', 'PAID', 'CANCELLED', 'WRITTEN_OFF']),
  /** POS-4 (pos-4-contract.md 11.1): the hand-over's rider (OUT or SETTLED); no rider name, no amount. */
  rider_id: uuid.nullable(),
  /** POS-5 (pos-5-contract.md 10.1): the kind of the order's PENDING approval request. */
  pending_approval: z.enum(['DISCOUNT', 'CANCEL', 'REFUND']).nullable(),
}).strict();

const kdsLine = z.object({
  id: uuid, kind: z.enum(['ITEM', 'DEAL_PART']),
  item_name: z.string(), item_name_ur: z.string().nullable(), size_name: z.string(), size_name_ur: z.string().nullable(),
  quantity: z.number().int().positive(),
  deal_name: z.string().nullable(), deal_name_ur: z.string().nullable(), part_label: z.string().nullable(),
  addons: z.array(z.object({ name: z.string(), name_ur: z.string().nullable() }).strict()),
  instruction: z.string().nullable(), status: z.enum(['NEW', 'READY', 'CANCELLED']),
  /** POS-5 (10.2): what is cancelled of the line; a spare for "Use spare"; made Ready from a spare; take-back allowed. */
  cancelled_quantity: z.number().int().min(0), spare_available: uuid.nullable(), from_spare: z.boolean(), takeback_allowed: z.boolean(),
}).strict();

export const kdsTicketLiveFields = z.object({
  id: uuid, order_id: uuid, order_number: z.number().int().positive(), token_no: z.number().int().positive().nullable(),
  order_type: z.enum(['DINE_IN', 'TAKEAWAY', 'DELIVERY']), table_name: z.string().nullable(),
  department_id: uuid, department_name: z.string(), batch_no: z.number().int().min(1).max(99),
  status: z.enum(['NEW', 'READY', 'CANCELLED']), order_done: z.boolean(), sent_at: iso, ready_at: iso.nullable(),
  /** POS-5 (10.2): an unseen cancellation on one of its lines. */
  cancel_alert: z.boolean(),
  lines: z.array(kdsLine).nullable(),
  lines_omitted: z.literal(true).optional(),
}).strict();

/** A card bigger than this (in the database's jsonb text) is sent without lines (9.4); the column limit is 16 384. */
export const KDS_TICKET_MAX_FIELD_BYTES = 16_000;

/**
 * The length in bytes of a value as PostgreSQL prints a jsonb (the
 * data_change CHECK measures octet_length(fields::text)): like JSON, but with
 * a space after every ':' and ','.
 */
export function jsonbTextBytes(value: unknown): number {
  if (Array.isArray(value)) return value.length === 0 ? 2 : 2 + value.reduce((n: number, v) => n + jsonbTextBytes(v), 0) + 2 * (value.length - 1);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return 2;
    return 2 + entries.reduce((n, [k, v]) => n + Buffer.byteLength(JSON.stringify(k)) + 2 + jsonbTextBytes(v), 0) + 2 * (entries.length - 1);
  }
  return Buffer.byteLength(JSON.stringify(value) ?? 'null');
}

/** The POS_ORDER live fields of a board row (validated). */
export function posOrderFields(row: PosOrderRow): Record<string, unknown> {
  const { live_version: _version, ...fields } = row;
  void _version;
  return posOrderLiveFields.parse(fields);
}

/**
 * The KDS_TICKET live fields of a card (validated); without its lines when
 * the card would exceed KDS_TICKET_MAX_FIELD_BYTES (the screen then reads that
 * one ticket).
 */
export function kdsTicketFields(card: KdsTicket): Record<string, unknown> {
  const { live_version: _version, lines_omitted: _omitted, ...fields } = card;
  void _version;
  void _omitted;
  const full = kdsTicketLiveFields.parse(fields);
  // + the live_version the writer adds ("live_version": "<19 digits>").
  if (jsonbTextBytes(full) + 40 <= KDS_TICKET_MAX_FIELD_BYTES) return full;
  return kdsTicketLiveFields.parse({ ...fields, lines: null, lines_omitted: true });
}

/**
 * POS-5 (pos-5-contract.md 10.4): the KDS_SPARE live fields = the Spare
 * shape, strict, no price; scoped to the spare's department (the writer takes
 * it from pos_spare).
 */
export const kdsSpareLiveFields = z.object({
  id: uuid, department_id: uuid, menu_item_id: uuid, menu_item_size_id: uuid, item_name: z.string(), size_name: z.string(),
  quantity: z.number().int().positive(), used: z.number().int().min(0), status: z.enum(['OPEN', 'USED', 'WASTED']),
  order_number: z.number().int().positive(), token_no: z.number().int().positive().nullable(), created_at: iso,
  closed_by_name: z.string().nullable(), closed_at: iso.nullable(), close_reason: z.string().nullable(),
}).strict();

export function kdsSpareFields(spare: Record<string, unknown>): Record<string, unknown> {
  return kdsSpareLiveFields.parse(spare);
}
