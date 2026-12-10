import type { Money } from './types';

/**
 * Menu money (contract 5.1, 8.4): decimal strings with two decimals on the
 * wire ("1250.00"), never JSON numbers, and no floating-point arithmetic here:
 * values are held as BigInt paisa (1 rupee = 100 paisa).
 */

/** What the server accepts for a price (0 … 9 999 999.99, at most two decimals). */
export const MONEY_INPUT_PATTERN = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/;

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;
const GROUPING = new Intl.NumberFormat('en-US');

/** Paisa of a decimal string ("1250.5" → 125050n); null when it is not a plain non-negative decimal with ≤ 2 decimals. */
export function toPaisa(text: string): bigint | null {
  const match = DECIMAL.exec(text.trim());
  if (!match) return null;
  const [, whole = '0', fraction = ''] = match;
  if (fraction.length > 2) return null;
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

/** "1250.00" → "1,250"; "1250.50" → "1,250.50". The raw text is shown when it cannot be read. */
export function formatMoney(value: Money): string {
  const paisa = toPaisa(value);
  if (paisa === null) return value;
  const whole = paisa / 100n;
  const fraction = paisa % 100n;
  const body = GROUPING.format(whole);
  return fraction === 0n ? body : `${body}.${fraction.toString().padStart(2, '0')}`;
}

/** "1,200 – 1,650", or one price when both ends are equal. */
export function formatPriceRange(from: Money, to: Money): string {
  return sameMoney(from, to) ? formatMoney(from) : `${formatMoney(from)} – ${formatMoney(to)}`;
}

/** The two-decimal wire form of a valid input ("1700" → "1700.00"); null when the input is not a valid price. */
export function normalizeMoney(input: string): Money | null {
  const text = input.trim();
  if (!MONEY_INPUT_PATTERN.test(text)) return null;
  const paisa = toPaisa(text);
  if (paisa === null) return null;
  return `${(paisa / 100n).toString()}.${(paisa % 100n).toString().padStart(2, '0')}`;
}

/** Equal amounts ("1700" and "1700.00"); false when either cannot be read. */
export function sameMoney(a: string, b: string): boolean {
  const left = toPaisa(a);
  const right = toPaisa(b);
  return left !== null && right !== null && left === right;
}

/** Plain-English problem with a typed price, or null when it can be sent. */
export function moneyInputError(input: string): string | null {
  const text = input.trim();
  if (text === '') return 'Enter a price.';
  if (text.startsWith('-')) return 'A price cannot be below 0.';
  if (/^\d+\.\d{3,}$/.test(text)) return 'A price has at most 2 decimals (paisa).';
  if (!MONEY_INPUT_PATTERN.test(text)) return 'Enter a price like 1250 or 1250.50 (up to 9,999,999.99).';
  return null;
}
