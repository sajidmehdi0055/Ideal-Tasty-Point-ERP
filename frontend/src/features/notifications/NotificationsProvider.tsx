import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiClient } from '../../lib/api-client';
import { listNotifications, markNotificationsDelivered, markNotificationsRead } from './api';
import { NotificationToasts } from './NotificationToasts';
import { startNotificationStream, refreshAndResume, type StreamController, type StreamStatus } from './stream';
import { isOpenAction, type Notification } from './types';

/**
 * Live notifications for the signed-in user (design 3.1, 9): one stream per
 * tab, the latest notifications kept by id and updated in place (read on
 * another device, resolved by another approver), the unread and "needs
 * action" counts, and toasts for new alerts. Screens read it with
 * useNotifications(); outside the provider the bell renders nothing.
 */
export interface NotificationsValue {
  status: StreamStatus;
  /** Newest first. */
  items: Notification[];
  byId: ReadonlyMap<string, Notification>;
  unreadCount: number;
  actionCount: number;
  markRead: (input: { ids: string[] } | { all: true }) => Promise<void>;
  /** "Live alerts paused, tap to continue": refresh the session (the person tapped) and reconnect. */
  resume: () => void;
  reload: () => Promise<void>;
}

const NotificationsContext = createContext<NotificationsValue | null>(null);

export function useNotifications(): NotificationsValue | null {
  return useContext(NotificationsContext);
}

const LIST_SIZE = 50;
const INFO_TOAST_MS = 10_000;

