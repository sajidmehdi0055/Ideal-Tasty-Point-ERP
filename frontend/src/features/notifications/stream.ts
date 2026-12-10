import { getAccessToken, refreshSession } from '../../lib/api-client';
import { BASE_LIVE_TOPICS, dispatchLiveData, dispatchLiveReset, type LiveEvent } from '../../lib/live';
import type { Notification } from './types';

/**
 * Live notifications over Server-Sent Events read with fetch() (design 3.1).
 * The browser EventSource cannot send the Authorization header, so the stream
 * is read by hand: `Authorization: Bearer <token>` like every other call (no
 * token in the URL), `Last-Event-ID` on reconnect so nothing is missed.
 *
 * - `reauth` (the access token expired): refresh only if the person used the
 *   page since the last refresh; otherwise pause ("Live alerts paused") —
 *   an open stream is never activity and never extends the session.
 * - `revoked`: the session ended; `onRevoked` sends the app to Login.
 * - errors: reconnect with back-off 1, 2, 5, 10, 30 s, and at once when the
 *   page becomes visible or the network comes back. A stream that asks for a
 *   counter / department screen topic (POS_ORDER, KDS_TICKET) waits at most
 *   5 s, each wait shortened by up to 20 % at random so screens do not all
 *   reconnect at the same moment (review fix MINOR-3, pos-2-contract 20).
 * - live data (design live-data-events 7.1): the same stream asks for
 *   `X-Live-Topics`; `data` and `data_reset` go to lib/live, and the
 *   Last-Event-ID becomes `v2:<node>:<notification seq>:<data seq>` so a
 *   reconnect resumes both.
 */
export const STREAM_PATH = '/api/notifications/stream';
export const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000];
/** Live topics of screens that must come back quickly after a cut (POS counter, department screens). */
export const FAST_RECONNECT_TOPICS: readonly string[] = ['POS_ORDER', 'KDS_TICKET'];
export const FAST_RECONNECT_MAX_MS = 5000;
const FAST_RECONNECT_JITTER = 0.2;

/** The wait before reconnect number `attempt` (0-based) for a stream asking `topics`. */
export function reconnectDelay(attempt: number, topics: readonly string[], random: () => number = Math.random): number {
  const base = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!;
  if (!topics.some(topic => FAST_RECONNECT_TOPICS.includes(topic))) return base;
  const capped = Math.min(base, FAST_RECONNECT_MAX_MS);
  return Math.round(capped * (1 - FAST_RECONNECT_JITTER * random()));
}

export type StreamStatus = 'connecting' | 'live' | 'paused' | 'offline';

export interface Hello {
  node: string; last_seq: number; unread_count: number; action_count: number;
  /** Only when the server accepted live topics. */
  data_seq?: number; topics?: string[];
}

export interface StreamHandlers {
  /** `fresh`: no Last-Event-ID was sent (first connect or after a reset): reload the list. */
  onHello: (hello: Hello, fresh: boolean) => void;
  onNotification: (notification: Notification) => void;
  onReset: () => void;
  onStatus: (status: StreamStatus) => void;
  onRevoked: () => void;
  /** Live data change; default: lib/live's dispatcher. */
  onData?: (event: LiveEvent) => void;
  /** Live data of these types may have been missed: reload the visible page. Default: lib/live. */
  onDataReset?: (types: string[]) => void;
}

export interface StreamOptions {
  /** Did the person use the page (key, click, touch) since the last token refresh? */
  hadActivity: () => boolean;
  /** Called after this stream refreshed the session (resets the activity mark). */
  onRefreshed?: () => void;
  fetchImpl?: typeof fetch;
  /**
   * Live data topics to ask for (default BASE_LIVE_TOPICS; empty: notifications
   * only). `StreamController.setTopics` changes them later (POS-2 9.5).
   */
  topics?: readonly string[];
}

export interface StreamController {
  stop: () => void;
  /** Reconnects now: after "paused" (tap to continue), on page visible / online. */
  resume: () => void;
  /**
   * POS-2 9.5: asks for another set of live topics. An open connection is
   * closed and opened again at once with the new `X-Live-Topics` and the last
   * event id (no gap: the server catches up from it); while paused or stopped
   * the new set is only remembered for the next connect.
   */
  setTopics: (topics: readonly string[]) => void;
}

interface Frame { id: string | undefined; event: string; data: string }

/** Splits a text buffer into complete SSE frames; returns the frames and the unfinished rest. */
export function parseFrames(buffer: string): { frames: Frame[]; rest: string } {
  const frames: Frame[] = [];
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? '';
  for (const part of parts) {
    let id: string | undefined;
    let event = 'message';
    const data: string[] = [];
    for (const line of part.split(/\r?\n/)) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'id') id = value;
      else if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length > 0 || event !== 'message') frames.push({ id, event, data: data.join('\n') });
  }
  return { frames, rest };
}

