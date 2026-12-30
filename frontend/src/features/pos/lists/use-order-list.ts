import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveRows } from '../../../lib/live';
import { usePagedList, type PageResult } from '../../../lib/paging';
import { getOrderSummary, type OrderListFilters } from '../api';
import { describePosError } from '../messages';
import type { OrderListSummary, PosOrderListRow } from '../types';

/**
 * One server-filtered order list (moved out of Done orders, Mahir 2.3, so the Delivery orders table shares it: UI
 * Counter 5): the paged rows, the totals of every matching order (`/summary`), the live re-read merged into the rows
 * shown (ADR-0021: never a page reload) and the people seen in the rows (no staff list is open to the Counter).
 */

/** The most rows one request may ask for (the server's page limit). */
const MAX_PAGE = 500;
/** A burst of live rows gives one re-read, this long after the last. */
export const ORDER_LIST_LIVE_DEBOUNCE_MS = 400;

/**
 * Merges a fresh first page into the rows shown (newest created first): rows in the page are replaced or added; a
 * shown row newer than the page's last row that the page no longer has (it left the filters) is dropped; older rows
 * (later pages) stay. A last page (no next cursor) is the whole list.
 */
export function mergeFirstPage<Row extends PosOrderListRow>(shown: readonly Row[], page: readonly Row[], hasMore: boolean): Row[] {
  if (!hasMore) return [...page];
  const fresh = new Map(page.map(row => [row.id, row]));
  const boundary = page.length > 0 ? page[page.length - 1]!.created_at : null;
  const kept = shown.filter(row => !fresh.has(row.id) && boundary !== null && row.created_at < boundary);
  return [...page, ...kept];
}

interface Person {
  name: string;
  received: boolean;
  placed: boolean;
}
/** The people of some rows added to those seen before (who took the money, who placed the order). */
function notePeople(seen: ReadonlyMap<string, Person>, rows: readonly PosOrderListRow[]): ReadonlyMap<string, Person> {
  const next = new Map(seen);
  const note = (id: string, name: string, which: 'received' | 'placed') => {
    const known = next.get(id);
    next.set(id, { received: known?.received ?? false, placed: known?.placed ?? false, name, [which]: true });
  };
  for (const row of rows) {
    if (row.received_by && row.received_by_name) note(row.received_by, row.received_by_name, 'received');
    note(row.placed_by, row.placed_by_name, 'placed');
  }
  return next;
}

export type ShownSummary = { status: 'live'; data: OrderListSummary } | { status: 'error' } | null;

/** `load` must be a stable function (a module function): the first page is read again when the filters or the page size change. */
export function useOrderList<Row extends PosOrderListRow>(
  filters: OrderListFilters,
  load: (filters: OrderListFilters, page: { limit?: number; cursor?: string | null }) => Promise<PageResult<Row>>,
  pageSize: number,
) {
  const key = useMemo(() => JSON.stringify([filters, pageSize]), [filters, pageSize]);
  const list = usePagedList<Row>(key, cursor => load(filters, { limit: pageSize, cursor }), describePosError);
  const { patch } = list;

  const [summary, setSummary] = useState<{ key: string; status: 'live'; data: OrderListSummary } | { key: string; status: 'error' } | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let ignore = false;
    getOrderSummary(filters).then(
      data => !ignore && setSummary({ key, status: 'live', data }),
      () => !ignore && setSummary(current => (current?.key === key && current.status === 'live' ? current : { key, status: 'error' })),
    );
    return () => {
      ignore = true;
    };
  }, [filters, key, version]);

  // ADR-0021: a live order row re-reads the rows shown and the totals (debounced), merged into the rows shown.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // After Load more the re-read covers the rows shown, so a later page does not go stale.
  const shownRows = list.state.status === 'live' ? list.state.rows.length : 0;
  const latest = useRef({ filters, load, pageSize, shownRows });
  useEffect(() => {
    latest.current = { filters, load, pageSize, shownRows };
  });
  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      const asked = latest.current;
      asked.load(asked.filters, { limit: Math.min(MAX_PAGE, Math.max(asked.pageSize, asked.shownRows)) }).then(
        page => {
          if (latest.current.filters !== asked.filters || latest.current.pageSize !== asked.pageSize) return;
          patch(rows => mergeFirstPage(rows, page.rows, page.nextCursor !== null));
        },
        () => undefined, // the next live row or Show brings it
      );
      setVersion(value => value + 1);
    }, ORDER_LIST_LIVE_DEBOUNCE_MS);
  }, [patch]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  useLiveRows('POS_ORDER', { onData: refresh, onReset: refresh });

  // Received by / Placed by: the people seen in the rows read; kept across filters.
  const rows = list.state.status === 'live' ? list.state.rows : null;
  const [people, setPeople] = useState<{ from: readonly Row[] | null; seen: ReadonlyMap<string, Person> }>({ from: null, seen: new Map() });
  if (rows && rows !== people.from) setPeople({ from: rows, seen: notePeople(people.seen, rows) });
  const peopleOptions = (which: 'received' | 'placed') =>
    [...people.seen]
      .filter(([, entry]) => entry[which])
      .map(([id, entry]) => ({ value: id, label: entry.name }))
      .sort((a, b) => a.label.localeCompare(b.label));

  const shown: ShownSummary = summary?.key === key ? summary : null;
  return { list, summary: shown, refresh, people: peopleOptions, version };
}
