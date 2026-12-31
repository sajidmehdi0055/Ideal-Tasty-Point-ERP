import { z } from 'zod';
import { ORDER_TYPES, type KdsTicket, type PosOrderRow } from './order-types.js';

/**
 * The POS_ORDER and KDS_TICKET live fields (docs/engineering/pos-2-contract.md
 * 9.1): exactly the board row and the ticket card, strict. `live_version` is
 * added by the writer (appendPosChanges), so the schemas here have none.
 * KDS_TICKET carries no money and no customer name, phone or address (3.20).
 */
const iso = z.string().min(20).max(40);
const uuid = z.uuid();
const waiterName = z.string().min(1).max(40).nullable();
const covers = z.number().int().min(1).max(99).nullable();

export const posOrderLiveFields = z.object({
  id: uuid, order_number: z.number().int().positive(), business_day_id: uuid, token_no: z.number().int().positive().nullable(),
  order_type: z.enum(ORDER_TYPES), table_name: z.string().nullable(), customer_name: z.string().nullable(),
  /** null only with names_omitted (21.2). */
  counter_name: z.string().nullable(), kitchen_status: z.enum(['IN_KITCHEN', 'READY', 'DONE']),
  tickets_total: z.number().int().min(0), tickets_ready: z.number().int().min(0),
  items_total: z.string().regex(/^[0-9]+\.[0-9]{2}$/),
  /** Owner 2026-12-25 (PKQ-231): the bill's total when paid, the hand-over's amount while OUT unpaid, else the bill now. */
  grand_total: z.string().regex(/^[0-9]+\.[0-9]{2}$/),
  created_at: iso, ready_at: iso.nullable(), done_at: iso.nullable(),
  /** POS-3 (pos-3-contract.md 11): the only payment state field; no customer. POS-5 (10.1): + CANCELLED, WRITTEN_OFF. */
  payment_state: z.enum(['UNPAID', 'APPROVAL_PENDING', 'WITH_RIDER', 'PAID', 'CANCELLED', 'WRITTEN_OFF']),
  /** POS-4 (pos-4-contract.md 11.1): the hand-over's rider (OUT or SETTLED); no rider name, no amount. */
  rider_id: uuid.nullable(),
  /** POS-5 (pos-5-contract.md 10.1): the kind of the order's PENDING approval request. */
  pending_approval: z.enum(['DISCOUNT', 'CANCEL', 'REFUND']).nullable(),
  /** Mahir 1.3 (B-11, 6.4): the Reference / Token / Car no. (at most 30 characters); the customer record's id (no name, no money). */
  order_reference: z.string().max(30).nullable(), customer_id: uuid.nullable(),
  /** Mahir 1.4 (5.4): a dine-in order's waiter (id, name at most 40 characters) and covers (1 … 99); waiter_name null with names_omitted. */
  waiter_id: uuid.nullable(), waiter_name: waiterName, covers,
  /** Mahir 1.11 (D-10, 7): the planned rider's id (no name, no money); the screens name it from their POS_RIDER rows. */
  planned_rider_id: uuid.nullable(),
  /** UI Counter 7: since when the order waits in Due orders; who put it there is in the order's history. */
  in_due_since: iso.nullable(),
  /**
   * Build review fix (pos-5-contract.md 21.2, Security MINOR-4): set when the customer, table, counter (and, Mahir 1.4,
   * waiter) names were left out (null) to keep the row within 1 KB; the board / detail then reads the order for them.
   */
  names_omitted: z.literal(true).optional(),
}).strict().refine(row => row.counter_name !== null || row.names_omitted === true, 'counter_name is null only with names_omitted');

const kdsLine = z.object({
  id: uuid, kind: z.enum(['ITEM', 'DEAL_PART']),
  item_name: z.string(), item_name_ur: z.string().nullable(), size_name: z.string(), size_name_ur: z.string().nullable(),
  quantity: z.number().int().positive(),
  deal_name: z.string().nullable(), deal_name_ur: z.string().nullable(), part_label: z.string().nullable(),
  addons: z.array(z.object({ name: z.string(), name_ur: z.string().nullable() }).strict()),
  instruction: z.string().nullable(), status: z.enum(['NEW', 'READY', 'CANCELLED']),
  /** POS-5 (10.2): what is cancelled of the line; a spare for "Use spare"; made Ready from a spare; take-back allowed. */
  cancelled_quantity: z.number().int().min(0), spare_available: uuid.nullable(), from_spare: z.boolean(), takeback_allowed: z.boolean(),
  /** The item's own preparation time; null = the general limit. */
  prep_minutes: z.number().int().min(1).max(240).nullable(),
}).strict();

