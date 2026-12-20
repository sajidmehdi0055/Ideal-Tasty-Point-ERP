import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { karachiToday } from '../../../../lib/format';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as categoriesApi from '../../../catalog-settings/categories/api';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as purchasingApi from '../../../purchasing/api';
import type { PurchaseOrderView } from '../../../purchasing/types';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as demandApi from '../../purchase-demands/api';
import * as reorderApi from '../api';
import { packsNeeded } from '../../quantity';
import { ReorderPage } from '../ReorderPage';
import type { ReorderRow } from '../types';

vi.mock('../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/categories/api');
vi.mock('../../../catalog-settings/uom/api');
vi.mock('../../../purchasing/api');
vi.mock('../../api');
vi.mock('../../purchase-demands/api');

/* Mahir 4.1 F-6 / F-7 (contract 5.4, D-7, 7.4): Reorder list and "Make PO". */

const T = '2026-12-18T00:00:00Z';
const VIEWER = ['stock.view', 'po.view', 'item.view', 'location.view', 'supplier.view'];
const BUYER = [...VIEWER, 'po.manage', 'purchase.view', 'pack_variant.view', 'brand.view', 'uom.view'];

function row(id: string, name: string, overrides: Partial<ReorderRow> = {}): ReorderRow {
  return {
    item_id: id,
    item_code: `ITM-${id}`,
    item_name: name,
    base_uom: 'KG',
    category_name: 'Oils',
    store_stock: '8.000000',
    alert_qty: '10.000000',
    reorder_qty: '20.000000',
    max_qty: '50.000000',
    status: 'LOW',
    suggested_qty: '42.000000',
    last_purchase: {
      supplier_id: 'sup-1',
      supplier_name: 'Al-Rehman Traders',
      supplier_active: true,
      brand_id: 'brand-dalda',
      brand_name: 'Dalda',
      pack_variant_id: `pack-${id}`,
      pack_uom_name: 'Tin',
      conversion_factor: '16.000000',
      pack_active: true,
      rate: '5400.000000',
    },
    ...overrides,
  };
}

const GHEE = row('ghee', 'Ghee');
const OIL = row('oil', 'Cooking oil', { status: 'REORDER', store_stock: '18', suggested_qty: '32.000000' });
const RICE = row('rice', 'Basmati Rice', {
  status: 'OUT',
  store_stock: '0',
  suggested_qty: '25',
  last_purchase: { ...GHEE.last_purchase!, supplier_id: 'sup-2', supplier_name: 'Karachi Traders', brand_name: 'Guard', pack_variant_id: 'pack-rice', pack_uom_name: 'Bag', conversion_factor: '25', rate: '7000' },
});
const SALT = row('salt', 'Salt', { last_purchase: null });

const SUPPLIERS = [
  { id: 'sup-1', name: 'Al-Rehman Traders', contact: null, type: 'WHOLESALER', active: true },
  { id: 'sup-2', name: 'Karachi Traders', contact: null, type: 'WHOLESALER', active: true },
  { id: 'sup-3', name: 'Old Supplier', contact: null, type: 'WHOLESALER', active: false },
];

function issued(poNumber: string, supplierId: string): PurchaseOrderView {
  return {
    id: `po-${poNumber}`,
    po_number: poNumber,
    branch_id: 'branch-main',
    supplier_id: supplierId,
    order_date: karachiToday(),
    status: 'ISSUED',
    status_reason: null,
    revision: 1,
    created_at: T,
    updated_at: T,
    lines: [],
  } as unknown as PurchaseOrderView;
}

function renderPage(permissions: string[] = BUYER) {
  return renderWithAuth(<ReorderPage />, { route: '/stock/reorder', permissions });
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(categoriesApi.listItemCategories).mockResolvedValue([]);
  vi.mocked(purchasingApi.listSuppliers).mockResolvedValue(SUPPLIERS as never);
  vi.mocked(purchasingApi.listPackVariants).mockResolvedValue([]);
  vi.mocked(purchasingApi.listBrands).mockResolvedValue([]);
  vi.mocked(uomApi.listUoms).mockResolvedValue([]);
});

afterEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('packsNeeded (D-7: whole packs, rounded up)', () => {
  it.each([
    ['42', '16', 3n],
    ['32', '16', 2n],
    ['0.5', '25', 1n],
  ])('%s ÷ %s → %s', (suggested, factor, packs) => {
    expect(packsNeeded(suggested, factor)).toBe(packs);
  });
  it('is null without a suggestion or factor', () => {
    expect(packsNeeded(null, '16')).toBeNull();
    expect(packsNeeded('4', undefined)).toBeNull();
  });
});

