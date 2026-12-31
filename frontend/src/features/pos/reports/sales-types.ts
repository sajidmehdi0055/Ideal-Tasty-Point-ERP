import type { OrderType } from '../order-types';
import type { Money } from '../types';

/**
 * Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md): the answers of the sales reports, copied from
 * backend/src/pos/domain/sales-report.ts. Percentages are plain text ("23.5", "-9.1"); null = "—".
 */
export interface ReportDay {
  id: string;
  business_date: string;
  status: 'OPEN' | 'CLOSED';
  opened_at: string;
  closed_at: string | null;
}
export interface ZSales {
  orders: number;
  items_sent: Money;
  cancelled: Money;
  items: Money;
  discounts: Money;
  delivery_charges: Money;
  tax: Money;
  sale: Money;
  share: string | null;
  average: Money | null;
}
export interface PaymentRow {
  kind: 'METHOD' | 'WITH_RIDER' | 'DUE' | 'WRITTEN_OFF' | 'CANCELLED_LATER' | 'EARLIER_ORDERS' | 'TAX_DIFFERENCE';
  name: string | null;
  method_kind: 'CASH' | 'CARD' | 'ONLINE' | 'BANK' | 'CREDIT' | null;
  count: number;
  amount: Money;
}
export interface CancelRow {
  orders: number;
  made: Money;
  not_made: Money;
  total: Money;
}
export interface CashParts {
  opening: Money;
  cash_sales: Money;
  collections: Money;
  other_in: Money;
  rider_change_back: Money;
  rider_debt: Money;
  refunds: Money;
  expenses: Money;
  handover: Money;
  other_out: Money;
  rider_change_out: Money;
  expected: Money;
}
export interface ShiftBrief {
  shift_id: string;
  business_date: string;
  counter_id: string;
  counter_name: string;
  cashier_id: string;
  cashier_name: string;
  status: 'OPEN' | 'CLOSED';
}
export interface ZReport {
  from: string;
  to: string;
  days: ReportDay[];
  chosen: boolean;
  shift_count: number;
  shift_options: ShiftBrief[];
  total: ZSales;
  by_order_type: (ZSales & { order_type: OrderType })[];
  refunds: Money;
  payments: PaymentRow[];
  not_paid: { orders: number; amount: Money } | null;
  /** The tax in `total.tax` that the bills do not have (Mahir 11.3). */
  slip_tax_difference: Money;
  cancelled: { whole: CancelRow; part: CancelRow; total: CancelRow };
  cash: CashParts & {
    expenses_by_head: { head_id: string; head_name: string; net: Money }[];
    counted: Money | null;
    difference: Money | null;
    closed_difference: Money | null;
    open_shifts: number;
  };
  departments: { department_id: string | null; name: string | null; quantity: number; amount: Money; share: string | null }[];
  departments_total: { quantity: number; amount: Money };
  server_time: string;
}
export interface RegisterRow extends ShiftBrief, CashParts {
  opened_at: string;
  closed_at: string | null;
  closed_by_name: string | null;
  sale_cash: Money;
  sale_card: Money;
  sale_credit: Money;
  sale: Money;
  counted: Money | null;
  difference: Money | null;
  close_note: string | null;
  reviewed_by_name: string | null;
  review_note: string | null;
}
export interface RegistersReport {
  from: string;
  to: string;
  days: ReportDay[];
  rows: RegisterRow[];
  totals: CashParts & { sale_cash: Money; sale_card: Money; sale_credit: Money; sale: Money; counted: Money | null; difference: Money | null };
  shift_options: ShiftBrief[];
  with_rider: { orders: number; amount: Money };
  server_time: string;
}
export interface PackFigures {
  sale: Money;
  orders: number;
  average: Money | null;
  by_type: Record<OrderType, number>;
}
export type PackRowKey = 'sale' | OrderType | 'orders' | 'average';
export interface LastYearRow {
  sale: Money;
  sale_change: string | null;
  orders: number;
  orders_change: string | null;
}
export interface PackReport {
  date: string;
  status: 'OPEN' | 'CLOSED' | null;
  week_date: string;
  month_date: string | null;
  day: PackFigures | null;
  week: PackFigures | null;
  month: PackFigures | null;
  changes: { key: PackRowKey; week: string | null; month: string | null }[];
  month_to_date: {
    from: string;
    to: string;
    days: number;
    by_type: { order_type: OrderType; orders: number; per_day: string | null }[];
    orders: number;
    orders_per_day: string | null;
    sale: Money;
    sale_per_day: Money | null;
    average: Money | null;
  };
  last_year: null | { date: string; day: LastYearRow; month_to_date: LastYearRow };
  server_time: string;
}

export interface ZReportFilters {
  from: string;
  to: string;
  shift_id?: string | undefined;
  cashier_id?: string | undefined;
}
export interface RegistersFilters {
  from: string;
  to: string;
  status?: 'OPEN' | 'CLOSED' | undefined;
  counter_id?: string | undefined;
  cashier_id?: string | undefined;
  only_difference?: 'true' | undefined;
}
