import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { CancellationsPage } from '../reports/CancellationsPage';
import { DiscountsPage } from '../reports/DiscountsPage';
import type { CancelItems, CancelledItem, CancellationsReport, CancelSummary, DeletedDrafts, DiscountOrders, DiscountRow, DiscountsReport, DiscountsSummary, GroupRow, Totals } from '../reports/cancel-discount-types';
import { DAY } from './pos2-fixtures';

/* Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md): Cancellations and Discounts. The figures are the design's. */

const CANCEL = '/api/pos/reports/cancellations';
const DISCOUNT = '/api/pos/reports/discounts';
const WEEK = 'from=2026-12-14&to=2026-12-20';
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

const head = { from: '2026-12-14', to: '2026-12-20', days: 7, open: false, server_time: '2026-12-20T21:42:00.000000Z' };
const totals = (orders: number, count: number, amount: string, share: string | null = '100.0', per_order: string | null = '360.00'): Totals => ({ orders, count, amount, share, per_order });
const row = (key: string, name: string | null, ...rest: Parameters<typeof totals>): GroupRow => ({ key, name, ...totals(...rest) });
const PEOPLE = [{ id: 'u1', name: 'Cashier A' }, { id: 'u2', name: 'Manager' }];

const cancelSummary = (change: Partial<CancelSummary> = {}): CancelSummary => ({
  view: 'summary', ...head, order_type: null, people: PEOPLE, pending: null, total: totals(8, 15, '7100.00'), whole_orders: 2, part_orders: 6, made: { amount: '3910.00', share: '55.1' },
  written_orders: 812, written_share: '1.0', late: { orders: 1, amount: '1850.00', dates: ['2026-12-19'] },
  by_person: [row('u1', 'Cashier A', 2, 7, '2850.00', '40.1'), row('u2', 'Manager', 6, 8, '4250.00', '59.9')], by_reason: [row('ghalti', 'Ghalti se likha', 9, 15, '7100.00', '100.0')],
  by_made: [row('yes', null, 3, 6, '3910.00', '55.1'), row('no', null, 5, 9, '3190.00', '44.9')], by_type: [row('DELIVERY', null, 8, 15, '7100.00', '100.0')], ...change,
});
const item = (index: number, change: Partial<CancelledItem> = {}): CancelledItem => ({
  id: `l${index}`, order_id: `o${index}`, order_number: 1000 + index, token_no: 100 + index, order_type: 'DELIVERY', cancelled_at: '2026-12-19T19:35:00.000000Z', whole: true, item: 'Chicken Tikka Pizza', size: 'Large',
  quantity: 1, amount: '1450.00', made: true, by: 'Cashier A', approved_by: 'Manager', reason: 'Customer ne lene se mana kiya', minutes: 62, late: true, refunded: false, ...change,
});
const cancelItems = (change: Partial<CancelItems> = {}): CancelItems => ({
  view: 'items', ...head, order_type: null, people: PEOPLE, pending: null, next_cursor: null, total: { lines: 2, orders: 2, items: 3, amount: '1930.00' },
  rows: [item(0), item(1, { token_no: null, order_type: 'DINE_IN', whole: false, item: 'Zinger Burger', size: null, quantity: 2, amount: '480.00', made: false, by: 'Manager', approved_by: null, minutes: 3, late: false, refunded: true })], ...change,
});
const drafts = (change: Partial<DeletedDrafts> = {}): DeletedDrafts => ({
  view: 'drafts', ...head, people: [PEOPLE[0]!], next_cursor: null, total: { drafts: 2, amount: '1630.00' }, most: { name: 'Cashier A', drafts: 2 }, other_person: 1,
  rows: [
    { id: 'd1', deleted_at: '2026-12-20T16:02:00.000000Z', counter: 'Counter 1', order_type: 'DINE_IN', table: 'Table 6', items: [{ quantity: 2, name: 'Zinger Burger', size: null }, { quantity: 1, name: 'Fries', size: 'Large' }], amount: '1160.00', held_by: 'Cashier A', deleted_by: 'Cashier A', other_person: false, minutes: 14 },
    { id: 'd2', deleted_at: '2026-12-19T18:30:00.000000Z', counter: 'Counter 2', order_type: 'TAKEAWAY', table: null, items: [{ quantity: 1, name: 'Biryani', size: 'Full' }], amount: '470.00', held_by: 'Cashier B', deleted_by: 'Cashier A', other_person: true, minutes: 52 },
  ], ...change,
});
const discountSummary = (change: Partial<DiscountsSummary> = {}): DiscountsSummary => ({
  view: 'summary', ...head, order_type: null, is_sale_total: true, givers: PEOPLE, approvers: [PEOPLE[1]!], total: totals(7, 7, '2520.00'), sale_items: '712400.00', sale_share: '0.35', free: { orders: 2, amount: '1470.00' },
  by_giver: [row('u1', 'Cashier A', 7, 7, '2520.00')], by_approver: [row('u2', 'Manager', 4, 4, '2190.00', '86.9', '547.50'), row('self', null, 3, 3, '330.00', '13.1', '110.00')],
  by_reason: [row('staff', 'Staff ka khana', 7, 7, '2520.00')], by_type: [row('DINE_IN', null, 7, 7, '2520.00')], by_day: [row('2026-12-20', null, 7, 7, '2520.00')], ...change,
});
const given = (index: number, change: Partial<DiscountRow> = {}): DiscountRow => ({
  id: `g${index}`, order_id: `o${index}`, order_number: 2000 + index, token_no: 133 + index, order_type: 'DINE_IN', given_at: '2026-12-20T16:40:00.000000Z', item: null, size: null, base: '2400.00', kind: 'PERCENT', value: '7.50',
  amount: '180.00', free: false, by: 'Cashier A', approved_by: 'Manager', reason: 'Purana customer', ...change,
});
const discountOrders = (change: Partial<DiscountOrders> = {}): DiscountOrders => ({
  view: 'orders', ...head, order_type: null, is_sale_total: true, givers: PEOPLE, approvers: [PEOPLE[1]!], next_cursor: null, total: { discounts: 3, orders: 2, amount: '1110.00' },
  rows: [given(0), given(1, { base: '850.00', value: '100.00', amount: '850.00', free: true }), given(2, { item: 'Zinger Burger', size: 'Large', base: '480.00', kind: 'AMOUNT', value: '80.00', amount: '80.00', by: 'Manager', approved_by: null })], ...change,
});

