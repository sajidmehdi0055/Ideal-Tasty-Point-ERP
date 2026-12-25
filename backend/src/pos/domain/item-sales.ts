import { z } from 'zod';
import { searchParam } from '../../inventory/domain/paging.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { range } from './sales-report.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 8.3 (docs/engineering/mahir-8.3-item-sale-contract.md): the queries and shapes of Item sale and of Category and
 * department. Money is a decimal string, computed as integer paisa; a share is a % with one decimal, null against 0.
 */
type Money = string;

/** The "department" of the deals (I-3), in filters and answers. */
export const DEALS = 'deals';
/** I-2 (PKQ-226, Q-1): on both pages, in their print and in their CSV. */
export const CATEGORY_NOTE = 'Category aaj ke menu ke mutabiq hai. Item ki category badli ho to us ki purani sale bhi nayi category mein dikhti hai.';
/** I-4 (PKQ-226, Q-2). */
export const ADDON_NOTE = 'Add-on ka Rs total mein shamil hai, us ki tadaad kisi total mein nahi.';

export const ITEM_VIEWS = ['size', 'item', 'order_type', 'day'] as const;
export type ItemView = (typeof ITEM_VIEWS)[number];
export const CATEGORY_VIEWS = ['category', 'department', 'day'] as const;
export type CategoryView = (typeof CATEGORY_VIEWS)[number];
export type CategoryGroup = 'category' | 'department';

const filters = { order_type: z.enum(ORDER_TYPES).optional(), department_id: z.union([z.literal(DEALS), idSchema]).optional() };
/** Mahir 8.5 (T-7): the dine-in orders of one waiter, or of none. */
export const NO_WAITER = 'none';
export const itemsQuerySchema = range({
  view: z.enum(ITEM_VIEWS), ...filters, category_id: idSchema.optional(), name: searchParam.optional(), waiter_id: z.union([z.literal(NO_WAITER), idSchema]).optional(),
});
export const categoriesQuerySchema = range({ view: z.enum(CATEGORY_VIEWS), group: z.enum(['department', 'category']).optional(), ...filters })
  .superRefine((value, ctx) => {
    if (value.group !== undefined && value.view !== 'day') ctx.addIssue({ code: 'custom', path: ['group'], message: 'group goes with view=day only' });
  });

export interface ItemFilters {
  from: string; to: string; order_type?: OrderType | undefined; department_id?: string | undefined; category_id?: string | undefined; name?: string | undefined;
  /** Item sale only (Mahir 8.5). */
  waiter_id?: string | undefined;
}
export interface ItemsQuery extends ItemFilters { view: ItemView }
export interface CategoriesQuery extends Omit<ItemFilters, 'category_id' | 'name'> { view: CategoryView; group?: CategoryGroup | undefined }

/** `quantities` and `amounts` follow the report's `columns` (order types or days; without columns they are empty). */
export interface Figures {
  quantity: number; quantity_share: string | null; amount: Money; amount_share: string | null; quantities: number[]; amounts: Money[];
}
/** An order type, or a business date (`open`: its day is still open). */
export interface ReportColumn { key: string; open: boolean }
/** Department names as they are today; null = the deals. */
export type Departments = (string | null)[];

export interface ItemRow extends Figures {
  key: string; kind: 'ITEM' | 'DEAL' | 'ADDON';
  name: string;
  /** View "item" and add-ons: null. */
  size: string | null;
  /** The item has this one size only: the page writes "—". */
  only_size: boolean;
  departments: Departments;
  /** Rs ÷ quantity (I-7). */
  price: Money | null;
}
/** A category of today (I-2) with its rows; its quantity is without the add-ons (I-4), as `quantity_share` of an add-on is null. */
export interface ItemGroup extends Figures { category_id: string; name: string; departments: Departments; rows: ItemRow[] }
export interface Best { name: string; quantity: number; amount: Money; share: string | null }
export interface Option { id: string; name: string }
interface ReportHead {
  from: string; to: string; order_type: OrderType | null; days: number; open: boolean; columns: ReportColumn[];
  category_options: Option[]; department_options: Option[]; server_time: string;
}
/** `orders`: different orders with a quantity above 0 in the report (I-5); `addon_quantity` is in no other quantity. */
export interface ItemsTotal extends Figures { orders: number; addon_quantity: number }
export interface ItemsReport extends ReportHead {
  view: ItemView; groups: ItemGroup[]; total: ItemsTotal;
  /** Mahir 8.5: the waiter asked for (`id` null = orders with none; `name` null = not a waiter of this branch), else null. */
  waiter: { id: string | null; name: string | null } | null;
  /** Of items and deals, an item's sizes together. */
  most_sold: Best | null; most_earned: Best | null;
}

export interface CategoryRow extends Figures {
  /** The category's or the department's id; DEALS. */
  key: string; name: string | null;
  /** Of a category. */
  departments: Departments;
  /** I-5; by day null. */
  orders: number | null; per_order: Money | null;
  /** The two items or deals with the most Rs. */
  top: { name: string; amount: Money }[];
}
export interface CategoriesReport extends ReportHead {
  view: CategoryView; group: CategoryGroup;
  /** Most Rs first, the deals' department last. By day only the group asked for has rows; for view "department" only departments. */
  categories: CategoryRow[]; departments: CategoryRow[];
  total: ItemsTotal & { per_order: Money | null };
}
