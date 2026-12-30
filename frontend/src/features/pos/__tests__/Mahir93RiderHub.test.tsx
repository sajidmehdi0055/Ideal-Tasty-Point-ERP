import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { dispatchLiveData } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { defaultPermissions } from '../../../test/permissions';
import { apiError, json, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { averageRound, ridersNow, tripsOf } from '../rider-hub/hub-math';
import { waitingTone } from '../rider-hub/NowTab';
import { RiderHubPage } from '../rider-hub/RiderHubPage';
import { DAYS, dispatcher, hop, NOW, performance, returned, riderOf, riderRows, t, WAITING } from './mahir93-fixtures';

/* Mahir 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md): the rider hub, four tabs of existing data. */

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(NOW));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const routes = (more: Record<string, RouteHandler> = {}): Record<string, RouteHandler> => ({
  'GET /api/pos/dispatcher': () => json(dispatcher()),
  'GET /api/pos/riders': () => json(riderRows()),
  'GET /api/pos/orders/handover-candidates': () => json(WAITING),
  'GET /api/pos/days': () => json(DAYS),
  'GET /api/pos/rider-hub/performance': () => json(performance()),
  'GET /api/pos/rider-hub/returned': () => json(returned()),
  ...more,
});
const open = (search = '', more?: Record<string, RouteHandler>, options: Parameters<typeof renderWithAuth>[1] = { role: 'CASHIER' }) => {
  const stub = stubApi(routes(more));
  return { stub, ...renderWithAuth(<RiderHubPage />, { route: `/pos/rider-hub${search}`, ...options }) };
};
const table = (name: string) => screen.findByRole('table', { name });
const rowsOf = (element: HTMLElement) => [...element.querySelectorAll('tbody tr')].map(row => [...row.children].map(cell => cell.textContent));
const AT = { offsetMs: 0, now: Date.parse(NOW) };

describe('who sees it (AC-1)', () => {
  it('the menu entry follows Riders for Cashier, Manager and Owner; never STATION, Kitchen or without pos.rider.view', () => {
    const items = (role: Parameters<typeof defaultPermissions>[0], permissions = defaultPermissions(role)) =>
      navSectionsFor(permissions, role).flatMap(section => section.items).map(item => item.to);
    for (const role of ['CASHIER', 'MANAGER', 'OWNER'] as const) expect(items(role)[items(role).indexOf('/pos/riders') + 1]).toBe('/pos/rider-hub');
    for (const role of ['STATION', 'KITCHEN'] as const) expect(items(role, [...defaultPermissions(role), 'pos.rider.view'])).not.toContain('/pos/rider-hub');
    expect(items('CASHIER', defaultPermissions('CASHIER').filter(code => code !== 'pos.rider.view'))).not.toContain('/pos/rider-hub');
    expect(getBreadcrumb('/pos/rider-hub')).toEqual({ title: 'Rider hub', crumbs: ['Delivery', 'Rider hub'] });
  });

  it('is a lazy chunk with its route', () => {
    const src = resolve(__dirname, '../../..');
    expect(readFileSync(resolve(src, 'app/routes.ts'), 'utf8')).toContain("posRiderHub: () => import('../features/pos/rider-hub')");
    expect(readFileSync(resolve(src, 'App.tsx'), 'utf8')).toContain('path="/pos/rider-hub"');
  });

  it('without pos.rider.view: no access and no request', () => {
    const { stub } = open('', {}, { permissions: ['pos.order.view'] });
    expect(screen.getByText("You don't have access to Rider hub")).toBeInTheDocument();
    expect(stub.fetchMock).not.toHaveBeenCalled();
  });
});

