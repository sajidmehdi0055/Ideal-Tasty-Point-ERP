import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { dispatchLiveData, dispatchLiveReset, LIVE_RESET_DEBOUNCE_MS } from '../../../lib/live';
import { TestAuthProvider } from '../../../test/auth';
import { apiError, json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { NOT_CONNECTED_AFTER_MS } from '../ConnectionBar';
import { kdsTone, resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import { cardRenderCounts } from '../TicketCard';
import type { KdsBoard, KdsTicket } from '../types';
import { RATE_LIMIT_RETRY_MS } from '../use-kds-board';
import { DRINKS, helloFrame, kdsBoard, kdsLine, kdsTicket, openSse, SERVER_TIME, stationUser, ticketEvent } from './fixtures';

/*
 * pos-2-contract 13.4: the department screen's board — events by version,
 * the new-ticket sound, optimistic Ready / take back, the Ready strip,
 * lines_omitted, late colour, connection bar, data_reset, Urdu, no prices or
 * customer data, and only the changed card re-rendering.
 */

type Sse = ReturnType<typeof openSse>;
let streams: Sse[];
let streamDown: boolean;

function setup(board: KdsBoard = kdsBoard(), extra: Record<string, RouteHandler> = {}) {
  return stubApi({
    'GET /api/notifications/stream': () => {
      if (streamDown) return new Response('', { status: 503 });
      const sse = openSse();
      streams.push(sse);
      return sse.response;
    },
    'GET /api/kds/board': () => json(board),
    ...extra,
  });
}

async function renderStation({ tap = true } = {}) {
  render(
    <ToastProvider>
      <TestAuthProvider user={stationUser()}>
        <StationApp />
      </TestAuthProvider>
    </ToastProvider>,
  );
  await waitFor(() => expect(streams).toHaveLength(1));
  act(() => streams[0]!.push(helloFrame()));
  await screen.findByRole('region', { name: 'Open tickets' });
  if (tap) await userEvent.click(screen.getByRole('button', { name: /Tap to start/ }));
}

const card = (title: RegExp | string) => screen.getByRole('article', { name: typeof title === 'string' ? new RegExp(`^${title},`) : title });
const openRegion = () => screen.getByRole('region', { name: 'Open tickets' });
const readyRegion = () => screen.getByRole('region', { name: 'Ready tickets' });
const live = (ticket: KdsTicket) => act(() => dispatchLiveData(ticketEvent(ticket)));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  streams = [];
  streamDown = false;
  cardRenderCounts.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearSession();
  resetSoundForTests();
  window.localStorage.clear();
});

