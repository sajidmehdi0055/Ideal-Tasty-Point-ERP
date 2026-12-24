import { useState } from 'react';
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

/**
 * Why a chosen range cannot be asked (the server's rules: both days, in order, not after today, at most 366 days); undefined
 * when it can. `limited` false (average cost history): only both days, in order.
 */
export function rangeErrorOf(period: Period, from: string, to: string, today: string, limited = true): string | undefined {
  if (period !== 'CUSTOM') return undefined;
  if (!isValidCalendarDate(from) || !isValidCalendarDate(to)) return 'Dono din chunen.';
  if (from > to) return 'Pehla din aakhri din ke baad nahi ho sakta.';
  if (!limited) return undefined;
  if (to > today) return 'Aane wala din nahi ho sakta.';
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= 366) return 'Zyada se zyada 366 din.';
  return undefined;
}

/** The period of a report page (6.1, 6.2, 6.4, 6.7): a ready period or two chosen days; "Custom…" starts from the days shown before. */
export function usePeriod(today: string, initial: Period = 'THIS_MONTH', limited = true) {
  const [period, setPeriod] = useState<Period>(initial);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const days = period === 'CUSTOM' ? { from, to } : periodDays(period, today);
  function choose(next: Period) {
    if (next === 'CUSTOM' && period !== 'CUSTOM') {
      setFrom(days.from);
      setTo(days.to);
    }
    setPeriod(next);
  }
  return { period, from, to, days, rangeError: rangeErrorOf(period, from, to, today, limited), choose, setFrom, setTo, today };
}
export type PeriodState = ReturnType<typeof usePeriod>;
