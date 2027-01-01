import type { OrderType } from '../order-types';
import type { Money } from '../types';

/** Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md): the answer of Menu engineering, copied from backend/src/pos/domain/menu-engineering.ts. */
export type MenuView = 'summary' | 'items';
/** Sells and earns; sells only; earns only; neither. */
export type MenuGroup = 'STAR' | 'SELLS' | 'EARNS' | 'NEITHER';
/** ALONE: the only item its category compares, so it is in none of the four. */
export type MenuPlace = MenuGroup | 'ALONE';
export type GroupFilter = MenuPlace | 'APART';
export interface MenuEngineeringFilters {
  view: MenuView;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  /** A category's id or "deals". */
  category_id?: string | undefined;
  /** With the view "items" only. */
  group?: GroupFilter | undefined;
}

export interface MenuFigures {
  quantity: number;
  sale: Money;
  cost: Money;
  cost_pct: string | null;
  profit: Money;
  /** Of the whole report's profit; null when that is 0 or less. */
  share: string | null;
  profit_each: Money | null;
}
export interface MenuRow {
  key: string;
  kind: 'ITEM' | 'DEAL';
  category_id: string;
  category: string;
  name: string;
  size: string | null;
  only_size: boolean;
  /** NOTHING_LEFT: everything cancelled, only Rs of an old cancellation are left. */
  state: 'KNOWN' | 'NO_RECIPE' | 'NO_RATE' | 'NOTHING_LEFT';
  quantity: number;
  sale: Money;
  price: Money | null;
  /** This and the next four: null without a known cost. */
  cost: Money | null;
  cost_pct: string | null;
  profit_each: Money | null;
  profit: Money | null;
  share: string | null;
  /** Null = apart. */
  group: MenuPlace | null;
  previous_group: MenuPlace | 'NEW' | 'NOT_SOLD' | null;
}
export interface MenuCategory extends MenuFigures {
  key: string;
  name: string;
  items: number;
  counts: Record<MenuPlace, number>;
  /** The lines of the chart. */
  sells_from: number;
  earns_from: Money;
}
export interface MenuEngineeringReport {
  view: MenuView;
  from: string;
  to: string;
  order_type: OrderType | null;
  category_id: string | null;
  group: GroupFilter | null;
  days: number;
  open: boolean;
  category_options: { id: string; name: string }[];
  /** The days "Pichli muddat" is of: `days` of the `wanted` ones; null = none. */
  previous: { from: string; to: string; days: number; wanted: number } | null;
  /** Of the rows with a known cost. */
  totals: MenuFigures & { items: number; no_recipe: number; no_rate: number; profit_pct: string | null };
  /** `rows`: the keys of its rows, most profit first. */
  groups: { key: MenuPlace; items: number; profit: Money; share: string | null; rows: string[] }[];
  categories: MenuCategory[];
  rows: MenuRow[];
  apart: { items: number; sale: Money };
  /** Of the whole report, whatever category or group is shown. */
  addons: { sale: Money; cost: Money | null; profit: Money | null; without_cost: number; rows: { key: string; name: string }[] };
  /** Of the whole report: Item sale's total, and the bills' tax in it; every other figure is without that tax. */
  item_sale: Money;
  tax: Money;
  server_time: string;
}
