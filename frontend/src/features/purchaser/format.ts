import { formatQuantity, karachiDayKey } from '../../lib/format';
import { parseQuantity, QUANTITY_DECIMALS } from '../stock/quantity';

/**
 * Dates, money and quantities of the purchaser screens (pur-1-contract 6.2,
 * 8.1, 13.3 – 13.6). Quantities and money are decimal strings end to end;
 * client arithmetic (line amounts, totals, "to buy") uses BigInt millionths,
 * the server stays the final authority (amounts are computed in PostgreSQL).
 */

const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Asia/Karachi "today" as YYYY-MM-DD (the server measures the window there). */
export function karachiToday(now: Date = new Date()): string {
  return karachiDayKey(now);
}

/** Pure calendar arithmetic on YYYY-MM-DD (no time zone involved). */
export function addDays(day: string, days: number): string {
  const match = PLAIN_DATE.exec(day);
  if (!match) return day;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

export function isPlainDate(value: string): boolean {
  const match = PLAIN_DATE.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value;
}

/** How many days back a purchase may be dated (owner PKQ-79 / O-3: "sirf 1-2 din purani"). */
export const BACK_DATE_DAYS = 2;

/**
 * The purchase date window (contract 6.2 point 5): Asia/Karachi today − 2 to
 * today, never before the PO's order date. `earliest > latest` when the PO is
 * dated in the future (the server answers PO_NOT_STARTED).
 */
export function purchaseDateWindow(orderDate: string, now: Date = new Date()): { earliest: string; latest: string } {
  const latest = karachiToday(now);
  const twoBack = addDays(latest, -BACK_DATE_DAYS);
  return { earliest: orderDate > twoBack ? orderDate : twoBack, latest };
}

/** "13 Dec 2026" for a plain date. */
export function formatDay(value: string): string {
  const match = PLAIN_DATE.exec(value);
  if (!match) return value;
  return `${match[3]} ${MONTHS[Number(match[2]) - 1] ?? match[2]} ${match[1]}`;
}

/** "12 Dec" — short form used in the price hints of 13.3. */
export function formatShortDay(value: string): string {
  const match = PLAIN_DATE.exec(value);
  if (!match) return value;
  return `${match[3]} ${MONTHS[Number(match[2]) - 1] ?? match[2]}`;
}

/** Quantity as shown ("2.5", "1,200"). */
export function qty(value: string): string {
  return formatQuantity(value).text;
}

const SCALE = 10n ** BigInt(QUANTITY_DECIMALS);
const GROUPING = new Intl.NumberFormat('en-US');

/** Money string → "4,600" or "4,600.50" (rupees; the server sends two decimals). */
export function money(value: string): string {
  const parsed = parseQuantity(value);
  if (parsed === null) return value;
  return moneyFromMillionths(parsed);
}

/** Millionths → rupees rounded half away from zero to 2 decimals, shown with grouping. */
export function moneyFromMillionths(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const cents = (absolute + 5000n) / 10000n;
  const whole = cents / 100n;
  const fraction = cents % 100n;
  const text = `${GROUPING.format(whole)}${fraction === 0n ? '' : `.${fraction.toString().padStart(2, '0')}`}`;
  return negative ? `−${text}` : text;
}

/** quantity × rate in millionths, rounded to the cent like the server's round(q × r, 2). */
export function lineAmount(quantity: bigint, rate: bigint): bigint {
  const product = quantity * rate; // millionths²
  const centsScale = SCALE * 10000n; // → cents
  const cents = (product + centsScale / 2n) / centsScale;
  return cents * 10000n;
}

/** Quantity input: up to 12 digits and 6 decimals, above zero, at most 1 000 000 (contract 6.2 point 2). */
export const QUANTITY_PATTERN = /^\d{1,12}(\.\d{1,6})?$/;
/** Rate input: up to 9 digits and 2 decimals, above zero, at most 100 000 000. */
export const RATE_PATTERN = /^\d{1,9}(\.\d{1,2})?$/;
export const MAX_QUANTITY = 1_000_000n * SCALE;
export const MAX_RATE = 100_000_000n * SCALE;

export function checkQuantity(text: string): { value: bigint } | { error: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!QUANTITY_PATTERN.test(trimmed)) return { error: 'Use a plain number, up to 6 decimals, e.g. 2.5.' };
  const value = parseQuantity(trimmed);
  if (value === null || value <= 0n) return { error: 'Must be above zero.' };
  if (value > MAX_QUANTITY) return { error: 'At most 1,000,000.' };
  return { value };
}

export function checkRate(text: string): { value: bigint } | { error: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (!RATE_PATTERN.test(trimmed)) return { error: 'Use rupees with up to 2 decimals, e.g. 450 or 450.50.' };
  const value = parseQuantity(trimmed);
  if (value === null || value <= 0n) return { error: 'Must be above zero.' };
  if (value > MAX_RATE) return { error: 'At most 100,000,000.' };
  return { value };
}

/** max(a − b, 0) on decimal strings, for display. */
export function minusFloor(a: string, b: string): bigint {
  const x = parseQuantity(a) ?? 0n;
  const y = parseQuantity(b) ?? 0n;
  return x > y ? x - y : 0n;
}
