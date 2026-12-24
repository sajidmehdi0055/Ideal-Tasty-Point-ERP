import { addDays, isValidCalendarDate } from '../../../lib/format';

/** The ready periods of the stock reports: calendar days, Asia/Karachi (PKQ-164). A week starts on Monday. */
export const PERIODS = [
  { value: 'LAST_7', label: 'Last 7 days' },
  { value: 'TODAY', label: 'Today' },
  { value: 'YESTERDAY', label: 'Yesterday' },
  { value: 'THIS_WEEK', label: 'This week' },
  { value: 'LAST_WEEK', label: 'Last week' },
  { value: 'THIS_MONTH', label: 'This month' },
  { value: 'LAST_MONTH', label: 'Last month' },
  { value: 'LAST_3_MONTHS', label: 'Last 3 months' },
  { value: 'LAST_6_MONTHS', label: 'Last 6 months' },
  { value: 'THIS_YEAR', label: 'This year' },
  { value: 'LAST_YEAR', label: 'Last year' },
  { value: 'CUSTOM', label: 'Custom…' },
] as const;
export type Period = (typeof PERIODS)[number]['value'];

/** The first day of the month `back` months before the month of `day`. */
function monthStart(day: string, back = 0): string {
  const months = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 - back;
  return `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, '0')}-01`;
}

/** First and last day of a ready period, both included. "Last n months" = n whole months back to today. */
export function periodDays(period: Exclude<Period, 'CUSTOM'>, today: string): { from: string; to: string } {
  const year = today.slice(0, 4);
  const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
  switch (period) {
    case 'TODAY':
      return { from: today, to: today };
    case 'YESTERDAY':
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'LAST_7':
      return { from: addDays(today, -6), to: today };
    case 'THIS_WEEK':
      return { from: monday, to: today };
    case 'LAST_WEEK':
      return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case 'THIS_MONTH':
      return { from: monthStart(today), to: today };
    case 'LAST_MONTH':
      return { from: monthStart(today, 1), to: addDays(monthStart(today), -1) };
    case 'LAST_3_MONTHS':
      return { from: monthStart(today, 3), to: today };
    case 'LAST_6_MONTHS':
      return { from: monthStart(today, 6), to: today };
    case 'THIS_YEAR':
      return { from: `${year}-01-01`, to: today };
    case 'LAST_YEAR':
      return { from: `${Number(year) - 1}-01-01`, to: `${Number(year) - 1}-12-31` };
  }
}

/** At most this many days in a custom range of a stock report (the server's STOCK_REPORT_MAX_DAYS). */
export const REPORT_MAX_DAYS = 366;

/**
 * What is wrong with a custom range typed by hand, or undefined: both days chosen and in order; with `limits`
 * (stock report, ingredient usage, where used) also not after `today` and at most REPORT_MAX_DAYS days.
 */
export function customRangeError(from: string, to: string, limits?: { today: string }): string | undefined {
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) return 'Dono din chunen.';
  if (from > to) return 'Pehla din aakhri din ke baad nahi ho sakta.';
  if (!limits) return undefined;
  if (to > limits.today) return 'Aane wala din nahi ho sakta.';
  return (Date.parse(to) - Date.parse(from)) / 86_400_000 >= REPORT_MAX_DAYS ? `Zyada se zyada ${REPORT_MAX_DAYS} din.` : undefined;
}