const cancelAnswer = (params: URLSearchParams): CancellationsReport => (params.get('view') === 'items' ? cancelItems() : params.get('view') === 'drafts' ? drafts() : cancelSummary());
const discountAnswer = (params: URLSearchParams): DiscountsReport => {
  const is_sale_total = !['free', 'by', 'approved_by'].some(name => params.has(name));
  return params.get('view') === 'orders' ? discountOrders({ is_sale_total }) : discountSummary({ is_sale_total });
};
const routes = (cancel = cancelAnswer, discount = discountAnswer) => ({
  'GET /api/pos/days': () => json([{ ...DAY, business_date: '2026-12-20' }]),
  [`GET ${CANCEL}`]: (call: { url: URL }) => json(cancel(call.url.searchParams)),
  [`GET ${DISCOUNT}`]: (call: { url: URL }) => json(discount(call.url.searchParams)),
});
const last = (stub: ReturnType<typeof stubApi>, path: string) => Object.fromEntries(stub.calls('GET', path).at(-1)!.url.searchParams);
const table = (name: string) => screen.getByRole('table', { name });
const cells = (name: string, header: string | RegExp) => [...within(table(name)).getByRole('rowheader', { name: header }).closest('tr')!.querySelectorAll('td')].map(cell => cell.textContent?.trim());
const lines = (name: string) => [...table(name).querySelectorAll('tbody tr')].map(tr => [...tr.children].map(cell => cell.textContent?.trim()));
const heads = (name: string) => within(table(name)).getAllByRole('columnheader').map(cell => cell.textContent);
const field = (name: string) => screen.getByRole('combobox', { name });
const cancelPage = (query: string, role: 'MANAGER' | 'ACCOUNTANT' = 'MANAGER') => renderWithAuth(<CancellationsPage />, { role, route: `/pos/reports/cancellations?${query}` });
const discountPage = (query: string, role: 'MANAGER' | 'ACCOUNTANT' = 'MANAGER') => renderWithAuth(<DiscountsPage />, { role, route: `/pos/reports/discounts?${query}` });

