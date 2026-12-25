/** Moved unchanged from inventory/domain/calendar-date.ts (Mahir 10.1 Security review MINOR-2; Inventory re-exports it). */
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
