import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { navSectionsFor } from '../../../../app/shell/nav-items';
import { ApiError, saveDownload } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as stockApi from '../../api';
import { LOCATIONS, MAIN } from '../../__tests__/fixtures';
import * as receivingApi from '../../receiving/api';
import * as reportsApi from '../api';
import { changeOf, CostHistoryPage } from '../CostHistoryPage';
import { periodDays, rangeErrorOf } from '../periods';
import { StockReportPage } from '../StockReportPage';
import { StockReportsPage } from '../StockReportsPage';
import { ROWS_STEP, StockValuePage } from '../StockValuePage';
import type { CostHistoryRow, StockReport, StockReportColumn, StockValueLine, StockValueReport } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../receiving/api');
vi.mock('../../../catalog-settings/categories/api');
vi.mock('../../../catalog-settings/uom/api');
vi.mock('../../../../lib/api-client', async original => ({ ...(await original<object>()), saveDownload: vi.fn() }));

/* Mahir 6.1 (docs/engineering/mahir-6.1-stock-value-contract.md 3): stock reports page, Stock value, Average cost history. */

const NOW = new Date('2026-12-20T19:30:00.000Z'); // 21 December, 00:30 in Karachi
const VIEW = ['stock.view', 'item.cost.view', 'item.view', 'location.view', 'uom.view'] as const;

function line(name: string, extra: Partial<StockValueLine> = {}): StockValueLine {
  return {
    item_id: `item-${name}`, item_code: `ITM-${name}`, item_name: name, category_name: 'Meat', base_uom: 'KG', location_id: 'loc-main', location_name: 'Main Store',
    from_location_name: null, to_location_name: null, status: 'IN_STOCK', quantity: '46.500000', unit_cost: '920.000000', cost_source: 'AVERAGE', value: '42780.00',
    sold: '0.000000', transferred: '812.000000', adjusted: '-4.500000', wasted: '3.200000', ...extra,
  };
}
const REPORT: StockValueReport = {
  as_of: null,
  lines: [
    line('Chicken'),
    line('Oil', { location_id: null, location_name: null, from_location_name: 'Main Store', to_location_name: 'Pizza', status: 'IN_TRANSIT', quantity: '6', unit_cost: '505', cost_source: 'DEFAULT', value: '3030.00', sold: null, transferred: null, adjusted: null, wasted: null }),
    line('Onion', { status: 'OUT', quantity: '0', value: '0.00' }),
    line('Sugar', { status: 'MINUS', quantity: '-1.5', unit_cost: '164', value: null }),
    line('Colour', { unit_cost: null, cost_source: null, value: null, category_name: null }),
  ],
  summary: {
    total_value: '45810.00', lines: 5, valued_lines: 2, out_lines: 1, minus_lines: 1, minus_value: '-246.00', no_rate_lines: 1,
    by_location: [{ location_id: 'loc-main', location_name: 'Main Store', value: '42780.00' }, { location_id: null, location_name: null, value: '3030.00' }],
  },
};
const lastValue = () => vi.mocked(reportsApi.getStockValue).mock.calls.at(-1)![0];
const filter = (name: string) => screen.getByRole('combobox', { name });
const cells = (row: HTMLElement) => [...row.querySelectorAll('td')].map(cell => cell.textContent);