describe('Cancellations', () => {
  it('opens on this week\'s summary: cards, the line of the closed day, the four tables; the rows\' orders explained when they are more than the total', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<CancellationsPage />, { role: 'MANAGER' });
    expect(await screen.findByText('Mon 14 se Sun 20 Dec 2026 · 7 din · 8 orders mein cancel')).toBeInTheDocument();
    expect(last(stub, CANCEL)).toEqual({ view: 'summary', from: '2026-12-14', to: '2026-12-20' });
    expect(screen.getByTestId('kpi-Cancel hua')).toHaveTextContent('Cancel huaRs 7,10015 items');
    expect(screen.getByTestId('kpi-Orders')).toHaveTextContent('Orders82 poore · 6 mein kuch items');
    expect(screen.getByTestId('kpi-Khana ban chuka tha')).toHaveTextContent('Rs 3,91055.1% cancel');
    expect(screen.getByTestId('kpi-Kul orders mein se')).toHaveTextContent('1.0%812 orders likhe gaye');
    expect(screen.getByTestId('late')).toHaveTextContent('Din band hone ke baad1 order, Rs 1,850. Order Sat 19 Dec ka tha (rider ke paas ya Due mein), us din ke band hone ke baad cancel hua. Is liye Day report mein nahi aata');
    expect(screen.queryByTestId('pending')).not.toBeInTheDocument();
    expect(heads('Kis ne cancel kiya')).toEqual(['Naam', 'Orders', 'Items', 'Rs', '%']);
    expect(cells('Kis ne cancel kiya', 'Cashier A')).toEqual(['2', '7', '2,850', '40.1']);
    expect(cells('Kis ne cancel kiya', 'Total')).toEqual(['8', '15', '7,100', '100']);
    expect(cells('Khana ban chuka tha?', 'Nahi bana tha')).toEqual(['5', '9', '3,190', '44.9']);
    expect(cells('Order type', 'Delivery')).toEqual(['8', '15', '7,100', '100.0']);
    // Only the reasons add up to more than the total.
    expect(screen.getAllByText(/Rows ke orders jama karein/)).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Wajah' })).toHaveTextContent('Rows ke orders jama karein to 9 bante hain');
  });

  it('several closed days in the line; the line of what is in no day yet, also when nothing else is there', async () => {
    const pending = { orders: 2, amount: '950.00' };
    stubApi(routes(() => cancelSummary({ late: { orders: 3, amount: '2000.00', dates: ['2026-12-18', '2026-12-19'] }, pending })));
    const first = cancelPage(WEEK);
    expect(await screen.findByTestId('late')).toHaveTextContent('3 orders, Rs 2,000. Yeh orders Fri 18 Dec, Sat 19 Dec ke thay (rider ke paas ya Due mein), apne din ke band hone ke baad cancel hue.');
    expect(screen.getByTestId('pending')).toHaveTextContent('Agle din mein2 orders, Rs 950. Din band hone ke baad cancel hue aur agla din abhi nahi khula');
    first.unmount();
    stubApi(routes(() => cancelSummary({ total: totals(0, 0, '0.00', null, null), pending })));
    cancelPage(WEEK);
    expect(await screen.findByText('Kuch cancel nahi hua')).toBeInTheDocument();
    expect(screen.getByTestId('pending')).toHaveTextContent('2 orders, Rs 950');
    expect(screen.getByRole('button', { name: /Print/ })).toBeDisabled();
  });

  it('the list: every column, the marks, "Khud", the total; print has it too; no customer', async () => {
    stubApi(routes());
    cancelPage(`view=items&${WEEK}`);
    await screen.findByRole('table', { name: 'Cancel hue items' });
    expect(heads('Cancel hue items')).toEqual(['Kab', 'Token', 'Order type', 'Kya', 'Item', 'Tadaad', 'Rs', 'Khana', 'Kis ne', 'Kis ne ijazat di', 'Wajah', 'Kitni der baad']);
    // 19:35 UTC on the 19th is 00:35 on the 20th in Karachi.
    expect(lines('Cancel hue items')).toEqual([
      ['Sun 20, 00:35', '100', 'Delivery', 'Poora order', 'Chicken Tikka Pizza · Large din band ke baad', '1', '1,450', 'Ban chuka', 'Cashier A', 'Manager', 'Customer ne lene se mana kiya', '62 min'],
      ['Sun 20, 00:35', 'Order 1001', 'Dine-in', 'Item', 'Zinger Burger  paisa wapas', '2', '480', 'Nahi bana', 'Manager', 'Khud', 'Customer ne lene se mana kiya', '3 min'],
    ]);
    expect(screen.getByTestId('items-total')).toHaveTextContent('2 lines · 3 items · Rs 1,930. Token dabayein to order khulta hai.');
    expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('Mon 14 se Sun 20 Dec 2026 · 7 din · 2 lines');
    expect(printed[0]).toContain('Zinger Burger');
    expect(printed[0]).not.toContain('Token dabayein');
  });

  it('the filters go to the server, the address and the CSV; drafts have their own person and only the days', async () => {
    const stub = stubApi({ ...routes(), [`GET ${CANCEL}.csv`]: () => new Response('x', { headers: { 'content-disposition': 'attachment; filename="cancellations.csv"' } }) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    cancelPage(WEEK);
    await screen.findByTestId('late');
    await userEvent.selectOptions(field('Order type'), 'Delivery');
    await userEvent.selectOptions(field('Kya cancel hua'), 'Poore orders');
    await userEvent.selectOptions(field('Khana'), 'Nahi bana tha');
    await userEvent.selectOptions(field('Kis ne kiya'), 'Manager');
    const asked = { view: 'summary', from: '2026-12-14', to: '2026-12-20', order_type: 'DELIVERY', scope: 'whole', made: 'no', by: 'u2' };
    await waitFor(() => expect(last(stub, CANCEL)).toEqual(asked));
    await waitFor(() => expect(Object.fromEntries(new URLSearchParams(window.location.search))).toEqual(asked));
    await screen.findByTestId('late');
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(last(stub, `${CANCEL}.csv`)).toEqual(asked));
    await userEvent.click(screen.getByRole('button', { name: 'Deleted drafts' }));
    await screen.findByRole('table', { name: 'Delete hue drafts' });
    expect(last(stub, CANCEL)).toEqual({ view: 'drafts', from: '2026-12-14', to: '2026-12-20' });
    expect(screen.queryByLabelText('Khana')).not.toBeInTheDocument();
    await userEvent.selectOptions(field('Kis ne delete kiya'), 'Cashier A');
    await waitFor(() => expect(last(stub, CANCEL)).toEqual({ view: 'drafts', from: '2026-12-14', to: '2026-12-20', by: 'u1' }));
    // Back: the other view's filters are as they were.
    await userEvent.click(screen.getByRole('button', { name: 'Items ki list' }));
    await waitFor(() => expect(last(stub, CANCEL)).toEqual({ ...asked, view: 'items' }));
  });

  it('deleted drafts: cards, items, the table, somebody else marked', async () => {
    stubApi(routes());
    cancelPage(`view=drafts&${WEEK}`);
    await screen.findByRole('table', { name: 'Delete hue drafts' });
    expect(screen.getByText('Mon 14 se Sun 20 Dec 2026 · 7 din · 2 drafts')).toBeInTheDocument();
    expect(screen.getByTestId('kpi-Delete hue drafts')).toHaveTextContent('2Rs 1,630 ka saman tha');
    expect(screen.getByTestId('kpi-Kis ne')).toHaveTextContent('Cashier A2 mein se 2');
    expect(screen.getByTestId('kpi-Doosre ka draft')).toHaveTextContent('1jis ne rakha, us ne delete nahi kiya');
    expect(lines('Delete hue drafts')).toEqual([
      ['Sun 20, 21:02', 'Counter 1', 'Dine-in · Table 6', '2 × Zinger Burger, 1 × Fries · Large', '1,160', 'Cashier A', 'Cashier A', '14 min'],
      ['Sat 19, 23:30', 'Counter 2', 'Takeaway', '1 × Biryani · Full', '470', 'Cashier B', 'Cashier A doosra banda', '52 min'],
    ]);
  });

  it('pages of 50: the next one by its cursor; another filter starts at the first page', async () => {
    const fifty = Array.from({ length: 50 }, (_, index) => item(index));
    const total = { lines: 51, orders: 51, items: 51, amount: '73950.00' };
    const stub = stubApi(routes(params => (params.get('cursor') ? cancelItems({ rows: [item(50)], total }) : cancelItems({ rows: fifty, next_cursor: 'next', total }))));
    cancelPage(`view=items&${WEEK}`);
    expect(await screen.findByTestId('cancellations-shown')).toHaveTextContent('51 mein se 1 se 50');
    await userEvent.click(screen.getByRole('button', { name: 'Agla' }));
    await waitFor(() => expect(screen.getByTestId('cancellations-shown')).toHaveTextContent('51 mein se 51 se 51'));
    expect(last(stub, CANCEL)).toMatchObject({ cursor: 'next' });
    await userEvent.selectOptions(field('Khana'), 'Ban chuka tha');
    await waitFor(() => expect(last(stub, CANCEL)).toEqual({ view: 'items', from: '2026-12-14', to: '2026-12-20', made: 'yes' }));
  });

  it('a token opens the order only for a reader who may see orders; without the permission the page says so', async () => {
    const stub = stubApi({ ...routes(), 'GET /api/pos/orders/o0': () => apiError(404, 'ORDER_NOT_FOUND') });
    const accountant = cancelPage(`view=items&${WEEK}`, 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Cancel hue items' });
    expect(screen.queryByRole('button', { name: /kholein/ })).not.toBeInTheDocument();
    accountant.unmount();
    const manager = cancelPage(`view=items&${WEEK}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Token 100 kholein' }));
    await waitFor(() => expect(stub.calls('GET', '/api/pos/orders/o0').length).toBeGreaterThan(0));
    manager.unmount();
    for (const [page, title] of [[<CancellationsPage key="c" />, 'Cancellations'], [<DiscountsPage key="d" />, 'Discounts']] as const) {
      const cashier = renderWithAuth(page, { role: 'CASHIER' });
      expect(screen.getByText(`You don't have access to ${title}`)).toBeInTheDocument();
      cashier.unmount();
    }
  });
});

