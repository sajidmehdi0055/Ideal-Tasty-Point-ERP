import { z } from 'zod';
import { dateParam } from '../../inventory/domain/paging.js';
import { money, signedPaisa } from './bill-math.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md): the queries, shapes and arithmetic of the Z-report,
 * the registers and the daily pack. Money is a decimal string, computed as integer paisa; percentages and averages
 * are rounded (half away from zero) for display only.
 */
type Money = string;

/* ---------- queries (3, D-9) ---------- */

/** D-9: a range is at most this many days, both ends included. */
export const SALES_REPORT_MAX_DAYS = 31;
const DAY_MS = 86_400_000;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** from and to (both required) + `more`; at most `maxDays` days (Mahir 9.3: the rider hub allows more). */
export const range = <T extends z.ZodRawShape>(more: T, maxDays = SALES_REPORT_MAX_DAYS) => z.object({ from: dateParam, to: dateParam, ...more }).strict()
  .superRefine((value, ctx) => {
    const { from, to } = value as unknown as { from: string; to: string };
    if (from > to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
    else if ((at(to) - at(from)) / DAY_MS >= maxDays) {
      ctx.addIssue({ code: 'custom', path: ['to'], message: `at most ${maxDays} days` });
    }
  });
export const zReportQuerySchema = range({ shift_id: idSchema.optional(), cashier_id: idSchema.optional() });
export type ZReportQuery = { from: string; to: string; shift_id?: string | undefined; cashier_id?: string | undefined };
export const registersQuerySchema = range({
  status: z.enum(['OPEN', 'CLOSED']).optional(), counter_id: idSchema.optional(), cashier_id: idSchema.optional(),
  only_difference: z.enum(['true', 'false']).optional().transform(value => value === 'true'),
});
export type RegistersQuery = {
  from: string; to: string; status?: 'OPEN' | 'CLOSED' | undefined; counter_id?: string | undefined; cashier_id?: string | undefined; only_difference: boolean;
};
export const packQuerySchema = z.object({ date: dateParam.optional() }).strict();

/* ---------- arithmetic (D-7, D-8) ---------- */

/** a / b rounded half away from zero to an integer (b > 0). */
function divide(a: bigint, b: bigint): bigint {
  const negative = a < 0n;
  const abs = negative ? -a : a;
  const rounded = (2n * abs + b) / (2n * b);
  return negative ? -rounded : rounded;
}
/** Tenths as text: 235n -> "23.5", -91n -> "-9.1". */
function tenths(value: bigint): string {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 10n}.${abs % 10n}`;
}
/** Σ of money strings (negative ones too). */
export const addMoney = (values: readonly Money[]): Money => money(values.reduce((sum, value) => sum + signedPaisa(value), 0n));
export const subtractMoney = (a: Money, b: Money): Money => money(signedPaisa(a) - signedPaisa(b));

/** The part's share of the whole in %, one decimal; null when the whole is 0. */
export function share(part: Money, whole: Money): string | null {
  const w = signedPaisa(whole);
  return w <= 0n ? null : tenths(divide(signedPaisa(part) * 1000n, w));
}
/** The same with two decimals, for a share of a few tenths of a percent (Mahir 8.6). */
export function fineShare(part: Money, whole: Money): string | null {
  const w = signedPaisa(whole);
  return w <= 0n ? null : money(divide(signedPaisa(part) * 10_000n, w));
}
/** Average per count, to the paisa; null without a count. */
export const average = (total: Money, count: number): Money | null => (count > 0 ? money(divide(signedPaisa(total), BigInt(count))) : null);
/** Orders per day, one decimal; null without a day. */
export const perDay = (orders: number, days: number): string | null => (days > 0 ? tenths(divide(BigInt(orders) * 10n, BigInt(days))) : null);

/** A figure as an exact fraction, so that an average is compared before it is rounded. */
export interface Fraction { top: bigint; bottom: bigint }
export const whole = (value: number | bigint): Fraction => ({ top: BigInt(value), bottom: 1n });
export const rupees = (value: Money): Fraction => ({ top: signedPaisa(value), bottom: 1n });
export const averageOf = (total: Money, count: number): Fraction | null => (count > 0 ? { top: signedPaisa(total), bottom: BigInt(count) } : null);

/** D-7: (a − b) / b in %, one decimal; null ("—") when either is missing or b is 0, except 0 against 0: "0.0". */
export function change(a: Fraction | null, b: Fraction | null): string | null {
  if (a === null || b === null) return null;
  if (b.top === 0n) return a.top === 0n ? '0.0' : null;
  const top = a.top * b.bottom - b.top * a.bottom;
  const bottom = b.top * a.bottom;
  return tenths(bottom < 0n ? divide(-top * 1000n, -bottom) : divide(top * 1000n, bottom));
}

/* ---------- dates of the pack (D-7) ---------- */

export const addDays = (date: string, days: number): string => new Date(at(date) + days * DAY_MS).toISOString().slice(0, 10);
const real = (year: number, month: number, day: string): string | null => {
  const text = `${year}-${String(month).padStart(2, '0')}-${day}`;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(text) ? text : null;
};
/** The same date a month before; null when that month has no such date (31 March). */
export function monthBefore(date: string): string | null {
  const [year, month] = [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
  return month === 1 ? real(year - 1, 12, date.slice(8)) : real(year, month - 1, date.slice(8));
}
/** The same date a year before; null for 29 February. */
export const yearBefore = (date: string): string | null => real(Number(date.slice(0, 4)) - 1, Number(date.slice(5, 7)), date.slice(8));
/** The dates from the 1st of the month to `date`. */
export const monthToDate = (date: string): string[] =>
  Array.from({ length: Number(date.slice(8)) }, (_, index) => `${date.slice(0, 8)}${String(index + 1).padStart(2, '0')}`);

/* ---------- shapes ---------- */

export interface ReportDay { id: string; business_date: string; status: 'OPEN' | 'CLOSED'; opened_at: string; closed_at: string | null }

/** items = as sent − cancelled; average null without an order; share null without a sale. */
export interface ZSales {
  orders: number; items_sent: Money; cancelled: Money; items: Money; discounts: Money; delivery_charges: Money; tax: Money; sale: Money;
  share: string | null; average: Money | null;
}
/** TAX_DIFFERENCE: Mahir 11.3 (contract 6), an order handed over at the cash total and received digitally on a later day of the range. */
export type PaymentRowKind = 'METHOD' | 'WITH_RIDER' | 'DUE' | 'WRITTEN_OFF' | 'CANCELLED_LATER' | 'EARLIER_ORDERS' | 'TAX_DIFFERENCE';
export interface PaymentRow {
  kind: PaymentRowKind; name: string | null; method_kind: 'CASH' | 'CARD' | 'ONLINE' | 'BANK' | 'CREDIT' | null; count: number; amount: Money;
}
export interface CancelRow { orders: number; made: Money; not_made: Money; total: Money }

/** The parts of a drawer: expected = opening + the + parts − the − parts. Expenses are net of their corrections. */
export interface CashParts {
  opening: Money; cash_sales: Money; collections: Money; other_in: Money; rider_change_back: Money; rider_debt: Money;
  refunds: Money; expenses: Money; handover: Money; other_out: Money; rider_change_out: Money; expected: Money;
}
export const CASH_IN_PARTS = ['opening', 'cash_sales', 'collections', 'other_in', 'rider_change_back', 'rider_debt'] as const;
export const CASH_OUT_PARTS = ['refunds', 'expenses', 'handover', 'other_out', 'rider_change_out'] as const;
export const CASH_PARTS = [...CASH_IN_PARTS, ...CASH_OUT_PARTS, 'expected'] as const satisfies readonly (keyof CashParts)[];

export interface ShiftBrief {
  shift_id: string; business_date: string; counter_id: string; counter_name: string; cashier_id: string; cashier_name: string; status: 'OPEN' | 'CLOSED';
}
export interface ZReport {
  from: string; to: string; days: ReportDay[];
  /** True when a shift or a cashier is chosen (D-3). */
  chosen: boolean;
  shift_count: number;
  /** Every shift of the range, for the two filters. */
  shift_options: ShiftBrief[];
  total: ZSales; by_order_type: (ZSales & { order_type: OrderType })[];
  /** Made on these days, never taken off the sale. */
  refunds: Money;
  /** Adds up to total.sale (D-4). */
  payments: PaymentRow[];
  /** Orders of an open day without a bill: their items are in `items`, never in the sale. */
  not_paid: { orders: number; amount: Money } | null;
  /** Mahir 11.3: the tax in `total.tax` that the bills do not have (slip at the cash rate, received by a digital payment on a later day of the range). */
  slip_tax_difference: Money;
  cancelled: { whole: CancelRow; part: CancelRow; total: CancelRow };
  cash: CashParts & {
    expenses_by_head: { head_id: string; head_name: string; net: Money }[];
    /** counted and difference: null while a shift is open; closed_difference: of the closed shifts. */
    counted: Money | null; difference: Money | null; closed_difference: Money | null; open_shifts: number;
  };
  /** department_id null = deals. */
  departments: { department_id: string | null; name: string | null; quantity: number; amount: Money; share: string | null }[];
  departments_total: { quantity: number; amount: Money };
  server_time: string;
}

export interface RegisterRow extends ShiftBrief, CashParts {
  opened_at: string; closed_at: string | null; closed_by_name: string | null;
  sale_cash: Money; sale_card: Money; sale_credit: Money; sale: Money;
  counted: Money | null; difference: Money | null; close_note: string | null; reviewed_by_name: string | null; review_note: string | null;
}
export interface RegistersReport {
  from: string; to: string; days: ReportDay[]; rows: RegisterRow[];
  /** Sums of the rows shown; counted and difference of the closed ones. */
  totals: CashParts & { sale_cash: Money; sale_card: Money; sale_credit: Money; sale: Money; counted: Money | null; difference: Money | null };
  /** The range's shifts, for the counter and cashier filters. */
  shift_options: ShiftBrief[];
  /** The range's money that is in no shift, whatever the filters. */
  with_rider: { orders: number; amount: Money };
  server_time: string;
}

export interface PackFigures { sale: Money; orders: number; average: Money | null; by_type: Record<OrderType, number> }
export type PackRowKey = 'sale' | OrderType | 'orders' | 'average';
export interface PackReport {
  date: string; status: 'OPEN' | 'CLOSED' | null;
  week_date: string; month_date: string | null;
  day: PackFigures | null; week: PackFigures | null; month: PackFigures | null;
  changes: { key: PackRowKey; week: string | null; month: string | null }[];
  month_to_date: {
    from: string; to: string; days: number; by_type: { order_type: OrderType; orders: number; per_day: string | null }[];
    orders: number; orders_per_day: string | null; sale: Money; sale_per_day: Money | null; average: Money | null;
  };
  /** null unless every business day of the month so far has its business day a year before. */
  last_year: null | { date: string; day: LastYearRow; month_to_date: LastYearRow };
  server_time: string;
}
export interface LastYearRow { sale: Money; sale_change: string | null; orders: number; orders_change: string | null }

/* ---------- the pack from the figures of each date ---------- */

export interface DateSales { sale: Money; by_type: Partial<Record<OrderType, number>>; orders: number; status: 'OPEN' | 'CLOSED' }

export function sumFigures(list: readonly DateSales[]): PackFigures {
  const orders = list.reduce((sum, x) => sum + x.orders, 0);
  const sale = addMoney(list.map(x => x.sale));
  return {
    sale, orders, average: average(sale, orders),
    by_type: Object.fromEntries(ORDER_TYPES.map(type => [type, list.reduce((sum, x) => sum + (x.by_type[type] ?? 0), 0)])) as Record<OrderType, number>,
  };
}
export const PACK_ROWS: readonly PackRowKey[] = ['sale', ...ORDER_TYPES, 'orders', 'average'];
const fractionOf = (figures: PackFigures | null, key: PackRowKey): Fraction | null => {
  if (!figures) return null;
  if (key === 'sale') return rupees(figures.sale);
  if (key === 'average') return averageOf(figures.sale, figures.orders);
  return whole(key === 'orders' ? figures.orders : figures.by_type[key]);
};

/** Every date the pack of `date` reads. */
export function packDates(date: string): string[] {
  const month = monthToDate(date);
  return [...new Set([...month, addDays(date, -7), monthBefore(date), ...month.map(yearBefore)].filter((x): x is string => x !== null))];
}

/** D-7. `sales` holds only the dates that have a business day. */
export function buildPack(date: string, sales: ReadonlyMap<string, DateSales>): Omit<PackReport, 'server_time'> {
  const on = (wanted: string | null): PackFigures | null => {
    const found = wanted === null ? undefined : sales.get(wanted);
    return found ? sumFigures([found]) : null;
  };
  const weekDate = addDays(date, -7);
  const monthDate = monthBefore(date);
  const [day, week, month] = [on(date), on(weekDate), on(monthDate)];
  const held = monthToDate(date).filter(x => sales.has(x));
  const soFar = sumFigures(held.map(x => sales.get(x)!));
  const before = held.map(yearBefore);
  let lastYear: PackReport['last_year'] = null;
  if (day && before.every(x => x !== null && sales.has(x))) {
    const dayBefore = on(yearBefore(date))!;
    const monthOf = sumFigures(before.map(x => sales.get(x!)!));
    const row = (now: PackFigures, then: PackFigures): LastYearRow => ({
      sale: then.sale, sale_change: change(rupees(now.sale), rupees(then.sale)), orders: then.orders, orders_change: change(whole(now.orders), whole(then.orders)),
    });
    lastYear = { date: yearBefore(date)!, day: row(day, dayBefore), month_to_date: row(soFar, monthOf) };
  }
  return {
    date, status: sales.get(date)?.status ?? null, week_date: weekDate, month_date: monthDate, day, week, month,
    changes: PACK_ROWS.map(key => ({ key, week: change(fractionOf(day, key), fractionOf(week, key)), month: change(fractionOf(day, key), fractionOf(month, key)) })),
    month_to_date: {
      from: `${date.slice(0, 8)}01`, to: date, days: held.length,
      by_type: ORDER_TYPES.map(type => ({ order_type: type, orders: soFar.by_type[type], per_day: perDay(soFar.by_type[type], held.length) })),
      orders: soFar.orders, orders_per_day: perDay(soFar.orders, held.length), sale: soFar.sale, sale_per_day: average(soFar.sale, held.length),
      average: soFar.average,
    },
    last_year: lastYear,
  };
}
