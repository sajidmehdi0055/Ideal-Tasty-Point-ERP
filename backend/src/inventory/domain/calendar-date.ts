import { karachiToday } from '../../platform/text/karachi-date.js';

/** The one definition is in Platform (Mahir 10.1); Inventory's imports are unchanged. */
export { isValidCalendarDate } from '../../platform/validation/calendar-date.js';

/**
 * First day (YYYY-MM-01) of the Asia/Karachi calendar month that `now` falls
 * in — the business month (e.g. 2026-11-30T19:30Z is 1 December, 00:30 in
 * Karachi, so '2026-12-01'). Karachi has no daylight saving time.
 */
export function karachiMonthStart(now: Date): string {
  return `${karachiToday(now).slice(0, 7)}-01`;
}
