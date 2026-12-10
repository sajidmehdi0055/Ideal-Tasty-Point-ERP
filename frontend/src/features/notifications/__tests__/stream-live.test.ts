import { afterEach, describe, expect, it, vi } from 'vitest';
import * as apiClient from '../../../lib/api-client';
import { subscribeLive, type LiveEvent } from '../../../lib/live';
import { BACKOFF_MS, startNotificationStream, type StreamHandlers } from '../stream';

/** A fetch Response whose body yields the given SSE text chunks, then ends. */
function sse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const liveHello = (seq: number, dataSeq: number) =>
  `event: hello\ndata: {"node":"main","last_seq":${seq},"unread_count":0,"action_count":0,"data_seq":${dataSeq},"topics":["TRANSFER","REQUISITION"]}\n\n`;
const data = (seq: number, dataSeq: number, id: string, version: string) =>
  `id: v2:main:${seq}:${dataSeq}\nevent: data\ndata: {"type":"TRANSFER","id":"${id}","version":"${version}","op":"UPSERT","fields":{"id":"${id}","status":"SENT"}}\n\n`;

function handlers(): StreamHandlers & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    onHello: (h, fresh) => log.push(`hello:${h.last_seq}:${fresh ? 'fresh' : 'resume'}`),
    onNotification: n => log.push(`notification:${n.seq}`),
    onReset: () => log.push('reset'),
    onStatus: () => undefined,
    onRevoked: () => log.push('revoked'),
  };
}

const headersOf = (fetchImpl: ReturnType<typeof vi.fn>, call: number) =>
  (fetchImpl.mock.calls[call]![1] as RequestInit).headers as Record<string, string>;

describe('live data on the notification stream (live-data-events design 6, 7.1)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    apiClient.clearSession();
  });

  it('asks for the live topics and routes data events to the screens that subscribed', async () => {
    const seen: LiveEvent[] = [];
    const resets: string[] = [];
    const off = subscribeLive('TRANSFER', { onData: event => seen.push(event), onReset: () => resets.push('TRANSFER') });
    const offOther = subscribeLive('REQUISITION', { onData: () => resets.push('wrong type') });
    const fetchImpl = vi.fn().mockResolvedValueOnce(
      sse([liveHello(4, 10), data(4, 11, 't-1', '21'), 'id: v2:main:4:30\nevent: data_reset\ndata: {"types":["TRANSFER"]}\n\n', 'event: revoked\ndata: {}\n\n']),
    );
    startNotificationStream(handlers(), { hadActivity: () => false, fetchImpl });
    await vi.waitFor(() => expect(resets).toEqual(['TRANSFER']));
    expect(headersOf(fetchImpl, 0)['X-Live-Topics']).toBe('TRANSFER,REQUISITION,COUNT,STOCK_POSITION,MENU');
    expect(seen).toEqual([{ type: 'TRANSFER', id: 't-1', version: '21', op: 'UPSERT', fields: { id: 't-1', status: 'SENT' } }]);
    off();
    offOther();
  });

  it('resumes notifications and data with a v2 Last-Event-ID after a disconnect', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(sse([liveHello(7, 40), data(7, 41, 't-1', '5'), 'id: v2:main:8:41\nevent: notification\ndata: {"id":"n-8","seq":8}\n\n']))
      .mockResolvedValueOnce(sse([liveHello(8, 41), 'event: reset\ndata: {}\n\n']))
      .mockResolvedValue(new Response('', { status: 503 }));
    const h = handlers();
    const controller = startNotificationStream({ ...h, onData: () => undefined, onDataReset: () => undefined }, { hadActivity: () => false, fetchImpl });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]!);
    expect(headersOf(fetchImpl, 1)['Last-Event-ID']).toBe('v2:main:8:41');
    // A notification reset keeps the data cursor: the next id is the hello's seq with the same data seq.
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[1]!);
    expect(headersOf(fetchImpl, 2)['Last-Event-ID']).toBe('v2:main:8:41');
    expect(h.log).toEqual(['hello:7:fresh', 'notification:8', 'hello:8:resume', 'reset']);
    controller.stop();
  });

  it('a fresh connect starts from the hello: v2 when topics were accepted, v1 otherwise (P1a server)', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(sse([liveHello(3, 12)]))
      .mockResolvedValue(new Response('', { status: 503 }));
    const controller = startNotificationStream(handlers(), { hadActivity: () => false, fetchImpl });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]!);
    expect(headersOf(fetchImpl, 1)['Last-Event-ID']).toBe('v2:main:3:12');
    controller.stop();

    const p1a = vi.fn()
      .mockResolvedValueOnce(sse(['event: hello\ndata: {"node":"main","last_seq":3,"unread_count":0,"action_count":0}\n\n']))
      .mockResolvedValue(new Response('', { status: 503 }));
    const second = startNotificationStream(handlers(), { hadActivity: () => false, fetchImpl: p1a, topics: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(headersOf(p1a, 0)['X-Live-Topics']).toBeUndefined();
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]!);
    expect(headersOf(p1a, 1)['Last-Event-ID']).toBe('v1:main:3');
    second.stop();
  });
});
