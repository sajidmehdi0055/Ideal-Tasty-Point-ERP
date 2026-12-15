import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Live data events (ADR-0021 D-02; design docs/engineering/live-data-events-design.md
 * 7): the one app-wide stream (features/notifications/stream.ts) dispatches
 * `data` and `data_reset` here; screens subscribe to the entity types they
 * show and patch their rows in place. No dependency, shell chunk.
 */
export const LIVE_TOPICS = [
  'TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'MENU', 'POS_ORDER', 'KDS_TICKET', 'POS_RIDER',
  // PUR-1 (pur-1-contract 10.1, 10.2): user-scoped purchaser rows; never in BASE_LIVE_TOPICS.
  'PURCHASER_PO', 'PURCHASER_PURCHASE',
  // PUR-2 (pur-2-contract 10.1, 10.2): the account (user-scoped) and the matching; no amounts; never in BASE_LIVE_TOPICS.
  'PURCHASER_ACCOUNT', 'PURCHASER_MATCH',
  // POS-5 (pos-5-contract 10.4): a department's spares, scoped like KDS_TICKET.
  'KDS_SPARE',
] as const;
export type LiveType = (typeof LIVE_TOPICS)[number];

/**
 * What the app-wide stream asks for on every page (POS-2 contract 9.5,
 * security review MINOR 8): POS_ORDER and KDS_TICKET are NOT in it. A page
 * that shows them adds them while it is open (`useExtraLiveTopics`, in
 * features/notifications/NotificationsProvider): `/pos` adds POS_ORDER,
 * `/kds` adds KDS_TICKET. POS-4 (pos-4-contract 11.2): `/pos` and `/pos/riders`
 * add POS_RIDER for a holder of `pos.rider.view`. PUR-1 (contract 10.2): the
 * purchaser shell adds PURCHASER_PO and PURCHASER_PURCHASE; the Manager's
 * purchaser screens add PURCHASER_PURCHASE.
 */
export const BASE_LIVE_TOPICS: readonly LiveType[] = ['TRANSFER', 'REQUISITION', 'COUNT', 'STOCK_POSITION', 'MENU'];

export interface LiveEvent {
  type: string;
  id: string;
  /** live_version of the entity, a decimal string (compared as an integer). */
  version: string;
  op: 'UPSERT' | 'BULK';
  /** The list row of the screen, the same shape as the list API's row. */
  fields: Record<string, unknown>;
}

interface Subscriber {
  onData?: (event: LiveEvent) => void;
  onReset?: () => void;
}

const subscribers = new Map<string, Set<Subscriber>>();

export function subscribeLive(type: string, subscriber: Subscriber): () => void {
  let set = subscribers.get(type);
  if (!set) {
    set = new Set();
    subscribers.set(type, set);
  }
  set.add(subscriber);
  return () => {
    set.delete(subscriber);
  };
}

/** Called by the stream for each `data` message. */
export function dispatchLiveData(event: LiveEvent): void {
  for (const subscriber of [...(subscribers.get(event.type) ?? [])]) subscriber.onData?.(event);
}

/** Called by the stream for `data_reset`: the screens of these types reload their visible page. */
export function dispatchLiveReset(types: readonly string[]): void {
  for (const type of types) for (const subscriber of [...(subscribers.get(type) ?? [])]) subscriber.onReset?.();
}

/** A burst of `data_reset` (one per second at most from the server) gives one reload, this long after the last. */
export const LIVE_RESET_DEBOUNCE_MS = 500;

/**
 * Subscribes for the life of the component; the latest handlers are always
 * used. `onReset` is debounced (LIVE_RESET_DEBOUNCE_MS): a flood of changes
 * reloads the visible page once, not once per reset.
 */
export function useLiveRows(type: LiveType, handlers: Subscriber): void {
  const ref = useRef(handlers);
  useLayoutEffect(() => {
    ref.current = handlers;
  });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = subscribeLive(type, {
      onData: event => ref.current.onData?.(event),
      onReset: () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          ref.current.onReset?.();
        }, LIVE_RESET_DEBOUNCE_MS);
      },
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [type]);
}

