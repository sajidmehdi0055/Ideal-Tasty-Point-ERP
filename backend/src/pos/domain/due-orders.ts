import { z } from 'zod';
import { money } from './bill-math.js';
import type { Money, OrderType, PosOrderRow } from './order-types.js';
import { customerNameField } from './order-schemas.js';
import { optionalPhone } from './pay-schemas.js';
import { paisa } from './schemas.js';

/**
 * Mahir parity 2.5, Due orders (docs/requirements/mahir-parity/2.2-2.8-order-lists.md, "Due Orders"): the shapes, the
 * query and the pure sums. Read only: nothing here receives money (the existing Receive bill and credit collection
 * do, with their own permissions).
 *
 * What is "due" (existing data only; due-orders-sql.ts reads it):
 * - UNPAID_ORDER: an order with no bill (any business day), not cancelled whole, not written off, amount > 0; its
 *   amount is the Done list's `due` (order-list-sql.ts: the hand-over's amount while OUT with a rider unpaid, else
 *   the order's money now). Includes orders out with a rider unpaid and orders whose credit approval waits. Its age
 *   runs from the order's time.
 * - CREDIT_BILL / OPENING_BALANCE: the customer credit ledger. A customer's outstanding is the ledger balance
 *   (unchanged rule). Which bills it is made of: each CHARGE (a credit part of a bill) less the REVERSALs of its own
 *   refunds, and the OPENING balance; the customer's COLLECTIONs are taken against the OLDEST first (entry order).
 *   The parts still open are the due items, aged from their ledger time. The sum of a customer's items always
 *   equals his outstanding; only the split by age depends on "oldest first" (a display rule, owner to confirm).
 * - An advance (negative balance) is no due item. `customers_due` counts distinct customers among the items (an
 *   unpaid order without a customer counts in the orders and amounts, not in `customers_due`).
 */

export type DueKind = 'UNPAID_ORDER' | 'CREDIT_BILL' | 'OPENING_BALANCE';
export type CustomerType = 'INDIVIDUAL' | 'BUSINESS';

/** What the screen needs to lead an unpaid order to its own payment (Receive bill, or the rider's return). */
interface OpenOrder extends Pick<PosOrderRow, 'token_no' | 'table_name' | 'payment_state' | 'pending_approval' | 'rider_id' | 'in_due_since' | 'business_day_id'> {
  /** UI Counter 7: who put the order in Due orders (`in_due_since` set). */
  due_by_name: string | null;
}

/** One due item (from due-orders-sql.ts). `days`: whole days since `at` (rounded down). */
export interface DueItem {
  kind: DueKind; order_id: string | null; order_number: number | null; order_type: OrderType | null;
  customer_id: string | null; customer_name: string | null; customer_phone: string | null; customer_type: CustomerType | null;
  credit_limit: Money | null; at: string; days: number; amount: Money;
  /** An UNPAID_ORDER only. */
  open?: OpenOrder;
}

export const DUE_BUCKETS = [
  { key: '0-7', from_days: 0, to_days: 7 }, { key: '8-30', from_days: 8, to_days: 30 },
  { key: '31-60', from_days: 31, to_days: 60 }, { key: '60+', from_days: 61, to_days: null },
] as const;
export type DueBucketKey = typeof DUE_BUCKETS[number]['key'];
export const bucketOf = (days: number): DueBucketKey => (days <= 7 ? '0-7' : days <= 30 ? '8-30' : days <= 60 ? '31-60' : '60+');

export interface DueAgingAmounts { '0-7': Money; '8-30': Money; '31-60': Money; '60+': Money }
export interface DueBucket { key: DueBucketKey; from_days: number; to_days: number | null; amount: Money; count: number }

/** GET /api/pos/due-orders/summary: the five cards. */
export interface DueSummary {
  orders_due: number; customers_due: number; amount_due: Money;
  older_than_30_amount: Money; older_than_30_count: number;
  oldest: { kind: DueKind; order_number: number | null; days: number; customer_name: string | null } | null;
  server_time: string;
}

/** An unpaid order of a customer row: paid as an order, never as a credit collection. */
export interface DueOpenOrder extends OpenOrder { id: string; order_number: number; order_type: OrderType; customer_id: string | null;
  customer_name: string | null; customer_phone: string | null; at: string; due: Money;
}

/** One row of GET /api/pos/due-orders?group=… (customer: the customer's phone, type and credit limit; else null). */
export interface DueGroupRow {
  key: string | null; label: string | null;
  customer_id: string | null; phone: string | null; customer_type: CustomerType | null; credit_limit: Money | null;
  orders: number; amount_due: Money; oldest_days: number; aging: DueAgingAmounts;
  /** group=customer: what a credit collection may settle (bills on credit, the opening balance), and the unpaid orders, oldest first. */
  credit_due?: Money; unpaid_orders?: DueOpenOrder[];
}
export interface DueGroups {
  group: DueGroup; rows: DueGroupRow[]; total: { orders: number; amount_due: Money }; server_time: string;
}

