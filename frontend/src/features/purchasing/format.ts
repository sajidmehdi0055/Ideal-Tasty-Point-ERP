import type { BadgeTone } from '../../design-system/components';
import { formatQuantity, formatSignedQuantity, karachiDayKey, unitLabel } from '../../lib/format';
import { QUANTITY_INPUT_PATTERN, parseQuantity } from '../stock/quantity';
import type { PurchaseOrderStatus } from './types';

/** Today's business date in Asia/Karachi ("2026-12-09"), the same "today" the server uses. */
export function todayBusinessDate(now: Date = new Date()): string {
  return karachiDayKey(now);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Same check as the server's `isValidCalendarDate`: real day of month, year 0001–9999 (no year 0000). */
export function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || year > 9999 || month < 1 || month > 12) return false;
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day >= 1 && day <= days;
}

/**
 * Client copy of the server's business-date rules (purchase_date / order_date):
 * a real calendar date, not in the future on the Asia/Karachi date. Backdating
 * is allowed. The server stays the final authority.
 */
export function validateBusinessDate(value: string, today: string): string | undefined {
  const text = value.trim();
  if (!text) return 'Enter a date.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !isValidCalendarDate(text)) return 'Enter a real calendar date.';
  if (text > today) return 'The date cannot be in the future (Asia/Karachi date).';
  return undefined;
}

/**
 * Positive decimal string as the server accepts it (up to 12 digits and 6
 * decimals, above zero). `required: false` lets an empty value through (PO rate).
 */
export function validatePositiveDecimal(value: string, what: string, required = true): string | undefined {
  const text = value.trim();
  if (!text) return required ? `Enter the ${what}.` : undefined;
  if (!QUANTITY_INPUT_PATTERN.test(text)) return 'Use a plain number with up to 12 digits and up to 6 decimals, e.g. 2.5.';
  const parsed = parseQuantity(text);
  if (parsed === null || parsed <= 0n) return `The ${what} must be above zero.`;
  return undefined;
}

/** "1,500" — rates use the shared quantity formatter (≤ 3 decimals shown, full value in `full`). */
export function formatRate(value: string): { text: string; full: string } {
  return formatQuantity(value);
}

/** "07 Oct 2026" for a plain `YYYY-MM-DD` business date (no time zone shift: it is already a calendar date). */
export function formatBusinessDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${match[3]} ${months[Number(match[2]) - 1] ?? match[2]} ${match[1]}`;
}

export type ChangeDirection = 'up' | 'down' | 'zero';

/**
 * Percentage change as the server sends it ("8.333333"), shown with its sign
 * ("+8.333%"). Only the sign is used — no threshold is decided (owner rule).
 */
export function formatPercentChange(value: string): { text: string; full: string; direction: ChangeDirection } {
  const signed = formatSignedQuantity(value);
  const direction: ChangeDirection = signed.direction === 'in' ? 'up' : signed.direction === 'out' ? 'down' : 'zero';
  return { text: `${signed.text}%`, full: `${signed.full}%`, direction };
}

export const PO_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  ISSUED: 'Issued',
  PARTIALLY_RECEIVED: 'Partially received',
  RECEIVED: 'Received',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
};

export const PO_STATUS_TONES: Record<PurchaseOrderStatus, BadgeTone> = {
  ISSUED: 'info',
  PARTIALLY_RECEIVED: 'warning',
  RECEIVED: 'success',
  CLOSED: 'neutral',
  CANCELLED: 'danger',
};

/** ADR-0010 D-01: RECEIVED, CLOSED and CANCELLED are final. */
export function isFinalStatus(status: PurchaseOrderStatus): boolean {
  return status === 'RECEIVED' || status === 'CLOSED' || status === 'CANCELLED';
}

/** "BAG of 25 kg" — a pack unit and how much of the item's base unit one pack holds. */
export function packSizeLabel(packUom: string, conversionFactor: string, baseUom: string | undefined): string {
  const amount = formatQuantity(conversionFactor).text;
  return baseUom ? `${packUom} of ${amount} ${unitLabel(baseUom)}` : `${packUom} (× ${amount})`;
}
