/**
 * RCP-1 shapes: docs/engineering/rcp-1-prd-0-contract.md 8.2, copied byte for
 * byte (only `export` added). A shape change needs the Master (contract 14).
 */
import type { OrderType } from '../pos/order-types';

export type Qty = string;            // decimal string, up to 6 decimals
export type Money = string;          // 2 decimals
/** Mahir 5.3 (mahir-5.3-batch-recipe-contract.md 3): BATCH = the batch recipe of a WIP item. */
export type RecipeTargetKind = 'SIZE' | 'ADDON' | 'BATCH';
export type RecipeVersionStatus = 'PENDING' | 'ACTIVE' | 'REPLACED' | 'REJECTED' | 'WITHDRAWN';
export type RecipeState = 'MISSING' | 'DONE' | 'WAITING';          // WAITING = a change waits (may also be DONE)

export interface RecipeTarget {
  kind: RecipeTargetKind;
  id: string;                    // size id or add-on id (= menu_recipe.target_id); BATCH: the WIP item id
  item_id: string | null;        // SIZE: the menu item; ADDON: null
  item_name: string;             // SIZE: item name; ADDON: add-on group name
  item_name_ur: string | null;
  name: string;                  // size name ("Large") or add-on name ("Extra cheese"); BATCH: the item's base unit code
  name_ur: string | null;
  category_name: string | null;  // SIZE only
  department_id: string | null;  // SIZE only
  department_name: string | null;
  active: boolean;               // row and parent active
}

export interface RecipeListRow {
  target: RecipeTarget;
  recipe_id: string | null;
  /** Mahir 5.3: `output_quantity` of a batch version in force (in the unit `target.name`); null on menu rows. */
  active_version: { id: string; version_no: number; line_count: number; effective_from: string; uses_no_stock: boolean; output_quantity: Qty | null } | null;
  waiting_change: { id: string; version_no: number; proposed_by_name: string; proposed_at: string } | null;
  has_inactive_item: false;      // always false today (items cannot be switched off while in a recipe, 3.13); kept for the archive feature
  /** Mahir 5.2: the recipe's current group (null = none). */
  group: RecipeGroupRef | null;
}

/**
 * Mahir 5.2 recipe groups (docs/engineering/mahir-5.2-recipe-tools-contract.md 3.1):
 * a branch list, switched off instead of deleted; one optional group per recipe head.
 */
export interface RecipeGroup {
  id: string;
  name: string;
  active: boolean;
  /** Recipes whose current group it is. */
  recipe_count: number;
  created_at: string;
  updated_at: string;
}
export interface RecipeGroupRef { id: string; name: string; active: boolean }

export interface RecipeSummary {
  sizes: { total_active: number; missing: number; waiting: number };
  addons: { total_active: number; with_recipe: number; waiting: number };
  /** Mahir 5.3: WIP items of the branch and their batch recipes. */
  batches: { total_active: number; with_recipe: number; waiting: number };
}

export interface RecipeLine {
  line_no: number;
  item_id: string; item_code: string; item_name: string;
  item_type: 'RAW_MATERIAL' | 'WIP_SEMI_FINISHED' | 'FINISHED_SELLING_PRODUCT' | 'DIRECT_PURCHASE_SALE';
  base_uom: string;                         // "kg", "PCS"
  pack_variant_id: string | null;
  pack_label: string | null;                // "BOX of 10 PCS" (POS-1 / stock label rules)
  quantity: Qty;                            // as entered (in the pack or the base unit)
  conversion_factor: Qty;                   // stored with the version
  quantity_base: Qty;
  /** Mahir 5.1 (mahir-5.1-packing-order-type-contract.md 1.4): the order types the line is deducted for; null = all. */
  order_types: OrderType[] | null;
  /** Mahir 5.3: waste % of a batch recipe line ("2.00"); null on menu lines. */
  waste_pct: string | null;
  /** Mahir 5.3: "Stock se kam hoga" = quantity_base × (1 + waste % / 100), stored (menu lines: = quantity_base). */
  quantity_stock_base: Qty;
  // only with purchase.view (omitted otherwise):
  cost?: LineRate & { line_cost: Money | null };
}

/** Today's rate per base unit (PKQ-313: average, else default price; a batch item first its batch recipe); all null = no rate. */
export interface LineRate {
  /** 6 decimals: costs are counted with this one, so a preview equals the saved figure. */
  rate: Qty | null;
  /** The same in 2 decimals, for showing. */
  rate_per_base: Money | null;
  rate_source: 'AVERAGE' | 'DEFAULT' | 'BATCH_RECIPE' | null;
}

export interface RecipeVersion {
  id: string; recipe_id: string; version_no: number; status: RecipeVersionStatus;
  base_version_id: string | null; base_version_no: number | null;
  change_note: string | null;
  proposed_by: { id: string; name: string; role: string }; proposed_at: string;
  needs_approval: boolean;
  decided_by: { id: string; name: string; role: string } | null; decided_at: string | null; decision_note: string | null;
  effective_from: string | null; effective_to: string | null;
  uses_no_stock: boolean;                   // line_count = 0
  lines: RecipeLine[];
  cost_total?: { known: Money; lines_without_price: number };   // purchase.view only
  /** Mahir 5.3: the batch header (null on menu versions). */
  batch: BatchHeader | null;
  /** Mahir 5.3, purchase.view only: total and unit cost; null when a line has no rate. */
  batch_cost?: { total: Money | null; unit_cost: Money | null };
}

