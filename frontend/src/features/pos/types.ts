import type { OrderType } from './order-types';
import type { SellTiming } from './timing';

/**
 * POS-1 shapes — docs/engineering/pos-1-contract.md section 5.2 verbatim
 * (plus the selling menu of 5.3 and the request bodies of 5.4–5.6). The
 * POS selling screen of POS-2 reuses this file.
 */
export type Money = string; // "1250.00"
export type Kind = 'ITEM' | 'DEAL';

export interface SetupRow {
  // pos_counter, pos_table
  id: string; name: string; sort_order: number; active: boolean; created_at: string; updated_at: string;
}
/** Mahir 1.5 (contract 5.1, D-3): a ready note of POS setup — note text (what the kitchen reads) and an optional Urdu text. */
export interface ReadyNoteRow extends SetupRow {
  name_ur: string | null;
}
/** Mahir 1.5 (5.1): an active ready note as the Counter gets it (`GET /api/pos/start`). */
export interface ReadyNote { id: string; name: string; name_ur: string | null }
export interface DepartmentRow extends SetupRow {
  active_item_count: number; // active ITEM items in it
  /** RCP-1 (rcp-1-prd-0-contract 6.2, 8.2, 8.6): the KITCHEN stock location of the department; null = not linked. */
  stock_location_id: string | null;
}
/**
 * Mahir 3.1 (mahir-3.1-variants-categories-contract.md D-1, D-5): a size variant of POS setup (Small, Medium, Large …);
 * `items_using` = active items with an active size linked to it. Never deleted.
 */
export interface VariantRow extends ReadyNoteRow {
  letter: string | null;
  items_using: number;
}
/** Mahir 9.2 (mahir-9.2-halls-bookings-contract.md 7): a hall, a table with its hall and seats, a waiter with his active halls. */
export interface HallRow extends SetupRow { active_table_count: number }
export interface TableRow extends SetupRow { hall_id: string | null; hall_name: string | null; seats: number | null }
export interface WaiterRow extends SetupRow { halls: { id: string; name: string }[] }
/** H-3: tables "<prefix> <from>" … "<prefix> <to>"; H-4: hall and / or seats of the chosen tables (null clears). */
export interface TableBulkAdd { prefix: string; from: number; to: number; hall_id?: string; seats?: number }
export interface TableBulkChange { ids: string[]; hall_id?: string | null; seats?: number | null }
/** Mahir 3.1 (D-6): the 10 fixed category colour keys; the frontend maps each to a theme colour (category-colors.tsx). */
export const CATEGORY_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink', 'grey'] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];
export interface CategoryRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  /** Mahir 3.1 (D-6): one of the 10 colour keys, or null (today's look). */
  color: CategoryColor | null;
  /** Mahir 3.4 (D-4): the category's own selling days and hours, or null (sold all the time); absent from an older server. */
  timing?: SellTiming | null;
  active_item_count: number; // active items and deals in it
  created_at: string; updated_at: string;
}
export type NotSellableReason = 'INACTIVE' | 'NOT_AVAILABLE' | 'CATEGORY_INACTIVE' | 'DEPARTMENT_INACTIVE' | 'DEAL_PART_UNAVAILABLE';
export interface MenuItemRow {
  // list row (items and deals)
  id: string; code: string | null; name: string; name_ur: string | null; kind: Kind;
  category_id: string; category_name: string;
  department_id: string | null; department_name: string | null; // null for a deal
  sort_order: number; active: boolean; available: boolean;
  size_count: number; // active sizes
  price_from: Money; price_to: Money; // over active sizes (a deal: both its price)
  addon_group_count: number; // active links (0 for a deal)
  sellable: boolean; // offered in GET /api/pos/menu now (rules 5.3)
  not_sellable_reason: NotSellableReason | null; // first that applies, in the order of the type
  updated_at: string;
}
export interface MenuSize {
  id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean;
  /** Mahir 3.1 (D-3): the variant the size was made from (its name was copied once), or null. */
  variant_id: string | null;
  used_in_deals: number; // active options of active parts of active deals using this size
}
export interface ItemAddonGroupLink { addon_group_id: string; name: string; name_ur: string | null; sort_order: number; group_active: boolean }
export interface DealOption {
  id: string; size_id: string; item_id: string; item_name: string; size_name: string; price: Money; // the size's own price, for information
  /** Mahir 3.2 (D-3): added per unit when this option is chosen ("0.00": none; a FIXED part: always "0.00"). */
  extra_price: Money;
  sort_order: number;
  offered: boolean; // size and item active and available, item's department active
}
export interface DealPart {
  id: string; label: string; label_ur: string | null; quantity: number; kind: 'FIXED' | 'CHOICE'; sort_order: number;
  options: DealOption[]; // active options only
}
export interface MenuItem extends Omit<MenuItemRow, 'size_count' | 'price_from' | 'price_to' | 'addon_group_count'> {
  category_active: boolean; department_active: boolean | null;
  sizes: MenuSize[]; // all sizes, active first, then sort_order, name
  addon_groups: ItemAddonGroupLink[]; // active links only, in order ([] for a deal)
  deal_parts: DealPart[] | null; // active parts in order; null for an ITEM
  /** Mahir 3.4 (D-4): the item's / deal's OWN timing (not its category's), or null; absent from an older server. */
  timing?: SellTiming | null;
  /** The item's own preparation time in minutes (item-preparation-time-contract.md 4); null = the general kitchen limit; absent from an older server. */
  prep_minutes?: number | null;
  created_at: string;
}
export interface AddonRow { id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean }
export interface AddonGroupRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  /** Mahir 3.3 (D-1): at least this many of the group's add-ons per line (0 … 9; 1 or more = "lazmi", must choose). */
  min_select: number;
  /** Mahir 3.3 (D-1): at most this many per line (1 … 20), null = no limit. */
  max_select: number | null;
  item_count: number; // active links
  /** Mahir 3.3 (D-2): the items that offer the group (active links). */
  item_ids: string[];
  addons: AddonRow[]; // all add-ons of the group, active first
  created_at: string; updated_at: string;
}
export interface PriceRow {
  // the price grid (5.6)
  target: PriceTarget; id: string;
  parent_id: string; parent_name: string; parent_name_ur: string | null; // item / deal, or add-on group (DEAL_OPTION: the deal)
  item_kind: Kind | null; // SIZE only
  category_name: string | null; // SIZE only
  name: string; name_ur: string | null; // size or add-on (DEAL_OPTION: "<part>: <item> <size>")
  price: Money;
  active: boolean; // the row itself
  parent_active: boolean;
  last_changed_at: string | null; last_changed_by_name: string | null; // newest history row; both null without menu.price (O-4)
}
export interface PriceHistoryRow {
  id: string; target: PriceTarget; target_id: string; parent_name: string; name: string;
  old_price: Money | null; // null = first price (record created)
  new_price: Money; source: 'SCREEN' | 'IMPORT';
  changed_by: string; changed_by_name: string | null; changed_at: string;
}

// Mahir 3.5 (docs/engineering/mahir-3.5-menu-changes-undo-contract.md D-3, D-4, D-11): menu changes and undo.
export const MENU_CHANGE_TYPES = ['CATEGORY', 'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'VARIANT', 'DEPARTMENT', 'PRICE', 'BULK', 'PRICE_GROUP'] as const;
export type MenuChangeType = (typeof MENU_CHANGE_TYPES)[number];
export type MenuChangeSource = 'AUDIT' | 'PRICE';
export type MenuUndoState = 'AVAILABLE' | 'NOT_UNDOABLE' | 'UNDONE' | 'CHANGED_SINCE' | 'FORBIDDEN';
export interface MenuFieldChange { field: string; old: unknown; new: unknown; old_label: string | null; new_label: string | null }
export interface MenuChangeRow {
  source: MenuChangeSource;
  id: string;
  changed_at: string; changed_by: string; changed_by_name: string | null; changed_by_role: string;
  entity_type:
    | 'CATEGORY' | 'ITEM' | 'SIZE' | 'ADDON_GROUP' | 'ADDON' | 'VARIANT' | 'DEPARTMENT' | 'SIZE_LINK' | 'CATEGORY_ORDER' | 'BULK_EDIT' | 'IMPORT' | 'PRICE'
    | 'PRICE_GROUP';
  action: 'CREATE' | 'UPDATE' | 'IMPORT';
  entity_id: string | null;
  /** GROUP_PRICE (Mahir 3.6b): a price group's price of a size; its old / new price may be null (empty). */
  price_target: PriceTarget | 'GROUP_PRICE' | null;
  parent_name: string | null;
  name: string | null;
  changes: MenuFieldChange[];
  count: number | null;
  undo_of: string | null;
  undone_by: string | null;
  undo_state: MenuUndoState;
}
// --- Mahir 3.6a: bulk edit and menu check (mahir-3.6a-bulk-edit-menu-check-contract.md B-1 – B-5, C-1) ---
export interface BulkSize { id: string; name: string; name_ur: string | null; price: Money; active: boolean }
export interface BulkItem {
  id: string; kind: Kind; code: string | null; name: string; name_ur: string | null;
  category_id: string; category_name: string; department_id: string | null; department_name: string | null; active: boolean;
  /** The item's own preparation time; null = the general kitchen limit (always on a deal). */
  prep_minutes?: number | null;
  sizes: BulkSize[];
}
export interface BulkGrid { rows: BulkItem[]; truncated: boolean }
// --- Mahir 3.6b: selling price groups (mahir-3.6b-price-groups-contract.md 3) ---
export interface PriceGroup {
  id: string; name: string; name_ur: string | null; order_types: OrderType[]; active: boolean; sort_order: number;
  price_count: number; created_at: string; updated_at: string;
}
export interface PriceGroupInput { name: string; name_ur?: string | null; order_types: OrderType[]; active?: boolean; sort_order?: number }
export type PriceGroupPatch = Partial<PriceGroupInput>;
export interface PriceGroupGridSize extends BulkSize { group_prices: Record<string, Money> }
export interface PriceGroupGridItem extends Omit<BulkItem, 'sizes'> { sizes: PriceGroupGridSize[] }
/** Mahir 3.6c (PKQ-135): an add-on of the grid with its normal price and its group prices by group id. */
export interface PriceGroupGridAddon { id: string; name: string; name_ur: string | null; price: Money; active: boolean; group_prices: Record<string, Money> }
export interface PriceGroupGridAddonGroup { id: string; name: string; name_ur: string | null; active: boolean; addons: PriceGroupGridAddon[] }
export interface PriceGroupGrid {
  groups: PriceGroup[]; rows: PriceGroupGridItem[]; truncated: boolean;
  /** Mahir 3.6c: every add-on group with its add-ons (not narrowed by the item filters). */
  addon_groups: PriceGroupGridAddonGroup[];
}
/** What a group price is the price of: a size, or (Mahir 3.6c) an add-on. */
export type PriceGroupTarget = { group_id: string; size_id: string; addon_id?: undefined } | { group_id: string; addon_id: string; size_id?: undefined };
export type PriceGroupPriceChange = PriceGroupTarget & { price: Money | null; expected_price: Money | null };
export interface PriceGroupPricesResult {
  menu_version: string;
  changed: (PriceGroupTarget & { old_price: Money | null; new_price: Money | null })[];
  unchanged: PriceGroupTarget[];
}
export type BulkItemField = 'code' | 'name' | 'name_ur' | 'category_id' | 'department_id' | 'active';
export type BulkSizeField = 'price' | 'active' | 'name' | 'name_ur';
export type BulkCell =
  | { target: 'ITEM'; id: string; field: 'prep_minutes'; expected: number | null; value: number | null }
  | { target: 'ITEM'; id: string; field: BulkItemField; expected: string | boolean | null; value: string | boolean | null }
  | { target: 'SIZE'; id: string; field: BulkSizeField; expected: string | boolean | null; value: string | boolean | null };
export type BulkTool = 'GRID' | 'PRICE_CHANGE' | 'TIDY_SPACES' | 'FILL_CODES';
export interface BulkSummary { prices: number; names: number; urdu_names: number; codes: number; categories: number; departments: number; on_off: number; prep_times: number }
export interface BulkSaveResult { menu_version: string; changed: number; summary: BulkSummary }
export interface BulkChangedRow {
  target: 'ITEM' | 'SIZE'; id: string; field: string; expected: unknown; current: unknown; item_id: string; item_name: string; size_name: string | null;
}
export interface MenuCheckItem { id: string; kind: Kind; name: string }
export interface MenuCheckSpaces {
  target: 'ITEM' | 'SIZE'; id: string; item_id: string; item_name: string; field: 'name' | 'name_ur'; value: string; tidy: string;
}
export interface MenuCheck {
  missing_code: MenuCheckItem[]; missing_code_total: number;
  missing_urdu: MenuCheckItem[]; missing_urdu_total: number;
  same_urdu_name: { name_ur: string; items: MenuCheckItem[] }[];
  extra_spaces: MenuCheckSpaces[];
}
/** Mahir 3.6a (C-4, PKQ-134): one item / deal without a code and the code "Code bharo" gives it (computed by the server). */
export interface CodeFill { id: string; kind: Kind; name: string; category_id: string; category_name: string; code: string }
export interface CodeFillPreview { rows: CodeFill[]; total: number; truncated: boolean }

export interface MenuUndoResult { menu_version: string; already_undone: boolean; undo: MenuChangeRow; undone: MenuChangeRow }

// ---------------------------------------------------------------------------
// The selling menu (5.3): GET /api/pos/menu.
// ---------------------------------------------------------------------------
export interface SellingSize {
  id: string; name: string; name_ur: string | null; price: Money;
  /** Mahir 3.6b (S-1): the active price groups' prices of this size by order type (absent = none; empty group price = absent). */
  group_prices?: Partial<Record<OrderType, Money>>;
  /** Mahir 3.6b (S-4): set by `priceMenu` only (never sent by the server): the group whose price `price` is now. */
  priced_by?: string;
}
/** Mahir 3.6b (S-1): an active price group of the selling menu. */
export interface SellingPriceGroup { id: string; name: string; name_ur: string | null; order_types: OrderType[] }
export interface SellingDealOption {
  size_id: string; item_id: string; item_name: string; item_name_ur: string | null;
  size_name: string; size_name_ur: string | null; department_id: string; addon_group_ids: string[];
  /** Mahir 3.2 (D-3, D-5): per unit, "0.00" when none (absent from a menu cached before 3.2 = none). */
  extra_price?: Money;
}
export interface SellingDealPart {
  id: string; label: string; label_ur: string | null; quantity: number; kind: 'FIXED' | 'CHOICE';
  options: SellingDealOption[];
}
export interface SellingItem {
  id: string; code: string | null; kind: Kind; name: string; name_ur: string | null;
  department_id: string | null;
  sizes: SellingSize[];
  addon_group_ids: string[];
  deal_parts: SellingDealPart[] | null;
  /** Mahir 3.4 (D-5): the timing that applies (own, else its category's), or null = always; absent from a menu cached before 3.4. */
  timing?: SellTiming | null;
}
export interface SellingCategory {
  id: string; name: string; name_ur: string | null;
  /** Mahir 3.1 (D-6): the category colour key (absent from a menu cached before 3.1). */
  color?: CategoryColor | null;
  items: SellingItem[];
}
export interface SellingAddon {
  id: string; name: string; name_ur: string | null; price: Money;
  /** Mahir 3.6c (PKQ-135): the active price groups' prices of this add-on by order type (absent = none), as on a size. */
  group_prices?: Partial<Record<OrderType, Money>>;
  /** Mahir 3.6c: set by `priceMenu` only (never sent by the server): the group whose price `price` is now. */
  priced_by?: string;
}
export interface SellingAddonGroup {
  id: string; name: string; name_ur: string | null; addons: SellingAddon[];
  /** Mahir 3.3 (D-3): the group's rule per line (absent from a menu cached before 3.3 = 0 / no limit). */
  min_select?: number;
  max_select?: number | null;
}
export interface SellingMenu {
  menu_version: string;
  departments: { id: string; name: string }[];
  categories: SellingCategory[];
  addon_groups: SellingAddonGroup[];
  /** Mahir 3.6b (S-1): the branch's active price groups (absent when none). */
  price_groups?: SellingPriceGroup[];
}

// ---------------------------------------------------------------------------
// Request bodies (5.4–5.6).
// ---------------------------------------------------------------------------
/** Mahir 1.5 (5.1): `name_ur` only for ready notes (the server refuses it for the other kinds). */
/** Mahir 1.5 / 3.1: `name_ur` for ready notes and variants; `letter` for variants only. */
/** Mahir 9.2: `hall_id` and `seats` on tables, `hall_ids` (the full list) on waiters. */
export interface SetupInput { name: string; name_ur?: string | null; letter?: string | null; sort_order?: number; hall_id?: string | null; seats?: number | null }
export interface SetupPatch { name?: string; name_ur?: string | null; letter?: string | null; sort_order?: number; active?: boolean; hall_id?: string | null; seats?: number | null; hall_ids?: string[] }
/** RCP-1 8.6: `PATCH /api/pos/departments/:id` also takes the stock location (or null to clear it). */
export interface DepartmentPatch extends SetupPatch { stock_location_id?: string | null }
/** Mahir 3.4 (D-4): `timing` absent = unchanged, null = removed. */
export interface CategoryInput { name: string; name_ur?: string | null; sort_order?: number; color?: CategoryColor | null; timing?: SellTiming | null }
export interface CategoryPatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean; color?: CategoryColor | null; timing?: SellTiming | null }
/** Mahir 3.1 (D-7): `PUT /api/pos/menu/categories/order`, 1 … 500 rows, each id once. */
export interface CategoryOrderInput { categories: { id: string; sort_order: number }[] }

