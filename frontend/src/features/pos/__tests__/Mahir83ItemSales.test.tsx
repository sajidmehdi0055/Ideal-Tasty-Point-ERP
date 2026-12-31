import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { ToastProvider } from '../../../design-system/components';
import { fakeUser, renderWithAuth, TestAuthProvider } from '../../../test/auth';
import { CASHIER_CODES } from '../../../test/permissions';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { CategorySalePage } from '../reports/CategorySalePage';
import { columnBlocks, columnLabel } from '../reports/item-sales-parts';
import type { CategoriesReport, CategoryRow, Figures, ItemGroup, ItemRow, ItemsReport } from '../reports/item-sales-types';
import { ItemSalePage } from '../reports/ItemSalePage';
import { SaleReportPage } from '../reports/SaleReportPage';
import type { SaleReport } from '../reports/sales-list-types';
import { DAY } from './pos2-fixtures';

/* Mahir 8.3 (docs/engineering/mahir-8.3-item-sale-contract.md): Item sale, Category aur department, the address of the Sale report. */

const CATEGORY_NOTE = 'Category aaj ke menu ke mutabiq hai. Item ki category badli ho to us ki purani sale bhi nayi category mein dikhti hai.';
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

const fig = (quantity: number, quantity_share: string | null, amount: string, amount_share: string | null, split: Partial<Figures> = {}): Figures =>
  ({ quantity, quantity_share, amount, amount_share, quantities: [], amounts: [], ...split });
const row = (key: string, name: string, figures: Figures, change: Partial<ItemRow> = {}): ItemRow =>
  ({ key, kind: 'ITEM', name, size: 'Regular', only_size: true, departments: ['Fast food'], price: '100.00', ...figures, ...change });
const group = (category_id: string, name: string, figures: Figures, rows: ItemRow[]): ItemGroup => ({ category_id, name, departments: ['Fast food'], ...figures, rows });
const HEAD = {
  from: '2026-12-19', to: '2026-12-19', order_type: null, days: 1, open: false, columns: [],
  category_options: [{ id: 'c1', name: 'Burgers' }, { id: 'c2', name: 'Deals' }], department_options: [{ id: 'd1', name: 'Fast food' }], server_time: '2026-12-20T21:42:00.000000Z',
};
const itemsReport = (change: Partial<ItemsReport> = {}): ItemsReport => ({
  ...HEAD, view: 'size',
  groups: [
    group('c1', 'Burgers', fig(80, '94.1', '25000.00', '83.3'), [
      row('s1', 'Zinger burger', fig(50, '58.8', '17777.50', '59.3'), { price: '355.55' }),
      row('s2', 'Shawarma', fig(30, '35.3', '6000.00', '20.0'), { size: 'Large', only_size: false, price: '200.00' }),
      row('a1', 'Cheese slice', fig(12, null, '1222.50', '4.1'), { kind: 'ADDON', size: null, only_size: false }),
      row('a2', 'Dip', fig(3, null, '0.00', '0.0'), { kind: 'ADDON', size: null, only_size: false, price: '0.00' }),
    ]),
    group('c2', 'Deals', { ...fig(5, '5.9', '5000.00', '16.7') }, [row('s3', 'Burger duo', fig(5, '5.9', '5000.00', '16.7'), { kind: 'DEAL', size: 'Deal', departments: [null], price: '1000.00' })]),
  ],
  total: { ...fig(85, '100.0', '30000.00', '100.0'), orders: 60, addon_quantity: 15 },
  most_sold: { name: 'Zinger burger', quantity: 50, amount: '17777.50', share: '58.8' }, most_earned: { name: 'Shawarma', quantity: 30, amount: '6000.00', share: '20.0' }, ...change,
});
const days = () => json([{ ...DAY, business_date: '2026-12-20' }]);
const table = (name: string | RegExp) => screen.getByRole('table', { name });
const cells = (name: string | RegExp, header: string | RegExp) => [...within(table(name)).getByRole('rowheader', { name: header }).closest('tr')!.querySelectorAll('td')].map(cell => cell.textContent);
const heads = (name: string | RegExp) => within(table(name)).getAllByRole('columnheader').map(cell => cell.textContent);
const paramsOf = (call: { url: URL }) => Object.fromEntries(call.url.searchParams);