beforeEach(() => {
  stubMatchMedia();
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([{ id: 'cat-1', name: 'Meat' }] as never);
  vi.mocked(uomApi.listUoms).mockResolvedValue([{ id: 'u1', name: 'KG' }, { id: 'u2', name: 'PCS' }] as never);
  vi.mocked(reportsApi.getStockValue).mockResolvedValue(REPORT);
  vi.mocked(reportsApi.listCostHistoryUsers).mockResolvedValue([{ id: 'user-1', name: 'Bilal' }]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
});

describe('Stock reports page', () => {
  it('opens the reports of 6.1, marks the later ones, and lists only what the user may open', () => {
    const { unmount } = renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: [...VIEW] });
    expect(screen.getByRole('link', { name: /Stock value.*Kholen/ })).toHaveAttribute('href', '/stock/reports/value');
    expect(screen.getByRole('link', { name: /Average cost history.*Kholen/ })).toHaveAttribute('href', '/stock/reports/cost-history');
    expect(screen.getByRole('link', { name: /Stock report.*Kholen/ })).toHaveAttribute('href', '/stock/reports/stock-report');
    expect(screen.getAllByText('Baad mein')).toHaveLength(2); // Purchase reports, Daily stock movement, Ingredient usage and Food cost are open.
    unmount();
    renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: ['item.cost.view', 'item.view'] });
    expect(screen.queryByRole('link', { name: /Stock value/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Average cost history.*Kholen/ })).toBeInTheDocument();
  });

  it('sidebar and titles: item.cost.view shows "Stock reports"; nobody without item.cost.view', () => {
    const names = (permissions: readonly string[], role: 'MANAGER' | 'STORE_KEEPER') =>
      navSectionsFor(permissions as never, role).flatMap(section => section.items.map(item => item.label));
    expect(names(VIEW, 'MANAGER')).toContain('Stock reports');
    expect(names(['stock.view'], 'STORE_KEEPER')).not.toContain('Stock reports');
    expect(navSectionsFor([...VIEW], 'KITCHEN').flatMap(section => section.items.map(item => item.label))).not.toContain('Stock reports');
    expect(getBreadcrumb('/stock/reports/value').title).toBe('Stock value');
    renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: ['stock.view'] });
    expect(screen.getByText("You don't have access to Stock reports")).toBeInTheDocument();
  });
});

