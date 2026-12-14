import { z } from 'zod';
import type { PurchaseRow } from './types.js';
import { clip } from './events.js';

/**
 * PURCHASER_PURCHASE live row (pur-1-contract.md 10.1): exactly these keys,
 * scalars only; never total, amount, rate, lines, no_bill_reason, note or
 * cancel_reason (MINOR-9). live_version is added by the writer. The database
 * guard enforces the same key set (re-check N-6).
 */
const id = z.uuid();
const at = z.iso.datetime({ offset: true });

export const purchaseLiveFields = z.object({
  id, purchase_number: z.string(), purchase_order_id: id, po_number: z.string(), purchaser_id: id, purchaser_name: z.string(),
  shop_name: z.string().max(60), shop_typed: z.boolean(), purchased_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), back_dated: z.boolean(),
  status: z.enum(['SUBMITTED', 'RECEIVED', 'CANCELLED']), no_bill: z.boolean(), line_count: z.number().int().min(0),
  photo_count: z.number().int().min(0), submitted_at: at, received_at: at.nullable(),
}).strict();
export type PurchaseLiveFields = z.infer<typeof purchaseLiveFields>;

/** The live row of a submitted purchase from its PurchaseRow (read in the same transaction after its writes). */
export function purchaseLiveRow(row: PurchaseRow): PurchaseLiveFields {
  return purchaseLiveFields.parse({
    id: row.id, purchase_number: row.purchase_number, purchase_order_id: row.purchase_order_id, po_number: row.po_number,
    purchaser_id: row.purchaser_id, purchaser_name: row.purchaser_name, shop_name: clip(row.shop_name ?? '', 60), shop_typed: row.shop_typed,
    purchased_on: row.purchased_on, back_dated: row.back_dated, status: row.status, no_bill: row.no_bill, line_count: row.line_count,
    photo_count: row.photo_count, submitted_at: row.submitted_at, received_at: row.received_at,
  });
}

/**
 * PUR-2 (pur-2-contract.md 10.1): PURCHASER_ACCOUNT and PURCHASER_MATCH rows,
 * exactly these keys (live_version added by the writer), scalars only; never
 * an amount, a quantity or a typed reason. The database guard
 * (purchaser_guard_data_change_pur2) enforces the same key sets.
 */
export const accountLiveFields = z.object({
  purchaser_id: id, purchaser_name: z.string().max(120), entry_count: z.number().int().min(0), last_entry_at: at.nullable(),
}).strict();
export type AccountLiveFields = z.infer<typeof accountLiveFields>;

export const matchLiveFields = z.object({
  purchase_order_line_id: id, purchase_order_id: id, last_review_id: id,
}).strict();
export type MatchLiveFields = z.infer<typeof matchLiveFields>;
