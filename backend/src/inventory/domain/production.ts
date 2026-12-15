import { z } from 'zod';
import { idSchema } from '../../platform/validation/schemas.js';
import { cursorParam, dateParam, timestampText } from './paging.js';
import { plainText } from '../../platform/text/plain-text.js';
import { quantitySchema, RECIPE_PAGE_DEFAULT, recipeLimitParam, type Qty } from './recipe.js';

/**
 * PRD-0 Upper Kitchen batch entry (docs/engineering/rcp-1-prd-0-contract.md
 * 7, 8.8). A batch raises a WIP item at a KITCHEN location once per
 * Idempotency-Key; a wrong batch is taken back as a whole by a linked
 * reversal with a reason. No raw material is deducted (R-111).
 */
export const batchIdSchema = idSchema;

export const batchBodySchema = z.object({
  location_id: idSchema.optional(),
  item_id: idSchema,
  pack_variant_id: idSchema.nullable().optional(),
  quantity: quantitySchema(),
  note: plainText('Note', 1, 200).optional(),
}).strict();
export type BatchInput = z.infer<typeof batchBodySchema>;

/** `reason` missing or blank -> 400 REASON_REQUIRED (the service); otherwise plain text of 3 … 200 characters. */
export const reverseBodySchema = z.object({ reason: z.string().max(800).optional() }).strict();
export const reasonSchema = plainText('Reason', 3, 200);

export const BATCH_KINDS = ['BATCH', 'REVERSAL'] as const;
export const batchListQuerySchema = z.object({
  location_id: idSchema.optional(),
  item_id: idSchema.optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  kind: z.enum(BATCH_KINDS).optional(),
  limit: recipeLimitParam.default(RECIPE_PAGE_DEFAULT),
  /** (business_date, created_at, id) of the last row. */
  cursor: cursorParam(z.tuple([dateParam, timestampText, z.uuid()])).optional(),
}).strict().refine(value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] });
export type BatchListQuery = z.infer<typeof batchListQuerySchema>;

export const batchItemsQuerySchema = z.object({ location_id: idSchema.optional() }).strict();

/** Owner and Manager record and reverse at any kitchen, any day, any batch (4.2, PKQ-76, MINOR-6). */
export const BATCH_OWNER_MANAGER_ROLES: readonly string[] = ['OWNER', 'MANAGER'];

/* ---------- answer shapes (8.2, the contract) ---------- */

export interface BatchRow {
  id: string; batch_number: string; kind: 'BATCH' | 'REVERSAL';
  location: { id: string; name: string };
  item: { id: string; code: string; name: string; base_uom: string };
  pack_variant_id: string | null; pack_label: string | null;
  quantity: Qty; quantity_base: Qty;
  note: string | null; reason: string | null;
  reversal_of: { id: string; batch_number: string } | null;
  reversed_by: { id: string; batch_number: string; at: string; by_name: string } | null;
  recorded_by: { id: string; name: string; role: string }; created_at: string; business_date: string;
  can_reverse: boolean;
}

export interface BatchItem {
  item_id: string; code: string; name: string; base_uom: string;
  packs: { id: string; label: string; conversion_factor: Qty }[];
  last_used_at: string | null;
}
