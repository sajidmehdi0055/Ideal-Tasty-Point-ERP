import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { TestAuthProvider } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { ticketDineIn, ticketTitle } from '../messages';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import type { KdsBoard } from '../types';
import { helloFrame, kdsBoard, kdsTicket, openSse, stationUser } from './fixtures';

/* Mahir parity slice 1.4 (mahir-1.4-waiter-covers-contract.md F-12, D-8): a no-table dine-in title and the waiter / covers line. */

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

describe('Mahir 1.4: kitchen title and waiter / covers', () => {
  it('a dine-in order without a table is "Dine-in 23" (its token); with a table "Table T4"', () => {
    expect(ticketTitle({ order_type: 'DINE_IN', token_no: 23, table_name: null, order_number: 1043 })).toBe('Dine-in 23');
    expect(ticketTitle({ order_type: 'DINE_IN', token_no: null, table_name: 'T4', order_number: 1043 })).toBe('Table T4');
    expect(ticketDineIn({ waiter_name: 'Ali', covers: 4 })).toBe('Waiter: Ali · Covers: 4');
    expect(ticketDineIn({ waiter_name: null, covers: null })).toBeNull();
  });

  it('the ticket card shows the waiter / covers line under the title; none without them', async () => {
    await renderStation(
      kdsBoard({
        open: [
          kdsTicket({ id: 't-dine', order_number: 1047, token_no: 27, order_type: 'DINE_IN', waiter_name: 'Ali', covers: 4 }),
          kdsTicket({ id: 't-plain', order_number: 1043, token_no: 23 }),
        ],
      }),
    );
    const dine = screen.getByRole('article', { name: /^Dine-in 27,/ });
    expect(within(dine).getByTestId('ticket-dine-in')).toHaveTextContent('Waiter: Ali · Covers: 4');
    expect(within(screen.getByRole('article', { name: /^Token 23,/ })).queryByTestId('ticket-dine-in')).not.toBeInTheDocument();
  });
});
