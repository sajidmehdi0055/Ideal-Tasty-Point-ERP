function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

// Date.parse/`new Date(...)` silently roll over an out-of-range day (e.g.
// "2026-02-30" becomes March 2) instead of rejecting it, so calendar
// validity is checked manually against the actual days-in-month/leap-year
// rules rather than relying on JS Date parsing.
export function isValidCalendarDate(value: string): boolean {
  const parts = value.split('-').map(Number);
  const year = parts[0]; const month = parts[1]; const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) return false;
  if (year < 1 || year > 9999 || month < 1 || month > 12) return false;
  const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const days = daysInMonth[month - 1];
  if (days === undefined) return false;
  return day >= 1 && day <= days;
}

/**
 * First day (YYYY-MM-01) of the Asia/Karachi calendar month that `now` falls
 * in — the business month (e.g. 2026-11-30T19:30Z is 1 December, 00:30 in
 * Karachi, so '2026-12-01'). Karachi has no daylight saving time.
 */
export function karachiMonthStart(now: Date): string {
  return `${karachiDay(now).slice(0, 7)}-01`;
}

/** The Asia/Karachi calendar day (YYYY-MM-DD) that `now` falls in (Mahir 6.3: "today", the open day). */
export function karachiDay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