describe('Abhi', () => {
  it('shows the board: tiles, riders late first, the waiting orders longest first; no money, no customer', async () => {
    const { container, stub } = open();
    expect(rowsOf(await table('Riders'))).toEqual([
      ['Rider 1', 'Dair, 12 min7:05 PM se bahar', '2', '11', '44 min', 'Call'],
      ['Rider 2', 'Bahar7:31 PM se', '1', '9', '38 min', 'Call'],
      ['Rider 3', 'Bahar7:40 PM se', '3', '8', '41 min', 'Call'],
      ['Rider 4', 'Dukaan par18 min se', '0', '6', '45 min', 'Call'],
      ['Rider 5', 'Dukaan par4 min se', '0', '3', '40 min', 'Call'],
    ]);
    expect(rowsOf(await table('Rider ke intezar mein'))).toEqual([['1048', 'Area 1', '14 min'], ['1050', 'Area 3', '8 min'], ['1051', 'Area 1', '3 min'], ['1053', 'Area 2', '1 min']]);
    const tile = (name: string) => screen.getByTestId(`tile-${name}`).querySelector('dd')!.textContent;
    expect(['Bahar', 'Dukaan par', 'Rider ke intezar mein', 'Aaj pohnche', 'Ausat chakkar'].map(tile)).toEqual(['3', '2', '4', '37', '42 min']);
    expect(screen.getByRole('link', { name: 'Call: Rider 1' })).toHaveAttribute('href', 'tel:03000000021');
    for (const secret of ['Rs', '1,234', '4,821', '1234', 'Sara', '7654321', 'House 9']) expect(container.textContent).not.toContain(secret);
    expect(stub.fetchMock.mock.calls.every(([, init]) => ((init as RequestInit | undefined)?.method ?? 'GET') === 'GET')).toBe(true);
  });

  it('a rider with no hand-over today is never called on duty; an order carried from yesterday still shows, not in "Aaj pohnche"', async () => {
    const carried = hop('s-old', 990, 'Area 1', t(23, 10, 23), null, { carried: true, delivered_at: t(23, 40, 23) });
    open('', { 'GET /api/pos/dispatcher': () => json(dispatcher([riderOf(1, 'LATE', null, [carried])])), 'GET /api/pos/riders': () => json(riderRows(2)) });
    const rows = rowsOf(await table('Riders'));
    expect(rows[0]).toEqual(['Rider 1', 'Dair, 1205 min23 Dec, 11:10 PM se bahar', '1', '0', '—', 'Call']);
    expect(rows[1]).toEqual(['Rider 2', 'Aaj koi chakkar nahi', '0', '0', '—', 'Call']);
    expect(screen.getByTestId('tile-Dukaan par')).toHaveTextContent('0');
  });

  it('a live rider or order row reads the lists again without a loading flash', async () => {
    const { stub } = open();
    await table('Riders');
    for (const type of ['POS_RIDER', 'POS_ORDER']) {
      const before = stub.calls('GET', '/api/pos/dispatcher').length;
      act(() => dispatchLiveData({ type, id: 'x', version: '9', op: 'UPSERT', fields: {} }));
      expect(screen.getByRole('table', { name: 'Riders' })).toBeInTheDocument();
      await waitFor(() => expect(stub.calls('GET', '/api/pos/dispatcher')).toHaveLength(before + 1), { timeout: 2000 });
    }
  });

  it('without the hand-over right the waiting list is not asked for, and it says why', async () => {
    const { stub } = open('', {}, { role: 'CASHIER', permissions: ['pos.order.view', 'pos.rider.view'] });
    await table('Riders');
    expect(screen.getByText(/ijazat walon ko dikhti hai/)).toBeInTheDocument();
    expect(screen.getByTestId('tile-Rider ke intezar mein')).toHaveTextContent('—');
    expect(stub.calls('GET', '/api/pos/orders/handover-candidates')).toHaveLength(0);
  });

  it('no open day: the day shown is named; an error can be tried again', async () => {
    let fail = true;
    open('', { 'GET /api/pos/dispatcher': () => (fail ? apiError(500, 'INTERNAL_ERROR') : json(dispatcher(undefined, { day_open: false }))) });
    await screen.findByText('Rider hub nahi khul saka');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText(/Din khula nahi\. Yeh Thu 24 Dec 2026 ka hisaab hai\./)).toBeInTheDocument();
  });
});

describe('Chakkar (AC-4)', () => {
  it('one row per slip, newest first: a slip of two orders is one row, "bahar hai" until all are back', async () => {
    const { stub } = open('?tab=chakkar');
    const rows = rowsOf(await table('Chakkar'));
    expect(rows.filter(row => row[0] === 'Rider 1').slice(0, 3)).toEqual([
      ['Rider 1', '7:05 PM', 'bahar hai', '1039, 1041', 'Area 1, Area 2', 'Dair, 12 min'],
      ['Rider 1', '5:50 PM', '6:34 PM', '1022, 1024', 'Area 1', '44 min'],
      ['Rider 1', '4:30 PM', '5:21 PM', '1008', 'Area 4', '51 min, dair se'],
    ]);
    expect(rows[0]).toEqual(['Rider 3', '7:40 PM', 'bahar hai', '1044, 1046, 1047', 'Area 2, Area 5', 'Bahar']);
    expect(stub.calls('GET', '/api/pos/dispatcher')[0]!.url.searchParams.get('day_id')).toBe('d24');
    await userEvent.selectOptions(screen.getByLabelText('Din'), 'Wed 23 Dec 2026');
    await waitFor(() => expect(stub.calls('GET', '/api/pos/dispatcher').at(-1)!.url.searchParams.get('day_id')).toBe('d23'));
  });

  it('no day yet, and a day without a trip', async () => {
    const { unmount } = open('?tab=chakkar', { 'GET /api/pos/days': () => json([]) });
    expect(await screen.findByText('Koi din nahi')).toBeInTheDocument();
    unmount();
    open('?tab=chakkar', { 'GET /api/pos/dispatcher': () => json(dispatcher([])) });
    expect(await screen.findByText('Koi chakkar nahi')).toBeInTheDocument();
  });
});

