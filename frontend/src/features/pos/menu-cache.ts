import { useEffect, useState } from 'react';
import { apiClient, getSessionEpoch } from '../../lib/api-client';
import { isNewer, subscribeLive } from '../../lib/live';
import { MENU_VERSION_HEADER, SELLING_MENU_PATH } from './api';
import type { SellingMenu } from './types';

/**
 * The selling menu cache (docs/engineering/pos-1-contract.md 6.3): one copy of
 * `GET /api/pos/menu` per signed-in session, revalidated with its ETag (a
 * `304` keeps the copy). Readers at the same time share one request. While
 * someone shows the menu (Preview now, the POS screen in POS-2), a `MENU`
 * event newer than the copy, or a `data_reset` with `MENU`, re-reads it once,
 * MENU_REFRESH_DEBOUNCE_MS after the last such event. Sign-out drops it.
 */
export const MENU_REFRESH_DEBOUNCE_MS = 250;

interface Held {
  epoch: number;
  etag: string | null;
  version: string;
  menu: SellingMenu;
}

let held: Held | null = null;
/** The read on its way, with the session epoch it was started in (never reused after sign-out / sign-in). */
let inFlight: { epoch: number; promise: Promise<SellingMenu> } | null = null;
const listeners = new Set<(menu: SellingMenu) => void>();

function current(): Held | null {
  if (held && held.epoch !== getSessionEpoch()) held = null;
  return held;
}

/** The copy held for this session, if any (no request). */
export function heldSellingMenu(): SellingMenu | null {
  return current()?.menu ?? null;
}

/** The selling menu, revalidated with the server (one request, usually a 304). */
export function readSellingMenu(): Promise<SellingMenu> {
  const epoch = getSessionEpoch();
  if (inFlight && inFlight.epoch === epoch) return inFlight.promise;
  const before = current();
  const request = apiClient
    .getConditional<SellingMenu>(SELLING_MENU_PATH, before?.etag ?? null)
    .then(({ data, headers, status }) => {
      if (status === 304 && before) return before.menu;
      const version = data.menu_version ?? headers.get(MENU_VERSION_HEADER) ?? '0';
      if (epoch === getSessionEpoch()) {
        held = { epoch, etag: headers.get('ETag'), version, menu: data };
        for (const listener of [...listeners]) listener(data);
      }
      return data;
    })
    .finally(() => {
      if (inFlight?.promise === request) inFlight = null;
    });
  inFlight = { epoch, promise: request };
  return request;
}

/** Forget the copy (tests; sign-out is handled by the session epoch). */
export function forgetSellingMenu(): void {
  held = null;
  inFlight = null;
  stopLive();
}

// --- Live refresh while someone shows the menu ------------------------------
let liveOff: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** Highest event version seen since the last read, or 'reset' after a data_reset. */
let pending: string | null = null;

function schedule() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void refreshNow();
  }, MENU_REFRESH_DEBOUNCE_MS);
}

async function refreshNow(): Promise<void> {
  // A read already on its way may answer an older version: wait for it, then decide.
  if (inFlight) await inFlight.promise.catch(() => undefined);
  const wanted = pending;
  if (wanted === null) return;
  const copy = current();
  if (wanted !== 'reset' && copy && !isNewer(wanted, copy.version)) {
    pending = null;
    return;
  }
  pending = null;
  await readSellingMenu().catch(() => undefined);
}

function startLive() {
  if (liveOff) return;
  liveOff = subscribeLive('MENU', {
    onData: event => {
      const copy = current();
      if (copy && !isNewer(event.version, copy.version)) return;
      if (pending !== 'reset' && isNewer(event.version, pending)) pending = event.version;
      schedule();
    },
    onReset: () => {
      pending = 'reset';
      schedule();
    },
  });
}

function stopLive() {
  liveOff?.();
  liveOff = null;
  if (timer) clearTimeout(timer);
  timer = null;
  pending = null;
}

function listen(listener: (menu: SellingMenu) => void): () => void {
  listeners.add(listener);
  startLive();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopLive();
  };
}

export type SellingMenuState =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'live'; menu: SellingMenu };

/** The selling menu for a screen, kept current by MENU events while it is shown. */
export function useSellingMenu(): { state: SellingMenuState; retry: () => void } {
  const [state, setState] = useState<SellingMenuState>(() => {
    const copy = heldSellingMenu();
    return copy ? { status: 'live', menu: copy } : { status: 'loading' };
  });
  const [token, setToken] = useState(0);

  useEffect(() => {
    let ignore = false;
    const off = listen(menu => {
      if (!ignore) setState({ status: 'live', menu });
    });
    readSellingMenu()
      .then(menu => {
        if (!ignore) setState({ status: 'live', menu });
      })
      .catch((error: unknown) => {
        if (!ignore) setState(previous => (previous.status === 'live' ? previous : { status: 'error', error }));
      });
    return () => {
      ignore = true;
      off();
    };
  }, [token]);

  return { state, retry: () => setToken(value => value + 1) };
}
