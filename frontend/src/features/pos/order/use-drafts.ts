import { useCallback, useEffect, useRef, useState } from 'react';
import { isNewer, useLiveRows } from '../../../lib/live';
import { listDrafts } from '../api';
import type { PosDraft } from '../types';

/**
 * Mahir 1.6 (docs/engineering/mahir-1.6-hold-drafts-contract.md F-5, 5.5): the held orders of this Counter's
 * counter. Read with `listDrafts` when the Counter opens, when the counter changes, on every start reload
 * (`reloadToken`: a reload, a fresh stream connection, a day started or closed) and on a POS_DRAFT live row of
 * this counter with a newer `live_version` (one small signal row per counter: no customer data on the stream).
 * The header count is the list's length. The Manager list of every counter (`all`) is read only while the
 * Hold orders window shows "Sab counters".
 */
export type DraftList = { status: 'idle' | 'loading' } | { status: 'live'; items: PosDraft[] } | { status: 'error'; error: unknown };

export interface DraftsState {
  /** This counter's open held orders (newest first). */
  list: DraftList;
  count: number;
  reload: () => void;
  /** Takes a resumed or removed draft off the list at once (the live row and the next read confirm it). */
  drop: (draftId: string) => void;
}

interface Answer {
  scope: string;
  token: string;
  list: DraftList;
}

/**
 * One list read per (scope, token). A re-read of the same scope keeps the rows on screen until its answer (no
 * flicker on every live signal); another scope (counter) shows "loading" until its own answer.
 */
function useListRead(read: (() => Promise<PosDraft[]>) | null, scope: string, token: string) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  useEffect(() => {
    if (!read) return undefined;
    let ignore = false;
    read().then(
      items => {
        if (!ignore) setAnswer({ scope, token, list: { status: 'live', items } });
      },
      (error: unknown) => {
        if (!ignore) setAnswer({ scope, token, list: { status: 'error', error } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [read, scope, token]);
  let list: DraftList = { status: 'idle' };
  if (read) {
    if (answer && answer.scope === scope && (answer.token === token || answer.list.status === 'live')) list = answer.list;
    else list = { status: 'loading' };
  }
  const drop = useCallback(
    (draftId: string) =>
      setAnswer(current =>
        current && current.list.status === 'live' ? { ...current, list: { status: 'live', items: current.list.items.filter(item => item.id !== draftId) } } : current,
      ),
    [],
  );
  return { list, drop };
}

export function useDrafts(counterId: string | null, enabled: boolean, reloadToken: number): DraftsState {
  const [token, setToken] = useState(0);
  const reload = useCallback(() => setToken(value => value + 1), []);
  const read = useCallback(() => listDrafts({ counterId: counterId ?? '' }), [counterId]);
  const { list, drop } = useListRead(enabled && counterId ? read : null, counterId ?? '', `${reloadToken}:${token}`);
  /** The newest POS_DRAFT version applied per counter. */
  const versions = useRef(new Map<string, string>());

  useLiveRows('POS_DRAFT', {
    onData: event => {
      const fields = event.fields as { pos_counter_id?: unknown; live_version?: unknown };
      if (!enabled || !counterId || fields.pos_counter_id !== counterId) return;
      const version = typeof fields.live_version === 'string' ? fields.live_version : event.version;
      if (!isNewer(version, versions.current.get(counterId))) return;
      versions.current.set(counterId, version);
      reload();
    },
    onReset: reload,
  });

  return { list, count: list.status === 'live' ? list.items.length : 0, reload, drop };
}

/** F-5: every counter's open held orders, read while `open` (the window's "Sab counters"); any POS_DRAFT row reads again. */
export function useAllDrafts(open: boolean): { list: DraftList; reload: () => void } {
  const [token, setToken] = useState(0);
  const reload = useCallback(() => setToken(value => value + 1), []);
  const read = useCallback(() => listDrafts({ all: true }), []);
  const { list } = useListRead(open ? read : null, 'all', String(token));
  useLiveRows('POS_DRAFT', {
    onData: () => {
      if (open) reload();
    },
    onReset: () => {
      if (open) reload();
    },
  });
  return { list, reload };
}
