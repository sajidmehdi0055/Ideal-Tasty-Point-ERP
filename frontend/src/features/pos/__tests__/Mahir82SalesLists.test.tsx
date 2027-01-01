import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { CASHIER_CODES } from '../../../test/permissions';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { BillWisePage } from '../reports/BillWisePage';
import { SaleReportPage } from '../reports/SaleReportPage';
import { monthText, spanText } from '../reports/sales-format';
import type { BillRow, BillsReport, SaleLine, SaleReport } from '../reports/sales-list-types';
import { DAY } from './pos2-fixtures';

/* Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md): Sale report and Bill wise. */

let printed: string[] = [];
beforeEach(() => {
  printed = [];
  vi.spyOn(window, 'print').mockImplementation(() => {
    const root = document.getElementById('pos-a4-print');
    printed.push(root ? [...root.children].filter(node => node.tagName !== 'STYLE').map(node => node.textContent).join('') : '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const line = (key: string, change: Partial<SaleLine> = {}): SaleLine => ({
  key, name: null, shift: null, days: null, shifts: null, open: false, orders: 0, items: '0.00', discounts: '0.00', delivery_charges: '0.00', tax: '0.00', sale: '0.00', average: null,
  sale_per_day: null, cash: '0.00', card: '0.00', credit: '0.00', with_rider: '0.00', due: '0.00', written_off: '0.00', cancelled_later: '0.00', earlier_orders: '0.00', tax_difference: '0.00', not_paid: '0.00',
  by_type: { DINE_IN: '0.00', TAKEAWAY: '0.00', DELIVERY: '0.00', MARKET_DELIVERY: '0.00', CAR_SERVICE: '0.00' }, ...change,
});
const SAT = line('2026-12-19', { days: 1, orders: 215, items: '212600.00', discounts: '3100.00', delivery_charges: '5000.00', sale: '214500.00', average: '997.67', cash: '177500.00', card: '28000.00',
  credit: '9000.00', by_type: { DINE_IN: '51500.00', TAKEAWAY: '45000.00', DELIVERY: '108000.00', MARKET_DELIVERY: '10000.00', CAR_SERVICE: '0.00' } });
const SUN = line('2026-12-20', { days: 1, orders: 200, items: '198300.00', discounts: '3000.00', delivery_charges: '4700.00', sale: '200000.00', average: '1000.00', cash: '164000.00', card: '26000.00',
  credit: '7000.00', with_rider: '3000.00', by_type: { DINE_IN: '47000.00', TAKEAWAY: '42000.00', DELIVERY: '100000.00', MARKET_DELIVERY: '11000.00', CAR_SERVICE: '0.00' } });
const TOTAL = line('TOTAL', { days: 2, orders: 415, items: '410900.00', discounts: '6100.00', delivery_charges: '9700.00', sale: '414500.00', average: '998.80', cash: '341500.00', card: '54000.00',
  credit: '16000.00', with_rider: '3000.00', by_type: { DINE_IN: '98500.00', TAKEAWAY: '87000.00', DELIVERY: '208000.00', MARKET_DELIVERY: '21000.00', CAR_SERVICE: '0.00' } });
const saleReport = (change: Partial<SaleReport> = {}): SaleReport =>
  ({ by: 'day', from: '2026-12-19', to: '2026-12-20', order_type: null, lines: [SAT, SUN], total: TOTAL, server_time: '2026-12-20T21:42:00.000000Z', ...change });

const days = () => json([{ ...DAY, business_date: '2026-12-20' }]);
const rowOf = (table: string, name: string) => within(screen.getByRole('table', { name: table })).getByRole('rowheader', { name }).closest('tr')!;
const cells = (table: string, name: string) => [...rowOf(table, name).querySelectorAll('td')].map(cell => cell.textContent);
/** The cells of a bill's row, found by the button that opens it. */
const billCells = (number: number) => [...screen.getByRole('button', { name: `Bill ${number} kholein` }).closest('tr')!.querySelectorAll('td')].map(cell => cell.textContent);
const heads = (table: string) => within(screen.getByRole('table', { name: table })).getAllByRole('columnheader').map(cell => cell.textContent);
const paramsOf = (call: { url: URL }) => Object.fromEntries(call.url.searchParams);

describe('Sale report', () => {
  const PATH = '/api/pos/reports/sales';
  const routes = (report: SaleReport | ((params: URLSearchParams) => SaleReport) = saleReport()) => ({
    'GET /api/pos/days': days, [`GET ${PATH}`]: (call: { url: URL }) => json(typeof report === 'function' ? report(call.url.searchParams) : report),
  });

  it('opens by day on this week, with the two tables of the design; a day leads to its bills', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER' });
    expect(await screen.findByText('Sat 19 se Sun 20 Dec 2026 · 2 din')).toBeInTheDocument();
    expect(paramsOf(stub.calls('GET', PATH)[0]!)).toEqual({ by: 'day', from: '2026-12-14', to: '2026-12-20' });
    expect(heads('Din ke hisaab se sale')).toEqual(['Din', 'Orders', 'Items', 'Discount', 'Delivery', 'Tax', 'Sale', 'Ausat', 'Cash', 'Card / Jazz', 'Udhaar', 'Baqi']);
    expect(cells('Din ke hisaab se sale', 'Sun 20 Dec')).toEqual(['200', '198,300', '3,000', '4,700', '0', '200,000', '1,000', '164,000', '26,000', '7,000', '3,000']);
    expect(cells('Din ke hisaab se sale', 'Total')).toEqual(['415', '410,900', '6,100', '9,700', '0', '414,500', '999', '341,500', '54,000', '16,000', '3,000']);
    expect(cells('Har din, order type ke hisaab se', 'Sat 19 Dec')).toEqual(['51,500', '45,000', '108,000', '10,000', '0', '214,500']);
    expect(screen.getByRole('link', { name: 'Sun 20 Dec' })).toHaveAttribute('href', '/pos/reports/bills?from=2026-12-20&to=2026-12-20');
    for (const absent of ['own-range-note', 'extra-note', 'not-paid-note', 'tax-note']) expect(screen.queryByTestId(absent)).not.toBeInTheDocument();
  });

  it('the rarer rows get a named column only when present, and the page says why a column does not add up', async () => {
    stubApi(routes(saleReport({
      lines: [line('2026-12-19', { days: 1, orders: 2, items: '900.00', sale: '900.00', with_rider: '450.00', written_off: '450.00' }),
        line('2026-12-20', { days: 1, open: true, orders: 1, items: '600.00', sale: '300.00', cash: '750.00', earlier_orders: '-450.00', not_paid: '300.00' })],
      total: line('TOTAL', { days: 2, open: true, orders: 3, items: '1500.00', sale: '1200.00', cash: '750.00', written_off: '450.00', not_paid: '300.00' }),
    })));
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER' });
    expect(await screen.findByText('Sat 19 se Sun 20 Dec 2026 (ab tak) · 2 din')).toBeInTheDocument();
    expect(heads('Din ke hisaab se sale').slice(-3)).toEqual(['Baqi', 'Write-off', 'Pehle ke din']);
    expect(cells('Din ke hisaab se sale', 'Sun 20 Dec (ab tak)').slice(-3)).toEqual(['0', '0', '−450']);
    expect(screen.getByTestId('own-range-note')).toHaveTextContent('us din ke aakhir ka');
    expect(screen.getByTestId('extra-note')).toHaveTextContent('Pehle ke din = Pehle ke dinon ke orders ka paisa');
    expect(screen.getByTestId('not-paid-note')).toHaveTextContent('Rs 300');
  });

  it('Mahir 11.3: the tax difference of a rider paid digitally later has its own named column', async () => {
    stubApi(routes(saleReport({
      lines: [line('2026-12-19', { days: 1, orders: 1, items: '1000.00', tax: '150.00', sale: '1150.00', with_rider: '1150.00' }), line('2026-12-20', { days: 1, card: '1080.00', earlier_orders: '-1080.00' })],
      total: line('TOTAL', { days: 2, orders: 1, items: '1000.00', tax: '150.00', sale: '1150.00', card: '1080.00', tax_difference: '70.00' }),
    })));
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER' });
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    expect(heads('Din ke hisaab se sale').slice(-2)).toEqual(['Pehle ke din', 'Tax ka farq']);
    expect(cells('Din ke hisaab se sale', 'Total').at(-1)).toBe('70');
    expect(screen.getByTestId('extra-note')).toHaveTextContent('Tax ka farq (rider ya Due, digital payment)');
  });

  it('by month: six months to this one; daily average; a month without days is "—"; a month opens its days', async () => {
    const month = line('2026-12', { days: 20, open: true, orders: 3900, items: '3840000.00', sale: '3840000.00', average: '984.62', sale_per_day: '192000.00', cash: '3840000.00' });
    const stub = stubApi(routes(params => (params.get('by') === 'month'
      ? saleReport({ by: 'month', from: '2026-11', to: '2026-12', lines: [line('2026-11', { days: 0 }), month], total: { ...month, key: 'TOTAL' } }) : saleReport())));
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER' });
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    await userEvent.click(screen.getByRole('button', { name: 'Mahina' }));
    expect(await screen.findByText('Nov 2026 se Dec 2026 · 2 mahine')).toBeInTheDocument();
    const last = () => paramsOf(stub.calls('GET', PATH).at(-1)!);
    expect(last()).toEqual({ by: 'month', from: '2026-07', to: '2026-12' });
    expect(heads('Mahine ke hisaab se sale')).toEqual(['Mahina', 'Din', 'Orders', 'Items', 'Discount', 'Delivery', 'Tax', 'Sale', 'Rozana ausat', 'Ausat bill', 'Cash', 'Card / Jazz', 'Udhaar']);
    expect(cells('Mahine ke hisaab se sale', 'Dec 2026 (ab tak)').slice(0, 9)).toEqual(['20', '3,900', '3,840,000', '0', '0', '0', '3,840,000', '192,000', '985']);
    expect(new Set(cells('Mahine ke hisaab se sale', 'Nov 2026'))).toEqual(new Set(['—']));
    expect(screen.queryByRole('link', { name: 'Nov 2026' })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Muddat'), 'Pichle 12 mahine');
    await waitFor(() => expect(last()).toEqual({ by: 'month', from: '2026-01', to: '2026-12' }));
    expect(await screen.findByRole('link', { name: 'Dec 2026 (ab tak)' })).toHaveAttribute('href', '/pos/reports/sales?by=day&from=2026-12-01&to=2026-12-31');
  });

  it('a link\'s days and order type are what the page opens with', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER', route: '/pos/reports/sales?by=day&from=2026-11-01&to=2026-11-30&order_type=DELIVERY' });
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    expect(paramsOf(stub.calls('GET', PATH)[0]!)).toEqual({ by: 'day', from: '2026-11-01', to: '2026-11-30', order_type: 'DELIVERY' });
  });

  it('cashier: shifts, and the money of no shift on its own line; order type: one table only', async () => {
    const rider = line('NO_SHIFT', { orders: 4, sale: '3000.00', with_rider: '3000.00', average: '750.00' });
    stubApi(routes(params => (params.get('by') === 'cashier'
      ? saleReport({ by: 'cashier', lines: [line('u1', { name: 'Ali', shifts: 7, orders: 560, sale: '550000.00', cash: '550000.00' }), rider], total: { ...TOTAL, shifts: 20 } })
      : params.get('by') === 'order_type' ? saleReport({ by: 'order_type', lines: [line('DINE_IN', { orders: 4 })] }) : saleReport())));
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER' });
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    await userEvent.click(screen.getByRole('button', { name: 'Cashier' }));
    await screen.findByRole('table', { name: 'Cashier ke hisaab se sale' });
    expect(screen.getByRole('button', { name: 'Cashier' })).toHaveAttribute('aria-pressed', 'true');
    expect(cells('Cashier ke hisaab se sale', 'Ali').slice(0, 2)).toEqual(['7', '560']);
    expect(cells('Cashier ke hisaab se sale', 'Rider ke paas, abhi nahi mila').slice(0, 2)).toEqual(['', '4']);
    await userEvent.click(screen.getByRole('button', { name: 'Order type' }));
    await screen.findByRole('table', { name: 'Order type ke hisaab se sale' });
    expect(screen.getAllByRole('table')).toHaveLength(1);
  });

  it('more than 31 days or 12 months is refused here, without a request', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER', route: '/pos/reports/sales?by=day&from=2026-11-01&to=2026-12-02' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Zyada se zyada 31 din.');
    await userEvent.click(screen.getByRole('button', { name: 'Mahina' }));
    await waitFor(() => expect(stub.calls('GET', PATH)).toHaveLength(1));
    const from = screen.getByLabelText('Mahina se');
    await userEvent.clear(from);
    await userEvent.type(from, '2025-12');
    expect(screen.getByRole('alert')).toHaveTextContent('Zyada se zyada 12 mahine.');
    expect(stub.calls('GET', PATH)).toHaveLength(1);
  });

  it('prints both tables, downloads the CSV of the same filters; nothing in the range', async () => {
    const stub = stubApi({ ...routes(), [`GET ${PATH}.csv`]: () => new Response('\ufeffline\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const view = renderWithAuth(<SaleReportPage />, { role: 'MANAGER' });
    await screen.findByRole('table', { name: 'Din ke hisaab se sale' });
    await userEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printed[0]).toMatch(/Sale report.*Sat 19 se Sun 20 Dec 2026.*Din ke hisaab se sale.*Har din, order type/));
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(stub.calls('GET', `${PATH}.csv`)[0]!.url.search).toBe('?by=day&from=2026-12-14&to=2026-12-20');
    view.unmount();
    stubApi(routes(saleReport({ lines: [], total: line('TOTAL', { days: 0 }) })));
    renderWithAuth(<SaleReportPage />, { role: 'MANAGER' });
    expect(await screen.findByText('In dinon mein koi business day nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
  });
});

const bill = (number: number, change: Partial<BillRow> = {}): BillRow => ({
  id: `b${number}`, order_id: `o${number}`, bill_number: number, business_date: '2026-12-14', paid_at: '2026-12-14T04:12:00.000000Z', order_number: 9000 + number, token_no: 1, order_type: 'TAKEAWAY',
  cashier_name: 'Ali', payments: [{ name: 'Cash', kind: 'CASH', amount: '850.00' }], items: '850.00', discounts: '0.00', delivery_charges: '0.00', tax: '0.00', total: '850.00', ...change,
});
const billsReport = (change: Partial<BillsReport> = {}): BillsReport => ({
  from: '2026-12-14', to: '2026-12-20', next_cursor: 'next',
  rows: [bill(4821, { token_no: null, order_type: 'DINE_IN' }), bill(4828, { token_no: 9, payments: [{ name: 'Cash', kind: 'CASH', amount: '1000.00' }, { name: 'Card', kind: 'CARD', amount: '850.00' }] }),
    bill(4826, { payments: [{ name: 'Credit (udhaar)', kind: 'CREDIT', amount: '850.00' }] })],
  total: { bills: 1328, items: '1282900.00', discounts: '17200.00', delivery_charges: '30300.00', tax: '0.00', total: '1296000.00' },
  cashier_options: [{ id: 'u1', name: 'Ali' }, { id: 'u2', name: 'Bilal' }], method_options: [{ id: 'm1', name: 'Cash', kind: 'CASH' }, { id: 'm4', name: 'Credit (udhaar)', kind: 'CREDIT' }],
  server_time: '2026-12-20T21:42:00.000000Z', ...change,
});

describe('Bill wise', () => {
  const PATH = '/api/pos/reports/bills';
  const routes = (report: (params: URLSearchParams) => BillsReport = () => billsReport()) => ({ 'GET /api/pos/days': days, [`GET ${PATH}`]: (call: { url: URL }) => json(report(call.url.searchParams)) });
  const last = (stub: ReturnType<typeof stubApi>) => paramsOf(stub.calls('GET', PATH).at(-1)!);

  it('shows the bills and the total of every page', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<BillWisePage />, { role: 'MANAGER' });
    expect(await screen.findByText('Mon 14 se Sun 20 Dec 2026 · 1,328 bills')).toBeInTheDocument();
    expect(last(stub)).toEqual({ from: '2026-12-20', to: '2026-12-20' });
    expect(heads('Bills')).toEqual(['Bill', 'Waqt', 'Order', 'Type', 'Cashier', 'Paisa kaise aaya', 'Items', 'Discount', 'Delivery', 'Tax', 'Total']);
    expect(billCells(4821)).toEqual(['14 Dec, 9:12 AM', '#13821', 'Dine-in', 'Ali', 'Cash', '850', '0', '0', '0', '850']);
    expect(billCells(4828).slice(1, 5)).toEqual(['#13828 · T9', 'Takeaway', 'Ali', 'Cash 1,000 + Card 850']);
    expect(billCells(4826)[4]).toBe('Udhaar');
    expect(cells('Bills', 'Sab 1,328 bills').slice(-5)).toEqual(['1,282,900', '17,200', '30,300', '0', '1,296,000']);
    expect(screen.getByTestId('bills-shown')).toHaveTextContent('1 se 3, kul 1,328');
  });

  it('pages on and back with the cursor; another filter starts at the first page', async () => {
    const stub = stubApi(routes(params => (params.get('cursor') === 'next' ? billsReport({ rows: [bill(5000)], next_cursor: null }) : billsReport())));
    renderWithAuth(<BillWisePage />, { role: 'MANAGER' });
    await screen.findByTestId('bills-shown');
    expect(screen.getByRole('button', { name: 'Pichla' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Agla' }));
    await waitFor(() => expect(screen.getByTestId('bills-shown')).toHaveTextContent('51 se 51, kul 1,328'));
    expect(last(stub).cursor).toBe('next');
    expect(screen.getByRole('button', { name: 'Agla' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Pichla' }));
    await waitFor(() => expect(screen.getByTestId('bills-shown')).toHaveTextContent('1 se 3'));
    await userEvent.click(screen.getByRole('button', { name: 'Agla' }));
    await waitFor(() => expect(screen.getByTestId('bills-shown')).toHaveTextContent('51 se 51'));
    await userEvent.selectOptions(screen.getByLabelText('Paisa kaise aaya'), 'Udhaar');
    await waitFor(() => expect(last(stub)).toEqual({ from: '2026-12-20', to: '2026-12-20', method: 'm4' }));
  });

  it('the filters go to the server; a number that is no number is refused here', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<BillWisePage />, { role: 'MANAGER', route: '/pos/reports/bills?from=2026-12-14&to=2026-12-14&order_type=DELIVERY' });
    await screen.findByTestId('bills-shown');
    await userEvent.selectOptions(screen.getByLabelText('Cashier'), 'Bilal');
    await userEvent.type(screen.getByLabelText('Bill ya order number'), '4823');
    await waitFor(() => expect(last(stub)).toEqual({ from: '2026-12-14', to: '2026-12-14', order_type: 'DELIVERY', cashier_id: 'u2', number: '4823' }));
    await userEvent.type(screen.getByLabelText('Bill ya order number'), 'x');
    expect(await screen.findByRole('alert')).toHaveTextContent('Bill ya order number likhein, jaise 4823 ya ITP-4823.');
    expect(stub.calls('GET', PATH).some(call => call.url.searchParams.get('number') === '4823x')).toBe(false);
  });

  it('a bill opens only for a reader who may see orders', async () => {
    const stub = stubApi({ ...routes(), 'GET /api/pos/orders/o4821': () => apiError(404, 'POS_ORDER_NOT_FOUND') });
    const manager = renderWithAuth(<BillWisePage />, { role: 'MANAGER' });
    await userEvent.click(await screen.findByRole('button', { name: 'Bill 4821 kholein' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(stub.calls('GET', '/api/pos/orders/o4821')).toHaveLength(1);
    manager.unmount();
    renderWithAuth(<BillWisePage />, { role: 'ACCOUNTANT' });
    expect(await screen.findByRole('rowheader', { name: '4821' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /kholein/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Bill dabayein/)).not.toBeInTheDocument();
  });

  it('prints the page shown and says so; a CSV that is too large says what to do; no bills', async () => {
    stubApi({ ...routes(), [`GET ${PATH}.csv`]: () => apiError(400, 'BILLS_EXPORT_TOO_LARGE', 'too many', { max_rows: 5000 }) });
    const view = renderWithAuth(<BillWisePage />, { role: 'MANAGER' });
    await screen.findByTestId('bills-shown');
    await userEvent.click(screen.getByRole('button', { name: /Print \/ PDF/ }));
    await waitFor(() => expect(printed[0]).toMatch(/Bill wise.*1,328 bills · is kaghaz par 1 se 3, kul 1,328.*Sab 1,328 bills/));
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    expect(screen.getByTestId('bills-limits')).toHaveTextContent('Print mein sirf is page ke bills aate hain. CSV ek dafa mein zyada se zyada 5,000 bills deta hai');
    expect(await screen.findByText(/Ek file ke liye bills bohat zyada hain \(zyada se zyada 5,000\)\. Din ya filter kam kar ke dobara download karein\./)).toBeInTheDocument();
    expect(screen.queryByTestId('bills-tax-note')).not.toBeInTheDocument();
    view.unmount();
    // Tax inside the prices: 300 of items holds 41.38 of tax, and the page says so.
    stubApi(routes(() => billsReport({ total: { bills: 1, items: '300.00', discounts: '0.00', delivery_charges: '0.00', tax: '41.38', total: '300.00' } })));
    const inclusive = renderWithAuth(<BillWisePage />, { role: 'MANAGER' });
    expect(await screen.findByTestId('bills-tax-note')).toHaveTextContent('Tax mein se Rs 41.38 prices ke andar hai, Total mein dobara nahi jurta.');
    inclusive.unmount();
    stubApi(routes(() => billsReport({ rows: [], next_cursor: null, total: { bills: 0, items: '0.00', discounts: '0.00', delivery_charges: '0.00', tax: '0.00', total: '0.00' } })));
    renderWithAuth(<BillWisePage />, { role: 'MANAGER' });
    expect(await screen.findByText('Koi bill nahi')).toBeInTheDocument();
  });
});

it('no permission; the breadcrumbs; how ranges are written', () => {
  for (const page of [<SaleReportPage key="s" />, <BillWisePage key="b" />]) {
    const view = renderWithAuth(page, { permissions: CASHIER_CODES, role: 'CASHIER' });
    expect(screen.getByText(/You don't have access to/)).toBeInTheDocument();
    view.unmount();
  }
  expect(['sales', 'bills'].map(name => getBreadcrumb(`/pos/reports/${name}`).title)).toEqual(['Sale report', 'Bill wise']);
  expect([spanText('2026-12-14', '2026-12-20'), spanText('2026-11-28', '2026-12-04'), spanText('2026-12-28', '2027-01-03'), spanText('2026-12-20', '2026-12-20'), monthText('2026-07')])
    .toEqual(['Mon 14 se Sun 20 Dec 2026', 'Sat 28 Nov se Fri 4 Dec 2026', 'Mon 28 Dec 2026 se Sun 3 Jan 2027', 'Sun 20 Dec 2026', 'Jul 2026']);
});
