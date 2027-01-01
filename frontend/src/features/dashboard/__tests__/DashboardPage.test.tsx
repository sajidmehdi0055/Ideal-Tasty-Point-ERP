import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteCopyAge, resetCopyAge } from '../../../lib/copy-status';
import { dispatchLiveData } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { announceNewNotification } from '../../notifications/new-notification';
import type { Dashboard, Trend } from '../api';
import { ticks } from '../chart-scale';
import { DashboardPage } from '../DashboardPage';
import { changeWords, longDay, spokenTime } from '../format';
import { REFETCH_GAP_MS } from '../use-dashboard';

/* DASH-1 (docs/engineering/dash-1-contract.md 3, 7, 8): the screen shows only the parts the server sent. */

const NOW = '2026-12-24T15:45:00.000Z'; // 8:45 pm Karachi

function full(): Dashboard {
  return {
    server_time: NOW,
    business_date: '2026-12-24',
    day: { opened_at: '2026-12-24T06:40:00.000Z' },
    approvals: [{ type: 'DISCOUNT', count: 2 }, { type: 'WASTAGE', count: 1 }],
    low_stock: 0,
    sales: {
      total: '184500.00', orders: 112, average: '1647.32',
      previous: { total: '168600.00', orders: 108, average: '1561.11' },
      change: { total: '9.4', orders: '-3.0', average: '0.0' },
      discounts: { count: 6, amount: '2350.00' },
      cancellations: { count: 3, amount: '1890.00' },
      refunds: { count: 1, amount: '650.00' },
      hours: [{ hour: 13, amount: '20000.00', previous: '18000.00' }, { hour: 14, amount: '52000.00', previous: null }],
      by_order_type: [
        { order_type: 'DINE_IN', orders: 50, amount: '90000.00', share: '48.8' },
        { order_type: 'TAKEAWAY', orders: 40, amount: '60000.00', share: '32.5' },
        { order_type: 'DELIVERY', orders: 22, amount: '34500.00', share: '18.7' },
        { order_type: 'MARKET_DELIVERY', orders: 0, amount: '0.00', share: '0.0' },
        { order_type: 'CAR_SERVICE', orders: 0, amount: '0.00', share: '0.0' },
      ],
      payments: [{ kind: 'CASH', amount: '150000.00', share: '81.3' }, { kind: 'WITH_RIDER', amount: '34500.00', share: '18.7' }],
      not_paid: { count: 4, amount: '5200.00' },
      top_items: Array.from({ length: 7 }, (_, index) => ({ name: `Item ${index + 1}`, size_name: index === 0 ? 'Large' : 'Regular', quantity: 20 - index, amount: '1000.00' })),
      credit: { outstanding: '42300.00', given_today: '1500.00', received_today: '500.00' },
      previous_day: { business_date: '2026-12-23', total: '201000.00', orders: 130, average: '1546.00', cash_difference: '-350.00' },
    },
    orders_open: { kitchen: 7, ready: 3, with_rider: 4 },
    drawers: {
      shifts: [{ shift_id: 's1', counter_name: 'Counter 1', cashier_name: 'Sana', sales: '90000.00', opening: '5000.00', cash_in: '0.00', cash_out: '500.00', expected: '94500.00' }],
      totals: { sales: '90000.00', opening: '5000.00', cash_in: '0.00', cash_out: '500.00', expected: '94500.00' },
      collections: '0.00',
      closed_today: { count: 0, difference: '0.00' },
    },
    riders: {
      out: [
        { rider_id: 'r1', name: 'Asif', out_orders: 2, outstanding: '3000.00', away_since: '2026-12-24T15:00:00.000Z', next_due_at: '2026-12-24T15:33:00.000Z', returned_at: null },
        { rider_id: 'r2', name: 'Bilal', out_orders: 1, outstanding: '900.00', away_since: '2026-12-24T15:23:00.000Z', next_due_at: '2026-12-24T16:30:00.000Z', returned_at: null },
      ],
      total_out: '3900.00', total_debt: '0.00', total: '3900.00',
    },
    supplier: { we_owe: '96400.00', waiting: { count: 2, amount: '18000.00' } },
  };
}

function quiet(): Dashboard {
  const data = full();
  return {
    ...data,
    day: null,
    approvals: [],
    orders_open: { kitchen: 0, ready: 0, with_rider: 0 },
    drawers: { ...data.drawers!, shifts: [] },
    riders: { out: [], total_out: '0.00', total_debt: '0.00', total: '0.00' },
    sales: { ...data.sales!, total: '0.00', orders: 0, average: null, previous: null, hours: [], top_items: [] },
  };
}