/** GET /api/pos/due-orders/aging. */
export interface DueAging { buckets: DueBucket[]; total: Money; count: number; server_time: string }

export const DUE_GROUPS = ['customer', 'order_type', 'customer_type'] as const;
export type DueGroup = typeof DUE_GROUPS[number];
export const dueGroupsQuerySchema = z.object({ group: z.enum(DUE_GROUPS).default('customer') }).strict();
/** UI Counter 7, POST /api/pos/orders/:id/due: the name (needed when the order has none) and phone of who owes it. */
export const putInDueSchema = z.object({ customer_name: customerNameField, customer_phone: optionalPhone }).strict();
export type PutInDueInput = z.infer<typeof putInDueSchema>;
export const dueEmptyQuerySchema = z.object({}).strict();

const sum = (items: DueItem[]) => items.reduce((total, item) => total + paisa(item.amount), 0n);
/** The oldest first: most days, then the earliest time, then the order number. */
const older = (a: DueItem, b: DueItem) => b.days - a.days || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) || (a.order_number ?? 0) - (b.order_number ?? 0);

function agingOf(items: DueItem[]): DueAgingAmounts {
  const amounts = { '0-7': 0n, '8-30': 0n, '31-60': 0n, '60+': 0n };
  for (const item of items) amounts[bucketOf(item.days)] += paisa(item.amount);
  return { '0-7': money(amounts['0-7']), '8-30': money(amounts['8-30']), '31-60': money(amounts['31-60']), '60+': money(amounts['60+']) };
}

export function dueSummary(items: DueItem[], serverTime: string): DueSummary {
  const old = items.filter(item => item.days > 30);
  const oldest = [...items].sort(older)[0];
  return {
    orders_due: items.length, customers_due: new Set(items.flatMap(item => (item.customer_id ? [item.customer_id] : []))).size,
    amount_due: money(sum(items)), older_than_30_amount: money(sum(old)), older_than_30_count: old.length,
    oldest: oldest ? { kind: oldest.kind, order_number: oldest.order_number, days: oldest.days, customer_name: oldest.customer_name } : null,
    server_time: serverTime,
  };
}

export function dueAging(items: DueItem[], serverTime: string): DueAging {
  return {
    buckets: DUE_BUCKETS.map(bucket => {
      const mine = items.filter(item => bucketOf(item.days) === bucket.key);
      return { key: bucket.key, from_days: bucket.from_days, to_days: bucket.to_days, amount: money(sum(mine)), count: mine.length };
    }),
    total: money(sum(items)), count: items.length, server_time: serverTime,
  };
}

const openOrder = (item: DueItem): DueOpenOrder[] => (item.open && item.order_id && item.order_number !== null && item.order_type
  ? [{ id: item.order_id, order_number: item.order_number, order_type: item.order_type, customer_id: item.customer_id,
    customer_name: item.customer_name, customer_phone: item.customer_phone, at: item.at, due: item.amount, ...item.open }] : []);

/** Rows by the group's key (no customer / no type / an opening balance's order type: key null), largest amount first. */
export function dueGroups(items: DueItem[], group: DueGroup, serverTime: string): DueGroups {
  const keyOf = (item: DueItem): string | null =>
    (group === 'customer' ? item.customer_id : group === 'order_type' ? item.order_type : item.customer_type);
  const byKey = new Map<string | null, DueItem[]>();
  for (const item of items) byKey.set(keyOf(item), [...(byKey.get(keyOf(item)) ?? []), item]);
  const rows: DueGroupRow[] = [...byKey.entries()].map(([key, mine]) => {
    const first = mine[0]!;
    const customer = group === 'customer' && key !== null;
    return {
      key, label: group === 'customer' ? (customer ? first.customer_name : null) : key,
      customer_id: customer ? key : null, phone: customer ? first.customer_phone : null,
      customer_type: customer ? first.customer_type : null, credit_limit: customer ? first.credit_limit : null,
      orders: mine.length, amount_due: money(sum(mine)), oldest_days: Math.max(...mine.map(item => item.days)), aging: agingOf(mine),
      ...(group === 'customer' ? { credit_due: money(sum(mine.filter(item => item.kind !== 'UNPAID_ORDER'))), unpaid_orders: mine.flatMap(openOrder) } : {}),
    };
  });
  rows.sort((a, b) => {
    const diff = paisa(b.amount_due) - paisa(a.amount_due);
    return diff > 0n ? 1 : diff < 0n ? -1 : (a.key ?? '') < (b.key ?? '') ? -1 : (a.key ?? '') > (b.key ?? '') ? 1 : 0;
  });
  return { group, rows, total: { orders: items.length, amount_due: money(sum(items)) }, server_time: serverTime };
}
