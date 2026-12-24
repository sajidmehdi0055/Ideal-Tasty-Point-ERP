export { isValidCalendarDate } from '../../platform/validation/calendar-date.js';

/**
 * First day (YYYY-MM-01) of the Asia/Karachi calendar month that `now` falls
 * in — the business month (e.g. 2026-11-30T19:30Z is 1 December, 00:30 in
 * Karachi, so '2026-12-01'). Karachi has no daylight saving time.
 */
export function karachiMonthStart(now: Date): string {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return `${day.slice(0, 7)}-01`;
}
