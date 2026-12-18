import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData } from '../../../lib/live';
import { BASE_LIVE_TOPICS } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { NotificationsProvider } from '../../notifications/NotificationsProvider';
import { KdsPage } from '../KdsPage';
import { resetSoundForTests } from '../sound';
import { dataFrame, DRINKS, kdsBoard, kdsTicket, PIZZA, ticketEvent } from './fixtures';

/*
 * `/kds` — All departments view (pos-2-contract 11.1, 11.4, 13.4): chips,
 * department names on cards, KDS_TICKET asked on the app stream only while
 * the page is open (9.5), Ready only with kds.ticket.ready.
 */

const allBoard = kdsBoard({
  department: null,
  departments: [PIZZA, DRINKS],
  open: [kdsTicket(), kdsTicket({ id: 'ticket-d', token_no: 24, department_id: DRINKS.id, department_name: DRINKS.name, sent_at: '2026-12-13T11:56:00.000Z' })],
});

function routes() {
  return stubApi({
    'GET /api/kds/board': ({ url }) =>
      json(url.searchParams.get('department_id') === DRINKS.id
        ? kdsBoard({ department: DRINKS, departments: [PIZZA, DRINKS], open: [allBoard.open[1]!] })
        : allBoard),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetSoundForTests();
});

describe('KdsPage (/kds)', () => {
  it('asks KDS_TICKET on the ONE app stream (the provider\'s useExtraLiveTopics) and shows its events', async () => {
    const encoder = new TextEncoder();
    const streams: { headers: Record<string, string>; push: (text: string) => void }[] = [];
    // An SSE stream that greets with the accepted topics and stays open until aborted.
    const streamRoute: RouteHandler = ({ init }) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const topics = headers['X-Live-Topics'] ? headers['X-Live-Topics'].split(',') : [];
      let push: (text: string) => void = () => {};
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          push = text => controller.enqueue(encoder.encode(text));
          const hello = { node: 'main', last_seq: 5, unread_count: 0, action_count: 0, data_seq: 100, topics };
          push(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`);
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
        },
      });
      streams.push({ headers, push: text => push(text) });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };
    const { calls } = stubApi({
      'GET /api/kds/board': () => json(allBoard),
      'GET /api/notifications': () => json({ items: [], unread_count: 0, action_count: 0, last_seq: 5, node: 'main' }),
      'GET /api/notifications/stream': streamRoute,
    });
    const view = renderWithAuth(
      <NotificationsProvider>
        <KdsPage />
      </NotificationsProvider>,
      { role: 'MANAGER', permissions: ['kds.ticket.view', 'kds.ticket.ready'] },
    );
    await screen.findByRole('article', { name: /^Token 23,/ });
    await waitFor(() => expect(streams.at(-1)?.headers['X-Live-Topics']).toBe([...BASE_LIVE_TOPICS, 'KDS_SPARE', 'KDS_TICKET'].join(',')));
    // A fresh hello carrying KDS_TICKET reads the board (again, when it was read before the stream answered).
    await waitFor(() => expect(calls('GET', '/api/kds/board').length).toBeGreaterThanOrEqual(1));
    // A KDS_TICKET event on the app stream reaches the page.
    const sent = kdsTicket({ id: 'ticket-live', token_no: 77, live_version: '90' });
    act(() => streams.at(-1)!.push(dataFrame(sent, 101)));
    expect(await screen.findByRole('article', { name: /^Token 77,/ })).toBeInTheDocument();
    view.unmount();
  });

  it('shows every department with the department on each card; a chip reads that department\'s board', async () => {
    const { calls } = routes();
    renderWithAuth(<KdsPage />, { role: 'MANAGER', permissions: ['kds.ticket.view', 'kds.ticket.ready'] });
    const pizza = await screen.findByRole('article', { name: /^Token 23,/ });
    expect(within(pizza).getByText('Pizza')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: /^Token 24,/ })).getByText('Cold drinks')).toBeInTheDocument();
    expect(calls('GET', '/api/kds/board')[0]!.url.search).toBe('');

    const chips = screen.getByRole('group', { name: 'Department' });
    expect(within(chips).getAllByRole('button').map(button => button.textContent)).toEqual(['All', 'Pizza', 'Cold drinks']);
    await userEvent.click(within(chips).getByRole('button', { name: 'Cold drinks' }));
    await waitFor(() => expect(calls('GET', '/api/kds/board')).toHaveLength(2));
    expect(calls('GET', '/api/kds/board')[1]!.url.searchParams.get('department_id')).toBe(DRINKS.id);
    expect(await screen.findByRole('article', { name: /^Token 24,/ })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: /^Token 23,/ })).not.toBeInTheDocument();
    // A Pizza event does not show on the Cold drinks chip.
    act(() => dispatchLiveData(ticketEvent(kdsTicket({ id: 'ticket-p2', token_no: 60, live_version: '50' }))));
    expect(screen.queryByRole('article', { name: /^Token 60,/ })).not.toBeInTheDocument();
  });

  it('without kds.ticket.ready the cards are read-only', async () => {
    routes();
    renderWithAuth(<KdsPage />, { role: 'MANAGER', permissions: ['kds.ticket.view'] });
    const card = await screen.findByRole('article', { name: /^Token 23,/ });
    // Mahir 2.1 (K-4): only the read-only History / Items popups; no Prepared, no line taps.
    expect(within(card).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['History: Token 23', 'Items: Token 23']);
  });

  it('without kds.ticket.view: no access, no request', async () => {
    const { fetchMock } = routes();
    renderWithAuth(<KdsPage />, { role: 'STORE_KEEPER', permissions: [] });
    expect(await screen.findByText("You don't have access to this page")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
