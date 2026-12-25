import { z } from 'zod';
import { noRefused, refusedMessage } from '../../platform/text/plain-text.js';
import {
  bigintText, cursorParam, dateParam, enumListParam, limitParam, PAGE_DEFAULT_LIMIT, searchParam, timestampText,
} from './paging.js';

// Quantities are always in the item's Base UOM and travel as decimal strings
// end to end (never JSON numbers), matching NUMERIC(18,6) storage.
const positiveQuantitySchema = z.string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, 'quantity must be a plain decimal string, e.g. "10" or "10.5"')
  .refine(value => Number(value) > 0, 'quantity must be greater than 0');

// Mahir 4.6: at most 100 000 either way, the limit of one adjustment line.
const nonZeroSignedQuantitySchema = z.string()
  .regex(/^-?\d{1,12}(\.\d{1,6})?$/, 'quantity_delta must be a plain signed decimal string, e.g. "2.5" or "-1"')
  .refine(value => Number(value) !== 0, 'quantity_delta must not be zero')
  .refine(value => Math.abs(Number(value)) <= 100000, 'quantity_delta must be at most 100000 either way');

// Mahir 4.6: the free text is stored as the note of the adjustment line, so it refuses the characters a note refuses
// (plain-text.ts REFUSED_CHARACTERS: controls such as tab and line break, bidi overrides and other hidden characters).
const reasonSchema = z.string().trim().min(1).max(500).refine(noRefused, refusedMessage('reason'));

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
/**
 * PRODUCTION_OUTPUT / PRODUCTION_REVERSAL: PRD-0 batch entry and its reversal (rcp-1-prd-0-contract.md 8.8, migration 202612160030).
 * WASTAGE: an approved wastage entry (mahir-5.5-wastage-contract.md 1, migration 202612310070).
 * PRODUCTION_INPUT / PRODUCTION_INPUT_REVERSAL: an input used by a finalized production and its return by the
 * reversal (mahir-5.4-production-contract.md 1.4, 1.6, migration 202612310140).
 * PURCHASE_RETURN: goods sent back to the supplier from a receipt (mahir-4.3-purchase-demand-return-contract.md D-8, migration 202612310370).
 */
export const STOCK_MOVEMENT_TYPES = ['OPENING', 'ADJUSTMENT', 'RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'TRANSFER_EXCESS_OUT',
  'PRODUCTION_OUTPUT', 'PRODUCTION_REVERSAL', 'SALE', 'SALE_REVERSAL', 'WASTAGE', 'PRODUCTION_INPUT', 'PRODUCTION_INPUT_REVERSAL',
  'PURCHASE_RETURN'] as const;

/**
 * GET /api/inventory/stock/movements (ADR-0021, audit slice A1): newest first
 * by ledger_seq, paged (default 100, at most 500), filters on the server.
 * Cursor: ['s', ledger_seq] while numbered rows remain, then
 * ['t', created_at, id] for rows written before ledger_seq existed.
 */
export const movementListQuerySchema = z.object({
  item_id: z.uuid().optional(),
  location_id: z.uuid().optional(),
  movement_type: enumListParam(STOCK_MOVEMENT_TYPES).optional(),
  date_from: dateParam.optional(),
  date_to: dateParam.optional(),
  search: searchParam.optional(),
  limit: limitParam.default(PAGE_DEFAULT_LIMIT),
  cursor: cursorParam(z.union([
    z.tuple([z.literal('s'), bigintText]),
    z.tuple([z.literal('t'), timestampText, z.uuid()]),
  ])).optional(),
}).strict().refine(
  value => !value.date_from || !value.date_to || value.date_from <= value.date_to,
  { message: 'date_from must not be after date_to', path: ['date_from'] },
);
export type MovementListQuery = z.infer<typeof movementListQuerySchema>;

export interface StockMovement {
  id: string;
  item_id: string;
  location_id: string;
  movement_type: typeof STOCK_MOVEMENT_TYPES[number];
  quantity_delta: string;
  reason: string | null;
  created_at: string;
}

/**
 * Answer of opening stock and adjustments (ADR-0021 D-01.1): the movement plus
 * the item + location balance right after it, read in the same transaction
 * under the pair lock, so a screen can show the true new balance (including
 * movements by other users) without reading the list again.
 */
export interface SavedStockMovement extends StockMovement {
  balance_after: string;
}

/** Mahir 4.6 (contract 5): the old adjustment endpoint's answer, with the one-line document it wrote. */
export interface SavedStockAdjustment extends SavedStockMovement {
  adjustment_id: string;
  /** `ADJ-000001`. */
  adjustment_number: string;
}

/** A ledger row with the display fields the screen needs (one request per page). */
export interface StockMovementListRow extends StockMovement {
  /** Ledger order number as a string (bigint); null for rows written before migration 202612090040. */
  ledger_seq: string | null;
  item_code: string;
  item_name: string;
  base_uom: string;
  location_name: string;
  /** RCP-1 8.8 (Master-agreed addition): the batch number (PB-…) of a PRODUCTION_* row (5.4: also inputs and outputs 2 …); null for every other type. */
  batch_number: string | null;
  /** Mahir 5.5: the wastage number (WST-…) of a WASTAGE row; null for every other type. */
  wastage_number: string | null;
  /** Mahir 4.3: the return number (RT-…) of a PURCHASE_RETURN row; null for every other type. */
  return_number: string | null;
  /** Mahir 4.6: the stock adjustment document (ADJ-…), reason and note of an ADJUSTMENT row it posted; null for every other row (also rows before 4.6 and a stock count's). */
  adjustment: { id: string; number: string; reason_name: string; note: string | null } | null;
}

export interface StockBalance {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  location_id: string;
  location_name: string;
  quantity: string;
  /**
   * Live data (L2): the pair's highest ledger number (= its STOCK_POSITION
   * live_version, decimal string); a screen drops an event that is not newer.
   */
  live_version: string;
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
