import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { BASE_LIVE_TOPICS } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { counterRoutes, json, menuHolder, POS2_MENU } from '../../pos/__tests__/pos2-fixtures';
import { PosPage } from '../../pos/order/PosPage';
import { COUNTER_STORAGE_KEY } from '../../pos/order/send-store';
import { NotificationsProvider, useExtraLiveTopics } from '../NotificationsProvider';
import { BACKOFF_MS, startNotificationStream, type StreamHandlers } from '../stream';

/*
 * POS-2 contract 9.5 (security review MINOR 8): the app-wide stream asks only
 * the base topics; a page adds its own while it is open (`/pos` → POS_ORDER)
 * and the provider reconnects its one stream with the last event id.
 */

const encoder = new TextEncoder();

/** An SSE stream that sends `hello` (accepting the asked topics) and stays open until the request is aborted. */
const streamRoute: RouteHandler = ({ init }) => {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const topics = headers['X-Live-Topics'] ? headers['X-Live-Topics'].split(',') : [];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const hello = { node: 'main', last_seq: 5, unread_count: 0, action_count: 0, data_seq: 100, topics };
      controller.enqueue(encoder.encode(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`));
      init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
};

function streamHeaders(fetchMock: ReturnType<typeof vi.fn>): Record<string, string>[] {
  return fetchMock.mock.calls
    .filter(([input]) => new URL(String(input), 'http://localhost').pathname === '/api/notifications/stream')
    .map(([, init]) => ((init as RequestInit).headers ?? {}) as Record<string, string>);
}

describe('live topics per page (contract 9.5)', () => {
  beforeEach(() => {
    menuHolder.menu = POS2_MENU;
    localStorage.setItem(COUNTER_STORAGE_KEY, 'k1');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('the global stream asks neither POS_ORDER nor KDS_TICKET; opening /pos reconnects it with POS_ORDER and the last id; leaving drops it', async () => {
    const { fetchMock } = stubApi(
      counterRoutes({
        'GET /api/notifications': () => json({ items: [], unread_count: 0, action_count: 0, last_seq: 5, node: 'main' }),
        'GET /api/notifications/stream': streamRoute,
      }),
    );
    const { router } = renderWithAuth(
      <NotificationsProvider>
        <Routes>
          <Route path="/pos" element={<PosPage />} />
          <Route path="*" element={<p>Elsewhere</p>} />
        </Routes>
      </NotificationsProvider>,
      { role: 'CASHIER', route: '/items' },
    );
    await waitFor(() => expect(streamHeaders(fetchMock)).toHaveLength(1));
    const first = streamHeaders(fetchMock)[0]!;
    expect(first['X-Live-Topics']).toBe(BASE_LIVE_TOPICS.join(','));
    expect(first['X-Live-Topics']).not.toMatch(/POS_ORDER|KDS_TICKET|POS_DRAFT/);
    // Wait until the hello set the resume id.
    await new Promise(resolve => setTimeout(resolve, 20));

    await act(() => router.navigate('/pos'));
    await screen.findByTestId('tile-a1');
    await waitFor(() => expect(streamHeaders(fetchMock)).toHaveLength(2));
    const second = streamHeaders(fetchMock)[1]!;
    // POS-4 (pos-4-contract 11.2): a Cashier holds pos.rider.view, so /pos adds POS_RIDER too.
    // Mahir 1.6 (hold-drafts contract F-8): a seller's /pos adds POS_DRAFT (the held-order count).
    expect(second['X-Live-Topics']).toBe([...BASE_LIVE_TOPICS, 'POS_DRAFT', 'POS_ORDER', 'POS_RIDER'].join(','));
    expect(second['X-Live-Topics']).not.toContain('KDS_TICKET');
    expect(second['Last-Event-ID']).toBe('v2:main:5:100');
    // A topic switch resumes notifications from the last id: no second notification list read.
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input), 'http://localhost').pathname === '/api/notifications')).toHaveLength(1);

    await act(() => router.navigate('/items'));
    await waitFor(() => expect(streamHeaders(fetchMock)).toHaveLength(3));
    expect(streamHeaders(fetchMock)[2]!['X-Live-Topics']).toBe(BASE_LIVE_TOPICS.join(','));
  });

  it('several pages asking the same topic keep it until the last one leaves; outside a provider the hook does nothing', async () => {
    const { fetchMock } = stubApi({
      'GET /api/notifications': () => json({ items: [], unread_count: 0, action_count: 0, last_seq: 5, node: 'main' }),
      'GET /api/notifications/stream': streamRoute,
    });
    function Probe() {
      useExtraLiveTopics(['KDS_TICKET']);
      return null;
    }
    const view = renderWithAuth(
      <NotificationsProvider>
        <Probe />
        <Probe />
      </NotificationsProvider>,
      { role: 'MANAGER' },
    );
    await waitFor(() => expect(streamHeaders(fetchMock).length).toBeGreaterThanOrEqual(1));
    // Mounted before the stream started: the first connect already asks KDS_TICKET once.
    expect(streamHeaders(fetchMock).at(-1)!['X-Live-Topics']).toBe([...BASE_LIVE_TOPICS, 'KDS_TICKET'].join(','));
    view.unmount();

    // No provider: nothing happens (the STATION app opens its own stream).
    expect(() => renderWithAuth(<Probe />, { role: 'MANAGER' })).not.toThrow();
  });
});

describe('stream.setTopics (contract 9.5)', () => {
  afterEach(() => vi.useRealTimers());

  const handlers = (log: string[]): StreamHandlers => ({
    onHello: (hello, fresh) => log.push(`hello:${(hello.topics ?? []).join('+')}:${fresh ? 'fresh' : 'resume'}`),
    onNotification: () => undefined,
    onReset: () => undefined,
    onStatus: status => log.push(`status:${status}`),
    onRevoked: () => undefined,
  });

  it('reconnects at once with the new X-Live-Topics and the same Last-Event-ID, without going offline', async () => {
    const fetchImpl = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(streamRoute({ url: new URL('http://localhost/api/notifications/stream'), body: undefined, init })));
    const log: string[] = [];
    const controller = startNotificationStream(handlers(log), { hadActivity: () => false, fetchImpl });
    await vi.waitFor(() => expect(log).toContain('hello:TRANSFER+REQUISITION+COUNT+STOCK_POSITION+MENU:fresh'));
    controller.setTopics([...BASE_LIVE_TOPICS, 'POS_ORDER']);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
    const headers = (fetchImpl.mock.calls[1]![1] as RequestInit).headers as Record<string, string>;
    expect(headers['X-Live-Topics']).toBe('TRANSFER,REQUISITION,COUNT,STOCK_POSITION,MENU,POS_ORDER');
    expect(headers['Last-Event-ID']).toBe('v2:main:5:100');
    await vi.waitFor(() => expect(log.at(-1)).toBe('hello:TRANSFER+REQUISITION+COUNT+STOCK_POSITION+MENU+POS_ORDER:resume'));
    expect(log).not.toContain('status:offline');
    // The same set again changes nothing.
    controller.setTopics([...BASE_LIVE_TOPICS, 'POS_ORDER']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    controller.stop();
  });

  it('while waiting for a back-off retry, new topics connect at once', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 })).mockImplementation((_input: RequestInfo | URL, init?: RequestInit) =>
      Promise.resolve(streamRoute({ url: new URL('http://localhost/api/notifications/stream'), body: undefined, init })),
    );
    const log: string[] = [];
    const controller = startNotificationStream(handlers(log), { hadActivity: () => false, fetchImpl });
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toContain('status:offline');
    controller.setTopics(['KDS_TICKET']);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(((fetchImpl.mock.calls[1]![1] as RequestInit).headers as Record<string, string>)['X-Live-Topics']).toBe('KDS_TICKET');
    expect(BACKOFF_MS[0]).toBeGreaterThan(0);
    controller.stop();
  });
});
