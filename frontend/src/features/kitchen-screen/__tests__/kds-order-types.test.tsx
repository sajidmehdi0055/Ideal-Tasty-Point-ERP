import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { TestAuthProvider } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { orderTypeLabel, ticketReference, ticketTitle } from '../messages';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import type { KdsBoard } from '../types';
import { helloFrame, kdsBoard, kdsTicket, openSse, stationUser } from './fixtures';

/* Mahir parity slice 1.3 (mahir-1.3-order-types-contract.md F-11, 8.3): kitchen labels of the new types and the reference line. */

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

async function renderStation(board: KdsBoard) {
  stubApi({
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

describe('Mahir 1.3: kitchen labels', () => {
  it('titles and labels per type; the reference line ("Car no." for Car Service)', () => {
    const base = { token_no: 23, table_name: null, order_number: 1043 };
    expect(ticketTitle({ ...base, order_type: 'TAKEAWAY' })).toBe('Token 23');
    expect(ticketTitle({ ...base, order_type: 'DELIVERY' })).toBe('Delivery 23');
    expect(ticketTitle({ ...base, order_type: 'MARKET_DELIVERY' })).toBe('Market Delivery 23');
    expect(ticketTitle({ ...base, order_type: 'CAR_SERVICE' })).toBe('Car Service 23');
    expect(ticketTitle({ ...base, token_no: null, order_type: 'DINE_IN', table_name: 'T4' })).toBe('Table T4');
    expect(ticketTitle({ ...base, token_no: null, order_type: 'DINE_IN', table_name: 'Table 3' })).toBe('Table 3');
    expect(orderTypeLabel('MARKET_DELIVERY')).toBe('Market Delivery');
    expect(ticketReference({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' })).toBe('Car no.: LEA-1234');
    expect(ticketReference({ order_type: 'TAKEAWAY', order_reference: '45' })).toBe('Ref: 45');
    expect(ticketReference({ order_type: 'TAKEAWAY', order_reference: null })).toBeNull();
  });

  it('the ticket card shows the reference under the title, bold for Car Service; none without one', async () => {
    await renderStation(
      kdsBoard({
        open: [
          kdsTicket({ id: 't-car', order_number: 1051, token_no: 31, order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' }),
          kdsTicket({ id: 't-md', order_number: 1050, token_no: 30, order_type: 'MARKET_DELIVERY', order_reference: 'Shop 4' }),
          kdsTicket({ id: 't-plain', order_number: 1043, token_no: 23 }),
        ],
      }),
    );
    const car = screen.getByRole('article', { name: /^Car Service 31,/ });
    expect(within(car).getByTestId('ticket-reference')).toHaveTextContent('Car no.: LEA-1234');
    expect(within(car).getByTestId('ticket-reference')).toHaveClass('font-extrabold');
    // Readable on the teal (4.5:1): black text, and a lighter timer chip under it.
    expect(car.querySelector('header')).toHaveClass('bg-pos-type-car', 'text-black');
    expect(car.querySelector('header')).not.toHaveClass('text-on-action');
    expect(car.querySelector('header [aria-label^="Waiting"]')).toHaveClass('bg-white/25');
    expect(car.querySelector('header [aria-label^="Waiting"]')).not.toHaveClass('bg-black/15');
    const market = screen.getByRole('article', { name: /^Market Delivery 30,/ });
    expect(within(market).getByTestId('ticket-reference')).toHaveTextContent('Ref: Shop 4');
    expect(within(screen.getByRole('article', { name: /^Token 23,/ })).queryByTestId('ticket-reference')).not.toBeInTheDocument();
  });
});