/** Mahir 3.1 (D-3): `variant_id` = the active variant the size was made from (names copied), null / absent = a free name. */
export interface SizeInput { name: string; name_ur?: string | null; price: Money; sort_order?: number; variant_id?: string | null }
export interface CreateItem {
  kind: 'ITEM'; code?: string | null; name: string; name_ur?: string | null;
  category_id: string; department_id: string; sort_order?: number;
  // exactly one of:
  sizes?: SizeInput[]; // 1 … 20, names unique (ignoring case)
  price?: Money; // → one size "Regular"
  addon_group_ids?: string[]; // 0 … 20, active groups
  timing?: SellTiming | null; // Mahir 3.4 (D-4)
  prep_minutes?: number | null; // 1 … 240; null / absent = the general kitchen limit
}
export interface DealPartInput {
  id?: string; // PUT only: an existing active part of this deal (kept, edited); absent = new part
  label: string; label_ur?: string | null; quantity: number; kind: 'FIXED' | 'CHOICE';
  /** FIXED exactly 1; CHOICE 2 … 30; each size once; sizes of ITEM items, active, item active. Mahir 3.2 (D-3): extra 0 … 999999, above 0 on CHOICE only. */
  options: DealOptionInput[];
}
export interface DealOptionInput { size_id: string; extra_price: Money }
export interface CreateDeal {
  kind: 'DEAL'; code?: string | null; name: string; name_ur?: string | null;
  category_id: string; sort_order?: number;
  price: Money; // → its one size "Regular"
  parts: DealPartInput[]; // 1 … 20
  timing?: SellTiming | null; // Mahir 3.4 (D-4)
}
export interface ItemPatch {
  code?: string | null; name?: string; name_ur?: string | null; category_id?: string;
  department_id?: string; sort_order?: number; active?: boolean;
  /** Mahir 3.4 (D-4): absent = unchanged, null = removed. */
  timing?: SellTiming | null;
  /** Absent = unchanged, null = removed; never on a deal. */
  prep_minutes?: number | null;
}
export interface SizePatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean; variant_id?: string | null }

export interface AddonInput { name: string; name_ur?: string | null; price: Money; sort_order?: number }
export interface AddonGroupInput {
  name: string; name_ur?: string | null; sort_order?: number; addons?: AddonInput[];
  /** Mahir 3.3 (D-1): 0 … 9 and 1 … 20 or null (no limit). */
  min_select?: number; max_select?: number | null;
}
export interface AddonGroupPatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean; min_select?: number; max_select?: number | null }
/** Mahir 3.3 (D-2): `PUT /api/pos/menu/addon-groups/:id/studio`, the rule and exactly the ITEMs that offer the group. */
export interface AddonGroupStudioInput { min_select: number; max_select: number | null; item_ids: string[] }
export interface AddonPatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean }

/** Mahir 3.2 (D-3): DEAL_OPTION = a deal choice option's extra amount. */
export type PriceTarget = 'SIZE' | 'ADDON' | 'DEAL_OPTION';
export interface PriceChange { target: PriceTarget; id: string; price: Money; expected_price: Money }
export interface PriceChangeResult {
  menu_version: string;
  changed: { target: PriceTarget; id: string; old_price: Money; new_price: Money }[];
  unchanged: { target: PriceTarget; id: string }[];
  rows: PriceRow[];
}
/** Extra fields of `409 PRICE_CHANGED`. */
export interface PriceChangedTarget { target: PriceTarget; id: string; current_price: Money }

// ---------------------------------------------------------------------------
// POS-2 shapes — docs/engineering/pos-2-contract.md 6.2 – 6.8 verbatim (the
// KDS shapes live in features/kitchen-screen/types.ts).
// ---------------------------------------------------------------------------
// Mahir 1.3 (contract 4): the one list of order types lives in the leaf order-types.ts.
export type { OrderType } from './order-types';
export type KitchenStatus = 'IN_KITCHEN' | 'READY' | 'DONE';
export type LineStatus = 'NEW' | 'READY' | 'CANCELLED'; // CANCELLED only from POS-5
export type TicketStatus = 'NEW' | 'READY' | 'CANCELLED'; // CANCELLED only from POS-5 (every line cancelled)

export interface BusinessDay {
  id: string; business_date: string; // "2026-12-13" (Asia/Karachi date at start)
  status: 'OPEN' | 'CLOSED'; last_token: number;
  opened_by_name: string; opened_at: string; closed_by_name: string | null; closed_at: string | null;
  order_count: number; open_order_count: number; // open = not DONE
  /** POS-4 (6.10): what a Manager / Owner carried over at the close (PKQ-43); absent / null otherwise. */
  riders_carried?: RidersCarried | null;
  /** POS-5 (pos-5-contract 6.10): the caller holds `pos.report.view`. */
  report_available: boolean;
}

/** The POS board row = the POS_ORDER live fields (strict schema; nothing else). */
export interface PosOrderRow {
  id: string; order_number: number; business_day_id: string; token_no: number | null; order_type: OrderType;
  table_name: string | null; customer_name: string | null; counter_name: string;
  kitchen_status: KitchenStatus; tickets_total: number; tickets_ready: number; // "n of m ready"
  /** The items after cancellations; before discount, tax and delivery charge. */
  items_total: Money;
  /** The bill's total when paid, the rider's amount while OUT unpaid, else what the bill would be now (= figures.bill_total). */
  grand_total: Money;
  created_at: string; ready_at: string | null; done_at: string | null;
  live_version: string;
  /** POS-3 (pos-3-contract 6.2, 11): the payment state of the live row. */
  payment_state: PaymentState;
  /** POS-4 (pos-4-contract 6.2, 11.1): the hand-over's rider (OUT or SETTLED), or null. */
  rider_id: string | null;
  /** POS-5 (pos-5-contract 6.2, 10.1): the PENDING approval request's kind, or null. */
  pending_approval: ApprovalKind | null;
  /** Mahir 1.3 (contract 6.1, 6.4): the Reference / Token / Car no. (fixed at send), and the saved customer (credit-only pay of Market Delivery, 7.3). */
  order_reference: string | null;
  customer_id: string | null;
  /** Mahir 1.4 (contract 5.4): the dine-in order's waiter and covers (null on other types). `waiter_name` is null with `names_omitted`. */
  waiter_id: string | null;
  waiter_name: string | null;
  covers: number | null;
  /** Mahir 1.11 (contract 5, D-10): the planned rider ("Rider tay") of a delivery-like order, or null (absent from an older server). */
  planned_rider_id?: string | null;
  /** UI Counter 7: since when the order waits in Due orders (its amount is fixed meanwhile), else null. */
  in_due_since?: string | null;
}

/**
 * Mahir 2.3 (mahir-2-order-lists-contract.md 4): a `GET /api/pos/orders?view=full` row: the board row plus the
 * Done-orders columns (`rider_name` null without pos.rider.view; `due` "0.00" once paid, cancelled or written off).
 */
export interface PosOrderListRow extends PosOrderRow {
  pos_table_id: string | null;
  placed_by: string; placed_by_name: string;
  bill_id: string | null; bill_number: number | null; paid_at: string | null; shift_id: string | null;
  /** Mahir 11.3: the bill's number as printed; `due` when it is paid digitally (two rates, else null). */
  bill_label?: string | null; digital_total?: Money | null;
  received_by: string | null; received_by_name: string | null;
  payment_methods: string[];
  rider_name: string | null;
  delivery_area_id: string | null; area_name: string | null; area_name_ur: string | null;
  subtotal: Money; cancelled_total: Money; discount_total: Money; tax_amount: Money; delivery_charge: Money;
  paid: Money; due: Money;
}
/** UI Counter 5 (ui-counter-5-delivery-table-contract.md 3): where a delivery order stands; the delivery steps overlap. */
export type KitchenStep = 'PROCESSING' | 'PARTIAL' | 'ITEM_UPDATE' | 'READY' | 'SERVED';
export type DeliveryStep =
  | 'AWAITING_RIDER' | 'RIDER_ASSIGNED' | 'NOT_HANDED_OVER' | 'HANDED_OVER' | 'NOT_DELIVERED' | 'DELIVERED' | 'NOT_ENTERED' | 'ENTERED' | 'PAID';
