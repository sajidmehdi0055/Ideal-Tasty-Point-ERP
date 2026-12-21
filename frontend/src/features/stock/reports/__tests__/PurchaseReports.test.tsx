import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import * as stockApi from '../../api';
import { LOCATIONS, MAIN } from '../../__tests__/fixtures';
import * as receivingApi from '../../receiving/api';
import * as reportsApi from '../api';
import { PurchaseReportsPage } from '../PurchaseReportsPage';
import { StockReportPage } from '../StockReportPage';
import { StockReportsPage } from '../StockReportsPage';
import type { PurchaseReport } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../receiving/api');
vi.mock('../../../catalog-settings/categories/api');

/* Mahir 6.7 (docs/engineering/mahir-6.7-purchase-reports-contract.md 3, 4): the Purchase reports screen. */

const NOW = new Date('2026-12-20T19:30:00.000Z'); // 21 December, 00:30 in Karachi
const VIEW = ['receipt.view', 'purchase.view', 'supplier.view', 'location.view', 'item.view'] as const;
const cells = (row: HTMLElement) => [...row.querySelectorAll('td')].map(cell => cell.textContent);
/** The "Kul" cell of the totals row stands on the left, as the item column above it. */
const expectKulLeft = () => {
  const kul = within(screen.getByTestId('purchase-total')).getByRole('rowheader', { name: 'Kul' });
  expect(kul).toHaveClass('text-left');
  expect(kul).not.toHaveClass('text-right');
};

const ITEMS: PurchaseReport = {
  date_from: '2026-12-01', date_to: '2026-12-21', view: 'ITEM',
  rows: [
    { item_id: 'i1', item_code: 'ITM-1', item_name: 'Chicken boneless', category_name: 'Meat', base_uom: 'KG', bought_quantity: '55.000000',
      returned_quantity: '0.000000', bought_value: '50460.00', returned_value: '0.00', net_value: '50460.00', average_rate: '917.454545',
      lowest_rate: '905.000000', highest_rate: '930.000000', receipts: 2, suppliers: 1 },
    { item_id: 'i2', item_code: 'ITM-2', item_name: 'Maida', category_name: 'Grocery', base_uom: 'KG', bought_quantity: '0.000000',
      returned_quantity: '10.000000', bought_value: '0.00', returned_value: '1245.00', net_value: '-1245.00', average_rate: null,
      lowest_rate: null, highest_rate: null, receipts: 0, suppliers: 0 },
  ],
  totals: { bought_value: '50460.00', returned_value: '1245.00', net_value: '49215.00', receipts: 2, suppliers: 1, returns: 1 },
};
const SUPPLIERS: PurchaseReport = {
  date_from: '2026-12-01', date_to: '2026-12-21', view: 'SUPPLIER',
  rows: [{
    supplier_id: 's1', supplier_name: 'Madina Traders', bought_value: '54240.00', returned_value: '1245.00', net_value: '52995.00',
    items: [
      { item_id: 'i3', item_code: 'ITM-3', item_name: 'Cooking oil', base_uom: 'L', bought_quantity: '72.000000', average_rate: '505.000000', bought_value: '36360.00', returned_value: '0.00' },
      { item_id: 'i2', item_code: 'ITM-2', item_name: 'Maida', base_uom: 'KG', bought_quantity: '150.000000', average_rate: '119.200000', bought_value: '17880.00', returned_value: '1245.00' },
    ],
  }],
  totals: { bought_value: '54240.00', returned_value: '1245.00', net_value: '52995.00', receipts: 3, suppliers: 1, returns: 1 },
};
const DAYS: PurchaseReport = {
  date_from: '2026-12-01', date_to: '2026-12-21', view: 'DATE',
  rows: [
    { day: '2026-12-18', receipts: 3, unbilled_receipts: 1, items_value: '52700.00', discount: '0.00', tax: '1240.00', charges: '100.00', bill_total: '54040.00', returned_value: '0.00', net_value: '54040.00' },
    { day: '2026-12-19', receipts: 0, unbilled_receipts: 0, items_value: '0.00', discount: '0.00', tax: '0.00', charges: '0.00', bill_total: '0.00', returned_value: '1245.00', net_value: '-1245.00' },
  ],
  totals: { receipts: 3, unbilled_receipts: 1, items_value: '52700.00', discount: '0.00', tax: '1240.00', charges: '100.00', bill_total: '54040.00', returned_value: '1245.00', net_value: '52795.00', returns: 1 },
};
const lastAsked = () => vi.mocked(reportsApi.getPurchaseReport).mock.calls.at(-1)![0];

