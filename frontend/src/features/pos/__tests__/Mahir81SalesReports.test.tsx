import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { CASHIER_CODES } from '../../../test/permissions';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { DayPackPage } from '../reports/DayPackPage';
import { ShiftsPage } from '../pay/ShiftsPage';
import { RegistersPage } from '../reports/RegistersPage';
import { amount, changeText, clock, rangeText, wholeRupees } from '../reports/sales-format';
import { ZReportPage } from '../reports/ZReportPage';
import { ZSlip80 } from '../reports/ZSlip80';
import { DAY } from './pos2-fixtures';
import { packReport, registersReport, zReport } from './sales-report-fixtures';

/* Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md): Z-report, its 80 mm slip, Registers, Din ka pack. */

let printed: string[] = [];
beforeEach(() => {
  printed = [];
  vi.spyOn(window, 'print').mockImplementation(() => {
    const root = document.getElementById('pos-receipt-print') ?? document.getElementById('pos-a4-print');
    printed.push(root ? [...root.children].filter(node => node.tagName !== 'STYLE').map(node => node.textContent).join('') : '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const days = () => json([{ ...DAY, business_date: '2026-12-20' }]);
const rowOf = (table: string, name: string) => within(screen.getByRole('table', { name: table })).getByRole('rowheader', { name }).closest('tr')!;
const cells = (table: string, name: string) => [...rowOf(table, name).querySelectorAll('td')].map(cell => cell.textContent);

describe('Z-report', () => {
  const routes = (report = zReport()) => ({ 'GET /api/pos/days': days, 'GET /api/pos/reports/z': () => json(report) });

  it('opens on the business day (not the calendar day) and shows the design\'s tables', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<ZReportPage />, { role: 'MANAGER', route: '/pos/reports/z' });
    expect(await screen.findByText('Sun 20 Dec 2026 · din band 21 Dec, 2:40 AM · 3 shifts')).toBeInTheDocument();
    expect(Object.fromEntries(stub.calls('GET', '/api/pos/reports/z')[0]!.url.searchParams)).toEqual({ from: '2026-12-20', to: '2026-12-20' });
    expect(screen.getByTestId('kpi-Total sale')).toHaveTextContent('Rs 200,000');
    expect(screen.getByTestId('kpi-Cash ka farq')).toHaveTextContent('Rs 100 kam');
    expect(cells('Order type', 'Delivery')).toEqual(['96', '96,800', '1,500', '4,700', '0', '100,000', '50.0', '1,042']);
    expect(cells('Order type', 'Car Service')).toEqual(['0', '0', '0', '0', '0', '0', '0.0', '0']);
    expect(cells('Order type', 'Total')).toEqual(['200', '198,300', '3,000', '4,700', '0', '200,000', '100', '1,000']);
    expect(screen.getByTestId('items-note')).toHaveTextContent('Items mein se cancel nikal diya hai (201,900 − 3,600). Refund Rs 1,200, alag dikhta hai.');
    expect(cells('Paisa kis tarah aaya', 'Udhaar')).toEqual(['8', '7,000']);
    expect(cells('Paisa kis tarah aaya', 'Rider ke paas, abhi nahi mila')).toEqual(['4', '3,000']);
    expect(cells('Cancel', 'Total')).toEqual(['5', '1,300', '2,300', '3,600']);
    expect(cells('Galle ka cash', '− Kharcha: Gas')).toEqual(['2,500']);
    expect(cells('Galle ka cash', '= Hona chahiye')).toEqual(['29,000']);
    expect(cells('Galle ka cash', 'Farq')).toEqual(['−100']);
    expect(cells('Department ki sale', 'Deals')).toEqual(['5', '29.4', '58,300']);
    for (const absent of ['chosen-note', 'not-paid-note', 'open-shifts-note', 'earlier-note']) expect(screen.queryByTestId(absent)).not.toBeInTheDocument();
  });

  it('an open day: the unpaid orders apart, the count waits, the rarer drawer parts are named', async () => {
    const report = zReport();
    stubApi(routes({
      ...report, days: [{ ...report.days[0]!, status: 'OPEN', closed_at: null }], not_paid: { orders: 2, amount: '900.00' },
      payments: [...report.payments, { kind: 'EARLIER_ORDERS', name: null, method_kind: null, count: 1, amount: '-450.00' }],
      cash: { ...report.cash, other_in: '100.00', rider_change_out: '500.00', counted: null, difference: null, closed_difference: null, open_shifts: 1 },
    }));
    renderWithAuth(<ZReportPage />, { role: 'OWNER' });
    expect(await screen.findByText(/ab tak, 2:42 AM \(din khula hai\)/)).toBeInTheDocument();
    expect(screen.getByTestId('not-paid-note')).toHaveTextContent('Abhi paid nahi: 2 order, items Rs 900. Sale mein shamil nahi.');
    expect(cells('Paisa kis tarah aaya', 'Pehle ke dinon ke orders ka paisa')).toEqual(['1', '−450']);
    expect(screen.getByTestId('earlier-note')).toHaveTextContent('Rs 450');
    expect(cells('Galle ka cash', '+ Aur cash aaya')).toEqual(['100']);
    expect(cells('Galle ka cash', '− Rider ko khulla')).toEqual(['500']);
    expect(cells('Galle ka cash', 'Farq')).toEqual(['—']);
    expect(screen.getByTestId('kpi-Cash ka farq')).toHaveTextContent('1 khuli shift ki ginti baqi');
  });

  it('a chosen shift goes to the server and the page says what is left out; another range starts with all shifts', async () => {
    const stub = stubApi({ ...routes(), 'GET /api/pos/reports/z': call => json(zReport({ chosen: call.url.searchParams.has('shift_id') })) });
    renderWithAuth(<ZReportPage />, { role: 'MANAGER' });
    await screen.findByTestId('kpi-Orders');
    await userEvent.selectOptions(screen.getByLabelText('Shift'), 'POS 2 · Bilal');
    expect(await screen.findByTestId('chosen-note')).toHaveTextContent('woh kisi shift mein nahi');
    const last = () => Object.fromEntries(stub.calls('GET', '/api/pos/reports/z').at(-1)!.url.searchParams);
    expect(last()).toEqual({ from: '2026-12-20', to: '2026-12-20', shift_id: 's2' });
    await userEvent.selectOptions(screen.getByLabelText('Muddat'), 'Is hafte');
    await waitFor(() => expect(last()).toEqual({ from: '2026-12-14', to: '2026-12-20' }));
  });

  it('a range over 31 days or upside down is refused here, without a request', async () => {
    const stub = stubApi(routes());
    renderWithAuth(<ZReportPage />, { role: 'MANAGER' });
    await screen.findByTestId('kpi-Orders');
    const from = screen.getByLabelText('Din se');
    await userEvent.clear(from);
    await userEvent.type(from, '2026-11-19');
    expect(screen.getByRole('alert')).toHaveTextContent('Zyada se zyada 31 din.');
    expect(stub.calls('GET', '/api/pos/reports/z')).toHaveLength(1);
    await userEvent.clear(from);
    await userEvent.type(from, '2026-12-21');
    expect(screen.getByRole('alert')).toHaveTextContent('Pehla din aakhri din ke baad nahi ho sakta.');
  });

  it('prints the 80 mm slip and the A4 page, and downloads the CSV of the same filters', async () => {
    const stub = stubApi({ ...routes(), 'GET /api/pos/reports/z.csv': () => new Response('\ufeffsection\r\n', { status: 200, headers: { 'Content-Type': 'text/csv' } }) });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderWithAuth(<ZReportPage />, { role: 'MANAGER' });
    await screen.findByTestId('kpi-Orders');
    await userEvent.click(screen.getByRole('button', { name: /Slip print \(80 mm\)/ }));
    await waitFor(() => expect(printed[0]).toMatch(/Z-REPORT.*Sun 20 Dec 2026.*TOTAL SALE200,000/));
    await userEvent.click(screen.getByRole('button', { name: /A4 \/ PDF/ }));
    await waitFor(() => expect(printed[1]).toMatch(/Z-report.*Shift: sab · Cashier: sab.*Order type.*Department ki sale/));
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(stub.calls('GET', '/api/pos/reports/z.csv')[0]!.url.search).toBe('?from=2026-12-20&to=2026-12-20');
  });

  it('no business day in the range; an error can be tried again; no permission', async () => {
    stubApi(routes(zReport({ days: [], shift_options: [] })));
    const first = renderWithAuth(<ZReportPage />, { role: 'MANAGER' });
    expect(await screen.findByText('In dinon mein koi business day nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    first.unmount();
    let fail = true;
    stubApi({ ...routes(), 'GET /api/pos/reports/z': () => (fail ? apiError(500, 'INTERNAL_ERROR') : json(zReport())) });
    const second = renderWithAuth(<ZReportPage />, { role: 'MANAGER' });
    expect(await screen.findByText('Z-report nahi ban saki')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /again|retry/i }));
    expect(await screen.findByTestId('kpi-Orders')).toBeInTheDocument();
    second.unmount();
    for (const page of [<ZReportPage key="z" />, <RegistersPage key="r" />, <DayPackPage key="p" />]) {
      const view = renderWithAuth(page, { permissions: CASHIER_CODES, role: 'CASHIER' });
      expect(screen.getByText(/You don't have access to/)).toBeInTheDocument();
      view.unmount();
    }
  });
});

describe('80 mm slip', () => {
  it('matches the snapshot', () => {
    const { container } = render(<ZSlip80 report={zReport()} shift="sab" cashier="sab" printedBy="Ahmed" printedAt="2026-12-20T21:42:00.000Z" />);
    expect(container.textContent).toContain('Khula 9:00 AM · Band 2:40 AM');
    expect(container.textContent).toContain('Print 21 Dec, 2:42 AM · Ahmed');
    expect(container.textContent).not.toContain('Car Service');
    expect(container.textContent).toContain('− Kharcha4,800');
    expect(container).toMatchSnapshot();
  });
});

describe('80 mm slip with tax inside the prices', () => {
  it('adds up: the tax inside is named under the total, not added', () => {
    const report = zReport();
    render(<ZSlip80 report={{ ...report, total: { ...report.total, tax: '662.00' } }} shift="sab" cashier="sab" printedBy="Ahmed" printedAt="2026-12-20T21:42:00.000Z" />);
    expect(screen.getByTestId('z-slip-80')).toHaveTextContent('Tax0TOTAL SALE200,000Qeemat mein shamil tax662');
  });
});

describe('Z-report with tax inside the prices', () => {
  it('says so under the order type table', async () => {
    const report = zReport();
    stubApi({ 'GET /api/pos/days': days, 'GET /api/pos/reports/z': () => json({ ...report, total: { ...report.total, tax: '662.00' } }) });
    renderWithAuth(<ZReportPage />, { role: 'OWNER' });
    expect(await screen.findByTestId('items-note')).toHaveTextContent('Tax mein se Rs 662 qeemat mein pehle se shamil hai.');
  });
});

describe('Registers', () => {
  it('one line per shift, both tables with totals, the reason of the difference; a line opens the shift', async () => {
    stubApi({ 'GET /api/pos/days': days, 'GET /api/pos/reports/registers': () => json(registersReport()) });
    renderWithAuth(<RegistersPage />, { role: 'MANAGER' });
    expect(await screen.findByRole('heading', { name: 'Sun 20 Dec 2026 · 3 shifts' })).toBeInTheDocument();
    expect([...within(screen.getByRole('table', { name: 'Shifts' })).getAllByRole('row')[1]!.querySelectorAll('td')].map(cell => cell.textContent))
      .toEqual(['Ali', '20 Dec 9:05 AM', '21 Dec 2:20 AM', '70,000', '12,000', '3,000', '85,000']);
    expect(cells('Shifts', 'Total').slice(3)).toEqual(['164,000', '26,000', '7,000', '197,000']);
    expect(cells('Galle ka cash', 'POS 2')).toEqual(['5,000', '58,000', '2,000', '500', '1,000', '52,000', '11,500', '11,400', '−100']);
    expect(screen.getByTestId('differences')).toHaveTextContent('POS 2 · Bilal: Rs 11,400 gine, Rs 11,500 hone chahiye thay. Note: "Khulla dene mein ghalti". Abhi Manager ne check nahi kiya.');
    expect(screen.getByTestId('registers-note')).toHaveTextContent('(pehle ke dinon ke orders ka rider ya Due ka paisa bhi)');
    expect(screen.getByTestId('registers-note')).toHaveTextContent('Rs 3,000 abhi riders ke paas hai');
    expect(screen.getByRole('link', { name: /Bilal ki shift kholein/ })).toHaveAttribute('href', '/pos/shifts?open=s2');
  });

  it('the Shifts page opens the shift of the link', async () => {
    const stub = stubApi({ 'GET /api/pos/days': days, 'GET /api/pos/shifts': () => json([]), 'GET /api/pos/shifts/s2': () => apiError(404, 'POS_SHIFT_NOT_FOUND') });
    renderWithAuth(<ShiftsPage />, { role: 'MANAGER', route: '/pos/shifts?open=s2' });
    expect(await screen.findByRole('dialog', { name: 'Shift' })).toBeInTheDocument();
    await waitFor(() => expect(stub.calls('GET', '/api/pos/shifts/s2')).toHaveLength(1));
  });

  it('an open shift and rider change: the count waits, the extra column is named; no link without pos.shift.manage', async () => {
    const report = registersReport();
    const [first, ...rest] = report.rows;
    stubApi({
      'GET /api/pos/days': days,
      'GET /api/pos/reports/registers': () => json({ ...report, rows: [{ ...first!, status: 'OPEN', closed_at: null, closed_by_name: null, counted: null, difference: null, rider_change_out: '500.00' }, ...rest] }),
    });
    renderWithAuth(<RegistersPage />, { permissions: ['pos.order.view', 'pos.report.view'], role: 'MANAGER' });
    expect(await screen.findByRole('columnheader', { name: '− Rider ko khulla' })).toBeInTheDocument();
    expect(cells('Galle ka cash', 'POS 1').slice(-2)).toEqual(['—', '—']);
    expect(screen.getByTestId('open-note')).toHaveTextContent('1 shift abhi khuli hai');
    expect(screen.queryByRole('link', { name: /shift kholein/ })).not.toBeInTheDocument();
  });

  it('sends the filters', async () => {
    const stub = stubApi({ 'GET /api/pos/days': days, 'GET /api/pos/reports/registers': () => json(registersReport()) });
    renderWithAuth(<RegistersPage />, { role: 'MANAGER' });
    await screen.findByTestId('differences');
    await userEvent.selectOptions(screen.getByLabelText('Haalat'), 'Band');
    await userEvent.selectOptions(await screen.findByLabelText('Counter'), 'POS 2');
    await userEvent.selectOptions(screen.getByLabelText('Cashier'), 'Bilal');
    await userEvent.click(screen.getByLabelText('Sirf farq wali'));
    await waitFor(() => expect(Object.fromEntries(stub.calls('GET', '/api/pos/reports/registers').at(-1)!.url.searchParams))
      .toEqual({ from: '2026-12-20', to: '2026-12-20', status: 'CLOSED', counter_id: 'c2', cashier_id: 'u2', only_difference: 'true' }));
    await screen.findByTestId('differences');
    expect(screen.queryByTestId('registers-note')).not.toBeInTheDocument();
  });
});

describe('Daily pack', () => {
  it('DASH-1: `?date=` (the dashboard\'s link) opens that day', async () => {
    const stub = stubApi({ 'GET /api/pos/reports/pack': () => json(packReport()) });
    renderWithAuth(<DayPackPage />, { role: 'OWNER', route: '/pos/reports/pack?date=2026-12-13' });
    await waitFor(() => expect(stub.calls('GET', '/api/pos/reports/pack')[0]?.url.searchParams.get('date')).toBe('2026-12-13'));
  });

  it('the design\'s figures; the previous day button; last year empty', async () => {
    const stub = stubApi({ 'GET /api/pos/reports/pack': () => json(packReport()) });
    renderWithAuth(<DayPackPage />, { role: 'OWNER' });
    expect(await screen.findByTestId('kpi-Sale')).toHaveTextContent('Rs 200,000+5.3% pichle Sunday se');
    expect(cells('Din ki sale', 'Dine-in orders')).toEqual(['40', '38', '+5.3%', '44', '−9.1%']);
    expect(cells('Din ki sale', 'Ausat bill (Rs)')).toEqual(['1,000', '969', '+3.2%', '950', '+5.3%']);
    expect(screen.getByRole('heading', { name: 'Mahina ab tak: 1 se 20 Dec' })).toBeInTheDocument();
    expect(cells('Mahina ab tak', 'Sab orders')).toEqual(['3,900', '195']);
    expect(screen.getByText('Ausat bill Rs 985. Rozana ausat = ab tak ÷ 20 din.')).toBeInTheDocument();
    expect(screen.getByTestId('no-last-year')).toHaveTextContent('Dec 2025 ka poora record is software mein nahi');
    await userEvent.click(screen.getByRole('button', { name: 'Pichla din' }));
    await waitFor(() => expect(stub.calls('GET', '/api/pos/reports/pack').map(call => call.url.search)).toEqual(['', '?date=2026-12-19']));
  });

  it('a missing day is "—", never 0; last year shows when it is there', async () => {
    const report = packReport();
    stubApi({
      'GET /api/pos/reports/pack': () => json({
        ...report, month: null, month_date: null, changes: report.changes.map(row => ({ ...row, month: null })),
        last_year: { date: '2025-12-20', day: { sale: '160000.00', sale_change: '25.0', orders: 160, orders_change: '25.0' }, month_to_date: { sale: '4000000.00', sale_change: '-4.0', orders: 0, orders_change: null } },
      }),
    });
    renderWithAuth(<DayPackPage />, { role: 'OWNER' });
    await screen.findByTestId('kpi-Sale');
    expect(cells('Din ki sale', 'Sale (Rs)')).toEqual(['200,000', '190,000', '+5.3%', '—', '—']);
    expect(screen.getByTestId('missing-note')).toHaveTextContent('pichle mahine mein yeh tareekh nahi');
    expect(cells('Pichle saal se muqabla', 'Sat 20 Dec 2025')).toEqual(['160,000', '+25.0%', '160', '+25.0%']);
    expect(cells('Pichle saal se muqabla', 'Mahina, isi tareekh tak')).toEqual(['4,000,000', '−4.0%', '0', '—']);
  });
});

describe('texts', () => {
  it('days, times, amounts, changes', () => {
    expect([rangeText('2026-12-05', '2026-12-05'), rangeText('2026-12-14', '2026-12-20'), rangeText('2026-11-28', '2026-12-04'), rangeText('2026-12-28', '2027-01-03')])
      .toEqual(['Sat 5 Dec 2026', '14 – 20 Dec 2026', '28 Nov – 4 Dec 2026', '28 Dec 2026 – 3 Jan 2027']);
    expect(['2026-12-20T19:05:00Z', '2026-12-20T07:00:00Z', '2026-12-20T04:09:00Z'].map(clock)).toEqual(['12:05 AM', '12:00 PM', '9:09 AM']);
    expect([amount('-100.50'), amount('0.00'), amount(null), wholeRupees('1041.67'), wholeRupees(null)]).toEqual(['−100.50', '0', '—', '1,042', '0']);
    expect(['5.3', '-9.1', '0.0', null].map(changeText)).toEqual(['+5.3%', '−9.1%', '0%', '—']);
    expect(['z', 'registers', 'pack'].map(name => getBreadcrumb(`/pos/reports/${name}`).title)).toEqual(['Z-report', 'Registers', 'Daily pack']);
  });
});
