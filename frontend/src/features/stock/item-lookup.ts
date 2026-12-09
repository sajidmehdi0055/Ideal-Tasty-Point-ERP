import { useCallback, useRef, useState } from 'react';
import { unitLabel } from '../../lib/format';
import { getItem } from '../items/api';
import type { Item } from '../items/types';

export type ItemLookupEntry = { status: 'live'; item: Item } | { status: 'error' };

/**
 * Item names for screens whose API answers carry only `item_id` (receipt,
 * purchase order and transfer details). Each id is read once with
 * `GET /api/inventory/items/:id` (item.view, which receipt.view and
 * transfer.view both require) and kept for the life of the page.
 */
export function useItemLookup() {
  const [entries, setEntries] = useState<ReadonlyMap<string, ItemLookupEntry>>(new Map());
  const requested = useRef(new Set<string>());

  const ensure = useCallback((ids: readonly string[]) => {
    const missing = [...new Set(ids)].filter(id => !requested.current.has(id));
    for (const id of missing) {
      requested.current.add(id);
      getItem(id)
        .then(item => setEntries(current => new Map(current).set(id, { status: 'live', item })))
        .catch(() => {
          // Allow a later ensure() to try again (e.g. when the dialog is reopened).
          requested.current.delete(id);
          setEntries(current => new Map(current).set(id, { status: 'error' }));
        });
    }
  }, []);

  /** Already-loaded item, if any. */
  const itemOf = useCallback(
    (id: string): Item | undefined => {
      const entry = entries.get(id);
      return entry?.status === 'live' ? entry.item : undefined;
    },
    [entries],
  );

  /** "Basmati Rice" (loaded), "Item unavailable" (failed) or "Loading…". */
  const nameOf = useCallback(
    (id: string): string => {
      const entry = entries.get(id);
      if (!entry) return 'Loading…';
      return entry.status === 'live' ? entry.item.item_name : 'Item unavailable';
    },
    [entries],
  );

  /** Display unit of the item's Base UOM ("kg"), or '' while unknown. */
  const unitOf = useCallback(
    (id: string): string => {
      const entry = entries.get(id);
      return entry?.status === 'live' ? unitLabel(entry.item.base_uom) : '';
    },
    [entries],
  );

  return { ensure, itemOf, nameOf, unitOf };
}

export type ItemLookup = ReturnType<typeof useItemLookup>;