describe('Stock value', () => {
  const open = async () => {
    renderWithAuth(<StockValuePage />, { route: '/stock/reports/value', permissions: [...VIEW] });
    return screen.findByTestId('value-item-Chicken:loc-main');
  };

  it('shows each line with its rate source, the total of the server and the value per location', async () => {
    const chicken = await open();
    expect(cells(chicken)).toEqual(['ChickenITM-Chicken · Meat', 'Main Store', 'Maujood', '46.5 kg', '920Average', '42,780']);
    expect(cells(screen.getByTestId('value-item-Oil:Main Store → Pizza'))).toEqual(['OilITM-Oil · Meat', 'Main Store → Pizza', 'Raaste mein', '6 kg', '505Default price', '3,030']);
    expect(cells(screen.getByTestId('value-item-Sugar:loc-main')).slice(2)).toEqual(['Minus', '−1.5 kg', '164Average', '–']);
    expect(cells(screen.getByTestId('value-item-Colour:loc-main')).slice(4)).toEqual(['Rate nahi', '–']);
    expect(cells(screen.getByTestId('value-total'))).toEqual(['Kul', '', '', '', '', '45,810']);
    expect(screen.getByTestId('value-total-card')).toHaveTextContent('Rs 45,810');
    expect(screen.getByText('2 lines ka jor. Is mein shamil nahi: 1 khatam, 1 minus (Rs -246), 1 bina rate.')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Value kahan pari hai' })).getAllByRole('listitem').map(entry => entry.textContent)).toEqual([
      'Main StoreRs 42,780 (93%)', 'Raaste meinRs 3,030 (7%)',
    ]);
    expect(lastValue()).toEqual({});
  });

  it('the all-time columns switch on without asking the server again', async () => {
    const user = userEvent.setup();
    await open();
    expect(screen.queryByRole('columnheader', { name: 'Zaya' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Ab tak ka bika/ }));
    expect(cells(screen.getByTestId('value-item-Chicken:loc-main')).slice(6)).toEqual(['0', '812', '−4.5', '3.2']);
    expect(cells(screen.getByTestId('value-item-Oil:Main Store → Pizza')).slice(6)).toEqual(['–', '–', '–', '–']);
    expect(reportsApi.getStockValue).toHaveBeenCalledTimes(1);
  });

  it('every filter asks the server; a past day is a calendar day in Karachi, and a future day is not asked', async () => {
    const user = userEvent.setup();
    await open();
    await user.selectOptions(filter('Location'), MAIN.id);
    await user.selectOptions(filter('Category'), 'cat-1');
    await user.selectOptions(filter('Unit'), 'PCS');
    await user.selectOptions(filter('Stock status'), 'NO_RATE');
    await user.type(screen.getByLabelText('Search item'), ' chick ');
    await user.selectOptions(filter('Kis waqt ka stock'), 'DAY');
    // It is already the 21st in Karachi: yesterday is the 20th.
    await waitFor(() => expect(lastValue()).toEqual({ search: 'chick', location_id: MAIN.id, category_id: 'cat-1', unit: 'PCS', status: 'NO_RATE', as_of: '2026-12-20' }));
    const asked = vi.mocked(reportsApi.getStockValue).mock.calls.length;
    const day = screen.getByLabelText('Din');
    await user.clear(day);
    expect(screen.getByRole('alert')).toHaveTextContent('Din chunen.');
    await user.type(day, '2026-12-22');
    expect(screen.getByRole('alert')).toHaveTextContent('Aane wala din nahi ho sakta.');
    expect(screen.queryByTestId('value-total')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    expect(reportsApi.getStockValue).toHaveBeenCalledTimes(asked);
  });

  it('a late answer for old filters never replaces the new one', async () => {
    const user = userEvent.setup();
    let late: (value: StockValueReport) => void = () => {};
    vi.mocked(reportsApi.getStockValue).mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
    renderWithAuth(<StockValuePage />, { route: '/stock/reports/value', permissions: [...VIEW] });
    await user.selectOptions(filter('Stock status'), 'OUT');
    await screen.findByTestId('value-item-Chicken:loc-main');
    late({ ...REPORT, lines: [line('Old')] });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.queryByTestId('value-item-Old:loc-main')).not.toBeInTheDocument();
  });

  it('draws long lists in steps while the total stays the whole', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: ROWS_STEP + 5 }, (_, index) => line(`N${index}`));
    vi.mocked(reportsApi.getStockValue).mockResolvedValue({ ...REPORT, lines: many, summary: { ...REPORT.summary, lines: many.length } });
    renderWithAuth(<StockValuePage />, { route: '/stock/reports/value', permissions: [...VIEW] });
    await screen.findByTestId('value-item-N0:loc-main');
    expect(screen.queryByTestId(`value-item-N${ROWS_STEP}:loc-main`)).not.toBeInTheDocument();
    expect(screen.getByTestId('value-total')).toHaveTextContent('45,810');
    await user.click(screen.getByRole('button', { name: 'Aur dikhao' }));
    expect(screen.getByTestId(`value-item-N${ROWS_STEP + 4}:loc-main`)).toBeInTheDocument();
  });

  it('CSV with the shown filters; Print holds every line and the total', async () => {
    const user = userEvent.setup();
    const file = { blob: new Blob(['x']), filename: 'stock-value.csv' };
    vi.mocked(reportsApi.downloadStockValueCsv).mockResolvedValue(file);
    const print = vi.fn();
    vi.stubGlobal('print', print);
    await open();
    await user.selectOptions(filter('Location'), MAIN.id);
    await screen.findByTestId('value-item-Chicken:loc-main');
    await user.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(saveDownload).toHaveBeenCalledWith(file));
    expect(reportsApi.downloadStockValueCsv).toHaveBeenCalledWith(expect.objectContaining({ location_id: MAIN.id }));
    let printed = '';
    print.mockImplementation(() => { printed = document.getElementById('pos-a4-print')!.textContent!; });
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(printed).toContain('Abhi ka stock · Main Store · printed 21 Dec 2026, 00:30');
    for (const name of ['Chicken', 'Oil', 'Onion', 'Sugar', 'Colour']) expect(printed).toContain(`${name} (ITM-${name})`);
    expect(printed).toContain('45,810');
  });

  it('error with Retry, empty result, and no access with one permission missing', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.getStockValue).mockRejectedValueOnce(new ApiError(400, 'STOCK_REPORT_TOO_LARGE', 'At most 5000 rows')).mockResolvedValueOnce({ ...REPORT, lines: [] });
    const { unmount } = renderWithAuth(<StockValuePage />, { route: '/stock/reports/value', permissions: [...VIEW] });
    expect(await screen.findByText('Report bohat bari hai. Filter laga kar dobara dekhen.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Koi stock line nahi mili')).toBeInTheDocument();
    unmount();
    vi.mocked(reportsApi.getStockValue).mockClear();
    renderWithAuth(<StockValuePage />, { route: '/stock/reports/value', permissions: ['item.cost.view'] });
    expect(screen.getByText("You don't have access to Stock value")).toBeInTheDocument();
    expect(reportsApi.getStockValue).not.toHaveBeenCalled();
  });
});

