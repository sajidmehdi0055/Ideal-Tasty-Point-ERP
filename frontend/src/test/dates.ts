import { onTestFinished, vi } from 'vitest';
import { karachiToday } from '../lib/format';

const FULL_DAY = /\d{2} [A-Z][a-z]{2} \d{4}/g;

/**
 * What a "short day" (shortDay in purchasing/supplier-ledger/messages.ts) reads on the day the
 * tests run: every "05 Feb 2027" in the text loses its year in 2027 and keeps it in any other
 * year. The rule itself is proved with a fixed clock in SupplierLedger.test.tsx.
 */
export function shortDays(text: string): string {
  const year = ` ${karachiToday().slice(0, 4)}`;
  return text.replace(FULL_DAY, day => (day.endsWith(year) ? day.slice(0, -year.length) : day));
}

/** Today is this Karachi day (noon) until the test ends; only the date is set, timers stay real. */
export function pinToday(day: string): void {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${day}T07:00:00.000Z`) });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}
