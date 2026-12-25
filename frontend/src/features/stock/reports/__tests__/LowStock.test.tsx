import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getBreadcrumb } from '../../../../app/shell/breadcrumbs';
import { ApiError } from '../../../../lib/api-client';
import type { PermissionCode } from '../../../../lib/auth-types';
import { fakeUser, renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as demandApi from '../../purchase-demands/api';
import { packsNeeded } from '../../quantity';
import * as receivingApi from '../../receiving/api';
import { demandPrefill } from '../../reorder/demand-prefill';
import type { ReorderRow } from '../../reorder/types';
import * as reportsApi from '../api';
import { DemandSheetPage } from '../DemandSheetPage';
import { LowStockPage } from '../LowStockPage';
import { StockReportsPage } from '../StockReportsPage';
import type { DemandSheetRow, LowStockReport, LowStockRow } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../receiving/api');
vi.mock('../../purchase-demands/api');
vi.mock('../../../catalog-settings/categories/api');

/* Mahir 6.9 (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 6, 8.10): Low stock and the Purchase demand sheet. */

const AS_AT = '2026-12-25T05:00:00.000Z'; // 10:00 in Karachi
const cells = (row: HTMLElement) => [...row.children].map(cell => cell.textContent);
const PIZZA = 'kitchen-pizza';
const PLACES = [{ id: 'STORES', name: 'Stores' }, { id: PIZZA, name: 'Pizza' }];

const lowRow = (code: string, name: string, extra: Partial<LowStockRow>): LowStockRow => ({
  item_id: `id-${code}`, item_code: code, item_name: name, base_uom: 'KG', category_name: 'Dairy', place: PLACES[0]!, stock: '3.000000', alert_qty: '5.000000',
  reorder_qty: '10.000000', max_qty: '25.000000', on_order: '20.000000', suggested_qty: '22.000000', status: 'LOW', ...extra,
});
const LOW: LowStockReport = {
  as_at: AS_AT, places: PLACES, counts: { out: 1, low: 2, reorder: 0, no_levels: 41 },
  rows: [
    lowRow('OIL', 'Cooking oil', { stock: '0.000000', on_order: '0.000000', max_qty: null, reorder_qty: null, suggested_qty: null, status: 'OUT', category_name: null, base_uom: 'LITER' }),
    lowRow('CHZ', 'Mozzarella', {}),
    lowRow('CHZ', 'Mozzarella', { place: PLACES[1]!, stock: '1.200000', on_order: null, suggested_qty: '6.800000' }),
  ],
};

const sheetRow = (code: string, name: string, extra: Partial<DemandSheetRow> = {}): DemandSheetRow => ({
  item_id: `id-${code}`, item_code: code, item_name: name, base_uom: 'KG', category_name: 'Grocery', store_stock: '80.000000', reorder_qty: '100.000000',
  max_qty: '300.000000', on_order: '0.000000', status: 'REORDER', suggested_qty: '220.000000', buy_quantity: '250.000000', packs: '5',
  supplier: { id: 's-madina', name: 'Madina Traders', active: true },
  pack: { id: `pack-${code}`, brand_name: 'B', uom_name: 'BAG', conversion_factor: '50.000000', active: true }, ...extra,
});
const MAIDA = sheetRow('MAIDA', 'Maida', { on_order: '100.000000' });
const CHICKEN = sheetRow('CHK', 'Chicken', { status: 'OUT', store_stock: '0.000000', suggested_qty: '60.000000', buy_quantity: '60.000000', packs: null,
  supplier: { id: 's-rehman', name: 'Al-Rehman', active: false }, pack: { ...MAIDA.pack!, active: false } });
const SALT = sheetRow('SALT', 'Salt', { status: 'LOW', reorder_qty: null, max_qty: null, suggested_qty: null, buy_quantity: null, packs: null, supplier: null, pack: null });
const SHEET = [CHICKEN, SALT, MAIDA]; // the server's order: by status

const lastLow = () => vi.mocked(reportsApi.getLowStock).mock.calls.at(-1)![0];
const lastSheet = () => vi.mocked(reportsApi.getDemandSheet).mock.calls.at(-1)![0];

beforeEach(() => {
  stubMatchMedia();
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([{ id: 'cat-1', name: 'Dairy' }] as never);
  vi.mocked(receivingApi.listSuppliers).mockResolvedValue([{ id: 's-madina', name: 'Madina Traders' }] as never);
  vi.mocked(reportsApi.getLowStock).mockResolvedValue(LOW);
  vi.mocked(reportsApi.getDemandSheet).mockResolvedValue({ as_at: AS_AT, rows: SHEET });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/** What the browser would print, taken while the paper is on the page. */
function catchPrint() {
  const caught: { root?: HTMLElement } = {};
  vi.stubGlobal('print', vi.fn(() => { caught.root = document.getElementById('pos-a4-print')!.cloneNode(true) as HTMLElement; }));
  return caught;
}

describe('Low stock', () => {
  const open = (route = '/stock/reports/low-stock', permissions: PermissionCode[] = ['stock.view', 'po.view']) => renderWithAuth(<LowStockPage />, { route, permissions });

  it('cards, rows of the stores and a kitchen, Roman Urdu status, dashes; the time of the figures', async () => {
    open();
    const oil = await screen.findByTestId('low-OIL-STORES');
    expect(lastLow()).toEqual({});
    expect(cells(oil)).toEqual(['Cooking oilL · OIL', 'Stores', '–', '0', '5', '–', '–', '–', '–', 'Khatam']);
    expect(cells(screen.getByTestId('low-CHZ-STORES'))).toEqual(['Mozzarellakg · CHZ', 'Stores', 'Dairy', '3', '5', '10', '25', '20', '22', 'Kam']);
    expect(cells(screen.getByTestId(`low-CHZ-${PIZZA}`))).toEqual(['Mozzarellakg · CHZ', 'Pizza', 'Dairy', '1.2', '5', '10', '25', '–', '6.8', 'Kam']);
    expect(['Khatam', 'Kam', 'Order karein', 'Level nahi lage'].map(title => screen.getByTestId(`low-card-${title}`).textContent)).toEqual(['1', '2', '0', '41']);
    expect(screen.getByText(/25 Dec 2026, 10:00 ka stock/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Low stock' })).toHaveAttribute('aria-current', 'page');
    expect(getBreadcrumb('/stock/reports/low-stock').title).toBe('Low stock');
  });

  it('?place= of the notification opens that kitchen; the filters (with visible labels) ask the server', async () => {
    const user = userEvent.setup();
    open(`/stock/reports/low-stock?place=${PIZZA}`);
    await screen.findByTestId('low-OIL-STORES');
    expect(lastLow()).toEqual({ place: PIZZA });
    expect(screen.getByLabelText('Jagah')).toHaveValue(PIZZA);
    for (const label of ['Jagah', 'Dikhao', 'Category', 'Item']) expect(screen.getByText(label, { selector: 'label' })).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Dikhao'), 'Jin ke level nahi lage');
    await user.selectOptions(screen.getByLabelText('Jagah'), 'Stores');
    await user.selectOptions(screen.getByLabelText('Category'), 'Dairy');
    await user.type(screen.getByLabelText('Item'), 'moz');
    await waitFor(() => expect(lastLow()).toEqual({ place: 'STORES', show: 'NO_LEVELS', category_id: 'cat-1', search: 'moz' }));
    await user.selectOptions(screen.getByLabelText('Jagah'), 'Sab');
    await waitFor(() => expect(lastLow()).toEqual({ show: 'NO_LEVELS', category_id: 'cat-1', search: 'moz' }));
  });

  it('without po.view no "Order mein"; without stock.view no screen; an error is shown with a retry; nothing low says so', async () => {
    const user = userEvent.setup();
    const { unmount } = open(undefined, ['stock.view']);
    await screen.findByTestId('low-OIL-STORES');
    expect(screen.queryByRole('columnheader', { name: 'Order mein' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Purchase demand sheet' })).not.toBeInTheDocument();
    unmount();
    const none = open(undefined, ['po.view']);
    expect(screen.getByText("You don't have access to Low stock")).toBeInTheDocument();
    none.unmount();
    vi.mocked(reportsApi.getLowStock).mockRejectedValueOnce(new ApiError(400, 'STOCK_REPORT_TOO_LARGE', 'x'));
    open();
    expect(await screen.findByText('Report bohat bari hai. Filter laga kar dobara dekhen.')).toBeInTheDocument();
    vi.mocked(reportsApi.getLowStock).mockResolvedValueOnce({ ...LOW, rows: [] });
    await user.click(screen.getByRole('button', { name: /retry|try again/i }));
    expect(await screen.findByText('Yahan kuch kam nahi')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
  });

  it('prints the rows with the chosen filters', async () => {
    const caught = catchPrint();
    open();
    await screen.findByTestId('low-OIL-STORES');
    await userEvent.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(caught.root).toBeDefined());
    expect(caught.root).toHaveTextContent('Sab jagah · Khatam, kam aur order wale');
    expect(within(caught.root!).getAllByRole('row')).toHaveLength(4);
  });
});

describe('Purchase demand sheet', () => {
  const RIGHTS: PermissionCode[] = ['stock.view', 'po.view', 'purchase.demand.create', 'purchase.demand.view'];
  const open = (permissions = RIGHTS) => renderWithAuth(<DemandSheetPage />, { route: '/stock/reports/demand-sheet', user: fakeUser('OWNER', { permissions }) });

  it('groups by last supplier, no supplier last; every row ticked; quantity, packs, on order; never a rate', async () => {
    open();
    await screen.findByTestId('sheet-MAIDA');
    expect(screen.getAllByRole('checkbox').map(box => box.getAttribute('aria-label'))).toEqual(
      ['Al-Rehman: sab items', 'Chicken', 'Madina Traders: sab items', 'Maida', 'No previous supplier: sab items', 'Salt']);
    for (const box of screen.getAllByRole('checkbox')) expect(box).toBeChecked();
    expect(cells(screen.getByTestId('sheet-MAIDA'))).toEqual(['', 'Maidakg · MAIDA', '80', '100', '300', '100 kg aana hai', '250 kg', '5 × bag 50 kg']);
    expect(cells(screen.getByTestId('sheet-CHK')).slice(5)).toEqual(['–', '60 kg', '60 × kg']);
    expect(cells(screen.getByTestId('sheet-SALT')).slice(2)).toEqual(['80', '–', '–', '–', '–', '–']);
    expect(screen.getByText('Inactive supplier')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bRs\b|\brate\b/i);
    expect(getBreadcrumb('/stock/reports/demand-sheet').title).toBe('Purchase demand sheet');
  });

  it('Miqdar changes the columns; a row without a pack shows its unit in every choice; filters ask the server', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByTestId('sheet-MAIDA');
    const last = (code: string) => cells(screen.getByTestId(`sheet-${code}`)).slice(6);
    await user.selectOptions(screen.getByLabelText('Miqdar'), 'Sirf unit');
    expect([last('MAIDA'), last('CHK')]).toEqual([['250 kg'], ['60 kg']]);
    await user.selectOptions(screen.getByLabelText('Miqdar'), 'Sirf pack');
    expect([last('MAIDA'), last('CHK')]).toEqual([['5 × bag 50 kg'], ['60 × kg']]);
    expect(reportsApi.getDemandSheet).toHaveBeenCalledTimes(1); // only the screen changes
    await screen.findByRole('option', { name: 'Madina Traders' });
    await user.selectOptions(screen.getByLabelText('Supplier'), 'Madina Traders');
    await user.selectOptions(screen.getByLabelText('Category'), 'Dairy');
    await waitFor(() => expect(lastSheet()).toEqual({ supplier_id: 's-madina', category_id: 'cat-1' }));
    await user.selectOptions(screen.getByLabelText('Supplier'), 'No previous supplier');
    await waitFor(() => expect(lastSheet()).toEqual({ supplier_id: 'NONE', category_id: 'cat-1' }));
  });

  it('the paper: title, time, who made it, the ticked rows in one list, an empty column, two signature lines kept together, A4 landscape', async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'], now: new Date(AS_AT) });
    const caught = catchPrint();
    open();
    await screen.findByTestId('sheet-MAIDA');
    await user.click(screen.getByRole('checkbox', { name: 'Salt' }));
    expect(screen.getByRole('checkbox', { name: 'No previous supplier: sab items' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(caught.root).toBeDefined());
    vi.useRealTimers();
    const paper = within(caught.root!);
    expect(caught.root).toHaveTextContent('Ideal Tasty Point');
    expect(paper.getByRole('heading')).toHaveTextContent('Purchase demand sheet');
    expect(caught.root).toHaveTextContent('25 Dec 2026, 10:00Banaya: Imran Ahmed');
    expect(paper.getAllByRole('row').map(cells)).toEqual([
      ['#', 'Item', 'Supplier', 'Store mein', 'Order mein', 'Mangwana hai', 'Packs', 'Aaya (haath se)'],
      ['1', 'Chicken', 'Al-Rehman', '0 kg', '–', '60 kg', '60 × kg', ''],
      ['2', 'Maida', 'Madina Traders', '80 kg', '100 kg', '250 kg', '5 × bag 50 kg', '']]);
    const signatures = paper.getByTestId('sheet-signatures');
    expect([...signatures.children].map(line => line.textContent!.replace(/_+/, '').trim())).toEqual(['Tayyar kiya (Store Keeper):', 'Manzoori (Owner):']);
    expect(signatures.style.breakInside).toBe('avoid');
    expect(caught.root!.innerHTML).toContain('size: A4 landscape');
  });

  it.each([
    ['Sirf unit', 'Mangwana hai', '250 kg'],
    ['Sirf pack', 'Packs', '5 × bag 50 kg'],
  ])('the paper follows Miqdar "%s": only the column %s', async (choice, column, maida) => {
    const user = userEvent.setup();
    const caught = catchPrint();
    open();
    await screen.findByTestId('sheet-MAIDA');
    await user.selectOptions(screen.getByLabelText('Miqdar'), choice);
    await user.click(screen.getByRole('button', { name: /Print/ }));
    await waitFor(() => expect(caught.root).toBeDefined());
    const rows = within(caught.root!).getAllByRole('row').map(cells);
    expect(rows[0]).toEqual(['#', 'Item', 'Supplier', 'Store mein', 'Order mein', column, 'Aaya (haath se)']);
    expect(rows.find(row => row[1] === 'Maida')?.[5]).toBe(maida);
  });

  it('CSV is every filtered row, whatever is ticked; with nothing ticked only the paper and the demand are off', async () => {
    const user = userEvent.setup();
    vi.mocked(reportsApi.downloadDemandSheetCsv).mockResolvedValue({ blob: new Blob(['x']), filename: 'x.csv' });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
    open();
    await screen.findByTestId('sheet-MAIDA');
    for (const name of ['Al-Rehman', 'Madina Traders', 'No previous supplier']) await user.click(screen.getByRole('checkbox', { name: `${name}: sab items` }));
    expect(screen.getByRole('button', { name: /Print/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Demand banao' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /CSV/ }));
    expect(reportsApi.downloadDemandSheetCsv).toHaveBeenCalledWith({});
  });

  it('"Demand banao" opens the 4.3 form with the ticked rows, filled as from the Reorder list; saved rows lose their tick', async () => {
    const user = userEvent.setup();
    vi.mocked(demandApi.createPurchaseDemand).mockResolvedValue({ id: 'dm-1', demand_number: 'DM-000009' } as never);
    open();
    await screen.findByTestId('sheet-MAIDA');
    await user.click(screen.getByRole('checkbox', { name: 'Salt' }));
    await user.click(screen.getByRole('button', { name: 'Demand banao' }));
    const dialog = await screen.findByRole('dialog', { name: 'New purchase demand' });
    expect(within(dialog).queryByRole('group', { name: /Salt/ })).not.toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Store/ })).toBeEnabled());
    await user.selectOptions(within(dialog).getByRole('combobox', { name: /Store/ }), 'loc-main');
    await user.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    await waitFor(() => expect(demandApi.createPurchaseDemand).toHaveBeenCalledTimes(1));
    expect(vi.mocked(demandApi.createPurchaseDemand).mock.calls[0]![0].lines).toEqual([
      { item_id: 'id-CHK', quantity: '60' }, { item_id: 'id-MAIDA', pack_variant_id: 'pack-MAIDA', quantity: '5' }]);
    expect(await screen.findByText('Demand DM-000009 saved')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Maida' })).not.toBeChecked();
    // The Reorder list gives the same line for the same item.
    const reorder = { item_id: 'id-MAIDA', item_code: 'MAIDA', item_name: 'Maida', base_uom: 'KG', category_name: null, store_stock: '80.000000', alert_qty: null,
      reorder_qty: '100.000000', max_qty: '300.000000', status: 'REORDER', suggested_qty: '220.000000', last_purchase: { supplier_id: 's', supplier_name: 'S', supplier_active: true,
        brand_id: 'b', brand_name: 'B', pack_variant_id: 'pack-MAIDA', pack_uom_name: 'BAG', conversion_factor: '50.000000', pack_active: true } } satisfies ReorderRow;
    expect(demandPrefill([reorder], new Set(['id-MAIDA']))[0]).toMatchObject({ pack_variant_id: 'pack-MAIDA', quantity: '5' });
  });

  it('above 100 ticked rows the button is off and says why; 100 is allowed; no button without purchase.demand.create', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 101 }, (_, i) => sheetRow(`X${i}`, `Item ${i}`));
    vi.mocked(reportsApi.getDemandSheet).mockResolvedValue({ as_at: AS_AT, rows: many });
    const { unmount } = open();
    await screen.findByTestId('sheet-X0');
    expect(screen.getByRole('button', { name: 'Demand banao' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Ek demand mein zyada se zyada 100 items: abhi 101 tick hain.');
    await user.click(screen.getByRole('checkbox', { name: 'Item 5' }));
    expect(screen.getByRole('button', { name: 'Demand banao' })).toBeEnabled();
    unmount();
    open(['stock.view', 'po.view']);
    await screen.findByTestId('sheet-X0');
    expect(screen.queryByRole('button', { name: 'Demand banao' })).not.toBeInTheDocument();
  });

  it('needs po.view too; the Stock reports page lists both screens to who may open them', () => {
    const { unmount } = open(['stock.view']);
    expect(screen.getByText("You don't have access to the Purchase demand sheet")).toBeInTheDocument();
    expect(reportsApi.getDemandSheet).not.toHaveBeenCalled();
    unmount();
    renderWithAuth(<StockReportsPage />, { route: '/stock/reports', permissions: ['item.cost.view', 'stock.view', 'po.view'] });
    expect(screen.getByRole('link', { name: /Low stock.*Kholen/ })).toHaveAttribute('href', '/stock/reports/low-stock');
    expect(screen.getByRole('link', { name: /Purchase demand sheet.*Kholen/ })).toHaveAttribute('href', '/stock/reports/demand-sheet');
  });

  it('packs as the server counts them (the same cases as mahir-6.9-low-stock-postgres.test.ts)', () => {
    expect([['220', '50'], ['1', '0.333333'], ['100', '25']].map(([need, size]) => packsNeeded(need!, size!))).toEqual([5n, 4n, 4n]);
  });
});