/** `GET /api/pos/orders?view=delivery` (rider fields null without pos.rider.view, phone and address without customer.view). */
export interface DeliveryListRow extends PosOrderListRow {
  customer_phone: string | null; delivery_address: string | null;
  kitchen_step: KitchenStep;
  planned_rider_name: string | null; rider_phone: string | null;
  handover_id: string | null; slip_id: string | null; handover_status: string | null;
  handed_at: string | null; due_at: string | null; delivered_at: string | null; back_at: string | null;
  target_minutes: number | null;
  rider_avg_minutes: number | null; rider_orders: number | null;
}
/** `GET /api/pos/orders/delivery-counts`: the filtered orders at each step (null: not shown to this user). */
export type DeliveryCounts = Record<KitchenStep | DeliveryStep, number | null>;
/** Mahir 2.3: `GET /api/pos/orders/summary`: the totals of every order matching the filters (not one page). */
export interface OrderListSummary {
  count: number;
  subtotal: Money; cancelled_total: Money; discount_total: Money; tax_amount: Money; delivery_charge: Money; grand_total: Money;
  paid: Money; due: Money;
}

export interface OrderLineAddon { addon_id: string; name: string; name_ur: string | null; unit_price: Money }
export interface OrderLine {
  id: string; batch_no: number; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; parent_line_id: string | null;
  menu_item_id: string; menu_item_size_id: string; deal_part_id: string | null;
  department_id: string | null; ticket_id: string | null; // null for a DEAL line
  item_name: string; item_name_ur: string | null; size_name: string; size_name_ur: string | null; part_label: string | null;
  quantity: number; unit_price: Money; addons_unit_total: Money; line_total: Money; addons: OrderLineAddon[];
  instruction: string | null; status: LineStatus | null; ready_at: string | null; ready_by_name: string | null;
}
export interface OrderTicket {
  id: string; department_id: string; department_name: string; batch_no: number; status: TicketStatus;
  created_at: string; ready_at: string | null; ready_by_name: string | null; live_version: string;
}
export interface PosOrder extends PosOrderRow {
  pos_table_id: string | null; pos_counter_id: string; customer_phone: string | null; delivery_address: string | null;
  taken_by: string; taken_by_name: string; done_by_name: string | null; last_batch_no: number;
  /** POS-5 (6.2): POS-2 lines, each with what is cancelled / left. */
  lines: (PosOrderLine & { cancelled_quantity: number; left_quantity: number })[]; // line_no order; parts right after their deal
  tickets: OrderTicket[]; // batch, then department name
  /** POS-3 (6.2): the bill summary and the credit request (the PENDING one, else the newest). */
  bill: { id: string; bill_number: number; bill_label?: string; total: Money; paid_at: string } | null;
  /** The full request, or only `{ id, request_number, status }` for a caller without `customer.view` (21, MINOR-3). */
  credit_request: CreditRequest | CreditRequestRef | null;
  /** POS-4 (6.2): the delivery area the order took (DELIVERY only), its charge, the charge now and its changes. */
  delivery_area: { id: string; name: string; name_ur: string | null } | null;
  area_delivery_charge: Money; // the area's charge the order took; "0.00" unless DELIVERY
  delivery_charge: Money; // the charge now (pos_order_delivery_charge): the bill takes it
  delivery_charge_changes: DeliveryChargeChange[]; // oldest first; [] when never changed (PKQ-41)
  /** No phone / address here (review MINOR-3); only `{ rider_id, status }` for a caller without pos.rider.view (review fix MINOR-1, 22). */
  rider_handover: RiderHandoverBrief | RiderHandoverRef | null;
  /** POS-5 (pos-5-contract 6.2). */
  figures: OrderFigures;
  discounts: Discount[];                  // oldest first, ACTIVE and REMOVED
  cancellations: Cancellation[];          // oldest first
  refunds: RefundBrief[];                 // oldest first
  approval_request: ApprovalRequest | ApprovalRequestRef | null;   // the PENDING one, else the newest (reduced to ApprovalRequestRef unless the caller asked it or holds the kind's approve code, 21.6)
  /** POS-5 (20 b): the newest unpaid-bill print of the order (M-3), REST only — not on the POS_ORDER live row. */
  unpaid_bill_printed: { printed_at: string; total: Money } | null;
  /** Mahir 1.5 (5.3, D-6 … D-8): the order's kitchen and bill remarks, written at send and never changed. Not on the board row. */
  kitchen_remark: string | null;
  bill_remark: string | null;
  /** Mahir 1.11 (B6): the area / address corrections after send, oldest first (absent from an older server). */
  delivery_corrections?: DeliveryCorrection[];
}

/** POS-2 line name used by the POS-5 contract (6.2). */
export type PosOrderLine = OrderLine;

/** 6.3 `GET /api/pos/start`. */
export interface PosStart {
  server_time: string;
  day: BusinessDay | null; // the OPEN day, or null
  counters: { id: string; name: string; open_shift: { cashier_name: string } | null }[]; // active, sort order (POS-3: + open_shift)
  /** Active, sort order. Mahir 9.2 (H-5): `default_waiter_id` = the one active waiter who has the table's hall, else null. */
  tables: { id: string; name: string; default_waiter_id?: string | null }[];
  /** Mahir 1.4 (contract 5.1): active waiters of the branch, sort order (absent from an older server). */
  waiters?: { id: string; name: string }[];
  /** Mahir 1.5 (contract 5.1): active ready notes of the branch, sort order (absent from an older server). */
  ready_notes?: ReadyNote[];
  late_after_minutes: number;
  /** Mahir 1.3 (6.3, D-8): Car Service is offered at the Counter (per branch, default off). */
  car_service_enabled: boolean;
  board: { in_kitchen: PosOrderRow[]; ready: PosOrderRow[]; truncated: boolean }; // of the OPEN day, oldest first, ≤ 500 each
  /** POS-3 (pos-3-contract 6.3). */
  my_shift: ShiftSummary | null; // the caller's OPEN shift, without figures
  payment_methods: PaymentMethod[]; // active, sort order
  bill_settings: BillSettings;
  unpaid_count: number; // the open day
  /** POS-4 (pos-4-contract 6.3): active delivery areas (sort order); riders for a holder of `pos.rider.view`. */
  delivery_areas?: DeliveryArea[];
  riders?: RiderRow[]; // active riders and any inactive one who still owes; by name
  /** POS-5 (pos-5-contract 6.3): requests the caller may decide (PENDING; 0 without an approve code) and how each action goes. */
  pending_approvals: number;
  can: { discount: 'DIRECT' | 'REQUEST' | null; cancel: 'DIRECT' | 'REQUEST' | null; refund: 'DIRECT' | 'REQUEST' | null };
}

/** 6.5 `POST /api/pos/orders` (with `Idempotency-Key`). */
export interface CreateOrderBody {
  pos_counter_id: string;
  order_type: OrderType;
  pos_table_id?: string | null; // DINE_IN: optional (none = the day's token, Mahir 1.4 D-1, D-2); others: absent / null
  /** Mahir 1.4 (5.2): DINE_IN only, optional: an active waiter of the branch, and covers 1 … 99. */
  waiter_id?: string | null;
  covers?: number | null;
  customer_name?: string | null; // DELIVERY: required; TAKEAWAY: optional; DINE_IN: absent
  customer_phone?: string | null; // DELIVERY: required; TAKEAWAY: optional; DINE_IN: absent
  delivery_address?: string | null; // DELIVERY: required; others: absent
  /** Mahir 1.2 (A9): the saved customer; required for DELIVERY, refused for DINE_IN. With it, name and phone are left out (the server copies them). */
  customer_id?: string;
  menu_version: string;
  expected_total: Money;
  lines: CartLine[]; // 1 … 50
  /** POS-4 (6.4): DELIVERY only (required there, refused for other types). */
  delivery_area_id?: string;
  expected_delivery_charge?: Money; // the area's charge as shown
  delivery_charge_change?: { delivery_charge: Money; reason: string }; // PKQ-41: lowered / removed in the cart
  /** Mahir 1.11 (A9, D-10): delivery-like only, with `pos.delivery.handover`: the planned rider ("Rider tay"). */
  planned_rider_id?: string;
  /** POS-5 (pos-5-contract 5.2): an order discount by a holder of `pos.discount.approve` (Pay & Send / Send). */
  discount?: { kind: 'AMOUNT' | 'PERCENT'; value: Money; reason: string; expected_amount: Money;
              approver?: ApproverInput };   // Mahir 1.8 (D-3): a Cashier's cart discount, approved at the counter at Send / Pay & Send
  /** Mahir 1.3 (contract 6.1): Reference / Token / Car no., 1 … 30 characters, any type; required for CAR_SERVICE. */
  order_reference?: string | null;
  /** Mahir 1.5 (5.2): the order's kitchen remark (every kitchen ticket) and bill remark (the bill only), ≤ 140 each; sent only when set. */
  kitchen_remark?: string | null;
  bill_remark?: string | null;
}
export type CartLine = CartItemLine | CartDealLine;
export interface CartItemLine {
  kind: 'ITEM'; size_id: string;
  quantity: number; // 1 … 99
  addon_ids?: string[]; // 0 … 10, each once
  instruction?: string | null;
  expected_line_total: Money; // (size price + add-ons) × quantity, as shown
  /** Mahir 3.4 (D-6): sell this line outside its timing (needs `menu.availability`); sent only when true. */
  sell_outside_time?: true;
}
export interface CartDealLine {
  kind: 'DEAL'; item_id: string;
  quantity: number; // 1 … 99 (deals)
  parts: DealPartChoice[]; // 1 … 40 entries
  expected_line_total: Money; // deal price × quantity + Σ part quantity × (option extra + add-ons) (Mahir 3.2 D-4)
  /** Mahir 3.4 (D-6): sell this deal outside its timing (needs `menu.availability`); sent only when true. */
  sell_outside_time?: true;
}
export interface DealPartChoice {
  part_id: string;
  size_id: string; // FIXED: its one option; CHOICE: one of its offered options
  quantity: number; // per part: Σ = part.quantity × deal quantity
  addon_ids?: string[];
  instruction?: string | null;
}

/** 6.6 `POST /api/pos/orders/:id/lines` (with `Idempotency-Key`). */
export interface AddLinesBody {
  menu_version: string;
  expected_batch_total: Money;
  lines: CartLine[];
  /** Mahir 1.4 (5.3, D-6): DINE_IN only. Absent = unchanged; null = cleared; a value = set. */
  waiter_id?: string | null;
  covers?: number | null;
}

/** 6.7 `POST /api/pos/orders/:id/done`. */
export interface DoneBody { confirm_not_ready?: boolean }

/** Details of the 409 answers of 6.5 – 6.7 (on `ApiError.details`). */
export type NotAvailableReason = 'INACTIVE' | 'NOT_AVAILABLE' | 'DEPARTMENT_INACTIVE' | 'SIZE_INACTIVE' | 'ADDON_NOT_OFFERED' | 'DEAL_PART_UNAVAILABLE';
export interface ItemNotAvailableLine {
  line_index: number; part_index?: number; menu_item_id: string; size_id?: string; addon_id?: string; reason: NotAvailableReason;
}
export interface DealChoiceInvalidLine {
  line_index: number; part_id?: string; reason: 'UNKNOWN_PART' | 'NOT_AN_OPTION' | 'MISSING_PART' | 'QUANTITY_MISMATCH';
}
export interface MenuChangedLine { line_index: number; expected_line_total: Money; line_total: Money }
export interface NotReadyTicket { id: string; department_name: string; batch_no: number; lines_not_ready: number }

// ---------------------------------------------------------------------------
// POS-3 shapes — docs/engineering/pos-3-contract.md 6.2 and 10.2 verbatim
// (bills, payments, shifts, customers and credit, receipts).
// ---------------------------------------------------------------------------
export type PaymentState = 'UNPAID' | 'APPROVAL_PENDING' | 'WITH_RIDER' | 'PAID' | 'CANCELLED' | 'WRITTEN_OFF';   // POS-4: + WITH_RIDER; POS-5: + CANCELLED, WRITTEN_OFF
export type MethodKind = 'CASH' | 'CARD' | 'ONLINE' | 'BANK' | 'CREDIT';   // Mahir 1.9: + BANK

export interface TaxSetting { mode: 'EXCLUSIVE' | 'INCLUSIVE'; rate: Money; label: string }
/** Mahir 11.3 (mahir-11.3-tax-bill-number-contract.md 5): the two groups of payment methods, and the lines that hold them apart. */
export type TaxGroup = 'CASH' | 'DIGITAL';
/** `rate` is the cash rate; `digital_rate` = `rate` (or absent) while one rate is in force. */
export interface TaxRatesSetting extends TaxSetting { digital_rate?: Money }
/** One rate of a bill: `amount` is the tax, `base` what it was taken on. */
export interface TaxLine { tax_group: TaxGroup | null; rate: Money; base: Money; amount: Money }
/** The lines a tax invoice prints, as on the original. */
export interface TaxInvoice { authority: string; registered_name: string; registration_no: string }
/** The registered name and number are answered only with `pos.bill.setup`. */
export interface TaxInvoiceSetting { on: boolean; authority: string | null; registered_name?: string | null; registration_no?: string | null }
export interface BillSettings {
  tax: TaxRatesSetting | null; receipt_header: string | null; receipt_footer: string | null;
  /** Mahir 11.3: what the bill number starts with ("ITP"), the number the next bill takes, the tax invoice. */
  bill_mark?: string | null; next_bill_number?: number; tax_invoice?: TaxInvoiceSetting;
}
/** `PUT /api/pos/bill-settings`: a key that is left out keeps what is stored. */
export interface BillSettingsInput extends Omit<BillSettings, 'next_bill_number'> { method_groups?: { method_id: string; tax_group: TaxGroup }[] }

