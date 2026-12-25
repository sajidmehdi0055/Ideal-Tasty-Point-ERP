import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import { fakeUser, renderWithAuth, TestAuthProvider } from '../../../test/auth';
import { CASHIER_CODES } from '../../../test/permissions';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { depthClass, hourShort, hoursText, hourText } from '../reports/hour-parts';
import type { Compared, HourFigures, HourItemRow, HourItems, HourRow, HourSale, HoursReport, HourUsual, UsualRow } from '../reports/hour-sales-types';
import { HourSalePage } from '../reports/HourSalePage';
import { columnBlocks } from '../reports/item-sales-parts';
import { DAY } from './pos2-fixtures';

/* Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md): Ghante ke hisaab se. */

const PATH = '/api/pos/reports/hours';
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

const HEAD = { from: '2026-12-19', to: '2026-12-19', order_type: null, days: 1, open: false, server_time: '2026-12-20T21:42:00.000000Z' };
const figures = (orders: number, sale: string, share: string, amounts: string[], per_day: string | null = null): HourFigures => ({ orders, sale, share, average: orders ? '1000.40' : null, per_day, amounts });
const hour = (at: number, ...rest: Parameters<typeof figures>): HourRow => ({ hour: at, ...figures(...rest) });
const TYPES = ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'].map(key => ({ key, open: false }));
const saleRows = [hour(23, 3, '3000.00', '60.0', ['1000.00', '0.00', '2000.00', '0.00', '0.00']), hour(0, 0, '0.00', '0.0', ['0.00', '0.00', '0.00', '0.00', '0.00']), hour(1, 2, '2000.50', '40.0', ['0.00', '2000.50', '0.00', '0.00', '0.00'])];
const saleReport = (change: Partial<HourSale> = {}): HourSale => ({
  ...HEAD, view: 'order_type', columns: TYPES, rows: saleRows, total: figures(5, '5000.50', '100.0', ['1000.00', '2000.50', '2000.00', '0.00', '0.00']),
  busiest: saleRows[0]!, quietest: saleRows[2]!, rush: { first: 23, last: 2, sale: '5000.50', share: '100.0' }, best_day: null, ...change,
});
const compared = (change: Partial<Compared> = {}): Compared => ({ orders: 2, usual_orders: '2.5', orders_change: '-20.0', sale: '1000.00', usual_sale: '1300.60', difference: '-300.60', change: '-23.1', ...change });
const usualRow = (at: number, change: Partial<UsualRow> = {}): UsualRow => ({ hour: at, ...compared(), so_far: '1000.00', usual_so_far: '1300.60', so_far_change: '-23.1', ...change });
const usualRows = [usualRow(9), usualRow(10, { orders: null, orders_change: null, sale: null, difference: null, change: null, so_far: null, usual_so_far: '2601.20', so_far_change: null })];
const usualReport = (change: Partial<HourUsual> = {}): HourUsual => ({
  ...HEAD, view: 'usual', rows: usualRows, total: compared({ usual_sale: '2601.20', difference: '-1601.20', change: '-61.6' }), so_far: compared(), usual_dates: ['2026-11-21', '2026-11-28', '2026-12-05', '2026-12-12'],
  current_hour: null, best: null, worst: usualRows[0]!, ...change,
});
const itemRow = (key: string, name: string, kind: HourItemRow['kind'], quantities: number[], amounts: string[], quantity: number, amount: string): HourItemRow =>
  ({ key, category_id: 'c1', kind, name, category_name: 'Burgers', departments: ['Fast food'], quantity, quantity_share: null, amount, amount_share: null, quantities, amounts });
