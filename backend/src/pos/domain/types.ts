/**
 * POS-1 answer shapes (docs/engineering/pos-1-contract.md 5.2, the contract;
 * the frontend copies them into src/features/pos/types.ts).
 */
export type Money = string;
export type Kind = 'ITEM' | 'DEAL';

export interface SetupRow {
  id: string; name: string; sort_order: number; active: boolean; created_at: string; updated_at: string;
}
/** RCP-1 (rcp-1-prd-0-contract.md 8.2, 8.6): `stock_location_id` = the department's KITCHEN stock location, or null. */
export interface DepartmentRow extends SetupRow { active_item_count: number; stock_location_id: string | null }
/** Mahir parity 1.5 (mahir-1.5-remarks-contract.md 5.1, D-3): a ready note; `name` is the note text the kitchen reads. */
export interface ReadyNoteRow extends SetupRow { name_ur: string | null }
export interface CategoryRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  active_item_count: number;
  created_at: string; updated_at: string;
}
export type NotSellableReason = 'INACTIVE' | 'NOT_AVAILABLE' | 'CATEGORY_INACTIVE' | 'DEPARTMENT_INACTIVE' | 'DEAL_PART_UNAVAILABLE';
export interface MenuItemRow {
  id: string; code: string | null; name: string; name_ur: string | null; kind: Kind;
  category_id: string; category_name: string;
  department_id: string | null; department_name: string | null;
  sort_order: number; active: boolean; available: boolean;
  size_count: number;
  price_from: Money; price_to: Money;
  addon_group_count: number;
  sellable: boolean;
  not_sellable_reason: NotSellableReason | null;
  updated_at: string;
}
export interface MenuSize {
  id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean;
  used_in_deals: number;
}
export interface ItemAddonGroupLink { addon_group_id: string; name: string; name_ur: string | null; sort_order: number; group_active: boolean }
export interface DealOption {
  id: string; size_id: string; item_id: string; item_name: string; size_name: string; price: Money;
  sort_order: number;
  offered: boolean;
}
export interface DealPart {
  id: string; label: string; label_ur: string | null; quantity: number; kind: 'FIXED' | 'CHOICE'; sort_order: number;
  options: DealOption[];
}
export interface MenuItem extends Omit<MenuItemRow, 'size_count' | 'price_from' | 'price_to' | 'addon_group_count'> {
  category_active: boolean; department_active: boolean | null;
  sizes: MenuSize[];
  addon_groups: ItemAddonGroupLink[];
  deal_parts: DealPart[] | null;
  created_at: string;
}
export interface AddonRow { id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean }
export interface AddonGroupRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  item_count: number;
  addons: AddonRow[];
  created_at: string; updated_at: string;
}
export type PriceTarget = 'SIZE' | 'ADDON';
export interface PriceRow {
  target: PriceTarget; id: string;
  parent_id: string; parent_name: string; parent_name_ur: string | null;
  item_kind: Kind | null;
  category_name: string | null;
  name: string; name_ur: string | null;
  price: Money;
  active: boolean;
  parent_active: boolean;
  /** Newest price history row; both null unless the caller holds menu.price (contract O-4). */
  last_changed_at: string | null; last_changed_by_name: string | null;
}
export interface PriceHistoryRow {
  id: string; target: PriceTarget; target_id: string; parent_name: string; name: string;
  old_price: Money | null;
  new_price: Money; source: 'SCREEN' | 'IMPORT';
  changed_by: string; changed_by_name: string | null; changed_at: string;
}
export interface PriceChangeResult {
  menu_version: string;
  changed: { target: PriceTarget; id: string; old_price: Money; new_price: Money }[];
  unchanged: { target: PriceTarget; id: string }[];
  rows: PriceRow[];
}

/** A write's answer and the menu version it raised (or the current one when nothing changed). */
export interface Versioned<T> { value: T; menuVersion: string }
