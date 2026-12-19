import { karachiDayKey } from '../../lib/format';
import { ORDER_RANGE_MESSAGE } from './messages';

/**
 * A From / To time range typed as Asia/Karachi local times ("2026-12-18T00:00", `datetime-local` inputs), as the
 * server's list filters take it: ISO instants with offset, both or neither, From before To, at most 31 days apart
 * (the order lists, Mahir 2.3; the menu changes, Mahir 3.5 D-3). Shared so the rule is written once.
 */
export const MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;
/** Asia/Karachi has no daylight saving: the offset of every local time typed. */
export const KARACHI_OFFSET = '+05:00';

export interface LocalRange {
  from: string;
  to: string;
}

/** The whole Karachi day `day` ("YYYY-MM-DD"), 00:00 to 23:59. */
export function localDayRange(day: string): LocalRange {
  return { from: `${day}T00:00`, to: `${day}T23:59` };
}

/** Today in Asia/Karachi, 00:00 to 23:59. */
export function todayRange(now: Date = new Date()): LocalRange {
  return localDayRange(karachiDayKey(now));
}

/** The range's mistakes (none means it can be sent). */
export function rangeErrors(range: LocalRange): Partial<Record<keyof LocalRange, string>> {
  const errors: Partial<Record<keyof LocalRange, string>> = {};
  const from = Date.parse(`${range.from}:00${KARACHI_OFFSET}`);
  const to = Date.parse(`${range.to}:59${KARACHI_OFFSET}`);
  if (Number.isNaN(from)) errors.from = 'Pick a From time.';
  if (Number.isNaN(to)) errors.to = 'Pick a To time.';
  else if (!Number.isNaN(from) && (to <= from || to - from > MAX_RANGE_MS)) errors.to = ORDER_RANGE_MESSAGE;
  return errors;
}

/** The server's `from` / `to` of a valid range (to: the whole last minute). */
export function rangeQuery(range: LocalRange): LocalRange {
  return { from: `${range.from}:00${KARACHI_OFFSET}`, to: `${range.to}:59.999${KARACHI_OFFSET}` };
}
