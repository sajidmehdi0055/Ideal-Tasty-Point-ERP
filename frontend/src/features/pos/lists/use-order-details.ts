import { useEffect, useRef, useState } from 'react';
import { isNewer } from '../../../lib/live';
import { getOrder } from '../api';
import type { PosOrder, PosOrderRow } from '../types';

/**
 * The order detail (lines with their kitchen state, figures, hand-over, phone and address) of each card in the
 * Dine-in and Delivery lists (Mahir 2.6, 2.7). The cards follow the board's live rows (ADR-0021); one order is read
 * again only when its row arrives with a newer `live_version` than the detail held — never the whole list.
 * A failed read is retried with the next newer row.
 */
export function useOrderDetails(rows: readonly PosOrderRow[]): {
  detail: (id: string) => PosOrder | undefined;
  failed: (id: string) => boolean;
} {
  const [details, setDetails] = useState<ReadonlyMap<string, PosOrder>>(() => new Map());
  const [failures, setFailures] = useState<ReadonlyMap<string, string>>(() => new Map());
  const asked = useRef(new Map<string, string>());

  useEffect(() => {
    for (const row of rows) {
      const held = details.get(row.id);
      if (held && !isNewer(row.live_version, held.live_version)) continue;
      if (asked.current.get(row.id) === row.live_version) continue;
      asked.current.set(row.id, row.live_version);
      getOrder(row.id).then(
        order => {
          setDetails(current => {
            const known = current.get(order.id);
            if (known && !isNewer(order.live_version, known.live_version) && known.live_version !== order.live_version) return current;
            const next = new Map(current);
            next.set(order.id, order);
            return next;
          });
          setFailures(current => {
            if (!current.has(order.id)) return current;
            const next = new Map(current);
            next.delete(order.id);
            return next;
          });
        },
        () => setFailures(current => new Map(current).set(row.id, row.live_version)),
      );
    }
  }, [rows, details]);

  return {
    detail: id => details.get(id),
    failed: id => failures.has(id) && !details.has(id),
  };
}
