import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from './api-client';

/**
 * Server paging (ADR-0021 D-01.2, backend/README.md "Paging"): list bodies stay
 * plain JSON arrays; when more rows follow, the response carries
 * `X-Next-Cursor` — sent back as `?cursor=` for the next page.
 */
export const NEXT_CURSOR_HEADER = 'X-Next-Cursor';

export interface PageResult<T> {
  rows: T[];
  /** Opaque cursor of the next page; null on the last page. */
  nextCursor: string | null;
}

/** Query string from the defined, non-empty values only (the servers' query schemas are strict). */
export function queryString(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** GET one page: the rows and the next cursor. */
export async function getPage<T>(path: string): Promise<PageResult<T> & { headers: Headers }> {
  const { data, headers } = await apiClient.getWithHeaders<T[]>(path);
  return { rows: data, nextCursor: headers.get(NEXT_CURSOR_HEADER), headers };
}

export type PagedState<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'live'; key: string; rows: T[]; nextCursor: string | null; more: 'idle' | 'loading' | 'error' };

/**
 * One server-paged list for a screen. `key` names the current filters: a new
 * key loads its first page (the rows of the old key are not shown meanwhile);
 * the same key again (retry) keeps the rows on screen until the new ones
 * arrive. `loadMore` appends the next page. `patch` changes rows in place —
 * a save updates its own row from the save response, never by reloading the
 * whole list (ADR-0021 D-01.1).
 */
export function usePagedList<T>(
  key: string,
  load: (cursor: string | null) => Promise<PageResult<T>>,
  describeError: (error: unknown) => string,
): {
  state: PagedState<T>;
  loadMore: () => void;
  retry: () => void;
  patch: (update: (rows: T[]) => T[]) => void;
} {
  // What was last answered, with the key (and retry token, for errors) it answers.
  type Answer = { status: 'error'; key: string; token: number; message: string } | (Extract<PagedState<T>, { status: 'live' }>);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [token, setToken] = useState(0);
  const loadRef = useRef(load);
  const describeRef = useRef(describeError);
  useEffect(() => {
    loadRef.current = load;
    describeRef.current = describeError;
  });
  // The key whose rows are on screen; a "load more" answer for an older key is dropped.
  const keyRef = useRef(key);

  useEffect(() => {
    let ignore = false;
    keyRef.current = key;
    loadRef
      .current(null)
      .then(page => {
        if (!ignore) setAnswer({ status: 'live', key, rows: page.rows, nextCursor: page.nextCursor, more: 'idle' });
      })
      .catch((error: unknown) => {
        if (!ignore) setAnswer({ status: 'error', key, token, message: describeRef.current(error) });
      });
    return () => {
      ignore = true;
    };
  }, [key, token]);

  // A new key shows "loading" until its first page arrives; a retry of the same
  // key keeps the rows on screen (and an error until the new answer).
  let state: PagedState<T> = { status: 'loading' };
  if (answer?.status === 'live' && answer.key === key) state = answer;
  else if (answer?.status === 'error' && answer.key === key && answer.token === token) state = { status: 'error', message: answer.message };
  const setState = setAnswer;

  const loadMore = useCallback(() => {
    if (answer?.status !== 'live' || answer.key !== key || !answer.nextCursor || answer.more === 'loading') return;
    const { key: forKey, nextCursor } = answer;
    setState(current => (current?.status === 'live' ? { ...current, more: 'loading' } : current));
    loadRef
      .current(nextCursor)
      .then(page => {
        if (keyRef.current !== forKey) return;
        setState(current =>
          current?.status === 'live' && current.key === forKey
            ? { ...current, rows: appendNew(current.rows, page.rows), nextCursor: page.nextCursor, more: 'idle' }
            : current,
        );
      })
      .catch(() => {
        if (keyRef.current !== forKey) return;
        setState(current => (current?.status === 'live' ? { ...current, more: 'error' } : current));
      });
  }, [answer, key, setState]);

  const retry = useCallback(() => setToken(value => value + 1), []);
  const patch = useCallback((update: (rows: T[]) => T[]) => {
    setAnswer(current => (current?.status === 'live' ? { ...current, rows: update(current.rows) } : current));
  }, []);

  return { state, loadMore, retry, patch };
}

/** The value, once it has stayed the same for `delayMs` (search boxes that ask the server). */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (Object.is(value, settled)) return;
    const timer = window.setTimeout(() => setSettled(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, settled, delayMs]);
  return settled;
}

/**
 * Appends a next page without the rows already shown (same id). A row saved
 * on this screen and put into the list (`patch`) can come again in a later
 * page; it must not be shown twice.
 */
export function appendNew<T>(shown: T[], page: T[]): T[] {
  const idOf = (row: T): unknown => (row as { id?: unknown }).id;
  const seen = new Set<unknown>(shown.map(idOf).filter(id => id !== undefined));
  return [...shown, ...page.filter(row => idOf(row) === undefined || !seen.has(idOf(row)))];
}

/** Replaces the row with the same id, or puts a new one first (a save answered by the server). */
export function upsertRow<T extends { id: string }>(rows: T[], saved: T): T[] {
  const index = rows.findIndex(row => row.id === saved.id);
  if (index === -1) return [saved, ...rows];
  const next = rows.slice();
  next[index] = saved;
  return next;
}