describe('the trip rules (R-3, R-5, R-7)', () => {
  const trips = (orders: ReturnType<typeof hop>[]) => tripsOf(dispatcher([riderOf(1, 'OUT', null, orders)]), AT);
  it('partly received stays out; back is the latest return; the length is rounded down; one late order makes the trip late', () => {
    expect(trips([hop('s', 1, 'A', t(19, 30), t(19, 50)), hop('s', 2, 'A', t(19, 30), null)])).toMatchObject([{ out: true, backAt: null, minutes: null, late: 0, orders: [1, 2] }]);
    const back = new Date(Date.parse(t(18, 50)) + 59_000).toISOString();
    expect(trips([hop('s', 1, 'A', t(18, 0), t(18, 20)), hop('s', 2, 'B', t(18, 0), back)])).toMatchObject([{ out: false, backAt: back, minutes: 50, late: 5, areas: ['A', 'B'] }]);
  });
  it('a slip with nothing received has no return; a slip carried from an earlier day is not a trip of this day', () => {
    expect(trips([hop('s', 1, 'A', t(18, 0), null, { status: 'CANCELLED', late: false, late_minutes: null })])).toMatchObject([{ out: false, backAt: null, minutes: null, late: 0 }]);
    expect(trips([hop('s', 1, 'A', t(23, 0, 23), null, { carried: true })])).toEqual([]);
  });
  it('late starts when the due time passes, also between two reads', () => {
    const data = dispatcher([riderOf(1, 'OUT', null, [hop('s', 1, 'A', t(19, 31), null)])]);
    expect(ridersNow(data, [], AT)[0]).toMatchObject({ state: 'OUT', late: 0 });
    expect(ridersNow(data, [], { offsetMs: 0, now: Date.parse(t(20, 19)) })[0]).toMatchObject({ state: 'LATE', late: 3 });
  });
  it('pohnche: received, or out and marked Delivered; cancelled and written off are not', () => {
    const orders = [hop('s', 1, 'A', t(18, 0), t(18, 30)), hop('s', 2, 'A', t(18, 0), null, { delivered_at: t(18, 20) }), hop('s', 3, 'A', t(18, 0), null),
      hop('s', 4, 'A', t(18, 0), null, { status: 'CANCELLED', delivered_at: t(18, 20) }), hop('s', 5, 'A', t(18, 0), null, { status: 'WRITTEN_OFF' })];
    const data = dispatcher([riderOf(1, 'LATE', 30, orders)]);
    expect(ridersNow(data, [], AT)[0]).toMatchObject({ out: 2, delivered: 2 });
    expect(averageRound(data)).toBe(30);
    expect(averageRound(dispatcher([]))).toBeNull();
  });
  it('waiting: over 10 minutes red, over 5 amber', () => {
    expect([11, 10, 6, 5, 0].map(waitingTone)).toEqual(['danger', 'warning', 'warning', 'neutral', 'neutral']);
  });
});

describe('Wapas aaye orders', () => {
  it('lists the orders cancelled on the way, of this week by default, and says what they are', async () => {
    const { stub } = open('?tab=wapas');
    expect(rowsOf(await table('Wapas aaye orders'))[0]).toEqual(['1031', 'Rider 1', 'Area 1', '24 Dec, 6:10 PM', '24 Dec, 6:52 PM', 'Customer ne lene se mana kiya', 'Manager 1']);
    expect(screen.getByText(/rider ke saath jane ke baad cancel hue/)).toBeInTheDocument();
    expect(Object.fromEntries(stub.calls('GET', '/api/pos/rider-hub/returned')[0]!.url.searchParams)).toEqual({ from: '2026-12-21', to: '2026-12-24' });
    expect(screen.queryByTestId('truncated')).not.toBeInTheDocument();
  });
  it('says when the list is cut, and when it is empty', async () => {
    const { unmount } = open('?tab=wapas', { 'GET /api/pos/rider-hub/returned': () => json({ ...returned(), truncated: true }) });
    expect(await screen.findByTestId('truncated')).toHaveTextContent('chhoti muddat');
    unmount();
    open('?tab=wapas', { 'GET /api/pos/rider-hub/returned': () => json({ ...returned(), items: [] }) });
    expect(await screen.findByText('Koi order wapas nahi aaya')).toBeInTheDocument();
  });
});

