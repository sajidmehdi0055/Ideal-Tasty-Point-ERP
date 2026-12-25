import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { saveDownload } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { LOCATIONS, MAIN } from '../../__tests__/fixtures';
import { GHEE, ITEMS } from '../../receiving/__tests__/fixtures';
import * as reportsApi from '../api';
import { DailyMovementPage, DayMovementPage } from '../DailyMovementPage';
import { StockReportsPage } from '../StockReportsPage';
import type { DailyMovementReport, DailyMovementRow, DayMovementReport, StockReportColumn } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/categories/api');
vi.mock('../../../../lib/api-client', async original => ({ ...(await original<object>()), saveDownload: vi.fn() }));

/* Mahir 6.3 (docs/engineering/mahir-6.3-daily-movement-contract.md 7 test 10): both views, group, state badge, Rs total, CSV / Print. */

const NOW = new Date('2026-12-20T09:00:00.000Z'); // 20 December, 14:00 in Karachi
const VIEW = ['stock.view', 'item.cost.view', 'item.view', 'location.view'] as const;
const COLUMNS: StockReportColumn[] = ['opening', 'purchase', 'production', 'transfer_in', 'adjust_in', 'purchase_return', 'transfer_out', 'production_used', 'sold', 'wasted', 'adjust_out', 'closing'];
const quantity = (values: Partial<Record<StockReportColumn, string>>) =>
  Object.fromEntries(COLUMNS.map(column => [column, values[column] ?? '0.000000'])) as Record<StockReportColumn, string>;
const dayRow = (day: string, values: Partial<Record<StockReportColumn, string>>, rs: string | null, state: 'CLOSED' | 'TODAY' = 'CLOSED'): DailyMovementRow => ({
  period_start: day, period_end: day, state, quantity: quantity(values), unit_cost: rs === null ? null : '505.000000', cost_source: rs === null ? null : 'AVERAGE', closing_value: rs,
});
const DAILY: DailyMovementReport = {
  item: { id: GHEE.id, item_code: GHEE.item_code, item_name: GHEE.item_name, base_uom: 'LITER' },
  location_id: null, date_from: '2026-12-19', date_to: '2026-12-20', group: 'DAY',
  rows: [
    dayRow('2026-12-19', { opening: '22.000000', transfer_out: '6.000000', closing: '16.000000' }, '8080.00'),
    dayRow('2026-12-20', { opening: '16.000000', purchase: '36.000000', adjust_out: '0.500000', closing: '51.500000' }, '26007.50', 'TODAY'),
  ],
};
const DAY: DayMovementReport = {
  day: '2026-12-20', location_id: null, state: 'TODAY',
  rows: [
    { item_id: 'i-oil', item_code: 'ITM-1', item_name: 'Cooking oil', category_name: 'Grocery', base_uom: 'LITER', quantity: quantity({ opening: '33.500000', transfer_out: '11.000000', transfer_in: '2.000000', closing: '24.500000' }), unit_cost: '505', cost_source: 'AVERAGE', closing_value: '12372.50' },
    { item_id: 'i-col', item_code: 'ITM-2', item_name: 'Colour', category_name: null, base_uom: 'KG', quantity: quantity({ opening: '1.000000', closing: '1.000000' }), unit_cost: null, cost_source: null, closing_value: null },
  ],
  totals: { closing_value: '12372.50', no_rate_rows: 1 },
};
const headers = (table: HTMLElement) => [...table.querySelectorAll('thead th')].map(cell => cell.textContent);
const cells = (row: HTMLElement) => [...row.querySelectorAll('td')].map(cell => cell.textContent);

