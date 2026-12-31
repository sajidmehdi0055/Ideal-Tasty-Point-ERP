import { useCallback, useSyncExternalStore } from 'react';
import { minutesSince } from '../../lib/format';
import { createTicker } from '../../lib/ticker';

/**
 * The cards' timers (pos-2-contract 11.4): "12 min", updated every 15 s from
 * `sent_at` and the server-time offset. One shared ticker; each card reads
 * only its own minute count, so a tick re-renders just the cards whose minute
 * changed.
 */
export const CLOCK_TICK_MS = 15_000;

const ticker = createTicker(CLOCK_TICK_MS);

export function useMinutesSince(iso: string, serverOffsetMs: number): number {
  const read = useCallback(() => minutesSince(iso, serverOffsetMs, ticker.now()), [iso, serverOffsetMs]);
  return useSyncExternalStore(ticker.subscribe, read, read);
}
