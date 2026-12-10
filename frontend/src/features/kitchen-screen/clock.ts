import { useCallback, useSyncExternalStore } from 'react';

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

/** Whole minutes from `iso` to now on the server's clock (never below 0). */
export function minutesSince(iso: string, serverOffsetMs: number, at: number = now): number {
  const start = Date.parse(iso);
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, Math.floor((at + serverOffsetMs - start) / 60_000));
}

export function useMinutesSince(iso: string, serverOffsetMs: number): number {
  const read = useCallback(() => minutesSince(iso, serverOffsetMs, timer ? now : Date.now()), [iso, serverOffsetMs]);
  return useSyncExternalStore(subscribe, read, read);
}
