import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import { fakeUser, renderWithAuth, TestAuthProvider } from '../../../test/auth';
import { CASHIER_CODES, defaultPermissions } from '../../../test/permissions';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { ItemSalePage } from '../reports/ItemSalePage';
import { TimingPage } from '../reports/TimingPage';
import type { DeliveryRow, Limits, TimedOrder, TimingGroups, TimingOrders, TimingReport, TimingSummary, WaiterRow, WaitersReport } from '../reports/timing-types';
import { WaiterSalePage } from '../reports/WaiterSalePage';
import { PosTimeLimitsPage } from '../setup/TimeLimitsPage';
import { DAY } from './pos2-fixtures';

/* Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md): Kitchen aur delivery ka waqt, Waiter, Waqt ki hadein. */

const PATH = '/api/pos/reports/timing';
let printed: string[] = [];
beforeEach(() => {
  printed = [];
  window.history.replaceState(null, '', '/');
  vi.spyOn(window, 'print').mockImplementation(() => {
    const root = document.getElementById('pos-a4-print');
    printed.push(root ? [...root.children].filter(node => node.tagName !== 'STYLE').map(node => node.textContent).join('') : '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SET: Limits = { kitchen_minutes: 15, delivery_minutes: 40 };
const OTHER: Limits = { kitchen_minutes: 12, delivery_minutes: 35 };
const head = (limits: Limits) => ({
  from: '2026-12-19', to: '2026-12-19', order_type: null, days: 1, orders: 200, limits, not_ready: { orders: 12, of: 200 }, not_delivered: { orders: 18, of: 108 }, server_time: '2026-12-20T21:42:00.000000Z',
});
const summary = (limits = SET, change: Partial<TimingSummary> = {}): TimingSummary => ({
  view: 'summary', ...head(limits), kitchen: { average: 14, orders: 188 },
  door: { average: 39, orders: 90, within: 52, over: 38, longest: 96 },
  bands: { kitchen: [62, 88, 28, 7, 2, 1], door: [2, 4, 18, 28, 22, 16] },
  by_type: [
    { order_type: 'DINE_IN', orders: 48, kitchen: 13, wait: 3, road: null, total: 16, longest: 41 },
    { order_type: 'DELIVERY', orders: 96, kitchen: 15, wait: 6, road: 19, total: 40, longest: 96 },
  ],
  total: { orders: 200, kitchen: 14, wait: 5, road: 18, longest: 96 }, ...change,
});
const area = (name: string | null, id: string | null): DeliveryRow => ({ id, name, orders: 30, delivered: 26, kitchen: 15, wait: 5, road: 14, door: 34, within: 20, share: '76.9' });
const groups = (limits = SET): TimingGroups => {
  return {
    view: 'groups', ...head(limits),
    departments: [{ department_id: 'd1', name: 'Pizza', tickets: 60, timed: 58, average: 18, longest: 41, over: 34, share: '58.6' }],
    departments_total: { department_id: null, name: null, tickets: 60, timed: 58, average: 18, longest: 41, over: 34, share: '58.6' },
    areas: [area('Model Town', 'a1'), area(null, null)], riders: [area('Rider A', 'r1'), area(null, null)], delivery_total: area(null, null),
  };
};
const order = (index: number, change: Partial<TimedOrder> = {}): TimedOrder => ({
  id: `o${index}`, order_number: 1000 + index, token_no: 100 + index, order_type: 'DELIVERY', written_at: '2026-12-19T15:12:00.000000Z', kitchen: 31, wait: 22, road: 43, total: 96 - index,
  area: 'Gulberg', rider: 'Rider D', late_department: 'Pizza', ...change,
});
const orders = (params: URLSearchParams, limits = SET): TimingOrders => {
  const stage = (params.get('stage') ?? 'total') as TimingOrders['stage'];
  const asked = params.get('over');
  const over = asked !== null ? Number(asked) : stage === 'kitchen' ? limits.kitchen_minutes : stage === 'total' ? limits.delivery_minutes : null;
  const second = params.get('cursor') === 'next';
  if (over === null) return { view: 'orders', ...head(limits), stage, over, rows: [], next_cursor: null, listed: 0, timed: 0, share: null, longest: null, slowest: null };
  return {
    view: 'orders', ...head(limits), stage, over, rows: second ? [order(50, { token_no: null, order_type: 'DINE_IN', area: null, rider: null })] : Array.from({ length: 50 }, (_, index) => order(index)),
    next_cursor: second ? null : 'next', listed: 51, timed: 90, share: '56.7', longest: { minutes: 96, order_number: 1000, token_no: 100, area: 'Gulberg' }, slowest: { stage: 'kitchen', orders: 21 },
  };
};
const answer = (limits: Limits) => (params: URLSearchParams): TimingReport => {
  const view = params.get('view');
  return view === 'groups' ? groups(limits) : view === 'orders' ? orders(params, limits) : summary(limits);
};
const routes = (report: (params: URLSearchParams) => TimingReport = answer(SET)) => ({
  'GET /api/pos/days': () => json([{ ...DAY, business_date: '2026-12-20' }]), // The answer names the days asked for.
  [`GET ${PATH}`]: (call: { url: URL }) => json({ ...report(call.url.searchParams), from: call.url.searchParams.get('from'), to: call.url.searchParams.get('to') }),
});
const last = (stub: ReturnType<typeof stubApi>, path = PATH) => Object.fromEntries(stub.calls('GET', path).at(-1)!.url.searchParams);
const table = (name: string) => screen.getByRole('table', { name });
const cells = (name: string, header: string | RegExp) => [...within(table(name)).getByRole('rowheader', { name: header }).closest('tr')!.querySelectorAll('td')].map(cell => cell.textContent);
const heads = (name: string) => within(table(name)).getAllByRole('columnheader').map(cell => cell.textContent);
const BANDS = 'Kitne orders kitne minute mein';
const TYPES = 'Order type ke hisaab se ausat waqt (minute)';
const AREAS = 'Area ke hisaab se: delivery ka waqt (minute)';
const RIDERS = 'Rider ke hisaab se: delivery ka waqt (minute)';
const DEPARTMENTS = 'Department ke hisaab se: kitchen ka waqt';
const LIST = 'Der wale orders, sab se lamba pehle (minute)';

describe('Kitchen & delivery time', () => {
  it('opens on yesterday\'s summary with the limit set: cards, the two lines, bands, order types, the limits said', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<TimingPage />, { role: 'MANAGER' });
    expect(await screen.findByText('Sat 19 Dec 2026 · 1 din · 200 orders')).toBeInTheDocument();
    expect(last(stub)).toEqual({ view: 'summary', from: '2026-12-19', to: '2026-12-19' });
    expect(screen.getByTestId('kpi-Kitchen ka ausat waqt')).toHaveTextContent('14 minorder likhne se tayyar tak · 188 orders');
    expect(screen.getByTestId('kpi-Order se darwaze tak')).toHaveTextContent('39 mindelivery ka ausat · 90 orders');
    expect(screen.getByTestId('kpi-40 min ke andar pohncha')).toHaveTextContent('5258% · 90 mein se');
    expect(screen.getByTestId('kpi-40 min ya zyada laga')).toHaveTextContent('3842% · sab se lamba 96 min');
    expect(screen.getByTestId('not-ready')).toHaveTextContent('Kitchen ne "Tayyar" nahi dabaya200 mein se 12 orders (6%)In orders ka kitchen waqt maloom nahi');
    expect(screen.getByTestId('not-delivered')).toHaveTextContent('"Delivered" nahi dabaya gaya108 delivery orders mein se 18');
    expect(heads(BANDS)).toEqual(['Order likhne se', '0–10 min', '11–20', '21–30', '31–40', '41–50', '50 se zyada', 'Orders']);
    expect(cells(BANDS, 'Kitchen: tayyar hone tak')).toEqual(['62 33%', '88 47%', '28 15%', '7 4%', '2 1%', '1 1%', '188']);
    expect(cells(BANDS, 'Delivery: darwaze tak').at(-1)).toBe('90');
    expect(heads(TYPES)).toEqual(['Order type', 'Orders', 'Kitchen', 'Tayyar ho kar intezar', 'Raste mein', 'Kul waqt', 'Sab se lamba']);
    expect(cells(TYPES, 'Dine-in')).toEqual(['48', '13', '3', '—', '16', '41']);
    expect(cells(TYPES, 'Total')).toEqual(['200', '14', '5', '18', '—', '96']);
    // T-5: today's limits judge every day; whoever may set them gets the link.
    expect(screen.getByTestId('limits-note')).toHaveTextContent('Hadein: kitchen ki aam had 15 min, delivery 40 min. Waqt ya had poori hote hi der gini jati hai (40 min 00 sec se), jaise kitchen ki screen par laal hota hai; us se kam "andar" hai. Jis item ka apna tayyari ka waqt likha hai woh usi waqt se dekha jata hai, jo ticket tayyar hote waqt likha tha; jis ka nahi likha us par kitchen ki aam had lagti hai. Department ka ticket der mein tab gina jata hai jab us ke sab se aakhir mein bane items der se tayyar hue. Dono hadein aaj ki setting hain aur muddat ke har din par wahi lagti hain');
    expect(screen.getByRole('link', { name: 'Time limits badlein' })).toHaveAttribute('href', '/pos-setup/time-limits');
  });

  it('the limits are the setting\'s, whatever they are; a reader without pos.setup is told who changes them; wait and road have no limit', async () => {
    stubApi(routes(answer(OTHER)));
    const manager = renderWithAuth(<TimingPage />, { role: 'MANAGER' });
    expect(await screen.findByTestId('kpi-35 min ke andar pohncha')).toHaveTextContent('5258% · 90 mein se');
    expect(screen.getByTestId('kpi-35 min ya zyada laga')).toHaveTextContent('3842% · sab se lamba 96 min');
    expect(screen.getByTestId('limits-note')).toHaveTextContent('Hadein: kitchen ki aam had 12 min, delivery 35 min. Waqt ya had poori hote hi der gini jati hai (35 min 00 sec se)');
    // No number of the page comes from anywhere but the answer; nothing says "set nahi".
    expect(document.body.textContent).not.toMatch(/40 min|15 min|set nahi/);
    await userEvent.click(screen.getByRole('button', { name: 'Department, area, rider' }));
    await screen.findByRole('table', { name: AREAS });
    expect(heads(AREAS).slice(-2)).toEqual(['35 min ke andar', '%']);
    expect(heads(DEPARTMENTS)[4]).toBe('Der se tayyar');
    await userEvent.click(screen.getByRole('button', { name: 'Der wale orders' }));
    await screen.findByRole('table', { name: LIST });
    expect(screen.getByLabelText('Kitne minute ya zyada')).toHaveValue('35');
    // Wait and road have no limit: nothing listed until minutes are typed, and why.
    await userEvent.selectOptions(screen.getByLabelText('Kaunsa waqt'), 'Raste mein');
    expect(await screen.findByText('Raste mein ki koi had nahi hoti')).toBeInTheDocument();
    expect(screen.getByLabelText('Kitne minute ya zyada')).toHaveValue('');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Kaunsa waqt'), 'Kitchen');
    await screen.findByRole('table', { name: LIST });
    expect(screen.getByLabelText('Kitne minute ya zyada')).toHaveValue('12');
    manager.unmount();

    renderWithAuth(<TimingPage />, { role: 'ACCOUNTANT' });
    expect(await screen.findByTestId('limits-note')).toHaveTextContent('Had Owner ya Manager badal sakte hain.');
    expect(screen.queryByRole('link', { name: /Time limits/ })).not.toBeInTheDocument();
  });

  it('department, area and rider: the kitchen limit in the heading, an order without an area or a rider named, tickets without Ready said', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<TimingPage />, { role: 'MANAGER', route: '/pos/reports/timing?view=groups&from=2026-12-01&to=2026-12-19&order_type=DELIVERY' });
    await screen.findByRole('table', { name: DEPARTMENTS });
    expect(last(stub)).toEqual({ view: 'groups', from: '2026-12-01', to: '2026-12-19', order_type: 'DELIVERY' });
    expect(heads(DEPARTMENTS)).toEqual(['Department', 'Tickets', 'Ausat min', 'Sab se lamba', 'Der se tayyar', '% der']);
    expect(cells(DEPARTMENTS, 'Pizza')).toEqual(['60', '18', '41', '34', '58.6%']);
    expect(screen.getByTestId('untimed-tickets')).toHaveTextContent('2 tickets par "Tayyar" nahi dabaya gaya');
    expect(heads(AREAS)).toEqual(['Area', 'Orders', 'Delivered likha', 'Kitchen', 'Intezar', 'Raste mein', 'Darwaze tak', '40 min ke andar', '%']);
    expect(cells(AREAS, 'Model Town')).toEqual(['30', '26', '15', '5', '14', '34', '20', '76.9%']);
    expect(within(table(AREAS)).getByRole('rowheader', { name: 'Area nahi likha' })).toBeInTheDocument();
    expect(heads(RIDERS)).toEqual(['Rider', 'Orders', 'Delivered likha', 'Raste mein', 'Darwaze tak', '40 min ke andar', '%']);
    expect(within(table(RIDERS)).getByRole('rowheader', { name: 'Rider ko nahi diya' })).toBeInTheDocument();
    // Nothing of the rider's money or of "back on time": that is the Rider hub's.
    expect(document.body.textContent).toContain('Rider hub ke "Karkardagi" mein hai');
    expect(screen.getByTestId('not-delivered')).toBeInTheDocument();
  });

  it('the list: the limit as the default, the cards, pages of 50, the stage and the minutes asked; no customer', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<TimingPage />, { role: 'MANAGER', route: '/pos/reports/timing?view=orders&from=2026-12-19&to=2026-12-19' });
    await screen.findByRole('table', { name: LIST });
    expect(last(stub)).toEqual({ view: 'orders', from: '2026-12-19', to: '2026-12-19' });
    expect(screen.getByLabelText('Kitne minute ya zyada')).toHaveValue('40');
    expect(screen.getByTestId('kpi-40 min ya zyada lage')).toHaveTextContent('51 orders90 delivery orders mein se · 56.7%');
    expect(document.body.textContent).toContain('Kul waqt ki list sirf delivery orders ki hai');
    expect(screen.getByTestId('kpi-Sab se lamba')).toHaveTextContent('96 minorder #1000 · T100 · Gulberg');
    expect(screen.getByTestId('kpi-Sab se zyada der kahan')).toHaveTextContent('Kitchen51 mein se 21 orders mein');
    expect(heads(LIST)).toEqual(['Order', 'Type', 'Likha gaya', 'Kitchen', 'Intezar', 'Raste mein', 'Kul waqt', 'Area', 'Rider', 'Der wala department']);
    expect(cells(LIST, '#1000 · T100')).toEqual(['Delivery', '8:12 PM', '31', '22', '43', '96', 'Gulberg', 'Rider D', 'Pizza']);
    expect(screen.getByTestId('timing-shown')).toHaveTextContent('51 mein se 1 se 50');
    expect(document.body.textContent).toContain('Customer ka naam, phone aur pata is report mein nahi.');
    expect(screen.getByRole('button', { name: 'Pichhla' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Agla' }));
    await waitFor(() => expect(screen.getByTestId('timing-shown')).toHaveTextContent('51 mein se 51 se 51'));
    expect(last(stub)).toMatchObject({ view: 'orders', cursor: 'next' });
    // An order without a token by its number; no area and no rider: "—".
    expect(cells(LIST, '#1050')).toEqual(['Dine-in', '8:12 PM', '31', '22', '43', '46', '—', '—', 'Pizza']);
    expect(screen.getByRole('button', { name: 'Agla' })).toBeDisabled();
    // The cards are still of the whole list.
    expect(screen.getByTestId('kpi-40 min ya zyada lage')).toHaveTextContent('51 orders');
    await userEvent.selectOptions(screen.getByLabelText('Kaunsa waqt'), 'Kitchen');
    await waitFor(() => expect(last(stub)).toEqual({ view: 'orders', from: '2026-12-19', to: '2026-12-19', stage: 'kitchen' }));
    await waitFor(() => expect(screen.getByLabelText('Kitne minute ya zyada')).toHaveValue('15'));
    await userEvent.clear(screen.getByLabelText('Kitne minute ya zyada'));
    await userEvent.type(screen.getByLabelText('Kitne minute ya zyada'), '25');
    await waitFor(() => expect(last(stub)).toEqual({ view: 'orders', from: '2026-12-19', to: '2026-12-19', stage: 'kitchen', over: '25' }));
    expect(await screen.findByTestId('kpi-25 min ya zyada lage')).toHaveTextContent('51 orders90 orders mein se');
    await userEvent.clear(screen.getByLabelText('Kitne minute ya zyada'));
    await userEvent.type(screen.getByLabelText('Kitne minute ya zyada'), '2000');
    expect(await screen.findByRole('alert')).toHaveTextContent('Minute 0 se 1,440 tak poora number likhein.');
  });

  it('an order opens only for a reader who may see orders', async () => {
    stubApi({ ...routes(), 'GET /api/pos/orders/o0': () => apiError(404, 'ORDER_NOT_FOUND') });
    const accountant = renderWithAuth(<TimingPage />, { role: 'ACCOUNTANT', route: '/pos/reports/timing?view=orders&from=2026-12-19&to=2026-12-19' });
    await screen.findByRole('table', { name: LIST });
    expect(defaultPermissions('ACCOUNTANT')).not.toContain('pos.order.view');
    expect(screen.queryByRole('button', { name: /kholein/ })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Order dabayein to us ki tafseel khulti hai');
    accountant.unmount();
    const stub = stubApi({ ...routes(), 'GET /api/pos/orders/o0': () => apiError(404, 'ORDER_NOT_FOUND') });
    renderWithAuth(<TimingPage />, { role: 'MANAGER', route: '/pos/reports/timing?view=orders&from=2026-12-19&to=2026-12-19' });
    await userEvent.click(await screen.findByRole('button', { name: 'Order #1000 · T100 kholein' }));
    await waitFor(() => expect(stub.calls('GET', '/api/pos/orders/o0')).toHaveLength(1));
  });

  it('on a phone the main figure stands right after the name', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: query.includes('639'), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));
    stubApi(routes());
    renderWithAuth(<TimingPage />, { role: 'MANAGER' });
    await screen.findByRole('table', { name: TYPES });
    expect(heads(TYPES).slice(0, 3)).toEqual(['Order type', 'Kul waqt', 'Orders']);
    expect(heads(BANDS).slice(0, 2)).toEqual(['Order likhne se', 'Orders']);
    await userEvent.click(screen.getByRole('button', { name: 'Department, area, rider' }));
    await screen.findByRole('table', { name: AREAS });
    expect([heads(DEPARTMENTS).slice(0, 2), heads(AREAS).slice(0, 2), heads(RIDERS).slice(0, 2)]).toEqual([['Department', 'Ausat min'], ['Area', 'Darwaze tak'], ['Rider', 'Darwaze tak']]);
    expect(cells(AREAS, 'Total')[0]).toBe('34');
    await userEvent.click(screen.getByRole('button', { name: 'Der wale orders' }));
    await screen.findByRole('table', { name: LIST });
    expect(heads(LIST).slice(0, 2)).toEqual(['Order', 'Kul waqt']);
  });

  it('print: the page with the limits said, no link; no order, no business day, more than 31 days; the CSV of the same filters', async () => {
    const csv = () => new Response('\ufeffline\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } });
    const stub = stubApi({ ...routes(), [`GET ${PATH}.csv`]: csv });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const first = renderWithAuth(<TimingPage />, { role: 'MANAGER', route: '/pos/reports/timing?view=orders&from=2026-12-01&to=2026-12-19&order_type=DELIVERY&stage=road&over=25' });
    await screen.findByRole('table', { name: LIST });
    // A range of more than one day says the day too.
    expect(cells(LIST, '#1000 · T100')[1]).toBe('19 Dec, 8:12 PM');
    await userEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('Order type: Delivery · is kaghaz par 51 mein se 1 se 50');
    expect(printed[0]).toContain('Hadein: kitchen ki aam had 15 min, delivery 40 min. Waqt ya had poori hote hi der gini jati hai');
    expect(printed[0]).not.toContain('Time limits badlein');
    expect(printed[0]).not.toContain('Order dabayein');
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(stub.calls('GET', `${PATH}.csv`)[0]!.url.search).toBe('?view=orders&from=2026-12-01&to=2026-12-19&order_type=DELIVERY&stage=road&over=25');
    first.unmount();

    stubApi(routes(params => summary(SET, params.has('order_type') ? { orders: 0 } : { days: 0, orders: 0 })));
    const none = renderWithAuth(<TimingPage />, { role: 'MANAGER' });
    expect(await screen.findByText('In dinon mein koi business day nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Order type'), 'Delivery');
    expect(await screen.findByText('Koi order nahi')).toBeInTheDocument();
    none.unmount();
    renderWithAuth(<TimingPage />, { role: 'MANAGER', route: '/pos/reports/timing?from=2026-11-01&to=2026-12-02' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Zyada se zyada 31 din.');
  });

  it('the address follows the filters; a reload shows the same', async () => {
    const stub = stubApi(routes());
    const open = (route: string) => {
      window.history.replaceState(null, '', route);
      const router = createBrowserRouter([{ path: '/pos/reports/timing', element: <TimingPage /> }, { path: '*', element: <p>Elsewhere</p> }]);
      return { router, view: render(<ToastProvider><TestAuthProvider user={fakeUser('MANAGER')}><RouterProvider router={router} /></TestAuthProvider></ToastProvider>) };
    };
    const { router, view } = open('/pos/reports/timing');
    await screen.findByRole('table', { name: TYPES });
    expect(window.location.search).toBe('');
    await userEvent.selectOptions(screen.getByLabelText('Order type'), 'Delivery');
    await userEvent.click(screen.getByRole('button', { name: 'Der wale orders' }));
    await userEvent.selectOptions(await screen.findByLabelText('Kaunsa waqt'), 'Intezar');
    await userEvent.type(screen.getByLabelText('Kitne minute ya zyada'), '9');
    await waitFor(() => expect(window.location.search).toBe('?view=orders&from=2026-12-19&to=2026-12-19&order_type=DELIVERY&stage=wait&over=9'));
    view.unmount();
    router.dispose();
    open(window.location.pathname + window.location.search);
    await screen.findByRole('table', { name: LIST });
    expect(last(stub)).toEqual({ view: 'orders', from: '2026-12-19', to: '2026-12-19', order_type: 'DELIVERY', stage: 'wait', over: '9' });
    expect([screen.getByLabelText('Order type'), screen.getByLabelText('Kaunsa waqt'), screen.getByLabelText('Kitne minute ya zyada')].map(field => (field as HTMLInputElement).value)).toEqual(['DELIVERY', 'wait', '9']);
  });
});

// --- Waiter --------------------------------------------------------------------------------------------------------

const waiter = (name: string | null, id: string | null, change: Partial<WaiterRow> = {}): WaiterRow => ({
  waiter_id: id, name, active: id === null ? null : true, orders: 18, guests: 52, sale: '18400.00', share: '39.1', per_order: '1022.22', per_guest: '353.85', discounts: '300.00', cancelled: '450.00', ...change,
});
const waiters = (change: Partial<WaitersReport> = {}): WaitersReport => ({
  from: '2026-12-19', to: '2026-12-19', days: 1, open: false, server_time: '2026-12-20T21:42:00.000000Z',
  rows: [waiter('Waiter A', 'w1'), waiter('Waiter C', 'w3', { active: false, orders: 10, guests: 0, sale: '9500.00', share: '20.2', per_order: '950.00', per_guest: null, discounts: '0.00', cancelled: '380.00' }),
    waiter(null, null, { orders: 5, guests: 12, sale: '4200.00', share: '8.9', per_order: '840.00', per_guest: '350.00', discounts: '100.00', cancelled: '0.00' })],
  total: { orders: 48, guests: 132, sale: '47000.00', share: '100.0', per_order: '979.17', per_guest: '356.06', discounts: '600.00', cancelled: '830.00' }, ...change,
});
const WAITERS = '/api/pos/reports/waiters';
const waiterRoutes = (report: WaitersReport = waiters()) => ({ 'GET /api/pos/days': () => json([{ ...DAY, business_date: '2026-12-20' }]), [`GET ${WAITERS}`]: () => json(report) });
const BY_WAITER = 'Waiter ke hisaab se';

describe('Waiter', () => {
  it('the cards and the table; a closed waiter keeps his name; "—" without guests; the note', async () => {
    const stub = stubApi(waiterRoutes());
    renderWithAuth(<WaiterSalePage />, { role: 'ACCOUNTANT' });
    expect(await screen.findByText('Sat 19 Dec 2026 · 1 din · Dine-in ke 48 orders')).toBeInTheDocument();
    expect(last(stub, WAITERS)).toEqual({ from: '2026-12-19', to: '2026-12-19' });
    expect(screen.queryByLabelText('Order type')).not.toBeInTheDocument();
    expect(screen.getByTestId('kpi-Dine-in sale')).toHaveTextContent('Rs 47,00048 orders · ausat 979');
    expect(screen.getByTestId('kpi-Mehman')).toHaveTextContent('132fi mehman Rs 356');
    expect(screen.getByTestId('kpi-Sab se zyada sale')).toHaveTextContent('Waiter ARs 18,400 · 39.1%');
    expect(screen.getByTestId('kpi-Waiter nahi likha')).toHaveTextContent('5 ordersRs 4,200 · 8.9%');
    expect(heads(BY_WAITER)).toEqual(['Waiter', 'Orders', 'Mehman', 'Sale Rs', '% sale', 'Fi order', 'Fi mehman', 'Discount', 'Cancel hue items']);
    expect(cells(BY_WAITER, 'Waiter A')).toEqual(['18', '52', '18,400', '39.1', '1,022', '354', '300', '450']);
    expect(cells(BY_WAITER, 'Waiter C (band)')).toEqual(['10', '0', '9,500', '20.2', '950', '—', '0', '380']);
    expect(cells(BY_WAITER, 'Waiter nahi likha')).toEqual(['5', '12', '4,200', '8.9', '840', '350', '100', '0']);
    expect(cells(BY_WAITER, 'Total')).toEqual(['48', '132', '47,000', '100', '979', '356', '600', '830']);
    expect(document.body.textContent).toContain('total Sale report ke Dine-in ke barabar hai');
    await userEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('Waiter ke hisaab se sale');
    expect(printed[0]).not.toContain('Waiter dabayein');
  });

  it('a waiter opens Item sale for that waiter; "Waiter nahi likha" for the orders without one; the filter can be dropped', async () => {
    const itemsReport = (params: URLSearchParams) => ({
      view: params.get('view'), from: '2026-12-19', to: '2026-12-19', order_type: null, days: 1, open: false, columns: [], category_options: [], department_options: [], server_time: '2026-12-20T21:42:00.000000Z',
      groups: [{ category_id: 'c1', name: 'Burgers', departments: ['Fast food'], quantity: 2, quantity_share: '100.0', amount: '700.00', amount_share: '100.0', quantities: [], amounts: [],
        rows: [{ key: 'i1', kind: 'ITEM', name: 'Zinger', size: null, departments: ['Fast food'], price: '350.00', quantity: 2, quantity_share: '100.0', amount: '700.00', amount_share: '100.0', quantities: [], amounts: [] }] }],
      total: { quantity: 2, quantity_share: '100.0', amount: '700.00', amount_share: '100.0', quantities: [], amounts: [], orders: 1, addon_quantity: 0 }, most_sold: null, most_earned: null,
      waiter: params.get('waiter_id') === null ? null : params.get('waiter_id') === 'none' ? { id: null, name: null } : { id: 'w1', name: 'Waiter A' },
    });
    const stub = stubApi({ ...waiterRoutes(), 'GET /api/pos/reports/items': (call: { url: URL }) => json(itemsReport(call.url.searchParams)) });
    window.history.replaceState(null, '', '/pos/reports/waiters?from=2026-12-18&to=2026-12-19');
    const router = createBrowserRouter([{ path: '/pos/reports/waiters', element: <WaiterSalePage /> }, { path: '/pos/reports/items', element: <ItemSalePage /> }]);
    render(<ToastProvider><TestAuthProvider user={fakeUser('MANAGER')}><RouterProvider router={router} /></TestAuthProvider></ToastProvider>);
    expect(await screen.findByRole('link', { name: 'Waiter nahi likha' })).toHaveAttribute('href', '/pos/reports/items?view=item&from=2026-12-18&to=2026-12-19&waiter_id=none');
    await userEvent.click(screen.getByRole('link', { name: 'Waiter A' }));
    expect(await screen.findByTestId('waiter-filter')).toHaveTextContent('Waiter: Waiter ASirf is ke Dine-in orders ke items.');
    expect(last(stub, '/api/pos/reports/items')).toEqual({ view: 'item', from: '2026-12-18', to: '2026-12-19', waiter_id: 'w1' });
    // Not the whole sale any more: the Z-report sentence is not said.
    expect(document.body.textContent).not.toContain('Z-report ke "Items" ke barabar');
    await userEvent.click(screen.getByRole('button', { name: 'Sab orders dikhayein' }));
    await waitFor(() => expect(last(stub, '/api/pos/reports/items')).toEqual({ view: 'item', from: '2026-12-18', to: '2026-12-19' }));
    expect(screen.queryByTestId('waiter-filter')).not.toBeInTheDocument();
    expect(window.location.search).toBe('?view=item&from=2026-12-18&to=2026-12-19');
    router.dispose();
  });

  it('on a phone the sale stands right after the name; no dine-in order; no business day; the CSV', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: query.includes('639'), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));
    const csv = () => new Response('\ufeffline\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } });
    const stub = stubApi({ ...waiterRoutes(), [`GET ${WAITERS}.csv`]: csv });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const phone = renderWithAuth(<WaiterSalePage />, { role: 'MANAGER', route: '/pos/reports/waiters?from=2026-12-01&to=2026-12-19' });
    await screen.findByRole('table', { name: BY_WAITER });
    expect(heads(BY_WAITER).slice(0, 3)).toEqual(['Waiter', 'Sale Rs', 'Orders']);
    expect(cells(BY_WAITER, 'Total').slice(0, 2)).toEqual(['47,000', '48']);
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(stub.calls('GET', `${WAITERS}.csv`)[0]!.url.search).toBe('?from=2026-12-01&to=2026-12-19');
    phone.unmount();
    stubApi(waiterRoutes(waiters({ rows: [], total: { orders: 0, guests: 0, sale: '0.00', share: null, per_order: null, per_guest: null, discounts: '0.00', cancelled: '0.00' } })));
    const empty = renderWithAuth(<WaiterSalePage />, { role: 'MANAGER' });
    expect(await screen.findByText('Dine-in ka koi order nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    empty.unmount();
    stubApi(waiterRoutes(waiters({ days: 0, rows: [] })));
    renderWithAuth(<WaiterSalePage />, { role: 'MANAGER' });
    expect(await screen.findByText('In dinon mein koi business day nahi')).toBeInTheDocument();
  });
});

// --- Waqt ki hadein -------------------------------------------------------------------------------------------------

describe('Time limits', () => {
  const SETTINGS = '/api/pos/settings';
  const saved = { late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 };
  const settingRoutes = (start = saved) => ({ [`GET ${SETTINGS}`]: () => json(start), [`PATCH ${SETTINGS}`]: (call: { body: unknown }) => json({ ...start, ...(call.body as object) }) });

  it('both limits as saved (40 and 15 at the start); the kitchen field warns about the kitchen screens; only the changed key is sent', async () => {
    const stub = stubApi(settingRoutes());
    renderWithAuth(<PosTimeLimitsPage />, { role: 'MANAGER', route: '/pos-setup/time-limits' });
    const delivery = await screen.findByLabelText(/Delivery ki had/);
    expect(delivery).toHaveValue('40');
    expect(delivery).toBeRequired();
    expect(screen.getByLabelText(/Kitchen ki had/)).toHaveValue('15');
    expect(document.body.textContent).not.toMatch(/set nahi|khali/);
    expect(screen.getByTestId('kitchen-limit-warning')).toHaveTextContent('Jis item ka apna tayyari ka waqt nahi likha, woh is had ke baad kitchen ki screens par laal ho jata hai. Counter ki Dine-in list par order isi had ke baad laal hota hai.');
    expect(screen.getByRole('button', { name: 'Save karein' })).toBeDisabled();
    await userEvent.clear(delivery);
    await userEvent.type(delivery, '45');
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(stub.calls('PATCH', SETTINGS)).toHaveLength(1));
    expect(stub.calls('PATCH', SETTINGS)[0]!.body).toEqual({ delivery_limit_minutes: 45 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save karein' })).toBeDisabled());
    expect(screen.getByRole('link', { name: 'Kitchen & delivery time (report)' })).toHaveAttribute('href', '/pos/reports/timing');
  });

  it('delivery 5 to 240 and never empty; the kitchen limit 1 to 240 and required; both at once', async () => {
    const stub = stubApi(settingRoutes());
    renderWithAuth(<PosTimeLimitsPage />, { role: 'OWNER', route: '/pos-setup/time-limits' });
    const delivery = await screen.findByLabelText(/Delivery ki had/);
    const kitchen = screen.getByLabelText(/Kitchen ki had/);
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    for (const bad of ['4', '241', '2.5', 'chalees', '']) {
      await userEvent.clear(delivery);
      if (bad) await userEvent.type(delivery, bad);
      await save();
      expect(screen.getByText('5 se 240 tak poora number likhein.')).toBeInTheDocument();
    }
    await userEvent.clear(delivery);
    await userEvent.type(delivery, '45');
    for (const bad of ['0', '241', '']) {
      await userEvent.clear(kitchen);
      if (bad) await userEvent.type(kitchen, bad);
      await save();
      expect(screen.getByText('1 se 240 tak poora number likhein.')).toBeInTheDocument();
    }
    expect(stub.calls('PATCH', SETTINGS)).toHaveLength(0);
    await userEvent.type(kitchen, '20');
    await save();
    await waitFor(() => expect(stub.calls('PATCH', SETTINGS)).toHaveLength(1));
    expect(stub.calls('PATCH', SETTINGS)[0]!.body).toEqual({ late_after_minutes: 20, delivery_limit_minutes: 45 });
  });

  it('a refused save stays on the screen; without pos.setup no access and no read', async () => {
    const stub = stubApi({ ...settingRoutes(), [`PATCH ${SETTINGS}`]: () => apiError(403, 'FORBIDDEN', 'You do not have permission') });
    const manager = renderWithAuth(<PosTimeLimitsPage />, { role: 'MANAGER', route: '/pos-setup/time-limits' });
    await userEvent.clear(await screen.findByLabelText(/Delivery ki had/));
    await userEvent.type(screen.getByLabelText(/Delivery ki had/), '50');
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Hadein save nahi huin');
    expect(screen.getByLabelText(/Delivery ki had/)).toHaveValue('50');
    manager.unmount();
    const before = stub.calls('GET', SETTINGS).length;
    renderWithAuth(<PosTimeLimitsPage />, { role: 'ACCOUNTANT', route: '/pos-setup/time-limits' });
    expect(screen.getByText("You don't have access to Time limits")).toBeInTheDocument();
    expect(stub.calls('GET', SETTINGS)).toHaveLength(before);
  });
});

it('no access without pos.report.view; the page titles', () => {
  stubApi({ 'GET /api/pos/days': () => json([DAY]) });
  const timing = renderWithAuth(<TimingPage />, { role: 'CASHIER', permissions: CASHIER_CODES.filter(code => code !== 'pos.report.view') });
  expect(screen.getByText("You don't have access to Kitchen & delivery time")).toBeInTheDocument();
  timing.unmount();
  renderWithAuth(<WaiterSalePage />, { role: 'CASHIER', permissions: CASHIER_CODES.filter(code => code !== 'pos.report.view') });
  expect(screen.getByText("You don't have access to Waiter")).toBeInTheDocument();
  expect(getBreadcrumb('/pos/reports/timing')).toEqual({ title: 'Kitchen & delivery time', crumbs: ['Sale reports', 'Kitchen & delivery time'] });
  expect(getBreadcrumb('/pos/reports/waiters')).toEqual({ title: 'Waiter', crumbs: ['Sale reports', 'Waiter'] });
  expect(getBreadcrumb('/pos-setup/time-limits')).toEqual({ title: 'Time limits', crumbs: ['Settings', 'POS setup', 'Time limits'] });
});