function sortNewest(map: ReadonlyMap<string, Notification>): Notification[] {
  return [...map.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : (a.id < b.id ? 1 : -1)));
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const [byId, setById] = useState<ReadonlyMap<string, Notification>>(new Map());
  const [counts, setCounts] = useState({ unread: 0, action: 0 });
  const [status, setStatus] = useState<StreamStatus>('connecting');
  const [toasts, setToasts] = useState<string[]>([]);
  // The source of truth for the stream handlers (they run outside render); state mirrors it for rendering.
  const byIdRef = useRef<ReadonlyMap<string, Notification>>(new Map());
  const controllerRef = useRef<StreamController | null>(null);
  const activityRef = useRef({ lastActivity: 0, lastRefresh: 0 });
  const countsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const apply = useCallback((incoming: Notification[], replace = false) => {
    const next = new Map(replace ? [] : byIdRef.current);
    for (const n of incoming) {
      const existing = next.get(n.id);
      if (!existing || existing.seq <= n.seq) next.set(n.id, n);
    }
    byIdRef.current = next;
    setById(next);
  }, []);

  // The change number the last list read covers, and the read on mount (in flight or done).
  const listedSeqRef = useRef<number | null>(null);
  const mountReadRef = useRef<Promise<void> | null>(null);

  const reload = useCallback(async () => {
    try {
      const list = await listNotifications({ limit: LIST_SIZE });
      apply(list.items, true);
      setCounts({ unread: list.unread_count, action: list.action_count });
      listedSeqRef.current = list.last_seq;
    } catch {
      // Offline or the server is down: the stream's back-off brings it back.
    }
  }, [apply]);

  /** A change to a notification this tab has not loaded: the counts are re-read (debounced). */
  const refreshCounts = useCallback(() => {
    if (countsTimer.current) clearTimeout(countsTimer.current);
    countsTimer.current = setTimeout(() => {
      void listNotifications({ limit: 1 }).then(list => setCounts({ unread: list.unread_count, action: list.action_count }), () => {});
    }, 300);
  }, []);

  const onNotification = useCallback((n: Notification) => {
    const previous = byIdRef.current.get(n.id);
    if (previous && previous.seq >= n.seq) return;
    if (previous) {
      setCounts(c => ({
        unread: c.unread + (n.read_at === null ? 1 : 0) - (previous.read_at === null ? 1 : 0),
        action: c.action + (isOpenAction(n) ? 1 : 0) - (isOpenAction(previous) ? 1 : 0),
      }));
    } else if (n.read_at === null && n.resolved_at === null) {
      setCounts(c => ({ unread: c.unread + 1, action: c.action + (isOpenAction(n) ? 1 : 0) }));
    } else {
      refreshCounts();
    }
    apply([n]);
    const isNew = !previous && n.read_at === null && n.resolved_at === null;
    if (isNew) {
      setToasts(current => [...current.filter(id => id !== n.id), n.id]);
      if (n.kind === 'INFO') setTimeout(() => setToasts(current => current.filter(id => id !== n.id)), INFO_TOAST_MS);
    }
    // Seen live on a visible page: P1b skips the phone push for this version (design 3.2).
    if (n.resolved_at === null && typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void markNotificationsDelivered([n.id]).catch(() => {});
    }
  }, [apply, refreshCounts]);

  useEffect(() => {
    activityRef.current.lastRefresh = Date.now();
    // A normal request on mount: the bell is right even when the stream cannot connect (QA note).
    mountReadRef.current = Promise.resolve().then(reload);
    const controller = startNotificationStream({
      // Every (re)connect: the counts from hello, and the list again (what changed while offline).
      // The first hello after the mount read does not read the list a second time when that read
      // already covers it (QA 2026-12-10: two identical list reads on every page load).
      onHello: (hello, fresh) => {
        setCounts({ unread: hello.unread_count, action: hello.action_count });
        const mountRead = mountReadRef.current;
        mountReadRef.current = null;
        if (fresh && mountRead) {
          void mountRead.then(() => {
            if (listedSeqRef.current === null || listedSeqRef.current < hello.last_seq) void reload();
          });
          return;
        }
        void reload();
      },
      onNotification,
      onReset: () => void reload(),
      onStatus: setStatus,
      // The session ended: any call now answers 401 and the app shows Login.
      onRevoked: () => void apiClient.get('/api/auth/me').catch(() => {}),
    }, {
      hadActivity: () => activityRef.current.lastActivity > activityRef.current.lastRefresh,
      onRefreshed: () => { activityRef.current.lastRefresh = Date.now(); },
    });
    controllerRef.current = controller;
    const mark = () => { activityRef.current.lastActivity = Date.now(); };
    const wake = () => { if (document.visibilityState === 'visible') controller.resume(); };
    const events = ['keydown', 'pointerdown', 'touchstart'] as const;
    for (const name of events) window.addEventListener(name, mark, { passive: true });
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      controller.stop();
      for (const name of events) window.removeEventListener(name, mark);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      if (countsTimer.current) clearTimeout(countsTimer.current);
    };
  }, [onNotification, reload]);

  const markRead = useCallback(async (input: { ids: string[] } | { all: true }) => {
    const now = new Date().toISOString();
    const ids = 'ids' in input ? new Set(input.ids) : null;
    // Shown at once; the stream brings the server's version (with its new seq).
    const next = new Map(byIdRef.current);
    for (const n of byIdRef.current.values()) if (n.read_at === null && (!ids || ids.has(n.id))) next.set(n.id, { ...n, read_at: now });
    byIdRef.current = next;
    setById(next);
    try {
      const { unread_count } = await markNotificationsRead(input);
      setCounts(c => ({ ...c, unread: unread_count }));
    } catch {
      void reload();
    }
  }, [reload]);

  const resume = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    void refreshAndResume(controller, () => { activityRef.current.lastRefresh = Date.now(); });
  }, []);

  const value = useMemo<NotificationsValue>(() => ({
    status, items: sortNewest(byId), byId, unreadCount: Math.max(0, counts.unread), actionCount: Math.max(0, counts.action),
    markRead, resume, reload,
  }), [status, byId, counts, markRead, resume, reload]);

  return (
    <NotificationsContext.Provider value={value}>
      {children}
      <NotificationToasts
        notifications={toasts.map(id => byId.get(id)).filter((n): n is Notification => n !== undefined)}
        onDismiss={id => setToasts(current => current.filter(t => t !== id))}
      />
    </NotificationsContext.Provider>
  );
}
