import { z } from 'zod';
import { idSchema } from '../../platform/validation/schemas.js';
import type { LevelStatus } from './item-levels.js';
import { searchParam } from './paging.js';

/** Mahir slice 6.9 (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 2, 5): Low stock and the Purchase demand sheet. Read-only. */

/** D-1: the one place that stands for the total of every store and store freezer; the other places are kitchens (their location id). */
export const STORES_PLACE = 'STORES';
export const STORES_PLACE_NAME = 'Stores';

export const LOW_STOCK_SHOW = ['NEEDED', 'OUT', 'LOW', 'NO_LEVELS'] as const;
export type LowStockShow = typeof LOW_STOCK_SHOW[number];
/** The statuses of each choice of "Dikhao". */
export const LOW_STOCK_SHOW_STATUSES: Readonly<Record<LowStockShow, readonly LevelStatus[]>> = {
  NEEDED: ['OUT', 'LOW', 'REORDER'], OUT: ['OUT'], LOW: ['LOW'], NO_LEVELS: ['NO_LEVELS'],
};
/** The order of the rows, also of the sheet (5). */
export const LOW_STOCK_STATUS_ORDER: readonly LevelStatus[] = ['OUT', 'LOW', 'REORDER', 'NO_LEVELS'];

const itemFilters = { category_id: idSchema.optional(), search: searchParam.optional() };

export const lowStockQuerySchema = z.object({
  place: z.union([z.literal(STORES_PLACE), idSchema]).optional(),
  show: z.enum(LOW_STOCK_SHOW).optional(),
  ...itemFilters,
}).strict();
export type LowStockQuery = z.infer<typeof lowStockQuerySchema>;

export interface LowStockPlace { id: string; name: string }
export interface LowStockCounts { out: number; low: number; reorder: number; no_levels: number }

export interface LowStockRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  place: LowStockPlace;
  stock: string;
  alert_qty: string | null;
  reorder_qty: string | null;
  max_qty: string | null;
  /** D-4 (base unit), only with po.view (key absent otherwise); null for a kitchen (D-5). */
  on_order?: string | null;
  suggested_qty: string | null;
  status: LevelStatus;
}

export interface LowStockReport { as_at: string; places: LowStockPlace[]; counts: LowStockCounts; rows: LowStockRow[] }

/** The value of `supplier_id` for the items never bought before. */
export const NO_SUPPLIER = 'NONE';

export const demandSheetQuerySchema = z.object({
  supplier_id: z.union([z.literal(NO_SUPPLIER), idSchema]).optional(),
  ...itemFilters,
}).strict();
export type DemandSheetQuery = z.infer<typeof demandSheetQuerySchema>;

/** One item to buy for the stores. No rate and no Rs, for any caller (D-11). */
export interface DemandSheetRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  store_stock: string;
  reorder_qty: string | null;
  max_qty: string | null;
  on_order: string;
  status: LevelStatus;
  /** D-3; null = no figure, written by hand. */
  suggested_qty: string | null;
  /** D-9: whole packs of the last pack when it is active (packs × factor), else the exact suggested quantity. */
  buy_quantity: string | null;
  packs: string | null;
  supplier: { id: string; name: string; active: boolean } | null;
  pack: { id: string; brand_name: string; uom_name: string; conversion_factor: string; active: boolean } | null;
}

export interface DemandSheet { as_at: string; rows: DemandSheetRow[] }
