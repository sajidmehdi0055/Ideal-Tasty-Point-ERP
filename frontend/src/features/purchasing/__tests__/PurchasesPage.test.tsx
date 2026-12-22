import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { stubMatchMedia } from '../../../test/media';
import * as uomApi from '../../catalog-settings/uom/api';
import * as itemsApi from '../../items/api';
import * as api from '../api';
import { PurchasesPage } from '../purchases/PurchasesPage';
import type { RateComparisonResult } from '../types';
import {
  AL_REHMAN,
  BRANDS,
  GHEE_DALDA_TIN,
  NOW,
  OLD_BRAND,
  OLD_UOM,
  PACKS,
  RECORDS,
  RICE_GUARD_BAG,
  RICE_GUARD_OLD_UNIT,
  RICE_OLD_BRAND_TIN,
  UOMS,
  mockMasters,
  purchasePage,
  record,
  renderAt,
  userWith,
} from './fixtures';

vi.mock('../api');
vi.mock('../../items/api');
vi.mock('../../catalog-settings/uom/api');

const VIEW = ['purchase.view', 'supplier.view', 'item.view'];
const CATALOG = ['pack_variant.view', 'brand.view', 'uom.view'];

const COMPARISON: RateComparisonResult = {
  item_id: 'item-rice',
  brand_id: 'brand-guard',
  pack_variant_id: 'pv-rice-guard',
  records_considered: 2,
  current_rate: '7800.000000',
  previous_rate: '7500.000000',
  average_rate_last_3: '7650.000000',
  current_rate_per_base_uom: '312.000000',
  percentage_change: '4.000000',
  supplier_breakdown: [
    // Mahir 4.4 Part B: the server orders by the last rate, lowest first.
    { supplier_id: 'sup-khi', supplier_name: 'Karachi Wholesale', purchase_count: 1, latest_rate: '7500.000000', average_rate: '7500.000000' },
    { supplier_id: 'sup-alrehman', supplier_name: 'Al-Rehman Traders', purchase_count: 1, latest_rate: '7800.000000', average_rate: '7800.000000' },
  ],
};

async function renderPage(permissions: string[] = [...VIEW, ...CATALOG, 'purchase.record']) {
  const result = renderAt(<PurchasesPage now={NOW} />, { user: userWith(permissions) });
  await screen.findByRole('table', { name: 'Purchase records' });
  return result;
}

async function openRecordDialog() {
  await renderPage();
  await userEvent.click(screen.getByRole('button', { name: 'Record purchase' }));
  return screen.getByRole('dialog', { name: 'Record purchase' });
}

async function fillValidForm(dialog: HTMLElement) {
  const supplier = within(dialog).getByRole('combobox', { name: /supplier/i });
  await waitFor(() => expect(supplier).toBeEnabled());
  await userEvent.selectOptions(supplier, AL_REHMAN.id);
  await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
  await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /brand and pack/i }), RICE_GUARD_BAG.id);
  await userEvent.type(within(dialog).getByLabelText(/Quantity \(BAG\)/), '4');
  await userEvent.type(within(dialog).getByLabelText(/Rate per BAG/), '7800');
}

