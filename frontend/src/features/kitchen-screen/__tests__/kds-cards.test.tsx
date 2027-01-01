import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { TestAuthProvider } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { fitsToken, itemTotals, KDS_VIEW_KEY } from '../kds-view';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import type { KdsBoard } from '../types';
import { helloFrame, kdsBoard, kdsLine, kdsTicket, openSse, SERVER_TIME, stationUser } from './fixtures';

/* Mahir parity slice 2.1 (mahir-2.1-kds-cards-contract.md K-1 to K-6): the new KDS cards and board. */

let streams: ReturnType<typeof openSse>[];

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

async function renderStation(board: KdsBoard, extra: Record<string, () => Response> = {}) {
  stubApi({
    ...extra,
    'GET /api/notifications/stream': () => {
      const sse = openSse();
      streams.push(sse);
      return sse.response;
    },
    'GET /api/kds/board': () => json(board),
  });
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

const article = (name: RegExp) => screen.getByRole('article', { name });
const openRegion = () => screen.getByRole('region', { name: 'Open tickets' });

function threeTypes(): KdsBoard {
  return kdsBoard({
    open: [
      kdsTicket({ id: 'a', token_no: 23, order_number: 101, order_type: 'TAKEAWAY' }),
      kdsTicket({ id: 'b', token_no: 24, order_number: 102, order_type: 'DELIVERY', lines: [kdsLine({ id: 'b1', quantity: 3, cancelled_quantity: 1 })] }),
      kdsTicket({ id: 'c', token_no: null, order_number: 103, order_type: 'DINE_IN', table_name: 'T4', lines: [kdsLine({ id: 'c1', status: 'READY', quantity: 5 })] }),
    ],
  });
}

describe('Mahir 2.1 KDS board', () => {
  it('K-1: type tabs show open counts and filter the cards', async () => {
    await renderStation(threeTypes());
    const types = screen.getByRole('group', { name: 'Order type' });
    expect(within(types).getByRole('button', { name: 'All orders (3)' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(types).getByRole('button', { name: 'Market Delivery (0)' })).toBeInTheDocument();
    await userEvent.click(within(types).getByRole('button', { name: 'Delivery (1)' }));
    expect(within(openRegion()).getAllByRole('article')).toHaveLength(1);
    expect(article(/^Delivery 24,/)).toBeInTheDocument();
    await userEvent.click(within(types).getByRole('button', { name: 'Car Service (0)' }));
    expect(within(openRegion()).getByText('No tickets in this list.')).toBeInTheDocument();
  });

  it('K-1: the token box matches the token, the table or the order number exactly', async () => {
    await renderStation(threeTypes());
    const box = screen.getByRole('searchbox', { name: 'Token no.' });
    await userEvent.type(box, '23');
    expect(within(openRegion()).getAllByRole('article').map(card => card.getAttribute('data-ticket-id'))).toEqual(['a']);
    await userEvent.clear(box);
    await userEvent.type(box, 't4');
    expect(within(openRegion()).getAllByRole('article').map(card => card.getAttribute('data-ticket-id'))).toEqual(['c']);
    await userEvent.clear(box);
    await userEvent.type(box, '102');
    expect(within(openRegion()).getAllByRole('article').map(card => card.getAttribute('data-ticket-id'))).toEqual(['b']);
    expect(fitsToken({ token_no: 230, table_name: null, order_number: 1 }, '23')).toBe(false);
  });

  it('K-1: Compact is kept on this device', async () => {
    await renderStation(threeTypes());
    expect(article(/^Token 23,/).className).toContain('min-h-[300px]');
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(article(/^Token 23,/).className).not.toContain('min-h-[300px]');
    expect(window.localStorage.getItem(KDS_VIEW_KEY)).toBe('compact');
  });

  it('K-2: Kul items adds up NEW lines minus cancelled, largest first', async () => {
    await renderStation(threeTypes());
    const totals = within(screen.getByRole('region', { name: 'Kul items' })).getAllByTestId('item-total');
    // a: 2 Medium pizzas + 1 Fajita; b: 3 − 1 cancelled = 2 Medium; c: Ready (not counted).
    expect(totals.map(row => row.textContent)).toEqual([
      'چکن تکہ پیزا · درمیانہChicken Tikka Pizza · Medium× 4',
      'Fajita Pizza× 1',
    ]);
    expect(itemTotals([kdsTicket({ status: 'CANCELLED' })])).toEqual([]);
  });

  it('K-3: Sr#, status pills and a whole-row tap make one line Ready', async () => {
    await renderStation(kdsBoard(), {
      'POST /api/kds/tickets/ticket-1/ready': () => json(kdsTicket({ live_version: '11', lines: [kdsLine({ id: 'ticket-1-l1', status: 'READY' }), kdsTicket().lines![1]!] })),
    });
    const card = article(/^Token 23,/);
    expect(within(card).getAllByTestId('line-status').map(pill => pill.textContent)).toEqual(['Processing', 'Processing']);
    expect(within(card).getByRole('button', { name: /^Prepared: Token 23/ })).toHaveTextContent('Prepared 🔔 0');
    await userEvent.click(within(card.querySelector('[data-line-id="ticket-1-l1"]') as HTMLElement).getByRole('button'));
    await waitFor(() => expect(within(card).getAllByTestId('line-status')[0]).toHaveTextContent('Ready'));
    // In Dark the Ready green is a light colour: black text there.
    expect(within(card).getAllByTestId('line-status')[0]).toHaveClass('bg-success-600', 'dark:text-black');
    expect(within(card).getByRole('button', { name: /^Prepared: Token 23/ })).toHaveTextContent('Prepared 🔔 1');
  });

  it('PKQ-107: the customer and the cashier names on the card (no phone)', async () => {
    await renderStation(kdsBoard({ open: [kdsTicket({ customer_name: 'Imran Ali', order_type: 'DELIVERY' }), kdsTicket({ id: 'w', token_no: 9 })] }));
    expect(within(article(/^Delivery 23,/)).getByTestId('ticket-names')).toHaveTextContent('Cust: Imran AliPunched: Ayesha');
    expect(within(article(/^Token 9,/)).getByTestId('ticket-names')).toHaveTextContent(/^Punched: Ayesha$/);
  });

  it('K-4: History and Items open read-only popups', async () => {
    await renderStation(kdsBoard());
    await userEvent.click(screen.getByRole('button', { name: 'History: Token 23' }));
    const history = await screen.findByTestId('ticket-history');
    expect(history).toHaveTextContent('#1043');
    expect(history).toHaveTextContent('Ready—');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Items: Token 23' }));
    expect(within(await screen.findByTestId('ticket-items')).getAllByRole('listitem')).toHaveLength(2);
  });

  it('K-5: Recent shows the ready tickets as cards, a line can be taken back', async () => {
    const readyTicket = kdsTicket({ id: 'ticket-7', token_no: 7, status: 'READY', ready_at: SERVER_TIME, lines: [kdsLine({ id: 'r1', status: 'READY' })] });
    const recall = vi.fn(() => json({ ...readyTicket, status: 'NEW', ready_at: null, live_version: '11', lines: [kdsLine({ id: 'r1' })] }));
    await renderStation(kdsBoard({ recent_ready: [readyTicket] }), { 'POST /api/kds/tickets/ticket-7/recall': recall });
    await userEvent.click(screen.getByRole('button', { name: /Recent/ }));
    const region = screen.getByRole('region', { name: 'Recent (ready)' });
    const card = within(region).getByRole('article', { name: /^Token 7,/ });
    expect(within(card).queryByRole('button', { name: /^Prepared/ })).not.toBeInTheDocument();
    await userEvent.click(within(card.querySelector('[data-line-id="r1"]') as HTMLElement).getByRole('button'));
    await waitFor(() => expect(recall).toHaveBeenCalledTimes(1));
  });
});