export interface PaymentMethod {
  id: string; name: string; kind: MethodKind; reference_required: boolean; sort_order: number; active: boolean;
  /** Mahir 1.9 (contract 6): last 4 letters / digits of a BANK's account number; null otherwise. */
  account_last4?: string | null;
  /** Mahir 1.9: the full BANK account number, present only for holders of `pos.bill.setup` on the setup routes. */
  account_no?: string | null;
  /** Mahir 11.3: the rate its payments carry (without effect while one rate is in force). */
  tax_group?: TaxGroup;
}

export interface PaymentPartInput {
  method_id: string; amount: Money;
  tendered?: Money; // CASH: required
  reference?: string | null; // CARD / ONLINE: required when the method says so
  customer_id?: string; // CREDIT: required
}
export interface PaymentInput {
  expected_bill_total: Money; // the total the screen showed (subtotal + tax when exclusive)
  parts: PaymentPartInput[]; // 0 … 5 (0 only for a total of 0)
  credit_over_limit?: 'REFUSE' | 'REQUEST_APPROVAL'; // default REFUSE
  credit_note?: string | null; // the cashier's note for the approver (≤ 200)
}

export interface BillPayment {
  /** POS-5 (pos-5-contract 20 a): the part's id (RefundInput.parts[].payment_id) and what refunds took from it. */
  id: string; refunded: Money;
  part_no: number; method_id: string; method_name: string; method_kind: MethodKind; amount: Money;
  reference: string | null; tendered: Money | null; change_due: Money | null;
  /** Mahir 11.3: the group it was taxed in; null on a bill of one rate. */
  tax_group?: TaxGroup | null;
  /** Left out for a caller without `customer.view` (21, MINOR-3). */
  customer?: { id: string; name: string; phone: string } | null;
}
export interface Bill {
  id: string; bill_number: number; status: 'PAID';
  order_id: string; order_number: number; token_no: number | null; order_type: OrderType;
  business_day_id: string; shift_id: string; counter_name: string; paid_by: string; paid_by_name: string;
  approved_by_name: string | null; // set when paid through an approved credit request
  subtotal: Money; discount_total: Money; tax: (TaxSetting & { amount: Money }) | null; total: Money;
  payments: BillPayment[]; change_due: Money; reprint_count: number; paid_at: string;
  /** POS-4 (6.2): the delivery line and the rider receipt that wrote the bill. */
  delivery_charge: Money; delivery_charge_changed: boolean; delivery_area_name: string | null;
  rider_receipt_number: number | null;
  /** POS-5 (pos-5-contract 6.2). */
  cancelled_total: Money; discounts: { label: string; amount: Money }[];
  refunded_total: Money; refunds: RefundBrief[];
  /** Mahir 11.3: `tax.amount` per rate, the number as printed ("ITP-15240"), the tax invoice (null when it was off). */
  tax_lines?: TaxLine[]; bill_label?: string; tax_invoice?: TaxInvoice | null;
}

export type CreditRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export interface CreditRequest {
  id: string; request_number: number; order_id: string; order_number: number; token_no: number | null; table_name: string | null;
  customer: { id: string; name: string; phone: string };
  shift_id: string; counter_name: string; requested_by_name: string;
  bill_total: Money; credit_amount: Money;
  outstanding_before: Money; advance_before: Money; // from the signed balance recorded with the request
  credit_limit: Money; over_by: Money; // balance before + credit − limit
  parts: { method_name: string; method_kind: MethodKind; amount: Money; tendered: Money | null; reference: string | null }[];
  note: string | null;
  status: CreditRequestStatus;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  cancel_reason: 'PAID_OTHERWISE' | 'WITHDRAWN' | null; bill_id: string | null; created_at: string;
}

/** A credit request as a caller without `customer.view` sees it (21, MINOR-3): no customer, no figures. */
export type CreditRequestRef = Pick<CreditRequest, 'id' | 'request_number' | 'status'>;
/** True when the request carries the customer and the figures (the caller holds `customer.view`). */
export function isFullCreditRequest(request: CreditRequest | CreditRequestRef): request is CreditRequest {
  return 'customer' in request;
}

export interface CustomerRow extends Partial<CustomerProfile> {
  id: string; name: string; phone: string; credit_allowed: boolean; credit_limit: Money; active: boolean;
  outstanding: Money; advance: Money; // max(balance, 0), max(−balance, 0) (PKQ-38)
  available_credit: Money; // max(0, limit − balance) when active and credit-allowed, else 0
  has_opening_balance: boolean;
  opening_balance_allowed: boolean; // no ledger entry yet (review MINOR-1): the button shows only then
  note: string | null;
  /** Mahir 1.11 (B1): who blacklisted him and why (NULL on a customer blacklisted before 1.11; absent from an older server). */
  blacklist_reason?: string | null;
  blacklisted_by?: string | null;
  blacklisted_by_name?: string | null;
  blacklisted_at?: string | null;
  /** CRM-2: absent from an older server. */
  allergy?: string | null;
  preference?: string | null;
  /** Mahir 9.4 (6): the active group. `level` and `figures` only with `figures=true`; `spend` only for `customer.credit.manage`. */
  group?: { id: string; name: string } | null;
  level?: ({ id: string; held_until?: string } & CustomerLevelLabel) | null; // held_until: one customer (GET /:id)
  figures?: CustomerFigures;
  /** CRM-3: only on a customer list, for `crm.followup.manage`. */
  follow_up?: { open: boolean; no_contact: boolean; last: { at: string; answer: FollowUpAnswer } | null };
}

// --- Mahir 9.4: customer groups and levels (mahir-9.4-groups-levels-contract.md 6) ----------------------
export type CustomerLevelColour = 'AMBER' | 'GREY' | 'BLUE' | 'GREEN';
export interface CustomerLevelLabel { name: string; colour: CustomerLevelColour }
export interface CustomerFigures { order_count: number; last_order_at: string | null; spend?: Money; list_spend?: Money } // list_spend: CRM-2, only list=TOP
/** GET /api/pos/customer-labels: the active ones, for filters and the form. */
export interface CustomerLabels { groups: { id: string; name: string }[]; levels: ({ id: string } & CustomerLevelLabel)[] }
export interface CustomerGroupRow extends SetupRow { customer_count: number }
export interface CustomerLevelInput extends CustomerLevelLabel { rank: number; min_spend: Money; min_orders: number; window_days: number; hold_days: number }
export interface CustomerLevelRow extends CustomerLevelInput { id: string; active: boolean; customer_count: number }

// --- Mahir 1.2: customer record and address book (mahir-1.2-customer-address-contract.md 3) -------------
export type CustomerType = 'INDIVIDUAL' | 'BUSINESS';
export type AddressLabel = 'GHAR' | 'DAFTAR' | 'DOOSRA';
/** The profile fields beyond name, phone and note (A2, A7, A8); never credit. */
export interface CustomerProfile {
  customer_type: CustomerType;
  alt_phone: string | null; landline: string | null; email: string | null;
  date_of_birth: string | null; // ISO date
  city: string | null; ntn: string | null;
  blacklisted: boolean;
}
export interface CustomerAddress {
  id: string; label: AddressLabel; address_text: string; landmark: string | null;
  delivery_area_id: string | null; delivery_area_name: string | null; delivery_area_active: boolean | null;
  active: boolean; created_at: string;
}
export interface CustomerStats { first_order_at: string | null; last_order_at: string | null; order_count: number }
/** A1 / A2: the customer as the Counter sees it — no credit fields. Addresses: active only, first address first. */
export interface CounterCustomer extends CustomerProfile {
  id: string; name: string; phone: string; note: string | null; active: boolean;
  addresses: CustomerAddress[];
  stats: CustomerStats;
  /** Mahir 1.11 (5): the blacklist reason, by, when (absent from an older server). */
  blacklist_reason?: string | null;
  blacklisted_by_name?: string | null;
  blacklisted_at?: string | null;
  /** Mahir 9.4: display only (absent from an older server). */
  group_name?: string | null;
  level?: CustomerLevelLabel | null;
}
/** A2 body (strict: no credit_allowed / credit_limit / active). */
export interface CounterCustomerInput extends Partial<CustomerProfile> {
  name: string; phone: string; note?: string | null;
  /** Mahir 1.11 (A2): required with `blacklisted: true` (3 … 200). */
  blacklist_reason?: string;
  address?: AddressInput;
}
/** A2 answer: Amendment 1 (13.4) adds the BLACKLIST request a Cashier's tick raised (null / absent when none). */
export type CreatedCounterCustomer = CounterCustomer & { blacklist_request: ApprovalRequestRef | null };
/** A4 body. */
export interface AddressInput { label: AddressLabel; address_text: string; landmark?: string | null; delivery_area_id?: string | null }
/** A5 body (Customers screen, `customer.credit.manage`). */
export type AddressPatch = Partial<AddressInput> & { active?: boolean };
export interface HistoryOrderLine {
  /** Not in the contract list; used when sent to tie parts to their deal (else the line order is used). */
  line_id?: string;
  line_kind: 'ITEM' | 'DEAL' | 'DEAL_PART';
  menu_item_id: string; menu_item_size_id: string; deal_part_id: string | null; parent_line_id: string | null;
  item_name: string; size_name: string | null; quantity: number; unit_price: Money;
  addons: { addon_id: string; name: string; unit_price: Money }[];
  instruction: string | null;
}
export interface HistoryOrder {
  order_id: string; order_number: number; created_at: string; order_type: OrderType; items_total: Money;
  /** The bill's amount, or what it would be now, as on every order list. */
  bill_total: Money;
  cancelled_whole: boolean;
  /** Mahir 1.3 (6.4). */
  order_reference: string | null;
  lines: HistoryOrderLine[];
}
/** A6. */
export interface CustomerHistory { stats: CustomerStats; last_orders: HistoryOrder[] }
export interface LedgerEntry {
  entry_no: number; kind: 'OPENING' | 'CHARGE' | 'COLLECTION'; amount: Money;
  balance_after: Money; // signed: "-300.00" = advance 300
  bill_number: number | null; bill_label?: string | null; order_number: number | null; collection_number: number | null; credit_request_number: number | null;
  note: string | null; created_by_name: string; created_at: string;
}
export interface CustomerDetail extends CustomerRow {
  /** CRM-3 (absent from an older server); `open_call` only for `crm.followup.manage`. */
  no_contact?: NoContactMark | null;
  open_call?: { id: string; due_date: string } | null;
  /** CRM-4 (absent from an older server): MM-DD without a year, else `date_of_birth`; the named days only for `crm.followup.manage`. */
  birthday?: string | null;
  special_days?: CustomerSpecialDay[];
  ledger: LedgerEntry[]; // newest 20
  pending_credit_requests: CreditRequest[];
}
// --- CRM-3: follow-up calls (crm-3-follow-up-calls-contract.md 4) ---------------------------------------
export type FollowUpKind = 'WIN_BACK' | 'THANK_YOU' | 'SPECIAL_DAY' | 'OTHER';
export type FollowUpAnswer = 'WILL_ORDER' | 'NOT_NOW' | 'NO_ANSWER' | 'WRONG_NUMBER' | 'COMPLAINED' | 'NO_CONTACT';
export type FollowUpAction = 'MADE' | 'CHANGED' | 'ANSWERED' | 'CANCELLED' | 'STOPPED';
export interface FollowUpCall {
  id: string; version: number; status: 'OPEN' | 'DONE' | 'CANCELLED'; kind: FollowUpKind; subject: string | null;
  due_date: string; // calendar day in Karachi
  overdue: boolean; tries: number; last_try_at: string | null;
  assigned_to: { id: string; name: string; available?: boolean }; // available: only for crm.followup.manage
  created_by_name: string; created_at: string;
  customer: {
    id: string; name: string; phone: string; active: boolean; blacklisted: boolean; preference: string | null;
    level: ({ id: string } & CustomerLevelLabel) | null; first_order_at: string | null; last_order_at: string | null;
  };
}
export interface FollowUpCallDetail extends FollowUpCall {
  steps: { event_no: number; at: string; action: FollowUpAction; answer: FollowUpAnswer | null; note: string | null; by_name: string; assigned_to_name: string; due_date: string }[];
}
export interface FollowUpHistoryRow {
  id: string; call_id: string; at: string; action: FollowUpAction; kind: FollowUpKind; subject: string | null; answer: FollowUpAnswer | null;
  note: string | null; by_name: string; next_date: string | null; customer: { id: string; name: string; phone: string };
}
export interface FollowUpSummary { due_today: number; overdue: number; later: number; done_today: number }
export interface BlockedCustomer { id: string; name: string; reason: 'OPEN_CALL' | 'NO_CONTACT' | 'INACTIVE' }
export interface NoContactMark { at: string; by_name: string; via: 'CALL' | 'PAGE' }
export interface FollowUpMakeBody { customer_ids: string[]; kind: FollowUpKind; assigned_to: string; due_date: string; subject?: string; special_date?: string }
// --- CRM-4: special days (crm-4-special-days-contract.md 4) ---------------------------------------------
export interface CustomerSpecialDay { name: string; day: string }
export interface SpecialDayRow {
  date: string; in_days: number; what: 'BIRTHDAY' | 'NAMED'; name: string | null; age: number | null;
  customer: { id: string; name: string; phone: string; blacklisted: boolean; level: CustomerLevelLabel | null; last_order_at: string | null };
  open_call: boolean; answered: { at: string; answer: FollowUpAnswer } | null;
}
// --- CRM-2: customer lists (crm-2-customer-lists-contract.md 2, 4) ---------------------------------------
export type CustomerListCode = 'NEW' | 'REGULAR' | 'NOT_SEEN' | 'LOST' | 'TOP' | 'CREDIT' | 'COMPLAINT';
export interface CustomerListLimits {
  crm_new_days: number; crm_regular_days: number; crm_regular_orders: number; crm_not_seen_days: number; crm_lost_days: number;
  crm_top_days: number; crm_top_count: number; crm_complaint_days: number;
}
/** `COMPLAINT` is null without `complaint.view`. */
export interface CustomerListsOverview { limits: CustomerListLimits; counts: Record<CustomerListCode, number | null> }
/** CRM-1 (docs/engineering/crm-1-customer-page-contract.md 3): a part is null, and `spend` / `average` absent, without its right. */
export interface CustomerDish { menu_item_id: string; name: string; orders: number; quantity: number }
export interface CustomerPageSummary {
  orders: { order_count: number; spend?: Money; average?: Money | null; first_order_at: string | null; last_order_at: string | null; dishes: CustomerDish[] } | null;
  complaints: { count: number } | null;
  reviews: { count: number } | null;
  bookings: { count: number } | null;
  /** CRM-3; absent from an older server. */
  calls?: { count: number } | null;
}
export interface CustomerOrderRow {
  id: string; order_number: number; order_type: OrderType; order_reference: string | null; created_at: string;
  grand_total: Money; payment_state: PaymentState; on_credit: boolean; refunded: Money;
  items: { item_name: string; size_name: string; quantity: number }[];
}
export interface Collection {
  id: string; collection_number: number; customer: { id: string; name: string; phone: string };
  method_name: string; method_kind: Exclude<MethodKind, 'CREDIT'>; amount: Money; reference: string | null;
  tendered: Money | null; change_due: Money | null; note: string | null;
  received_by_name: string; counter_name: string; outstanding_after: Money; advance_after: Money; created_at: string;
}

