import { MONTHS } from '../../lib/format';
import { formatMoney, fromPaisa, paisaOf } from '../pos/money';
import { amount, clock, wholeRupees } from '../pos/reports/sales-format';
import type { Money } from '../pos/types';

/** DASH-1: the Roman Urdu texts of the approved design (docs/design/dash-1). */
export { amount };
const WEEKDAYS = ['Itwaar', 'Peer', 'Mangal', 'Budh', 'Jumeraat', 'Jumma', 'Hafta'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const weekday = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? '';
const dayOf = (date: string) => Number(date.slice(8));
const monthShort = (date: string) => MONTHS[Number(date.slice(5, 7)) - 1] ?? '';
export const monthName = (date: string) => MONTH_NAMES[Number(date.slice(5, 7)) - 1] ?? '';
/** "Jumeraat, 24 Dec 2026". */
export const longDay = (date: string) => `${weekday(date)}, ${dayOf(date)} ${monthShort(date)} ${date.slice(0, 4)}`;
/** "Budh 23 Dec". */
export const shortDay = (date: string) => `${weekday(date)} ${dayOf(date)} ${monthShort(date)}`;

export const rupees = (value: Money) => `Rs ${amount(value)}`;
/** An average is read in whole rupees ("Rs 1,629"). */
export const averageRs = (value: Money | null) => (value === null ? '—' : `Rs ${wholeRupees(value)}`);
export const unsignedRs = (value: Money) => {
  const paisa = paisaOf(value);
  return `Rs ${formatMoney(fromPaisa(paisa < 0n ? -paisa : paisa))}`;
};

/** "8:45 pm". */
export const time = (iso: string) => clock(iso).toLowerCase();
/** "subah 11:40": the time of day in words before the clock. */
export function spokenTime(iso: string): string {
  const [face = '', half = ''] = time(iso).split(' ');
  const hour = (Number(face.split(':')[0]) % 12) + (half === 'pm' ? 12 : 0);
  const part = hour >= 4 && hour < 12 ? 'subah' : hour >= 12 && hour < 16 ? 'dopahar' : hour >= 16 && hour < 19 ? 'shaam' : 'raat';
  return `${part} ${face}`;
}
/** 0 → "12 am", 13 → "1 pm". */
export const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'am' : 'pm'}`;

export type Direction = 'up' | 'down' | 'same';
/** "9.4% zyada" / "3% kam" / "barabar"; null when there is nothing to compare with. */
export function changeWords(value: string | null): { text: string; direction: Direction } | null {
  if (value === null) return null;
  const number = Number(value);
  if (number === 0) return { text: 'barabar', direction: 'same' };
  return { text: `${value.replace(/^-/, '')}% ${number > 0 ? 'zyada' : 'kam'}`, direction: number > 0 ? 'up' : 'down' };
}
/** A shift difference: "Rs 350 kam" (short), "Rs 20 zyada", "barabar". */
export function differenceWords(value: Money): string {
  const paisa = paisaOf(value);
  if (paisa === 0n) return 'barabar';
  return `${unsignedRs(value)} ${paisa < 0n ? 'kam' : 'zyada'}`;
}
