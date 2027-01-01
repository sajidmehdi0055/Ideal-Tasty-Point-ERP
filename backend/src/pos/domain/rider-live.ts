import { z } from 'zod';
import { jsonbTextBytes } from './order-live.js';
import type { RiderRow } from './rider-types.js';

/**
 * The POS_RIDER live fields (docs/engineering/pos-4-contract.md 11.2): the
 * RiderRow without live_version (the writer adds it), strict. No customer, no
 * order; view permission pos.rider.view, no location, no department.
 */
const iso = z.string().min(20).max(40);
const money = z.string().regex(/^[0-9]+\.[0-9]{2}$/);

export const posRiderLiveFields = z.object({
  id: z.uuid(), name: z.string(), phone: z.string(), note: z.string().nullable(), active: z.boolean(),
  out_orders: z.number().int().min(0), orders_due: money, change_out: money, outstanding: money,
  oldest_handed_at: iso.nullable(), next_due_at: iso.nullable(),
  away_orders: z.number().int().min(0), away_since: iso.nullable(), returned_at: iso.nullable(),
  /** Build note (19): set when the note was left out to keep the row within 1 KB; the screen reads the rider for it. */
  note_omitted: z.literal(true).optional(),
}).strict();

/** data_change.fields is at most 1 024 bytes (jsonb text); the writer adds `"live_version": "<19 digits>"`. */
export const POS_RIDER_MAX_FIELD_BYTES = 1024;

/** The POS_RIDER live fields of a rider row (validated); without the note when the row would exceed 1 KB. */
export function posRiderFields(row: RiderRow): Record<string, unknown> {
  // POS-5 (pos-5-contract.md 10.3): the live row keeps its POS-4 shape; the debt is read with the rider.
  const { live_version: _version, debt: _debt, ...fields } = row;
  void _version;
  void _debt;
  const full = posRiderLiveFields.parse(fields);
  if (jsonbTextBytes(full) + 40 <= POS_RIDER_MAX_FIELD_BYTES) return full;
  return posRiderLiveFields.parse({ ...fields, note: null, note_omitted: true });
}
