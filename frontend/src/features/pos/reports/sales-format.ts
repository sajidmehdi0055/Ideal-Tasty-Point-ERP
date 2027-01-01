import { formatDayGroupLabel, formatTime, karachiDayKey, MONTHS } from '../../../lib/format';
import { formatMoney, fromPaisa, paisaOf } from '../money';
import type { Money } from '../types';
import type { ShiftBrief } from './sales-types';

/** Mahir 8.1: how the sales reports write days, times, amounts and changes (the approved design). */
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const EPOCH = new Date(0);

/** "Sun 20 Dec 2026". */
export const dayText = (date: string) => formatDayGroupLabel(date, EPOCH).replace(/ 0(\d) /, ' $1 ');
/** "Sun 20 Dec". */
export const dayShort = (date: string) => dayText(date).replace(/ \d{4}$/, '');
export const weekdayName = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? '';

/** "20 Dec 2026". */
const plainDay = (date: string) => dayText(date).replace(/^\w+ /, '');
/** One day "Sun 20 Dec 2026"; a range "14 – 20 Dec 2026", "28 Nov – 4 Dec 2026". */
export function rangeText(from: string, to: string): string {
  if (from === to) return dayText(from);
  const [a, b] = [plainDay(from), plainDay(to)];
  if (from.slice(0, 7) === to.slice(0, 7)) return `${Number(from.slice(8))} – ${b}`;
  return `${from.slice(0, 4) === to.slice(0, 4) ? a.replace(/ \d{4}$/, '') : a} – ${b}`;
}

/** Mahir 8.2: "Mon 14 se Sun 20 Dec 2026"; the month and the year only where they differ. */
export function spanText(from: string, to: string): string {
  if (from === to) return dayText(from);
  const start = from.slice(0, 7) === to.slice(0, 7) ? dayShort(from).replace(/ \w+$/, '') : from.slice(0, 4) === to.slice(0, 4) ? dayShort(from) : dayText(from);
  return `${start} se ${dayText(to)}`;
}
/** "Dec 2026" of "2026-12". */
export const monthText = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1] ?? ''} ${month.slice(0, 4)}`;

/** "2:40 AM" (Asia/Karachi). */
export function clock(iso: string): string {
  const [hour = '', minute = ''] = formatTime(iso).split(':');
  const h = Number(hour);
  return Number.isNaN(h) ? iso : `${h % 12 === 0 ? 12 : h % 12}:${minute} ${h < 12 ? 'AM' : 'PM'}`;
}
/** "21 Dec". */
export function dayMonth(iso: string): string {
  const key = karachiDayKey(iso);
  return `${Number(key.slice(8))} ${MONTHS[Number(key.slice(5, 7)) - 1] ?? ''}`;
}

/** "#6 · T5": the order number as on every other screen, then its token when it has one. */
export const orderAndToken = (row: { order_number: number; token_no: number | null }) => `#${row.order_number}${row.token_no === null ? '' : ` · T${row.token_no}`}`;

/** "200,000", "−100", "0"; "—" for none. */
export function amount(value: Money | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const paisa = paisaOf(value);
  return paisa < 0n ? `−${formatMoney(fromPaisa(-paisa))}` : formatMoney(fromPaisa(paisa));
}
/** An average for reading: whole rupees, half away from zero ("1,042", "−150"); "0" without an order. */
export const wholeRupees = (value: Money | null) => {
  const paisa = value === null ? 0n : paisaOf(value);
  return amount(fromPaisa(((paisa + (paisa < 0n ? -50n : 50n)) / 100n) * 100n));
};
export const count = (value: number) => value.toLocaleString('en-US');
/** "38.0" → "38", "3.3" → "3.3". */
export const oneDecimal = (value: string | null) => (value === null ? '—' : Number(value).toLocaleString('en-US', { maximumFractionDigits: 1 }));

/** "+5.3%", "−9.1%", "0%"; "—" when there is nothing to compare with. */
export function changeText(value: string | null): string {
  if (value === null) return '—';
  if (Number(value) === 0) return '0%';
  return value.startsWith('-') ? `−${value.slice(1)}%` : `+${value}%`;
}
export const isZero = (value: Money | null | undefined) => paisaOf(value) === 0n;
export const isNegative = (value: Money | null | undefined) => paisaOf(value) < 0n;

/** The range's cashiers and counters, each once, by name. */
export function unique(shifts: readonly ShiftBrief[], kind: 'cashier' | 'counter'): { value: string; label: string }[] {
  const names = new Map(shifts.map(shift => (kind === 'cashier' ? [shift.cashier_id, shift.cashier_name] : [shift.counter_id, shift.counter_name])));
  return [...names].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
}