describe('Item sale', () => {
  const PATH = '/api/pos/reports/items';
  const routes = (report: (params: URLSearchParams) => ItemsReport = () => itemsReport()) => ({ 'GET /api/pos/days': days, [`GET ${PATH}`]: (call: { url: URL }) => json(report(call.url.searchParams)) });
  const last = (stub: ReturnType<typeof stubApi>) => paramsOf(stub.calls('GET', PATH).at(-1)!);

  it('opens on the business day still open, also after its midnight, by item and size: cards, subtotals, add-ons as marked rows, the notes', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<ItemSalePage />, { role: 'MANAGER' });
    expect(await screen.findByText('Sat 19 Dec 2026 · 1 din · 60 orders')).toBeInTheDocument();
    // PKQ-231: "Aaj" is the open business day (20 Dec), not the calendar day and not yesterday.
    expect(last(stub)).toEqual({ view: 'size', from: '2026-12-20', to: '2026-12-20' });
    expect(screen.getByLabelText('Muddat')).toHaveDisplayValue('Aaj (ab tak)');
    const name = 'Category, item aur size';
    expect(heads(name)).toEqual(['Item', 'Size', 'Department', 'Tadaad', '% tadaad', 'Qeemat', 'Rs', '% Rs']);
    expect(within(table(name)).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['Burgers', 'Zinger burger', 'Shawarma', 'Cheese slice', 'Dip', 'Deals', 'Burger duo', 'Total']);
    expect(cells(name, 'Burgers')).toEqual(['', 'Fast food', '80', '94.1', '', '25,000', '83.3']);
    expect(cells(name, 'Zinger burger')).toEqual(['—', 'Fast food', '50', '58.8', '356', '17,777.50', '59.3']);
    expect(cells(name, 'Shawarma')[0]).toBe('Large');
    expect(cells(name, 'Cheese slice')).toEqual(['Add-on', 'Fast food', '12', '—', '100', '1,222.50', '4.1']);
    expect(cells(name, 'Burger duo').slice(0, 2)).toEqual(['Deal', 'Deals']);
    expect(cells(name, 'Total')).toEqual(['', '', '85', '100', '', '30,000', '100']);
    expect(screen.getByTestId('kpi-Kitna bika')).toHaveTextContent('Kitna bika853 lines, 2 categories · add-on alag: 15');
    expect(screen.getByTestId('kpi-Sab se zyada bika')).toHaveTextContent('Zinger burger50 · 58.8% tadaad');
    expect(screen.getByTestId('kpi-Sab se zyada kamaya')).toHaveTextContent('ShawarmaRs 6,000 · 20.0% sale');
    expect(screen.getByTestId('category-note')).toHaveTextContent(CATEGORY_NOTE);
    expect(screen.getByTestId('addon-note')).toHaveTextContent('tadaad kisi total mein nahi');
    expect(screen.getByTestId('unpaid-note')).toHaveTextContent('Orders mein woh orders bhi hain jo abhi paid nahi hue.');
    expect(screen.queryByTestId('name-note')).not.toBeInTheDocument();
  });

  it('the filters go to the server together; the name after a pause; the choices stay while it loads', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<ItemSalePage />, { role: 'MANAGER' });
    await screen.findByRole('table');
    await userEvent.selectOptions(screen.getByLabelText('Department'), 'Deals');
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'Burgers');
    await userEvent.selectOptions(screen.getByLabelText('Order type'), 'Delivery');
    await userEvent.type(screen.getByLabelText('Item ka naam'), ' 100% ');
    await waitFor(() => expect(last(stub)).toEqual({ view: 'size', from: '2026-12-20', to: '2026-12-20', order_type: 'DELIVERY', department_id: 'deals', category_id: 'c1', name: '100%' }));
    expect(stub.calls('GET', PATH).filter(call => call.url.searchParams.has('name'))).toHaveLength(1);
    expect(await screen.findByTestId('name-note')).toBeInTheDocument();
    expect(screen.queryByText(/Z-report ke "Items"/)).not.toBeInTheDocument();
  });

  it('only items: no size column, deals and add-ons named as such; an only-add-on answer has no most sold', async () => {
    stubApi(routes(() => itemsReport({ view: 'item', most_sold: null, most_earned: null, total: { ...fig(0, null, '1222.50', '100.0'), orders: 9, addon_quantity: 12 } })));
    renderWithAuth(<ItemSalePage />, { role: 'MANAGER', route: '/pos/reports/items?view=item' });
    await screen.findByRole('table', { name: 'Category aur item' });
    expect(heads('Category aur item')).not.toContain('Size');
    expect(cells('Category aur item', /^Cheese slice ?· Add-on/).slice(0, 3)).toEqual(['Fast food', '12', '—']);
    expect(screen.getByRole('rowheader', { name: /^Burger duo ?· Deal/ })).toBeInTheDocument();
    expect(screen.getByTestId('kpi-Sab se zyada bika')).toHaveTextContent('—');
    expect(cells('Category aur item', 'Total')).toEqual(['', '0', '—', '', '1,222.50', '100']);
  });

  it('by order type: quantities per type, then the categories in Rs', async () => {
    const split = { quantities: [1, 2, 3, 4, 40], amounts: ['100.00', '0.00', '300.00', '400.00', '24200.00'] };
    const [burgers] = itemsReport().groups;
    stubApi(routes(() => itemsReport({
      view: 'order_type', columns: ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'].map(key => ({ key, open: false })),
      groups: [{ ...burgers!, ...split, rows: burgers!.rows.map(entry => ({ ...entry, ...split })) }], total: { ...itemsReport().total, ...split },
    })));
    renderWithAuth(<ItemSalePage />, { role: 'MANAGER' });
    await userEvent.click(await screen.findByRole('button', { name: 'Order type ke hisaab se' }));
    const quantities = 'Har item kis order type mein kitna bika (tadaad)';
    await screen.findByRole('table', { name: quantities });
    expect(heads(quantities)).toEqual(['Item', 'Size', 'Dine-in', 'Takeaway', 'Delivery', 'Market Delivery', 'Car Service', 'Kul tadaad', 'Rs']);
    expect(cells(quantities, 'Cheese slice')).toEqual(['Add-on', '1', '2', '3', '4', '40', '12', '1,222.50']);
    expect(cells('Category, order type ke hisaab se (Rs)', 'Burgers')).toEqual(['100', '0', '300', '400', '24,200', '25,000']);
    expect(screen.queryByTestId('kpi-Kitna bika')).not.toBeInTheDocument();
    expect(screen.getByTestId('category-note')).toBeInTheDocument();
  });

  it('by day on paper: at most ten days a table, the total in the last; the notes are printed', async () => {
    const columns = Array.from({ length: 12 }, (_, i) => ({ key: `2026-12-${String(i + 1).padStart(2, '0')}`, open: i === 11 }));
    const split = { quantities: columns.map((_, i) => i), amounts: columns.map((_, i) => `${i}.00`) };
    const report = itemsReport({ view: 'day', columns, groups: itemsReport().groups.map(entry => ({ ...entry, ...split, rows: entry.rows.map(x => ({ ...x, ...split })) })), total: { ...itemsReport().total, ...split } });
    stubApi(routes(() => report));
    renderWithAuth(<ItemSalePage />, { role: 'MANAGER', route: '/pos/reports/items?view=day&from=2026-12-01&to=2026-12-12' });
    await screen.findByRole('table', { name: 'Har item har din kitna bika (tadaad)' });
    expect(heads('Har item har din kitna bika (tadaad)')).toHaveLength(16);
    expect(heads('Har item har din kitna bika (tadaad)').slice(12)).toEqual(['Fri 11', 'Sat 12 (ab tak)', 'Kul tadaad', 'Rs']);
    await userEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toMatch(/Item sale.*tadaad\) · Tue 1 Dec se Thu 10 Dec.*tadaad\) · Fri 11 Dec se Sat 12 Dec.*Kul tadaad.*\(Rs\) · Tue 1 Dec se Thu 10 Dec/);
    expect(printed[0]).toContain(CATEGORY_NOTE);
    expect(columnBlocks(columns, true).map(block => [block.columns.length, block.last])).toEqual([[10, false], [2, true]]);
    expect(columnLabel({ key: '2026-12-01', open: false }, [{ key: '2026-11-30', open: false }, { key: '2026-12-01', open: false }])).toBe('Tue 1 Dec');
  });

  it('CSV of the same filters; nothing sold; no business day; more than 31 days is refused here', async () => {
    const stub = stubApi({ ...routes(), [`GET ${PATH}.csv`]: () => new Response('\ufeffline\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const view = renderWithAuth(<ItemSalePage />, { role: 'MANAGER', route: '/pos/reports/items?view=day&from=2026-12-01&to=2026-12-02&category_id=c1' });
    await screen.findByText(/60 orders/);
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(stub.calls('GET', `${PATH}.csv`)[0]!.url.search).toBe('?view=day&from=2026-12-01&to=2026-12-02&category_id=c1');
    view.unmount();
    stubApi(routes(params => itemsReport({ groups: [], days: params.has('category_id') ? 1 : 0 })));
    const none = renderWithAuth(<ItemSalePage />, { role: 'MANAGER', route: '/pos/reports/items?from=2026-12-01&to=2026-12-02&category_id=gone' });
    expect(await screen.findByText('Kuch nahi bika')).toBeInTheDocument();
    expect(screen.getByLabelText('Category')).toHaveDisplayValue('Maloom nahi');
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    none.unmount();
    const closed = renderWithAuth(<ItemSalePage />, { role: 'MANAGER' });
    expect(await screen.findByText('In dinon mein koi business day nahi')).toBeInTheDocument();
    closed.unmount();
    renderWithAuth(<ItemSalePage />, { role: 'MANAGER', route: '/pos/reports/items?from=2026-11-01&to=2026-12-02' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Zyada se zyada 31 din.');
  });
});

const line = (key: string, name: string | null, figures: Figures, change: Partial<CategoryRow> = {}): CategoryRow => ({ key, name, departments: [], ...figures, orders: 40, per_order: '625.00', top: [], ...change });
const categoriesReport = (change: Partial<CategoriesReport> = {}): CategoriesReport => ({
  ...HEAD, view: 'category', group: 'category',
  categories: [line('c1', 'Burgers', fig(80, '94.1', '25000.00', '83.3'), { departments: ['Fast food', null], top: [{ name: 'Zinger burger', amount: '18000.00' }, { name: 'Shawarma', amount: '6000.00' }] }),
    line('c2', 'Deals', fig(5, '5.9', '5000.00', '16.7'), { departments: [null], orders: 25, per_order: '200.00' })],
  departments: [line('d1', 'Fast food', fig(80, '94.1', '25000.00', '83.3'), { top: [{ name: 'Zinger burger', amount: '18000.00' }] }), line('deals', null, fig(5, '5.9', '5000.00', '16.7'), { orders: 25 })],
  total: { ...fig(85, '100.0', '30000.00', '100.0'), orders: 60, addon_quantity: 15, per_order: '500.00' }, ...change,
});

describe('Category & department', () => {
  const PATH = '/api/pos/reports/categories';
  const routes = (report: (params: URLSearchParams) => CategoriesReport = () => categoriesReport()) => ({ 'GET /api/pos/days': days, [`GET ${PATH}`]: (call: { url: URL }) => json(report(call.url.searchParams)) });

  it('opens on the business day still open', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<CategorySalePage />, { role: 'MANAGER' });
    await screen.findByRole('table', { name: 'Category ke hisaab se' });
    expect(stub.calls('GET', PATH).map(paramsOf)).toEqual([{ view: 'category', from: '2026-12-20', to: '2026-12-20' }]);
    expect(screen.getByLabelText('Muddat')).toHaveDisplayValue('Aaj (ab tak)');
  });

  it('by category: cards, top items, both tables; each line opens Item sale with the same days and filters', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<CategorySalePage />, { role: 'MANAGER', route: '/pos/reports/categories?from=2026-12-19&to=2026-12-19&order_type=DELIVERY' });
    await screen.findByRole('table', { name: 'Category ke hisaab se' });
    expect(paramsOf(stub.calls('GET', PATH)[0]!)).toEqual({ view: 'category', from: '2026-12-19', to: '2026-12-19', order_type: 'DELIVERY' });
    const label = 'Category ke hisaab se';
    expect(heads(label)).toEqual(['Category', 'Department', 'Tadaad', '% tadaad', 'Orders', 'Fi order Rs', 'Rs', '% Rs']);
    expect(cells(label, /^Burgers/)).toEqual(['Fast food, Deals', '80', '94.1', '40', '625', '25,000', '83.3']);
    expect(within(table(label)).getByText('Zinger burger 18,000 · Shawarma 6,000')).toBeInTheDocument();
    expect(cells(label, 'Total')).toEqual(['', '85', '100', '60', '500', '30,000', '100']);
    expect(screen.getByTestId('kpi-Orders')).toHaveTextContent('Orders60fi order Rs 500 · 85 cheezein');
    expect(screen.getByTestId('kpi-Sab se bari category')).toHaveTextContent('BurgersRs 25,000 · 83.3% sale');
    expect(screen.getByText(/is liye orders ka jor 60 se zyada hai/)).toBeInTheDocument();
    expect(screen.getByTestId('category-note')).toHaveTextContent(CATEGORY_NOTE);
    expect(screen.getByTestId('unpaid-note')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Burgers' })).toHaveAttribute('href', '/pos/reports/items?view=size&from=2026-12-19&to=2026-12-19&order_type=DELIVERY&category_id=c1');
    expect(within(table('Department ke hisaab se')).getByRole('link', { name: 'Deals' })).toHaveAttribute('href', '/pos/reports/items?view=size&from=2026-12-19&to=2026-12-19&order_type=DELIVERY&department_id=deals');
  });

  it('by department; by day the departments or the categories, in Rs and in quantity', async () => {
    const split = { quantities: [30, 50], amounts: ['5000.00', '20000.00'] };
    const columns = [{ key: '2026-12-19', open: false }, { key: '2026-12-20', open: true }];
    const stub = stubApi(routes(params => (params.get('view') === 'day'
      ? categoriesReport({ view: 'day', group: params.get('group') === 'category' ? 'category' : 'department', columns, open: true, days: 2,
        categories: [line('c1', 'Burgers', fig(80, '94.1', '25000.00', '83.3', split))], departments: [line('d1', 'Fast food', fig(80, '94.1', '25000.00', '83.3', split))], total: { ...categoriesReport().total, ...split } })
      : categoriesReport({ view: 'department', categories: [] }))));
    renderWithAuth(<CategorySalePage />, { role: 'MANAGER', route: '/pos/reports/categories?view=department' });
    await screen.findByRole('table', { name: 'Department ke hisaab se' });
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getByText('Zinger burger 18,000')).toBeInTheDocument();
    expect(screen.getByTestId('category-note')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Din ke hisaab se' }));
    await screen.findByRole('table', { name: 'Har din, department ke hisaab se (Rs)' });
    expect(paramsOf(stub.calls('GET', PATH).at(-1)!)).toMatchObject({ view: 'day', group: 'department' });
    expect(heads('Har din, department ke hisaab se (Rs)')).toEqual(['Department', 'Sat 19', 'Sun 20 (ab tak)', 'Rs']);
    expect(cells('Har din, department ke hisaab se (tadaad)', 'Fast food')).toEqual(['30', '50', '80']);
    await userEvent.selectOptions(screen.getByLabelText('Har line'), 'Category');
    await screen.findByRole('table', { name: 'Har din, category ke hisaab se (Rs)' });
    expect(cells('Har din, category ke hisaab se (Rs)', 'Burgers')).toEqual(['5,000', '20,000', '25,000']);
    await userEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printed[0]).toContain(CATEGORY_NOTE));
  });
});