export const kdsTicketLiveFields = z.object({
  id: uuid, order_id: uuid, order_number: z.number().int().positive(), token_no: z.number().int().positive().nullable(),
  order_type: z.enum(ORDER_TYPES), order_reference: z.string().max(30).nullable(), table_name: z.string().nullable(),
  /** Mahir 1.4 (5.4): a dine-in order's waiter name and covers. */
  waiter_name: waiterName, covers,
  /** Mahir 1.5 (5.3, 5.4): the order's kitchen remark (at most 140 characters); never the bill remark. */
  kitchen_remark: z.string().max(140).nullable(),
  /** Mahir 2.1 (PKQ-107): customer name (at most 60 characters) and the order taker's display name; no phone or address. */
  customer_name: z.string().max(60).nullable(), taken_by_name: z.string().min(1).max(100),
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

/**
 * data_change.fields is at most 1 024 bytes (jsonb text, CHECK data_change_fields_check). The writer adds
 * `"live_version": "<19 digits>"`; LIVE_ROW_MARGIN covers it with room to spare.
 */
export const LIVE_ROW_MAX_FIELD_BYTES = 1024;
export const LIVE_ROW_MARGIN = 40;
const fitsLiveRow = (fields: unknown) => jsonbTextBytes(fields) + LIVE_ROW_MARGIN <= LIVE_ROW_MAX_FIELD_BYTES;

/**
 * The POS_ORDER live fields of a board row (validated). Never fails for size (21.2, Security MINOR-4): a row that
 * would exceed 1 KB (long names in 3- or 4-byte characters) is sent with customer_name, table_name, counter_name and
 * waiter_name null and `names_omitted: true`; the screens then read the order. Mahir 1.11 (7): with the planned
 * rider's id the longest row in 4-byte characters still does not fit; then the reference is left out too (null,
 * same flag; the order read brings it back).
 */
export function posOrderFields(row: PosOrderRow): Record<string, unknown> {
  const { live_version: _version, ...fields } = row;
  void _version;
  const full = posOrderLiveFields.parse(fields);
  if (fitsLiveRow(full)) return full;
  const named = posOrderLiveFields.parse({ ...fields, customer_name: null, table_name: null, counter_name: null, waiter_name: null, names_omitted: true });
  if (fitsLiveRow(named)) return named;
  return posOrderLiveFields.parse({ ...named, order_reference: null });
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
  /**
   * Build review fix (pos-5-contract.md 21.1 F1): set when text was left out to keep the row within 1 KB — the close
   * reason, then the closer's name (null), then the item and size names shortened; the screen then reads the spare.
   */
  names_omitted: z.literal(true).optional(),
}).strict();

/** The first `max` characters (code points) of a text, with "…" when cut. */
const shorten = (text: string, max: number) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

/**
 * The KDS_SPARE live fields of a spare (validated). Never fails for size (21.1, QA F1), degrading like POS_RIDER:
 * without close_reason, then without closed_by_name, then with the item / size names shortened (to 40 / 12, then
 * 12 / 4 characters), each step with `names_omitted: true`. The schema's longest texts in 3-byte characters fit
 * after the first shortening (unit test).
 */
export function kdsSpareFields(spare: Record<string, unknown>): Record<string, unknown> {
  const full = kdsSpareLiveFields.parse(spare);
  if (fitsLiveRow(full)) return full;
  const steps: ((row: z.infer<typeof kdsSpareLiveFields>) => z.infer<typeof kdsSpareLiveFields>)[] = [
    row => ({ ...row, close_reason: null }),
    row => ({ ...row, closed_by_name: null }),
    row => ({ ...row, item_name: shorten(row.item_name, 40), size_name: shorten(row.size_name, 12) }),
    row => ({ ...row, item_name: shorten(row.item_name, 12), size_name: shorten(row.size_name, 4) }),
  ];
  let row = { ...full, names_omitted: true as const };
  for (const step of steps) {
    row = { ...step(row), names_omitted: true };
    if (fitsLiveRow(row)) break;
  }
  return kdsSpareLiveFields.parse(row);
}
