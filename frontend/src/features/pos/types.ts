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
export interface DepartmentRow extends SetupRow { active_item_count: number } // active ITEM items in it
export interface CategoryRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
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
  used_in_deals: number; // active options of active parts of active deals using this size
}
export interface ItemAddonGroupLink { addon_group_id: string; name: string; name_ur: string | null; sort_order: number; group_active: boolean }
export interface DealOption {
  id: string; size_id: string; item_id: string; item_name: string; size_name: string; price: Money; // the size's own price, for information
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
  created_at: string;
}
export interface AddonRow { id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean }
export interface AddonGroupRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  item_count: number; // active links
  addons: AddonRow[]; // all add-ons of the group, active first
  created_at: string; updated_at: string;
}
export interface PriceRow {
  // the price grid (5.6)
  target: 'SIZE' | 'ADDON'; id: string;
  parent_id: string; parent_name: string; parent_name_ur: string | null; // item / deal, or add-on group
  item_kind: Kind | null; // SIZE only
  category_name: string | null; // SIZE only
  name: string; name_ur: string | null; // size or add-on
  price: Money;
  active: boolean; // the row itself
  parent_active: boolean;
  last_changed_at: string | null; last_changed_by_name: string | null; // newest history row; both null without menu.price (O-4)
}
export interface PriceHistoryRow {
  id: string; target: 'SIZE' | 'ADDON'; target_id: string; parent_name: string; name: string;
  old_price: Money | null; // null = first price (record created)
  new_price: Money; source: 'SCREEN' | 'IMPORT';
  changed_by: string; changed_by_name: string | null; changed_at: string;
}

// ---------------------------------------------------------------------------
// The selling menu (5.3): GET /api/pos/menu.
// ---------------------------------------------------------------------------
export interface SellingSize { id: string; name: string; name_ur: string | null; price: Money }
export interface SellingDealOption {
  size_id: string; item_id: string; item_name: string; item_name_ur: string | null;
  size_name: string; size_name_ur: string | null; department_id: string; addon_group_ids: string[];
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
}
export interface SellingCategory { id: string; name: string; name_ur: string | null; items: SellingItem[] }
export interface SellingAddon { id: string; name: string; name_ur: string | null; price: Money }
export interface SellingAddonGroup { id: string; name: string; name_ur: string | null; addons: SellingAddon[] }
export interface SellingMenu {
  menu_version: string;
  departments: { id: string; name: string }[];
  categories: SellingCategory[];
  addon_groups: SellingAddonGroup[];
}

// ---------------------------------------------------------------------------
// Request bodies (5.4–5.6).
// ---------------------------------------------------------------------------
export interface SetupInput { name: string; sort_order?: number }
export interface SetupPatch { name?: string; sort_order?: number; active?: boolean }
export interface CategoryInput { name: string; name_ur?: string | null; sort_order?: number }
export interface CategoryPatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean }

export interface SizeInput { name: string; name_ur?: string | null; price: Money; sort_order?: number }
export interface CreateItem {
  kind: 'ITEM'; code?: string | null; name: string; name_ur?: string | null;
  category_id: string; department_id: string; sort_order?: number;
  // exactly one of:
  sizes?: SizeInput[]; // 1 … 20, names unique (ignoring case)
  price?: Money; // → one size "Regular"
  addon_group_ids?: string[]; // 0 … 20, active groups
}
export interface DealPartInput {
  id?: string; // PUT only: an existing active part of this deal (kept, edited); absent = new part
  label: string; label_ur?: string | null; quantity: number; kind: 'FIXED' | 'CHOICE';
  option_size_ids: string[]; // FIXED exactly 1; CHOICE 2 … 30; each once; sizes of ITEM items, active, item active
}
export interface CreateDeal {
  kind: 'DEAL'; code?: string | null; name: string; name_ur?: string | null;
  category_id: string; sort_order?: number;
  price: Money; // → its one size "Regular"
  parts: DealPartInput[]; // 1 … 20
}
export interface ItemPatch {
  code?: string | null; name?: string; name_ur?: string | null; category_id?: string;
  department_id?: string; sort_order?: number; active?: boolean;
}
export interface SizePatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean }

export interface AddonInput { name: string; name_ur?: string | null; price: Money; sort_order?: number }
export interface AddonGroupInput { name: string; name_ur?: string | null; sort_order?: number; addons?: AddonInput[] }
export interface AddonGroupPatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean }
export interface AddonPatch { name?: string; name_ur?: string | null; sort_order?: number; active?: boolean }

export type PriceTarget = 'SIZE' | 'ADDON';
export interface PriceChange { target: PriceTarget; id: string; price: Money; expected_price: Money }
export interface PriceChangeResult {
  menu_version: string;
  changed: { target: PriceTarget; id: string; old_price: Money; new_price: Money }[];
  unchanged: { target: PriceTarget; id: string }[];
  rows: PriceRow[];
}
/** Extra fields of `409 PRICE_CHANGED`. */
export interface PriceChangedTarget { target: PriceTarget; id: string; current_price: Money }
