import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { isNewer, LIVE_RESET_DEBOUNCE_MS, subscribeLive } from '../../../lib/live';

/**
 * Setup screens and MENU events (docs/engineering/pos-1-contract.md 6.3): a
 * screen keeps `knownVersion` = the highest `X-Menu-Version` it has received
 * (its lists and its own saves). A MENU event not newer than that is its own
 * change (or older) and is ignored; a newer one — or a `data_reset` with MENU
 * — calls `onNewer` once, LIVE_RESET_DEBOUNCE_MS after the last event. The
 * check is made again when the timer fires, so a save whose answer arrives
 * after its own event does not reload the list.
 */
export function useMenuVersion(onNewer: () => void): {
  /** Record a version from an answer's `X-Menu-Version` (null/absent is ignored). */
  note: (version: string | null | undefined) => void;
  known: () => string | null;
} {
  const known = useRef<string | null>(null);
  const pending = useRef<string | null>(null);
  const handler = useRef(onNewer);
  useLayoutEffect(() => {
    handler.current = onNewer;
  });

  const note = useCallback((version: string | null | undefined) => {
    if (version && isNewer(version, known.current)) known.current = version;
  }, []);
  const getKnown = useCallback(() => known.current, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const wanted = pending.current;
        pending.current = null;
        if (wanted === 'reset' || (wanted !== null && isNewer(wanted, known.current))) handler.current();
      }, LIVE_RESET_DEBOUNCE_MS);
    };
    const off = subscribeLive('MENU', {
      onData: event => {
        if (!isNewer(event.version, known.current)) return;
        if (pending.current !== 'reset' && isNewer(event.version, pending.current)) pending.current = event.version;
        schedule();
      },
      onReset: () => {
        pending.current = 'reset';
        schedule();
      },
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, []);

  return { note, known: getKnown };
}
