import { z } from 'zod';
import { cursorParam, dateParam, limitParam, timestampText } from '../../inventory/domain/paging.js';
import type { Money, OrderType, PaymentState } from './order-types.js';

/** CRM-1 (docs/engineering/crm-1-customer-page-contract.md 2, 3): the reads of one customer's page. */
export const CUSTOMER_ORDERS_PAGE = 20;
export const TOP_DISHES = 5;

/** R-3: calendar days in Asia/Karachi, both or neither (neither = all). */
const period = { from: dateParam.optional(), to: dateParam.optional() };
const wholePeriod = (value: { from?: string | undefined; to?: string | undefined }) =>
  (value.from === undefined) === (value.to === undefined) && (value.from === undefined || value.from <= value.to!);
const PERIOD_MESSAGE = { message: 'Send both from and to, from not after to', path: ['from'] };

export const customerPeriodSchema = z.object(period).strict().refine(wholePeriod, PERIOD_MESSAGE);
export type CustomerPeriod = z.infer<typeof customerPeriodSchema>;
export const customerOrdersSchema = z.object({
  ...period, limit: limitParam.default(CUSTOMER_ORDERS_PAGE), cursor: cursorParam(z.tuple([timestampText, z.uuid()])).optional(),
}).strict().refine(wholePeriod, PERIOD_MESSAGE);
export type CustomerOrdersQuery = z.infer<typeof customerOrdersSchema>;

/** Which parts the caller may see (R-1, R-2); the others are null, `spend` and `average` are left out. */
export interface CustomerPageRights { orders: boolean; spend: boolean; complaints: boolean; reviews: boolean; bookings: boolean;
  /** CRM-3: `person` null = every call, else only this user's. */
  calls: { person: string | null } | null }

export interface CustomerDish { menu_item_id: string; name: string; orders: number; quantity: number }
export interface CustomerPageSummary {
  /** `order_count`, `spend`, `average` and `dishes` in the period; the first and last order of all time. */
  orders: { order_count: number; spend?: Money; average?: Money | null; first_order_at: string | null; last_order_at: string | null; dishes: CustomerDish[] } | null;
  complaints: { count: number } | null;
  reviews: { count: number } | null;
  bookings: { count: number } | null;
  calls: { count: number } | null;
}

export interface CustomerOrderItem { item_name: string; size_name: string; quantity: number }
export interface CustomerOrderRow {
  id: string; order_number: number; order_type: OrderType; order_reference: string | null; created_at: string;
  /** The Orders list's amount (PKQ-231) and state. */
  grand_total: Money; payment_state: PaymentState;
  /** A part of its bill is on credit; the money given back of its bill ("0.00": none). */
  on_credit: boolean; refunded: Money;
  /** Without deal parts, less the cancelled quantity; an order cancelled whole keeps what was ordered. */
  items: CustomerOrderItem[];
}
