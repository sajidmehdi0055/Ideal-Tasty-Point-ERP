import { apiClient } from '../../lib/api-client';
import type { OrderType } from '../pos/order-types';
import type { Money } from '../pos/types';

/** DASH-1 (docs/engineering/dash-1-contract.md 5). A part the caller may not see has no key. */
export type ApprovalType =
  | 'DISCOUNT' | 'CANCEL' | 'REFUND' | 'BLACKLIST' | 'CREDIT' | 'SUPPLIER_PAYMENT' | 'RECIPE' | 'WASTAGE' | 'DEMAND' | 'COUNT';
export type PaymentKind = 'CASH' | 'CARD' | 'BANK' | 'CREDIT' | 'WITH_RIDER' | 'DUE' | 'WRITTEN_OFF' | 'CANCELLED_LATER' | 'EARLIER_ORDERS' | 'TAX_DIFFERENCE';
export interface Totals { total: Money; orders: number; average: Money | null }
export interface CountAmount { count: number; amount: Money }

export interface Sales extends Totals {
  previous: Totals | null;
  change: { total: string | null; orders: string | null; average: string | null };
  discounts: CountAmount;
  cancellations: CountAmount;
  refunds: CountAmount;
  hours: { hour: number; amount: Money; previous: Money | null }[];
  by_order_type: { order_type: OrderType; orders: number; amount: Money; share: string | null }[];
  payments: { kind: PaymentKind; amount: Money; share: string | null }[];
  not_paid: CountAmount;
  top_items: { name: string; size_name: string; quantity: number; amount: Money }[];
  credit: { outstanding: Money; given_today: Money; received_today: Money };
  previous_day?: (Totals & { business_date: string; cash_difference: Money | null }) | null;
}

export interface DrawerTotals { sales: Money; opening: Money; cash_in: Money; cash_out: Money; expected: Money }
export interface Drawers {
  shifts: (DrawerTotals & { shift_id: string; counter_name: string; cashier_name: string })[];
  totals: DrawerTotals;
  collections: Money;
  closed_today: { count: number; difference: Money };
}
export interface Riders {
  out: { rider_id: string; name: string; out_orders: number; outstanding: Money; oldest_handed_at: string | null; next_due_at: string | null;
    /** UI Counter 8: orders he is away with; his return while he still owes for orders and is not away. */
    away_orders: number; returned_at: string | null }[];
  total_out: Money;
  total_debt: Money;
  total: Money;
}

export interface Dashboard {
  server_time: string;
  business_date: string;
  day: { opened_at: string } | null;
  approvals?: { type: ApprovalType; count: number }[];
  /** Not in the overview: the page reads it after the first paint (`getStockAlerts`). */
  minus_stock?: number;
  low_stock?: number;
  sales?: Sales;
  orders_open?: { kitchen: number; ready: number; with_rider: number };
  drawers?: Drawers;
  riders?: Riders;
  supplier?: { we_owe: Money; waiting?: CountAmount };
}

export type Period = 'week' | 'month';
export interface Trend {
  server_time: string;
  period: Period;
  points: { date: string; previous_date: string | null; amount: Money | null; previous: Money | null }[];
  total: Money;
  previous_total: Money;
  change: string | null;
}

export const getDashboard = () => apiClient.get<Dashboard>('/api/dashboard');
export const getStockAlerts = () => apiClient.get<{ minus_stock: number }>('/api/dashboard/stock-alerts');
export const getTrend = (period: Period) => apiClient.get<Trend>(`/api/dashboard/trend?period=${period}`);
