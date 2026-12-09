import { z } from 'zod';

// Quantities are always in the item's Base UOM and travel as decimal strings
// end to end (never JSON numbers), matching NUMERIC(18,6) storage.
const positiveQuantitySchema = z.string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, 'quantity must be a plain decimal string, e.g. "10" or "10.5"')
  .refine(value => Number(value) > 0, 'quantity must be greater than 0');

const nonZeroSignedQuantitySchema = z.string()
  .regex(/^-?\d{1,12}(\.\d{1,6})?$/, 'quantity_delta must be a plain signed decimal string, e.g. "2.5" or "-1"')
  .refine(value => Number(value) !== 0, 'quantity_delta must not be zero');

const reasonSchema = z.string().trim().min(1).max(500).refine(value => !value.includes('\u0000'), 'NUL characters are invalid');

export const openingStockInputSchema = z.object({
  item_id: z.uuid(),
  location_id: z.uuid(),
  quantity: positiveQuantitySchema,
}).strict();

// Owner decision 2026-09-26: opening stock is never edited or deleted; a
// correction is a separate ADJUSTMENT entry with a mandatory reason.
export const stockAdjustmentInputSchema = z.object({
  item_id: z.uuid(),
  location_id: z.uuid(),
  quantity_delta: nonZeroSignedQuantitySchema,
  reason: reasonSchema,
}).strict();

export const stockQuerySchema = z.object({
  item_id: z.uuid().optional(),
  location_id: z.uuid().optional(),
}).strict();

/**
 * Owner decision Q-046 (2026-12-09, ADR-0019 update 3, "Sirf Owner/Manager"):
 * raising the stock of an item that needs kitchen approval at a kitchen or a
 * freezer under a kitchen, by opening stock, a positive adjustment or a count
 * gain at finalise, is for these roles only, whatever permissions another
 * role was granted (count.finalise included).
 */
export const APPROVAL_ITEM_KITCHEN_STOCK_UP_ROLES: readonly string[] = Object.freeze(['OWNER', 'MANAGER']);
/** Message of 403 APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY (the code stays a literal at each throw for docs/reference). */
export const APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY_MESSAGE =
  'Only an Owner or Manager can add stock of an item that needs approval at a kitchen or a kitchen freezer';

export type OpeningStockInput = z.infer<typeof openingStockInputSchema>;
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentInputSchema>;
export type StockQuery = z.infer<typeof stockQuerySchema>;
export const STOCK_MOVEMENT_TYPES = ['OPENING', 'ADJUSTMENT', 'RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT'] as const;

export interface StockMovement {
  id: string;
  item_id: string;
  location_id: string;
  movement_type: typeof STOCK_MOVEMENT_TYPES[number];
  quantity_delta: string;
  reason: string | null;
  created_at: string;
}

export interface StockBalance {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  location_id: string;
  location_name: string;
  quantity: string;
}

/**
 * ADR-0018 D-03: an item + location of the branch whose balance is below zero,
 * with the time it went below zero (start of the current run of negative
 * balances) and its latest movement.
 */
export interface NegativeStockBalance extends StockBalance {
  negative_since: string;
  last_movement: {
    id: string;
    movement_type: StockMovement['movement_type'];
    quantity_delta: string;
    created_at: string;
  };
}