beforeEach(() => {
  stubMatchMedia();
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([{ id: 'cat-1', name: 'Grocery' }] as never);
  vi.mocked(itemsApi.listItems).mockResolvedValue({ items: ITEMS, truncated: false });
  vi.mocked(reportsApi.getDailyMovement).mockResolvedValue(DAILY);
  vi.mocked(reportsApi.getDayMovement).mockResolvedValue(DAY);
  vi.mocked(reportsApi.downloadDailyMovementCsv).mockResolvedValue({ blob: new Blob(['x']), filename: 'daily-stock-movement.csv' });
  vi.mocked(reportsApi.downloadDayMovementCsv).mockResolvedValue({ blob: new Blob(['x']), filename: 'day-stock-movement.csv' });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function chooseGhee() {
  await userEvent.click(screen.getByRole('combobox', { name: 'Item' }));
  await userEvent.click(await screen.findByRole('option', { name: new RegExp(GHEE.item_name) }));
}

describe('Daily movement: Ek item, har din', () => {
  it('asks nothing before an item is chosen; then one row per day, zero columns hidden, Ginti / adjust signed, Rs and the state', async () => {
    renderWithAuth(<DailyMovementPage />, { route: '/stock/reports/daily-movement', permissions: [...VIEW] });
    expect(await screen.findByText('Item chunen')).toBeInTheDocument();
    expect(reportsApi.getDailyMovement).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Daily movement' })).toHaveClass('border-action');
    await chooseGhee();
    const table = await screen.findByRole('table', { name: 'Daily stock movement' });
    expect(reportsApi.getDailyMovement).toHaveBeenLastCalledWith({ item_id: GHEE.id, location_id: undefined, date_from: '2026-12-14', date_to: '2026-12-20', group: undefined });
    expect(headers(table)).toEqual(['Din', 'Opening', 'Khareed', 'Gaya (transfer)', 'Ginti / adjust', 'Closing', 'Closing Rs', 'Din']);
    // QA: the text columns are left-aligned like their cells; every filter has its visible label (design).
    const dinHeaders = [...table.querySelectorAll('thead th')].filter(cell => cell.textContent === 'Din');
    for (const header of dinHeaders) {
      expect(header.className).toMatch(/text-left/);
      expect(header.className).not.toMatch(/text-right/);
    }
    for (const label of ['Tareekh', 'Location', 'Item', 'Dikhao']) expect(screen.getAllByText(label, { selector: 'span, label' }).length).toBeGreaterThan(0);
    const first = screen.getByTestId('day-2026-12-19');
    expect(within(first).getByRole('link', { name: /19 Dec Sat/ })).toHaveAttribute('href', '/stock/reports/day-movement?day=2026-12-19');
    expect(cells(first)).toEqual(['22', '–', '6', '–', '16', '8,080', 'Band']);
    expect(cells(screen.getByTestId('day-2026-12-20'))).toEqual(['16', '36', '–', '−0.5', '51.5', '26,007.50', 'Aaj (khula)']);
  });

  it('group, location and period ask the server; CSV with the same filters; Print holds every row', async () => {
    renderWithAuth(<DailyMovementPage />, { route: '/stock/reports/daily-movement', permissions: [...VIEW] });
    await chooseGhee();
    await screen.findByRole('table', { name: 'Daily stock movement' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Dikhao' }), 'WEEK');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Location' }), MAIN.id);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tareekh' }), 'THIS_MONTH');
    await waitFor(() => expect(reportsApi.getDailyMovement).toHaveBeenLastCalledWith({ item_id: GHEE.id, location_id: MAIN.id, date_from: '2026-12-01', date_to: '2026-12-20', group: 'WEEK' }));
    await screen.findByRole('table', { name: 'Daily stock movement' });
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(saveDownload).toHaveBeenCalled());
    expect(reportsApi.downloadDailyMovementCsv).toHaveBeenCalledWith({ item_id: GHEE.id, location_id: MAIN.id, date_from: '2026-12-01', date_to: '2026-12-20', group: 'WEEK' });
    const print = vi.fn();
    vi.stubGlobal('print', print);
    let printed = '';
    print.mockImplementation(() => { printed = document.getElementById('pos-a4-print')!.textContent!; });
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(printed).toContain('Daily movement: Ghee');
    expect(printed).toContain('19 Dec Sat');
    expect(printed).toContain('26,007.50');
    // A future custom day asks nothing.
    vi.mocked(reportsApi.getDailyMovement).mockClear();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tareekh' }), 'CUSTOM');
    const to = screen.getByLabelText('To day');
    await userEvent.clear(to);
    await userEvent.type(to, '2026-12-25');
    expect(await screen.findByRole('alert')).toHaveTextContent('Aane wala din nahi ho sakta.');
    expect(reportsApi.getDailyMovement).not.toHaveBeenCalledWith(expect.objectContaining({ date_to: '2026-12-25' }));
  });
});

describe('Daily movement: Ek din, sab items', () => {
  it('takes the day and location from the link; rows, Rs total of the server, rows without a rate, state badge', async () => {
    renderWithAuth(<DayMovementPage />, { route: `/stock/reports/day-movement?day=2026-12-19&location_id=${MAIN.id}`, permissions: [...VIEW] });
    const table = await screen.findByRole('table', { name: 'One day all items' });
    expect(reportsApi.getDayMovement).toHaveBeenLastCalledWith({ day: '2026-12-19', location_id: MAIN.id, category_id: undefined, search: undefined });
    expect(headers(table)).toEqual(['Item', 'Opening', 'Aaya (transfer)', 'Gaya (transfer)', 'Closing', 'Closing Rs']);
    expect(table.querySelector('thead th')!.className).not.toMatch(/text-right/);
    for (const label of ['Din', 'Location', 'Category', 'Item']) expect(screen.getAllByText(label, { selector: 'span' }).length).toBeGreaterThan(0);
    expect(cells(screen.getByTestId('item-i-oil'))).toEqual(['33.5', '2', '11', '24.5', '12,372.50']);
    expect(cells(screen.getByTestId('item-i-col'))).toEqual(['1', '–', '–', '1', 'Rate nahi']);
    expect(screen.getByTestId('day-total')).toHaveTextContent('Kul Rs12,372.50');
    expect(screen.getByText(/1 item bina rate/)).toBeInTheDocument();
    expect(screen.getByText('Aaj (khula)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Daily movement' })).toHaveClass('border-action');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Category' }), 'cat-1');
    await waitFor(() => expect(reportsApi.getDayMovement).toHaveBeenLastCalledWith({ day: '2026-12-19', location_id: MAIN.id, category_id: 'cat-1', search: undefined }));
    await screen.findByRole('table', { name: 'One day all items' });
    await userEvent.click(screen.getByRole('button', { name: /CSV/ }));
    await waitFor(() => expect(reportsApi.downloadDayMovementCsv).toHaveBeenCalledWith({ day: '2026-12-19', location_id: MAIN.id, category_id: 'cat-1', search: undefined }));
    const print = vi.fn();
    vi.stubGlobal('print', print);
    let printed = '';
    print.mockImplementation(() => { printed = document.getElementById('pos-a4-print')!.textContent!; });
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    expect(printed).toContain('Cooking oil (ITM-1)');
    expect(printed).toContain('Kul Rs');
  });

  it('no access without both permissions; the reports page opens it; titles', () => {
    const { unmount } = renderWithAuth(<DayMovementPage />, { route: '/stock/reports/day-movement', permissions: ['stock.view'] });
    expect(screen.getByText("You don't have access to Daily movement")).toBeInTheDocument();
    unmount();
    renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: [...VIEW] });
    expect(screen.getByRole('link', { name: /Daily stock movement.*Kholen/ })).toHaveAttribute('href', '/stock/reports/daily-movement');
    expect(getBreadcrumb('/stock/reports/day-movement').title).toBe('Daily movement');
  });
});
