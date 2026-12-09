import { karachiDayKey } from '../../../lib/format';
import { parseQuantity, QUANTITY_DECIMALS, QUANTITY_INPUT_PATTERN } from '../quantity';

const SCALE = 10n ** BigInt(QUANTITY_DECIMALS);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PLAIN_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's Asia/Karachi business date as "2026-12-09" (ADR-0009 A-01). */
export function todayKarachi(now: Date = new Date()): string {
  return karachiDayKey(now);
}

/** A plain calendar date "2026-12-05" → "05 Dec 2026" (no time zone involved). */
export function formatPlainDate(value: string): string {
  const match = PLAIN_DATE.exec(value);
  if (!match) return value;
  const [, year, month, day] = match;
  return `${day} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

export function isPlainDate(value: string): boolean {
  const match = PLAIN_DATE.exec(value);
  if (!match) return false;
  const [, y, m, d] = match.map(Number) as [number, number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d && y > 0;
}

/**
 * The server's decimal-string rule for pack_quantity and rate: up to 12
 * digits and 6 decimals, above zero. Returns the value in millionths, or an
 * error text for the field.
 */
export function checkPositiveDecimal(text: string, emptyMessage: string): { value: bigint } | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { error: emptyMessage };
  const value = QUANTITY_INPUT_PATTERN.test(trimmed) ? parseQuantity(trimmed) : null;
  if (value === null) return { error: 'Use a plain number with up to 12 digits and up to 6 decimals, e.g. 2.5.' };
  if (value <= 0n) return { error: 'Must be above zero.' };
  return { value };
}

/** a × b for two millionths values, rounded half away from zero to 6 decimals (server: round(…, 6)). */
export function multiplyQuantities(a: bigint, b: bigint): bigint {
  const product = a * b;
  const negative = product < 0n;
  const absolute = negative ? -product : product;
  const rounded = (absolute + SCALE / 2n) / SCALE;
  return negative ? -rounded : rounded;
}

/** Index from a server message such as "lines[2]: item is inactive". */
export function lineIndexFromMessage(message: string): number | null {
  const match = /^lines\[(\d+)\]/.exec(message);
  return match ? Number(match[1]) : null;
}
