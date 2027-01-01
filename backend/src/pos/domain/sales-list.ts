import { z } from 'zod';
import { bigintText, cursorParam, timestampText } from '../../inventory/domain/paging.js';
import type { BillNo } from './bill-tax.js';
import { billNoParam } from './order-schemas.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { idSchema } from './schemas.js';
import { range, type ShiftBrief } from './sales-report.js';

/**
 * Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md): the queries, columns and shapes of the Sale report
 * (by day, month, order type, shift, cashier) and Bill wise. Money is a decimal string, computed as integer paisa.
 */
type Money = string;

/* ---------- queries (S-4, 3) ---------- */

export const SALE_BY = ['day', 'month', 'order_type', 'shift', 'cashier'] as const;
export type SaleBy = (typeof SALE_BY)[number];
/** S-4 (PKQ-225): by month at most this many months, both ends included; every other choice at most 31 days. */
export const SALE_REPORT_MAX_MONTHS = 12;

const monthParam = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/, 'must be a month, e.g. "2026-12"');
/** Months since year 0: the distance between two "YYYY-MM". */
const monthNumber = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthText = (number: number) => `${String(Math.floor(number / 12)).padStart(4, '0')}-${String((number % 12) + 1).padStart(2, '0')}`;
/** Every month from `from` to `to`, both included. */
export const monthsBetween = (from: string, to: string): string[] =>
  Array.from({ length: monthNumber(to) - monthNumber(from) + 1 }, (_, index) => monthText(monthNumber(from) + index));
export const monthEnd = (month: string): string => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

const orderType = { order_type: z.enum(ORDER_TYPES).optional() };
export const saleReportQuerySchema = z.discriminatedUnion('by', [
  z.object({ by: z.literal('month'), from: monthParam, to: monthParam, ...orderType }).strict().superRefine((value, ctx) => {
    if (value.from > value.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
    else if (monthNumber(value.to) - monthNumber(value.from) >= SALE_REPORT_MAX_MONTHS) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: `at most ${SALE_REPORT_MAX_MONTHS} months` });
    }
  }),
  range({ by: z.enum(['day', 'order_type', 'shift', 'cashier']), ...orderType }),
]);
export interface SaleReportQuery { by: SaleBy; from: string; to: string; order_type?: OrderType | undefined }

/** Rows of one page of Bill wise. */
export const BILLS_PAGE = 50;
const billFilters = {
  ...orderType, method: idSchema.optional(), cashier_id: idSchema.optional(),
  /** A bill number or an order number; with a mark ('ITP-41', Mahir 11.3) only that bill. */
  number: z.union([bigintText.transform((number): BillNo => ({ mark: null, number })), billNoParam]).optional(),
};
export const billsExportQuerySchema = range(billFilters);
export const billsQuerySchema = range({ ...billFilters, cursor: cursorParam(z.tuple([timestampText, idSchema])).optional() });
export interface BillsQuery {
  from: string; to: string; order_type?: OrderType | undefined; method?: string | undefined; cashier_id?: string | undefined; number?: BillNo | undefined;
  cursor?: [string, string] | undefined;
}

/* ---------- the Sale report ---------- */

/** S-2: what the sale is made of, so that every line adds up; the last six are "not in the drawer" (8.1 D-4; `tax_difference`: Mahir 11.3). */
export const SALE_MONEY = ['cash', 'card', 'credit', 'with_rider', 'due', 'written_off', 'cancelled_later', 'earlier_orders', 'tax_difference'] as const;
/** S-1: the figures of the day report's sales statement. */
export const SALE_FIGURES = ['items', 'discounts', 'delivery_charges', 'tax', 'sale'] as const;
export type SaleAmount = (typeof SALE_MONEY)[number] | (typeof SALE_FIGURES)[number] | 'not_paid';

export interface SaleLine extends Record<SaleAmount, Money> {
  /** The date, the month "YYYY-MM", the order type, the shift's or the cashier's id; NO_SHIFT (S-3); TOTAL. */
  key: string;
  /** The cashier's name (by cashier), else null. */
  name: string | null;
  /** By shift. */
  shift: ShiftBrief | null;
  /** Business days held (by day and month; the total: always) and shifts (by shift and cashier), else null. */
  days: number | null; shifts: number | null;
  /** By day and month: a business day of the line is still open. */
  open: boolean;
  orders: number;
  /** Sale ÷ orders; sale ÷ business days held (S-4). Null without any. */
  average: Money | null; sale_per_day: Money | null;
  /** The sale by order type; not_paid = items of an open day's orders not paid yet: in `items`, never in the sale. */
  by_type: Record<OrderType, Money>;
}
export interface SaleReport {
  by: SaleBy; from: string; to: string; order_type: OrderType | null;
  lines: SaleLine[]; total: SaleLine; server_time: string;
}

/* ---------- Bill wise (S-6) ---------- */

/** The money columns of a bill, in the order of the design. */
export const BILL_AMOUNTS = ['items', 'discounts', 'delivery_charges', 'tax', 'total'] as const;
export type BillAmounts = Record<(typeof BILL_AMOUNTS)[number], Money>;
export interface BillRow extends BillAmounts {
  id: string; order_id: string; bill_number: number; bill_label: string; business_date: string; paid_at: string; order_number: number; token_no: number | null;
  order_type: OrderType;
  /** The cashier of the shift the bill was paid in. */
  cashier_name: string;
  /** Every part of the payment, in its order. */
  payments: { name: string; kind: string; amount: Money }[];
}
export interface BillsReport {
  from: string; to: string; rows: BillRow[]; next_cursor: string | null;
  /** Of every matching bill, not of the page. */
  total: BillAmounts & { bills: number };
  /** For the filters: the cashiers of the range's shifts and the branch's payment methods. */
  cashier_options: { id: string; name: string }[]; method_options: { id: string; name: string; kind: string }[];
  server_time: string;
}