describe('live tickets (contract 9.5)', () => {
  it('ignores an event that is not newer than the board row', async () => {
    setup();
    await renderStation();
    live(kdsTicket({ live_version: '9', status: 'READY', ready_at: SERVER_TIME }));
    live(kdsTicket({ live_version: '10', status: 'READY', ready_at: SERVER_TIME }));
    expect(within(openRegion()).getByRole('article', { name: /^Token 23,/ })).toBeInTheDocument();
    expect(within(readyRegion()).queryByText('Token 23')).not.toBeInTheDocument();
  });

  it('a new ticket appears without a board read, with one sound per burst and none for the first board', async () => {
    const play = vi.spyOn(kdsTone, 'play');
    const { calls } = setup();
    await renderStation();
    expect(play).not.toHaveBeenCalled();

    live(kdsTicket({ id: 'ticket-2', token_no: 24, live_version: '11' }));
    expect(await within(openRegion()).findByRole('article', { name: /^Token 24,/ })).toBeInTheDocument();
    expect(play).toHaveBeenCalledTimes(1);

    // Same burst (catch-up after a reconnect brings several at once): no second beep.
    live(kdsTicket({ id: 'ticket-3', token_no: 25, live_version: '12' }));
    live(kdsTicket({ id: 'ticket-4', token_no: 26, live_version: '13' }));
    expect(within(openRegion()).getAllByRole('article')).toHaveLength(4);
    expect(play).toHaveBeenCalledTimes(1);
    // A change of a ticket already shown is no new ticket.
    live(kdsTicket({ id: 'ticket-2', token_no: 24, live_version: '14', batch_no: 1 }));
    expect(play).toHaveBeenCalledTimes(1);
    expect(calls('GET', '/api/kds/board')).toHaveLength(1);
  });

  it('a department screen lists only its own department, even if another one\'s ticket reached it', async () => {
    const play = vi.spyOn(kdsTone, 'play');
    setup();
    await renderStation();
    live(kdsTicket({ id: 'drink-1', token_no: 50, department_id: DRINKS.id, department_name: DRINKS.name, live_version: '40' }));
    expect(screen.queryByRole('article', { name: /^Token 50,/ })).not.toBeInTheDocument();
    expect(within(openRegion()).getAllByRole('article')).toHaveLength(1);
    expect(play).not.toHaveBeenCalled();
  });

  it('a data event on the screen\'s own stream is applied too (not only dispatchLiveData)', async () => {
    setup();
    await renderStation();
    act(() => streams[0]!.push(`id: v2:main:0:101\nevent: data\ndata: ${JSON.stringify(ticketEvent(kdsTicket({ id: 'ticket-9', token_no: 31, live_version: '20' })))}\n\n`));
    expect(await screen.findByRole('article', { name: /^Token 31,/ })).toBeInTheDocument();
  });

  it('only the changed card re-renders: an update or a new ticket leaves the other cards alone', async () => {
    setup(kdsBoard({ open: [kdsTicket({ id: 'a', token_no: 1 }), kdsTicket({ id: 'b', token_no: 2 }), kdsTicket({ id: 'c', token_no: 3 })] }));
    await renderStation();
    const before = new Map(cardRenderCounts);

    live(kdsTicket({ id: 'b', token_no: 2, live_version: '11', lines: [kdsLine({ id: 'b-l1', status: 'READY' }), kdsLine({ id: 'b-l2' })] }));
    expect(cardRenderCounts.get('a')).toBe(before.get('a'));
    expect(cardRenderCounts.get('c')).toBe(before.get('c'));
    expect(cardRenderCounts.get('b')).toBe(before.get('b')! + 1);

    const afterUpdate = new Map(cardRenderCounts);
    live(kdsTicket({ id: 'd', token_no: 4, live_version: '12' }));
    expect(await screen.findByRole('article', { name: /^Token 4,/ })).toBeInTheDocument();
    for (const id of ['a', 'b', 'c']) expect(cardRenderCounts.get(id)).toBe(afterUpdate.get(id));
  });

  it('lines_omitted → one read of that ticket, then its lines are shown', async () => {
    const answer = deferred<Response>();
    const { calls } = setup(kdsBoard(), { 'GET /api/kds/tickets/ticket-5': () => answer.promise });
    await renderStation();
    const full = kdsTicket({ id: 'ticket-5', token_no: 40, live_version: '30' });
    live({ ...full, lines: null, lines_omitted: true });
    live({ ...full, lines: null, lines_omitted: true });
    const omitted = await screen.findByRole('article', { name: /^Token 40,/ });
    expect(within(omitted).getByText('Loading the items…')).toBeInTheDocument();
    expect(calls('GET', '/api/kds/tickets/ticket-5')).toHaveLength(1);

    answer.resolve(json(full));
    expect(await within(omitted).findByText('Chicken Tikka Pizza')).toBeInTheDocument();
    expect(calls('GET', '/api/kds/tickets/ticket-5')).toHaveLength(1);
  });

  it('data_reset → one board read (debounced), and the board is kept meanwhile', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = setup();
    await renderStation({ tap: false });
    act(() => {
      dispatchLiveReset(['KDS_TICKET']);
      dispatchLiveReset(['KDS_TICKET']);
      dispatchLiveReset(['KDS_TICKET']);
    });
    await act(() => vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50));
    await waitFor(() => expect(calls('GET', '/api/kds/board')).toHaveLength(2));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(calls('GET', '/api/kds/board')).toHaveLength(2);
    expect(card('Token 23')).toBeInTheDocument();
  });

  it('read with no open day: the first new ticket reads the board once more, and "No business day" goes (integration 19)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let board = kdsBoard({ day: null, open: [] });
    const { calls } = stubApi({
      'GET /api/notifications/stream': () => {
        const sse = openSse();
        streams.push(sse);
        return sse.response;
      },
      'GET /api/kds/board': () => json(board),
    });
    await renderStation({ tap: false });
    expect(screen.getByText(/No business day is open/)).toBeInTheDocument();
    const sent = kdsTicket({ id: 'ticket-new', token_no: 1, live_version: '40' });
    board = kdsBoard({ open: [sent] });
    live(sent);
    expect(card('Token 1')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50));
    await waitFor(() => expect(calls('GET', '/api/kds/board')).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText(/No business day is open/)).not.toBeInTheDocument());
    // With the day known to be open, further new tickets read nothing.
    live(kdsTicket({ id: 'ticket-new-2', token_no: 2, live_version: '41' }));
    await act(() => vi.advanceTimersByTimeAsync(LIVE_RESET_DEBOUNCE_MS + 50));
    expect(calls('GET', '/api/kds/board')).toHaveLength(2);
  });
});