describe('Discounts', () => {
  it('opens on this week\'s summary: cards, five tables, "Khud", equal to the Sale report', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<DiscountsPage />, { role: 'MANAGER' });
    expect(await screen.findByText('Mon 14 se Sun 20 Dec 2026 · 7 din · 7 orders par discount')).toBeInTheDocument();
    expect(last(stub, DISCOUNT)).toEqual({ view: 'summary', from: '2026-12-14', to: '2026-12-20' });
    expect(screen.getByTestId('kpi-Discount diya')).toHaveTextContent('Rs 2,5207 orders');
    expect(screen.getByTestId('kpi-Sale ka hissa')).toHaveTextContent('0.35%discount se pehle Rs 712,400');
    expect(screen.getByTestId('kpi-Fi order')).toHaveTextContent('Rs 360jin orders par discount tha');
    expect(screen.getByTestId('kpi-Muft orders')).toHaveTextContent('2Rs 1,470 · 100% discount');
    expect(heads('Kis ne ijazat di')).toEqual(['Naam', 'Orders', 'Rs', '%', 'Fi order']);
    expect(cells('Kis ne ijazat di', 'Manager')).toEqual(['4', '2,190', '86.9', '548']);
    expect(cells('Kis ne ijazat di', 'Khud')).toEqual(['3', '330', '13.1', '110']);
    expect(cells('Din ke hisaab se', 'Sun 20 Dec')).toEqual(['7', '2,520', '100.0', '360']);
    expect(cells('Wajah', 'Total')).toEqual(['7', '2,520', '100', '360']);
    expect(screen.getByTestId('discount-note')).toHaveTextContent('Total Sale report ke "Discount" ke barabar hai.');
  });

  it('the filters; with a person or "muft" the page no longer says it equals the Sale report', async () => {
    const stub = stubApi(routes());
    discountPage(WEEK);
    await screen.findByTestId('discount-note');
    await userEvent.selectOptions(field('Order type'), 'Dine-in');
    expect(await screen.findByTestId('discount-note')).toHaveTextContent('Sale report');
    // The print says it too with only an order type chosen.
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(printed).toHaveLength(1));
    expect(printed[0]).toContain('Order type: Dine-in');
    expect(printed[0]).toContain('Total Sale report ke "Discount" ke barabar hai.');
    await userEvent.selectOptions(field('Kya'), 'Sirf muft orders (100%)');
    await userEvent.selectOptions(field('Kis ne diya'), 'Cashier A');
    await userEvent.selectOptions(field('Kis ne ijazat di'), 'Khud');
    await waitFor(() => expect(last(stub, DISCOUNT)).toEqual({ view: 'summary', from: '2026-12-14', to: '2026-12-20', order_type: 'DINE_IN', free: 'yes', by: 'u1', approved_by: 'self' }));
    expect((await screen.findByTestId('discount-note')).textContent).not.toContain('Sale report');
  });

  it('the list: on the bill or the item, percent and Rs, "muft", "Khud"; orders and discounts counted apart', async () => {
    stubApi(routes());
    discountPage(`view=orders&${WEEK}`);
    await screen.findByRole('table', { name: 'Discount wale orders' });
    expect(heads('Discount wale orders')).toEqual(['Kab diya', 'Token', 'Order type', 'Kis par', 'Bill Rs', 'Discount', 'Rs', 'Kis ne', 'Kis ne ijazat di', 'Wajah']);
    expect(lines('Discount wale orders')).toEqual([
      ['Sun 20, 21:40', '133', 'Dine-in', 'Poora bill', '2,400', '7.5%', '180', 'Cashier A', 'Manager', 'Purana customer'],
      ['Sun 20, 21:40', '134', 'Dine-in', 'Poora bill', '850', '100% muft', '850', 'Cashier A', 'Manager', 'Purana customer'],
      ['Sun 20, 21:40', '135', 'Dine-in', 'Zinger Burger · Large', '480', 'Rs 80', '80', 'Manager', 'Khud', 'Purana customer'],
    ]);
    expect(screen.getByTestId('discounts-total')).toHaveTextContent('2 orders · 3 discounts · Rs 1,110. "Bill Rs" = discount se pehle');
  });

  it('empty, a range too long, an error', async () => {
    stubApi(routes(cancelAnswer, () => discountSummary({ total: totals(0, 0, '0.00', null, null) })));
    const none = discountPage(WEEK);
    expect(await screen.findByText('Koi discount nahi')).toBeInTheDocument();
    none.unmount();
    const long = discountPage('from=2026-11-01&to=2026-12-02');
    expect(await screen.findByRole('alert')).toHaveTextContent('Zyada se zyada 31 din.');
    long.unmount();
    stubApi({ ...routes(), [`GET ${DISCOUNT}`]: () => apiError(500, 'INTERNAL_ERROR') });
    discountPage(WEEK);
    expect(await screen.findByText('Discounts ki report nahi ban saki')).toBeInTheDocument();
  });
});