const itemsReport = (params: URLSearchParams): HourItems => ({
  ...HEAD, view: params.get('view') as 'category' | 'item', measure: params.get('measure') === 'quantity' ? 'quantity' : 'amount', hours: [11, 12],
  rows: params.get('view') === 'category' ? [itemRow('c1', 'Burgers', 'CATEGORY', [1, 9], ['100.00', '1000.00'], 10, '1100.00')]
    : [itemRow('i1', 'Zinger', 'ITEM', [1, 9], ['100.00', '900.00'], 10, '1000.00'), itemRow('a1', 'Cheese', 'ADDON', [0, 4], ['0.00', '100.00'], 4, '100.00')],
  total: { quantity: 10, quantity_share: '100.0', amount: '1100.00', amount_share: '100.0', quantities: [1, 9], amounts: ['100.00', '1000.00'], orders: 7, addon_quantity: 4 },
  category_options: [{ id: 'c1', name: 'Burgers' }], department_options: [{ id: 'd1', name: 'Fast food' }],
  top: { name: 'Burgers', quantity: 10, amount: '1100.00', hour: 12 }, busiest: { hour: 12, quantity: 9, amount: '1000.00' },
});
const answer = (params: URLSearchParams): HoursReport => {
  const view = params.get('view');
  return view === 'usual' ? usualReport() : view === 'category' || view === 'item' ? itemsReport(params) : saleReport();
};
const routes = (report: (params: URLSearchParams) => HoursReport = answer) => ({ 'GET /api/pos/days': () => json([{ ...DAY, business_date: '2026-12-20' }]), [`GET ${PATH}`]: (call: { url: URL }) => json(report(call.url.searchParams)) });
const last = (stub: ReturnType<typeof stubApi>) => Object.fromEntries(stub.calls('GET', PATH).at(-1)!.url.searchParams);
const table = (name: string) => screen.getByRole('table', { name });
const cells = (name: string, header: string | RegExp) => [...within(table(name)).getByRole('rowheader', { name: header }).closest('tr')!.querySelectorAll('td')].map(cell => cell.textContent);
const heads = (name: string) => within(table(name)).getAllByRole('columnheader').map(cell => cell.textContent);
const BY_TYPE = 'Har ghanta, order type ke hisaab se (Rs)';

