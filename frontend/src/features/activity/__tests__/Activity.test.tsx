import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { ToastProvider } from '../../../design-system/components';
import type { CurrentUser, PermissionCode } from '../../../lib/auth-types';
import { fakeUser, TestAuthProvider } from '../../../test/auth';
import { MANAGER_CODES } from '../../../test/permissions';
import { ActivityPage } from '../ActivityPage';
import { OrderTrailPage } from '../OrderTrailPage';
import { minutesText, trailLine } from '../trail-text';
import type { ActivityRow, OrderTrail, TrailEvent } from '../types';

/* Mahir 11.1 (docs/engineering/mahir-11.1-activity-contract.md 7, 8, 11): Activity and Order trail. */

const row = (id: string, more: Partial<ActivityRow> = {}): ActivityRow => ({
  id, at: '2026-12-30T10:36:00.000000Z', section: 'ORDERS', kind: 'CANCEL', important: true, who: { id: 'u1', name: 'Cashier 1', role: 'CASHIER' },
  text: 'ne order #1042 se 1 × Zinger Burger cancel kiya', where: 'Manager ne password diya', order_number: '1042',
  changes: [{ label: 'Wajah', kind: 'text', before: null, after: 'Customer ne mana kiya' }], more_changes: 0, ...more,
});
const ROWS = [
  row('a'),
  row('b', {
    kind: 'CHANGE', section: 'MENU', who: { id: 'u2', name: 'Owner', role: 'OWNER' }, text: 'ne Chicken Tikka Pizza (Large) ki qeemat badli', where: null,
    changes: [{ label: 'Dine-in', kind: 'rs', before: 'Rs 1,350', after: 'Rs 1,450' }], more_changes: 3,
  }),
  row('c', { kind: 'LOGIN', section: 'USERS', who: null, text: 'Na-maloom naam se login ki koshish', where: null, ip: '192.168.1.5', changes: [] }),
];
delete ROWS[1]!.order_number;
delete ROWS[2]!.order_number;
const COUNTS = { important: 3, all: 12, sections: [{ section: 'ORDERS', count: 9 }, { section: 'STOCK', count: 0 }, { section: 'USERS', count: 1 }] };
const PEOPLE = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Cashier 1', active: true }, { id: '22222222-2222-4222-8222-222222222222', name: 'Purana', active: false }];

const calls: URL[] = [];
let answer: (url: URL) => Response;
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string>) }, ...init });
const usual = (url: URL): Response => {
  if (url.pathname.endsWith('/counts')) return json(COUNTS);
  if (url.pathname.endsWith('/people')) return json(PEOPLE);
  return json(ROWS);
};
let beside = true;

beforeEach(() => {
  calls.length = 0;
  answer = usual;
  beside = true;
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://localhost');
    calls.push(url);
    return answer(url);
  }));
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: beside, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => vi.unstubAllGlobals());

const lists = () => calls.filter(url => url.pathname === '/api/activity');
const countCalls = () => calls.filter(url => url.pathname === '/api/activity/counts');

function renderAt(path = '/admin/activity', user: CurrentUser = fakeUser('OWNER')) {
  const router = createMemoryRouter([{ path: '/admin/activity', element: <ActivityPage /> }, { path: '/admin/activity/order-trail', element: <OrderTrailPage /> }], { initialEntries: [path] });
  render(
    <ToastProvider>
      <TestAuthProvider user={user}>
        <RouterProvider router={router} />
      </TestAuthProvider>
    </ToastProvider>,
  );
  return router;
}
const items = async () => within(await screen.findByRole('region', { name: 'Kaam ki list' })).findAllByRole('listitem');

