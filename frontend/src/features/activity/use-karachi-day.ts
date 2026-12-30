import { useCallback, useEffect, useState } from 'react';
import { addDays, karachiDayKey } from '../../lib/format';

/** The next day has really begun when the timer rings, also with a clock that is a little off. */
const MARGIN_MS = 500;

/**
 * Today in Karachi, also on a page that stays open: worked out again at midnight and by `check()` (the window comes
 * back, a list is read again), because a computer that slept through midnight rings no timer. `check` tells whether
 * the day changed.
 */
export function useKarachiDay(): { today: string; check: () => boolean } {
  const [today, setToday] = useState(() => karachiDayKey(new Date()));
  const check = useCallback(() => {
    const now = karachiDayKey(new Date());
    setToday(now);
    return now !== today;
  }, [today]);
  useEffect(() => {
    const timer = setTimeout(check, Math.max(0, Date.parse(`${addDays(today, 1)}T00:00:00+05:00`) - Date.now()) + MARGIN_MS);
    return () => clearTimeout(timer);
  }, [today, check]);
  return { today, check };
}
