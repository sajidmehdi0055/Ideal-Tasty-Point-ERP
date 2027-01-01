import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { dispatchLiveData } from '../../../lib/live';
import { TestAuthProvider } from '../../../test/auth';
import { apiError, json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { cancelTone, kdsTone, resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import type { KdsBoard, KdsTicket, Spare } from '../types';
import { helloFrame, kdsBoard, kdsLine, kdsTicket, openSse, stationUser, ticketEvent } from './fixtures';

/*
 * pos-5-contract 14.5, 15.3: the department screen's cancellations (struck line, "2 → 1", red band, Seen,
 * CANCELLED card leaving after Seen, the cancel sound once), the spares strip and "Use spare", and no take-back
 * of a Ready tied to a spare.
 */

type Sse = ReturnType<typeof openSse>;
let streams: Sse[];

function setup(board: KdsBoard = kdsBoard(), extra: Record<string, RouteHandler> = {}) {
  return stubApi({
    'GET /api/notifications/stream': () => {
      const sse = openSse();
      streams.push(sse);
      return sse.response;
    },
    'GET /api/kds/board': () => json(board),
    ...extra,
  });
}

async function renderStation() {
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
  await userEvent.click(screen.getByRole('button', { name: /Tap to start/ }));
}

const card = (title: string) => screen.getByRole('article', { name: new RegExp(`^${title},`) });
const queryCard = (title: string) => screen.queryByRole('article', { name: new RegExp(`^${title},`) });
const live = (ticket: KdsTicket) => act(() => dispatchLiveData(ticketEvent(ticket)));
const liveSpare = (spare: Spare) => act(() => dispatchLiveData({ type: 'KDS_SPARE', id: spare.id, version: '1', op: 'UPSERT', fields: spare as unknown as Record<string, unknown> }));

function spare(overrides: Partial<Spare> = {}): Spare {
  return {
    id: 'sp1', department_id: 'd1', menu_item_id: 'a9', menu_item_size_id: 'b9', item_name: 'Chicken Biryani', size_name: 'Regular',
    quantity: 2, used: 0, status: 'OPEN', order_number: 45, token_no: 12, created_at: '2026-12-13T11:50:00.000Z',
    closed_by_name: null, closed_at: null, close_reason: null, ...overrides,
  };
}

/** Token 23 with 2 × Pizza, one cancelled (unseen). */
const partly = (overrides: Partial<KdsTicket> = {}) =>
  kdsTicket({
    cancel_alert: true,
    live_version: '11',
    lines: [kdsLine({ id: 'p1', quantity: 2, cancelled_quantity: 1 }), kdsLine({ id: 'p2', item_name: 'Garlic Bread', item_name_ur: null, size_name: 'Regular', quantity: 1, addons: [], instruction: null })],
    ...overrides,
  });

beforeEach(() => {
  streams = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearSession();
  resetSoundForTests();
  window.localStorage.clear();
});

describe('cancellations on the department screen (14.5)', () => {
  it('a live cancel: "2 → 1", the red band, the cancel sound once (not the new-order sound), then Seen', async () => {
    const stub = setup(kdsBoard(), { 'POST /api/kds/tickets/ticket-1/ack-cancel': () => json({ ticket: partly({ cancel_alert: false, live_version: '13' }) }) });
    const cancelSound = vi.spyOn(cancelTone, 'play').mockImplementation(() => {});
    const newSound = vi.spyOn(kdsTone, 'play').mockImplementation(() => {});
    await renderStation();
    live(partly());
    live(partly({ live_version: '12', cancel_alert: true }));
    const ticket = card('Token 23');
    expect(ticket).toHaveAttribute('data-cancel-alert', 'true');
    expect(within(ticket).getByTestId('cancel-band')).toHaveTextContent('Cancelled: 1 × Chicken Tikka Pizza Medium');
    expect(within(ticket.querySelector('[data-line-id="p1"]') as HTMLElement).getByTestId('line-quantity')).toHaveTextContent('2 → 1 ×');
    // The name column keeps the longest usual word whole; the two parts of the quantity go under each other instead.
    const quantity = within(ticket.querySelector('[data-line-id="p1"]') as HTMLElement).getByTestId('line-quantity');
    expect(quantity.parentElement).toHaveClass('grid-cols-[1.5rem_minmax(8.75rem,1fr)_auto]');
    expect([...quantity.children].map(part => part.textContent)).toEqual(['2 →', '1 ×']);
    expect(cancelSound).toHaveBeenCalledTimes(1);
    expect(newSound).not.toHaveBeenCalled();
    const seen = within(ticket).getByRole('button', { name: 'SEEN: Token 23' });
    await userEvent.click(seen);
    await waitFor(() => expect(stub.calls('POST', '/api/kds/tickets/ticket-1/ack-cancel')).toHaveLength(1));
    await waitFor(() => expect(card('Token 23')).toHaveAttribute('data-cancel-alert', 'false'));
    expect(within(card('Token 23')).queryByTestId('cancel-band')).not.toBeInTheDocument();
  });

  it('a CANCELLED ticket stays (grey, band) until Seen, then leaves the board', async () => {
    const cancelled = kdsTicket({ status: 'CANCELLED', cancel_alert: true, lines: [kdsLine({ id: 'c1', status: 'CANCELLED', cancelled_quantity: 2 })] });
    const stub = setup(kdsBoard({ open: [cancelled] }), { 'POST /api/kds/tickets/ticket-1/ack-cancel': () => json({ ticket: null }) });
    await renderStation();
    const ticket = card('Token 23');
    expect(within(ticket).getByTestId('ticket-lines')).toHaveClass('grayscale');
    expect(within(ticket).getByTestId('cancel-band')).toHaveTextContent('ORDER CANCELLED: 2 × Chicken Tikka Pizza Medium');
    expect(within(ticket).queryByRole('button', { name: /READY/ })).not.toBeInTheDocument();
    await userEvent.click(within(ticket).getByRole('button', { name: 'SEEN: Token 23' }));
    await waitFor(() => expect(queryCard('Token 23')).not.toBeInTheDocument());
    expect(stub.calls('POST', '/api/kds/tickets/ticket-1/ack-cancel')).toHaveLength(1);
  });

  it('the CANCELLED card\'s last state after Seen (cancel_alert false) drops it', async () => {
    setup(kdsBoard({ open: [kdsTicket({ status: 'CANCELLED', cancel_alert: true, lines: [kdsLine({ id: 'c1', status: 'CANCELLED', cancelled_quantity: 2 })] })] }));
    await renderStation();
    expect(card('Token 23')).toBeInTheDocument();
    live(kdsTicket({ status: 'CANCELLED', cancel_alert: false, live_version: '11', lines: [kdsLine({ id: 'c1', status: 'CANCELLED', cancelled_quantity: 2 })] }));
    expect(queryCard('Token 23')).not.toBeInTheDocument();
  });
});

describe('a whole cancellation closes the order (Done): its CANCELLED card still waits for Seen (5.3, 6.8; integration fix)', () => {
  it('a live CANCELLED card of a Done order with an unseen cancel stays; its Seen state (cancel_alert false) drops it', async () => {
    const ready = kdsTicket({ status: 'READY', ready_at: '2026-12-13T11:59:00.000Z', lines: [kdsLine({ id: 'c1', status: 'READY', quantity: 1 })] });
    setup(kdsBoard({ recent_ready: [ready] }));
    await renderStation();
    live(kdsTicket({ status: 'CANCELLED', order_done: true, cancel_alert: true, live_version: '11', lines: [kdsLine({ id: 'c1', status: 'CANCELLED', quantity: 1, cancelled_quantity: 1 })] }));
    expect(within(card('Token 23')).getByTestId('cancel-band')).toBeInTheDocument();
    live(kdsTicket({ status: 'CANCELLED', order_done: true, cancel_alert: false, live_version: '12', lines: [kdsLine({ id: 'c1', status: 'CANCELLED', quantity: 1, cancelled_quantity: 1 })] }));
    expect(queryCard('Token 23')).not.toBeInTheDocument();
  });

  it('the board read keeps such a card (the server lists it in open)', async () => {
    setup(kdsBoard({ open: [kdsTicket({ status: 'CANCELLED', order_done: true, cancel_alert: true, lines: [kdsLine({ id: 'c1', status: 'CANCELLED', cancelled_quantity: 2 })] })] }));
    await renderStation();
    expect(within(card('Token 23')).getByTestId('cancel-band')).toBeInTheDocument();
  });
});

describe('spares (14.5, PKQ-69)', () => {
  it('lists the open spares; KDS_SPARE rows add and remove them', async () => {
    setup(kdsBoard({ spares: [spare()] }));
    await renderStation();
    expect(screen.getByTestId('spares-strip')).toHaveTextContent('Spare: 2 × Chicken Biryani (cancelled #45)');
    liveSpare(spare({ id: 'sp2', item_name: 'Pizza', size_name: 'Large', quantity: 1, order_number: 46, created_at: '2026-12-13T11:55:00.000Z' }));
    expect(screen.getByTestId('spare-sp2')).toHaveTextContent('Spare: 1 × Pizza Large (cancelled #46)');
    liveSpare(spare({ status: 'USED', used: 2 }));
    expect(screen.queryByTestId('spare-sp1')).not.toBeInTheDocument();
    // Another department's spare is not shown.
    liveSpare(spare({ id: 'sp3', department_id: 'dep-drinks' }));
    expect(screen.queryByTestId('spare-sp3')).not.toBeInTheDocument();
  });

  it('a KDS_SPARE row with names_omitted (pos-5-contract 21.1): a listed spare keeps its names; a new OPEN one is listed and the board read', async () => {
    const stub = setup(kdsBoard({ spares: [spare()] }));
    await renderStation();
    const before = stub.calls('GET', '/api/kds/board').length;
    const omitted = (row: Spare) => act(() => dispatchLiveData({
      type: 'KDS_SPARE', id: row.id, version: '2', op: 'UPSERT', fields: { ...row, names_omitted: true } as unknown as Record<string, unknown>,
    }));
    omitted(spare({ item_name: 'Chicken Bir…', size_name: 'Fu…', used: 1 }));
    expect(screen.getByTestId('spare-sp1')).toHaveTextContent('Chicken Biryani');
    omitted(spare({ id: 'sp4', item_name: 'Long na…', size_name: 'L…', order_number: 47, created_at: '2026-12-13T11:58:00.000Z' }));
    expect(screen.getByTestId('spare-sp4')).toHaveTextContent('Long na…');
    await waitFor(() => expect(stub.calls('GET', '/api/kds/board').length).toBe(before + 1));
  });

  it('"Use spare" on a NEW line of the same size marks it Ready from the spare', async () => {
    const withSpare = kdsTicket({ lines: [kdsLine({ id: 'u1', quantity: 1, spare_available: 'sp1' })] });
    const done = kdsTicket({ live_version: '11', status: 'READY', ready_at: '2026-12-13T12:00:00.000Z', lines: [kdsLine({ id: 'u1', quantity: 1, status: 'READY', from_spare: true })] });
    const stub = setup(kdsBoard({ open: [withSpare], spares: [spare({ quantity: 1 })] }), {
      'POST /api/kds/spares/sp1/use': () => json({ ticket: done, spare: spare({ quantity: 1, used: 1, status: 'USED' }) }),
    });
    await renderStation();
    await userEvent.click(within(card('Token 23')).getByRole('button', { name: 'Use spare: Chicken Tikka Pizza Medium' }));
    await waitFor(() => expect(stub.calls('POST', '/api/kds/spares/sp1/use')[0]?.body).toEqual({ line_id: 'u1' }));
    const ready = await within(screen.getByRole('region', { name: 'Ready tickets' })).findByText('Token 23');
    expect(ready).toBeInTheDocument();
    expect(screen.queryByTestId('spares-strip')).not.toBeInTheDocument();
    // A Ready that came from a spare is not taken back (no Undo).
    expect(screen.queryByRole('button', { name: 'Undo: Token 23' })).not.toBeInTheDocument();
  });

  it('SPARE_NOT_OPEN (another screen used it) shows the message and reads the board again', async () => {
    const withSpare = kdsTicket({ lines: [kdsLine({ id: 'u1', quantity: 1, spare_available: 'sp1' })] });
    const stub = setup(kdsBoard({ open: [withSpare], spares: [spare()] }), {
      'POST /api/kds/spares/sp1/use': () => apiError(409, 'SPARE_NOT_OPEN', 'used', { spare: spare({ status: 'USED' }) }),
    });
    await renderStation();
    await userEvent.click(within(card('Token 23')).getByRole('button', { name: /Use spare/ }));
    expect(await screen.findByText(/This spare was already used or wasted \(on another screen\)/)).toBeInTheDocument();
    await waitFor(() => expect(stub.calls('GET', '/api/kds/board')).toHaveLength(2));
  });

  it('a Ready line partly cancelled into a spare cannot be tapped back; the server refusal reads plainly', async () => {
    const ticket = kdsTicket({
      lines: [kdsLine({ id: 'r1', status: 'READY', quantity: 3, cancelled_quantity: 1 }), kdsLine({ id: 'r2', status: 'READY' })],
    });
    setup(kdsBoard({ open: [ticket] }), { 'POST /api/kds/tickets/ticket-1/recall': () => apiError(409, 'READY_TAKEBACK_SPARE_EXISTS', 'spare', { line_ids: ['r2'] }) });
    await renderStation();
    const line = card('Token 23').querySelector('[data-line-id="r1"]') as HTMLElement;
    expect(within(line).queryByRole('button')).not.toBeInTheDocument();
    await userEvent.click(within(card('Token 23').querySelector('[data-line-id="r2"]') as HTMLElement).getByRole('button'));
    expect(await screen.findByText(/This Ready cannot be taken back: its food became a spare, or came from one/)).toBeInTheDocument();
  });

  it('20 d: the screen follows the server\'s takeback_allowed, not its own guess', async () => {
    // Nothing on the line hints at a spare (cancelled before Ready, then Ready); the server says no take-back.
    const ticket = kdsTicket({ lines: [kdsLine({ id: 's1', status: 'READY', quantity: 2, takeback_allowed: false }), kdsLine({ id: 's2', status: 'READY' })] });
    setup(kdsBoard({ open: [ticket] }));
    await renderStation();
    expect(within(card('Token 23').querySelector('[data-line-id="s1"]') as HTMLElement).queryByRole('button')).not.toBeInTheDocument();
    expect(within(card('Token 23').querySelector('[data-line-id="s2"]') as HTMLElement).getByRole('button')).toBeInTheDocument();
  });
});
