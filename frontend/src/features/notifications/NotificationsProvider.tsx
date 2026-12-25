import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { apiClient } from '../../lib/api-client';
import { BASE_LIVE_TOPICS, type LiveType } from '../../lib/live';
import { announceNewNotification } from './new-notification';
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

/** What a page learns at each `hello` of the app stream that carries its extra topics. */
export interface LiveTopicsHello {
  /** No Last-Event-ID was sent: nothing was caught up, so the page reads its data again. */
  fresh: boolean;
  /** The topics the server accepted on this connection. */
  topics: readonly string[];
}

interface LiveTopicsApi {
  /** Adds topics for the caller; returns the function that removes them again. */
  add: (topics: readonly string[], onHello: (hello: LiveTopicsHello) => void) => () => void;
}

const LiveTopicsContext = createContext<LiveTopicsApi | null>(null);

/**
 * POS-2 contract 9.5 (security review MINOR 8): a page asks for the live
 * topics it shows only while it is open — `/pos` adds `POS_ORDER`, `/kds`
 * adds `KDS_TICKET`. The provider reconnects its one stream with the new
 * `X-Live-Topics` and the last event id (the server catches up from it, so
 * nothing is lost) and drops the topics again when the page unmounts. The
 * global stream otherwise asks only `BASE_LIVE_TOPICS`.
 *
 * `onHello` runs at every `hello` whose accepted topics include all of
 * `topics` (the first after the reconnect, and after every later reconnect);
 * when `fresh` is true nothing was caught up and the page reads its data
 * again ("open the stream before the first read", 9.5).
 *
 * Outside a NotificationsProvider (tests, the STATION app, which opens its
 * own stream) the hook does nothing.
 */
export function useExtraLiveTopics(topics: readonly LiveType[], onHello?: (hello: LiveTopicsHello) => void): void {
  const api = useContext(LiveTopicsContext);
  const key = [...new Set(topics)].sort().join(',');
  const handlerRef = useRef(onHello);
  useLayoutEffect(() => {
    handlerRef.current = onHello;
  });
  useEffect(() => {
    if (!api || key === '') return undefined;
    const wanted = key.split(',');
    return api.add(wanted, hello => {
      if (wanted.every(topic => hello.topics.includes(topic))) handlerRef.current?.(hello);
    });
  }, [api, key]);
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
  // POS-2 9.5: extra live topics asked by the open pages (topic → number of pages asking) and their hello listeners.
  const extraTopicsRef = useRef(new Map<string, number>());
  const helloListenersRef = useRef(new Set<(hello: LiveTopicsHello) => void>());
  const statusRef = useRef<StreamStatus>('connecting');
  /** The topics changed on a live connection: the next resumed hello needs no notification re-read. */
  const topicSwitchRef = useRef(false);

  const currentTopics = useCallback((): string[] => {
    const extra = [...extraTopicsRef.current.keys()].filter(topic => !BASE_LIVE_TOPICS.includes(topic as LiveType)).sort();
    return [...BASE_LIVE_TOPICS, ...extra];
  }, []);

  const liveTopics = useMemo<LiveTopicsApi>(() => {
    const change = (update: () => void) => {
      const before = currentTopics().join(',');
      update();
      const next = currentTopics();
      if (next.join(',') === before) return;
      if (statusRef.current === 'live') topicSwitchRef.current = true;
      controllerRef.current?.setTopics(next);
    };
    return {
      add: (topics, onHello) => {
        helloListenersRef.current.add(onHello);
        change(() => {
          for (const topic of topics) extraTopicsRef.current.set(topic, (extraTopicsRef.current.get(topic) ?? 0) + 1);
        });
        return () => {
          helloListenersRef.current.delete(onHello);
          change(() => {
            for (const topic of topics) {
              const count = (extraTopicsRef.current.get(topic) ?? 0) - 1;
              if (count > 0) extraTopicsRef.current.set(topic, count);
              else extraTopicsRef.current.delete(topic);
            }
          });
        };
      },
    };
  }, [currentTopics]);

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
      announceNewNotification(); // DASH-1: the dashboard reads its figures again.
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
        const topicSwitch = topicSwitchRef.current;
        topicSwitchRef.current = false;
        const accepted = { fresh, topics: hello.topics ?? [] };
        for (const listener of [...helloListenersRef.current]) listener(accepted);
        // Reconnected only to change the live topics (9.5): notifications resumed from the last id, no re-read.
        if (topicSwitch && !fresh) return;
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
      onStatus: next => {
        statusRef.current = next;
        setStatus(next);
      },
      // The session ended: any call now answers 401 and the app shows Login.
      onRevoked: () => void apiClient.get('/api/auth/me').catch(() => {}),
    }, {
      hadActivity: () => activityRef.current.lastActivity > activityRef.current.lastRefresh,
      onRefreshed: () => { activityRef.current.lastRefresh = Date.now(); },
      // A page that mounted before the stream started (9.5) already counts.
      topics: currentTopics(),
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
  }, [onNotification, reload, currentTopics]);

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
      <LiveTopicsContext.Provider value={liveTopics}>{children}</LiveTopicsContext.Provider>
      <NotificationToasts
        notifications={toasts.map(id => byId.get(id)).filter((n): n is Notification => n !== undefined)}
        onDismiss={id => setToasts(current => current.filter(t => t !== id))}
      />
    </NotificationsContext.Provider>
  );
}
