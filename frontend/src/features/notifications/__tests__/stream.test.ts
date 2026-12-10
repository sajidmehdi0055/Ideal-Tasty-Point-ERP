import { afterEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../../../lib/api-client';
import { BACKOFF_MS, FAST_RECONNECT_MAX_MS, parseFrames, reconnectDelay, startNotificationStream, type StreamHandlers } from '../stream';

/** A fetch Response whose body yields the given SSE text chunks, then ends. */
function sse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

const hello = (seq = 7) => `event: hello\ndata: {"node":"main","last_seq":${seq},"unread_count":2,"action_count":1}\n\n`;
const notification = (seq: number) => `id: v1:main:${seq}\nevent: notification\ndata: {"id":"n-${seq}","seq":${seq}}\n\n`;

function handlers(): StreamHandlers & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    onHello: (h, fresh) => log.push(`hello:${h.last_seq}:${fresh ? 'fresh' : 'resume'}`),
    onNotification: n => log.push(`notification:${n.seq}`),
    onReset: () => log.push('reset'),
    onStatus: s => log.push(`status:${s}`),
    onRevoked: () => log.push('revoked'),
  };
}

const headersOf = (fetchImpl: ReturnType<typeof vi.fn>, call: number) => (fetchImpl.mock.calls[call]![1] as RequestInit).headers as Record<string, string>;

describe('notification stream client (design 3.1)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    apiClient.clearSession();
  });

  it('parses SSE frames, comments and partial chunks', () => {
    const { frames, rest } = parseFrames(': ping\n\nid: v1:main:3\nevent: notification\ndata: {"a":1}\n\nevent: hel');
    expect(frames).toEqual([{ id: 'v1:main:3', event: 'notification', data: '{"a":1}' }]);
    expect(rest).toBe('event: hel');
  });

  it('sends the Bearer token (never in the URL), and on reconnect the Last-Event-ID of the last change', async () => {
    vi.useFakeTimers();
    apiClient.setAccessToken('tok-1');
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(sse([hello(7), notification(8), `: ping\n\n${notification(9)}`]))
      .mockResolvedValueOnce(sse([hello(9)]))
      .mockResolvedValue(new Response('', { status: 503 }));
    const h = handlers();
    const controller = startNotificationStream(h, { hadActivity: () => false, fetchImpl });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl.mock.calls[0]![0]).toBe('/api/notifications/stream');
    expect(headersOf(fetchImpl, 0)).toMatchObject({ Authorization: 'Bearer tok-1' });
    expect(headersOf(fetchImpl, 0)['Last-Event-ID']).toBeUndefined();
    expect(h.log).toEqual(['status:connecting', 'status:live', 'hello:7:fresh', 'notification:8', 'notification:9', 'status:offline']);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]!);
    expect(headersOf(fetchImpl, 1)['Last-Event-ID']).toBe('v1:main:9');
    expect(h.log).toContain('hello:9:resume');
    controller.stop();
  });

  it('backs off 1, 2, 5 s while the server is unreachable', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('network'));
    const controller = startNotificationStream(handlers(), { hadActivity: () => false, fetchImpl });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    controller.stop();
  });

  it('a POS / department screen stream (POS_ORDER or KDS_TICKET) waits at most 5 s, with up to 20 % jitter (review fix MINOR-3)', async () => {
    expect([0, 1, 2, 3, 4, 9].map(attempt => reconnectDelay(attempt, ['KDS_TICKET'], () => 0))).toEqual([1000, 2000, 5000, 5000, 5000, 5000]);
    expect(reconnectDelay(4, ['ITEM', 'POS_ORDER'], () => 1)).toBe(4000);
    expect(reconnectDelay(0, ['KDS_TICKET'], () => 0.5)).toBe(900);
    expect(reconnectDelay(4, ['ITEM'], () => 0.5)).toBe(30_000);
    expect(reconnectDelay(4, [], () => 0.5)).toBe(30_000);

    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('network'));
    const controller = startNotificationStream(handlers(), { hadActivity: () => true, fetchImpl, topics: ['KDS_TICKET'] });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 5000 + 5000);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(FAST_RECONNECT_MAX_MS - 1);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    controller.stop();
  });

  it('on reauth without activity pauses (no refresh); resume() reconnects', async () => {
    const refresh = vi.spyOn(apiClient, 'refreshSession');
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(sse([hello(), 'event: reauth\ndata: {}\n\n']))
      .mockResolvedValueOnce(sse([hello()]));
    const h = handlers();
    const controller = startNotificationStream(h, { hadActivity: () => false, fetchImpl });
    await vi.waitFor(() => expect(h.log).toContain('status:paused'));
    expect(refresh).not.toHaveBeenCalled();
    controller.resume();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    controller.stop();
  });

  it('on reauth after activity refreshes the session and reconnects at once', async () => {
    const refresh = vi.spyOn(apiClient, 'refreshSession').mockResolvedValue({ access_token: 'tok-2', expires_in: 900, user: {} as never });
    const onRefreshed = vi.fn();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(sse([hello()]));
    const h = handlers();
    const controller = startNotificationStream(h, { hadActivity: () => true, onRefreshed, fetchImpl });
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(onRefreshed).toHaveBeenCalled();
    controller.stop();
  });

  it('revoked ends the stream for good and tells the app; reset asks for a reload', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(sse([hello(), 'event: reset\ndata: {}\n\n', 'event: data\ndata: {}\n\n', 'event: revoked\ndata: {}\n\n']));
    const h = handlers();
    startNotificationStream(h, { hadActivity: () => true, fetchImpl });
    await vi.waitFor(() => expect(h.log).toContain('revoked'));
    expect(h.log).toContain('reset');
    await new Promise(r => setTimeout(r, 30));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
