import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { ApiError } from '../../../lib/api-client';
import type { Role } from '../../../lib/auth-types';
import { dispatchLiveData, LIVE_REFETCH_DEBOUNCE_MS } from '../../../lib/live';
import { CASHIER_CODES, defaultPermissions, PERMISSION_CATALOG } from '../../../test/permissions';
import { fakeUser, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { rangeOf, tablesText, timeRange, dayLabel } from '../bookings/labels';
import { BookingFormPage, BookingsPage, FloorPage } from '../bookings';
import { REFRESH_MS } from '../bookings/use-fresh-read';
import { describePosError } from '../messages';
import { PosPage } from '../order/PosPage';
import { PosTablesPage } from '../setup/PlacesPages';
import type { PosStart } from '../types';
import { ALL_POS } from './fixtures';
import { BOOKED, booking, BOOKINGS, detail, FREE_TABLES, floor, HALLS, NOW, SUMMARY, TABLES, WAITER_ROWS } from './mahir92-fixtures';
import { posError, posJson, stubPosApi } from './pos-fake-api';
import { createdOrder } from './pos2-fixtures';
import { json, payRoutes, payStart } from './pos3-fixtures';

/*
 * Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 8, 9): halls and tables of POS setup, Hall abhi,
 * Bookings, the booking form and the Counter opened with a table. Only fetch is stubbed.
 */
const plain = (body: unknown, status = 200) => posJson(body, { status, menuVersion: null });

function bookingRoutes(routes: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/pos/floor': () => plain(floor()),
    'GET /api/pos/bookings': () => plain(BOOKINGS),
    'GET /api/pos/bookings/summary': () => plain(SUMMARY),
    'GET /api/pos/bookings/free-tables': () => plain({ tables: FREE_TABLES }),
    'GET /api/pos/bookings/b8': () => plain(detail(BOOKED)),
    'GET /api/pos/customers/lookup': () => plain({ items: [] }),
    ...routes,
  };
}
const show = (page: React.ReactNode, route: string, role: Role = 'CASHIER') => renderWithAuth(page, { role, route });
const withoutCode = (...codes: string[]) => CASHIER_CODES.filter(code => !codes.includes(code));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  stubMatchMedia({ wide: true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Mahir 9.2: permissions, menu and routes (AC-1)', () => {
  const pos = (role: Role) => navSectionsFor(defaultPermissions(role), role).find(section => section.label === 'POS')?.items.map(item => item.label) ?? [];

  it('Cashier, Manager and Owner see Hall status and Bookings after the Counter; STATION and Kitchen never', () => {
    for (const role of ['OWNER', 'MANAGER', 'CASHIER'] as const) expect(pos(role).slice(0, 3)).toEqual(['Counter', 'Hall status', 'Bookings']);
    for (const role of ['STATION', 'KITCHEN'] as const) {
      const items = navSectionsFor([...defaultPermissions(role), 'booking.view', 'booking.manage'], role).flatMap(section => section.items.map(item => item.to));
      expect(items).not.toContain('/pos/floor');
      expect(items).not.toContain('/pos/bookings');
    }
    expect(PERMISSION_CATALOG.filter(entry => entry.group === 'Tables and bookings').map(entry => [entry.code, entry.owner_only, entry.requires])).toEqual([
      ['booking.view', false, ['pos.order.view']],
      ['booking.manage', false, ['booking.view']],
    ]);
  });

  it('breadcrumbs', () => {
    expect(getBreadcrumb('/pos/floor').crumbs).toEqual(['POS', 'Hall status']);
    expect(getBreadcrumb('/pos/bookings').crumbs).toEqual(['POS', 'Bookings']);
    expect(getBreadcrumb('/pos/bookings/new').title).toBe('New booking');
    expect(getBreadcrumb('/pos/bookings/b1').title).toBe('Edit booking');
  });

  it('without the code no screen opens and nothing is read', () => {
    const api = stubApi({});
    renderWithAuth(<FloorPage />, { role: 'CASHIER', permissions: withoutCode('booking.view', 'booking.manage') });
    expect(screen.getByText("You don't have access to Hall status")).toBeInTheDocument();
    renderWithAuth(<BookingsPage />, { role: 'CASHIER', permissions: withoutCode('booking.view', 'booking.manage') });
    expect(screen.getByText("You don't have access to Bookings")).toBeInTheDocument();
    renderWithAuth(<BookingFormPage />, { role: 'CASHIER', permissions: withoutCode('booking.manage') });
    expect(screen.getByText("You don't have access to New booking")).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('labels and messages', () => {
    expect(dayLabel('2026-12-24')).toBe('Jumerat 24 Dec');
    expect(timeRange('2026-12-24T15:00:00Z', '2026-12-24T16:30:00Z')).toBe('8:00 – 9:30 PM');
    expect(timeRange('2026-12-24T18:00:00Z', '2026-12-24T21:00:00Z')).toBe('11:00 PM – 2:00 AM');
    expect(tablesText([{ name: 'Table 41' }, { name: 'Table 42' }])).toBe('Table 41, 42');
    expect(tablesText([{ name: 'Table 5' }, { name: 'Lawn 2' }])).toBe('Table 5, Lawn 2');
    expect(tablesText([])).toBe('—');
    expect(rangeOf('WEEK', '2026-12-28')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    expect(rangeOf('MONTH', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    const text = (code: string, details = {}) => describePosError(new ApiError(409, code, 'x', undefined, details));
    expect(text('BOOKING_TABLE_TAKEN', { tables: [{ id: 't20', name: 'Table 20' }] })).toBe('Table 20 us waqt kisi aur booking ke paas hai; doosri table chunein. (409 · BOOKING_TABLE_TAKEN)');
    expect(text('DUPLICATE_TABLE_NAME', { names: ['Table 17', 'Table 18'] })).toContain('Table 17, Table 18');
    expect(text('DUPLICATE_TABLE_NAME', { existing_id: 't1' })).toContain('A table with this name already exists');
  });
});

describe('Mahir 9.2: Hall status', () => {
  it('shows the counts and every state as text, and filters by hall', async () => {
    stubApi(bookingRoutes());
    const user = userEvent.setup();
    show(<FloorPage />, '/pos/floor');
    expect(await screen.findByText('53 / 60')).toBeInTheDocument();
    expect(screen.getByTestId('floor-t18')).toHaveTextContent('Table 186 log · 25 minOrder chal raha hai');
    expect(screen.getByTestId('floor-t3')).toHaveTextContent('Table 312 minOrder');
    expect(screen.getByTestId('floor-t20')).toHaveTextContent('8 kursiyanBooking 8:00 PM');
    expect(screen.getByTestId('floor-t24')).toHaveTextContent('Mehman baithay hain');
    // F-2: the next booking of a table with a running order.
    expect(screen.getByTestId('floor-t19')).toHaveTextContent('Order chal raha haiBooking 10:00 PM');
    await user.click(screen.getByRole('button', { name: 'Family' }));
    expect(screen.queryByTestId('floor-t3')).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^floor-t/)).toHaveLength(16);
  });

  it('a free table opens the Counter with it; a table with an order shows the order', async () => {
    stubApi(bookingRoutes());
    const user = userEvent.setup();
    const { router } = show(<FloorPage />, '/pos/floor');
    await user.click(await screen.findByTestId('floor-t18'));
    const panel = screen.getByRole('region', { name: 'Chuni hui table' });
    expect(panel).toHaveTextContent('Order #1018');
    expect(panel).toHaveTextContent('6 log · 25 min');
    expect(within(panel).getByRole('link', { name: 'Counter par dekhein' })).toHaveAttribute('href', '/pos');
    await user.click(screen.getByTestId('floor-t17'));
    expect(router.state.location.pathname).toBe('/pos');
    expect(router.state.location.search).toBe('');
    expect(router.state.location.state).toEqual({ dineIn: { tableId: 't17' } });
  });

  it('F-1: a held table warns with time and name; the walk-in goes on', async () => {
    stubApi(bookingRoutes());
    const user = userEvent.setup();
    const { router } = show(<FloorPage />, '/pos/floor');
    await user.click(await screen.findByTestId('floor-t20'));
    const panel = screen.getByRole('region', { name: 'Chuni hui table' });
    expect(panel).toHaveTextContent('Aaj 8:00 PM · 7 log');
    expect(panel).toHaveTextContent('Customer H · 0300-0000008');
    expect(panel).toHaveTextContent('Birthday, kursi bachay ke liye');
    expect(panel).toHaveTextContent('Table 20 8:00 PM ki booking (Customer H) ke liye roki hai.');
    // B-5: a no-show only from the start on.
    expect(within(panel).getByRole('button', { name: 'Nahi aaye' })).toBeDisabled();
    await user.click(within(panel).getByRole('button', { name: 'Phir bhi order kholein' }));
    expect(router.state.location.state).toEqual({ dineIn: { tableId: 't20' } });
  });

  it('B-8: seating saves the step, then opens the Counter with table, covers and the note', async () => {
    const api = stubApi(bookingRoutes({ 'POST /api/pos/bookings/b8/steps': () => plain(detail({ ...BOOKED, state: 'SEATED', status: 'SEATED', version: 2 })) }));
    const user = userEvent.setup();
    const { router } = show(<FloorPage />, '/pos/floor');
    await user.click(await screen.findByTestId('floor-t20'));
    await user.click(screen.getByRole('button', { name: 'Mehman aa gaye, bithayein' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pos'));
    expect(api.calls('POST', '/api/pos/bookings/b8/steps').map(call => call.body)).toEqual([{ expected_version: 1, status: 'SEATED' }]);
    expect(router.state.location.state).toEqual({
      dineIn: { tableId: 't20', guests: 7, note: 'Booking 8:00 PM · Customer H, 7 log · Birthday, kursi bachay ke liye' },
    });
    expect(router.state.location.search).toBe('');
  });

  it('without pos.order.create the seating is saved and the Counter is not opened', async () => {
    const api = stubApi(bookingRoutes({ 'POST /api/pos/bookings/b8/steps': () => plain(detail({ ...BOOKED, state: 'SEATED', status: 'SEATED', version: 2 })) }));
    const user = userEvent.setup();
    const { router } = renderWithAuth(<FloorPage />, { role: 'CASHIER', permissions: withoutCode('pos.order.create'), route: '/pos/floor' });
    await user.click(await screen.findByTestId('floor-t20'));
    expect(screen.queryByRole('button', { name: 'Phir bhi order kholein' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mehman aa gaye, bithayein' }));
    expect(await screen.findByText('Customer H: mehman bitha diye')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/bookings/b8/steps')).toHaveLength(1);
    expect(router.state.location.pathname).toBe('/pos/floor');
    // A free table only opens its panel.
    await user.click(screen.getByTestId('floor-t17'));
    expect(router.state.location.pathname).toBe('/pos/floor');
  });

  it('booking.view alone reads: no step and no new booking', async () => {
    stubApi(bookingRoutes());
    const user = userEvent.setup();
    renderWithAuth(<FloorPage />, { role: 'CASHIER', permissions: withoutCode('booking.manage'), route: '/pos/floor' });
    await user.click(await screen.findByTestId('floor-t20'));
    expect(screen.queryByRole('button', { name: 'Mehman aa gaye, bithayein' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '+ Booking' })).not.toBeInTheDocument();
  });

  it('B-7: a running order asks first, then sends allow_busy', async () => {
    let calls = 0;
    const api = stubApi(
      bookingRoutes({
        'POST /api/pos/bookings/b8/steps': () => {
          calls += 1;
          return calls === 1 ? posError(409, 'BOOKING_TABLE_BUSY', { tables: [{ id: 't20', name: 'Table 20' }] }) : plain(detail({ ...BOOKED, state: 'SEATED', status: 'SEATED' }));
        },
      }),
    );
    const user = userEvent.setup();
    const { router } = show(<FloorPage />, '/pos/floor');
    await user.click(await screen.findByTestId('floor-t20'));
    await user.click(screen.getByRole('button', { name: 'Mehman aa gaye, bithayein' }));
    await user.click(await screen.findByRole('button', { name: 'Phir bhi bithayein' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pos'));
    expect(api.calls('POST', '/api/pos/bookings/b8/steps').at(-1)!.body).toEqual({ expected_version: 1, status: 'SEATED', allow_busy: true });
  });

  it('error with retry, empty state; a failed refresh keeps the tables and says so', async () => {
    let answer: () => Response = () => posError(500, 'INTERNAL_ERROR');
    const api = stubApi(bookingRoutes({ 'GET /api/pos/floor': () => answer() }));
    const user = userEvent.setup();
    show(<FloorPage />, '/pos/floor', 'OWNER');
    expect(await screen.findByText('Hall nahi khul saka')).toBeInTheDocument();
    answer = () => plain(floor({ tables: [], halls: [] }));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Koi table nahi')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Halls aur tables' })).toHaveAttribute('href', '/pos-setup/tables');
    answer = () => plain(floor());
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(await screen.findByTestId('floor-t17')).toBeInTheDocument();
    answer = () => posError(500, 'INTERNAL_ERROR');
    act(() => void window.dispatchEvent(new Event('focus')));
    expect(await screen.findByText(/Taaza nahi ho saka/)).toBeInTheDocument();
    expect(screen.getByTestId('floor-t17')).toBeInTheDocument();
    expect(api.calls('GET', '/api/pos/floor')).toHaveLength(4);
  });

  it('reads again every 30 seconds while visible and shortly after an order row', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date(NOW) });
    const api = stubApi(bookingRoutes());
    const reads = () => api.calls('GET', '/api/pos/floor').length;
    show(<FloorPage />, '/pos/floor');
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads()).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS));
    expect(reads()).toBe(2);
    act(() => {
      for (const version of ['1', '2', '3']) dispatchLiveData({ type: 'POS_ORDER', id: 'o1', version, op: 'UPSERT', fields: {} });
    });
    await act(() => vi.advanceTimersByTimeAsync(LIVE_REFETCH_DEBOUNCE_MS));
    expect(reads()).toBe(3);
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(() => vi.advanceTimersByTimeAsync(REFRESH_MS * 2));
    expect(reads()).toBe(3);
    visible.mockRestore();
  });
});

describe('Mahir 9.2: Bookings', () => {
  const row = (id: string) => screen.findByTestId(`booking-${id}`);

  it('the day list as on the board: times, tables, kinds, states and the next step of each', async () => {
    const api = stubApi(bookingRoutes());
    show(<BookingsPage />, '/pos/bookings');
    expect(await screen.findByRole('heading', { name: 'Bookings · Jumerat 24 Dec' })).toBeInTheDocument();
    expect(await row('b9')).toHaveTextContent('1:00 – 2:30 PMCustomer J0300-0000009Table 54AamHo gayi');
    expect(await row('b10')).toHaveTextContent('Table 41, 428EventNahi aaye');
    expect(within(await row('b10')).queryByRole('button', { name: /Aa gaye/ })).not.toBeInTheDocument(); // its time is over
    expect(within(await row('b11')).getByRole('button', { name: 'Order: Customer L' })).toBeInTheDocument();
    expect(within(await row('b8')).getByRole('button', { name: 'Aa gaye: Customer H' })).toBeInTheDocument();
    expect(within(await row('b13')).getByRole('button', { name: 'Table chunein: Customer N' })).toBeInTheDocument();
    const tiles = screen.getByLabelText('Bookings', { selector: 'dl' });
    expect(tiles).toHaveTextContent('Mehman aaj31Bookings6Agli aamad8:00 PMNahi aaye / mansookh1');
    expect(Object.fromEntries(api.calls('GET', '/api/pos/bookings/summary')[0]!.url.searchParams)).toEqual({ from: '2026-12-24', to: '2026-12-24' });
  });

  it('a lapsed booking still offers "Aa gaye"; a taken table lets another one be given in the same step', async () => {
    const late = booking('b8', 'H', '19:00', 'LAPSED', { tables: BOOKED.tables, guests: 7 });
    let calls = 0;
    const api = stubApi(
      bookingRoutes({
        'GET /api/pos/bookings': () => plain([late]),
        'POST /api/pos/bookings/b8/steps': () => {
          calls += 1;
          return calls === 1 ? posError(409, 'BOOKING_TABLE_TAKEN', { tables: [{ id: 't20', name: 'Table 20' }] }) : plain(detail({ ...late, state: 'SEATED', status: 'SEATED', tables: [{ id: 't17', name: 'Table 17', seats: 4 }] }));
        },
      }),
    );
    const user = userEvent.setup();
    const { router } = show(<BookingsPage />, '/pos/bookings');
    await user.click(within(await row('b8')).getByRole('button', { name: 'Aa gaye: Customer H' }));
    const dialog = await screen.findByRole('dialog', { name: 'Table chunein' });
    expect(dialog).toHaveTextContent('Table 20 us waqt kisi aur booking ke paas hai');
    await user.click(await within(dialog).findByRole('button', { name: /^Table 20/ }));
    await user.click(within(dialog).getByRole('button', { name: /^Table 17/ }));
    expect(dialog).toHaveTextContent('Kursiyan 4, mehman 7: kam hain.');
    await user.click(within(dialog).getByRole('button', { name: 'Bithayein' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pos'));
    expect(api.calls('POST', '/api/pos/bookings/b8/steps').at(-1)!.body).toEqual({ expected_version: 1, status: 'SEATED', table_ids: ['t17'] });
  });

  it('a waiting booking gets its table with the step BOOKED', async () => {
    const waiting = BOOKINGS[5]!;
    const api = stubApi(bookingRoutes({ 'POST /api/pos/bookings/b13/steps': () => plain(detail({ ...waiting, state: 'BOOKED', status: 'BOOKED' })) }));
    const user = userEvent.setup();
    show(<BookingsPage />, '/pos/bookings');
    await user.click(await screen.findByRole('button', { name: 'Table chunein: Customer N' }));
    const dialog = screen.getByRole('dialog', { name: 'Table chunein' });
    expect(await within(dialog).findByRole('button', { name: /^Table 21/ })).toBeDisabled(); // booked
    await user.click(within(dialog).getByRole('button', { name: /^Table 18/ })); // an order is running: may be chosen
    expect(dialog).toHaveTextContent('Table 18 par abhi order chal raha hai.');
    await user.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByText('Customer N: booking pakki ho gayi')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/bookings/b13/steps')[0]!.body).toEqual({ expected_version: 1, status: 'BOOKED', table_ids: ['t18'] });
    const asked = api.calls('GET', '/api/pos/bookings/free-tables')[0]!.url.searchParams;
    expect(Object.fromEntries(asked)).toEqual({ date: '2026-12-24', time: '21:00', stay_minutes: '90', booking_id: 'b13' });
  });

  it('cancelling needs a note; the window shows the request and the history', async () => {
    const api = stubApi(bookingRoutes({ 'POST /api/pos/bookings/b8/steps': () => plain(detail({ ...BOOKED, state: 'CANCELLED', status: 'CANCELLED' })) }));
    const user = userEvent.setup();
    show(<BookingsPage />, '/pos/bookings');
    await user.click(within(await row('b8')).getByRole('button', { name: 'Customer H' }));
    const window = screen.getByRole('dialog', { name: 'Customer H' });
    expect(window).toHaveTextContent('Birthday, kursi bachay ke liye');
    expect(await within(window).findByText('Ek mehman barha')).toBeInTheDocument();
    expect(window).toHaveTextContent('Badli · Manager 1');
    await user.click(within(window).getByRole('button', { name: 'Mansookh' }));
    const ask = screen.getByRole('dialog', { name: 'Booking mansookh karein?' });
    await user.click(within(ask).getByRole('button', { name: 'Mansookh karein' }));
    expect(within(ask).getByRole('alert')).toHaveTextContent('Wajah likhein.');
    expect(api.calls('POST', '/api/pos/bookings/b8/steps')).toHaveLength(0);
    await user.type(within(ask).getByLabelText(/^Wajah/), 'Mehman ne mana kiya');
    await user.click(within(ask).getByRole('button', { name: 'Mansookh karein' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/bookings/b8/steps')[0]!.body).toEqual({ expected_version: 1, status: 'CANCELLED', note: 'Mehman ne mana kiya' }));
  });

  it('AC-10: changed by someone else — says so and reads again', async () => {
    const api = stubApi(bookingRoutes({ 'POST /api/pos/bookings/b8/steps': () => posError(409, 'BOOKING_CHANGED', { current: { ...BOOKED, version: 2 } }) }));
    const user = userEvent.setup();
    show(<BookingsPage />, '/pos/bookings');
    await user.click(await screen.findByRole('button', { name: 'Aa gaye: Customer H' }));
    expect(await screen.findByText(/Yeh booking abhi kisi aur ne badli hai/)).toBeInTheDocument();
    await waitFor(() => expect(api.calls('GET', '/api/pos/bookings')).toHaveLength(2));
  });

  it('days, search on the loaded rows (never in a URL), load more, empty', async () => {
    const api = stubApi(
      bookingRoutes({
        'GET /api/pos/bookings': ({ url }) => {
          if (url.searchParams.get('from') === '2026-12-25') return plain([]);
          return url.searchParams.get('cursor') ? plain(BOOKINGS.slice(3)) : posJson(BOOKINGS.slice(0, 3), { menuVersion: null, headers: { 'X-Next-Cursor': 'c1' } });
        },
      }),
    );
    const user = userEvent.setup();
    show(<BookingsPage />, '/pos/bookings');
    await row('b9');
    await user.click(screen.getByRole('button', { name: 'Load more bookings' }));
    await row('b13');
    expect(screen.getAllByTestId(/^booking-/)).toHaveLength(6);
    expect(screen.queryByRole('button', { name: 'Load more bookings' })).not.toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: 'Talash' }), '0300 0000008');
    expect(screen.getAllByTestId(/^booking-/).map(entry => entry.dataset.testid)).toEqual(['booking-b8']);
    for (const call of api.calls('GET', '/api/pos/bookings')) expect([...call.url.searchParams.keys()].sort()).toEqual(expect.not.arrayContaining(['search', 'q']));
    await user.click(screen.getByRole('button', { name: 'Kal' }));
    expect(await screen.findByText('Koi booking nahi')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Bookings · Juma 25 Dec' })).toBeInTheDocument();
  });

  it('on a phone the rows are cards with the same button', async () => {
    stubMatchMedia({ wide: false });
    stubApi(bookingRoutes());
    show(<BookingsPage />, '/pos/bookings');
    expect(within(await row('b8')).getByRole('button', { name: 'Aa gaye: Customer H' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('Mahir 9.2: the booking form', () => {
  type User = ReturnType<typeof userEvent.setup>;
  async function fill(user: User) {
    await user.type(screen.getByLabelText(/^Aayenge/), '20:00');
    await user.type(screen.getByLabelText(/^Log/), '7');
    await user.type(screen.getByLabelText(/^Phone/), '0300-0000008');
  }
  const customer = {
    id: 'c8', name: 'Customer H', phone: '0300-0000008', note: null, active: true, addresses: [], customer_type: 'INDIVIDUAL', alt_phone: null, landline: null, email: null,
    date_of_birth: null, city: null, ntn: null, blacklisted: false, stats: { first_order_at: '2026-01-01T10:00:00Z', last_order_at: '2026-12-18T10:00:00Z', order_count: 12 },
  };

  it('the phone fills the name and the earlier orders; saves once with one key per body', async () => {
    let calls = 0;
    const api = stubApi(
      bookingRoutes({
        'GET /api/pos/customers/lookup': () => plain({ items: [customer] }),
        'POST /api/pos/bookings': () => {
          calls += 1;
          if (calls === 1) throw new TypeError('network');
          return plain(detail(BOOKED), 201);
        },
      }),
    );
    const user = userEvent.setup();
    const { router } = show(<BookingFormPage />, '/pos/bookings/new');
    expect(screen.getByLabelText(/^Din/)).toHaveValue('2026-12-24');
    expect(screen.getByText('Jumerat 24 Dec 2026')).toBeInTheDocument();
    expect(screen.getByText('Pehle din aur waqt likhein.')).toBeInTheDocument();
    await fill(user);
    await waitFor(() => expect(screen.getByLabelText(/^Naam/)).toHaveValue('Customer H'));
    const side = screen.getByRole('region', { name: 'Booking' });
    expect(side).toHaveTextContent('Pehle12 orders, aakhri 18 Dec');
    await user.click(await screen.findByRole('button', { name: /^Table 20/ }));
    expect(side).toHaveTextContent('KabAaj 8:00 – 9:30 PMTableTable 20 (8 kursiyan)MehmanCustomer H, 7 log');
    await user.click(screen.getByRole('button', { name: 'Booking pakki karein' }));
    expect(await within(side).findByRole('alert')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Booking pakki karein' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pos/bookings'));
    const sent = api.calls('POST', '/api/pos/bookings');
    expect(sent[0]!.body).toEqual({
      date: '2026-12-24', time: '20:00', stay_minutes: 90, guests: 7, guest_name: 'Customer H', guest_phone: '0300-0000008', kind: 'REGULAR', request: null, table_ids: ['t20'],
    });
    const keys = api.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => (init!.headers as Record<string, string>)['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('checks the fields; "Intezar mein rakhein" saves without tables; no lookup without customer.view', async () => {
    const waiting = { ...BOOKED, state: 'WAITING', status: 'WAITING', tables: [] } as const;
    const api = stubApi(bookingRoutes({ 'POST /api/pos/bookings': () => plain({ ...waiting, history: [] }, 201) }));
    const user = userEvent.setup();
    const { router } = renderWithAuth(<BookingFormPage />, { role: 'CASHIER', permissions: withoutCode('customer.view'), route: '/pos/bookings/new' });
    await user.click(screen.getByRole('button', { name: 'Booking pakki karein' }));
    expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([
      'Waqt likhein.', '1 se 500 tak.', 'Phone 0300-1234567 ki tarah likhein.', 'Naam likhein (60 huroof tak).', 'Pakki booking ke liye table chunein, ya "Intezar mein rakhein".',
    ]);
    await fill(user);
    await user.type(screen.getByLabelText(/^Naam/), 'Customer H');
    await user.clear(screen.getByLabelText(/^Aayenge/));
    await user.type(screen.getByLabelText(/^Aayenge/), '18:00'); // already past
    await user.click(screen.getByRole('button', { name: 'Intezar mein rakhein' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Aane ka waqt abhi se aage ka hona chahiye.');
    expect(api.calls('POST', '/api/pos/bookings')).toHaveLength(0);
    await user.clear(screen.getByLabelText(/^Aayenge/));
    await user.type(screen.getByLabelText(/^Aayenge/), '20:00');
    await user.click(screen.getByRole('button', { name: 'Intezar mein rakhein' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pos/bookings'));
    expect((api.calls('POST', '/api/pos/bookings')[0]!.body as { table_ids: string[] }).table_ids).toEqual([]);
    expect(api.calls('GET', '/api/pos/customers/lookup')).toHaveLength(0);
  });

  it('a table taken at the save keeps the form and is marked', async () => {
    let taken = false;
    stubApi(
      bookingRoutes({
        'GET /api/pos/bookings/free-tables': () => plain({ tables: FREE_TABLES.map(table => (taken && table.id === 't20' ? { ...table, state: 'BOOKED' } : table)) }),
        'POST /api/pos/bookings': () => {
          taken = true;
          return posError(409, 'BOOKING_TABLE_TAKEN', { tables: [{ id: 't20', name: 'Table 20' }] });
        },
      }),
    );
    const user = userEvent.setup();
    const { router } = show(<BookingFormPage />, '/pos/bookings/new');
    await fill(user);
    await user.type(screen.getByLabelText(/^Naam/), 'Customer H');
    await user.click(await screen.findByRole('button', { name: /^Table 20/ }));
    await user.click(screen.getByRole('button', { name: 'Booking pakki karein' }));
    expect(await screen.findByText('Table 20 us waqt kisi aur booking ke paas hai; hata kar doosri chunein.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Naam/)).toHaveValue('Customer H');
    expect(router.state.location.pathname).toBe('/pos/bookings/new');
    await user.click(screen.getByRole('button', { name: /^Table 20Booking hai/ }));
    expect(screen.getByRole('button', { name: /^Table 20Booking hai/ })).toBeDisabled();
  });

  // The page reads its id from the route.
  async function openEdit(row = BOOKED, routes: Record<string, RouteHandler> = {}) {
    const { createMemoryRouter, RouterProvider } = await import('react-router-dom');
    const { render } = await import('@testing-library/react');
    const { ToastProvider } = await import('../../../design-system/components');
    const { TestAuthProvider } = await import('../../../test/auth');
    const api = stubApi(bookingRoutes({ 'GET /api/pos/bookings/b8': () => plain(detail(row)), ...routes }));
    const router = createMemoryRouter([{ path: '/pos/bookings/:id', element: <BookingFormPage /> }, { path: '*', element: null }], { initialEntries: ['/pos/bookings/b8'] });
    render(
      <ToastProvider>
        <TestAuthProvider user={fakeUser('CASHIER')}>
          <RouterProvider router={router} />
        </TestAuthProvider>
      </ToastProvider>,
    );
    await screen.findByRole('heading', { name: 'Edit booking' });
    return { api, router };
  }

  it('changing sends only what changed with the version; changed by someone else offers a reload', async () => {
    const { api } = await openEdit(BOOKED, { 'PATCH /api/pos/bookings/b8': () => posError(409, 'BOOKING_CHANGED', { current: { ...BOOKED, version: 2 } }) });
    const user = userEvent.setup();
    const guests = screen.getByLabelText(/^Log/);
    await user.clear(guests);
    await user.type(guests, '8');
    await user.click(screen.getByRole('button', { name: 'Booking pakki karein' }));
    expect(await screen.findByText(/Changed by someone else/)).toBeInTheDocument();
    expect(api.calls('PATCH', '/api/pos/bookings/b8')[0]!.body).toEqual({ expected_version: 1, guests: 8 });
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(screen.getByLabelText(/^Log/)).toHaveValue('7'));
  });

  it('B-10: seated guests change only their tables; a finished booking nothing', async () => {
    await openEdit({ ...BOOKED, state: 'SEATED', status: 'SEATED' });
    expect(screen.getByLabelText(/^Naam/)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Table save karein' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Intezar mein rakhein' })).not.toBeInTheDocument();
  });

  it('a cancelled booking cannot be changed', async () => {
    await openEdit({ ...BOOKED, state: 'CANCELLED', status: 'CANCELLED' });
    expect(screen.getByText(/"Mansookh" hai; ab is mein kuch nahi badalta/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Naam/)).not.toBeInTheDocument();
  });
});

describe('Mahir 9.2: halls and tables in POS setup', () => {
  const routes = (more: Record<string, RouteHandler> = {}) =>
    stubPosApi({
      'GET /api/pos/halls': () => plain(HALLS),
      'GET /api/pos/waiters': () => plain(WAITER_ROWS),
      'GET /api/pos/tables': ({ url }) => {
        const hall = url.searchParams.get('hall_id');
        return plain(TABLES.filter(table => hall === null || table.hall_id === (hall === 'none' ? null : hall)));
      },
      ...more,
    });
  const open = async () => {
    renderWithAuth(<PosTablesPage />, { role: 'OWNER', permissions: ALL_POS, route: '/pos-setup/tables' });
    await screen.findByTestId('place-row-t17');
    await screen.findByTestId('hall-row-h2');
    return userEvent.setup();
  };

  it('halls, waiters and tables as on the board; the hall filter asks the server', async () => {
    const api = routes();
    const user = await open();
    expect(screen.getByTestId('hall-row-h2')).toHaveTextContent('Family16Chalu');
    expect(await screen.findByTestId('waiter-row-w2')).toHaveTextContent('Waiter 2Family, Ladies');
    expect(screen.getByTestId('place-row-t20')).toHaveTextContent('Table 20Family84Chalu');
    expect(screen.getByTestId('place-row-t23')).toHaveTextContent('Band');
    await user.click(screen.getByRole('button', { name: 'Family' }));
    await waitFor(() => expect(screen.getAllByTestId(/^place-row-/)).toHaveLength(16));
    expect(api.calls('GET', '/api/pos/tables').at(-1)!.url.searchParams.get('hall_id')).toBe('h2');
    expect(screen.getByRole('button', { name: 'Sab 60' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hall nahi' }));
    expect(await screen.findByText('Nothing matches your search or filter.')).toBeInTheDocument();
  });

  it('H-3: many tables in one save; names that exist are listed and the window stays', async () => {
    let taken = true;
    const api = routes({
      'POST /api/pos/tables/bulk': () => (taken ? posError(409, 'DUPLICATE_TABLE_NAME', { names: ['Table 61'] }) : plain({ items: [TABLES[0], TABLES[1]] }, 201)),
    });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Bohat si tables' }));
    const dialog = screen.getByRole('dialog', { name: 'Bohat si tables' });
    await user.type(within(dialog).getByLabelText('Number se'), '61');
    await user.type(within(dialog).getByLabelText('Number tak'), '200');
    await user.click(within(dialog).getByRole('button', { name: 'Tables banayein' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Ek dafa mein 100 tables tak.');
    await user.clear(within(dialog).getByLabelText('Number tak'));
    await user.type(within(dialog).getByLabelText('Number tak'), '62');
    await user.selectOptions(within(dialog).getByLabelText('Hall'), 'h4');
    await user.type(within(dialog).getByLabelText('Kursiyan'), '6');
    await user.click(within(dialog).getByRole('button', { name: '2 tables banayein' }));
    expect(await within(dialog).findByText(/Koi table nahi bani\. Yeh naam pehle se hain: Table 61\./)).toBeInTheDocument();
    taken = false;
    await user.click(within(dialog).getByRole('button', { name: '2 tables banayein' }));
    expect(await screen.findByText('2 tables ban gayin')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/tables/bulk').at(-1)!.body).toEqual({ prefix: 'Table', from: 61, to: 62, hall_id: 'h4', seats: 6 });
  });

  it('H-4: ticked tables get a hall and seats in one save', async () => {
    const api = routes({ 'PATCH /api/pos/tables/bulk': () => plain({ items: [TABLES[16], TABLES[17]] }) });
    const user = await open();
    await user.click(screen.getByRole('checkbox', { name: 'Table 17 chunein' }));
    await user.click(screen.getByRole('checkbox', { name: 'Table 18 chunein' }));
    const bar = screen.getByRole('group', { name: 'Chuni hui tables' });
    expect(bar).toHaveTextContent('2 chuni hui');
    expect(within(bar).getByRole('button', { name: 'Sab par lagayein' })).toBeDisabled();
    await user.type(within(bar).getByLabelText('Kursiyan'), '6');
    await user.click(within(bar).getByRole('button', { name: 'Sab par lagayein' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Chuni hui tables' })).not.toBeInTheDocument());
    expect(api.calls('PATCH', '/api/pos/tables/bulk')[0]!.body).toEqual({ ids: ['t17', 't18'], seats: 6 });
  });

  it('one table: hall and seats beside name and order; switching off a booked one says why', async () => {
    const api = routes({
      'PATCH /api/pos/tables/t17': ({ body }) => ((body as { active?: boolean }).active === false ? posError(409, 'TABLE_HAS_BOOKINGS') : plain({ ...TABLES[16]!, seats: 6 })),
    });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Table 17 badlein' }));
    const dialog = screen.getByRole('dialog', { name: 'Table 17 badlein' });
    const seats = within(dialog).getByLabelText('Kursiyan');
    await user.clear(seats);
    await user.type(seats, '0');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Kursiyan 1 se 99 tak, ya khali.');
    await user.clear(seats);
    await user.type(seats, '6');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('place-row-t17')).toHaveTextContent('Table 17Family61Chalu'));
    expect(api.calls('PATCH', '/api/pos/tables/t17')[0]!.body).toEqual({ seats: 6 });
    await user.click(screen.getByRole('button', { name: 'Table 17 badlein' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Table 17 badlein' })).getByRole('button', { name: 'Band karein' }));
    expect(await screen.findByText(/Is table par booking hai/)).toBeInTheDocument();
  });

  it('H-2, H-5: a hall with tables stays on; a waiter gets the full list of his halls', async () => {
    const api = routes({
      'PATCH /api/pos/halls/h2': () => posError(409, 'HALL_HAS_TABLES', { tables: ['Table 17'] }),
      'PATCH /api/pos/waiters/w1': () => plain({ ...WAITER_ROWS[0]!, halls: [{ id: 'h1', name: 'Gents' }, { id: 'h4', name: 'Open' }] }),
    });
    const user = await open();
    await user.click(screen.getByRole('button', { name: 'Family hall badlein' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Family badlein' })).getByRole('button', { name: 'Band karein' }));
    const ask = screen.getByRole('dialog', { name: 'Family band karein?' });
    await user.click(within(ask).getByRole('button', { name: 'Band karein' }));
    expect(await within(ask).findByText(/Is hall mein chalu tables hain/)).toBeInTheDocument();
    await user.click(within(ask).getByRole('button', { name: 'Keep it on' }));
    await user.click(await screen.findByRole('button', { name: 'Waiter 1 ke hall badlein' }));
    const dialog = screen.getByRole('dialog', { name: 'Waiter 1 ke hall' });
    await user.click(within(dialog).getByLabelText('Open'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('waiter-row-w1')).toHaveTextContent('Gents, Open'));
    expect(api.calls('PATCH', '/api/pos/waiters/w1')[0]!.body).toEqual({ hall_ids: ['h1', 'h4'] });
  });

  it('a new hall', async () => {
    const api = routes({ 'POST /api/pos/halls': () => plain({ ...HALLS[0]!, id: 'h9', name: 'Lawn' }, 201) });
    const user = await open();
    await user.click(screen.getByRole('button', { name: '+ Hall' }));
    const dialog = screen.getByRole('dialog', { name: 'Naya hall' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Lawn');
    await user.click(within(dialog).getByRole('button', { name: 'Hall banayein' }));
    expect(await screen.findByText('Lawn save ho gaya')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/halls')[0]!.body).toEqual({ name: 'Lawn', sort_order: 0 });
    expect(api.calls('GET', '/api/pos/halls')).toHaveLength(2);
  });
});

describe('Mahir 9.2: the Counter (AC-4, AC-12)', () => {
  const start = (over: Partial<PosStart> = {}) =>
    payStart({
      waiters: [{ id: 'w1', name: 'Ali' }, { id: 'w2', name: 'Bilal' }],
      tables: [{ id: 't1', name: 'T1', default_waiter_id: 'w1' }, { id: 't4', name: 'T4', default_waiter_id: null }, { id: 't5', name: 'T5', default_waiter_id: 'w2' }],
      ...over,
    });
  const cart = () => screen.getByRole('complementary', { name: 'Cart' });
  const waiter = () => within(cart()).getByLabelText('Waiter');
  const table = () => within(cart()).getByLabelText('Table');
  const dineIn = { tableId: 't1', guests: 7, note: 'Booking 8:00 PM · Customer H, 7 log' };

  async function openCounter(state?: unknown, routes: Record<string, RouteHandler> = {}) {
    localStorage.setItem('pos.counter_id', 'k1');
    const api = stubApi(payRoutes(routes, start()));
    const view = renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/elsewhere' });
    await act(async () => view.router.navigate('/pos', { state }));
    await screen.findByTestId('tile-a1');
    return { api, user: userEvent.setup(), router: view.router };
  }

  it('H-5: a table fills in its one waiter; none leaves it empty; the cashier’s own choice stays', async () => {
    const { user } = await openCounter();
    await user.selectOptions(within(cart()).getByRole('combobox', { name: 'Order type' }), 'DINE_IN');
    await user.selectOptions(table(), 't1');
    expect(waiter()).toHaveValue('w1');
    await user.selectOptions(table(), 't4');
    expect(waiter()).toHaveValue('');
    await user.selectOptions(table(), 't5');
    expect(waiter()).toHaveValue('w2');
    await user.selectOptions(waiter(), 'w1');
    await user.selectOptions(table(), 't4');
    expect(waiter()).toHaveValue('w1');
    // Cleared by the cashier is his choice too.
    await user.selectOptions(waiter(), '');
    await user.selectOptions(table(), 't5');
    expect(waiter()).toHaveValue('');
  });

  it.each<string | null>(['w1', null])('H-5: a resumed held order keeps its waiter (%s) when its table changes', async waiterId => {
    const held = {
      id: 'dr9', pos_counter_id: 'k1', counter_name: 'POS 1', status: 'OPEN', created_by_name: 'Sana Riaz', created_at: NOW, ended_by_name: null, ended_at: null,
      snapshot: {
        v: 1, order_type: 'DINE_IN', customer_id: null, customer_name: null, customer_phone: null, delivery_address_id: null, delivery_address: null,
        delivery_area_id: null, pos_table_id: 't5', waiter_id: waiterId, covers: 4, order_reference: null, kitchen_remark: null, bill_remark: null,
        lines: [{ line_kind: 'ITEM', menu_item_id: 'a2', menu_item_size_id: 'b3', deal_part_id: null, item_name: 'Pepsi', size_name: 'Regular', quantity: 1,
          unit_price: '120.00', addons: [], instruction: null }],
      },
    };
    const { user } = await openCounter(undefined, {
      'GET /api/pos/drafts': () => json({ items: [held] }), 'POST /api/pos/drafts/dr9/resume': () => json({ ...held, status: 'RESUMED' }),
    });
    await user.click(screen.getByTestId('hold-orders-button'));
    await user.click(await within(await screen.findByRole('dialog', { name: 'Hold orders' })).findByRole('button', { name: 'Wapas laayen' }));
    await waitFor(() => expect(table()).toHaveValue('t5'));
    expect(waiter()).toHaveValue(waiterId ?? '');
    // T5 has Bilal (w2), T1 has Ali (w1): neither is put over what the held order says.
    for (const next of ['t1', 't5']) {
      await user.selectOptions(table(), next);
      expect(waiter()).toHaveValue(waiterId ?? '');
    }
  });

  it('opens with table, waiter, covers and the note; the state is read once; the order has no new field', async () => {
    const { api, user, router } = await openCounter({ dineIn }, { 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'DINE_IN', token_no: null, table_name: 'T1' }), 201) });
    expect(table()).toHaveValue('t1');
    expect(waiter()).toHaveValue('w1');
    expect(within(cart()).getByLabelText('Mehman')).toHaveValue('7');
    expect(within(cart()).getByText(dineIn.note)).toBeInTheDocument();
    expect(router.state.location).toMatchObject({ pathname: '/pos', search: '', state: null });
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
    await user.click(screen.getByTestId('tile-a2'));
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    await screen.findByText('Table T1 · #1043 sent');
    const body = api.calls('POST', '/api/pos/orders')[0]!.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['covers', 'expected_total', 'lines', 'menu_version', 'order_type', 'pos_counter_id', 'pos_table_id', 'waiter_id']);
    expect(body).toMatchObject({ order_type: 'DINE_IN', pos_table_id: 't1', waiter_id: 'w1', covers: 7 });
    expect(JSON.stringify(body)).not.toContain('Customer H');
    expect(within(cart()).queryByText(dineIn.note)).not.toBeInTheDocument();
  });

  it('a cart already there is not touched: a notice says so', async () => {
    const { user, router } = await openCounter();
    await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
    await user.click(screen.getByTestId('tile-a2'));
    await act(async () => router.navigate('/pos', { state: { dineIn } }));
    expect(within(cart()).getByText(/Yahan pehle se ek order hai, us ko nahi chhera/)).toBeInTheDocument();
    expect(within(cart()).getByRole('combobox', { name: 'Order type' })).toHaveValue('TAKEAWAY');
    expect(within(cart()).getByText('Pepsi', { exact: false })).toBeInTheDocument();
  });

  it('opened as always: Takeaway, no notice', async () => {
    await openCounter();
    expect(within(cart()).getByRole('combobox', { name: 'Order type' })).toHaveValue('TAKEAWAY');
    expect(screen.queryByTestId('dine-in-row')).not.toBeInTheDocument();
  });
});
