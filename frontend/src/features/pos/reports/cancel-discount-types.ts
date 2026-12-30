import type { OrderType } from '../order-types';
import type { Money } from '../types';

/**
 * Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md): the answers of "Cancellations" and
 * "Discounts", copied from backend/src/pos/domain/cancel-discount.ts. No answer holds a customer's name, phone or address.
 */
export type CancelView = 'summary' | 'items' | 'drafts';
export type DiscountView = 'summary' | 'orders';
/** A discount or cancellation nobody was asked for: "Khud". */
export const SELF = 'self';

export interface Person {
  id: string;
  name: string;
}
interface Head {
  from: string;
  to: string;
  /** Business dates held in the range, and whether one of them is still open. */
  days: number;
  open: boolean;
  server_time: string;
}
export interface Totals {
  /** Different orders: the rows of a table can add up to more than the total. */
  orders: number;
  /** Items cancelled, or discounts given. */
  count: number;
  amount: Money;
  share: string | null;
  per_order: Money | null;
}
export interface GroupRow extends Totals {
  /** The user, the reason, the order type, the date; `yes` / `no` (made); `self`. */
  key: string;
  name: string | null;
}
interface Paged<T> {
  rows: T[];
  next_cursor: string | null;
}

interface CancelHead extends Head {
  people: Person[];
  order_type: OrderType | null;
  /** Cancelled after the newest day closed, before another was opened: in no day and in no figure. */
  pending: { orders: number; amount: Money } | null;
}
export interface CancelSummary extends CancelHead {
  view: 'summary';
  total: Totals;
  whole_orders: number;
  part_orders: number;
  made: { amount: Money; share: string | null };
  written_orders: number;
  written_share: string | null;
  /** Unpaid orders cancelled after their own business day was closed; `dates` = those days. */
  late: { orders: number; amount: Money; dates: string[] };
  by_person: GroupRow[];
  by_reason: GroupRow[];
  by_made: GroupRow[];
  by_type: GroupRow[];
}
export interface CancelledItem {
  id: string;
  order_id: string;
  order_number: number;
  token_no: number | null;
  order_type: OrderType;
  cancelled_at: string;
  whole: boolean;
  item: string;
  size: string | null;
  quantity: number;
  amount: Money;
  made: boolean;
  by: string;
  /** Null = "Khud". */
  approved_by: string | null;
  reason: string;
  minutes: number;
  late: boolean;
  refunded: boolean;
}
export interface CancelItems extends CancelHead, Paged<CancelledItem> {
  view: 'items';
  total: { lines: number; orders: number; items: number; amount: Money };
}
export interface DeletedDraft {
  id: string;
  deleted_at: string;
  counter: string;
  order_type: OrderType;
  table: string | null;
  items: { quantity: number; name: string; size: string | null }[];
  amount: Money;
  held_by: string;
  deleted_by: string;
  other_person: boolean;
  minutes: number;
}
export interface DeletedDrafts extends Head, Paged<DeletedDraft> {
  view: 'drafts';
  people: Person[];
  total: { drafts: number; amount: Money };
  most: { name: string; drafts: number } | null;
  other_person: number;
}
export type CancellationsReport = CancelSummary | CancelItems | DeletedDrafts;
export interface CancellationsFilters {
  view: CancelView;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  scope?: 'whole' | 'items' | undefined;
  made?: 'yes' | 'no' | undefined;
  by?: string | undefined;
}

interface DiscountsHead extends Head {
  order_type: OrderType | null;
  givers: Person[];
  approvers: Person[];
  /** The total is the Sale report's Discount: no person and no "muft" is chosen. */
  is_sale_total: boolean;
}
export interface DiscountsSummary extends DiscountsHead {
  view: 'summary';
  total: Totals;
  /** The Sale report's Items, and the discount's share of it in %, two decimals. */
  sale_items: Money;
  sale_share: string | null;
  free: { orders: number; amount: Money };
  by_giver: GroupRow[];
  by_approver: GroupRow[];
  by_reason: GroupRow[];
  by_type: GroupRow[];
  by_day: GroupRow[];
}
export interface DiscountRow {
  id: string;
  order_id: string;
  order_number: number;
  token_no: number | null;
  order_type: OrderType;
  given_at: string;
  /** Null = the whole bill. */
  item: string | null;
  size: string | null;
  base: Money;
  kind: 'AMOUNT' | 'PERCENT';
  value: string;
  amount: Money;
  free: boolean;
  by: string;
  approved_by: string | null;
  reason: string;
}
export interface DiscountOrders extends DiscountsHead, Paged<DiscountRow> {
  view: 'orders';
  total: { discounts: number; orders: number; amount: Money };
}
export type DiscountsReport = DiscountsSummary | DiscountOrders;
export interface DiscountsFilters {
  view: DiscountView;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  free?: 'yes' | undefined;
  by?: string | undefined;
  approved_by?: string | undefined;
}
