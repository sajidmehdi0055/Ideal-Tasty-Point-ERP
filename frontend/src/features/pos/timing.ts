import { formatTime, karachiDayKey } from '../../lib/format';

/**
 * Mahir 3.4 food timing (docs/engineering/mahir-3.4-food-timing-contract.md D-1 – D-3): the one place in the
 * frontend that decides whether an item, deal or category is sold now. It mirrors the server's `isWithinTiming`
 * (backend/src/pos/domain/timing.ts): Asia/Karachi wall clock; from < to: the chosen days, from (inclusive) up to
 * to (exclusive); from > to: crosses midnight and belongs to the day it starts on; from = to: the whole chosen day.
 * The Counter passes its server clock (device time + the /api/pos/start offset); the server's check stays the rule.
 */

/** ISO week days (Monday = 1 … Sunday = 7), ascending, each once; "HH:MM" from / to (whole minutes). */
export interface SellTiming {
  days: number[];
  from: string;
  to: string;
}

/** The Asia/Karachi wall clock: ISO week day and minute of the day (0 … 1439). */
export interface LocalClock {
  isoDay: number;
  minute: number;
}

export const ISO_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export const DAY_SHORT: Record<number, string> = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' };

const HH_MM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export const isClockTime = (value: string) => HH_MM.test(value);
const minuteOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** The Asia/Karachi clock at `ms` (epoch milliseconds, e.g. `Date.now() + offsetMs`); null for an unreadable time. */
export function karachiClock(ms: number): LocalClock | null {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  const [year, month, day] = karachiDayKey(date).split('-').map(Number);
  const time = formatTime(date);
  if (!year || !month || !day || !isClockTime(time)) return null;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 = Sunday
  return { isoDay: weekday === 0 ? 7 : weekday, minute: minuteOf(time) };
}

/** D-3: is `clock` inside the timing's window? */
export function isWithinTiming(timing: SellTiming, clock: LocalClock): boolean {
  const from = minuteOf(timing.from);
  const to = minuteOf(timing.to);
  const today = timing.days.includes(clock.isoDay);
  if (from === to) return today;
  if (from < to) return today && clock.minute >= from && clock.minute < to;
  const yesterday = clock.isoDay === 1 ? 7 : clock.isoDay - 1;
  return (today && clock.minute >= from) || (timing.days.includes(yesterday) && clock.minute < to);
}

/** Outside its time now? Never without a timing (always sold) or without a clock (not known yet: the server decides). */
export function isOutsideTiming(timing: SellTiming | null | undefined, clock: LocalClock | null): boolean {
  return !!timing && clock !== null && !isWithinTiming(timing, clock);
}

/** The window crosses midnight (from > to). */
export const crossesMidnight = (timing: Pick<SellTiming, 'from' | 'to'>) => minuteOf(timing.from) > minuteOf(timing.to);

/** "07:00–11:30"; "Poora din" when from = to. */
export function timingWindow(timing: Pick<SellTiming, 'from' | 'to'>): string {
  return timing.from === timing.to ? 'Poora din' : `${timing.from}–${timing.to}`;
}

/** "Sab din", or the chosen days "Mon, Wed, Fri". */
export function timingDays(days: readonly number[]): string {
  return days.length === 7 ? 'Sab din' : [...days].sort((a, b) => a - b).map(day => DAY_SHORT[day] ?? String(day)).join(', ');
}

/** "07:00–11:30" (every day) or "Fri, Sat · 22:00–02:00". */
export function timingText(timing: SellTiming): string {
  return timing.days.length === 7 ? timingWindow(timing) : `${timingDays(timing.days)} · ${timingWindow(timing)}`;
}

/** Same timing (null = none)? Days compared as sets. */
export function sameTiming(a: SellTiming | null | undefined, b: SellTiming | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.from === b.from && a.to === b.to && [...a.days].sort().join(',') === [...b.days].sort().join(',');
}
