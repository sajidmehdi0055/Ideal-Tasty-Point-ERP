import type { OrderType } from '../order-types';
import type { Money } from '../types';
import type { ShiftBrief } from './sales-types';

/**
 * Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md): the answers of the Sale report and Bill wise, copied
 * from backend/src/pos/domain/sales-list.ts.
 */
export type SaleBy = 'day' | 'month' | 'order_type' | 'shift' | 'cashier';
export type SaleAmount =
  | 'items' | 'discounts' | 'delivery_charges' | 'tax' | 'sale'
  | 'cash' | 'card' | 'credit' | 'with_rider' | 'due' | 'written_off' | 'cancelled_later' | 'earlier_orders' | 'not_paid'
  /** Mahir 11.3: slip − bill of the orders a rider brought back paid digitally on a later day. */
  | 'tax_difference';
export interface SaleLine extends Record<SaleAmount, Money> {
  /** The date, "YYYY-MM", the order type, the shift's or the cashier's id, NO_SHIFT or TOTAL. */
  key: string;
  name: string | null;
  shift: ShiftBrief | null;
  days: number | null;
  shifts: number | null;
  open: boolean;
  orders: number;
  average: Money | null;
  sale_per_day: Money | null;
  by_type: Record<OrderType, Money>;
}
export interface SaleReport {
  by: SaleBy;
  from: string;
  to: string;
  order_type: OrderType | null;
  lines: SaleLine[];
  total: SaleLine;
  server_time: string;
}
export interface SaleFilters {
  by: SaleBy;
  from: string;
  to: string;
  order_type?: OrderType | undefined;
}

export type BillAmount = 'items' | 'discounts' | 'delivery_charges' | 'tax' | 'total';
export interface BillRow extends Record<BillAmount, Money> {
  id: string;
  order_id: string;
  bill_number: number;
  /** Mahir 11.3: the number as printed ("ITP-15240"). */
  bill_label?: string;
  business_date: string;
  paid_at: string;
  order_number: number;
  token_no: number | null;
  order_type: OrderType;
  cashier_name: string;
  payments: { name: string; kind: string; amount: Money }[];
}
export interface BillsReport {
  from: string;
  to: string;
  rows: BillRow[];
  next_cursor: string | null;
  total: Record<BillAmount, Money> & { bills: number };
  cashier_options: { id: string; name: string }[];
  method_options: { id: string; name: string; kind: string }[];
  server_time: string;
}
export interface BillsFilters {
  from: string;
  to: string;
  order_type?: OrderType | undefined;
  method?: string | undefined;
  cashier_id?: string | undefined;
  number?: string | undefined;
}