describe('Activity', () => {
  it('opens on Khaas kaam of today, newest first, with the sentence, tag, section and place', async () => {
    renderAt();
    const [first, second, third] = await items();
    expect(first).toHaveTextContent('3:36 PMCancelCashier 1 ne order #1042 se 1 × Zinger Burger cancel kiyaOrders and bills · Manager ne password diya');
    expect(second).toHaveTextContent('Badla');
    expect(third).toHaveTextContent('LoginNa-maloom naam se login ki koshishUsers and logins · IP 192.168.1.5');
    expect(screen.getByRole('heading', { name: 'Khaas kaam: cancel, discount, qeemat, stock, ijazat, ghalat login, rider ne slip se kam diye' })).toBeInTheDocument();
    const query = Object.fromEntries(lists()[0]!.searchParams);
    expect(query).toMatchObject({ section: 'important', limit: '50' });
    expect(Date.parse(query.to!) - Date.parse(query.from!)).toBe(86_400_000 - 1);
    expect(query.from).toMatch(/T00:00:00\+05:00$/);
  });

  it('shows the newest beside the list; another row opens without a request, with before and after and "aur N"', async () => {
    renderAt();
    const rows = await items();
    const details = screen.getByRole('complementary', { name: 'Tafseel' });
    expect(details).toHaveTextContent('Customer ne mana kiya');
    await waitFor(() => expect(countCalls()).toHaveLength(1));
    const before = calls.length;
    await userEvent.click(within(rows[1]!).getByRole('button'));
    expect(within(details).getByText('Rs 1,350')).toHaveClass('line-through');
    expect(within(details).getByText('Rs 1,450')).toBeInTheDocument();
    expect(details).toHaveTextContent('aur 3');
    expect(calls).toHaveLength(before);
  });

  it('on a phone the details open below the row and close again', async () => {
    beside = false;
    renderAt();
    const [first] = await items();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    expect(within(first!).queryByRole('region')).not.toBeInTheDocument();
    // No small link in the row to hit by mistake; the opened details have it.
    expect(within(first!).queryByRole('link')).not.toBeInTheDocument();
    const button = within(first!).getByRole('button');
    await userEvent.click(button);
    expect(within(first!).getByRole('region', { name: 'Tafseel' })).toHaveTextContent('Customer ne mana kiya');
    expect(within(first!).getByRole('link', { name: 'Order #1042 ka poora trail' })).toHaveAttribute('href', '/admin/activity/order-trail?number=1042');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(button);
    expect(within(first!).queryByRole('region')).not.toBeInTheDocument();
  });

  it('sections with their counts, zero included; a section and the filters are sent, the counts are asked once per range', async () => {
    renderAt();
    await items();
    const nav = screen.getByRole('navigation', { name: 'Hissa' });
    await waitFor(() => expect(within(nav).getByRole('button', { name: 'Sab 12' })).toBeInTheDocument());
    expect(within(nav).getByRole('button', { name: 'Stock 0' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'Khaas kaam 3' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(nav).getByRole('button', { name: /^Orders and bills/ }));
    await waitFor(() => expect(lists().at(-1)!.searchParams.get('section')).toBe('ORDERS'));
    expect(countCalls()).toHaveLength(1);
    await userEvent.selectOptions(screen.getByLabelText('Kis ne'), 'Cashier 1');
    await userEvent.selectOptions(screen.getByLabelText('Kya kiya'), 'Cancel ya wapsi');
    await waitFor(() => expect(countCalls().at(-1)!.searchParams.get('kind')).toBe('CANCEL'));
    expect(lists().at(-1)!.searchParams.get('person')).toBe(PEOPLE[0]!.id);
    expect(screen.getByRole('option', { name: 'Purana (band)' })).toBeInTheDocument();
  });

  it('a search is sent after a pause and hides the counts', async () => {
    renderAt();
    await items();
    await screen.findByRole('button', { name: 'Sab 12' });
    await userEvent.type(screen.getByLabelText('Talash'), '1042');
    expect(screen.getByRole('button', { name: 'Sab' })).toBeInTheDocument();
    await waitFor(() => expect(lists().at(-1)!.searchParams.get('search')).toBe('1042'));
    expect(lists().filter(url => url.searchParams.has('search'))).toHaveLength(1);
  });

  it('Pichle 7 din is at most seven days, Kal is yesterday; a wrong own range asks nothing', async () => {
    renderAt();
    await items();
    await userEvent.selectOptions(screen.getByLabelText('Kab'), 'Pichle 7 din');
    await waitFor(() => {
      const query = lists().at(-1)!.searchParams;
      expect(Date.parse(query.get('to')!) - Date.parse(query.get('from')!)).toBe(7 * 86_400_000 - 1);
    });
    await userEvent.selectOptions(screen.getByLabelText('Kab'), 'Apni tareekh');
    await waitFor(() => expect(lists()).toHaveLength(3));
    const before = calls.length;
    fireEvent.change(screen.getByLabelText('Kab se'), { target: { value: '2099-01-01T00:00' } });
    expect(await screen.findByText('Tareekh theek karein, phir list aayegi.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
    expect(calls).toHaveLength(before);
  });

  it('loads the next page with its cursor, and reads the first page again on return to the window', async () => {
    answer = url => {
      if (url.pathname !== '/api/activity') return usual(url);
      return url.searchParams.has('cursor') ? json([row('d', { text: 'ne purana kaam kiya' })]) : json(ROWS, { headers: { 'X-Next-Cursor': 'c2' } });
    };
    renderAt();
    await items();
    await userEvent.click(screen.getByRole('button', { name: 'Load more activity' }));
    await waitFor(async () => expect(await items()).toHaveLength(4));
    const before = lists().length;
    fireEvent.focus(window);
    await waitFor(() => expect(lists()).toHaveLength(before + 1));
    expect(lists().at(-1)!.searchParams.has('cursor')).toBe(false);
  });

  describe('the day is worked out again', () => {
    const at = (iso: string) => vi.setSystemTime(new Date(iso));
    const from = () => lists().at(-1)!.searchParams.get('from');
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
      at('2026-12-30T18:59:00Z');
    });
    afterEach(() => vi.useRealTimers());

    it('on return to the window after midnight: Aaj, and Kal and Pichle 7 din too, in one request each', async () => {
      renderAt();
      await items();
      expect(from()).toBe('2026-12-30T00:00:00+05:00');
      at('2026-12-31T04:00:00Z');
      const before = lists().length;
      fireEvent.focus(window);
      await waitFor(() => expect(from()).toBe('2026-12-31T00:00:00+05:00'));
      expect(lists()).toHaveLength(before + 1);
      await waitFor(() => expect(countCalls().at(-1)!.searchParams.get('from')).toBe('2026-12-31T00:00:00+05:00'));
      fireEvent.change(screen.getByLabelText('Kab'), { target: { value: 'yesterday' } });
      await waitFor(() => expect(from()).toBe('2026-12-30T00:00:00+05:00'));
      at('2027-01-01T04:00:00Z');
      fireEvent.focus(window);
      await waitFor(() => expect(from()).toBe('2026-12-31T00:00:00+05:00'));
      fireEvent.change(screen.getByLabelText('Kab'), { target: { value: 'week' } });
      await waitFor(() => expect(from()).toBe('2026-12-26T00:00:00+05:00'));
    });

    it('at midnight while the page stays open; an own range stays as chosen and starts with the day of now', async () => {
      renderAt();
      await items();
      await vi.advanceTimersByTimeAsync(61_000);
      await waitFor(() => expect(from()).toBe('2026-12-31T00:00:00+05:00'));
      fireEvent.change(screen.getByLabelText('Kab'), { target: { value: 'custom' } });
      expect(screen.getByLabelText('Kab se')).toHaveValue('2026-12-31T00:00');
      at('2027-01-01T04:00:00Z');
      const before = lists().length;
      fireEvent.focus(window);
      await waitFor(() => expect(lists()).toHaveLength(before + 1));
      expect(from()).toBe('2026-12-31T00:00:00+05:00');
    });
  });

  it('empty, refused and failed lists say so in words', async () => {
    answer = url => (url.pathname === '/api/activity' ? json([]) : usual(url));
    renderAt();
    expect(await screen.findByText('Is hisse mein is waqt koi kaam nahi')).toBeInTheDocument();
    answer = url => (url.pathname === '/api/activity' ? json({ error: 'VALIDATION_ERROR', message: 'Naam se talash 7 din tak' }, { status: 400 }) : usual(url));
    await userEvent.type(screen.getByLabelText('Talash'), 'Ahmed');
    expect(await screen.findByText('Naam se talash 7 din tak: din kam karein, ya number se talash karein.')).toBeInTheDocument();
    answer = usual;
    await userEvent.click(screen.getByRole('button', { name: /again|retry/i }));
    expect(await items()).toHaveLength(3);
  });

  it('CSV sends the filters of the list, without a page; too many rows is a clear message', async () => {
    answer = url => (url.pathname.endsWith('export.csv') ? json({ error: 'ACTIVITY_EXPORT_TOO_LARGE', max_rows: 5000 }, { status: 400 }) : usual(url));
    renderAt();
    await items();
    await userEvent.click(screen.getByRole('button', { name: 'CSV' }));
    expect(await screen.findByText(/5,000 se zyada/)).toBeInTheDocument();
    const query = calls.find(url => url.pathname.endsWith('export.csv'))!.searchParams;
    expect(query.get('section')).toBe('important');
    expect(query.has('limit') || query.has('cursor')).toBe(false);
  });

  it('who may see it: the code and at least one section; the sections of the person only; no trail link without orders', async () => {
    const manager = (permissions: PermissionCode[]) => fakeUser('MANAGER', { permissions });
    renderAt('/admin/activity', manager(['activity.view', 'menu.view', 'menu.price', 'stock.view']));
    const rows = await items();
    const nav = screen.getByRole('navigation', { name: 'Hissa' });
    expect(within(nav).getAllByRole('button').map(button => button.textContent?.replace(/ ?[0-9]*$/, ''))).toEqual(['Khaas kaam', 'Sab', 'Menu', 'Stock']);
    expect(within(rows[0]!).queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Order trail' })).not.toBeInTheDocument();
  });

  it.each([['MANAGER', MANAGER_CODES], ['STORE_KEEPER', ['activity.view']], ['KITCHEN', ['activity.view', 'stock.view']], ['STATION', ['activity.view', 'stock.view']]] as const)('refuses %s with %s, and asks nothing', (role, permissions) => {
    renderAt('/admin/activity', fakeUser(role, { permissions: [...permissions] }));
    expect(screen.getByText("You don't have access to Activity")).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('the menu entry stands after "Devices and logins", for the Owner or whoever holds the code, never a kitchen', () => {
    const users = (permissions: readonly PermissionCode[], role?: CurrentUser['role']) => navSectionsFor(permissions, role).find(section => section.label === 'Users')?.items.map(item => item.label);
    expect(users(fakeUser('OWNER').permissions, 'OWNER')).toEqual(['Users', 'Staff', 'Roles & permissions', 'Devices and logins', 'Activity']);
    expect(users(MANAGER_CODES, 'MANAGER')).toEqual(['Staff']);
    expect(users([...MANAGER_CODES, 'activity.view'], 'MANAGER')).toEqual(['Staff', 'Activity']);
    expect(users(['activity.view'], 'KITCHEN')).toBeUndefined();
    expect(getBreadcrumb('/admin/activity')).toEqual({ title: 'Activity', crumbs: ['Users', 'Activity'] });
    expect(getBreadcrumb('/admin/activity/order-trail')).toEqual({ title: 'Order trail', crumbs: ['Users', 'Activity', 'Order trail'], links: { Activity: '/admin/activity' } });
  });
});

const event = (kind: TrailEvent['kind'], at: string, details: Record<string, unknown> = {}, more: Partial<TrailEvent> = {}) =>
  ({ kind, at: `2026-12-30T${at}:00.000000Z`, by_name: 'Cashier 1', counter_name: null, department_name: null, details, ...more }) as TrailEvent;
const zinger = (quantity: number, line_total?: string) => ({ item_name: 'Zinger Burger', size_name: '', quantity, kind: 'ITEM', ...(line_total ? { line_total } : {}) });
const EVENTS = [
  event('ORDER_CREATED', '10:05', { batch_no: 1, lines: [zinger(2, '1700.00'), { item_name: 'Pepsi', size_name: '', quantity: 1, kind: 'ITEM', line_total: '100.00' }] }),
  event('TICKET_READY', '10:19', { batch_no: 1, lines: [zinger(2)] }, { by_name: 'Screen', department_name: 'Fried chicken kitchen' }),
  event('CANCELLED', '10:36', { scope: 'LINES', reason: 'Customer ne mana kiya', amount: '650.00', approved_by_name: 'Manager', lines: [zinger(1)] }),
  event('UNPAID_BILL_PRINTED', '10:50', { printed_total: '1150.00' }),
  event('PAID', '10:54', { bill_number: 88, total: '1150.00', parts: [{ method_name: 'Cash', amount: '1150.00' }] }),
  event('BILL_REPRINTED', '10:56', { copy_no: 1 }),
];
const TRAIL: OrderTrail = {
  matched_by: 'ORDER', order: { id: 'o1', order_number: 1042, token_no: 27, order_type: 'DINE_IN', table_name: 'Table 5', total: '1150.00', payment_state: 'PAID' }, events: EVENTS, server_time: '',
};

describe('Order trail', () => {
  it('opens from the order number of a row, and shows the order and every event as drawn', async () => {
    answer = url => (url.pathname.endsWith('/order-trail') ? json(TRAIL) : usual(url));
    const router = renderAt();
    const [first] = await items();
    await userEvent.click(within(first!).getByRole('link', { name: '#1042' }));
    expect(router.state.location.search).toBe('?number=1042');
    const summary = await screen.findByRole('region', { name: 'Order' });
    for (const text of ['#1042 · Token 27', 'Dine-in · Table 5', 'Rs 1,150', 'Paid', '51 minute']) expect(within(summary).getByText(text)).toBeInTheDocument();
    const cells = within(screen.getByRole('table', { name: 'Order trail' })).getAllByRole('row').slice(1).map(line => [...line.children].map(cell => cell.textContent));
    expect(cells).toEqual([
      ['3:05 PM30 Dec 2026', 'Cashier 1', 'Order banaya', '2 × Zinger Burger, 1 × Pepsi. Rs 1,800'],
      ['3:19 PM', 'Fried chicken kitchenScreen', 'Kitchen ne tayyar kiya', '2 × Zinger Burger, 14 minute'],
      ['3:36 PM', 'Cashier 1Manager ki ijazat se', '1 × Zinger Burger cancel', 'Wajah: Customer ne mana kiya. Cancel ki raqam: Rs 650'],
      ['3:50 PM', 'Cashier 1', 'Bill print kiya', 'Rs 1,150'],
      ['3:54 PM', 'Cashier 1', 'Payment li', 'Cash Rs 1,150. Bill #88'],
      ['3:56 PM', 'Cashier 1', 'Bill dobara print kiya', 'Doosri copy'],
    ]);
  });

  it('Due orders (UI Counter 7): put in with the amount and the name, taken out', async () => {
    const events = [event('DUE_MARKED', '10:10', { amount: '330.00', customer_name: 'Farhan Ali' }), event('DUE_REMOVED', '10:12', {})];
    answer = url => (url.pathname.endsWith('/order-trail') ? json({ ...TRAIL, events }) : usual(url));
    renderAt();
    const [first] = await items();
    await userEvent.click(within(first!).getByRole('link', { name: '#1042' }));
    const lines = within(await screen.findByRole('table', { name: 'Order trail' })).getAllByRole('row').slice(1).map(line => [...line.children].slice(2).map(cell => cell.textContent));
    expect(lines).toEqual([['Due mein dala', 'Rs 330. Farhan Ali'], ['Due se nikala', '']]);
  });

  it('the number typed: digits, before them the mark of a bill (Mahir 11.3); the bill of another order is offered; an unknown number says so', async () => {
    answer = () => json({ ...TRAIL, bill_match: { order_number: 1038 } });
    const router = renderAt('/admin/activity/order-trail');
    expect(calls).toHaveLength(0);
    const field = screen.getByLabelText('Order ya bill number');
    await userEvent.type(field, 'abc');
    await userEvent.click(screen.getByRole('button', { name: 'Dikhao' }));
    expect(screen.getByText('Number likhein, jaise 1042 ya ITP-15240.')).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.type(field, '#1042{Enter}');
    expect(await screen.findByText(/Bill #1042 order/)).toHaveTextContent('Bill #1042 order #1038 ka hai.');
    expect(router.state.location.search).toBe('?number=1042');
    answer = () => json({ error: 'POS_ORDER_NOT_FOUND', message: 'x' }, { status: 404 });
    await userEvent.clear(screen.getByLabelText('Order ya bill number'));
    await userEvent.type(screen.getByLabelText('Order ya bill number'), '7{Enter}');
    expect(await screen.findByText('#7 nahi mila')).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Order ya bill number'));
    await userEvent.type(screen.getByLabelText('Order ya bill number'), 'itp-88{Enter}');
    expect(await screen.findByText('ITP-88 nahi mila')).toBeInTheDocument();
    expect(calls.at(-1)!.search).toBe('?number=itp-88');
  });

  it('on a phone the events are a list', async () => {
    beside = false;
    answer = () => json({ ...TRAIL, matched_by: 'BILL' });
    renderAt('/admin/activity/order-trail?number=88');
    const list = await screen.findByRole('list', { name: 'Order trail' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(6);
    expect(screen.getByText('Bill #88 order #1042 ka hai.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('needs the order view too', () => {
    renderAt('/admin/activity/order-trail?number=1', fakeUser('MANAGER', { permissions: ['activity.view', 'menu.view'] }));
    expect(screen.getByText("You don't have access to the Order trail")).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('writes every kind the server sends, a taken-back Ready and a later batch', () => {
    expect(trailLine(event('READY_TAKEN_BACK', '10:20', {}, { department_name: 'Pizza', by_name: 'Screen' }), EVENTS)).toMatchObject({ who: 'Pizza', whoNote: 'Screen', what: 'Tayyar wapas liya' });
    expect(trailLine(event('READY_BEFORE_TAKE_BACK', '10:15', { batch_no: 1, lines: [zinger(2)] }, { department_name: 'Pizza', by_name: 'Screen' }), EVENTS))
      .toMatchObject({ who: 'Pizza', whoNote: 'Screen', what: 'Kitchen ne tayyar kiya', detail: '2 × Zinger Burger, 10 minute' });
    expect(trailLine(event('READY_TAKEN_BACK', '10:20', { batch_no: 1, lines: [zinger(2)] }), EVENTS).detail).toBe('2 × Zinger Burger');
    const second = [...EVENTS, event('LINES_ADDED', '11:00', { batch_no: 2, lines: [] })];
    expect(trailLine(event('TICKET_READY', '11:07', { batch_no: 2, lines: [zinger(1)] }), second).detail).toBe('1 × Zinger Burger, 7 minute');
    expect(trailLine(event('REFUNDED', '11:20', { amount: '300.00', reason: 'Thanda tha', parts: [{ method_name: 'Cash', amount: '300.00' }] }), EVENTS)).toMatchObject({ tone: 'danger', detail: 'Cash Rs 300. Wajah: Thanda tha' });
    expect(minutesText('2026-12-30T10:00:00Z', '2026-12-30T12:05:00Z')).toBe('2 ghante 5 minute');
  });
});
