import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { dispatchLiveData } from '../../../lib/live';
import { TestAuthProvider } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import { helloFrame, kdsBoard, kdsTicket, openSse, SERVER_TIME, stationUser } from './fixtures';

/*
 * POS-6 F-6 (docs/engineering/pos-6-contract.md 4, 9, 11, 12.3): the STATION / department screen never shows a
 * stock figure — Ready deducts stock on the server, but the screen is unchanged (its card snapshot in
 * department-screen.test.tsx stays as it was) and a STOCK_POSITION row reaching it shows nothing.
 */

type Sse = ReturnType<typeof openSse>;
let streams: Sse[];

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

const STOCK_TEXT = /stock|balance|deduct|minus|\d+(\.\d+)?\s?(kg|g|ml|L|pcs)\b/i;

describe('Kitchen screen after POS-6 (F-6)', () => {
  it('Ready (which now deducts stock on the server) shows no stock text, before or after; a STOCK_POSITION row adds nothing', async () => {
    const { calls } = stubApi({
      'GET /api/notifications/stream': () => {
        const sse = openSse();
        streams.push(sse);
        return sse.response;
      },
      'GET /api/kds/board': () => json(kdsBoard()),
      // The Ready answer is unchanged by POS-6 (7.5): the ticket only, no stock field.
      'POST /api/kds/tickets/ticket-1/ready': () =>
        json(kdsTicket({ status: 'READY', ready_at: SERVER_TIME, live_version: '11', lines: kdsTicket().lines!.map(line => ({ ...line, status: 'READY' })) })),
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
    // Mahir 4.5: the header has a "Mera stock" tab; the Orders tab itself shows no stock text.
    expect(screen.getByRole('main').textContent).not.toMatch(STOCK_TEXT);

    await userEvent.click(screen.getByRole('button', { name: 'Prepared: Token 23' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Ready tickets' })).getByText('Token 23').closest('li')).toHaveAttribute('data-pending', 'false'));
    act(() =>
      dispatchLiveData({
        type: 'STOCK_POSITION', id: 'item-cheese:loc-pizza', version: '50', op: 'UPSERT',
        fields: { item_id: 'item-cheese', location_id: 'loc-pizza', quantity: '-0.300000', ledger_seq: '50' },
      }),
    );
    // Mahir 4.5: the header has a "Mera stock" tab; the Orders tab itself shows no stock text.
    expect(screen.getByRole('main').textContent).not.toMatch(STOCK_TEXT);
    // The station asks for nothing about stock.
    expect(calls('GET', '/api/inventory/stock/balances')).toHaveLength(0);
    expect(calls('GET', '/api/stock/negative-balances')).toHaveLength(0);
    expect(calls('GET', '/api/inventory/station-stock')).toHaveLength(0);
  });
});
