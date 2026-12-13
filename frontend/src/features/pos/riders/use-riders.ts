import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isNewer, useLiveRows } from '../../../lib/live';
import { setNavBadge } from '../../../lib/nav-badges';
import type { RiderRow } from '../types';
import { isLate, isOut, riderOrder } from './rider-math';

/**
 * Riders with what each owes (docs/engineering/pos-4-contract.md 11.2, 14.4):
 * the start data's rows (or the outstanding list's), then every newer
 * POS_RIDER live row replaces its rider in place — no list reload
 * (ADR-0021). "Late" changes with time and no write: `useMinuteTick`
 * re-renders each minute. The late count is shown on the sidebar's Riders.
 */
export const RIDERS_NAV_PATH = '/pos/riders';

export interface RidersState {
  rows: RiderRow[]; // panel order (out first, oldest first)
  byId: (id: string) => RiderRow | undefined;
  apply: (row: RiderRow) => void;
  reset: (rows: readonly RiderRow[]) => void;
  lateCount: number;
  outCount: number;
}

export function useRiders(offsetMs: number, { badge = true }: { badge?: boolean } = {}): RidersState {
  const [map, setMap] = useState<ReadonlyMap<string, RiderRow>>(() => new Map());
  const mapRef = useRef(map);
  const commit = useCallback((next: ReadonlyMap<string, RiderRow>) => {
    mapRef.current = next;
    setMap(next);
  }, []);

  /** A new start (or list) answer is the truth; a row remembered newer than it (an event that overtook the read) stays. */
  const reset = useCallback(
    (rows: readonly RiderRow[]) => {
      const next = new Map<string, RiderRow>();
      for (const row of rows) {
        const known = mapRef.current.get(row.id);
        next.set(row.id, known && isNewer(known.live_version, row.live_version) ? known : row);
      }
      commit(next);
    },
    [commit],
  );

  const apply = useCallback(
    (row: RiderRow) => {
      const known = mapRef.current.get(row.id);
      if (known && !isNewer(row.live_version, known.live_version)) return;
      const next = new Map(mapRef.current);
      next.set(row.id, row);
      commit(next);
    },
    [commit],
  );

  useLiveRows('POS_RIDER', {
    onData: event => {
      const raw = event.fields as unknown as (RiderRow & { note_omitted?: true }) | undefined;
      if (!raw || typeof raw.id !== 'string') return;
      // Build note 19.2 item 1: a row over 1 KB comes without its note (`note: null, note_omitted: true`);
      // the note does not change with the money, so the one already held stays.
      const { note_omitted: noteOmitted, ...fields } = raw;
      const note = noteOmitted ? (mapRef.current.get(fields.id)?.note ?? null) : fields.note;
      apply({ ...fields, note, live_version: fields.live_version ?? event.version });
    },
  });

  const now = useMinuteTick();
  const rows = useMemo(() => [...map.values()].sort(riderOrder), [map]);
  const lateCount = rows.filter(row => row.out_orders > 0 && isLate(row.next_due_at, offsetMs, now)).length;
  const outCount = rows.filter(isOut).length;
  useEffect(() => {
    if (!badge) return undefined;
    setNavBadge(RIDERS_NAV_PATH, lateCount);
    return () => setNavBadge(RIDERS_NAV_PATH, 0);
  }, [badge, lateCount]);
  const byId = useCallback((id: string) => map.get(id), [map]);
  return { rows, byId, apply, reset, lateCount, outCount };
}

/** Re-renders each minute (late states, "late 12 min"); returns the device time of the last tick. */
export function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
