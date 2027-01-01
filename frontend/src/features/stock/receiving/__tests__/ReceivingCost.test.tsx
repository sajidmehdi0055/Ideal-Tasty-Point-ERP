import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as itemsApi from '../../../items/api';
import type { Item } from '../../../items/types';
import type { RateComparisonResult } from '../../../purchasing/types';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as api from '../api';
import { GoodsReceivingPage } from '../GoodsReceivingPage';
import { AL_REHMAN, BRANDS, GHEE, ITEMS, PACKS, PURCHASE_ORDERS, RECEIPT_DIRECT_DETAIL, RECEIPTS, SUPPLIERS, UOMS } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/uom/api');

/** Mahir 4.1 F-4 / F-5: rate badge, "Avg now" and the receipt's average before → after. */
const RECEIVER = ['receipt.view', 'supplier.view', 'item.view', 'location.view', 'receipt.create', 'pack_variant.view', 'brand.view', 'uom.view'];
const WITH_RATES_AND_COST = [...RECEIVER, 'purchase.view', 'stock.view', 'item.cost.view'];

function comparison(currentRate: string | null): RateComparisonResult {
  return {
    item_id: GHEE.id,
    brand_id: 'brand-dalda',
    pack_variant_id: 'pack-ghee-tin',
    records_considered: currentRate ? 1 : 0,
    current_rate: currentRate,
    previous_rate: null,
    average_rate_last_3: null,
    current_rate_per_base_uom: null,
    percentage_change: null,
    supplier_breakdown: [],
  };
}

function gheeWithLevels(avg: string | null): Item {
  return {
    ...GHEE,
    levels: { store_stock: '10', kitchen_stock: '0', in_transit: '0', branch_stock: '10', status: 'OK', suggested_qty: null, avg_cost: avg, unit_cost: avg, cost_source: avg ? 'AVERAGE' : null, stock_value: null },
  };
}

function renderPage(permissions: string[]) {
  return renderWithAuth(<GoodsReceivingPage />, { route: '/receiving', permissions });
}

async function openLine() {
  await userEvent.click(await screen.findByRole('button', { name: 'Receive goods' }));
  const dialog = screen.getByRole('dialog', { name: 'Receive goods' });
  await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Supplier' })).toBeEnabled());
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Supplier' }), AL_REHMAN.id);
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
  const line = within(dialog).getByRole('group', { name: 'Line 1' });
  await userEvent.type(within(line).getByRole('combobox', { name: 'Item' }), 'ghee');
  await userEvent.click(await within(line).findByRole('option', { name: /Ghee/ }));
  await userEvent.type(within(line).getByLabelText('Quantity (packs)'), '2');
  return { dialog, line };
}