export interface ShiftFigures {
  opening_float: Money; cash_sales: Money; cash_collections: Money; cash_in: Money; cash_out: Money;
  expected_cash: Money; // = Σ account; for a CLOSED shift the stored value
  by_method: { method_id: string; method_name: string; kind: MethodKind; sales: Money; collections: Money; count: number }[];
  sales_total: Money; bill_count: number; credit_total: Money; pending_credit_requests: number;
  /** POS-4 (5.5, 6.11): cash from riders (part of cash_sales), change given to riders, change back from riders. */
  rider_cash: Money; rider_change_out: Money; rider_change_back: Money;
  /** POS-5 (pos-5-contract 5.6, 6.2). */
  cash_refunds: Money; rider_debt_received: Money;
  refunds_by_method: { method_name: string; kind: string; payout_kind: PayKind; amount: Money; count: number }[];
  /**
   * Mahir 1.10 (mahir-1.10-top-bar-contract.md 6.4, 8): the split of `cash_out` (their sum = cash_out), the expense
   * corrections (part of cash_in) and the expenses per head (net of corrections). Optional: absent before 1.10.
   */
  cash_out_expense?: Money; cash_out_handover?: Money; cash_out_other?: Money; expense_corrections?: Money;
  expenses_by_head?: ExpenseHeadTotal[];
}
/** Mahir 1.10 (6.4): one head's expenses, net of their corrections. */
export interface ExpenseHeadTotal { head_id: string; head_name: string; count: number; net: Money }
export type CashEntryKind = 'FLOAT' | 'SALE' | 'COLLECTION' | 'CASH_IN' | 'CASH_OUT' | 'RIDER_CHANGE' | 'RIDER_CHANGE_BACK' | 'REFUND' | 'RIDER_DEBT';
export interface CashEntry {
  id: string; kind: CashEntryKind; amount: Money; reason: string | null;
  bill_number: number | null; bill_label?: string | null; collection_number: number | null; created_at: string;
  /** POS-4 (6.2): RIDER_CHANGE names its slip, RIDER_CHANGE_BACK its rider receipt. */
  rider_slip_number: number | null; rider_receipt_number: number | null;
  /** POS-5 (6.2): REFUND names its refund, RIDER_DEBT its debt payment and rider. */
  refund_number: number | null; debt_payment_number: number | null; rider_name: string | null;
  /** Mahir 1.10 (6.4): an expense's head, a handover's receiver, a correction's expense, an expense corrected. */
  expense_head_name?: string | null; handover_to_name?: string | null; corrects_entry_id?: string | null; corrected?: boolean;
}
export interface ShiftSummary {
  id: string; business_day_id: string; business_date: string; counter_id: string; counter_name: string;
  cashier_id: string; cashier_name: string; status: 'OPEN' | 'CLOSED'; opened_at: string;
  closed_at: string | null; closed_by_name: string | null;
  expected_cash: Money | null; counted_cash: Money | null; cash_difference: Money | null; // CLOSED only
  cash_out_total: Money; // Σ CASH_OUT of the shift
  closed_by_id: string | null; reviewed: boolean; // closed_by_id: the screen hides Review for the closer (MINOR-2)
  /** POS-5 (5.6): Σ REFUND cash of the shift (shown beside cash_out_total). */
  cash_refund_total: Money;
}
export interface ShiftDetail extends ShiftSummary {
  figures: ShiftFigures; entries: CashEntry[]; entries_truncated: boolean; // newest first, ≤ 300
  close_note: string | null; reviewed_by_name: string | null; reviewed_at: string | null; review_note: string | null;
  server_time: string;
}

/** 10.2: built by the server, rendered by the browser. */
export interface ReceiptLine {
  kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; quantity: number;
  name: string; name_ur: string | null; size_name: string; size_name_ur: string | null; part_label: string | null;
  addons: { name: string; name_ur: string | null; unit_price: Money }[];
  unit_price: Money; line_total: Money; // DEAL_PART: unit_price = the option's extra (Mahir 3.2, usually 0), printed under its deal
}
export interface Receipt {
  kind: 'RECEIPT' | 'UNPAID_BILL';
  duplicate: boolean; reprint_no: number | null; // "DUPLICATE (2)"
  printed_at: string; // server time
  header: string | null; footer: string | null; // bill settings (multi-line text)
  bill_number: number | null; // null for the unpaid bill
  order_number: number; token_no: number | null; order_type: OrderType; table_name: string | null;
  /** Mahir 1.4 (5.4): the dine-in order's waiter and covers (optional here: the bill setup preview has none). */
  waiter_name?: string | null; covers?: number | null;
  customer_name: string | null; // takeaway / delivery as typed on the order
  customer_phone: string | null; delivery_address: string | null; // delivery-like only (DELIVERY, MARKET_DELIVERY)
  /** Mahir 1.3 (6.4): the Reference / Token / Car no. (optional here: the bill setup preview has none). */
  order_reference?: string | null;
  /** Mahir 1.5 (5.3, D-7): the bill remark (optional here: the bill setup preview has none). Never a kitchen remark. */
  bill_remark?: string | null;
  counter_name: string; cashier_name: string | null; taken_by_name: string;
  lines: ReceiptLine[];
  subtotal: Money; discount_total: Money; tax: (TaxSetting & { amount: Money }) | null; total: Money;
  payments: {
    method_name: string; method_kind: MethodKind; amount: Money; reference: string | null;
    tendered: Money | null; change_due: Money | null; customer_name: string | null;
  }[];
  change_due: Money; paid_at: string | null;
  /** Left out for a caller without `customer.view` (21, MINOR-3): the receipt prints without the credit block. */
  credit?: { customer_name: string; customer_phone: string; outstanding_after: Money; advance_after: Money; approved_by_name: string | null } | null;
  /** POS-4 (6.2, 13.3): the delivery line ("Delivery charge (changed)" when changed) and the rider. */
  delivery_charge: Money; delivery_charge_changed: boolean;
  delivery_area_name: string | null; delivery_area_name_ur: string | null;
  rider_name: string | null; // UNPAID_BILL of an order OUT: the slip's figures and the rider
  /** POS-4 (19.2 item 17): the rider receipt that paid this bill ("Rider receipt 45"); null otherwise and on an UNPAID_BILL. */
  rider_receipt_number: number | null;
  /** POS-5 (pos-5-contract 6.2, 13). */
  cancelled_total: Money;
  discounts: { label: string; amount: Money }[];   // "Discount 10 %", "Discount · Pizza Large"; no reason printed
  /** Mahir 11.3, as on the bill. An UNPAID_BILL has the line of its cash total; `digital_total` = paid digitally instead (two rates only). */
  tax_lines?: TaxLine[]; bill_label?: string | null; tax_invoice?: TaxInvoice | null; digital_total?: Money | null;
  /** The rate of `digital_total`. */
  digital_rate?: Money | null;
}

/**
 * The collection receipt (10.3). 6.8 names it without fields; the backend
 * defines it (backend/src/pos/domain/pay-types.ts, contract 18.2 item 2) and
 * this copies it exactly.
 */
export interface CollectionReceipt {
  kind: 'COLLECTION';
  printed_at: string;
  header: string | null; footer: string | null;
  collection_number: number;
  customer_name: string; customer_phone: string;
  method_name: string; method_kind: Exclude<MethodKind, 'CREDIT'>; amount: Money; reference: string | null;
  tendered: Money | null; change_due: Money | null; note: string | null;
  outstanding_after: Money; advance_after: Money;
  cashier_name: string; counter_name: string; created_at: string;
}

/** 6.4 / 6.5 answers. */
export interface PayAndSendPaid { order: PosOrder; bill: Bill; receipt: Receipt; credit_request?: undefined }
export interface PayAndSendWaiting { order: PosOrder; bill: null; receipt: null; credit_request: CreditRequest }
export type PayAndSendResult = PayAndSendPaid | PayAndSendWaiting;
export interface PayLaterPaid { bill: Bill; receipt: Receipt; order: PosOrderRow; credit_request?: undefined }
export interface PayLaterWaiting { credit_request: CreditRequest; order: PosOrderRow; bill?: undefined; receipt?: undefined }
export type PayLaterResult = PayLaterPaid | PayLaterWaiting;

/** 6.11: every day-close refusal carries all three lists (POS-4 6.10: four, with `riders_out`). */
export interface DayCloseBlockers {
  open_orders: { count: number; orders: PosOrderRow[] };
  /** POS-4 (6.10): absent from a POS-3 answer. */
  riders_out?: RidersOut;
  unpaid_orders: { count: number; orders: PosOrderRow[] };
  /** UI Counter 7: not a blocker; the day's Due orders stay in Due orders after the close. */
  due_orders?: { count: number; amount: Money };
  /** `cash_out_total` is null on another cashier's shift for a caller without `pos.shift.manage` (21, N-2). */
  open_shifts: (Omit<ShiftSummary, 'cash_out_total'> & { cash_out_total: Money | null })[];
  /** POS-5 (pos-5-contract 6.2, 6.10). */
  pending_approvals: { count: number;
    requests: ApprovalRequest[] /* an approver: ≤ 50, oldest first, without `now` */
            | PendingApprovalBrief[] /* a Cashier (no approve code): the reduced shape */ };
  open_spares: { count: number; spares: Spare[] };   // not a blocker: closed as wasted by the close (5.3)
}