beforeEach(() => {
  stubMatchMedia();
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([{ id: 'cat-1', name: 'Meat' }] as never);
  vi.mocked(receivingApi.listSuppliers).mockResolvedValue([{ id: 's1', name: 'Madina Traders' }] as never);
  vi.mocked(reportsApi.getPurchaseReport).mockImplementation(async filters =>
    filters.view === 'SUPPLIER' ? SUPPLIERS : filters.view === 'DATE' ? DAYS : ITEMS);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const open = () => renderWithAuth(<PurchaseReportsPage />, { route: '/stock/reports/purchases', permissions: [...VIEW] });

describe('Purchase reports (6.7)', () => {
  it('Item wise: rows, cards and the Kul row of the server', async () => {
    open();
    const chicken = await screen.findByTestId('purchase-item-i1');
    expect(lastAsked()).toEqual({ date_from: '2026-12-01', date_to: '2026-12-21' });
    expect(chicken).toHaveTextContent('Chicken boneless');
    expect(cells(chicken)).toEqual(['55', '–', '50,460', '–', '50,460', '917.45', '905.00 – 930.00', '2', '1']);
    expect(cells(screen.getByTestId('purchase-item-i2'))).toEqual(['–', '10', '–', '1,245', '-1,245', '–', '–', '0', '0']);
    expect(cells(screen.getByTestId('purchase-total'))).toEqual(['', '', '50,460', '1,245', '49,215', '', '', '2', '']);
    expectKulLeft();
    expect(screen.getByTestId('purchase-card-Kul khareed')).toHaveTextContent('Rs 50,460');
    expect(screen.getByText('2 bills, 1 supplier')).toBeInTheDocument();
    expect(screen.getByTestId('purchase-card-Wapsi')).toHaveTextContent('Rs 1,245');
    expect(screen.getByTestId('purchase-card-Net khareed − wapsi')).toHaveTextContent('Rs 49,215');
    expect(screen.getByRole('link', { name: 'Purchase reports' })).toHaveAttribute('aria-current', 'page');
  });

  it('Supplier wise: each supplier with its items; Date wise: per day, the bill figures and the receipts without a bill', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByTestId('purchase-item-i1');
    await user.click(screen.getByRole('button', { name: 'Supplier wise' }));
    const madina = await screen.findByTestId('purchase-supplier-s1');
    expect(lastAsked()).toMatchObject({ view: 'SUPPLIER' });
    expect(screen.getByRole('button', { name: 'Supplier wise' })).toHaveAttribute('aria-pressed', 'true');
    expect(cells(madina)).toEqual(['54,240', '1,245', '52,995']);
    expect(cells(screen.getByTestId('purchase-supplier-s1-i2'))).toEqual(['kg', '150', '119.20', '17,880', '1,245', '']);
    expect(cells(screen.getByTestId('purchase-total'))).toEqual(['54,240', '1,245', '52,995']);
    expectKulLeft();
    expect(screen.queryByTestId('purchase-card-Kul khareed')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Date wise' }));
    const first = await screen.findByTestId('purchase-day-2026-12-18');
    expect(cells(first)).toEqual(['3', '52,700', '–', '1,240', '100', '54,040', '–', '54,040']);
    expect(cells(screen.getByTestId('purchase-day-2026-12-19'))).toEqual(['0', '–', '–', '–', '–', '–', '1,245', '-1,245']);
    expect(cells(screen.getByTestId('purchase-total'))).toEqual(['3', '52,700', '0', '1,240', '100', '54,040', '1,245', '52,795']);
    expectKulLeft();
    expect(screen.getByText(/1 receipt bina bill/)).toBeInTheDocument();
  });

  it('filters ask the server; a reversed range asks nothing; an empty answer says so', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByTestId('purchase-item-i1');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Period' }), 'LAST_MONTH');
    await screen.findByRole('option', { name: 'Madina Traders' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Supplier' }), 's1');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Location' }), MAIN.id);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Category' }), 'cat-1');
    await waitFor(() => expect(lastAsked()).toEqual({ date_from: '2026-11-01', date_to: '2026-11-30', supplier_id: 's1', location_id: MAIN.id, category_id: 'cat-1' }));
    const asked = vi.mocked(reportsApi.getPurchaseReport).mock.calls.length;
    await user.selectOptions(screen.getByRole('combobox', { name: 'Period' }), 'CUSTOM');
    await user.clear(screen.getByLabelText('To day'));
    await user.type(screen.getByLabelText('To day'), '2026-10-01');
    expect(screen.getByRole('alert')).toHaveTextContent('Pehla din aakhri din ke baad nahi ho sakta.');
    expect(reportsApi.getPurchaseReport).toHaveBeenCalledTimes(asked);
    vi.mocked(reportsApi.getPurchaseReport).mockResolvedValue({ ...ITEMS, rows: [] });
    await user.click(screen.getByRole('button', { name: 'Date wise' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Period' }), 'TODAY');
    expect(await screen.findByText('Is arse mein koi khareed ya wapsi nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
  });

  it('the tab and the list entry show only with receipt.view and purchase.view; without either the page says no access', async () => {
    vi.mocked(reportsApi.getStockReport).mockResolvedValue({ date_from: '2026-12-01', date_to: '2026-12-21', view: 'ITEM', rows: [] });
    const stock = renderWithAuth(<StockReportPage />, { route: '/stock/reports/stock-report', permissions: ['stock.view', 'item.cost.view'] });
    expect(screen.getByRole('link', { name: 'Stock report' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Purchase reports' })).not.toBeInTheDocument();
    stock.unmount();
    const { unmount } = renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: ['item.cost.view', ...VIEW] });
    expect(screen.getByRole('link', { name: /Purchase reports.*Kholen/ })).toHaveAttribute('href', '/stock/reports/purchases');
    unmount();
    for (const missing of ['receipt.view', 'purchase.view']) {
      const view = renderWithAuth(<PurchaseReportsPage />, { route: '/stock/reports/purchases', permissions: VIEW.filter(code => code !== missing) });
      expect(screen.getByText("You don't have access to the Purchase reports")).toBeInTheDocument();
      view.unmount();
    }
    expect(reportsApi.getPurchaseReport).not.toHaveBeenCalled();
    expect(getBreadcrumb('/stock/reports/purchases').title).toBe('Purchase reports');
  });
});