const RECEIPT_ROW: CostHistoryRow = {
  id: 'h1', created_at: '2026-12-20T06:20:00.000Z', source: 'RECEIPT', item_id: 'i1', item_code: 'ITM-1', item_name: 'Chicken', base_uom: 'KG', receipt_id: 'r1',
  receipt_date: '2026-12-20', gr_number: 'GR-000412', return_number: null, supplier_name: 'Al-Rehman', location_id: 'loc-main', location_name: 'Main Store',
  stock_before: '22', avg_before: '905', quantity: '30', unit_rate: '931', avg_after: '920', actor_id: 'user-1', actor_name: 'Bilal',
};
const RETURN_ROW: CostHistoryRow = { ...RECEIPT_ROW, id: 'h2', source: 'PURCHASE_RETURN', return_number: 'RT-000018', stock_before: '130', avg_before: '118.5', quantity: '-10', unit_rate: '124.5', avg_after: '118' };
const START_ROW: CostHistoryRow = {
  ...RECEIPT_ROW, id: 'h3', source: 'START', receipt_id: null, receipt_date: null, gr_number: null, supplier_name: null, location_id: null, location_name: null,
  stock_before: '5', avg_before: null, quantity: null, unit_rate: null, avg_after: '38', actor_id: null, actor_name: null,
};