/** Request bodies (6.7 – 6.10). */
export interface OpenShiftBody { pos_counter_id: string; opening_float: Money }
export interface CashEntryBody {
  kind: 'CASH_IN' | 'CASH_OUT'; amount: Money;
  /** 3–200; required except on a cash handover (Mahir 1.10 6.2). */
  reason?: string;
  /** Mahir 1.10 (6.2): CASH_OUT only, an expense of this head. */
  expense_head_id?: string;
  /** Mahir 1.10 (6.2, H-1): CASH_OUT only, a cash handover confirmed by the receiver's password (1.8 approver shape). */
  receiver?: ApproverInput;
  /** Mahir 1.10 (6.2, D-9): CASH_IN only, undoes that expense in full. */
  corrects_entry_id?: string;
}
export interface CloseShiftBody { counted_cash: Money; expected_cash: Money; note?: string }
export interface CustomerInput extends Partial<CustomerProfile> { name: string; phone: string; credit_allowed: boolean; credit_limit: Money; note?: string | null; allergy?: string | null; preference?: string | null; birthday?: string | null; special_days?: CustomerSpecialDay[]; blacklist_reason?: string }
export interface CustomerPatch extends Partial<CustomerProfile> { name?: string; phone?: string; credit_allowed?: boolean; credit_limit?: Money; note?: string | null; allergy?: string | null; preference?: string | null; birthday?: string | null; special_days?: CustomerSpecialDay[]; active?: boolean; blacklist_reason?: string }
export interface CollectionBody { method_id: string; amount: Money; tendered?: Money; reference?: string | null; note?: string | null }
export interface PaymentMethodInput { name: string; kind: 'CARD' | 'ONLINE' | 'BANK'; reference_required: boolean; sort_order?: number; account_no?: string }   // 1.9: account_no iff BANK
export interface PaymentMethodPatch { name?: string; reference_required?: boolean; sort_order?: number; active?: boolean; account_no?: string }
export interface CreditDecisionBody { decision: 'APPROVE' | 'REJECT'; note?: string }

// ---------------------------------------------------------------------------
// POS-4 shapes — docs/engineering/pos-4-contract.md 6.2 – 6.10 verbatim
// (delivery areas, riders, hand-over, rider receipts, day close with riders out).
// ---------------------------------------------------------------------------

/** PKQ-41: one change of an order's delivery charge. */
export interface DeliveryChargeChange { change_no: number; old_charge: Money; new_charge: Money; reason: string; changed_by_name: string; changed_at: string }

export interface DeliveryArea { id: string; name: string; name_ur: string | null; delivery_charge: Money; return_minutes: number; sort_order: number; active: boolean }
export interface Rider { id: string; name: string; phone: string; note: string | null; active: boolean }

/** The POS_RIDER live row (11.2) and the outstanding list row. */
export interface RiderRow extends Rider {
  out_orders: number; orders_due: Money; change_out: Money; outstanding: Money; // outstanding = orders_due + change_out
  oldest_handed_at: string | null; next_due_at: string | null; // of the orders he is away with; late when next_due_at < now
  /** UI Counter 8: orders out without a written return, since when; `returned_at`: his return while he still owes for orders and is not away. */
  away_orders: number; away_since: string | null; returned_at: string | null;
  live_version: string;
  /** POS-5 (pos-5-contract 6.2, PKQ-70): "Owes from write-off Rs …" ("0.00" when none). */
  debt: Money;
}

export interface RiderHandover {
  id: string; slip_id: string; slip_number: number; rider_id: string; rider_name: string;
  order_id: string; order_number: number; token_no: number | null;
  customer_name: string; customer_phone: string; delivery_address: string;
  area: { id: string; name: string; name_ur: string | null }; return_minutes: number;
  handed_at: string; due_at: string; handed_by_name: string;
  paid_before: boolean;
  subtotal: Money | null; delivery_charge: Money | null; tax: (TaxSetting & { amount: Money }) | null; amount_due: Money;
  /** Mahir 11.3: what the order comes to when the customer pays digitally; null with one rate. The rider owes `amount_due`, the cash total. */
  digital_total?: Money | null;
  status: 'OUT' | 'SETTLED' | 'CANCELLED' | 'WRITTEN_OFF' | 'DUE'; settled_at: string | null; // POS-5 (6.9): + CANCELLED, WRITTEN_OFF
  business_date: string; // the hand-over's day; ≠ the OPEN day's date → "carried from 12 Dec" (PKQ-43)
  receipt: { id: string; receipt_number: number; received_by_name: string; counter_name: string } | null;
  /** Mahir 2.8 (owner answer 4): when the rider delivered the order and who marked it; null until then. Changes no money. */
  delivered_at: string | null; delivered_by_name: string | null;
  /** UI Counter 8: when he came back with it ("Rider wapas") and who wrote it; null: then `settled_at` is his return. */
  returned_at: string | null; returned_by_name: string | null;
}
/** Review MINOR-3: the customer's phone and address appear only in RiderSlip, RiderOutstanding and customer_bills. */
export type RiderHandoverBrief = Omit<RiderHandover, 'customer_phone' | 'delivery_address'>;
/** Review fix MINOR-1 (22): `PosOrder.rider_handover` for a caller without pos.rider.view (no rider name, no amounts). */
export type RiderHandoverRef = Pick<RiderHandoverBrief, 'rider_id' | 'status'>;
/** The full brief (not the reduced `{ rider_id, status }`). */
export function isHandoverBrief(handover: RiderHandoverBrief | RiderHandoverRef | null | undefined): handover is RiderHandoverBrief {
  return !!handover && 'id' in handover;
}
export interface ChangeOut { slip_id: string; slip_number: number; amount: Money; handed_at: string; handed_by_name: string; counter_name: string }
export interface RiderOutstanding { rider: RiderRow; handovers: RiderHandover[]; change: ChangeOut[]; server_time: string } // OUT only; oldest due first

export interface RiderSlip {
  id: string; slip_number: number; business_day_id: string;
  rider: { id: string; name: string; phone: string };
  handed_by_name: string; counter_name: string | null; // the giver's shift counter (change), else null
  handed_at: string; change_amount: Money; change_back: { receipt_number: number; at: string } | null;
  handovers: RiderHandover[]; orders_due: Money; bring_back: Money; due_by: string; // bring_back = orders_due + change; due_by = max due_at
}
export interface RiderReceiptLine {
  handover_id: string; order_number: number; token_no: number | null; customer_name: string; area_name: string;
  paid_before: boolean; amount: Money; method_name: string | null; method_kind: 'CASH' | 'CARD' | 'ONLINE' | 'BANK' | null;
  reference: string | null; bill_number: number | null;
  /** Mahir 11.3: what was received for it (the bill's total); `amount` stays the slip's amount. */
  received?: Money; bill_label?: string | null;
}
export interface RiderReceipt {
  id: string; receipt_number: number; rider: { id: string; name: string; phone: string };
  received_by_name: string; counter_name: string; shift_id: string; created_at: string;
  lines: RiderReceiptLine[];
  change_back: { slip_number: number; amount: Money }[];
  orders_total: Money; change_total: Money; cash_total: Money; non_cash_total: Money; note: string | null;
}

/** 6.10: what the closer confirms. `out_digest` (re-review note): sent back unchanged in `riders_out_confirm`. */
export interface RidersOutConfirm { handovers: number; orders_due: Money; change_slips: number; change_out: Money; out_digest?: string }

/** POS-3 DayCloseBlockers + riders out (6.10). */
export interface RidersOut {
  count: number; // hand-overs OUT + change slips not back, branch-wide (any day)
  handovers: RiderHandoverBrief[]; // ≤ 50, oldest due first; the rest = confirm.handovers − handovers.length
  change: (ChangeOut & { rider_name: string })[]; // ≤ 50, oldest first; the rest = confirm.change_slips − change.length (22, Nit-1)
  riders: { rider_id: string; name: string; out_orders: number; orders_due: Money; change_out: Money; outstanding: Money }[];
  /** null for a caller without pos.rider.view: the lists are empty, only `count` stays (review fix MINOR-1, 22). */
  confirm: RidersOutConfirm | null;
  can_close_with_riders_out: boolean; // the caller holds pos.day.close.override and pos.rider.view (22)
}
export interface RidersCarried { handovers: number; orders_due: Money; change_slips: number; change_out: Money; confirmed_by_name: string }

/** Request bodies (6.4.1 – 6.10). */
export interface DeliveryChargeBody { delivery_charge: Money; expected_delivery_charge: Money; reason: string;
  /** POS-5 (pos-5-contract 6.16, re-check N-1): "I know an unpaid bill was printed" (a lower charge after a print). */
  printed_bill_ack?: boolean }
export interface DeliveryAreaInput { name: string; name_ur?: string | null; delivery_charge: Money; return_minutes: number; sort_order?: number }
export interface DeliveryAreaPatch { name?: string; name_ur?: string | null; delivery_charge?: Money; return_minutes?: number; sort_order?: number; active?: boolean }
export interface RiderInput { name: string; phone: string; note?: string | null }
export interface RiderPatch { name?: string; phone?: string; note?: string | null; active?: boolean }
export interface HandoverBody { order_ids: string[]; change_amount?: Money; confirm_not_ready?: boolean }
export interface ReceiveBody {
  handovers: { handover_id: string; method_id?: string; reference?: string | null }[];
  change_slip_ids: string[];
  expected_total: Money;
  note?: string;
}
export interface CloseDayBody { riders_out_confirm?: RidersOutConfirm }

/** 6.6 / 6.7 answers. */
export interface HandoverResult { slip: RiderSlip; rider: RiderRow; orders: PosOrderRow[]; customer_bills: Receipt[] }
export interface ReceiveResult { receipt: RiderReceipt; rider: RiderRow; orders: PosOrderRow[] }

// ---------------------------------------------------------------------------
// POS-5 shapes — docs/engineering/pos-5-contract.md 6.2 and 9.1 verbatim
// (discounts, cancellations, spares, refunds of paid bills, approval requests,
// the rider write-off and debt, the day-close report). The fields POS-5 adds
// to earlier shapes are written into those shapes above, marked "POS-5".
// ---------------------------------------------------------------------------
export type ApprovalKind = 'DISCOUNT' | 'CANCEL' | 'REFUND' | 'BLACKLIST';   // Mahir 1.11 amendment 1 (13.2): BLACKLIST has no order
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'STALE';
export type CancelStage = 'BEFORE_READY' | 'AFTER_READY' | 'AFTER_DONE';
export type PayKind = 'CASH' | 'CARD' | 'ONLINE' | 'BANK' | 'CREDIT';

/** The order's money now (read after the lock; for a paid order: its bill's figures and the refunds). */
export interface OrderFigures {
  items_total: Money;            // as sent (Σ lines)
  cancelled_total: Money;        // before payment
  discount_total: Money;         // pos_order_discount_total now (paid: the bill's)
  delivery_charge: Money;
  tax: (TaxSetting & { amount: Money }) | null;
  bill_total: Money;             // what is (or was) to pay
  refunded_total: Money;         // Σ refunds of the bill ("0.00" unpaid)
  refundable: Money;             // bill_total − refunded_total (paid), else "0.00"
}

export interface Discount {
  id: string; line_id: string | null; line_label: string | null;     // "2 × Pizza Large"; null = the order
  kind: 'AMOUNT' | 'PERCENT'; value: Money; base_amount: Money; amount: Money;
  counted_amount: Money;                                             // what counts now (an order discount may have gone down; a removed one "0.00")
  reason: string; requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  status: 'ACTIVE' | 'REMOVED'; removed_by_name: string | null; removed_at: string | null; remove_reason: string | null; created_at: string;
}
export interface Cancellation {
  id: string; scope: 'LINES' | 'ORDER'; reason: string; amount: Money; kept_as_spare: number;   // Σ quantities kept as spares (no wastage field: PKQ-69)
  requested_by_name: string; approved_by_name: string | null; approval_request_number: number | null;
  refund_number: number | null; created_at: string;
  lines: { line_id: string; line_no: number; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; label: string; quantity: number; amount: Money;
           stage: CancelStage; needs_seen: boolean; seen_by_name: string | null; seen_at: string | null; spare_id: string | null }[];
}
/** Mahir 2.2 (mahir-2-order-lists-contract.md 4): the state of a cancelled line's spare (NONE: not kept as a spare). */
export type SpareState = 'OPEN' | 'USED' | 'WASTED' | 'NONE';
/** Mahir 2.2: `GET /api/pos/orders/cancellations` row: one cancellation (whole order or lines) with its order. */
export interface OrderCancellationRow extends Omit<Cancellation, 'lines'> {
  order_id: string; order_number: number; order_type: OrderType; token_no: number | null; order_reference: string | null;
  business_day_id: string;
  lines: (Cancellation['lines'][number] & { spare_state: SpareState })[];
}
export interface Spare {   // PKQ-69; also the KDS_SPARE live row (no price)
  id: string; department_id: string; menu_item_id: string; menu_item_size_id: string; item_name: string; size_name: string;
  quantity: number; used: number; status: 'OPEN' | 'USED' | 'WASTED'; order_number: number; token_no: number | null;   // the cancelled order ("cancelled #45")
  created_at: string; closed_by_name: string | null; closed_at: string | null; close_reason: string | null }
export interface RefundPartOut { part_no: number; method_name: string; method_kind: PayKind; payout_kind: PayKind; amount: Money; reference: string | null;
                          customer?: { id: string; name: string; phone: string } | null }   // left out without customer.view (POS-3 credit view)
export interface RefundBrief { id: string; refund_number: number; amount: Money; tax_amount: Money;
                        /** Mahir 11.3: the part of `tax_amount` at the digital rate; null for a bill of one rate. */
                        digital_tax_amount?: Money | null; reason: string; refunded_by_name: string;
                        approved_by_name: string | null; created_at: string; business_date: string }
