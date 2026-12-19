import { z } from 'zod';

/**
 * Mahir parity slice 3.4, food timing (docs/engineering/mahir-3.4-food-timing-contract.md D-1 – D-3): the selling
 * days and hours of a category, item or deal. Pure: the clock is the database's Asia/Karachi wall clock, read by the
 * cart's menu statement (order-menu-read.ts) and passed in. The Counter computes the same window on its side.
 */

/** ISO week days (Monday = 1 … Sunday = 7), ascending, each once; "HH:MM" from / to (whole minutes). */
export interface SellTiming { days: number[]; from: string; to: string }
/** The Asia/Karachi wall clock now: ISO week day and minute of the day (0 … 1439). */
export interface LocalClock { iso_day: number; minute: number }

const HH_MM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const clockTime = z.string().regex(HH_MM, 'a time such as "07:00" or "23:30" (24-hour, HH:MM)');

/** The timing input of a category or item: null removes it; days 1 … 7 each once (sorted on the way in). */
export const sellTimingSchema = z.object({
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7)
    .refine(days => new Set(days).size === days.length, 'days: each day once (Monday = 1 … Sunday = 7)')
    .transform(days => [...days].sort((a, b) => a - b)),
  from: clockTime,
  to: clockTime,
}).strict().nullable();

const minuteOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * D-3: is `clock` inside the timing's window? from < to: on a chosen day, from (inclusive) up to to (exclusive);
 * from > to: crosses midnight and belongs to the day it starts on (the part after midnight counts for the day before);
 * from = to: the whole of each chosen day.
 */
export function isWithinTiming(timing: SellTiming, clock: LocalClock): boolean {
  const from = minuteOf(timing.from);
  const to = minuteOf(timing.to);
  const today = timing.days.includes(clock.iso_day);
  if (from === to) return today;
  if (from < to) return today && clock.minute >= from && clock.minute < to;
  const yesterday = clock.iso_day === 1 ? 7 : clock.iso_day - 1;
  return (today && clock.minute >= from) || (timing.days.includes(yesterday) && clock.minute < to);
}

/** The bit mask stored in `sell_days` (bit 0 = Monday). */
export const maskFromDays = (days: readonly number[]) => days.reduce((mask, day) => mask | (1 << (day - 1)), 0);
