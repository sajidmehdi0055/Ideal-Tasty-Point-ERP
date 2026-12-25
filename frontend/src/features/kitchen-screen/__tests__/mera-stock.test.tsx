import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../design-system/components';
import { clearSession } from '../../../lib/api-client';
import { fakeUser, TestAuthProvider } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import type { CurrentUser } from '../../../lib/auth-types';
import { resetSoundForTests } from '../sound';
import { StationApp } from '../StationApp';
import { helloFrame, kdsBoard, openSse, stationUser } from './fixtures';

/* Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 4.4; design Station): read-only "Mera stock" tab. */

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

const ROWS = [
  { item_id: 'i-chicken', item_name: 'Chicken boneless', item_name_ur: 'چکن', base_uom: 'KG', category_name: 'Gosht', received_today: '8.000000', used_today: '9.200000', now: '1.500000' },
  { item_id: 'i-yogurt', item_name: 'Yogurt', item_name_ur: null, base_uom: 'KG', category_name: 'Dairy', received_today: '0.000000', used_today: '1.100000', now: '0.400000' },
];

function start(user: CurrentUser, stock: () => Response) {
  const api = stubApi({
    'GET /api/notifications/stream': () => {
      const sse = openSse();
      streams.push(sse);
      return sse.response;
    },
    'GET /api/kds/board': () => json(kdsBoard()),
    'GET /api/inventory/station-stock': stock,
  });
  render(
    <ToastProvider>
      <TestAuthProvider user={user}>
        <StationApp />
      </TestAuthProvider>
    </ToastProvider>,
  );
  return api;
}

async function openTab() {
  await waitFor(() => expect(streams).toHaveLength(1));
  act(() => streams[0]!.push(helloFrame()));
  await screen.findByRole('region', { name: 'Open tickets' });
  await userEvent.click(screen.getByRole('button', { name: /Tap to start/ }));
  await userEvent.click(screen.getByRole('tab', { name: 'Mera stock' }));
}

describe('Station screen: Mera stock (4.4)', () => {
  it('Orders stays first and asks nothing; the tab reads once, shows no price, filters, and "Taza karein" reads again', async () => {
    const api = start(stationUser(), () => json({ department_name: 'Pizza', location_name: 'Pizza kitchen', day: '2026-12-23', categories_set: true, rows: ROWS }));
    await waitFor(() => expect(streams).toHaveLength(1));
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Orders', 'Mera stock']);
    expect(screen.getByRole('tab', { name: 'Orders' })).toHaveAttribute('aria-selected', 'true');
    expect(api.calls('GET', '/api/inventory/station-stock')).toHaveLength(0);
    await openTab();
    const table = await screen.findByRole('table', { name: 'Mera stock' });
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Item', 'Category', 'Aaj mila', 'Aaj istemal', 'Ab hai']);
    expect(within(table).getByTestId('my-stock-i-chicken')).toHaveTextContent('Chicken bonelessچکنGosht8 kg9.2 kg1.5 kg');
    expect(within(table).getByTestId('my-stock-i-yogurt')).toHaveTextContent('YogurtDairy01.1 kg0.4 kg');
    expect(screen.getByRole('region', { name: 'Mera stock' }).textContent).not.toMatch(/Rs|price:|cost/i);
    expect(screen.getByText(/Sirf is station ki categories ka maal/)).toBeInTheDocument();
    expect(api.calls('GET', '/api/inventory/station-stock')[0]!.url.search).toBe('');

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Category' }), 'Dairy');
    expect(within(table).queryByTestId('my-stock-i-chicken')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Category' }), '');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Talash' }), 'chick');
    expect(screen.queryByTestId('my-stock-i-yogurt')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Taza karein' }));
    await waitFor(() => expect(api.calls('GET', '/api/inventory/station-stock')).toHaveLength(2));
    await userEvent.click(screen.getByRole('tab', { name: 'Orders' }));
    expect(await screen.findByRole('region', { name: 'Open tickets' })).toBeInTheDocument();
  });

  it('no linked location, no rows, and an error each say so', async () => {
    start(stationUser(), () => json({ department_name: 'Pizza', location_name: null, day: '2026-12-23', categories_set: false, rows: [] }));
    await openTab();
    expect(await screen.findByText(/stock location juri hui nahi/)).toBeInTheDocument();
  });

  it('an empty day says so', async () => {
    start(stationUser(), () => json({ department_name: 'Pizza', location_name: 'Pizza kitchen', day: '2026-12-23', categories_set: false, rows: [] }));
    await openTab();
    expect(await screen.findByText('Aaj is station par koi maal nahi.')).toBeInTheDocument();
  });

  it('a refused read shows the message and Dobara', async () => {
    start(stationUser(), () => apiError(403, 'STATION_ONLY', 'Only a station screen'));
    await openTab();
    expect(await screen.findByRole('button', { name: 'Dobara' })).toBeInTheDocument();
  });

  it('no tab without kds.ticket.view, or for a login that is not a station', async () => {
    const { unmount } = render(
      <ToastProvider>
        <TestAuthProvider user={stationUser({ permissions: [] })}>
          <StationApp />
        </TestAuthProvider>
      </ToastProvider>,
    );
    expect(screen.queryByRole('tab', { name: 'Mera stock' })).not.toBeInTheDocument();
    unmount();
    render(
      <ToastProvider>
        <TestAuthProvider user={fakeUser('OWNER')}>
          <StationApp />
        </TestAuthProvider>
      </ToastProvider>,
    );
    expect(screen.queryByRole('tab', { name: 'Mera stock' })).not.toBeInTheDocument();
  });
});