export interface Refund extends RefundBrief {
  bill_id: string; bill_number: number; bill_label?: string; order_id: string; order_number: number; token_no: number | null;
  counter_name: string | null;            // the refunding shift's counter (null: no cash part, no shift)
  approval_request_number: number | null; parts: RefundPartOut[]; cancellation: Cancellation | null;
  bill_total: Money; refunded_total: Money; refundable: Money;        // after this refund
}

/** Request bodies (also the request's `action`). */
export interface DiscountInput { line_id: string | null; kind: 'AMOUNT' | 'PERCENT'; value: Money; reason: string; expected_amount: Money;
                         printed_bill_ack?: boolean;    // direct (and approved at the counter, Mahir 1.8 D-6): "I know an unpaid bill was printed" (M-3)
                         approver?: ApproverInput }     // Mahir 1.8 (D-2): a Cashier's discount approved at the counter
export interface CancelInput { scope: 'LINES' | 'ORDER'; lines?: { line_id: string; quantity: number }[];   // LINES: ITEM / DEAL lines, 1 … 50, distinct
                        reason: string; expected_amount: Money;
                        printed_bill_ack?: boolean;   // direct only: "I know an unpaid bill was printed" (re-check N-1)
                        food_came_back?: boolean }    // 20 c: required when a cancelled line is AFTER_DONE or the order is out with a rider; refused otherwise
export interface RefundInput { parts: { payment_id: string; amount: Money; payout_kind?: PayKind;   // default the payment's method; CASH for a CARD / ONLINE part = PKQ-66
                                   reference?: string | null }[];   // 1 … 5, distinct payments; no reference on a cash payout
                        reason: string; expected_refundable: Money;
                        cancel?: { scope: 'LINES' | 'ORDER'; lines?: { line_id: string; quantity: number }[]; food_came_back?: boolean } | null }

export interface ApprovalRequest {
  id: string; request_number: number; kind: ApprovalKind; status: ApprovalStatus;
  order: { id: string; order_number: number; token_no: number | null; order_type: OrderType; table_name: string | null;
           counter_name: string } | null;               // Mahir 1.11 (13.4): null for a BLACKLIST request
  customer: { id: string; name: string; phone: string } | null;    // Mahir 1.11 (13.4): BLACKLIST's customer; null for the order kinds
  bill_number: number | null; bill_label?: string | null;   // REFUND
  shift_counter_name: string | null;                // REFUND with cash: whose drawer pays
  requested_by_name: string; reason: string; created_at: string;
  action: DiscountInput | CancelInput | RefundInput | BlacklistAction;
  summary: string;                                  // server-made: "10 % on the order", "1 × Pizza Large (Ready), 1 × Combo (in kitchen)" — each line with its stage (MINOR-4), "Cash 300 · Card 200 → cash"; a DISCOUNT or CANCEL request of an order with a print ends "· Unpaid bill printed 21:05 for Rs 2,550" (N-1)
  unpaid_bill_printed: { printed_at: string; total: Money } | null;   // DISCOUNT / CANCEL: the newest unpaid-bill print before the request (M-3, N-1): "Unpaid bill printed 21:05 for Rs 2,550"; REFUND: null
  amount: Money;                                    // the discount, the value cancelled, the refund
  bill_total_before: Money; bill_total_after: Money;   // REFUND: what is left of the bill before / after
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  now?: OrderRequestNow | BlacklistRequestNow;
}
/** `now` of an order kind (DISCOUNT / CANCEL / REFUND) on GET by an approver. */
export interface OrderRequestNow { stale: boolean; figures: OrderFigures; drawer: Money | null;      // on GET by an approver: fresh figures (7.2); drawer: the request's shift (REFUND with cash)
          lines: { line_id: string; label: string; stage: CancelStage }[];   // each line's stage now (MINOR-4)
          unpaid_bill_printed: { printed_at: string; total: Money } | null }  // the newest print now (M-3)
/** Mahir 1.11 (13.4): `now` of a BLACKLIST request (the customer as he is now). */
export interface BlacklistRequestNow { stale: boolean; customer: CounterCustomer }
/** Mahir 1.11 (13.3): the `action` of a BLACKLIST request. */
export interface BlacklistAction { reason: string }
/** The order-kind `now` (figures, lines), or null for a BLACKLIST request / none. */
export function orderNowOf(request: Pick<ApprovalRequest, 'now'>): OrderRequestNow | null {
  return request.now && 'figures' in request.now ? request.now : null;
}
/**
 * `PosOrder.approval_request` (and the request of `409 APPROVAL_PENDING`) for a caller who is neither its requester
 * nor a holder of the kind's approve code (6.2, 21.6): no amount, action, reason or figures.
 */
export type ApprovalRequestRef = Pick<ApprovalRequest, 'id' | 'request_number' | 'kind' | 'status' | 'requested_by_name' | 'created_at'>;
/** True when the request carries its action and figures (not the reduced `ApprovalRequestRef`). */
export function isFullApprovalRequest(request: ApprovalRequest | ApprovalRequestRef): request is ApprovalRequest {
  return 'action' in request;
}

export interface RefundReceipt {
  kind: 'REFUND'; duplicate: boolean; printed_at: string; header: string | null; footer: string | null;
  refund_number: number; bill_number: number; bill_label?: string; order_number: number; token_no: number | null;
  lines: { label: string; quantity: number }[];   // the cancelled lines, if any
  parts: { method_name: string; amount: Money; reference: string | null; customer_name: string | null }[];
  amount: Money; tax_amount: Money; reason: string; refunded_by_name: string; approved_by_name: string | null; counter_name: string | null;
  /** Mahir 11.3: `tax_amount` per rate. */
  tax_lines?: TaxLine[];
  credit?: { customer_name: string; outstanding_after: Money; advance_after: Money } | null;   // without customer.view: left out
}

/** POS-4 RiderWriteoff. */
export interface RiderWriteoff { id: string; writeoff_number: number; rider: { id: string; name: string }; business_date: string;
  handovers: RiderHandoverBrief[]; change: { slip_id: string; slip_number: number; amount: Money }[];
  orders_total: Money; change_total: Money; total: Money; reason: string; written_by_name: string; created_at: string;
  before_due_confirmed: boolean }
/** PKQ-70. */
export interface RiderDebtPayment { id: string; payment_number: number; rider: { id: string; name: string }; amount: Money; note: string | null;
  received_by_name: string; counter_name: string; created_at: string; debt_after: Money }
export interface RiderDebtReceipt { kind: 'RIDER_DEBT'; duplicate: boolean; printed_at: string; header: string | null; footer: string | null;
  payment_number: number; rider_name: string; amount: Money; debt_after: Money; received_by_name: string; counter_name: string }

/** The reduced Cashier shape (nit): no amount, action, reason or figures. Never a BLACKLIST request (day close leaves them out, 13.1 E-7). */
export interface PendingApprovalBrief { id: string; request_number: number; kind: ApprovalKind; order_number: number; token_no: number | null;
  requested_by_name: string; created_at: string; own: boolean }   // own: he may withdraw it

/** Request bodies of 6.9 and 6.14. */
export interface WriteoffBody { handover_ids: string[]; change_slip_ids: string[]; reason: string; expected_total: Money; before_due_confirmed?: boolean }
export interface DebtPaymentBody { amount: Money; expected_debt: Money; note?: string }
/** MARK_STALE (21.8): the approver closes a request whose order changed since it was asked (never approves it). */
export interface ApprovalDecisionBody { decision: 'APPROVE' | 'REJECT' | 'MARK_STALE'; note?: string }

/** 6.4 – 6.7 answers. */
export type DiscountResult = { discount: Discount; order: PosOrder; approval_request?: undefined } | { approval_request: ApprovalRequest; order: PosOrder; discount?: undefined };
export type CancelResult = { cancellation: Cancellation; order: PosOrder; approval_request?: undefined } | { approval_request: ApprovalRequest; order: PosOrder; cancellation?: undefined };
export type RefundResult =
  | { refund: Refund; receipt: RefundReceipt; order: PosOrder; approval_request?: undefined }
  | { approval_request: ApprovalRequest; order: PosOrder; refund?: undefined; receipt?: undefined };
/** 6.8 withdraw: the order kinds answer the order; Mahir 1.11 (13.4) a BLACKLIST request answers its customer. */
export type WithdrawResult =
  | { approval_request: ApprovalRequest; order: PosOrder; customer?: undefined }
  | { approval_request: ApprovalRequest; customer: CounterCustomer; order?: undefined };
export interface DecisionResult {
  approval_request: ApprovalRequest;
  order?: PosOrder;                 // the order kinds; Mahir 1.11 (13.4): absent for BLACKLIST
  customer?: CounterCustomer;       // Mahir 1.11 (13.4): BLACKLIST, the customer after the decision
  discount?: Discount; cancellation?: Cancellation; refund?: Refund; receipt?: RefundReceipt;
}

// --- The day-close report (9.1) ---------------------------------------------
export interface SalesRow {
  orders: number;                // sold (not cancelled whole), billed or with a rider
  orders_cancelled: number;      // cancelled whole
  orders_open: number;           // OPEN day only: not yet paid, not with a rider
  gross_items: Money;            // Σ items as sent
  cancelled: Money;              // before payment (incl. orders cancelled whole)
  discounts: Money; delivery_charges: Money; tax: Money;
  sales_total: Money;            // Σ bill totals + unpaid hand-overs' amounts (5.7)
  due_unpaid?: Money;            // in sales, waiting in Due orders (UI Counter 7)
  with_rider_unpaid: Money;      // carried: in sales, money not yet received (as at as_at)
  written_off: Money;            // in sales, written off with the rider (never a hand-over paid before), as at as_at
}
export interface DayReport {
  day: { id: string; business_date: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null;
         opened_by_name: string; closed_by_name: string | null; as_at: string };          // as_at = closed_at, else now
  sales: { total: SalesRow; by_counter: (SalesRow & { counter_id: string; counter_name: string })[];
           by_cashier: (SalesRow & { user_id: string; name: string })[];               // who took the order (taken_by)
           by_order_type: (SalesRow & { order_type: OrderType })[];
           refunds_today: Money; sales_less_refunds: Money };                          // labelled: refunds of bills up to 7 days old (PKQ-67)
  money: {
    by_method: { method_id: string; method_name: string; kind: 'CASH' | 'CARD' | 'ONLINE' | 'BANK' | 'CREDIT';
                 received: Money; refunded: Money; net: Money; parts: number; from_riders: Money }[];   // bills of this day (cash basis)
    refunded_as_cash: { method_name: string; kind: 'CARD' | 'ONLINE' | 'BANK'; amount: Money; count: number }[];   // "Card/JazzCash refunded as cash" (PKQ-66)
    rider_debt_received: { rider_id: string; name: string; amount: Money; count: number }[];             // PKQ-70: cash of this day
    collections: { method_name: string; kind: string; amount: Money; count: number }[];
    tax_collected: Money;                                                                // Σ bills' tax − Σ refunds' tax of the day
    /** Mahir 11.3: `tax_collected` per rate and what was sold at it, bills less refunds; empty without tax. */
    tax_by_rate?: { tax_group: TaxGroup | null; rate: Money; sale_before_tax: Money; tax: Money }[];
    shifts: { shift_id: string; counter_name: string; cashier_name: string; status: 'OPEN' | 'CLOSED';
              opening_float: Money; cash_sales: Money; cash_collections: Money; cash_in: Money; cash_out: Money;
              rider_change_out: Money; rider_change_back: Money; rider_debt_received: Money; cash_refunds: Money;
              expected_cash: Money; counted_cash: Money | null; difference: Money | null; close_note: string | null;
              closed_by_name: string | null; reviewed_by_name: string | null; reviewed_at: string | null; review_note: string | null;
              /** Mahir 1.10 (6.4): the split of cash_out and the corrections inside cash_in (absent before 1.10). */
              cash_out_expense?: Money; cash_out_handover?: Money; cash_out_other?: Money; expense_corrections?: Money }[];   // review as at as_at (MINOR A)
    cash_total: { expected: Money; counted: Money | null; difference: Money | null };
    /** Mahir 1.10 (6.4): expenses per head (net) and cash handed over per receiver (absent before 1.10). */
    expenses_by_head?: ExpenseHeadTotal[];
    handovers_by_receiver?: { user_id: string; name: string; count: number; amount: Money }[];
  };
  actions: {
    discounts: (Discount & { order_number: number; token_no: number | null;
                 unpaid_bill_printed: { printed_at: string; total: Money } | null })[];   // flag "discount after unpaid bill printed" (M-3)
    cancellations: (Cancellation & { order_number: number; token_no: number | null;
                     unpaid_bill_printed: { printed_at: string; total: Money } | null;   // flag "cancelled after unpaid bill printed" (N-1; unpaid orders only)
                     with_rider: { rider_id: string; rider_name: string; amount_due: Money } | null })[];   // "cancelled while out with Imran, slip Rs 1,000" (its hand-over CANCELLED by it)
    delivery_charge_changes: { order_number: number; area_name: string; old_charge: Money; new_charge: Money; reason: string;
                               changed_by_name: string; changed_at: string;
                               unpaid_bill_printed: { printed_at: string; total: Money } | null }[];   // flag on a decrease after a print (N-1)
    refunds: Refund[];
    spares: Spare[];                       // kept, used, wasted; wasted = "Unused spare (counted as wastage)"
    rider_writeoffs: RiderWriteoff[];
    approvals: { request_number: number; kind: ApprovalKind; order_number: number | null; amount: Money; reason: string; status: ApprovalStatus;
                 requested_by_name: string; decided_by_name: string | null; created_at: string; decided_at: string | null; decision_note: string | null }[];
    totals: { discounts: Money; discounts_after_unpaid_print: number; cancellations_after_unpaid_print: number;
              charge_reductions_after_unpaid_print: number; cancelled_before_payment: Money; unused_spares: Money;   // wastage = unused spares only
              refunds: Money; refunded_as_cash: Money; charge_reductions: Money; written_off: Money };
  };
  items: { lines: { menu_item_id: string; menu_item_size_id: string; kind: 'ITEM' | 'DEAL' | 'DEAL_PART'; item_name: string; size_name: string;
                    sold: number; cancelled: number; net_quantity: number; net_value: Money }[] };   // DEAL_PART: quantities only ("in deals")
  outstanding: {
    riders: { rider_id: string; name: string; orders_out: number; orders_due: Money; change_out: Money; total: Money; debt: Money }[];   // as at as_at; debt = write-offs − debt payments (PKQ-70)
    riders_total: Money;
    credit: { customers_owing: number; outstanding: Money; customers_advance: number; advance: Money;     // as at as_at
              today: { customer_id: string; name: string; charged: Money; collected: Money; reversed: Money }[] };   // customer.view: names; else totals only
  };
  /** POS-6 (pos-6-contract 7.4): department links and item moves of the day ("Department links and moves"). */
  stock_links: DayReportStockLinks;
  server_time: string;
}
/** POS-6 7.4, copied from the contract (from `menu_audit` in [opened_at, as_at]). */
export interface DayReportStockLinks {
  first_links: { department_id: string; department_name: string; location_id: string; location_name: string; at: string; by_name: string }[];
  link_changes: { department_id: string; department_name: string; from_location_name: string | null; to_location_name: string | null; at: string; by_name: string }[];
  item_moves: { menu_item_id: string; item_name: string; from_department_name: string; to_department_name: string; at: string; by_name: string }[];
}

