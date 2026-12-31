import type { ShelfLifeUnit } from './shelf-life';

/**
 * Mirrors backend/src/inventory/domain/item.ts and the API contract in
 * backend/README.md. `base_uom` is resolved through the UOM Master
 * (S-02, merged to main) on the backend; on this contract it is still a
 * string field. Do not add fields the backend does not accept.
 */
export const PRIMARY_ITEM_TYPES = [
  'RAW_MATERIAL',
  'WIP_SEMI_FINISHED',
  'FINISHED_SELLING_PRODUCT',
  'DIRECT_PURCHASE_SALE',
] as const;

export type PrimaryItemType = (typeof PRIMARY_ITEM_TYPES)[number];

export const PRIMARY_ITEM_TYPE_LABELS: Record<PrimaryItemType, string> = {
  RAW_MATERIAL: 'Raw material',
  WIP_SEMI_FINISHED: 'WIP / semi-finished',
  FINISHED_SELLING_PRODUCT: 'Finished selling product',
  DIRECT_PURCHASE_SALE: 'Direct purchase & sale',
};

/** The approved non-branded sentinel value (ADR-0003). */
export const GENERIC_BRAND = 'Generic / No Brand';

export interface ItemInput {
  item_name: string;
  primary_item_type: PrimaryItemType;
  base_uom: string;
  brand: string;
  /**
   * ADR-0019 D-01 "Needs approval before sending to a kitchen" (default No).
   * Sent only by a user with item.edit; left out otherwise.
   */
  needs_kitchen_approval?: boolean;
  /**
   * Owner PKQ-78 / O-2: the item's optional Urdu name, shown next to the
   * English name. Trimmed, 1–120 characters, POS text rules;
   * null clears it. Sent only when it changes; absent from older servers.
   */
  name_ur?: string | null;
  /**
   * Mahir 4.1 (docs/engineering/mahir-4.1-prices-levels-contract.md 5.2):
   * optional category, levels in the base unit and the default price
   * (Rs per base unit; only for `item.cost.view`). Sent only when they change,
   * so a server before 4.1 never sees them.
   */
  category_id?: string | null;
  alert_qty?: string | null;
  reorder_qty?: string | null;
  max_qty?: string | null;
  default_price?: string | null;
  /**
   * Mahir 5.6 (mahir-5.6-expiry-label-contract.md 4): shelf life, both keys together
   * (null + null removes it). Needs item.edit; sent only when it changes.
   */
  shelf_life_value?: number | null;
  shelf_life_unit?: ShelfLifeUnit | null;
  /**
   * Mahir 6.9 (mahir-6.9-low-stock-demand-sheet-contract.md 5): levels per kitchen, only when changing an item and only the
   * kitchens that change; all three keys, null = none. Needs item.edit and stock.view.
   */
  kitchen_levels?: KitchenLevelInput[];
}

/** Mahir 6.9: the levels of one kitchen (base unit). */
export interface KitchenLevelInput {
  location_id: string;
  alert_qty: string | null;
  reorder_qty: string | null;
  max_qty: string | null;
}

/** Mahir 6.9: one active kitchen in the item answer (`?kitchen_levels=true`, stock.view). */
export interface ItemKitchenLevel extends KitchenLevelInput {
  location_name: string;
  /** Null = the item never had an entry at this kitchen. */
  stock: string | null;
  status: ItemStockStatus;
  suggested_qty: string | null;
}

/** ADR-0019 D-01: on-screen label and the owner's Urdu wording (help text). */
export const KITCHEN_APPROVAL_LABEL = 'Needs approval before sending to a kitchen';
export const KITCHEN_APPROVAL_HELP_URDU = 'Kitchen ko bhejne ke liye manzoori chahiye';

/** RCP-1 12.7 (owner PKQ-72, 2026-12-13): shown when the tick is set on a WIP / semi-finished item. */
export const WIP_APPROVAL_WARNING_URDU =
  'Tayyar cheez par yeh nishaan na lagayen — Upper Kitchen is ka batch nahi likh sake ga (sirf Owner / Manager).';
export const WIP_APPROVAL_WARNING =
  'Do not mark prepared items — the Upper Kitchen could no longer record their batches; only an Owner / Manager could.';

export interface Item extends ItemInput {
  id: string;
  item_code: string;
  branch_id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
  /** Mahir 4.1: absent from older servers. */
  category_name?: string | null;
  /** Mahir 4.1: only with `?levels=true` (stock.view). */
  levels?: ItemLevels;
  /** Mahir 6.9: only with `?kitchen_levels=true` (stock.view); the kitchens this user may see. */
  kitchen_levels?: ItemKitchenLevel[];
}

// --- Mahir 4.1: prices, average cost and stock levels (contract 5.2–5.3) ---

/** D-6: OUT (≤ 0) > LOW (< alert) > REORDER (≤ reorder) > OK; NO_LEVELS when no level is set. */
export const ITEM_STOCK_STATUSES = ['OUT', 'LOW', 'REORDER', 'OK', 'NO_LEVELS'] as const;
export type ItemStockStatus = (typeof ITEM_STOCK_STATUSES)[number];

export const ITEM_STOCK_STATUS_LABELS: Record<ItemStockStatus, string> = {
  OUT: 'Out',
  LOW: 'Low',
  REORDER: 'Reorder',
  OK: 'OK',
  NO_LEVELS: 'No level',
};

/** The statuses the Reorder list shows (D-7). */
export const NEEDS_REORDER: readonly ItemStockStatus[] = ['OUT', 'LOW', 'REORDER'];

/**
 * `levels` of an item (contract 5.2). Quantities in the base unit; rates and
 * costs per base unit. Rate keys only for `purchase.view`; cost keys only for
 * `item.cost.view` — absent otherwise (not null).
 */
export interface ItemLevels {
  /** Stores and their freezers; the status is of this figure (PKQ-314). */
  store_stock: string;
  /** Kitchens and their freezers. */
  kitchen_stock: string;
  /** Sent, not yet received. */
  in_transit: string;
  /** The three above together: what Stock value counts. */
  branch_stock: string;
  status: ItemStockStatus;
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

/** `X-Item-Value-Summary` (levels=true, item.cost.view): over the filtered branch items (D-13). */
export interface ItemValueSummary {
  total_stock_value: string;
  items_without_price: number;
}

/** One row of `GET /items/:id/cost-history` (contract 5.3), newest first. */
export interface ItemCostHistoryEntry {
  id: string;
  source: 'START' | 'RECEIPT' | 'PURCHASE_RETURN';
  created_at: string;
  receipt_id: string | null;
  receipt_date: string | null;
  /** Mahir 6.1: the number of a purchase return; absent from an older server. */
  return_number?: string | null;
  supplier_name: string | null;
  stock_before: string | null;
  avg_before: string | null;
  quantity: string | null;
  line_value: string | null;
  avg_after: string;
  actor_name: string | null;
}