describe('Average cost history', () => {
  beforeEach(() => {
    vi.mocked(reportsApi.listCostHistory).mockResolvedValue({ rows: [RECEIPT_ROW, RETURN_ROW, START_ROW], nextCursor: null });
  });
  const lastHistory = () => vi.mocked(reportsApi.listCostHistory).mock.calls.at(-1)!;

  it('shows each change with its document, rate, new average and change', async () => {
    renderWithAuth(<CostHistoryPage />, { route: '/stock/reports/cost-history', permissions: ['item.cost.view', 'receipt.view'] });
    expect(cells(await screen.findByTestId('cost-h1'))).toEqual(['Chicken20 Dec 2026, 11:20', 'Receiving', 'GR-000412Al-Rehman', '22 kg', '905', '+30 kg', '931', '920', '▲ 1.7%', 'Main StoreBilal']);
    expect(cells(screen.getByTestId('cost-h2')).slice(1, 9)).toEqual(['Wapsi', 'RT-000018Al-Rehman', '130 kg', '118.5', '−10 kg', '124.5', '118', '▼ 0.4%']);
    expect(cells(screen.getByTestId('cost-h3')).slice(1)).toEqual(['Shuru', 'Aakhri khareed ka rate', '5 kg', '–', '–', '–', '38', 'Pehla rate', '–']);
    expect(lastHistory()[0]).toEqual({ date_from: '2026-12-15', date_to: '2026-12-21' });
    expect(within(screen.getByTestId('cost-h3')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('the document opens the receiving, only with receipt.view', async () => {
    const user = userEvent.setup();
    vi.mocked(receivingApi.getReceipt).mockReturnValue(new Promise(() => {}));
    const { unmount } = renderWithAuth(<CostHistoryPage />, { route: '/stock/reports/cost-history', permissions: ['item.cost.view', 'receipt.view'] });
    await user.click(await screen.findByRole('button', { name: 'RT-000018' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(receivingApi.getReceipt).toHaveBeenCalledWith('r1');
    unmount();
    renderWithAuth(<CostHistoryPage />, { route: '/stock/reports/cost-history', permissions: ['item.cost.view'] });
    expect(within(await screen.findByTestId('cost-h1')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('filters and periods ask the server; a half or reversed range does not', async () => {
    const user = userEvent.setup();
    renderWithAuth(<CostHistoryPage />, { route: '/stock/reports/cost-history', permissions: ['item.cost.view', 'location.view'] });
    await screen.findByTestId('cost-h1');
    await user.selectOptions(filter('Period'), 'LAST_MONTH');
    await user.selectOptions(filter('Location'), MAIN.id);
    await user.selectOptions(filter('Qism'), 'RECEIPT');
    await user.selectOptions(filter('User'), 'user-1');
    await waitFor(() => expect(lastHistory()[0]).toEqual({ location_id: MAIN.id, source: 'RECEIPT', user_id: 'user-1', date_from: '2026-11-01', date_to: '2026-11-30' }));
    await user.selectOptions(filter('Period'), 'CUSTOM');
    expect(screen.getByLabelText('From day')).toHaveValue('2026-11-01');
    const asked = vi.mocked(reportsApi.listCostHistory).mock.calls.length;
    await user.clear(screen.getByLabelText('To day'));
    expect(screen.getByRole('alert')).toHaveTextContent('Dono din chunen.');
    await user.type(screen.getByLabelText('To day'), '2026-10-01');
    expect(screen.getByRole('alert')).toHaveTextContent('Pehla din aakhri din ke baad nahi ho sakta.');
    expect(screen.queryByTestId('cost-h1')).not.toBeInTheDocument();
    expect(reportsApi.listCostHistory).toHaveBeenCalledTimes(asked);
  });

  it('loads more with the cursor and says so on the count', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.listCostHistory).mockResolvedValueOnce({ rows: [RECEIPT_ROW], nextCursor: 'c1' }).mockResolvedValueOnce({ rows: [RETURN_ROW], nextCursor: null });
    renderWithAuth(<CostHistoryPage />, { route: '/stock/reports/cost-history', permissions: ['item.cost.view'] });
    expect(await screen.findByText('1 change (aur bhi hain)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load more changes' }));
    expect(await screen.findByTestId('cost-h2')).toBeInTheDocument();
    expect(lastHistory()[1]).toEqual({ limit: 50, cursor: 'c1' });
    expect(screen.getByText('2 changes')).toBeInTheDocument();
  });

  it('no access without item.cost.view', () => {
    renderWithAuth(<CostHistoryPage />, { route: '/stock/reports/cost-history', permissions: ['stock.view'] });
    expect(screen.getByText("You don't have access to Average cost history")).toBeInTheDocument();
    expect(reportsApi.listCostHistory).not.toHaveBeenCalled();
  });
});

describe('periods and change', () => {
  it('one rule for a custom range: both days, in order, not after today, at most 366 days; cost history without the last two', () => {
    const today = '2026-12-24';
    const error = (from: string, to: string, limited?: boolean) => rangeErrorOf('CUSTOM', from, to, today, limited);
    expect(rangeErrorOf('THIS_MONTH', '', '', today)).toBeUndefined();
    expect(error('', '2026-12-01')).toBe('Dono din chunen.');
    expect(error('2026-02-30', '2026-12-01', false)).toBe('Dono din chunen.');
    expect(error('2026-12-02', '2026-12-01')).toBe('Pehla din aakhri din ke baad nahi ho sakta.');
    expect(error('2026-12-02', '2026-12-01', false)).toBe('Pehla din aakhri din ke baad nahi ho sakta.');
    expect(error('2026-12-01', '2026-12-25')).toBe('Aane wala din nahi ho sakta.');
    expect(error('2025-12-23', '2026-12-24')).toBe('Zyada se zyada 366 din.');
    expect(error('2025-12-24', '2026-12-24')).toBeUndefined();
    // Average cost history: no limit on the future or the length (as before).
    expect(error('2020-01-01', '2030-01-01', false)).toBeUndefined();
  });

  it('ready periods are calendar days; a week starts on Monday', () => {
    const sunday = '2026-12-20';
    expect(periodDays('THIS_WEEK', sunday)).toEqual({ from: '2026-12-14', to: sunday });
    expect(periodDays('LAST_WEEK', sunday)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(periodDays('THIS_WEEK', '2026-12-21')).toEqual({ from: '2026-12-21', to: '2026-12-21' });
    expect(periodDays('LAST_MONTH', '2027-01-31')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodDays('LAST_3_MONTHS', '2027-02-10')).toEqual({ from: '2026-11-01', to: '2027-02-10' });
    expect(periodDays('LAST_YEAR', sunday)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
  });

  it('change of the average', () => {
    expect(changeOf({ avg_before: '100', avg_after: '100' })).toEqual({ text: 'Wohi', tone: 'neutral' });
    expect(changeOf({ avg_before: '1000', avg_after: '1000.1' }).text).toBe('▲ <0.1%');
    expect(changeOf({ avg_before: null, avg_after: '5' }).text).toBe('Pehla rate');
  });
});

const Q = (o: number, p: number, s: number, c: number): Record<StockReportColumn, string> => ({
  opening: String(o), purchase: String(p), production: '0', transfer_in: '0', adjust_in: '0', purchase_return: '0', transfer_out: String(s),
  production_used: '0', sold: '0', wasted: '0', adjust_out: '0', closing: String(c),
});
const STOCK: StockReport = {
  date_from: '2026-12-01', date_to: '2026-12-21', view: 'ITEM',
  rows: [
    { item_id: 'i1', item_code: 'ITM-1', item_name: 'Chicken', category_name: 'Meat', base_uom: 'KG', location_id: null, location_name: null,
      quantity: Q(30, 55, 38.2, 46.8), in_transit: '6', unit_cost: '920', cost_source: 'AVERAGE', value: Q(27600, 50600, 35144, 43056) },
    { item_id: 'i2', item_code: 'ITM-2', item_name: 'Colour', category_name: null, base_uom: 'KG', location_id: null, location_name: null,
      quantity: Q(0.3, 0, 0, 0.3), in_transit: '0', unit_cost: null, cost_source: null, value: null },
  ],
  totals: { value: Q(27600, 50600, 35144, 43056), no_rate_rows: 1 },
};

describe('Stock report (6.2)', () => {
  beforeEach(() => {
    vi.mocked(reportsApi.getStockReport).mockResolvedValue(STOCK);
  });
  const lastStock = () => vi.mocked(reportsApi.getStockReport).mock.calls.at(-1)![0];

  it('shows quantities by column group, then Rs with the totals of the server', async () => {
    const user = userEvent.setup();
    renderWithAuth(<StockReportPage />, { route: '/stock/reports/stock-report', permissions: [...VIEW] });
    const chicken = await screen.findByTestId('stock-i1:all');
    expect(cells(chicken)).toEqual(['30', '55', '–', '–', '–', '–', '38.2', '–', '–', '–', '–', '46.8', '6']);
    expect(lastStock()).toEqual({ date_from: '2026-12-01', date_to: '2026-12-21' });
    await user.selectOptions(filter('Dikhao'), 'RS');
    expect(cells(screen.getByTestId('stock-i1:all'))).toEqual(['27,600', '50,600', '–', '–', '–', '–', '35,144', '–', '–', '–', '–', '43,056', '920']);
    expect(cells(screen.getByTestId('stock-i2:all')).slice(-2)).toEqual(['–', 'Rate nahi']);
    expect(cells(screen.getByTestId('stock-total'))).toEqual(['27,600', '50,600', '0', '0', '0', '0', '35,144', '0', '0', '0', '0', '43,056', '']);
    expect(screen.getByText('1 item bina rate: Rs mein “–”, kul mein shamil nahi.')).toBeInTheDocument();
    expect(reportsApi.getStockReport).toHaveBeenCalledTimes(1);
  });

  it('filters and report kinds ask the server; Sirf closing only hides columns; a reversed range asks nothing', async () => {
    const user = userEvent.setup();
    renderWithAuth(<StockReportPage />, { route: '/stock/reports/stock-report', permissions: [...VIEW] });
    await screen.findByTestId('stock-i1:all');
    await user.selectOptions(filter('Period'), 'LAST_MONTH');
    await user.selectOptions(filter('Location'), MAIN.id);
    await user.selectOptions(filter('Report'), 'LOCATION');
    await user.selectOptions(filter('Item ki qism'), 'WIP_SEMI_FINISHED');
    await user.click(screen.getByRole('checkbox', { name: /Bina aamad-o-raft/ }));
    await waitFor(() => expect(lastStock()).toEqual({ date_from: '2026-11-01', date_to: '2026-11-30', view: 'LOCATION', location_id: MAIN.id, item_type: 'WIP_SEMI_FINISHED', include_idle: 'true' }));
    const asked = vi.mocked(reportsApi.getStockReport).mock.calls.length;
    await user.selectOptions(filter('Report'), 'CLOSING');
    expect(await screen.findByTestId('stock-i1:all')).toBeInTheDocument();
    expect(cells(screen.getByTestId('stock-i1:all'))).toEqual(['30', '46.8', '6']);
    await user.selectOptions(filter('Period'), 'CUSTOM');
    await user.clear(screen.getByLabelText('To day'));
    await user.type(screen.getByLabelText('To day'), '2026-10-01');
    expect(screen.getByRole('alert')).toHaveTextContent('Pehla din aakhri din ke baad nahi ho sakta.');
    expect(reportsApi.getStockReport).toHaveBeenCalledTimes(asked + 1);
  });

  it('no access without item.cost.view', () => {
    renderWithAuth(<StockReportPage />, { route: '/stock/reports/stock-report', permissions: ['stock.view'] });
    expect(screen.getByText("You don't have access to the Stock report")).toBeInTheDocument();
    expect(reportsApi.getStockReport).not.toHaveBeenCalled();
  });
});
