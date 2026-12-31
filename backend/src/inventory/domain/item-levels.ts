import { z } from 'zod';
import { idSchema, positiveDecimalSchema } from '../../platform/validation/schemas.js';
import { cursorParam, limitParam, searchParam, timestampText } from './paging.js';

/**
 * Mahir parity slice 4.1 (docs/engineering/mahir-4.1-prices-levels-contract.md 2, 5.2): stock levels, prices
 * and the level status of an item. Quantities and prices are decimal strings (numeric(18,6)), never JSON numbers.
 */

/** A level (alert / reorder / max) in the item's base unit: 0 or more; null removes it. */
export const levelQuantitySchema = (label: string) => z.string()
  .regex(/^\d{1,12}(\.\d{1,6})?$/, `${label} must be a plain decimal string, e.g. "10" or "10.5"`)
  .nullable();

/** The default price (Rs per base unit): more than 0; null removes it. */
export const defaultPriceSchema = positiveDecimalSchema('default_price').nullable();

export const LEVEL_STATUSES = ['OUT', 'LOW', 'REORDER', 'OK', 'NO_LEVELS'] as const;
export type LevelStatus = typeof LEVEL_STATUSES[number];
/** Statuses that put an item on the reorder list (D-7). */
export const REORDER_STATUSES: readonly LevelStatus[] = ['OUT', 'LOW', 'REORDER'];

export interface ItemLevelValues { alert_qty: string | null; reorder_qty: string | null; max_qty: string | null }

/** Mahir 6.9 (contract 5): the levels of one kitchen in an item PATCH; all three keys, null = none. */
export const kitchenLevelSchema = z.object({
  location_id: idSchema, alert_qty: levelQuantitySchema('alert_qty'), reorder_qty: levelQuantitySchema('reorder_qty'),
  max_qty: levelQuantitySchema('max_qty'),
}).strict();
export type KitchenLevelInput = z.infer<typeof kitchenLevelSchema>;
/** 1 to 50 different kitchens; the kitchens not named stay as they are. */
export const kitchenLevelsSchema = z.array(kitchenLevelSchema).min(1).max(50)
  .refine(levels => new Set(levels.map(level => level.location_id)).size === levels.length, 'Each kitchen may be named once');

/** Mahir 6.9: one kitchen in the item answer (`kitchen_levels`), quantities in the base unit. */
export interface ItemKitchenLevel extends ItemLevelValues {
  location_id: string;
  location_name: string;
  /** D-1; null = the item never had an entry there. */
  stock: string | null;
  status: LevelStatus;
  suggested_qty: string | null;
}

/** D-6 check: when max is set, max ≥ reorder and max ≥ alert (the same rule as the CHECK item_master_levels_order). */
export function levelsInOrder(levels: ItemLevelValues): boolean {
  if (levels.max_qty === null) return true;
  const max = Number(levels.max_qty);
  return (levels.reorder_qty === null || max >= Number(levels.reorder_qty)) && (levels.alert_qty === null || max >= Number(levels.alert_qty));
}

/**
 * D-6 status rule as one SQL expression (the single definition; used by the levels query of item-cost.ts):
 * NO_LEVELS when no level is set; otherwise OUT (store total ≤ 0) > LOW (< alert) > REORDER (≤ reorder) > OK.
 */
export function levelStatusSql(store: string, alert: string, reorder: string, max: string): string {
  return `CASE WHEN ${alert} IS NULL AND ${reorder} IS NULL AND ${max} IS NULL THEN 'NO_LEVELS'
    WHEN ${store} <= 0 THEN 'OUT'
    WHEN ${alert} IS NOT NULL AND ${store} < ${alert} THEN 'LOW'
    WHEN ${reorder} IS NOT NULL AND ${store} <= ${reorder} THEN 'REORDER'
    ELSE 'OK' END`;
}

/**
 * D-7 suggested quantity as one SQL expression: (max, else reorder) − store total, for an item on the reorder
 * list (OUT / LOW / REORDER) and only when more than 0; otherwise NULL.
 */
