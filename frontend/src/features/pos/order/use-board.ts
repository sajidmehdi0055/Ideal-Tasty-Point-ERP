import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isNewer, useLiveRows } from '../../../lib/live';
import { getOrder, listOrders, listUnpaidOrders } from '../api';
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
export const UNPAID_PAGE_SIZE = 100;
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
  /** POS-3 13.5: unpaid and waiting-for-approval orders of the day, oldest first. */
  unpaid: PosOrderRow[];
  unpaidState: DoneState;
  /** "Unpaid (n)": the start data's count followed live, exact once the whole list is loaded. */
  unpaidCount: number;
  loadUnpaid: () => void;
  loadMoreUnpaid: () => void;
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
  /** The open day the board shows (null before the start data / with no open day). */
  dayId: string | null;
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
  onRow,
}: {
  /** `data_reset` with POS_ORDER (debounced 500 ms by useLiveRows): read the start data again. */
  onDataReset: () => void;
  /** POS-3: every newer row applied (event or save), e.g. to follow a credit request waiting for approval. */
  onRow?: (row: PosOrderRow) => void;
}): Board {
  const onRowRef = useRef(onRow);
  useLayoutEffect(() => {
    onRowRef.current = onRow;
  });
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
  // POS-3 13.5: the Unpaid tab. The count starts from start.unpaid_count and follows the live rows.
  const [unpaidOf, setUnpaidOf] = useState<{ dayId: string | null; state: DoneState }>({ dayId, state: IDLE });
  const unpaidState = unpaidOf.dayId === dayId ? unpaidOf.state : IDLE;
  const setUnpaidState = useCallback(
    (update: DoneState | ((current: DoneState) => DoneState)) =>
      setUnpaidOf(current => {
        const base = current.dayId === dayRef.current ? current.state : IDLE;
        return { dayId: dayRef.current, state: typeof update === 'function' ? update(base) : update };
      }),
    [],
  );
  const [unpaidBase, setUnpaidBase] = useState<{ base: number; delta: number; exact: boolean }>({ base: 0, delta: 0, exact: false });

  const commit = useCallback((next: ReadonlyMap<string, PosOrderRow>) => {
    rowsRef.current = next;
    setRows(next);
  }, []);

  // The start data (first load and every re-read) is the truth for In kitchen and Ready; Done rows already
  // shown stay; a row remembered newer than the answer (an event that overtook the read) is kept.
  const applyStart = useCallback(
    (start: PosStart) => {
      const day = start.day?.id ?? null;
      const sameDay = dayRef.current === day;
      dayRef.current = day;
      setDayId(day);
      setTruncated(start.board.truncated);
      setUnpaidBase(current => ({ base: start.unpaid_count ?? 0, delta: 0, exact: sameDay && current.exact }));
      const next = new Map<string, PosOrderRow>();
      // Done rows already shown (the Done and Unpaid tabs) stay; so do orders of an earlier day still out with a
      // rider (pos-4-contract 6.4 / PKQ-43: the Unpaid list carries them and `unpaid_count` counts them).
      for (const row of rowsRef.current.values()) {
        if ((row.kitchen_status === 'DONE' && row.business_day_id === day) || isCarried(row, day)) next.set(row.id, row);
      }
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
    (incoming: PosOrderRow, fromEvent: boolean, sameVersion = false) => {
      const known = rowsRef.current.get(incoming.id);
      // sameVersion: the order read after a row without its names (21.2) replaces the row of the same version.
      if (known && !isNewer(incoming.live_version, known.live_version) && !(sameVersion && incoming.live_version === known.live_version)) return;
      // Only the open day's orders are on the board.
      if (!known && (dayRef.current === null || incoming.business_day_id !== dayRef.current)) return;
      const next = new Map(rowsRef.current);
      next.set(incoming.id, incoming);
      commit(next);
      // The Unpaid count: a known row changes state; an unknown Done row was counted already; a new order was not.
      const wasUnpaid = known ? owesMoney(known.payment_state) : incoming.kitchen_status === 'DONE';
      const isUnpaid = owesMoney(incoming.payment_state);
      if (wasUnpaid !== isUnpaid) setUnpaidBase(current => ({ ...current, delta: current.delta + (isUnpaid ? 1 : -1) }));
      onRowRef.current?.(incoming);
      if (fromEvent && known?.kitchen_status === 'IN_KITCHEN' && incoming.kitchen_status === 'READY') {
        playReadySound();
        highlight(incoming.id);
      }
    },
    [commit, highlight],
  );

  useLiveRows('POS_ORDER', {
    onData: event => {
      const raw = event.fields as unknown as (Omit<PosOrderRow, 'counter_name'> & { counter_name: string | null; names_omitted?: true }) | undefined;
      if (!raw || typeof raw.id !== 'string') return;
      const { names_omitted: namesOmitted, ...fields } = raw;
      const version = fields.live_version ?? event.version;
      if (!namesOmitted) {
        apply({ ...fields, counter_name: fields.counter_name ?? '', live_version: version }, true);
        return;
      }
      // pos-5-contract.md 21.2: a row over 1 KB comes without the customer, table and counter names. The names held
      // (Mahir 1.4: and the waiter name) stay meanwhile (a known order), and the order is read for them; an unknown order waits for that read.
      const known = rowsRef.current.get(fields.id);
      if (known) {
        apply(
          { ...fields, customer_name: known.customer_name, table_name: known.table_name, counter_name: known.counter_name, waiter_name: known.waiter_name, live_version: version },
          true,
        );
      }
      getOrder(fields.id).then(
        order => apply(rowOf(order), !known, true),
        () => undefined, // the next row or re-read brings it
      );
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

  const loadUnpaidPage = useCallback(
    (cursor: string | null) => {
      const day = dayRef.current;
      return listUnpaidOrders({ ...(day ? { day_id: day } : {}), limit: UNPAID_PAGE_SIZE, cursor }).then(page => {
        if (dayRef.current !== day) return null;
        const next = new Map(rowsRef.current);
        for (const row of page.rows) {
          const known = next.get(row.id);
          if (!known || isNewer(row.live_version, known.live_version)) next.set(row.id, row);
        }
        commit(next);
        if (page.nextCursor === null) setUnpaidBase(current => ({ ...current, exact: true }));
        return page.nextCursor;
      });
    },
    [commit],
  );

  const loadUnpaid = useCallback(() => {
    setUnpaidState({ status: 'loading', nextCursor: null, more: 'idle' });
    loadUnpaidPage(null).then(
      cursor => setUnpaidState({ status: 'live', nextCursor: cursor, more: 'idle' }),
      () => setUnpaidState({ status: 'error', nextCursor: null, more: 'idle' }),
    );
  }, [loadUnpaidPage, setUnpaidState]);

  const loadMoreUnpaid = useCallback(() => {
    const cursor = unpaidState.nextCursor;
    if (!cursor) return;
    setUnpaidState(current => ({ ...current, more: 'loading' }));
    loadUnpaidPage(cursor).then(
      next => setUnpaidState({ status: 'live', nextCursor: next, more: 'idle' }),
      () => setUnpaidState(current => ({ ...current, more: 'error' })),
    );
  }, [unpaidState.nextCursor, loadUnpaidPage, setUnpaidState]);

  const lists = useMemo(() => {
    const inKitchen: PosOrderRow[] = [];
    const ready: PosOrderRow[] = [];
    const done: PosOrderRow[] = [];
    const unpaid: PosOrderRow[] = [];
    for (const row of rows.values()) {
      if (dayId !== null && row.business_day_id !== dayId) {
        // POS-4 (6.4, PKQ-43): an earlier day's order still out with a rider is on the Unpaid tab only.
        if (isCarried(row, dayId)) unpaid.push(row);
        continue;
      }
      if (row.payment_state && owesMoney(row.payment_state)) unpaid.push(row);
      if (row.kitchen_status === 'IN_KITCHEN') inKitchen.push(row);
      else if (row.kitchen_status === 'READY') ready.push(row);
      else done.push(row);
    }
    return { inKitchen: inKitchen.sort(byCreated), ready: ready.sort(byCreated), done: done.sort(byDoneDesc), unpaid: unpaid.sort(byCreated) };
  }, [rows, dayId]);
  const unpaidCount = unpaidBase.exact ? lists.unpaid.length : Math.max(0, unpaidBase.base + unpaidBase.delta);

  const rowById = useCallback((id: string) => rows.get(id), [rows]);

  return {
    ...lists,
    doneState,
    unpaidState,
    unpaidCount,
    loadUnpaid,
    loadMoreUnpaid,
    truncated,
    highlighted,
    rowById,
    applySaved,
    applyStart,
    loadDone,
    loadMoreDone,
    dayId,
  };
}

/** An order of an earlier day than the open one, still out with a rider (pos-4-contract 6.4, PKQ-43: carried over a day close). */
export function isCarried(row: PosOrderRow, openDayId: string | null): boolean {
  return openDayId !== null && row.business_day_id !== openDayId && row.payment_state === 'WITH_RIDER';
}

/** Still to be paid: not paid, not cancelled whole, not written off with its rider (POS-5 10.1). */
export function owesMoney(state: PosOrderRow['payment_state']): boolean {
  return state !== 'PAID' && state !== 'CANCELLED' && state !== 'WRITTEN_OFF';
}
