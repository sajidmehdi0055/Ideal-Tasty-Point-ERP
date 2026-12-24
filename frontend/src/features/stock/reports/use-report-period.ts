import { useState } from 'react';
import { karachiToday } from '../../../lib/format';
import { customRangeError, periodDays, type Period } from './periods';

/**
 * The period filter of a stock report: a ready period or a custom range of days. `limited` (every report but the
 * average cost history) also refuses a day after today and more than REPORT_MAX_DAYS days.
 */
export function useReportPeriod(initial: Period, limited: boolean) {
  const today = karachiToday();
  const [period, setPeriod] = useState<Period>(initial);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const days = period === 'CUSTOM' ? { from, to } : periodDays(period, today);
  const rangeError = period !== 'CUSTOM' ? undefined : customRangeError(from, to, limited ? { today } : undefined);
  /** Custom starts from the days of the period shown until now. */
  function choosePeriod(next: Period) {
    if (next === 'CUSTOM' && period !== 'CUSTOM') {
      setFrom(days.from);
      setTo(days.to);
    }
    setPeriod(next);
  }
  return { today, period, from, to, setFrom, setTo, days, rangeError, choosePeriod };
}