describe('Reorder list', () => {
  it('needs stock.view and po.view', () => {
    renderPage(['stock.view', 'item.view']);
    expect(screen.getByText("You don't have access to the Reorder list")).toBeInTheDocument();
    expect(reorderApi.getReorderList).not.toHaveBeenCalled();
  });

  it('loads, then groups by last supplier with "No previous supplier" last; packs rounded up and an estimate', async () => {
    vi.mocked(reorderApi.getReorderList).mockResolvedValue([SALT, RICE, GHEE, OIL]);
    renderPage();
    expect(screen.getByText('Loading the reorder list…')).toBeInTheDocument();
    const sections = await screen.findAllByRole('region', { name: /^Supplier / });
    expect(sections.map(section => section.getAttribute('aria-label'))).toEqual([
      'Supplier Al-Rehman Traders',
      'Supplier Karachi Traders',
      'Supplier No previous supplier',
    ]);
    expect(screen.getByTestId('packs-ghee')).toHaveTextContent('= 3 Tin');
    expect(screen.getByTestId('packs-oil')).toHaveTextContent('= 2 Tin');
    const gheeRow = within(sections[0]!).getByText('Ghee').closest('tr')!;
    expect(gheeRow).toHaveTextContent('Rs 5,400');
    expect(gheeRow).toHaveTextContent('Rs 16,200');
    // A never-bought item cannot go on a Make PO.
    expect(within(sections[2]!).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(sections[2]!).getByText(/Never bought before/)).toBeInTheDocument();
  });

  it('without purchase.view has no price columns; without po.manage no ticks and no Make PO', async () => {
    const noRate = { ...GHEE.last_purchase! };
    delete noRate.rate;
    vi.mocked(reorderApi.getReorderList).mockResolvedValue([{ ...GHEE, last_purchase: noRate }]);
    renderPage(VIEWER);
    const section = await screen.findByRole('region', { name: 'Supplier Al-Rehman Traders' });
    expect(within(section).queryByRole('columnheader', { name: 'Last price' })).not.toBeInTheDocument();
    expect(within(section).queryByRole('columnheader', { name: 'Est. amount' })).not.toBeInTheDocument();
    expect(within(section).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make PO/ })).not.toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    vi.mocked(reorderApi.getReorderList).mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('Nothing to reorder')).toBeInTheDocument();
  });

  it('shows a load error with Try again', async () => {
    vi.mocked(reorderApi.getReorderList).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'List failed'));
    vi.mocked(reorderApi.getReorderList).mockResolvedValueOnce([GHEE]);
    renderPage();
    expect(await screen.findByText('List failed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Ghee')).toBeInTheDocument();
  });

  it('Make PO opens one prefilled order per supplier in turn and issues each', async () => {
    vi.mocked(reorderApi.getReorderList).mockResolvedValue([GHEE, OIL, RICE]);
    vi.mocked(purchasingApi.createPurchaseOrder)
      .mockResolvedValueOnce(issued('PO-000041', 'sup-1'))
      .mockResolvedValueOnce(issued('PO-000042', 'sup-2'));
    renderPage();
    const first = await screen.findByRole('region', { name: 'Supplier Al-Rehman Traders' });
    expect(screen.getByRole('button', { name: 'Make PO' })).toBeDisabled();
    await userEvent.click(within(first).getByRole('checkbox', { name: 'Tick every item of Al-Rehman Traders' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick Basmati Rice' }));
    await userEvent.click(screen.getByRole('button', { name: 'Make PO (2 suppliers)' }));

    let dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toHaveValue('sup-1'));
    expect(within(dialog).getByLabelText('Quantity of Ghee (Tin)')).toHaveValue('3');
    expect(within(dialog).getByLabelText('Quantity of Cooking oil (Tin)')).toHaveValue('2');
    expect(within(dialog).getByText(/no draft or approval step/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    await waitFor(() => expect(purchasingApi.createPurchaseOrder).toHaveBeenCalledTimes(1));
    expect(vi.mocked(purchasingApi.createPurchaseOrder).mock.calls[0]![0]).toEqual({
      supplier_id: 'sup-1',
      order_date: karachiToday(),
      lines: [
        { item_id: 'ghee', brand_id: 'brand-dalda', pack_variant_id: 'pack-ghee', ordered_quantity: '3' },
        { item_id: 'oil', brand_id: 'brand-dalda', pack_variant_id: 'pack-oil', ordered_quantity: '2' },
      ],
    });

    dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toHaveValue('sup-2'));
    expect(within(dialog).getByLabelText('Quantity of Basmati Rice (Bag)')).toHaveValue('1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    expect(await screen.findByText('2 purchase orders issued')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('leaves out an inactive last pack and an inactive last supplier, with the inactive-master messages', async () => {
    const oldPack = row('flour', 'Flour', {
      last_purchase: { ...GHEE.last_purchase!, supplier_id: 'sup-3', supplier_name: 'Old Supplier', supplier_active: false, pack_variant_id: 'pack-flour', pack_active: false },
    });
    vi.mocked(reorderApi.getReorderList).mockResolvedValue([oldPack]);
    renderPage();
    await screen.findByRole('region', { name: 'Supplier Old Supplier' });
    expect(screen.getByText('Inactive supplier')).toBeInTheDocument();
    expect(screen.getByText('Inactive pack')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick Flour' }));
    await userEvent.click(screen.getByRole('button', { name: 'Make PO' }));
    const dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    expect(await within(dialog).findByText('This supplier is inactive and cannot be used for new records.')).toBeInTheDocument();
    expect(within(dialog).getByRole('combobox', { name: /Supplier/ })).toHaveValue('');
    expect(within(dialog).getByRole('note', { name: 'Lines left out' })).toHaveTextContent(
      'Flour (Dalda · Tin of 16 kg): This pack variant is inactive and cannot be used for new records.',
    );
    expect(within(dialog).getByText(/No lines yet/)).toBeInTheDocument();
  });
});

/* Mahir 4.3 F-2: "Make demand" next to "Make PO" (same selection and suggested quantity). */
describe('Reorder list → Make demand', () => {
  const WRITER = [...VIEWER, 'purchase.demand.view', 'purchase.demand.create'];

  it('a demand writer without po.manage ticks rows (also without a supplier) and gets a prefilled demand form', async () => {
    vi.mocked(reorderApi.getReorderList).mockResolvedValue([GHEE, SALT]);
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(demandApi.createPurchaseDemand).mockResolvedValue({ id: 'dm-1', demand_number: 'DM-000001' } as never);
    renderPage(WRITER);
    await screen.findByRole('region', { name: 'Supplier Al-Rehman Traders' });
    expect(screen.queryByRole('button', { name: /Make PO/ })).not.toBeInTheDocument();
    const make = screen.getByRole('button', { name: /Make demand/ });
    expect(make).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick Ghee' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick Salt' }));
    await userEvent.click(screen.getByRole('button', { name: 'Make demand (2 items)' }));

    const dialog = await screen.findByRole('dialog', { name: 'New purchase demand' });
    const ghee = within(dialog).getByRole('group', { name: /Ghee/ });
    expect(within(ghee).getByTestId('levels-ghee')).toHaveTextContent('Stock abhi 8 kg');
    expect(within(ghee).getByTestId('levels-ghee')).toHaveTextContent('Suggested 42 kg');
    // No pack catalog without pack_variant.view, but the last pack stays chosen: 42 kg ÷ 16 → 3 tins.
    expect(within(ghee).getByRole('combobox', { name: /Brand \/ pack/ })).toHaveValue('pack-ghee');
    expect(within(ghee).getByRole('textbox', { name: /Qty/ })).toHaveValue('3');
    const salt = within(dialog).getByRole('group', { name: /Salt/ });
    expect(within(salt).getByRole('textbox', { name: 'Qty (kg)' })).toHaveValue('42');

    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: /Store/ })).toBeEnabled());
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /Store/ }), 'loc-main');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save demand' }));
    await waitFor(() => expect(demandApi.createPurchaseDemand).toHaveBeenCalledTimes(1));
    expect(vi.mocked(demandApi.createPurchaseDemand).mock.calls[0]![0].lines).toEqual([
      { item_id: 'ghee', pack_variant_id: 'pack-ghee', quantity: '3' },
      { item_id: 'salt', quantity: '42' },
    ]);
    expect(await screen.findByText('Demand DM-000001 saved')).toBeInTheDocument();
  });

  it('without purchase.demand.create there is no Make demand', async () => {
    vi.mocked(reorderApi.getReorderList).mockResolvedValue([GHEE]);
    renderPage();
    await screen.findByRole('region', { name: 'Supplier Al-Rehman Traders' });
    expect(screen.queryByRole('button', { name: /Make demand/ })).not.toBeInTheDocument();
  });
});