describe('the address follows the filters (contract 1.4)', () => {
  const open = (route: string) => {
    window.history.replaceState(null, '', route);
    const router = createBrowserRouter([
      { path: '/pos/reports/sales', element: <SaleReportPage /> },
      { path: '/pos/reports/items', element: <ItemSalePage /> },
      { path: '/pos/reports/categories', element: <CategorySalePage /> },
      { path: '*', element: <p>Elsewhere</p> },
    ]);
    const view = render(<ToastProvider><TestAuthProvider user={fakeUser('MANAGER')}><RouterProvider router={router} /></TestAuthProvider></ToastProvider>);
    // A reload: the page starts again from the address alone.
    return { router, reload: () => { view.unmount(); router.dispose(); return open(window.location.pathname + window.location.search); } };
  };
  const SALES = '/api/pos/reports/sales';
  const empty = { orders: 1, items: '10.00', discounts: '0.00', delivery_charges: '0.00', tax: '0.00', sale: '10.00', average: '10.00', sale_per_day: '10.00', cash: '10.00', card: '0.00', credit: '0.00',
    with_rider: '0.00', due: '0.00', written_off: '0.00', cancelled_later: '0.00', earlier_orders: '0.00', tax_difference: '0.00', not_paid: '0.00', name: null, shift: null, days: 1, shifts: null, open: false,
    by_type: { DINE_IN: '0.00', TAKEAWAY: '10.00', DELIVERY: '0.00', MARKET_DELIVERY: '0.00', CAR_SERVICE: '0.00' } };
  const saleReport = (params: URLSearchParams): SaleReport => {
    const by = params.get('by') as SaleReport['by'];
    return { by, from: params.get('from')!, to: params.get('to')!, order_type: null, lines: [{ ...empty, key: by === 'month' ? '2026-11' : params.get('from')! }], total: { ...empty, key: 'TOTAL' }, server_time: '' };
  };
  const routes = () => ({ 'GET /api/pos/days': days, [`GET ${SALES}`]: (call: { url: URL }) => json(saleReport(call.url.searchParams)),
    'GET /api/pos/reports/items': () => json(itemsReport()), 'GET /api/pos/reports/categories': () => json(categoriesReport()) });

  it('Sale report: unchanged until the reader changes something; then range, order type and grouping, also after a reload', async () => {
    const stub = stubApi(routes());
    const page = open('/pos/reports/sales');
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    expect(window.location.search).toBe('');
    await userEvent.selectOptions(screen.getByLabelText('Muddat'), 'Is mahine');
    await waitFor(() => expect(window.location.search).toBe('?by=day&from=2026-12-01&to=2026-12-20'));
    await userEvent.selectOptions(screen.getByLabelText('Order type'), 'Delivery');
    await userEvent.click(screen.getByRole('button', { name: 'Cashier' }));
    await waitFor(() => expect(window.location.search).toBe('?by=cashier&from=2026-12-01&to=2026-12-20&order_type=DELIVERY'));
    expect(screen.getByRole('button', { name: 'Cashier' })).toHaveAttribute('aria-pressed', 'true');
    page.reload();
    await screen.findByRole('table', { name: 'Cashier ke hisaab se sale' });
    expect(paramsOf(stub.calls('GET', SALES).at(-1)!)).toEqual({ by: 'cashier', from: '2026-12-01', to: '2026-12-20', order_type: 'DELIVERY' });
    expect([screen.getByLabelText('Din se'), screen.getByLabelText('Order type')].map(field => (field as HTMLInputElement).value)).toEqual(['2026-12-01', 'DELIVERY']);
  });

  it('Sale report: Back from a month\'s days shows the months that were on the screen', async () => {
    const stub = stubApi(routes());
    const page = open('/pos/reports/sales');
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    await userEvent.click(screen.getByRole('button', { name: 'Mahina' }));
    await screen.findByRole('table', { name: 'Mahine ke hisaab se sale' });
    await userEvent.selectOptions(screen.getByLabelText('Muddat'), 'Pichle 12 mahine');
    await waitFor(() => expect(window.location.search).toBe('?by=month&from=2026-01&to=2026-12'));
    await userEvent.click(await screen.findByRole('link', { name: 'Nov 2026' }));
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    expect(window.location.search).toBe('?by=day&from=2026-11-01&to=2026-11-30');
    await page.router.navigate(-1);
    await screen.findByRole('table', { name: 'Mahine ke hisaab se sale' });
    expect(paramsOf(stub.calls('GET', SALES).at(-1)!)).toEqual({ by: 'month', from: '2026-01', to: '2026-12' });
    expect(screen.getByLabelText('Mahina se')).toHaveValue('2026-01');
    // Months in the address are never taken for days.
    await userEvent.click(screen.getByRole('button', { name: 'Din' }));
    await waitFor(() => expect(window.location.search).toBe('?by=day&from=2026-12-14&to=2026-12-20'));
  });

  it('Item sale and Category keep theirs too: a category\'s items and Back', async () => {
    const stub = stubApi(routes());
    const page = open('/pos/reports/categories');
    await screen.findByRole('table', { name: 'Category ke hisaab se' });
    await userEvent.selectOptions(screen.getByLabelText('Muddat'), 'Is hafte');
    await waitFor(() => expect(window.location.search).toBe('?view=category&from=2026-12-14&to=2026-12-20'));
    await userEvent.click(await screen.findByRole('link', { name: 'Burgers' }));
    await screen.findByRole('table', { name: 'Category, item aur size' });
    await userEvent.type(screen.getByLabelText('Item ka naam'), 'zing');
    await userEvent.click(screen.getByRole('button', { name: 'Sirf item' }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('name')).toBe('zing'));
    expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual({ view: 'item', from: '2026-12-19', to: '2026-12-19', category_id: 'c1', name: 'zing' });
    await page.router.navigate(-1);
    await screen.findByRole('table', { name: 'Category ke hisaab se' });
    expect(paramsOf(stub.calls('GET', '/api/pos/reports/categories').at(-1)!)).toEqual({ view: 'category', from: '2026-12-14', to: '2026-12-20' });
  });
});

it('no access without pos.report.view; the page titles', () => {
  for (const [page, title] of [[<ItemSalePage key="i" />, 'Item sale'], [<CategorySalePage key="c" />, 'Category & department']] as const) {
    stubApi({ 'GET /api/pos/days': days });
    const view = renderWithAuth(page, { role: 'CASHIER', permissions: CASHIER_CODES.filter(code => code !== 'pos.report.view') });
    expect(screen.getByText(`You don't have access to ${title}`)).toBeInTheDocument();
    view.unmount();
  }
  expect(['items', 'categories'].map(name => getBreadcrumb(`/pos/reports/${name}`).title)).toEqual(['Item sale', 'Category & department']);
});
