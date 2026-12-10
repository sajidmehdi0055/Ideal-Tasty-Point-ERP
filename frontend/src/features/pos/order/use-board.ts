import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isNewer, useLiveRows } from '../../../lib/live';
import { listOrders } from '../api';
import type { PosOrder, PosOrderRow, PosStart } from '../types';
import { rowOf } from './shared';
import { playReadySound } from './sound';

/**
 * The order board (docs/engineering/pos-2-contract.md 11.3, 9.5): In kitchen
 * and Ready from `start.board`, Done paged on demand; every newer row — from a
 * POS_ORDER event, the Send answer or a Done answer — replaces the row and
 * moves it between the tabs, never by reloading the list (ADR-0021). A row the
 * board knew as IN_KITCHEN arriving as READY plays one sound and is
 * highlighted for 10 s (R-38); nothing sounds on the initial load.
 */
export const READY_HIGHLIGHT_MS = 10_000;
export const DONE_PAGE_SIZE = 50;
const IDLE: DoneState = { status: 'idle', nextCursor: null, more: 'idle' };

export interface DoneState {
  status: 'idle' | 'loading' | 'live' | 'error';
  nextCursor: string | null;
  more: 'idle' | 'loading' | 'error';
}

export interface Board {
  inKitchen: PosOrderRow[];
  ready: PosOrderRow[];
  done: PosOrderRow[];
  doneState: DoneState;
  truncated: boolean;
  highlighted: ReadonlySet<string>;
  /** The newest row known for an order (for the detail drawer). */
  rowById: (id: string) => PosOrderRow | undefined;
  /** A save's answer (Send, add items, Done): applied like an event, without a sound. */
  applySaved: (order: PosOrder | PosOrderRow) => void;
  /** The start data (first load and every re-read): the truth for In kitchen and Ready. */
  applyStart: (start: PosStart) => void;
  loadDone: () => void;
  loadMoreDone: () => void;
}