describe('Ready and take back (contract 11.4, 12.1)', () => {
  it('READY is optimistic and reverted with a message when the server refuses', async () => {
    const answer = deferred<Response>();
    const { calls } = setup(kdsBoard(), { 'POST /api/kds/tickets/ticket-1/ready': () => answer.promise });
    await renderStation();
    await userEvent.click(screen.getByRole('button', { name: 'Prepared: Token 23' }));

    // At once: out of the grid, in the Ready strip (pending), before the server answered.
    expect(within(openRegion()).queryByRole('article')).not.toBeInTheDocument();
    const pending = within(readyRegion()).getByText('Token 23').closest('li')!;
    expect(pending).toHaveAttribute('data-pending', 'true');
    expect(calls('POST', '/api/kds/tickets/ticket-1/ready')[0]!.body).toEqual({});

    answer.reject(new TypeError('Failed to fetch'));
    expect(await within(openRegion()).findByRole('article', { name: /^Token 23,/ })).toBeInTheDocument();
    expect(within(readyRegion()).queryByText('Token 23')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('No connection to the server: not saved.');
  });

  it('READY succeeds: the server row (newer version) is kept in the Ready strip', async () => {
    setup(kdsBoard(), {
      'POST /api/kds/tickets/ticket-1/ready': () =>
        json(kdsTicket({ status: 'READY', ready_at: SERVER_TIME, live_version: '11', lines: kdsTicket().lines!.map(line => ({ ...line, status: 'READY' })) })),
    });
    await renderStation();
    await userEvent.click(screen.getByRole('button', { name: 'Prepared: Token 23' }));
    await waitFor(() => expect(within(readyRegion()).getByText('Token 23').closest('li')).toHaveAttribute('data-pending', 'false'));
    expect(within(openRegion()).queryByRole('article')).not.toBeInTheDocument();
  });

  it('a tap on a line marks that line Ready (optimistic); a tap on a Ready line takes it back', async () => {
    const { calls } = setup(kdsBoard(), {
      'POST /api/kds/tickets/ticket-1/ready': () =>
        json(kdsTicket({ live_version: '11', lines: [kdsLine({ id: 'ticket-1-l1', status: 'READY' }), kdsTicket().lines![1]!] })),
      'POST /api/kds/tickets/ticket-1/recall': () => json(kdsTicket({ live_version: '12' })),
    });
    await renderStation();
    const line = () => within(card('Token 23')).getAllByRole('button', { pressed: true }).concat(within(card('Token 23')).getAllByRole('button', { pressed: false }));
    const first = within(card('Token 23')).getAllByRole('button', { pressed: false })[0]!;
    await userEvent.click(first);
    expect(first).toHaveAttribute('aria-pressed', 'true');
    expect(calls('POST', '/api/kds/tickets/ticket-1/ready')[0]!.body).toEqual({ line_ids: ['ticket-1-l1'] });
    expect(line()).toHaveLength(2);

    await waitFor(() => expect(card('Token 23')).toHaveAttribute('data-pending', 'false'));
    await userEvent.click(within(card('Token 23')).getAllByRole('button', { pressed: true })[0]!);
    expect(calls('POST', '/api/kds/tickets/ticket-1/recall')[0]!.body).toEqual({ line_ids: ['ticket-1-l1'] });
    await waitFor(() => expect(within(card('Token 23')).queryAllByRole('button', { pressed: true })).toHaveLength(0));
  });

  it('a double tap on a line sends Ready once (no take back while its Ready is on the way)', async () => {
    const answer = deferred<Response>();
    const { calls } = setup(kdsBoard(), { 'POST /api/kds/tickets/ticket-1/ready': () => answer.promise });
    await renderStation();
    const first = within(card('Token 23')).getAllByRole('button', { pressed: false })[0]!;
    await userEvent.dblClick(first);
    expect(calls('POST', '/api/kds/tickets/ticket-1/ready')).toHaveLength(1);
    answer.resolve(json(kdsTicket({ live_version: '11', lines: [kdsLine({ id: 'ticket-1-l1', status: 'READY' }), kdsTicket().lines![1]!] })));
    await waitFor(() => expect(card('Token 23')).toHaveAttribute('data-pending', 'false'));
    expect(first).toHaveAttribute('aria-pressed', 'true');
  });

  it('Undo in the Ready strip calls recall and brings the ticket back to the grid', async () => {
    const readyTicket = kdsTicket({ id: 'ticket-7', token_no: 7, status: 'READY', ready_at: SERVER_TIME, lines: [kdsLine({ id: 'r1', status: 'READY' })] });
    const { calls } = setup(kdsBoard({ open: [], recent_ready: [readyTicket] }), {
      'POST /api/kds/tickets/ticket-7/recall': () => json({ ...readyTicket, status: 'NEW', ready_at: null, live_version: '11', lines: [kdsLine({ id: 'r1' })] }),
    });
    await renderStation();
    await userEvent.click(within(readyRegion()).getByRole('button', { name: 'Undo: Token 7' }));
    expect(calls('POST', '/api/kds/tickets/ticket-7/recall')[0]!.body).toEqual({});
    expect(await within(openRegion()).findByRole('article', { name: /^Token 7,/ })).toBeInTheDocument();
    expect(within(readyRegion()).queryByText('Token 7')).not.toBeInTheDocument();
  });

  it('order_done removes the ticket from the Ready strip (handed over at the counter)', async () => {
    const readyTicket = kdsTicket({ id: 'ticket-7', token_no: 7, status: 'READY', ready_at: SERVER_TIME });
    setup(kdsBoard({ open: [], recent_ready: [readyTicket] }));
    await renderStation();
    expect(within(readyRegion()).getByText('Token 7')).toBeInTheDocument();
    live({ ...readyTicket, order_done: true, live_version: '11' });
    expect(within(readyRegion()).queryByText('Token 7')).not.toBeInTheDocument();
    // A late older event for it changes nothing.
    live({ ...readyTicket, live_version: '10' });
    expect(within(readyRegion()).queryByText('Token 7')).not.toBeInTheDocument();
  });

  it('429 KDS_RATE_LIMITED → one retry after a second, without reverting', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let tries = 0;
    const { calls } = setup(kdsBoard(), {
      'POST /api/kds/tickets/ticket-1/ready': () => {
        tries += 1;
        return tries === 1
          ? apiError(429, 'KDS_RATE_LIMITED')
          : json(kdsTicket({ status: 'READY', ready_at: SERVER_TIME, live_version: '11' }));
      },
    });
    await renderStation();
    await userEvent.click(screen.getByRole('button', { name: 'Prepared: Token 23' }));
    await waitFor(() => expect(calls('POST', '/api/kds/tickets/ticket-1/ready')).toHaveLength(1));
    expect(within(readyRegion()).getByText('Token 23').closest('li')).toHaveAttribute('data-pending', 'true');
    await act(() => vi.advanceTimersByTimeAsync(RATE_LIMIT_RETRY_MS));
    await waitFor(() => expect(calls('POST', '/api/kds/tickets/ticket-1/ready')).toHaveLength(2));
    await waitFor(() => expect(within(readyRegion()).getByText('Token 23').closest('li')).toHaveAttribute('data-pending', 'false'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a second 429 reverts with the "too many taps" message', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup(kdsBoard(), { 'POST /api/kds/tickets/ticket-1/ready': () => apiError(429, 'KDS_RATE_LIMITED') });
    await renderStation();
    await userEvent.click(screen.getByRole('button', { name: 'Prepared: Token 23' }));
    await act(() => vi.advanceTimersByTimeAsync(RATE_LIMIT_RETRY_MS + 100));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many taps at once.');
    expect(within(openRegion()).getByRole('article', { name: /^Token 23,/ })).toBeInTheDocument();
  });

  it('409 ORDER_DONE → message, the ticket is read again and leaves the screen', async () => {
    const { calls } = setup(kdsBoard(), {
      'POST /api/kds/tickets/ticket-1/ready': () => apiError(409, 'ORDER_DONE'),
      'GET /api/kds/tickets/ticket-1': () => json(kdsTicket({ status: 'READY', ready_at: SERVER_TIME, order_done: true, live_version: '15' })),
    });
    await renderStation();
    await userEvent.click(screen.getByRole('button', { name: 'Prepared: Token 23' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already handed over');
    await waitFor(() => expect(screen.queryByText('Token 23')).not.toBeInTheDocument());
    expect(calls('GET', '/api/kds/tickets/ticket-1')).toHaveLength(1);
  });
});

describe('card content (contract 3.20, 11.4; owner O-5)', () => {
  const tickets = [
    kdsTicket({ id: 't-take', token_no: 23, order_type: 'TAKEAWAY', order_number: 1043 }),
    kdsTicket({ id: 't-del', token_no: 17, order_type: 'DELIVERY', order_number: 1044, sent_at: '2026-12-13T11:56:00.000Z' }),
    kdsTicket({ id: 't-dine', token_no: null, order_type: 'DINE_IN', table_name: 'T4', order_number: 1045, batch_no: 2, sent_at: '2026-12-13T11:57:00.000Z' }),
  ];

  it('shows token / table, the order type and order number; no price, phone or address anywhere (customer name only when the order has one, PKQ-107)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
    vi.setSystemTime(new Date(SERVER_TIME));
    setup(kdsBoard({ open: tickets }));
    await renderStation();
    expect(card('Token 23')).toHaveTextContent('Takeaway');
    expect(card('Token 23')).toHaveTextContent('#1043');
    expect(card('Delivery 17')).toHaveTextContent('Delivery');
    const dine = card('Table T4');
    expect(dine).toHaveTextContent('Dine-in');
    expect(within(dine).getByText('Added items')).toBeInTheDocument();
    // The STATION screen shows no department name on the cards (its header names it).
    expect(within(dine).queryByText('Pizza')).not.toBeInTheDocument();

    // Readable header text (4.5:1): black on the Takeaway green, the Dine-in orange and the Delivery red (white was 4.2:1).
    expect(card('Token 23').querySelector('header')).toHaveClass('bg-pos-type-takeaway', 'text-black');
    expect(dine.querySelector('header')).toHaveClass('bg-pos-type-dine-in', 'text-black');
    expect(card('Delivery 17').querySelector('header')).toHaveClass('bg-pos-type-delivery', 'text-black');
    expect(card('Token 23').querySelector('header')).not.toHaveClass('text-on-action');
    // The timer chip under black text: darker on green and orange, lighter on the red (a darker red is 3.8:1 under black).
    expect(card('Token 23').querySelector('header [aria-label^="Waiting"]')).toHaveClass('bg-black/15');
    expect(card('Delivery 17').querySelector('header [aria-label^="Waiting"]')).toHaveClass('bg-white/25');

    // PKQ-302: the Status mark stands on the line's second row, after its time, not on the food line (Sr# · Food · Qty).
    const firstLine = card('Token 23').querySelector<HTMLElement>('[data-line-id]')!;
    const status = within(firstLine).getByTestId('line-status');
    expect(status.parentElement).toBe(within(firstLine).getByTestId('line-time').parentElement);
    expect(status.parentElement).toHaveClass('col-span-full');
    expect(status.previousElementSibling).toBe(within(firstLine).getByTestId('line-time'));
    // In Dark the pill's blue is a light colour: black text there.
    expect(status).toHaveClass('bg-info-600', 'text-on-action', 'dark:text-black');

    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/Rs\.?\s?\d|PKR|\d+\.\d{2}\b/);
    expect(text).not.toMatch(/customer|phone|address/i);
    expect(card('Token 23').outerHTML).toMatchSnapshot();
  });

  it('lines: quantity, Urdu name right-to-left, size (not "Regular"), deal · part, add-ons, instruction', async () => {
    setup();
    await renderStation();
    const ticket = card('Token 23');
    const urdu = within(ticket).getByText('چکن تکہ پیزا · درمیانہ');
    expect(urdu).toHaveAttribute('dir', 'rtl');
    expect(urdu).toHaveAttribute('lang', 'ur');
    for (const element of ticket.querySelectorAll('[lang="ur"]')) expect(element).toHaveAttribute('dir', 'rtl');
    expect(ticket).toHaveTextContent('2 ×');
    expect(ticket).toHaveTextContent('· Medium');
    expect(ticket).not.toHaveTextContent('Regular');
    expect(ticket).toHaveTextContent('Deal 1 · Pizza');
    expect(ticket).toHaveTextContent('+ Extra cheese');
    // Mahir 1.5 (F-10): the line remark reads "Remarks: …".
    expect(within(ticket).getByText('Remarks: No onion')).toHaveClass('bg-warning-50');
  });

  it('a cancelled line (POS-5) is struck through and cannot be tapped', async () => {
    setup(kdsBoard({ open: [kdsTicket({ lines: [kdsLine({ id: 'x1', status: 'CANCELLED' }), kdsLine({ id: 'x2' })] })] }));
    await renderStation();
    const cancelled = card('Token 23').querySelector('[data-line-id="x1"]')!;
    expect(cancelled.firstElementChild).toHaveClass('line-through');
    expect(cancelled).toHaveTextContent('CANCELLED');
    expect(within(cancelled as HTMLElement).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('timers and connection (contract 11.4)', () => {
  it('turns the header red at late_after_minutes, on the server clock', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(new Date(SERVER_TIME));
    setup(kdsBoard({ late_after_minutes: 15, open: [kdsTicket({ sent_at: '2026-12-13T11:46:00.000Z' })] }));
    await renderStation({ tap: false });
    expect(card('Token 23')).toHaveAttribute('data-late', 'false');
    expect(card('Token 23')).toHaveTextContent('14 min');
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(card('Token 23')).toHaveAttribute('data-late', 'true');
    expect(card('Token 23')).toHaveTextContent('15 min');
  });

  it('"NOT CONNECTED" after 10 s without the stream, gone on reconnect; a resume reads no board', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = setup();
    await renderStation({ tap: false });
    expect(screen.getByText('Live')).toBeInTheDocument();

    streamDown = true;
    await act(async () => {
      streams[0]!.cut();
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(NOT_CONNECTED_AFTER_MS - 1000));
    expect(screen.queryByText(/NOT CONNECTED/)).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(screen.getByText(/NOT CONNECTED — new orders will not appear/)).toBeInTheDocument();

    streamDown = false;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => streams[1]!.push(helloFrame(120)));
    await waitFor(() => expect(screen.queryByText(/NOT CONNECTED/)).not.toBeInTheDocument());
    expect(screen.getByText('Live')).toBeInTheDocument();
    // Catch-up comes by Last-Event-ID: no second board read.
    expect(calls('GET', '/api/kds/board')).toHaveLength(1);
  });

  it('shows the never-sleep note on plain HTTP (no Wake Lock) on the Tap to start overlay', async () => {
    setup();
    await renderStation({ tap: false });
    expect(screen.getByRole('button', { name: /Tap to start/ })).toHaveTextContent('Set this device never to sleep and never to lock');
  });
});