export function suggestedQtySql(status: string, store: string, reorder: string, max: string): string {
  return `CASE WHEN ${status} IN ('OUT', 'LOW', 'REORDER') AND COALESCE(${max}, ${reorder}) - ${store} > 0
    THEN COALESCE(${max}, ${reorder}) - ${store} END`;
}

/** ItemLevels (5.2): rates per base unit; rate keys only with purchase.view, cost keys only with item.cost.view. */
export interface ItemLevels {
  /** Stores and their freezers; `status` and `suggested_qty` are of this figure (PKQ-314). */
  store_stock: string;
  /** Kitchens and their freezers. */
  kitchen_stock: string;
  /** Sent, not yet received, between any two places. */
  in_transit: string;
  /** Always the three above added. */
  branch_stock: string;
  status: LevelStatus;
  suggested_qty: string | null;
  last_rate?: string | null;
  min_rate?: string | null;
  max_rate?: string | null;
  last_purchase_date?: string | null;
  avg_cost?: string | null;
  /** The average, else the default price; null = "No price". */
  unit_cost?: string | null;
  cost_source?: 'AVERAGE' | 'DEFAULT' | null;
  stock_value?: string | null;
}

export const ITEM_VALUE_SUMMARY_HEADER = 'x-item-value-summary';
/** `X-Item-Value-Summary` (D-13): over the filtered branch items; negative stock and items without a price left out; `items_without_price`: active items with no `unit_cost`. */
export interface ItemValueSummary { total_stock_value: string; items_without_price: number }

/** What a caller may see of costs and purchase rates (D-9). */
export interface CostVisibility { cost: boolean; rates: boolean }

/** Removes the keys the caller may not see (keys absent, not only hidden: contract 7.2). */
export function visibleLevels(levels: ItemLevels, visibility: CostVisibility): ItemLevels {
  const copy: ItemLevels = { ...levels };
  if (!visibility.rates) {
    delete copy.last_rate;
    delete copy.min_rate;
    delete copy.max_rate;
    delete copy.last_purchase_date;
  }
  if (!visibility.cost) {
    delete copy.avg_cost;
    delete copy.unit_cost;
    delete copy.cost_source;
    delete copy.stock_value;
  }
  return copy;
}

/** GET /api/inventory/reorder-list (5.4). */
export const reorderListQuerySchema = z.object({
  category_id: z.uuid().optional(),
  search: searchParam.optional(),
}).strict();
export type ReorderListQuery = z.infer<typeof reorderListQuerySchema>;

export interface ReorderLastPurchase {
  supplier_id: string;
  supplier_name: string;
  supplier_active: boolean;
  brand_id: string;
  brand_name: string;
  pack_variant_id: string;
  pack_uom_name: string;
  conversion_factor: string;
  pack_active: boolean;
  /** Rate per pack of that purchase; only with purchase.view. */
  rate?: string;
}

export interface ReorderRow {
  item_id: string;
  item_code: string;
  item_name: string;
  base_uom: string;
  category_name: string | null;
  store_stock: string;
  alert_qty: string | null;
  reorder_qty: string | null;
  max_qty: string | null;
  status: LevelStatus;
  suggested_qty: string | null;
  last_purchase: ReorderLastPurchase | null;
}

/** Mahir 6.9 (contract 2 D-4, D-9): a reorder row for the Purchase demand sheet, with what is on order and what to buy. */
export interface ReorderSheetRow extends ReorderRow { on_order: string; packs: string | null; buy_quantity: string | null }

/** GET /api/inventory/items/:id/cost-history (5.3): newest first, keyset paging (X-Next-Cursor). */
export const costHistoryQuerySchema = z.object({
  limit: limitParam.optional(),
  cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict();
export type CostHistoryQuery = z.infer<typeof costHistoryQuerySchema>;

export interface CostHistoryRow {
  id: string;
  source: 'START' | 'RECEIPT' | 'PURCHASE_RETURN';
  created_at: string;
  receipt_id: string | null;
  receipt_date: string | null;
  /** Mahir 6.1: `RT-000012` of a purchase return (4.3 D-11), else null. */
  return_number: string | null;
  supplier_name: string | null;
  stock_before: string | null;
  avg_before: string | null;
  quantity: string | null;
  line_value: string | null;
  avg_after: string;
  actor_name: string | null;
}
