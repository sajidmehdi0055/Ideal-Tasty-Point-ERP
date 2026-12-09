import { getAccessToken, refreshSession } from '../../lib/api-client';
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
 *   page becomes visible or the network comes back.
 */
export const STREAM_PATH = '/api/notifications/stream';
export const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000];

export type StreamStatus = 'connecting' | 'live' | 'paused' | 'offline';

export interface Hello { node: string; last_seq: number; unread_count: number; action_count: number }

export interface StreamHandlers {
  /** `fresh`: no Last-Event-ID was sent (first connect or after a reset): reload the list. */
  onHello: (hello: Hello, fresh: boolean) => void;
  onNotification: (notification: Notification) => void;
  onReset: () => void;
  onStatus: (status: StreamStatus) => void;
  onRevoked: () => void;
}

export interface StreamOptions {
  /** Did the person use the page (key, click, touch) since the last token refresh? */
  hadActivity: () => boolean;
  /** Called after this stream refreshed the session (resets the activity mark). */
  onRefreshed?: () => void;
  fetchImpl?: typeof fetch;
}

export interface StreamController {
  stop: () => void;
  /** Reconnects now: after "paused" (tap to continue), on page visible / online. */
  resume: () => void;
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
  let lastEventId: string | null = null;
  let stopped = false;
  let paused = false;
  let attempt = 0;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let running = false;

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
    schedule(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]!);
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
            // Unknown event names are ignored (later data-change events, design 3.1).
            let data: unknown;
            try { data = frame.data ? JSON.parse(frame.data) : {}; } catch { continue; }
            if (frame.event === 'hello') {
              hello = data as Hello;
              attempt = 0;
              const fresh = sentId === null;
              if (fresh) lastEventId = `v1:${hello.node}:${hello.last_seq}`;
              handlers.onStatus('live');
              handlers.onHello(hello, fresh);
            } else if (frame.event === 'notification') {
              if (frame.id) lastEventId = frame.id;
              handlers.onNotification(data as Notification);
            } else if (frame.event === 'reset') {
              if (hello) lastEventId = `v1:${hello.node}:${hello.last_seq}`;
              handlers.onReset();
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

  void connect();
  return {
    stop: () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      controller?.abort();
    },
    resume,
  };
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