export function startNotificationStream(handlers: StreamHandlers, options: StreamOptions): StreamController {
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let topics: readonly string[] = options.topics ?? BASE_LIVE_TOPICS;
  const onData = handlers.onData ?? dispatchLiveData;
  const onDataReset = handlers.onDataReset ?? dispatchLiveReset;
  let lastEventId: string | null = null;
  let stopped = false;
  let paused = false;
  let attempt = 0;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  /** The open connection was closed on purpose to change topics: reconnect at once, no back-off. */
  let switching = false;

  const schedule = (ms: number) => {
    if (stopped || paused) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect();
    }, ms);
  };

  const backoff = () => {
    handlers.onStatus('offline');
    schedule(reconnectDelay(attempt, topics));
    attempt += 1;
  };

  /** Token ended: refresh if the person was active, otherwise pause. Returns true to reconnect. */
  const reauthorise = async (): Promise<boolean> => {
    if (!options.hadActivity()) {
      paused = true;
      handlers.onStatus('paused');
      return false;
    }
    try {
      await refreshSession();
      options.onRefreshed?.();
      return true;
    } catch {
      paused = true;
      handlers.onStatus('paused');
      return false;
    }
  };

  async function connect(): Promise<void> {
    if (stopped || paused || running) return;
    running = true;
    controller = new AbortController();
    handlers.onStatus('connecting');
    let outcome: 'retry' | 'reauth' | 'revoked' | 'stopped' = 'retry';
    try {
      const token = getAccessToken();
      const sentId = lastEventId;
      const response = await fetchImpl(STREAM_PATH, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(sentId ? { 'Last-Event-ID': sentId } : {}),
          ...(topics.length > 0 ? { 'X-Live-Topics': topics.join(',') } : {}),
        },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.status === 401) outcome = 'reauth';
      else if (!response.ok || !response.body) outcome = 'retry';
      else {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let hello: Hello | null = null;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseFrames(buffer);
          buffer = parsed.rest;
          for (const frame of parsed.frames) {
            // Unknown event names are ignored (design 3.1).
            let data: unknown;
            try { data = frame.data ? JSON.parse(frame.data) : {}; } catch { continue; }
            if (frame.event === 'hello') {
              hello = data as Hello;
              attempt = 0;
              const fresh = sentId === null;
              if (fresh) lastEventId = cursorId(hello, hello.last_seq, hello.data_seq ?? 0);
              handlers.onStatus('live');
              handlers.onHello(hello, fresh);
            } else if (frame.event === 'notification') {
              if (frame.id) lastEventId = frame.id;
              handlers.onNotification(data as Notification);
            } else if (frame.event === 'reset') {
              if (hello) lastEventId = cursorId(hello, hello.last_seq, dataSeqOf(lastEventId) ?? hello.data_seq ?? 0);
              handlers.onReset();
            } else if (frame.event === 'data') {
              if (frame.id) lastEventId = frame.id;
              onData(data as LiveEvent);
            } else if (frame.event === 'data_reset') {
              if (frame.id) lastEventId = frame.id;
              onDataReset((data as { types?: string[] }).types ?? [...topics]);
            } else if (frame.event === 'reauth') {
              outcome = 'reauth';
            } else if (frame.event === 'revoked') {
              outcome = 'revoked';
            }
          }
        }
      }
    } catch {
      outcome = stopped ? 'stopped' : 'retry';
    } finally {
      running = false;
      controller = null;
    }
    if (stopped) return;
    if (switching) {
      switching = false;
      if (!paused) void connect();
      return;
    }
    if (outcome === 'revoked') {
      stopped = true;
      handlers.onStatus('offline');
      handlers.onRevoked();
      return;
    }
    if (outcome === 'reauth') {
      if (await reauthorise()) schedule(0);
      return;
    }
    backoff();
  }

  const resume = () => {
    if (stopped) return;
    paused = false;
    attempt = 0;
    if (!running) {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      void connect();
    }
  };

  const setTopics = (next: readonly string[]) => {
    if (next.length === topics.length && next.every((topic, index) => topic === topics[index])) return;
    topics = [...next];
    if (stopped || paused) return;
    if (running) {
      switching = true;
      controller?.abort();
      return;
    }
    // Waiting for a back-off retry: connect now with the new topics.
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    void connect();
  };

  void connect();
  return {
    stop: () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      controller?.abort();
    },
    resume,
    setTopics,
  };
}

/** v2 when the server accepted live topics (hello names them), otherwise the P1a v1 id. */
function cursorId(hello: Hello, seq: number, dataSeq: number): string {
  return hello.topics && hello.topics.length > 0 ? `v2:${hello.node}:${seq}:${dataSeq}` : `v1:${hello.node}:${seq}`;
}

function dataSeqOf(id: string | null): number | null {
  const match = id ? /^v2:[^:]+:\d+:(\d+)$/.exec(id) : null;
  return match ? Number(match[1]) : null;
}

/** After a pause the token has usually expired: refresh first (the person just tapped), then reconnect. */
export async function refreshAndResume(controller: StreamController, onRefreshed?: () => void): Promise<boolean> {
  try {
    await refreshSession();
    onRefreshed?.();
    controller.resume();
    return true;
  } catch {
    return false;
  }
}
