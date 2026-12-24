import type { BadgeTone } from '../../../design-system/components';
import { addDays, formatDate, formatTime, karachiDayKey, karachiToday } from '../../../lib/format';
import { clock } from '../reports/sales-format';
import type { Booking, BookingAction, BookingKind, BookingState, DateRange, FloorState } from './types';

/** Mahir 9.2: the words of the approved boards (docs/design/mahir-9.2) in one place. */
export const KIND_LABELS: Record<BookingKind, string> = { REGULAR: 'Aam', HI_TEA: 'Hi-tea', BUFFET: 'Buffet', EVENT: 'Event' };
export const KIND_OPTIONS = (Object.keys(KIND_LABELS) as BookingKind[]).map(value => ({ value, label: KIND_LABELS[value] }));

export const STATE_BADGE: Record<BookingState, { label: string; tone: BadgeTone }> = {
  WAITING: { label: 'Intezar', tone: 'warning' },
  BOOKED: { label: 'Pakki', tone: 'info' },
  SEATED: { label: 'Baithay hain', tone: 'success' },
  DONE: { label: 'Ho gayi', tone: 'neutral' },
  CANCELLED: { label: 'Mansookh', tone: 'danger' },
  NO_SHOW: { label: 'Nahi aaye', tone: 'danger' },
  LAPSED: { label: 'Nahi aaye', tone: 'danger' },
};

export const FLOOR_LABELS: Record<FloorState, string> = { FREE: 'Khali', ORDER: 'Order chal raha hai', SEATED: 'Mehman baithay hain', HELD: 'Booking' };

export const ACTION_LABELS: Record<BookingAction, string> = {
  CREATED: 'Booking likhi',
  CHANGED: 'Badli',
  BOOKED: 'Pakki ki',
  WAITING: 'Intezar mein rakhi',
  SEATED: 'Mehman bithaye',
  DONE: 'Ho gayi',
  CANCELLED: 'Mansookh ki',
  NO_SHOW: 'Nahi aaye',
  RELEASED: 'Table chhoot gayi',
};

/** B-2: 1, 1.5, 2 or 3 hours. */
export const STAY_DEFAULT = 90;
const STAYS = [60, 90, 120, 180];
export const stayText = (minutes: number) => (minutes === 60 ? '1 ghanta' : `${minutes / 60} ghantay`);
/** The offered stays, with the booking's own when it is another one. */
export const stayOptions = (own: number) => [...new Set([...STAYS, own])].sort((a, b) => a - b).map(value => ({ value: String(value), label: stayText(value) }));

export const seatsText = (seats: number | null) => (seats === null ? null : `${seats} ${seats === 1 ? 'kursi' : 'kursiyan'}`);

/** "Table 41, 42"; "Table 5, Lawn 2"; "—" without tables. */
export function tablesText(tables: readonly { name: string }[]): string {
  const parts = tables.map(table => /^(.*\S)\s+(\S+)$/.exec(table.name));
  const prefix = parts[0]?.[1];
  if (tables.length > 1 && parts.every(part => part?.[1] === prefix)) return `${prefix} ${parts.map(part => part![2]).join(', ')}`;
  return tables.map(table => table.name).join(', ') || '—';
}

const DAYS = ['Itwar', 'Peer', 'Mangal', 'Budh', 'Jumerat', 'Juma', 'Hafta'];
/** "Jumerat 24 Dec" of a calendar day "2026-12-24". */
export function dayLabel(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? day : `${DAYS[at.getUTCDay()]} ${Number(day.slice(8))} ${formatDate(at).slice(3, 6)}`;
}
/** "Aaj", "Kal" or "Hafta 26 Dec", by the start in Asia/Karachi. */
export function startDay(iso: string, now: Date): string {
  const day = karachiDayKey(iso);
  const today = karachiToday(now);
  return day === today ? 'Aaj' : day === addDays(today, 1) ? 'Kal' : dayLabel(day);
}
/** "8:00 – 9:30 PM"; "11:00 PM – 2:00 AM". */
export function timeRange(from: string, to: string): string {
  const [a, b] = [clock(from), clock(to)];
  return `${a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a} – ${b}`;
}
export { clock };

/** Asia/Karachi has no summer time: always UTC+5. Null when the day or time is not complete. */
export function karachiInstant(day: string, time: string): Date | null {
  const at = new Date(`${day}T${time}:00+05:00`);
  return Number.isNaN(at.getTime()) ? null : at;
}
export const slotOf = (booking: Pick<Booking, 'starts_at' | 'stay_minutes'>) => ({
  date: karachiDayKey(booking.starts_at),
  time: formatTime(booking.starts_at),
  stay_minutes: booking.stay_minutes,
});

export type RangeChoice = 'TODAY' | 'TOMORROW' | 'WEEK' | 'MONTH';
export const RANGE_CHOICES: { value: RangeChoice; label: string }[] = [
  { value: 'TODAY', label: 'Aaj' },
  { value: 'TOMORROW', label: 'Kal' },
  { value: 'WEEK', label: 'Agle 7 din' },
  { value: 'MONTH', label: 'Yeh mahina' },
];
export function rangeOf(choice: RangeChoice, today: string): DateRange {
  if (choice === 'TODAY') return { from: today, to: today };
  if (choice === 'TOMORROW') return { from: addDays(today, 1), to: addDays(today, 1) };
  if (choice === 'WEEK') return { from: today, to: addDays(today, 6) };
  const first = `${today.slice(0, 7)}-01`;
  return { from: first, to: addDays(`${addDays(first, 31).slice(0, 7)}-01`, -1) };
}
export const rangeLabel = (range: DateRange) => (range.from === range.to ? dayLabel(range.from) : `${dayLabel(range.from)} – ${dayLabel(range.to)}`);

/** What the Counter shows of a seated booking: a dine-in order cannot carry a customer (B-8). */
export const counterNote = (booking: Booking) =>
  [`Booking ${clock(booking.starts_at)}`, `${booking.guest_name}, ${booking.guests} log`, booking.request].filter(Boolean).join(' · ');