const byCreated = (a: PosOrderRow, b: PosOrderRow) =>
  a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const byDoneDesc = (a: PosOrderRow, b: PosOrderRow) => {
  const left = a.done_at ?? '';
  const right = b.done_at ?? '';
  return left < right ? 1 : left > right ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

export function usePosBoard({
  onDataReset,
}: {
  /** `data_reset` with POS_ORDER (debounced 500 ms by useLiveRows): read the start data again. */
  onDataReset: () => void;
}): Board {
  const [dayId, setDayId] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const dayRef = useRef<string | null>(null);
  const [rows, setRows] = useState<ReadonlyMap<string, PosOrderRow>>(new Map());
  const rowsRef = useRef<ReadonlyMap<string, PosOrderRow>>(new Map());
  const [highlighted, setHighlighted] = useState<ReadonlySet<string>>(new Set());
  // The Done list belongs to one day: a new day starts it again.
  const [doneOf, setDoneOf] = useState<{ dayId: string | null; state: DoneState }>({ dayId, state: IDLE });
  const doneState = doneOf.dayId === dayId ? doneOf.state : IDLE;
  const setDoneState = useCallback(
    (update: DoneState | ((current: DoneState) => DoneState)) =>
      setDoneOf(current => {
        const base = current.dayId === dayRef.current ? current.state : IDLE;
        return { dayId: dayRef.current, state: typeof update === 'function' ? update(base) : update };
      }),
    [],
  );
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const commit = useCallback((next: ReadonlyMap<string, PosOrderRow>) => {
    rowsRef.current = next;
    setRows(next);
  }, []);

  // The start data (first load and every re-read) is the truth for In kitchen and Ready; Done rows already
  // shown stay; a row remembered newer than the answer (an event that overtook the read) is kept.
  const applyStart = useCallback(
    (start: PosStart) => {
      const day = start.day?.id ?? null;
      dayRef.current = day;
      setDayId(day);
      setTruncated(start.board.truncated);
      const next = new Map<string, PosOrderRow>();
      for (const row of rowsRef.current.values()) if (row.kitchen_status === 'DONE' && row.business_day_id === day) next.set(row.id, row);
      for (const row of [...start.board.in_kitchen, ...start.board.ready]) {
        const known = rowsRef.current.get(row.id);
        next.set(row.id, known && isNewer(known.live_version, row.live_version) ? known : row);
      }
      commit(next);
    },
    [commit],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const highlight = useCallback((id: string) => {
    setHighlighted(current => new Set(current).add(id));
    const existing = timers.current.get(id);
    if (existing) clearTimeout(existing);
    timers.current.set(
      id,
      setTimeout(() => {
        timers.current.delete(id);
        setHighlighted(current => {
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }, READY_HIGHLIGHT_MS),
    );
  }, []);

  const apply = useCallback(
    (incoming: PosOrderRow, fromEvent: boolean) => {
      const known = rowsRef.current.get(incoming.id);
      if (known && !isNewer(incoming.live_version, known.live_version)) return;
      // Only the open day's orders are on the board.
      if (!known && (dayRef.current === null || incoming.business_day_id !== dayRef.current)) return;
      const next = new Map(rowsRef.current);
      next.set(incoming.id, incoming);
      commit(next);
      if (fromEvent && known?.kitchen_status === 'IN_KITCHEN' && incoming.kitchen_status === 'READY') {
        playReadySound();
        highlight(incoming.id);
      }
    },
    [commit, highlight],
  );

  useLiveRows('POS_ORDER', {
    onData: event => {
      const fields = event.fields as unknown as PosOrderRow;
      if (!fields || typeof fields.id !== 'string') return;
      apply({ ...fields, live_version: fields.live_version ?? event.version }, true);
    },
    onReset: onDataReset,
  });

  const applySaved = useCallback((order: PosOrder | PosOrderRow) => apply(rowOf(order), false), [apply]);

  const loadPage = useCallback(
    (cursor: string | null) => {
      const day = dayRef.current;
      return listOrders({ state: 'DONE', ...(day ? { day_id: day } : {}), limit: DONE_PAGE_SIZE, cursor }).then(page => {
        if (dayRef.current !== day) return null;
        const next = new Map(rowsRef.current);
        for (const row of page.rows) {
          const known = next.get(row.id);
          if (!known || isNewer(row.live_version, known.live_version)) next.set(row.id, row);
        }
        commit(next);
        return page.nextCursor;
      });
    },
    [commit],
  );

  const loadDone = useCallback(() => {
    setDoneState({ status: 'loading', nextCursor: null, more: 'idle' });
    loadPage(null).then(
      cursor => {
        if (cursor !== null) setDoneState({ status: 'live', nextCursor: cursor, more: 'idle' });
        else setDoneState(current => (current.status === 'loading' ? { status: 'live', nextCursor: null, more: 'idle' } : current));
      },
      () => setDoneState({ status: 'error', nextCursor: null, more: 'idle' }),
    );
  }, [loadPage, setDoneState]);

  const loadMoreDone = useCallback(() => {
    const cursor = doneState.nextCursor;
    if (!cursor) return;
    setDoneState(current => ({ ...current, more: 'loading' }));
    loadPage(cursor).then(
      next => setDoneState({ status: 'live', nextCursor: next, more: 'idle' }),
      () => setDoneState(current => ({ ...current, more: 'error' })),
    );
  }, [doneState.nextCursor, loadPage, setDoneState]);

  const lists = useMemo(() => {
    const inKitchen: PosOrderRow[] = [];
    const ready: PosOrderRow[] = [];
    const done: PosOrderRow[] = [];
    for (const row of rows.values()) {
      if (dayId !== null && row.business_day_id !== dayId) continue;
      if (row.kitchen_status === 'IN_KITCHEN') inKitchen.push(row);
      else if (row.kitchen_status === 'READY') ready.push(row);
      else done.push(row);
    }
    return { inKitchen: inKitchen.sort(byCreated), ready: ready.sort(byCreated), done: done.sort(byDoneDesc) };
  }, [rows, dayId]);

  const rowById = useCallback((id: string) => rows.get(id), [rows]);

  return {
    ...lists,
    doneState,
    truncated,
    highlighted,
    rowById,
    applySaved,
    applyStart,
    loadDone,
    loadMoreDone,
  };
}
