/**
 * POS-1 answer shapes (docs/engineering/pos-1-contract.md 5.2, the contract;
 * the frontend copies them into src/features/pos/types.ts).
 */
import type { CategoryColor } from './schemas.js';
import type { SellTiming } from './timing.js';

export type Money = string;
export type Kind = 'ITEM' | 'DEAL';

export interface SetupRow {
  id: string; name: string; sort_order: number; active: boolean; created_at: string; updated_at: string;
}
/** RCP-1 (rcp-1-prd-0-contract.md 8.2, 8.6): `stock_location_id` = the department's KITCHEN stock location, or null. */
export interface DepartmentRow extends SetupRow { active_item_count: number; stock_location_id: string | null }
/** Mahir parity 1.5 (mahir-1.5-remarks-contract.md 5.1, D-3): a ready note; `name` is the note text the kitchen reads. */
export interface ReadyNoteRow extends SetupRow { name_ur: string | null }
/** Mahir parity 9.4: a customer group; `customer_count` = the customers who have it (also while it is switched off). */
export interface CustomerGroupRow extends SetupRow { customer_count: number }
/**
 * Mahir parity 3.1 (mahir-3.1-variants-categories-contract.md D-1, D-5): a variant; `items_using` = active items with
 * an active size linked to it.
 */
export interface VariantRow extends ReadyNoteRow { letter: string | null; items_using: number }
/** Mahir 9.2 (mahir-9.2-halls-bookings-contract.md 7): a hall, a table with its hall and seats, a waiter with his active halls. */
export interface HallRow extends SetupRow { active_table_count: number }
export interface TableRow extends SetupRow { hall_id: string | null; hall_name: string | null; seats: number | null }
export interface WaiterRow extends SetupRow { halls: { id: string; name: string }[] }
export interface CategoryRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  /** Mahir 3.1 (D-6): one of the 10 colour keys (CATEGORY_COLORS), or null. */
  color: CategoryColor | null;
  /** Mahir 3.4 (D-1): the category's selling days and hours, or null (always). */
  timing: SellTiming | null;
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
  /** Mahir 3.1 (D-3): the variant the size is linked to, or null. */
  variant_id: string | null;
  used_in_deals: number;
}
export interface ItemAddonGroupLink { addon_group_id: string; name: string; name_ur: string | null; sort_order: number; group_active: boolean }
export interface DealOption {
  id: string; size_id: string; item_id: string; item_name: string; size_name: string; price: Money;
  /** Mahir 3.2 (D-3): added to the order when this option is chosen, per unit ("0.00": nothing; a FIXED part: always "0.00"). */
  extra_price: Money;
  sort_order: number;
  offered: boolean;
}
export interface DealPart {
  id: string; label: string; label_ur: string | null; quantity: number; kind: 'FIXED' | 'CHOICE'; sort_order: number;
  options: DealOption[];
}
export interface MenuItem extends Omit<MenuItemRow, 'size_count' | 'price_from' | 'price_to' | 'addon_group_count'> {
  category_active: boolean; department_active: boolean | null;
  /** Mahir 3.4 (D-1, D-2): the item's or deal's OWN selling days and hours (null: its category's apply, or none). */
  timing: SellTiming | null;
  /** The item's own preparation time in minutes; null = the general kitchen limit (always null on a deal). */
  prep_minutes: number | null;
  sizes: MenuSize[];
  addon_groups: ItemAddonGroupLink[];
  deal_parts: DealPart[] | null;
  created_at: string;
}
export interface AddonRow { id: string; name: string; name_ur: string | null; price: Money; sort_order: number; active: boolean }
export interface AddonGroupRow {
  id: string; name: string; name_ur: string | null; sort_order: number; active: boolean;
  /** Mahir 3.3 (D-1): at least / at most this many of its add-ons on a line (max null = no limit). */
  min_select: number; max_select: number | null;
  item_count: number;
  /** Mahir 3.3 (D-2): the items that offer the group now (active links), in id order. */
  item_ids: string[];
  addons: AddonRow[];
  created_at: string; updated_at: string;
}
/** Mahir 3.2 (D-3): DEAL_OPTION = a deal choice option's extra amount. */
export type PriceTarget = 'SIZE' | 'ADDON' | 'DEAL_OPTION';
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

/** Mahir 3.1 (D-4): "Link sizes by name": how many unlinked item sizes match an active variant (preview) or were linked (apply). */
export interface LinkSizesResult { count: number }
/** Mahir 3.1 (D-7): the categories of a reorder request after it, in the order given. */
export interface CategoryOrderResult { rows: CategoryRow[] }

/** A write's answer and the menu version it raised (or the current one when nothing changed). */
export interface Versioned<T> { value: T; menuVersion: string }