it('a reason or name with a word longer than a column breaks anywhere, in the tables and the lists; ordinary ones keep their words whole', async () => {
  const long = 'x'.repeat(200);
  const breaks = (text: string) => screen.getAllByText(text).filter(node => node.tagName !== 'OPTION').map(node => node.className.includes('[overflow-wrap:anywhere]'));
  stubApi(routes(params => (params.get('view') === 'items' ? cancelItems({ rows: [item(0, { reason: long, by: `${long}y`, item: `${long}z`, size: null })] }) : cancelSummary({ by_reason: [row('x', long, 8, 15, '7100.00')] })), params =>
    (params.get('view') === 'orders' ? discountOrders({ rows: [given(0, { reason: long })] }) : discountSummary({ by_giver: [row('u1', long, 7, 7, '2520.00')] }))));
  for (const page of [cancelPage, discountPage]) for (const view of ['summary', page === cancelPage ? 'items' : 'orders']) {
    const shown = page(`view=${view}&${WEEK}`);
    await screen.findAllByRole('table');
    expect([view, breaks(long)]).toEqual([view, [true]]);
    if (view === 'items') expect([breaks(`${long}y`), breaks(`${long}z`), breaks('Manager')]).toEqual([[true], [true], [false]]);
    shown.unmount();
  }
});

it('the amount of the largest held orders is written exactly', async () => {
  stubApi(routes(() => drafts({ total: { drafts: 2, amount: '3405599999999659440.00' } })));
  cancelPage(`view=drafts&${WEEK}`);
  expect(await screen.findByTestId('kpi-Delete hue drafts')).toHaveTextContent('Rs 3,405,599,999,999,659,440 ka saman tha');
});

it('both pages are under "Sale reports" at the top of the page', () => {
  expect(getBreadcrumb('/pos/reports/cancellations')).toEqual({ title: 'Cancellations', crumbs: ['Sale reports', 'Cancellations'] });
  expect(getBreadcrumb('/pos/reports/discounts')).toEqual({ title: 'Discounts', crumbs: ['Sale reports', 'Discounts'] });
});
