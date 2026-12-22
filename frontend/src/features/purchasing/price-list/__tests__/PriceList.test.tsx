import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../../lib/api-client';
import { addDays, karachiToday } from '../../../../lib/format';
import type { PermissionCode, Role } from '../../../../lib/auth-types';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as itemsApi from '../../../items/api';
import * as purchasingApi from '../../api';
import { BRANDS, ITEMS, PACKS, RICE, SUPPLIERS, UOMS } from '../../__tests__/fixtures';
import * as api from '../api';
import { PriceListPage } from '..';
import { BONELESS, CHEESE, history, MAIDA, priceRow, ROWS } from './fixtures';

/* Mahir 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 5–7; picture PriceList). */
vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/uom/api');

const today = karachiToday();
const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, `${code} text`, undefined, { error: code, ...details });

function open(role: Role = 'OWNER', permissions?: PermissionCode[]) {
  return renderWithAuth(
    <Routes>
      <Route path="/price-list" element={<PriceListPage />} />
    </Routes>,
    { route: '/price-list', role, ...(permissions ? { permissions } : {}) },
  );
}

const rowOf = (row: { id: string }) => screen.getByTestId(`price-${row.id}`);

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(api.listPrices).mockResolvedValue({ today, rows: ROWS });
  vi.mocked(api.getPriceHistory).mockImplementation(async () => history(BONELESS));
  vi.mocked(api.savePrice).mockImplementation(async () => history(BONELESS));
  vi.mocked(api.downloadPricesCsv).mockResolvedValue({ blob: new Blob(['x']), filename: 'price-list.csv' });
  vi.mocked(purchasingApi.listSuppliers).mockResolvedValue(SUPPLIERS);
  vi.mocked(purchasingApi.listPackVariants).mockResolvedValue(PACKS);
  vi.mocked(purchasingApi.listBrands).mockResolvedValue(BRANDS);
  vi.mocked(uomApi.listUoms).mockResolvedValue(UOMS);
  vi.mocked(itemsApi.listItems).mockImplementation(async query => {
    const term = (query?.search ?? '').toLowerCase();
    return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
  });
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe('Price list page', () => {
  it('shows the columns, rates, last bill and the Farq chips of the picture', async () => {
    open('OWNER');
    const table = await screen.findByRole('table', { name: 'Price list' });
    for (const name of ['Item', 'Supplier', 'Pack', 'Tay rate (Rs)', 'Kab se', 'Aakhri bill (Rs)', 'Farq']) {
      expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(rowOf(BONELESS)).toHaveTextContent('Chicken bonelessITM-000011Karachi Poultrykg' + 'Generic860' + '01 Dec 2026900' + '40 zyada');
    expect(rowOf(ROWS[1]!)).toHaveTextContent('Barabar');
    expect(rowOf(ROWS[2]!)).toHaveTextContent('ltr tin × 16');
    expect(rowOf(ROWS[2]!)).toHaveTextContent('8,050');
    expect(rowOf(MAIDA)).toHaveTextContent('100 kam');
    expect(rowOf(MAIDA)).toHaveTextContent('01 Jan 2027 se 6,000');
    expect(rowOf(CHEESE)).toHaveTextContent('–Bill nahi aaya');
    expect(api.listPrices).toHaveBeenCalledWith({ view: 'TODAY' });
    expect(screen.getByText('Rate sirf Owner aur Manager likhte aur badalte hain.')).toBeInTheDocument();
  });

  it('sends the filters, downloads the CSV of the same filters, and shows empty and error states', async () => {
    open('OWNER');
    await screen.findByRole('table', { name: 'Price list' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Dikhayein' }), 'DIFFERENT');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Supplier' })).toBeEnabled());
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Supplier' }), 'sup-khi');
    vi.mocked(api.listPrices).mockResolvedValue({ today, rows: [] });
    await userEvent.type(screen.getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await screen.findByRole('option', { name: /Basmati Rice/ }));
    await waitFor(() => expect(api.listPrices).toHaveBeenLastCalledWith({ view: 'DIFFERENT', supplier_id: 'sup-khi', item_id: RICE.id }));
    expect(await screen.findByText('In filters par koi rate nahi.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'CSV (Excel)' }));
    expect(api.downloadPricesCsv).toHaveBeenCalledWith({ view: 'DIFFERENT', supplier_id: 'sup-khi', item_id: RICE.id });

    vi.mocked(api.listPrices).mockRejectedValue(refuse(400, 'SUPPLIER_PRICE_LIST_TOO_LARGE'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Dikhayein' }), 'ALL');
    expect(await screen.findByText(/List mein 5000 se zyada lines/)).toBeInTheDocument();
  });

  it('Accountant (view only): the list and CSV, no "Naya rate" and no row buttons', async () => {
    open('ACCOUNTANT');
    await screen.findByRole('table', { name: 'Price list' });
    expect(screen.getByRole('button', { name: 'CSV (Excel)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Naya rate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Rate badlein|Band karein|History/ })).not.toBeInTheDocument();
  });

  it('without supplier.price.view: no access and no request', async () => {
    open('STORE_KEEPER', ['purchase.view', 'supplier.view', 'item.view']);
    expect(await screen.findByText("You don't have access to the Price list")).toBeInTheDocument();
    expect(api.listPrices).not.toHaveBeenCalled();
  });
});

describe('Price list dialogs (supplier.price.manage)', () => {
  it('"Naya rate": supplier, item, pack, rate, date today, note; expected_version from the history', async () => {
    vi.mocked(api.getPriceHistory).mockResolvedValue({ ...history(BONELESS, []), current_version: 0, in_force_today: null });
    open('MANAGER');
    await screen.findByRole('table', { name: 'Price list' });
    await userEvent.click(screen.getByRole('button', { name: 'Naya rate' }));
    const dialog = screen.getByRole('dialog', { name: 'Naya rate' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Supplier chunein.')).toBeInTheDocument();
    expect(within(dialog).getByText('Rate likhein.')).toBeInTheDocument();

    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toBeEnabled());
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /Supplier/ }), 'sup-alrehman');
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    // One active pack: preset.
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Pack' })).toHaveValue('pv-rice-guard'));
    expect(await within(dialog).findByText('Abhi koi tay rate lagu nahi.')).toBeInTheDocument();
    expect(api.getPriceHistory).toHaveBeenCalledWith('sup-alrehman', 'pv-rice-guard');
    expect(within(dialog).getByLabelText('Kab se')).toHaveValue(today);
    expect(within(dialog).getByLabelText('Kab se')).toHaveAttribute('max', addDays(today, 366));
    await userEvent.type(within(dialog).getByLabelText(/Tay rate/), '7800');
    await userEvent.type(within(dialog).getByLabelText('Note'), 'Naya muahida');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() =>
      expect(api.savePrice).toHaveBeenCalledWith(
        { supplier_id: 'sup-alrehman', pack_variant_id: 'pv-rice-guard', rate: '7800', start_date: today, expected_version: 0, note: 'Naya muahida' },
        expect.any(String),
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.listPrices).toHaveBeenCalledTimes(2);
  });

  it('"Rate badlein": the key is fixed, expected_version = current_version; a stale version shows the message and the newer one is sent next', async () => {
    vi.mocked(api.getPriceHistory).mockResolvedValue(history(MAIDA));
    vi.mocked(api.savePrice).mockRejectedValueOnce(refuse(409, 'SUPPLIER_PRICE_CHANGED', { current_version: 4 }));
    open('MANAGER');
    await screen.findByRole('table', { name: 'Price list' });
    await userEvent.click(within(rowOf(MAIDA)).getByRole('button', { name: 'Rate badlein: Maida, Bismillah Grocers' }));
    const dialog = screen.getByRole('dialog', { name: 'Rate badlein' });
    expect(within(dialog).getByText('Maida')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: /Supplier/ })).not.toBeInTheDocument();
    expect(await within(dialog).findByText('Abhi tay rate 5,900 hai (15 Nov 2026 se).')).toBeInTheDocument();
    const date = addDays(today, 5);
    await userEvent.type(within(dialog).getByLabelText(/Tay rate/), '6100');
    await userEvent.clear(within(dialog).getByLabelText('Kab se'));
    await userEvent.type(within(dialog).getByLabelText('Kab se'), date);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(await within(dialog).findByText(/Is dauran kisi ne yeh rate badal diya/)).toBeInTheDocument();
    expect(api.savePrice).toHaveBeenLastCalledWith(
      { supplier_id: 'sup-bismillah', pack_variant_id: 'pv-maida', rate: '6100', start_date: date, expected_version: 3 },
      expect.any(String),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.savePrice).toHaveBeenLastCalledWith(expect.objectContaining({ expected_version: 4 }), expect.any(String)));
  });

  it('refuses a past date and a date more than 366 days ahead before sending', async () => {
    open('OWNER');
    await screen.findByRole('table', { name: 'Price list' });
    await userEvent.click(within(rowOf(BONELESS)).getByRole('button', { name: /Rate badlein/ }));
    const dialog = screen.getByRole('dialog', { name: 'Rate badlein' });
    await userEvent.type(within(dialog).getByLabelText(/Tay rate/), '870');
    await userEvent.clear(within(dialog).getByLabelText('Kab se'));
    await userEvent.type(within(dialog).getByLabelText('Kab se'), addDays(today, -1));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Tareekh aaj ya us ke baad ki honi chahiye.')).toBeInTheDocument();
    await userEvent.clear(within(dialog).getByLabelText('Kab se'));
    await userEvent.type(within(dialog).getByLabelText('Kab se'), addDays(today, 367));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText(/tak ki ho sakti hai/)).toBeInTheDocument();
    expect(api.savePrice).not.toHaveBeenCalled();
  });

  it('"Band karein" sends rate null with the date; the server reason shows at the date', async () => {
    vi.mocked(api.savePrice).mockRejectedValueOnce(refuse(409, 'SUPPLIER_PRICE_NOT_IN_FORCE'));
    open('OWNER');
    await screen.findByRole('table', { name: 'Price list' });
    await userEvent.click(within(rowOf(BONELESS)).getByRole('button', { name: /Band karein/ }));
    const dialog = screen.getByRole('dialog', { name: 'Rate band karein' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Band karein' }));
    expect(await within(dialog).findByText(/koi tay rate lagu nahi, is liye band nahi ho sakta/)).toBeInTheDocument();
    expect(api.savePrice).toHaveBeenCalledWith(
      { supplier_id: 'sup-karachi', pack_variant_id: 'pv-boneless', rate: null, start_date: today, expected_version: 1 },
      expect.any(String),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Band karein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('History lists every version, newest first, with state, who and note', async () => {
    const old = priceRow('p-old', { version_no: 1, current_version: 2, rate: '820.000000', start_date: '2026-11-01', end_date: '2026-12-01', state: 'OLD', note: 'Pehla' });
    const now = priceRow('p-now', { version_no: 2, current_version: 2 });
    vi.mocked(api.getPriceHistory).mockResolvedValue(history(now, [now, old]));
    open('OWNER');
    await screen.findByRole('table', { name: 'Price list' });
    await userEvent.click(within(rowOf(BONELESS)).getByRole('button', { name: /History/ }));
    const dialog = screen.getByRole('dialog', { name: 'Rate ka record: Chicken boneless' });
    const table = await within(dialog).findByRole('table', { name: 'Rate ka record' });
    expect(within(table).getByTestId('version-2')).toHaveTextContent('286001 Dec 2026Aaj laguBilal Khan (Manager)');
    expect(within(table).getByTestId('version-1')).toHaveTextContent('182001 Nov 202630 Nov 2026 takPurana');
    expect(within(table).getByTestId('version-1')).toHaveTextContent('Pehla');
  });
});
