import { z } from 'zod';
import { DEALS, type Departments, type Figures, type ItemsTotal, type Option, type ReportColumn } from './item-sales.js';
import { signedPaisa } from './bill-math.js';
import { ORDER_TYPES, type OrderType } from './order-types.js';
import { addDays, addMoney, average, change, perDay, range, share, subtractMoney, averageOf, rupees, whole, type Fraction } from './sales-report.js';
import { idSchema } from './schemas.js';

/**
 * Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md): the queries, shapes and arithmetic of the sale by hour.
 * An hour is the clock hour 0 to 23 (Asia/Karachi) in which the order was written. Money is a decimal string.
 */
type Money = string;

export const HOUR_VIEWS = ['order_type', 'usual', 'category', 'item', 'day'] as const;
export type HourView = (typeof HOUR_VIEWS)[number];
export const MEASURES = ['amount', 'quantity'] as const;
export type Measure = (typeof MEASURES)[number];

/** H-1, H-2: on the page, in its print and in its CSV. */
export const HOUR_NOTE = 'Ghanta = jis waqt order likha gaya; baad mein add hui cheez aur baad mein mila paisa bhi usi ghante mein hai. Raat 12 ke baad ke orders usi din mein ginte hain jis din ka hisaab khula tha.';

/** Only the category and the item view know items: the item filters and the measure go with them; the usual day is compared with one day. */
export const hoursQuerySchema = range({
  view: z.enum(HOUR_VIEWS), order_type: z.enum(ORDER_TYPES).optional(), department_id: z.union([z.literal(DEALS), idSchema]).optional(), category_id: idSchema.optional(),
  measure: z.enum(MEASURES).optional(),
}).superRefine((value, ctx) => {
  const query = value as unknown as HoursQuery;
  if (query.view === 'usual' && query.from !== query.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'view=usual takes one day' });
  if (query.view === 'category' || query.view === 'item') return;
  for (const key of ['department_id', 'category_id', 'measure'] as const) {
    if (query[key] !== undefined) ctx.addIssue({ code: 'custom', path: [key], message: `${key} goes with view=category or view=item only` });
  }
});
export interface HoursQuery {
  view: HourView; from: string; to: string; order_type?: OrderType | undefined; department_id?: string | undefined; category_id?: string | undefined; measure?: Measure | undefined;
}

/* ---------- the hours of a report (H-2) ---------- */

export const HOURS_OF_DAY = 24;
/** An hour with orders; `own` = written on the date of its own business day, not after its midnight. */
export interface WrittenHour { hour: number; own: boolean }
/**
 * H-2: from the earliest hour of an order written on its own day's date, on past midnight, to the last hour with an
 * order. Only orders written after midnight: from the earliest of them.
 */
export function hourRows(written: readonly WrittenHour[]): number[] {
  if (written.length === 0) return [];
  const own = written.filter(x => x.own);
  const start = Math.min(...(own.length > 0 ? own : written).map(x => x.hour));
  const last = Math.max(...written.map(x => (x.hour - start + HOURS_OF_DAY) % HOURS_OF_DAY));
  return Array.from({ length: last + 1 }, (_, index) => (start + index) % HOURS_OF_DAY);
}

const suffix = (hour: number) => (hour % HOURS_OF_DAY < 12 ? 'AM' : 'PM');
const clockHour = (hour: number) => (hour % 12 === 0 ? 12 : hour % 12);
/** "9–10 AM", "11 AM–12 PM", "12–1 AM", as on the page. */
export const hourText = (hour: number): string =>
  `${clockHour(hour)}${suffix(hour) === suffix(hour + 1) ? '' : ` ${suffix(hour)}`}–${clockHour(hour + 1)} ${suffix(hour + 1)}`;

/* ---------- the cards (H-6) ---------- */

