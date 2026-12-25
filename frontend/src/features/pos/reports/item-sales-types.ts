import type { OrderType } from '../order-types';
import type { Money } from '../types';

/**
 * Mahir 8.3 (docs/engineering/mahir-8.3-item-sale-contract.md): the answers of Item sale and of Category and
 * department, copied from backend/src/pos/domain/item-sales.ts.
 */
export type ItemView = 'size' | 'item' | 'order_type' | 'day';
export type CategoryView = 'category' | 'department' | 'day';
export type CategoryGroup = 'category' | 'department';

/** `quantities` and `amounts` follow the report's `columns`; a share is a % ("12.5"), null against a total of 0. */
export interface Figures {
  quantity: number;
  quantity_share: string | null;
  amount: Money;
  amount_share: string | null;
  quantities: number[];
  amounts: Money[];
}
/** An order type or a business date. */
export interface ReportColumn {
  key: string;
  open: boolean;
}
export interface ItemRow extends Figures {
  key: string;
  kind: 'ITEM' | 'DEAL' | 'ADDON';
  name: string;
  size: string | null;
  only_size: boolean;
  /** Names; null = the deals. */
  departments: (string | null)[];
  price: Money | null;
}
/** Its quantity is without its add-ons. */
export interface ItemGroup extends Figures {
  category_id: string;
  name: string;
  departments: (string | null)[];
  rows: ItemRow[];
}
export interface Best {
  name: string;
  quantity: number;
  amount: Money;
  share: string | null;
}
export interface ItemsTotal extends Figures {
  orders: number;
  /** In no other quantity. */
  addon_quantity: number;
}
interface ReportHead {
  from: string;
  to: string;
  order_type: OrderType | null;
  days: number;
  open: boolean;
  columns: ReportColumn[];
  category_options: { id: string; name: string }[];
  department_options: { id: string; name: string }[];
  server_time: string;
}
export interface ItemsReport extends ReportHead {
  view: ItemView;
  groups: ItemGroup[];
  total: ItemsTotal;
  most_sold: Best | null;
  most_earned: Best | null;
  /** Mahir 8.5: the waiter asked for (`id` null = no waiter written; `name` null = not known), else null. */
  waiter?: { id: string | null; name: string | null } | null;
}
export interface CategoryRow extends Figures {
  /** The category's or the department's id; "deals". */
  key: string;
  /** Null = the deals. */
  name: string | null;
  departments: (string | null)[];
  orders: number | null;
  per_order: Money | null;
  top: { name: string; amount: Money }[];
}
export interface CategoriesReport extends ReportHead {
  view: CategoryView;
  group: CategoryGroup;
  categories: CategoryRow[];
  departments: CategoryRow[];
  total: ItemsTotal & { per_order: Money | null };
}

export interface CategoriesFilters {
  view: CategoryView;
  group?: CategoryGroup | undefined;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  department_id?: string | undefined;
}
export interface ItemsFilters {
  view: ItemView;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  department_id?: string | undefined;
  category_id?: string | undefined;
  name?: string | undefined;
  /** Mahir 8.5: a waiter's id, or "none" for the dine-in orders without one. */
  waiter_id?: string | undefined;
}