/** POS-6 7.3: `GET /api/pos/days/:id/department-counts` — the day-close count reminder (R-108); never a quantity. */
export interface DepartmentCountState {
  department_names: string[];                 // one location per department (RCP-1 6.2); array kept for safety
  location_id: string; location_name: string;
  count: { count_number: string; status: 'COUNTING' | 'SUBMITTED' | 'FINALISED' } | null;   // null = not counted today
}
export interface DepartmentCounts { day_id: string; locations: DepartmentCountState[] }   // sorted by location name
export type DayReportSection = 'sales' | 'payments' | 'shifts' | 'actions' | 'items' | 'outstanding';

// --- Mahir 1.6: Hold / draft orders (docs/engineering/mahir-1.6-hold-drafts-contract.md 5.1 – 5.4) -------------
/** 5.1 `DraftLine`: the `HistoryOrderLine` shape without `line_id` / `parent_line_id` (names and prices informational only, D-13). */
export interface DraftLine {
  line_kind: 'ITEM' | 'DEAL' | 'DEAL_PART';
  menu_item_id: string;
  /** null only on a DEAL. */
  menu_item_size_id: string | null;
  /** On a DEAL_PART, else null. */
  deal_part_id: string | null;
  item_name: string; size_name: string | null; quantity: number; unit_price: Money;
  addons: { addon_id: string; name: string; unit_price: Money }[];
  instruction: string | null;
}
/** 5.1: `POST /api/pos/drafts` body (D-7: no discount, no delivery charge change, no payment). */
export interface HoldDraftBody {
  pos_counter_id: string;
  order_type: OrderType;
  customer_id: string | null; customer_name: string | null; customer_phone: string | null;
  delivery_address_id: string | null; delivery_address: string | null; delivery_area_id: string | null;
  pos_table_id: string | null; waiter_id: string | null; covers: number | null;
  order_reference: string | null; kitchen_remark: string | null; bill_remark: string | null;
  lines: DraftLine[];
}
/** 5.4: the held cart (the 5.1 body without `pos_counter_id`, plus `v`). */
export type DraftSnapshot = Omit<HoldDraftBody, 'pos_counter_id'> & { v: number };
export type DraftStatus = 'OPEN' | 'RESUMED' | 'DISCARDED' | 'EXPIRED';
/** 5.4 `PosDraft`. */
export interface PosDraft {
  id: string; pos_counter_id: string; counter_name: string; status: DraftStatus;
  created_by_name: string; created_at: string; ended_by_name: string | null; ended_at: string | null;
  snapshot: DraftSnapshot;
}

/* ---------- Mahir parity 2 Part B (docs/engineering/mahir-2-order-lists-contract.md): backend/src/pos/domain/rider-types.ts, due-orders.ts, order-history.ts ---------- */

/** 2.8: one hand-over on the Dispatcher (customer name / phone / address null without customer.view). */
export interface DispatcherOrder {
  handover_id: string; slip_id: string; slip_number: number; order_id: string; order_number: number; token_no: number | null;
  order_type: OrderType;
  customer_name: string | null; customer_phone: string | null; delivery_address: string | null;
  area: { id: string; name: string; name_ur: string | null };
  placed_at: string; ready_at: string | null; handed_at: string; delivered_at: string | null; delivered_by_name: string | null;
  due_at: string; back_at: string | null; closed_at: string | null;
  status: RiderHandover['status']; late: boolean; late_minutes: number | null; round_trip_minutes: number | null; delivery_minutes: number | null;
  paid_before: boolean; amount: Money; to_collect: Money; credit_amount: Money; carried: boolean;
}
/** 2.8: one rider on the Dispatcher (LATE first, then OUT, then BACK). */
export interface DispatcherRider {
  rider: { id: string; name: string; phone: string; active: boolean };
  state: 'OUT' | 'LATE' | 'BACK';
  trips: number; avg_round_trip_minutes: number | null;
  orders_due: Money; change_out: Money; outstanding: Money;
  orders: DispatcherOrder[];
}
/** 2.8: `GET /api/pos/dispatcher`. */
export interface Dispatcher {
  business_day_id: string | null; business_date: string | null; day_open: boolean;
  riders: DispatcherRider[];
  avg_delivery_minutes: number | null; delivered_count: number; riders_out: number; riders_back: number;
  server_time: string;
}

/** 2.5: Due orders. */
export type DueKind = 'UNPAID_ORDER' | 'CREDIT_BILL' | 'OPENING_BALANCE';
export type DueGroup = 'customer' | 'order_type' | 'customer_type';
export type DueBucketKey = '0-7' | '8-30' | '31-60' | '60+';
export type DueAgingAmounts = Record<DueBucketKey, Money>;
export interface DueSummary {
  orders_due: number; customers_due: number; amount_due: Money;
  older_than_30_amount: Money; older_than_30_count: number;
  oldest: { kind: DueKind; order_number: number | null; days: number; customer_name: string | null } | null;
  server_time: string;
}
/** An unpaid order in a customer row of Due orders: paid as an order, never as a credit collection. */
export interface DueOpenOrder
  extends Pick<PosOrderRow, 'id' | 'order_number' | 'order_type' | 'customer_id' | 'customer_name' | 'business_day_id' | 'token_no' | 'table_name' | 'payment_state' | 'pending_approval' | 'rider_id'> {
  customer_phone: string | null;
  /** The order's time; since when and by whom it is in Due orders (null: an unpaid order nobody put there). */
  at: string; in_due_since: string | null; due_by_name: string | null;
  due: Money;
}
export interface DueGroupRow {
  key: string | null; label: string | null;
  customer_id: string | null; phone: string | null; customer_type: CustomerType | null; credit_limit: Money | null;
  orders: number; amount_due: Money; oldest_days: number; aging: DueAgingAmounts;
  /** group=customer: the part a credit collection settles, and the unpaid orders, oldest first. */
  credit_due?: Money; unpaid_orders?: DueOpenOrder[];
}
export interface DueGroups { group: DueGroup; rows: DueGroupRow[]; total: { orders: number; amount_due: Money }; server_time: string }
export interface DueBucket { key: DueBucketKey; from_days: number; to_days: number | null; amount: Money; count: number }
export interface DueAging { buckets: DueBucket[]; total: Money; count: number; server_time: string }

/** 2.4: Item history (`GET /api/pos/orders/:id/history`). */
export type OrderHistoryKind =
  | 'ORDER_CREATED' | 'LINES_ADDED' | 'DISCOUNT_APPLIED' | 'DISCOUNT_REMOVED' | 'APPROVAL_REQUESTED' | 'APPROVAL_DECIDED' | 'CANCELLED' | 'CANCEL_SEEN'
  | 'SPARE_USED' | 'TICKET_READY' | 'ORDER_DONE' | 'DELIVERY_CHARGE_CHANGED' | 'UNPAID_BILL_PRINTED' | 'CREDIT_REQUESTED' | 'CREDIT_DECIDED' | 'PAID'
  | 'RIDER_HANDOVER' | 'RIDER_DELIVERED' | 'RIDER_RETURNED' | 'RIDER_RECEIVED' | 'RIDER_WRITTEN_OFF' | 'RIDER_HANDOVER_CANCELLED' | 'DUE_MARKED' | 'DUE_REMOVED' | 'REFUNDED';
export interface OrderHistoryEvent {
  at: string; kind: OrderHistoryKind; by_name: string | null; counter_name: string | null; department_name: string | null;
  details: Record<string, unknown>;
}
export interface OrderHistory { order_id: string; order_number: number; events: OrderHistoryEvent[]; server_time: string }

// Mahir 1.8 (docs/engineering/mahir-1.8-discount-popup-contract.md 6): the Manager / Owner who approves a
// Cashier's discount at the counter. The password is never stored (S-4): it lives only in the popup's field.
export interface ApproverInput { username: string; password?: string }

// ---------------------------------------------------------------------------
// Mahir 1.10 shapes — docs/engineering/mahir-1.10-top-bar-contract.md 6.1, 6.3
// (expense heads, expense list).
// ---------------------------------------------------------------------------
export interface ExpenseHead { id: string; name: string; sort_order: number; active: boolean; created_at: string; updated_at: string }
export interface ExpenseHeadInput { name: string; sort_order?: number }
export interface ExpenseHeadPatch { name?: string; sort_order?: number; active?: boolean }
export interface ExpenseRow {
  entry_id: string; shift_id: string; business_date: string; counter_name: string; cashier_id: string; cashier_name: string; created_at: string;
  head_id: string; head_name: string; amount: Money; reason: string;
  corrected: { entry_id: string; reason: string; created_at: string } | null;
}
export interface ExpenseListAnswer {
  items: ExpenseRow[]; next_cursor: string | null;
  /** Over the whole filter, not the page. */
  totals: { count: number; gross: Money; corrected: Money; net: Money; by_head: ExpenseHeadTotal[] };
}

// ---------------------------------------------------------------------------
// Mahir 1.11 shapes — docs/engineering/mahir-1.11-customer-delivery-contract.md 5
// (blacklist, planned rider, area / address correction after send).
// ---------------------------------------------------------------------------
/** B2 body: set needs a reason (3 … 200); remove has none. */
export type BlacklistBody = { blacklisted: true; reason: string; approver?: ApproverInput } | { blacklisted: false };
/**
 * Amendment 1 (13.4): B2's answer — `200 CounterCustomer` when set (or removed) at once, or `202 { approval_request,
 * customer }` when a Cashier's set waits for a Manager / Owner (the customer unchanged).
 */
export type BlacklistResult = { kind: 'SET'; customer: CounterCustomer } | { kind: 'ASKED'; request: ApprovalRequest; customer: CounterCustomer };
/** B5: a hand-over candidate row = the live row plus its area, address, charge now and plan (absent from an older server). */
export interface HandoverCandidate extends PosOrderRow {
  delivery_area_id?: string | null;
  delivery_area_name?: string | null;
  delivery_address?: string | null;
  delivery_charge?: Money;
}
/** B3 body. */
export interface PlannedRiderBody { rider_id: string | null; expected_rider_id: string | null }
/** One area / address correction of an order (B4, B6). */
export interface DeliveryCorrection {
  id: string; correction_no: number;
  old_area_id: string; old_area_name: string; new_area_id: string; new_area_name: string;
  old_area_charge: Money; new_area_charge: Money; old_delivery_charge: Money;
  old_address: string; new_address: string; reason: string;
  corrected_by: string; corrected_by_name: string; corrected_at: string;
}
/** B4 body. `expected_new_area_charge` is required when the area changes. */
export interface DeliveryCorrectionBody {
  delivery_area_id: string;
  delivery_address: string;
  reason: string;
  expected: { delivery_area_id: string; delivery_address: string; delivery_charge: Money };
  expected_new_area_charge?: Money;
}
export interface DeliveryCorrectionResult { order: PosOrderRow; correction: DeliveryCorrection; delivery_charge: Money }