/** What an hour (or a row) is measured by. */
export interface Weighted { hour: number; orders: number; sale: Money }
const RUSH_HOURS = 4;
const compare = (a: Money, b: Money) => { const difference = signedPaisa(a) - signedPaisa(b); return difference === 0n ? 0 : difference < 0n ? -1 : 1; };
/** The first of the largest by `of` (a tie: the earlier). */
export const largest = <T>(list: readonly T[], of: (x: T) => Money): T | null => list.reduce<T | null>((best, x) => (best === null || compare(of(x), of(best)) > 0 ? x : best), null);
export const smallest = <T>(list: readonly T[], of: (x: T) => Money): T | null => list.reduce<T | null>((best, x) => (best === null || compare(of(x), of(best)) < 0 ? x : best), null);

export interface Rush { first: number; last: number; sale: Money; share: string | null }
/** The four hours in a row with the highest sale; none with fewer than four hours with orders. */
export function rushOf(rows: readonly Weighted[]): Rush | null {
  if (rows.filter(x => x.orders > 0).length < RUSH_HOURS) return null;
  const windows = rows.slice(0, rows.length - RUSH_HOURS + 1).map((x, index) => ({ first: x.hour, last: rows[index + RUSH_HOURS - 1]!.hour, sale: addMoney(rows.slice(index, index + RUSH_HOURS).map(y => y.sale)) }));
  const best = largest(windows, x => x.sale)!;
  return { ...best, share: share(best.sale, addMoney(rows.map(x => x.sale))) };
}

/* ---------- shapes ---------- */

interface HoursHead {
  from: string; to: string; order_type: OrderType | null;
  /** Business dates held in the range, and whether one of them is still open. */
  days: number; open: boolean; server_time: string;
}

/** `amounts` follow the report's `columns` (order types or days); `per_day` = sale ÷ days held (view "day"). */
export interface HourFigures { orders: number; sale: Money; share: string | null; average: Money | null; per_day: Money | null; amounts: Money[] }
export interface HourRow extends HourFigures { hour: number }
/** Views "order_type" and "day": the Sale report's sale and orders by hour (H-3). */
export interface HourSale extends HoursHead {
  view: 'order_type' | 'day'; columns: ReportColumn[]; rows: HourRow[]; total: HourFigures;
  busiest: HourRow | null; quietest: HourRow | null; rush: Rush | null;
  /** View "day". */
  best_day: { date: string; sale: Money } | null;
}

/** H-5; null = "—". The usual figures are averages: orders with one decimal, money to the paisa. */
export interface Compared { orders: number | null; usual_orders: string | null; orders_change: string | null; sale: Money | null; usual_sale: Money | null; difference: Money | null; change: string | null }
export interface UsualRow extends Compared {
  hour: number;
  /** Running totals to this hour ("Ab tak"). */
  so_far: Money | null; usual_so_far: Money | null; so_far_change: string | null;
}
export interface HourUsual extends HoursHead {
  view: 'usual'; rows: UsualRow[]; total: Compared;
  /** To the current hour while the day is open, else the whole day: for the cards. */
  so_far: Compared;
  /** The business dates the usual day is the average of, oldest first; none: every usual figure is null. */
  usual_dates: string[];
  /** The hour of now while the day is open and it is one of the rows. */
  current_hour: number | null;
  /** The hour furthest above and below the usual, among the hours that are over. */
  best: UsualRow | null; worst: UsualRow | null;
}

/** A category, or an item, deal or add-on (I-4) with its category's name; its columns are the report's `hours`. */
export interface HourItemRow extends Figures { key: string; category_id: string; kind: 'CATEGORY' | 'ITEM' | 'DEAL' | 'ADDON'; name: string; category_name: string; departments: Departments }
/** Views "category" and "item": Item sale's figures by hour (H-4). */
export interface HourItems extends HoursHead {
  view: 'category' | 'item'; measure: Measure; hours: number[]; rows: HourItemRow[]; total: ItemsTotal;
  category_options: Option[]; department_options: Option[];
  /** The largest row that is no add-on, with its own busiest hour, and the busiest hour of all, by the measure. */
  top: { name: string; quantity: number; amount: Money; hour: number } | null;
  busiest: { hour: number; quantity: number; amount: Money } | null;
}
export type HoursReport = HourSale | HourUsual | HourItems;