/** Versions compare as integers; a missing version is older than any. */
export function isNewer(version: string | null | undefined, than: string | null | undefined): boolean {
  if (version === null || version === undefined || version === '') return false;
  if (than === null || than === undefined || than === '') return true;
  return BigInt(version) > BigInt(than);
}

export interface LiveRowRules<T> {
  /** Does the row belong on the screen with its current filters (tab, search)? */
  fits: (row: T) => boolean;
  /** All rows of the filter are loaded (no "Load more"): a new row can be placed anywhere. */
  complete: boolean;
  /** Newest-first sort key (created_at, then id); a new row is inserted at its place. */
  sortKey?: (row: T) => string;
}

/**
 * Applies a newer row (from an event or a save's answer) to the rows on screen
 * (design 7.2, 7.3): an event that is not newer than the row shown is dropped;
 * a row that no longer fits leaves the tab; a new row that fits and sorts
 * inside the loaded range is inserted at its place; beyond it, it is ignored
 * ("Load more" brings it).
 */
export function applyLiveRow<T extends { id: string; live_version?: string }>(rows: T[], row: T, rules: LiveRowRules<T>): T[] {
  const index = rows.findIndex(entry => entry.id === row.id);
  if (index >= 0) {
    // A row without a version (a save answered by an older server) always replaces.
    if (row.live_version !== undefined && !isNewer(row.live_version, rows[index]!.live_version)) return rows;
    if (!rules.fits(row)) return rows.filter((_, i) => i !== index);
    const next = rows.slice();
    next[index] = row;
    return next;
  }
  if (!rules.fits(row)) return rows;
  const key = rules.sortKey ?? ((entry: T) => `${(entry as { created_at?: string }).created_at ?? ''}|${entry.id}`);
  const mine = key(row);
  const at = rows.findIndex(entry => key(entry) < mine);
  if (at === -1) return rules.complete ? [...rows, row] : rows;
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

/** A detail screen reads its one record again this long after the last newer event (design 7.3). */
export const LIVE_REFETCH_DEBOUNCE_MS = 300;

/** The list APIs' search (`ILIKE '%text%'` on a few columns), for deciding whether a live row fits the screen. */
export function matchesSearch(search: string, values: readonly (string | null | undefined)[]): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return values.some(value => typeof value === 'string' && value.toLowerCase().includes(needle));
}

/**
 * The newest row a screen has applied per id, whatever brought it: a list
 * answer, its own save, a refetch or an event (design 7.2). Rows that are not
 * newer are dropped; a list answer older than an event already applied keeps
 * the event's row.
 */
export class LiveRowMemo<T extends { id: string; live_version?: string }> {
  private readonly rows = new Map<string, T>();

  /** The newest of the remembered row and the row on screen. */
  latest(id: string, shown?: T): T | undefined {
    const memo = this.rows.get(id);
    if (!memo) return shown;
    if (!shown) return memo;
    return isNewer(shown.live_version, memo.live_version) ? shown : memo;
  }

  /**
   * Remembers `row` when it is newer than what is known. Returns the row it
   * follows (`before`: undefined when the screen never had it), or null when
   * `row` is stale or a duplicate and must be dropped.
   */
  accept(row: T, shown?: T): { before: T | undefined } | null {
    const before = this.latest(row.id, shown);
    if (before && row.live_version !== undefined && before.live_version !== undefined && !isNewer(row.live_version, before.live_version)) {
      return null;
    }
    this.rows.set(row.id, row);
    return { before };
  }

  /** A list answer's row, or the newer remembered one. */
  fresher(row: T): T {
    const memo = this.rows.get(row.id);
    return memo && isNewer(memo.live_version, row.live_version) ? memo : row;
  }
}

/**
 * The newest version a screen has applied per key, for rows without an `id`
 * (stock positions: `item:location`). `accept` returns false for a version
 * that is not newer than the one remembered or the one shown.
 */
export class VersionMemo {
  private readonly versions = new Map<string, string>();

  latest(key: string): string | undefined {
    return this.versions.get(key);
  }

  accept(key: string, version: string, shown?: string): boolean {
    const known = this.versions.get(key);
    if (known !== undefined && !isNewer(version, known)) return false;
    if (shown !== undefined && !isNewer(version, shown)) return false;
    this.versions.set(key, version);
    return true;
  }
}
