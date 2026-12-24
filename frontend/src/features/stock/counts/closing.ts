import type { CurrentUser } from '../../../lib/auth-types';
import { karachiDayKey, MONTHS } from '../../../lib/format';
import { formatMoney, toPaisa } from '../../pos/money';
import { parseQuantity } from '../quantity';
import type { StockLocation } from '../types';
import { COUNT_TYPE_LABELS, OLD_COUNT_LABEL, type CountReason, type StockCountType } from './types';

/**
 * Small rules and texts of the Mahir 4.7 closing screens
 * (docs/engineering/mahir-4.7-closing-contract.md; Roman Urdu wording of
 * docs/design/mahir-4.7/*.dc.html).
 */
export const CLOSING_PATH = '/stock/counts';
export const NEW_COUNT_PATH = '/stock/counts/new';
export const CLOSING_DAY_PATH = '/stock/count-day';
export const DAILY_LIST_PATH = '/stock/counts/daily-list';
export const COUNT_REASONS_PATH = '/stock/count-reasons';
export const countScreenPath = (id: string) => `${CLOSING_PATH}/${encodeURIComponent(id)}`;

/** D-12: an old count's day is its creation day in Asia/Karachi. */
export function countDay(count: { business_date?: string | null; created_at: string }): string {
  return count.business_date ?? karachiDayKey(count.created_at);
}

/** "2026-12-24" → "24 Dec". */
export function dayText(day: string): string {
  const [, month, date] = day.split('-');
  return month && date ? `${date} ${MONTHS[Number(month) - 1] ?? month}` : day;
}

export function typeText(type: StockCountType | null | undefined): string {
  return type ? COUNT_TYPE_LABELS[type] : OLD_COUNT_LABEL;
}

/** −1 kam, 0 barabar, +1 zyada. */
export function differenceSign(value: string | null | undefined): -1 | 0 | 1 {
  const parsed = value ? parseQuantity(value) : null;
  return parsed === null || parsed === 0n ? 0 : parsed < 0n ? -1 : 1;
}

function paisaSign(value: string): -1 | 0 | 1 {
  const text = value.trim();
  const paisa = toPaisa(text.replace(/^[-+]/, ''));
  if (paisa === null || paisa === 0n) return 0;
  return text.startsWith('-') ? -1 : 1;
}

/** "− 2,340" / "+ 180" / "0" as in the design's tables; absent → null (no figure at all), null → "–". */
export function signedRs(value: string | null | undefined, estimated = false): string | null {
  if (value === undefined) return null;
  if (value === null) return '–';
  const sign = paisaSign(value);
  const amount = formatMoney(value.trim().replace(/^[-+]/, ''));
  if (sign === 0) return '0';
  return `${estimated ? '≈ ' : ''}${sign < 0 ? '−' : '+'} ${amount}`;
}

/** "Rs 2,340" (no sign) for the cards. */
export function rsAmount(value: string | null | undefined, estimated = false): string | null {
  if (value === undefined) return null;
  if (value === null) return '–';
  return `${estimated ? '≈ ' : ''}Rs ${formatMoney(value.trim().replace(/^[-+]/, ''))}`;
}

/** "− Rs 2,160" for a net figure. */
export function netRs(value: string | null | undefined, estimated = false): string | null {
  if (value === undefined) return null;
  if (value === null) return '–';
  const sign = paisaSign(value);
  const amount = `Rs ${formatMoney(value.trim().replace(/^[-+]/, ''))}`;
  return `${estimated ? '≈ ' : ''}${sign < 0 ? '− ' : sign > 0 ? '+ ' : ''}${amount}`;
}

export function rsTone(value: string | null | undefined): string {
  if (!value) return '';
  const sign = paisaSign(value);
  return sign < 0 ? 'font-bold text-danger-700' : sign > 0 ? 'font-bold text-success-700' : '';
}

/** A signed paisa sum of money strings (bigint, exact). */
export function sumPaisa(values: readonly (string | null | undefined)[]): bigint {
  return values.reduce<bigint>((sum, value) => {
    if (!value) return sum;
    const paisa = toPaisa(value.trim().replace(/^[-+]/, ''));
    if (paisa === null) return sum;
    return sum + (value.trim().startsWith('-') ? -paisa : paisa);
  }, 0n);
}

export function paisaText(paisa: bigint): string {
  const abs = paisa < 0n ? -paisa : paisa;
  return `${paisa < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

/** D-6: a line's reason must fit its difference; only open reasons are offered. */
export function reasonsForDifference(reasons: readonly CountReason[], sign: -1 | 0 | 1): CountReason[] {
  if (sign === 0) return [];
  return reasons.filter(reason => reason.active && (reason.direction === 'BOTH' || reason.direction === (sign < 0 ? 'DOWN' : 'UP')));
}

/** D-3: a DAILY count may be started for yesterday only while it is before 12:00 in Asia/Karachi. */
export function karachiBeforeNoon(now: Date = new Date()): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', hourCycle: 'h23' }).format(now));
  return hour < 12;
}

/** D-9: a Kitchen login counts at its kitchen and that kitchen's freezers; null = no limit (the server is the guard). */
export function kitchenSetOf(user: Pick<CurrentUser, 'role' | 'kitchen_location'> | null | undefined, locations: readonly StockLocation[]): Set<string> | null {
  if (user?.role !== 'KITCHEN') return null;
  const kitchenId = user.kitchen_location?.id;
  if (!kitchenId) return new Set<string>();
  return new Set(locations.filter(location => location.id === kitchenId || location.parent_id === kitchenId).map(location => location.id));
}

/** D-4: the daily list is kept by an Owner or Manager login holding count.finalise. */
export function keepsDailyList(user: Pick<CurrentUser, 'role' | 'permissions'>): boolean {
  return user.permissions.includes('count.finalise') && (user.role === 'OWNER' || user.role === 'MANAGER');
}

/** A CSV file made from rows already on screen (the counts list has no export endpoint). */
export function csvFile(header: string[], rows: string[][], filename: string): { blob: Blob; filename: string } {
  const cell = (text: string) => (/[",\n\r]/.test(text) || /^[=+\-@]/.test(text) ? `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"` : text);
  const body = [header, ...rows].map(row => row.map(cell).join(',')).join('\r\n');
  return { blob: new Blob([`\ufeff${body}\r\n`], { type: 'text/csv;charset=utf-8' }), filename };
}