describe('Goods receiving — rate badge and average cost (Mahir 4.1)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    vi.mocked(api.listReceiptPage).mockResolvedValue({ rows: RECEIPTS, nextCursor: null, counts: null });
    vi.mocked(api.getReceipt).mockResolvedValue(RECEIPT_DIRECT_DETAIL);
    vi.mocked(api.listSuppliers).mockResolvedValue(SUPPLIERS);
    vi.mocked(api.listPurchaseOrders).mockResolvedValue(PURCHASE_ORDERS);
    vi.mocked(api.listPackVariants).mockResolvedValue(PACKS);
    vi.mocked(api.listBrands).mockResolvedValue(BRANDS);
    vi.mocked(uomApi.listUoms).mockResolvedValue(UOMS);
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(itemsApi.getItem).mockImplementation(async id => ITEMS.find(entry => entry.id === id)!);
    vi.mocked(itemsApi.listItems).mockImplementation(async query => {
      const term = (query?.search ?? '').toLowerCase();
      return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
    });
    vi.mocked(api.getItemWithLevels).mockResolvedValue(gheeWithLevels('312.5'));
    vi.mocked(api.createReceipt).mockResolvedValue({ ...RECEIPT_DIRECT_DETAIL, id: 'rcpt-new' });
    vi.mocked(api.getSupplierBalance).mockResolvedValue('0.00');
    vi.mocked(api.getPaymentAccounts).mockResolvedValue([]);
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('shows "+8% pichli rate se" for a higher rate and still saves without asking anything', async () => {
    vi.mocked(api.getRateComparison).mockResolvedValue(comparison('5000.000000'));
    renderPage(WITH_RATES_AND_COST);
    const { dialog, line } = await openLine();
    await userEvent.type(within(line).getByLabelText('Rate per pack'), '5400');
    expect(await within(line).findByText('+8% pichli rate se')).toBeInTheDocument();
    expect(api.getRateComparison).toHaveBeenCalledWith({ item_id: GHEE.id, brand_id: 'brand-dalda', pack_variant_id: 'pack-ghee-tin' });
    // Fetched once for the pack, not once per keystroke.
    expect(api.getRateComparison).toHaveBeenCalledTimes(1);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('shows "−10% pichli rate se" for a lower rate', async () => {
    vi.mocked(api.getRateComparison).mockResolvedValue(comparison('6000'));
    renderPage(WITH_RATES_AND_COST);
    const { line } = await openLine();
    await userEvent.type(within(line).getByLabelText('Rate per pack'), '5400');
    expect(await within(line).findByText('−10% pichli rate se')).toBeInTheDocument();
  });

  it('shows "First purchase" when the pack was never bought', async () => {
    vi.mocked(api.getRateComparison).mockResolvedValue(comparison(null));
    renderPage(WITH_RATES_AND_COST);
    const { line } = await openLine();
    expect(await within(line).findByText('First purchase')).toBeInTheDocument();
  });

  it('shows the average cost now for an item.cost.view holder', async () => {
    vi.mocked(api.getRateComparison).mockResolvedValue(comparison(null));
    renderPage(WITH_RATES_AND_COST);
    const { line } = await openLine();
    expect(await within(line).findByTestId('avg-now')).toHaveTextContent('Avg now Rs 312.5 / kg');
    expect(api.getItemWithLevels).toHaveBeenCalledWith(GHEE.id);
  });

  it('shows neither badge nor average without purchase.view and item.cost.view, and asks for neither', async () => {
    renderPage(RECEIVER);
    const { line } = await openLine();
    await userEvent.type(within(line).getByLabelText('Rate per pack'), '5400');
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(within(line).queryByText(/pichli rate se|First purchase/)).not.toBeInTheDocument();
    expect(within(line).queryByTestId('avg-now')).not.toBeInTheDocument();
    expect(api.getRateComparison).not.toHaveBeenCalled();
    expect(api.getItemWithLevels).not.toHaveBeenCalled();
  });

  describe('receipt detail', () => {
    const withCost = {
      ...RECEIPT_DIRECT_DETAIL,
      lines: RECEIPT_DIRECT_DETAIL.lines.map((line, index) => ({
        ...line,
        cost: index === 0 ? { unit_rate: '337.5', avg_before: '300', avg_after: '312.5' } : { unit_rate: '290', avg_before: null, avg_after: '290' },
      })),
    };

    it('shows the landed unit cost ("Asal qeemat / unit") and "Avg cost: pehle → baad" to an item.cost.view holder', async () => {
      vi.mocked(api.getReceipt).mockResolvedValue(withCost);
      renderPage(WITH_RATES_AND_COST);
      await userEvent.click(await screen.findByRole('button', { name: 'View receipt from Al-Rehman Traders, 08 Dec 2026' }));
      const lines = await within(screen.getByRole('dialog')).findByRole('table', { name: 'Receipt lines' });
      expect(within(lines).getByRole('columnheader', { name: 'Avg cost: pehle → baad' })).toBeInTheDocument();
      expect(within(lines).getByRole('columnheader', { name: 'Asal qeemat / unit' })).toBeInTheDocument();
      const rows = within(lines).getAllByRole('row');
      // With every money column shown the table has no forced width, and the item name wraps in full (it was cut to 72 px).
      expect(lines.style.minWidth).toBe('');
      const itemCell = within(rows[1]!).getAllByRole('cell')[1]!;
      expect(itemCell).toHaveClass('min-w-44', 'whitespace-normal!');
      expect(itemCell).not.toHaveClass('max-w-0');
      expect(itemCell.querySelector('.truncate')).toBeNull();
      expect(rows[1]).toHaveTextContent('300 → 312.5');
      expect(rows[2]).toHaveTextContent('none → 290');
    });

    it('has no cost columns without item.cost.view', async () => {
      vi.mocked(api.getReceipt).mockResolvedValue(RECEIPT_DIRECT_DETAIL);
      renderPage(RECEIVER);
      await userEvent.click(await screen.findByRole('button', { name: 'View receipt from Al-Rehman Traders, 08 Dec 2026' }));
      const lines = await within(screen.getByRole('dialog')).findByRole('table', { name: 'Receipt lines' });
      expect(within(lines).queryByRole('columnheader', { name: /Avg cost/ })).not.toBeInTheDocument();
      expect(within(lines).queryByRole('columnheader', { name: 'Asal qeemat / unit' })).not.toBeInTheDocument();
    });
  });
});