/* ---------- the usual day (H-5) ---------- */

const USUAL_WEEKS = 4;
/** The same weekday in the four weeks before, oldest first. */
export const usualDates = (date: string): string[] => Array.from({ length: USUAL_WEEKS }, (_, index) => addDays(date, (index - USUAL_WEEKS) * 7));

/** Orders and sale: of the day itself, or the sum over the usual days. */
export interface OrdersAndSale { orders: number; sale: Money }
const NOTHING: OrdersAndSale = { orders: 0, sale: '0.00' };
export const addSales = (list: readonly OrdersAndSale[]): OrdersAndSale => ({ orders: list.reduce((sum, x) => sum + x.orders, 0), sale: addMoney(list.map(x => x.sale)) });
/** (now − usual) ÷ usual in %; "—" also for 0 against a usual of 0. */
const changeOf = (now: Fraction | null, usual: Fraction | null) => (usual === null || usual.top === 0n ? null : change(now, usual));

/** `now` null: the hour is still to come; `days` 0: there is no usual day. */
export function compared(now: OrdersAndSale | null, usual: OrdersAndSale, days: number): Compared {
  const usualSale = average(usual.sale, days);
  return {
    orders: now?.orders ?? null, usual_orders: perDay(usual.orders, days),
    orders_change: changeOf(now && whole(now.orders), days > 0 ? { top: BigInt(usual.orders), bottom: BigInt(days) } : null),
    sale: now?.sale ?? null, usual_sale: usualSale, difference: now === null || usualSale === null ? null : subtractMoney(now.sale, usualSale),
    change: changeOf(now && rupees(now.sale), averageOf(usual.sale, days)),
  };
}

export interface UsualInput {
  hours: readonly number[]; day: ReadonlyMap<number, OrdersAndSale>; usual: ReadonlyMap<number, OrdersAndSale>; days: number;
  /** Hours from the midnight the open day began with until now; null when the day is closed. */
  now: number | null;
}
/** H-5: every hour against the usual one, with the running totals; on an open day the later hours have the usual only. */
export function compareHours({ hours, day, usual, days, now }: UsualInput): Pick<HourUsual, 'rows' | 'total' | 'so_far' | 'current_hour' | 'best' | 'worst'> {
  const start = hours[0] ?? 0;
  const last = hours.reduce((found, hour, index) => (day.has(hour) ? index : found), -1);
  // An order can be a moment younger than "now": its hour has begun.
  const current = now === null ? null : now - start;
  const reached = current === null ? hours.length - 1 : Math.min(Math.max(current, last), hours.length - 1);
  const of = (map: ReadonlyMap<number, OrdersAndSale>, list: readonly number[]) => addSales(list.map(hour => map.get(hour) ?? NOTHING));
  const rows = hours.map((hour, index): UsualRow => {
    const begun = index <= reached;
    const until = hours.slice(0, index + 1);
    const soFar = compared(begun ? of(day, until) : null, of(usual, until), days);
    return { hour, ...compared(begun ? of(day, [hour]) : null, of(usual, [hour]), days), so_far: soFar.sale, usual_so_far: soFar.usual_sale, so_far_change: soFar.change };
  });
  const over = rows.filter((x, index) => x.difference !== null && (current === null || index < current));
  const [best, worst] = [largest(over, x => x.difference!), smallest(over, x => x.difference!)];
  return {
    rows, total: compared(of(day, hours), of(usual, hours), days), so_far: compared(of(day, hours), of(usual, hours.slice(0, reached + 1)), days),
    current_hour: current === null ? null : hours[current] ?? null,
    best: best && signedPaisa(best.difference!) > 0n ? best : null, worst: worst && signedPaisa(worst.difference!) < 0n ? worst : null,
  };
}