describe('Ghante ke hisaab se', () => {
  it('opens on yesterday by order type: cards, chart with the figures on hover, the table over midnight, the notes', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<HourSalePage />, { role: 'MANAGER' });
    expect(await screen.findByText('Sat 19 Dec 2026 · 1 din · 5 orders')).toBeInTheDocument();
    expect(last(stub)).toEqual({ view: 'order_type', from: '2026-12-19', to: '2026-12-19' });
    expect(heads(BY_TYPE)).toEqual(['Waqt', 'Dine-in', 'Takeaway', 'Delivery', 'Market Delivery', 'Car Service', 'Sale', '% sale', 'Orders', 'Ausat']);
    expect(within(table(BY_TYPE)).getAllByRole('rowheader').map(x => x.textContent)).toEqual(['11 PM–12 AM', '12–1 AM', '1–2 AM', 'Total']);
    expect(cells(BY_TYPE, '11 PM–12 AM')).toEqual(['1,000', '0', '2,000', '0', '0', '3,000', '60.0', '3', '1,000']);
    expect(cells(BY_TYPE, '12–1 AM').slice(-4)).toEqual(['0', '0.0', '0', '—']);
    expect(cells(BY_TYPE, 'Total')).toEqual(['1,000', '2,000.50', '2,000', '0', '0', '5,000.50', '100', '5', '1,000']);
    expect(screen.getByTestId('kpi-Sab se masroof ghanta')).toHaveTextContent('11 PM–12 AMRs 3,000 · 3 orders');
    expect(screen.getByTestId('kpi-Rush ke 4 ghante')).toHaveTextContent('11 PM–3 AMRs 5,000.50 · 100.0% sale');
    expect(within(screen.getByRole('img', { name: /Har ghante ki sale; sab se zyada 11 PM–12 AM/ })).getByTitle('1–2 AM: Rs 2,000.50 · 2 orders')).toBeInTheDocument();
    expect(screen.getByTestId('hour-note')).toHaveTextContent('jis waqt order likha gaya');
  });

  it('against a usual day: one day, the later hours of an open day without figures, green and red', async () => {
    const stub = stubApi(routes(params => (params.get('view') === 'usual' ? usualReport({ open: true, current_hour: 9 }) : saleReport())));
    renderWithAuth(<HourSalePage />, { role: 'MANAGER', route: '/pos/reports/hours?from=2026-12-13&to=2026-12-19' });
    await userEvent.click(await screen.findByRole('button', { name: 'Aam din se muqabla' }));
    const name = 'Har ghanta, aam Saturday ke muqable mein';
    await screen.findByRole('table', { name });
    expect(last(stub)).toEqual({ view: 'usual', from: '2026-12-19', to: '2026-12-19' });
    expect(screen.queryByLabelText('Muddat')).not.toBeInTheDocument();
    expect(cells(name, /^9–10 AM/)).toEqual(['2', '2.5', '1,000', '1,301', '−301', '−23.1%', '1,000', '1,301', '−23.1%']);
    expect(cells(name, '10–11 AM')).toEqual(['—', '2.5', '—', '1,301', '—', '—', '—', '2,601', '—']);
    expect(within(table(name)).getByText('−301')).toHaveClass('text-danger-700');
    expect(screen.getByTestId('kpi-Sale')).toHaveTextContent('Rs 1,000aam din 10 AM tak 1,301 · −23.1%');
    expect(screen.getByTestId('kpi-Aam din se sab se behtar')).toHaveTextContent('—');
    expect(screen.getByTestId('usual-note')).toHaveTextContent('Aam Saturday = pichle 4 Saturday ka ausat (21 Nov, 28 Nov, 5 Dec, 12 Dec 2026).');
    expect(screen.getByText(/"Ab tak farq" dekhein, poore din ka total nahi/)).toHaveTextContent('Jo ghanta abhi chal raha hai woh aam din mein poora gina gaya hai');
    await userEvent.clear(screen.getByLabelText('Kaunsa din'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Din chunein.');
    await userEvent.type(screen.getByLabelText('Kaunsa din'), '2026-12-05');
    await waitFor(() => expect(last(stub)).toEqual({ view: 'usual', from: '2026-12-05', to: '2026-12-05' }));
  });

  it('fewer days held are named; none held is "—" and no percentage', async () => {
    stubApi(routes(() => usualReport({ usual_dates: ['2026-12-05', '2026-12-12'] })));
    const two = renderWithAuth(<HourSalePage />, { role: 'MANAGER', route: '/pos/reports/hours?view=usual&from=2026-12-19&to=2026-12-19' });
    expect(await screen.findByTestId('usual-note')).toHaveTextContent('pichle 4 hafton mein sirf 2 Saturday khula tha, un ka ausat (5 Dec, 12 Dec 2026)');
    two.unmount();
    const none = { usual_orders: null, orders_change: null, usual_sale: null, difference: null, change: null };
    stubApi(routes(() => usualReport({ usual_dates: [], worst: null, total: compared(none), so_far: compared(none), rows: [usualRow(9, { ...none, usual_so_far: null, so_far_change: null })] })));
    renderWithAuth(<HourSalePage />, { role: 'MANAGER', route: '/pos/reports/hours?view=usual&from=2026-12-19&to=2026-12-19' });
    expect(await screen.findByTestId('usual-note')).toHaveTextContent('koi Saturday khula nahi tha');
    expect(cells('Har ghanta, aam Saturday ke muqable mein', '9–10 AM')).toEqual(['2', '—', '1,000', '—', '—', '—', '1,000', '—', '—']);
    expect(screen.getByTestId('kpi-Sale')).toHaveTextContent('aam din ka hisaab nahi');
  });

  it('category: shaded cells, Rs or quantity; an item\'s filters never go to another view', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<HourSalePage />, { role: 'MANAGER', route: '/pos/reports/hours?view=category&from=2026-12-19&to=2026-12-19' });
    const name = 'Kaunsi category kis ghante bikti hai (Rs)';
    await screen.findByRole('table', { name });
    expect(heads(name)).toEqual(['Category', '11 AM', '12 PM', 'Total']);
    expect(cells(name, /^Burgers/)).toEqual(['100', '1,000', '1,100']);
    expect(within(table(name)).getAllByText('1,000')[0]).toHaveClass('bg-primary-600', 'text-white');
    for (const note of ['category-note', 'addon-note', 'unpaid-note', 'hour-note']) expect(screen.getByTestId(note)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Dikhana kya hai'), 'Tadaad');
    await userEvent.selectOptions(screen.getByLabelText('Department'), 'Fast food');
    await waitFor(() => expect(last(stub)).toEqual({ view: 'category', from: '2026-12-19', to: '2026-12-19', department_id: 'd1', measure: 'quantity' }));
    const quantity = 'Kaunsi category kis ghante bikti hai (tadaad)';
    await screen.findByRole('table', { name: quantity });
    expect(cells(quantity, /^Burgers/)).toEqual(['1', '9', '10']);
    expect(screen.getByTestId('kpi-Kitna bika')).toHaveTextContent('10add-on alag: 4');
    await userEvent.click(screen.getByRole('button', { name: 'Order type' }));
    await screen.findByRole('table', { name: BY_TYPE });
    expect(last(stub)).toEqual({ view: 'order_type', from: '2026-12-19', to: '2026-12-19' });
  });

  it('every day its own column; on paper ten days a table, a table of one day names it once', async () => {
    const columns = Array.from({ length: 11 }, (_, i) => ({ key: `2026-12-${String(i + 1).padStart(2, '0')}`, open: i === 10 }));
    const amounts = columns.map((_, i) => `${i}.00`);
    const row = hour(20, 9, '55.00', '100.0', amounts, '5.00');
    stubApi(routes(() => saleReport({ view: 'day', from: '2026-12-01', to: '2026-12-11', days: 11, open: true, columns, rows: [row], total: figures(9, '55.00', '100.0', amounts, '5.00'), busiest: row, best_day: { date: '2026-12-11', sale: '10.00' } })));
    renderWithAuth(<HourSalePage />, { role: 'MANAGER', route: '/pos/reports/hours?view=day&from=2026-12-01&to=2026-12-11' });
    const name = 'Har din ka har ghanta (Rs)';
    await screen.findByRole('table', { name });
    expect(heads(name).slice(-3)).toEqual(['Fri 11 (ab tak)', 'Total', 'Rozana ausat']);
    expect(cells(name, '8–9 PM').slice(-3)).toEqual(['10', '55', '5']);
    expect(screen.getByTestId('kpi-Sab se bari sale')).toHaveTextContent('Fri 11 DecRs 10');
    await userEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toMatch(/\(Rs\) · Tue 1 Dec se Thu 10 Dec.*\(Rs\) · Fri 11 DecWaqt/);
    expect(printed[0]).toContain('Ghanta = jis waqt order likha gaya');
    expect(columnBlocks(columns, true).map(block => block.title)).toEqual([' · Tue 1 Dec se Thu 10 Dec', ' · Fri 11 Dec']);
  });

  it('on a phone the sale stands right after the hour', async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: query.includes('639'), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));
    stubApi(routes());
    renderWithAuth(<HourSalePage />, { role: 'MANAGER' });
    await screen.findByRole('table', { name: BY_TYPE });
    expect(heads(BY_TYPE).slice(0, 3)).toEqual(['Waqt', 'Sale', 'Dine-in']);
    expect(cells(BY_TYPE, 'Total').slice(0, 2)).toEqual(['5,000.50', '1,000']);
    await userEvent.click(screen.getByRole('button', { name: 'Aam din se muqabla' }));
    await waitFor(() => expect(heads('Har ghanta, aam Saturday ke muqable mein').slice(0, 4)).toEqual(['Waqt', 'Sale Rs', 'Aam sale', 'Farq %']));
  });

  it('no order; no business day; more than 31 days; CSV of the same filters', async () => {
    const stub = stubApi({ ...routes(params => saleReport({ rows: [], days: params.has('order_type') ? 1 : 0 })), [`GET ${PATH}.csv`]: () => new Response('\ufeffhour\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
    const none = renderWithAuth(<HourSalePage />, { role: 'MANAGER' });
    expect(await screen.findByText('In dinon mein koi business day nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Order type'), 'Delivery');
    expect(await screen.findByText('Koi order nahi')).toBeInTheDocument();
    none.unmount();
    const long = renderWithAuth(<HourSalePage />, { role: 'MANAGER', route: '/pos/reports/hours?view=day&from=2026-11-01&to=2026-12-02' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Zyada se zyada 31 din.');
    long.unmount();
    expect(stub.calls('GET', `${PATH}.csv`)).toHaveLength(0);
    const again = stubApi({ ...routes(), [`GET ${PATH}.csv`]: () => new Response('\ufeffhour\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderWithAuth(<HourSalePage />, { role: 'MANAGER', route: '/pos/reports/hours?view=item&from=2026-12-01&to=2026-12-02&category_id=c1&measure=quantity' });
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(again.calls('GET', `${PATH}.csv`)[0]!.url.search).toBe('?view=item&from=2026-12-01&to=2026-12-02&category_id=c1&measure=quantity');
  });
});

it('the address follows the filters; a category opens its items; Back; a reload', async () => {
  const stub = stubApi(routes());
  const open = (route: string) => {
    window.history.replaceState(null, '', route);
    const router = createBrowserRouter([{ path: '/pos/reports/hours', element: <HourSalePage /> }, { path: '*', element: <p>Elsewhere</p> }]);
    return { router, view: render(<ToastProvider><TestAuthProvider user={fakeUser('MANAGER')}><RouterProvider router={router} /></TestAuthProvider></ToastProvider>) };
  };
  const { router, view } = open('/pos/reports/hours');
  await screen.findByRole('table', { name: BY_TYPE });
  expect(window.location.search).toBe('');
  await userEvent.selectOptions(screen.getByLabelText('Order type'), 'Delivery');
  await userEvent.click(screen.getByRole('button', { name: 'Category' }));
  await waitFor(() => expect(window.location.search).toBe('?view=category&from=2026-12-19&to=2026-12-19&order_type=DELIVERY'));
  await userEvent.click(await screen.findByRole('link', { name: 'Burgers' }));
  const items = 'Kaunsa item kis ghante bikta hai (Rs)';
  await screen.findByRole('table', { name: items });
  expect(last(stub)).toEqual({ view: 'item', from: '2026-12-19', to: '2026-12-19', order_type: 'DELIVERY', category_id: 'c1' });
  expect(within(table(items)).getAllByRole('rowheader').map(x => x.textContent)).toEqual(['ZingerBurgers', 'CheeseBurgers · Add-on', 'Total']);
  await router.navigate(-1);
  await screen.findByRole('table', { name: 'Kaunsi category kis ghante bikti hai (Rs)' });
  expect(last(stub)).toEqual({ view: 'category', from: '2026-12-19', to: '2026-12-19', order_type: 'DELIVERY' });
  view.unmount();
  router.dispose();
  open(window.location.pathname + window.location.search);
  await screen.findByRole('table', { name: 'Kaunsi category kis ghante bikti hai (Rs)' });
  expect(screen.getByLabelText('Order type')).toHaveValue('DELIVERY');
});

it('hours and shades; no access without pos.report.view; the page title', () => {
  expect([0, 9, 11, 12, 23].map(hourText)).toEqual(['12–1 AM', '9–10 AM', '11 AM–12 PM', '12–1 PM', '11 PM–12 AM']);
  expect([hoursText(18, 21), hoursText(22, 1), hourShort(0), hourShort(12)]).toEqual(['6–10 PM', '10 PM–2 AM', '12 AM', '12 PM']);
  expect([0, 10, 20, 40, 65].map(value => depthClass(value, 100).split(' ')[0])).toEqual(['text-ink-secondary', 'bg-primary-600/8', 'bg-primary-600/20', 'bg-primary-600/40', 'bg-primary-600']);
  stubApi({ 'GET /api/pos/days': () => json([DAY]) });
  renderWithAuth(<HourSalePage />, { role: 'CASHIER', permissions: CASHIER_CODES.filter(code => code !== 'pos.report.view') });
  expect(screen.getByText("You don't have access to Ghante ke hisaab se")).toBeInTheDocument();
  expect(getBreadcrumb('/pos/reports/hours').title).toBe('Ghante ke hisaab se');
});
