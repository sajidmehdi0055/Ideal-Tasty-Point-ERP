import { addDays } from '../../../lib/format';

/** The ready periods of the stock reports: calendar days, Asia/Karachi (PKQ-154). A week starts on Monday. */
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
