import { useCallback, useSyncExternalStore } from 'react';
import { minutesSince } from '../../lib/format';

/**
 * The cards' timers (pos-2-contract 11.4): "12 min", updated every 15 s from
 * `sent_at` and the server-time offset. One shared ticker; each card reads
 * only its own minute count, so a tick re-renders just the cards whose minute
 * changed.
 */
export const CLOCK_TICK_MS = 15_000;

let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const fn of [...listeners]) fn();
    }, CLOCK_TICK_MS);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useMinutesSince(iso: string, serverOffsetMs: number): number {
  const read = useCallback(() => minutesSince(iso, serverOffsetMs, timer ? now : Date.now()), [iso, serverOffsetMs]);
  return useSyncExternalStore(subscribe, read, read);
}