describe('Purchases & Rates (Phase 2C)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    mockMasters();
    vi.mocked(api.listPurchasePage).mockImplementation(async query => purchasePage(RECORDS, query));
    vi.mocked(api.getRateComparison).mockResolvedValue(COMPARISON);
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows the no-access state without purchase.view and requests nothing', () => {
    renderAt(<PurchasesPage now={NOW} />, { user: userWith(['supplier.view', 'item.view']) });
    expect(screen.getByText("You don't have access to Purchases & Rates")).toBeInTheDocument();
    expect(api.listPurchasePage).not.toHaveBeenCalled();
  });

  it('lists purchase records with item, brand · pack, supplier, quantity and rate, newest first', async () => {
    await renderPage();
    const table = screen.getByRole('table', { name: 'Purchase records' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    await waitFor(() => expect(within(rows[0]!).getByText('Basmati Rice')).toBeInTheDocument());
    expect(within(rows[0]!).getByText('08 Dec 2026')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Guard · BAG of 25 kg')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Al-Rehman Traders')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('7,800')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Dalda · TIN of 16 kg')).toBeInTheDocument();
    // No edit or void anywhere: records are permanent.
    expect(screen.queryByRole('button', { name: /edit|void|delete/i })).not.toBeInTheDocument();
    expect(screen.getByText(/cannot be edited or voided/)).toBeInTheDocument();
    const tiles = screen.getByLabelText('Purchases summary');
    expect(within(tiles).getByText('Purchase records').nextElementSibling).toHaveTextContent('3');
    expect(within(tiles).getByText('Suppliers used').nextElementSibling).toHaveTextContent('2');
    // ADR-0021: one request for the rows (names included) and the tiles; the pack catalog and items are not read.
    expect(api.listPurchasePage).toHaveBeenCalledTimes(1);
    expect(api.listPurchasePage).toHaveBeenCalledWith({ limit: 100, summary: true });
    expect(api.listPackVariants).not.toHaveBeenCalled();
    expect(api.listBrands).not.toHaveBeenCalled();
    expect(itemsApi.listItems).not.toHaveBeenCalled();
  });

  it('pages: Load more asks for the next page with the cursor and appends it', async () => {
    vi.mocked(api.listPurchasePage).mockImplementation(async query =>
      query?.cursor === 'p2'
        ? { rows: RECORDS.slice(2), nextCursor: null, summary: null }
        : { ...purchasePage(RECORDS, query), rows: RECORDS.slice(0, 2), nextCursor: 'p2' },
    );
    await renderPage();
    const table = screen.getByRole('table', { name: 'Purchase records' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(2);
    expect(screen.getByText('2+ purchases')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Load more purchases' }));
    await waitFor(() => expect(within(table).getAllByRole('row').slice(1)).toHaveLength(3));
    expect(api.listPurchasePage).toHaveBeenLastCalledWith({ limit: 100, cursor: 'p2' });
    expect(screen.getByText('3 purchases')).toBeInTheDocument();
  });

  it('sends the search (after typing pauses) and the supplier filter to the server', async () => {
    await renderPage();
    const table = () => screen.getByRole('table', { name: 'Purchase records' });
    await waitFor(() => expect(within(table()).getAllByText('Basmati Rice')).toHaveLength(2));
    await userEvent.type(screen.getByRole('searchbox', { name: /search item, supplier or brand/i }), 'ghee');
    await waitFor(() => expect(api.listPurchasePage).toHaveBeenLastCalledWith({ search: 'ghee', limit: 100, summary: true }));
    await waitFor(() => expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(1));
    // One request for the word, not one per letter.
    expect(api.listPurchasePage).toHaveBeenCalledTimes(2);
    await userEvent.clear(screen.getByRole('searchbox', { name: /search item, supplier or brand/i }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Supplier' }), 'sup-khi');
    await waitFor(() => expect(api.listPurchasePage).toHaveBeenLastCalledWith({ supplier_id: 'sup-khi', limit: 100, summary: true }));
    await waitFor(() => expect(within(table()).getAllByRole('row').slice(1)).toHaveLength(2));
    // The supplier filter offers every supplier of the branch.
    expect(within(screen.getByRole('combobox', { name: 'Supplier' })).getAllByRole('option')).toHaveLength(4);
  });

  it('says so when the search matches nothing', async () => {
    await renderPage();
    await userEvent.type(screen.getByRole('searchbox', { name: /search item, supplier or brand/i }), 'zzz');
    expect(await screen.findByText('No purchases match your search or filter.')).toBeInTheDocument();
    expect(screen.queryByText('No purchases recorded yet')).not.toBeInTheDocument();
  });

  it('hides Record purchase without purchase.record', async () => {
    await renderPage([...VIEW, ...CATALOG]);
    expect(screen.queryByRole('button', { name: 'Record purchase' })).not.toBeInTheDocument();
  });

  it('shows the empty state with Record purchase when nothing was purchased yet', async () => {
    vi.mocked(api.listPurchasePage).mockImplementation(async query => purchasePage([], query));
    renderAt(<PurchasesPage now={NOW} />, { user: userWith([...VIEW, 'purchase.record']) });
    expect(await screen.findByText('No purchases recorded yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Record purchase' })).toHaveLength(2);
  });

  it('records a purchase with decimal strings and the Karachi date, then shows the saved row without a reload', async () => {
    const saved = record('pr-new', AL_REHMAN.id, RICE_GUARD_BAG, '4', '7800', '2026-12-09');
    vi.mocked(api.createPurchase).mockResolvedValue(saved);
    const dialog = await openRecordDialog();
    expect(within(dialog).getByLabelText(/Purchase date/)).toHaveValue('2026-12-09');
    await fillValidForm(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save purchase' }));

    await waitFor(() =>
      expect(api.createPurchase).toHaveBeenCalledWith({
        supplier_id: AL_REHMAN.id,
        item_id: 'item-rice',
        brand_id: 'brand-guard',
        pack_variant_id: 'pv-rice-guard',
        quantity: '4',
        rate: '7800',
        purchase_date: '2026-12-09',
      }),
    );
    expect(await screen.findByText('Purchase recorded')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Record purchase' })).not.toBeInTheDocument();
    // ADR-0021 D-01.1: the saved record (from the save answer) is the first row; the list is not read again.
    const rows = within(screen.getByRole('table', { name: 'Purchase records' })).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText('09 Dec 2026')).toBeInTheDocument();
    expect(api.listPurchasePage).toHaveBeenCalledTimes(1);
    const tiles = screen.getByLabelText('Purchases summary');
    expect(within(tiles).getByText('Purchase records').nextElementSibling).toHaveTextContent('4');
  });

  it('checks the form before sending: required fields, future date, year 0000, invalid numbers', async () => {
    const dialog = await openRecordDialog();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save purchase' }));
    expect(within(dialog).getByText('Choose a supplier.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose an item.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter the quantity.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter the rate.')).toBeInTheDocument();

    const date = within(dialog).getByLabelText(/Purchase date/);
    fireEvent.change(date, { target: { value: '2026-12-10' } });
    await userEvent.type(within(dialog).getByLabelText(/Quantity/), '0');
    await userEvent.type(within(dialog).getByLabelText(/Rate per/), '12.1234567');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save purchase' }));
    expect(within(dialog).getByText('The date cannot be in the future (Asia/Karachi date).')).toBeInTheDocument();
    expect(within(dialog).getByText('The quantity must be above zero.')).toBeInTheDocument();
    expect(within(dialog).getByText(/up to 6 decimals, e\.g\. 2\.5/)).toBeInTheDocument();
    expect(api.createPurchase).not.toHaveBeenCalled();
  });

  it('shows the server’s field message (e.g. a future date by the server clock) next to the field', async () => {
    vi.mocked(api.createPurchase).mockRejectedValue(
      new ApiError(400, 'VALIDATION_ERROR', 'Invalid', [{ path: ['purchase_date'], message: 'purchase_date cannot be in the future' }]),
    );
    const dialog = await openRecordDialog();
    await fillValidForm(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save purchase' }));
    expect(await within(dialog).findByText('purchase_date cannot be in the future')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Record purchase' })).toBeInTheDocument();
  });

  it.each([
    ['SUPPLIER_INACTIVE', 'This supplier is inactive and cannot be used for new records. (409 · SUPPLIER_INACTIVE)'],
    ['ITEM_INACTIVE', 'This item is inactive and cannot be used for new records. (409 · ITEM_INACTIVE)'],
    ['PACK_VARIANT_INACTIVE', 'This pack variant is inactive and cannot be used for new records. (409 · PACK_VARIANT_INACTIVE)'],
  ])('ADR-0016 D-02: maps 409 %s to a clear field message', async (code, text) => {
    vi.mocked(api.createPurchase).mockRejectedValue(new ApiError(409, code, `${code} message`));
    const dialog = await openRecordDialog();
    await fillValidForm(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save purchase' }));
    expect(await within(dialog).findByText(text)).toBeInTheDocument();
  });

  it('ADR-0016 D-02: offers active suppliers and pack variants only', async () => {
    const dialog = await openRecordDialog();
    const supplier = within(dialog).getByRole('combobox', { name: /supplier/i });
    await waitFor(() => expect(supplier).toBeEnabled());
    expect(within(supplier).queryByRole('option', { name: /Old Mandi Supplier/ })).not.toBeInTheDocument();
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    const packSelect = within(dialog).getByRole('combobox', { name: /brand and pack/i });
    expect(within(packSelect).queryByRole('option', { name: /BAG of 50 kg/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('option', { name: /\(inactive\)/ })).not.toBeInTheDocument();
  });

  it('ADR-0016 D-02: does not offer a pack variant whose brand or pack unit is inactive', async () => {
    vi.mocked(api.listBrands).mockResolvedValue([...BRANDS, OLD_BRAND]);
    vi.mocked(uomApi.listUoms).mockResolvedValue([...UOMS, OLD_UOM]);
    vi.mocked(api.listPackVariants).mockResolvedValue([...PACKS, RICE_OLD_BRAND_TIN, RICE_GUARD_OLD_UNIT]);
    const dialog = await openRecordDialog();
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    const packSelect = within(dialog).getByRole('combobox', { name: /brand and pack/i });
    await waitFor(() => expect(within(packSelect).getByRole('option', { name: /Guard · BAG of 25 kg/ })).toBeInTheDocument());
    expect(within(packSelect).queryByRole('option', { name: /Old Brand/ })).not.toBeInTheDocument();
    expect(within(packSelect).queryByRole('option', { name: /OLD SACK/ })).not.toBeInTheDocument();
  });

  it('explains that choosing a pack needs pack_variant.view; the list still shows the names', async () => {
    await renderPage([...VIEW, 'purchase.record']);
    expect(api.listPackVariants).not.toHaveBeenCalled();
    expect(screen.getAllByText('Guard · BAG of 25 kg')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Record purchase' }));
    const dialog = screen.getByRole('dialog', { name: 'Record purchase' });
    expect(within(dialog).getByText(/needs the “List pack variants” permission/)).toBeInTheDocument();
    expect(api.listPackVariants).not.toHaveBeenCalled();
  });

  it('opens the rate comparison for a row and shows exactly the server figures, highlighting an increase', async () => {
    await renderPage();
    const table = screen.getByRole('table', { name: 'Purchase records' });
    await waitFor(() => expect(within(table).getAllByText('Basmati Rice')).toHaveLength(2));
    await userEvent.click(within(table).getAllByRole('button', { name: /Compare rates for Basmati Rice/ })[0]!);

    expect(screen.getByRole('tab', { name: 'Rate comparison' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() =>
      expect(api.getRateComparison).toHaveBeenCalledWith({ item_id: 'item-rice', brand_id: 'brand-guard', pack_variant_id: 'pv-rice-guard' }),
    );
    const stats = await screen.findByLabelText('Rate figures');
    expect(within(stats).getByText('7,800')).toBeInTheDocument();
    expect(within(stats).getByText('7,500')).toBeInTheDocument();
    expect(within(stats).getByText('7,650')).toBeInTheDocument();
    expect(within(stats).getByText('Rate per kg')).toBeInTheDocument();
    expect(within(stats).getByText('312')).toBeInTheDocument();
    expect(within(stats).getByText('+4%')).toBeInTheDocument();
    expect(within(stats).getByText(/rate increased/)).toBeInTheDocument();

    const breakdown = screen.getByRole('table', { name: 'Rates by supplier' });
    const names = within(breakdown)
      .getAllByRole('row')
      .slice(1)
      .map(row => row.querySelector('td')?.textContent);
    // Mahir 4.4 Part B (picture Comparison): the server's order (last rate) is kept; the first row is "Sab se sasta".
    expect(names).toEqual(['Karachi WholesaleSab se sasta', 'Al-Rehman Traders']);
    expect(screen.getByText(/Tarteeb aakhri rate ke hisab se hai/)).toBeInTheDocument();
  });

  it('shows "—" for figures the server cannot compute yet and no highlight for a decrease', async () => {
    vi.mocked(api.getRateComparison).mockResolvedValue({
      ...COMPARISON,
      records_considered: 1,
      previous_rate: null,
      percentage_change: null,
      average_rate_last_3: '7800.000000',
      supplier_breakdown: [COMPARISON.supplier_breakdown[0]!],
    });
    await renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Rate comparison' }));
    await userEvent.type(screen.getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await screen.findByRole('option', { name: /Basmati Rice/ }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /brand and pack/i }), RICE_GUARD_BAG.id);
    const stats = await screen.findByLabelText('Rate figures');
    expect(within(stats).getAllByText('needs 2 purchases')).toHaveLength(2);
    expect(within(stats).queryByText(/rate increased/)).not.toBeInTheDocument();
  });

  it('shows a decrease without the increase highlight', async () => {
    vi.mocked(api.getRateComparison).mockResolvedValue({ ...COMPARISON, percentage_change: '-3.846154' });
    await renderPage();
    const table = screen.getByRole('table', { name: 'Purchase records' });
    await waitFor(() => expect(within(table).getAllByText('Basmati Rice')).toHaveLength(2));
    await userEvent.click(within(table).getAllByRole('button', { name: /Compare rates for Basmati Rice/ })[0]!);
    const stats = await screen.findByLabelText('Rate figures');
    expect(within(stats).getByText('−3.846%')).toBeInTheDocument();
    expect(within(stats).getByText(/rate decreased/)).toBeInTheDocument();
    expect(within(stats).queryByText(/rate increased/)).not.toBeInTheDocument();
  });

  it('says so when a brand and pack has no purchases yet', async () => {
    vi.mocked(api.getRateComparison).mockResolvedValue({
      item_id: 'item-ghee',
      brand_id: 'brand-dalda',
      pack_variant_id: GHEE_DALDA_TIN.id,
      records_considered: 0,
      current_rate: null,
      previous_rate: null,
      average_rate_last_3: null,
      current_rate_per_base_uom: null,
      percentage_change: null,
      supplier_breakdown: [],
    });
    await renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Rate comparison' }));
    expect(screen.getByText('Choose an item and pack')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('combobox', { name: 'Item' }), 'ghee');
    await userEvent.click(await screen.findByRole('option', { name: /Ghee/ }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /brand and pack/i }), GHEE_DALDA_TIN.id);
    expect(await screen.findByText('No purchases yet')).toBeInTheDocument();
  });
});