/** Mahir 5.3: output per batch (in the item's base unit), extra cost per batch, instructions. */
export interface BatchHeader {
  output_quantity: Qty;
  output_uom: string;
  extra_cost: Money;
  instructions: string | null;
}

export interface RecipeDetail {
  target: RecipeTarget;
  recipe_id: string | null;
  active: RecipeVersion | null;
  waiting: RecipeVersion | null;
  /** What a save by THIS caller would do now (5.3); null when he may not save. */
  save_mode: 'DIRECT' | 'NEEDS_APPROVAL' | null;
  /** The caller may approve / reject the waiting change (Owner, not his own). */
  can_decide: boolean;
  /** The caller proposed the waiting change. */
  can_withdraw: boolean;
  server_time: string;
  /** Mahir 5.2: the recipe's current group (null = none); set without a version or approval. */
  group: RecipeGroupRef | null;
}

export interface RecipeVersionSummary {
  id: string; version_no: number; status: RecipeVersionStatus; line_count: number; change_note: string | null;
  proposed_by_name: string; proposed_role: string; proposed_at: string;
  decided_by_name: string | null; decided_at: string | null; effective_from: string | null; effective_to: string | null;
}

export interface RecipeLineDiff {
  item_id: string; item_name: string; base_uom: string;
  before_base: Qty | null;     // null = added
  after_base: Qty | null;      // null = removed
  before_label: string | null; // "0.15 kg" / "1 BOX of 10 PCS"
  after_label: string | null;
  /** Mahir 5.1: the line's order types before / after (null = all); read defensively — absent on older servers. */
  before_order_types?: OrderType[] | null;
  after_order_types?: OrderType[] | null;
  /** Mahir 5.3: the line's waste % before / after (null on menu lines). */
  before_waste_pct: string | null;
  after_waste_pct: string | null;
}

export interface RecipeReview {          // GET /api/inventory/recipe-versions/:id
  target: RecipeTarget;
  version: RecipeVersion;
  base: RecipeVersion | null;     // the version it was based on (null for a first version)
  in_force: RecipeVersion | null; // the version in force now (normally = base)
  diff: RecipeLineDiff[];         // version vs base, items in name order
  can_decide: boolean; can_withdraw: boolean;
  server_time: string;
}

export interface RecipeChangeRow {       // approval queue
  version_id: string; target: RecipeTarget; version_no: number; base_version_no: number | null;
  change_note: string | null; proposed_by_name: string; proposed_role: string; proposed_at: string;
  lines_added: number; lines_removed: number; lines_changed: number;
  status: RecipeVersionStatus;    // PENDING in the default view
  // Master-agreed addition (2026-12-13, backend / frontend build): the deciding Owner and his note,
  // filled only for an APPROVED (ACTIVE / REPLACED) or REJECTED change; null for PENDING and WITHDRAWN.
  // The note is plain text under the same rules as decision_note (8.1).
  decided_by_name: string | null;
  decision_note: string | null;
  /** Mahir 5.3: the batch output, extra cost or instructions changed. */
  header_changed: boolean;
}

export interface RecipeSaveBody {
  base_version_id: string | null;   // the version the editor started from
  lines: { item_id: string; pack_variant_id: string | null; quantity: Qty; order_types?: OrderType[] | null }[];   // 0..40, distinct item_id; order_types null = all (Mahir 5.1)
  uses_no_stock?: boolean;          // required true when lines is empty
  change_note?: string;             // required when base_version_id is not null (3 … 300)
}
/** Mahir 5.3 `PUT /api/inventory/batch-recipes/:itemId` (1 … 40 lines; no order types, no "uses no stock"). */
export interface BatchRecipeSaveBody {
  base_version_id: string | null;
  lines: { item_id: string; pack_variant_id: string | null; quantity: Qty; waste_pct?: string }[];
  output_quantity: Qty;
  extra_cost?: Money;               // default "0"
  instructions?: string | null;     // 1 … 2000, "\n" allowed
  change_note?: string;
}
export interface RecipeSaveResult { outcome: 'ACTIVE' | 'PENDING'; version: RecipeVersion; recipe: RecipeDetail }

export interface DecisionBody { decision: 'APPROVE' | 'REJECT'; note?: string }   // note 1 … 300

/**
 * POS-6 "Sold without recipe" (docs/engineering/pos-6-contract.md 7.1, R-89):
 * `GET /api/inventory/sales-without-recipe`, shapes copied from the contract.
 */
export interface SoldWithoutRecipeRow {
  kind: 'NO_RECIPE' | 'NO_LOCATION';
  target_kind: 'SIZE' | 'ADDON';              // NO_LOCATION rows are by size
  target_id: string; item_name: string; size_name: string; department_name: string | null;   // names from pos_menu_recipe_target (current)
  lines: number; quantity: number;            // Ready lines and units in the range (reversed consumptions excluded)
  first_at: string; last_at: string;
  has_recipe_now: boolean;                     // an ACTIVE version exists now
}
export interface SoldWithoutRecipe { from: string; to: string; rows: SoldWithoutRecipeRow[]; total_lines: number }