describe('Karkardagi', () => {
  it('shows the board; a rider opens his trips of today; Back closes them', async () => {
    const { router } = open('?tab=karkardagi');
    expect(rowsOf(await table('Karkardagi'))).toEqual([
      ['Rider 2', '64', '55', '9', '85.9%', '0', '37 min'], ['Rider 5', '31', '26', '5', '83.9%', '1', '39 min'], ['Rider 3', '58', '44', '14', '75.9%', '0', '42 min'],
      ['Rider 4', '47', '33', '14', '70.2%', '2', '45 min'], ['Rider 1', '71', '45', '26', '63.4%', '1', '48 min'],
    ]);
    await userEvent.click(screen.getByRole('link', { name: 'Rider 1' }));
    expect(await screen.findByRole('heading', { name: 'Rider 1 ke chakkar, aaj' })).toBeInTheDocument();
    expect(rowsOf(await table('Rider ke chakkar'))[0]).toEqual(['7:05 PM', 'bahar hai', '1039, 1041', 'Area 1, Area 2', 'Dair, 12 min']);
    expect(router.state.location.search).toBe('?tab=karkardagi&rider=r1');
    await act(() => router.navigate(-1));
    expect(screen.queryByRole('table', { name: 'Rider ke chakkar' })).not.toBeInTheDocument();
  });

  it('none settled is "—", a switched-off rider is marked', async () => {
    const [first] = performance().riders;
    open('?tab=karkardagi', { 'GET /api/pos/rider-hub/performance': () => json({ ...performance(), riders: [{ ...first!, active: false, settled: 0, on_time: 0, late: 0, on_time_percent: null, returned: 1, avg_round_trip_minutes: null }] }) });
    expect(rowsOf(await table('Karkardagi'))).toEqual([['Rider 2 (band)', '0', '0', '0', '—', '1', '—']]);
  });

  it('a chosen period up to 92 days; longer is refused here without a request; the CSV has the same days', async () => {
    const { stub } = open('?tab=karkardagi', { 'GET /api/pos/rider-hub/performance.csv': () => new Response('\ufeffrider\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await table('Karkardagi');
    expect(within(screen.getByLabelText('Muddat')).getAllByRole('option').map(option => option.textContent)).toEqual(expect.arrayContaining(['Aaj', 'Yeh hafta', 'Yeh mahina']));
    await userEvent.click(screen.getByRole('button', { name: 'CSV' }));
    await waitFor(() => expect(Object.fromEntries(stub.calls('GET', '/api/pos/rider-hub/performance.csv')[0]!.url.searchParams)).toEqual({ from: '2026-12-21', to: '2026-12-24' }));
    await userEvent.selectOptions(screen.getByLabelText('Muddat'), 'Khud chunein');
    const from = screen.getByLabelText('Din se');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-09-24');
    await waitFor(() => expect(stub.calls('GET', '/api/pos/rider-hub/performance').at(-1)!.url.searchParams.get('from')).toBe('2026-09-24')); // 92 days
    const asked = stub.calls('GET', '/api/pos/rider-hub/performance').length;
    await userEvent.clear(from);
    await userEvent.type(from, '2026-09-23');
    expect(screen.getByRole('alert')).toHaveTextContent('Zyada se zyada 92 din.');
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
    expect(stub.calls('GET', '/api/pos/rider-hub/performance')).toHaveLength(asked);
  });
});

describe('the tabs (AC-7)', () => {
  it('are in the URL and work with the arrows, Enter and Back; an unknown tab is Abhi', async () => {
    const { router } = open('?tab=nope');
    const tab = (name: string) => screen.getByRole('tab', { name });
    expect(tab('Abhi')).toHaveAttribute('aria-selected', 'true');
    await table('Riders');
    act(() => tab('Abhi').focus());
    await userEvent.keyboard('{ArrowRight}{ArrowRight}{Enter}');
    expect(tab('Wapas aaye orders')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Wapas aaye orders')).toHaveFocus();
    expect(router.state.location.search).toBe('?tab=wapas');
    await table('Wapas aaye orders');
    await userEvent.keyboard('{End}{Enter}');
    await table('Karkardagi');
    await act(() => router.navigate(-1));
    expect(tab('Wapas aaye orders')).toHaveAttribute('aria-selected', 'true');
  });
});