const TREND: Trend = {
  server_time: NOW, period: 'week', total: '900000.00', previous_total: '800000.00', change: '12.5',
  points: [{ date: '2026-12-21', previous_date: '2026-12-14', amount: '150000.00', previous: '120000.00' }, { date: '2026-12-22', previous_date: '2026-12-15', amount: null, previous: null }],
};

function open(data: Dashboard = full(), who: Parameters<typeof renderWithAuth>[1] = { role: 'OWNER' }, minus = 3) {
  const api = stubApi({
    'GET /api/dashboard': () => json(data),
    'GET /api/dashboard/stock-alerts': () => json({ minus_stock: minus }),
    'GET /api/dashboard/trend': () => json(TREND),
  });
  renderWithAuth(<DashboardPage />, { route: '/dashboard', ...who });
  return { reads: () => api.calls('GET', '/api/dashboard').length, alerts: () => api.calls('GET', '/api/dashboard/stock-alerts').length, trends: () => api.calls('GET', '/api/dashboard/trend') };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('DASH-1 dashboard screen', () => {
  it("does not call itself Live on the VPS's copy: the bar above says how old the figures are (ADR-0028)", async () => {
    open();
    const page = await screen.findByTestId('dashboard');
    expect(within(page).getByText('Live')).toBeInTheDocument();
    act(() => noteCopyAge('720'));
    expect(within(page).queryByText('Live')).not.toBeInTheDocument();
    act(() => resetCopyAge());
  });

  it('shows every part the server sent, with the design texts', async () => {
    open();
    const page = await screen.findByTestId('dashboard');
    expect(page).toHaveTextContent('Jumeraat, 24 Dec 2026');
    expect(page).toHaveTextContent('Din subah 11:40 par shuru hua.');
    expect(page).toHaveTextContent('Manzoori ke liye');
    expect(page).toHaveTextContent('3 kaam ruke hain');
    expect(page).toHaveTextContent('Rs 184,500');
    expect(page).toHaveTextContent('9.4% zyada');
    expect(page).toHaveTextContent('3.0% kam');
    expect(page).toHaveTextContent('barabar');
    for (const title of ['Order type se', 'Paisa kis tarah aaya', 'Abhi chal rahe orders', 'Galle mein cash', 'Riders bahar', 'Suppliers ko dena hai', 'Customers se lena hai']) {
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    }
    expect(page).toHaveTextContent('4 orders ka bill baqi hai');
    // An order type the day never used has no row.
    expect(screen.queryByRole('cell', { name: 'Car Service' })).not.toBeInTheDocument();
    expect(screen.queryByRole('cell', { name: 'Market Delivery' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /2\s*Discount/ })).toHaveAttribute('href', '/pos/approvals');
    // A zero alert has no chip; "Regular" is not written behind an item name.
    expect(screen.queryByText('Kam stock')).not.toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Item 1 Large' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Item 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Poore 7 dekhein' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Pichla din/ })).not.toBeInTheDocument();
  });

  it('counts a late rider from the server clock', async () => {
    open();
    await screen.findByTestId('dashboard');
    expect(screen.getByText('12 min late')).toBeInTheDocument();
    expect(screen.getByText('22 min se bahar')).toBeInTheDocument();
    expect(screen.getByText('1 late')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /1\s*Rider late/ })).toHaveAttribute('href', '/pos/riders');
  });

  it('without the minus-stock view its count is not asked for', async () => {
    const api = open(full(), { role: 'MANAGER', permissions: ['dashboard.view'] });
    await screen.findByTestId('dashboard');
    expect(api.alerts()).toBe(0);
  });

  it('an answer with only the supplier part shows the date line, the supplier chip and the supplier card', async () => {
    open(
      { server_time: NOW, business_date: '2026-12-24', day: { opened_at: NOW }, approvals: [{ type: 'SUPPLIER_PAYMENT', count: 2 }], supplier: { we_owe: '96400.00', waiting: { count: 2, amount: '18000.00' } } },
      { role: 'ACCOUNTANT' },
    );
    await screen.findByTestId('dashboard');
    expect(screen.getByRole('link', { name: /Supplier payment/ })).toHaveAttribute('href', '/supplier-payments');
    expect(screen.getByRole('heading', { name: 'Suppliers ko dena hai' })).toBeInTheDocument();
    for (const absent of ['Aaj ki bikri', 'Galle mein cash', 'Riders bahar', 'Customers se lena hai', 'Order type se']) {
      expect(screen.queryByText(absent)).not.toBeInTheDocument();
    }
  });

  it('a link to a screen this person may not open is plain text', async () => {
    open(full(), { role: 'MANAGER', permissions: ['dashboard.view'] });
    await screen.findByTestId('dashboard');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Supplier balances')).toBeInTheDocument();
  });

  it('quiet morning: nothing waiting, no order, the previous day and its pack', async () => {
    const api = open(quiet(), { role: 'OWNER' }, 0);
    const page = await screen.findByTestId('dashboard');
    expect(page).toHaveTextContent('Aaj ka din abhi shuru nahi hua.');
    expect(await screen.findByText('Aap ka koi kaam ruka hua nahi hai')).toBeInTheDocument();
    expect(page).toHaveTextContent('Chart pehle order ke baad banega.');
    expect(page).toHaveTextContent('Koi shift khuli nahi hai.');
    expect(page).toHaveTextContent('Koi rider bahar nahi hai.');
    expect(page).not.toHaveTextContent('Order type se');
    const previous = screen.getByRole('heading', { name: 'Pichla din, Budh 23 Dec' }).closest('section')!;
    expect(previous).toHaveTextContent('Rs 201,000');
    expect(previous).toHaveTextContent('Rs 350 kam');
    expect(within(previous).getByRole('link', { name: 'Us din ka pack dekhein' })).toHaveAttribute('href', '/pos/reports/pack?date=2026-12-23');
    expect(api.trends()).toHaveLength(0);
  });

  it('asks the week only when its tab is opened', async () => {
    const api = open();
    await screen.findByTestId('dashboard');
    expect(api.trends()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Hafta' }));
    expect(await screen.findByText('Rs 900,000')).toBeInTheDocument();
    expect(api.trends()).toHaveLength(1);
    expect(api.trends()[0]!.url.searchParams.get('period')).toBe('week');
    expect(screen.getByRole('button', { name: /^Peer 21 Dec: Yeh hafta Rs 150,000, Pichla hafta Rs 120,000$/ })).toBeInTheDocument();
  });

  it('the minus-stock count comes by its own request, after the figures', async () => {
    const api = open();
    expect(await screen.findByRole('link', { name: /3\s*Minus stock/ })).toHaveAttribute('href', '/stock/negative');
    expect([api.reads(), api.alerts()]).toEqual([1, 1]);
  });

  it('one read opens the page, no timer asks again; changes are read at once, then at most once per 5 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = open();
    await screen.findByTestId('dashboard');
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect([api.reads(), api.alerts()]).toEqual([1, 1]);

    const event = { type: 'POS_ORDER', id: 'o1', version: '2', op: 'UPSERT' as const, fields: {} };
    act(() => dispatchLiveData(event));
    await waitFor(() => expect(api.reads()).toBe(2));
    act(() => {
      dispatchLiveData(event);
      dispatchLiveData({ ...event, type: 'WASTAGE' });
      announceNewNotification();
    });
    await act(() => vi.advanceTimersByTimeAsync(REFETCH_GAP_MS - 1000));
    expect(api.reads()).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(api.reads()).toBe(3);
  });

  it('a new notification alone reads the figures again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = open();
    await screen.findByTestId('dashboard');
    await act(() => vi.advanceTimersByTimeAsync(REFETCH_GAP_MS));
    act(() => announceNewNotification());
    await waitFor(() => expect(api.reads()).toBe(2));
  });

  it('without a dashboard permission: says so, and asks the server for nothing', async () => {
    const api = open(full(), { role: 'CASHIER' });
    // The shared no-access wording of every screen (not Roman Urdu).
    expect(await screen.findByText("You don't have access to the Dashboard")).toBeInTheDocument();
    expect(screen.getByText(/An Owner can give it to you in Users → Roles & permissions\./)).toBeInTheDocument();
    expect(screen.queryByText(/ijazat/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect([api.reads(), api.alerts()]).toEqual([0, 0]);
  });

  it('a failed first read offers to try again', async () => {
    stubApi({ 'GET /api/dashboard': () => json({ error: 'X' }, 500) });
    renderWithAuth(<DashboardPage />, { role: 'OWNER', route: '/dashboard' });
    expect(await screen.findByText('Dashboard nahi khul saka')).toBeInTheDocument();
  });
});

describe('DASH-1 words and axis', () => {
  it('writes dates, times of day and changes as the design does', () => {
    expect(longDay('2026-12-24')).toBe('Jumeraat, 24 Dec 2026');
    expect(spokenTime('2026-12-24T06:40:00.000Z')).toBe('subah 11:40');
    expect(spokenTime('2026-12-24T15:45:00.000Z')).toBe('raat 8:45');
    expect(changeWords(null)).toBeNull();
    expect(changeWords('-3.0')).toEqual({ text: '3.0% kam', direction: 'down' });
  });

  it('keeps the axis at whole steps from 0', () => {
    expect(ticks(0, 'thousand')[0]).toBe(0);
    expect(ticks(52, 'thousand')).toEqual([0, 20, 40, 60]);
    expect(ticks(3.05, 'lakh')).toEqual([0, 1, 2, 3, 4]);
  });
});
