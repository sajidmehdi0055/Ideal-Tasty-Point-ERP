import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveRows } from '../../lib/live';
import { useNewNotification } from '../notifications/new-notification';
import { useExtraLiveTopics } from '../notifications/NotificationsProvider';
import { getDashboard, type Dashboard } from './api';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 7): the figures are read once, and again when the app stream says
 * something changed — at once, then at most once per 5 seconds (the last change is kept) — and when the page comes
 * back into view. No timer asks the server on its own. Old figures stay on screen while the new ones load.
 */
export const REFETCH_GAP_MS = 5000;
/** The first `hello` of the stream this soon after the first read needs no second read. */
const FIRST_HELLO_MS = 3000;
const TOPICS = ['POS_ORDER', 'POS_RIDER', 'STOCK_POSITION', 'WASTAGE', 'REQUISITION', 'COUNT'] as const;

export interface DashboardState {
  data: Dashboard | null;
  failed: boolean;
  /** Server time minus this device's time, for "N min late" counted on screen. */
  offsetMs: number;
  refresh: () => void;
}

export function useDashboard(): DashboardState {
  const [state, setState] = useState<{ data: Dashboard | null; failed: boolean; offsetMs: number }>({ data: null, failed: false, offsetMs: 0 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastStart = useRef(0);
  const firstStart = useRef(0);
  const sequence = useRef(0);
  const applied = useRef(0);

  const read = useCallback(() => {
    lastStart.current = Date.now();
    if (firstStart.current === 0) firstStart.current = lastStart.current;
    const mine = ++sequence.current;
    getDashboard().then(
      data => {
        if (mine < applied.current) return;
        applied.current = mine;
        setState({ data, failed: false, offsetMs: Date.parse(data.server_time) - Date.now() });
      },
      () => {
        if (mine < applied.current) return;
        applied.current = mine;
        setState(previous => ({ ...previous, failed: true }));
      },
    );
  }, []);

  const refresh = useCallback(() => {
    if (timer.current) return;
    const wait = lastStart.current + REFETCH_GAP_MS - Date.now();
    if (wait <= 0) {
      read();
      return;
    }
    timer.current = setTimeout(() => {
      timer.current = null;
      read();
    }, wait);
  }, [read]);

  useEffect(() => {
    read();
    const visible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', visible);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [read, refresh]);

  useExtraLiveTopics(TOPICS, hello => {
    if (hello.fresh && Date.now() - firstStart.current > FIRST_HELLO_MS) refresh();
  });
  const rows = { onData: refresh, onReset: refresh };
  useLiveRows('POS_ORDER', rows);
  useLiveRows('POS_RIDER', rows);
  useLiveRows('STOCK_POSITION', rows);
  useLiveRows('WASTAGE', rows);
  useLiveRows('REQUISITION', rows);
  useLiveRows('COUNT', rows);
  useNewNotification(refresh);

  return { ...state, refresh };
}
