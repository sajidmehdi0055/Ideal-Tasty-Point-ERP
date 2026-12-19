import { maskFromDays, type SellTiming } from '../domain/timing.js';

/**
 * Mahir parity slice 3.4 (docs/engineering/mahir-3.4-food-timing-contract.md D-1 – D-3, D-5): the one way SQL reads
 * and writes a category's or item's timing columns (sell_days bit mask, sell_from, sell_to), shared by the setup
 * reads, the selling menu and the cart's menu read.
 */

/** The API shape `{ days, from, to }` of the timing columns of `alias` (a table alias or CTE), or NULL when none. */
export const timingJson = (alias: string) => `CASE WHEN ${alias}.sell_days IS NULL THEN NULL ELSE jsonb_build_object(
  'days', (SELECT jsonb_agg(d ORDER BY d) FROM generate_series(1, 7) d WHERE ${alias}.sell_days & (1 << (d - 1)) <> 0),
  'from', to_char(${alias}.sell_from, 'HH24:MI'), 'to', to_char(${alias}.sell_to, 'HH24:MI')) END`;

/** D-2: the timing that applies to an item or deal: its own, otherwise its category's. */
export const appliedTimingJson = (item: string, category: string) => `COALESCE(${timingJson(item)}, ${timingJson(category)})`;

/** D-3: the Asia/Karachi wall clock of the database now, as `{ iso_day, minute }`. */
export const KARACHI_CLOCK_JSON = `(SELECT jsonb_build_object('iso_day', extract(isodow FROM k)::int,
  'minute', (extract(hour FROM k) * 60 + extract(minute FROM k))::int) FROM (SELECT clock_timestamp() AT TIME ZONE 'Asia/Karachi' AS k) now_k)`;

/** The column values (sell_days, sell_from, sell_to) of a timing, or three NULLs. */
export const timingValues = (timing: SellTiming | null): [number | null, string | null, string | null] =>
  (timing ? [maskFromDays(timing.days), timing.from, timing.to] : [null, null, null]);

/** A timing read as JSON (keys in database order) in the fixed `{ days, from, to }` key order, or null. */
export const toTiming = (raw: SellTiming | null | undefined): SellTiming | null =>
  (raw ? { days: raw.days, from: raw.from, to: raw.to } : null);
