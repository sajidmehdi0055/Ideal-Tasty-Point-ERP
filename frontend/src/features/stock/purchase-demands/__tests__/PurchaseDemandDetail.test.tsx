import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as purchasingApi from '../../../purchasing/api';
import type { PurchaseOrderView } from '../../../purchasing/types';
import { SUPPLIERS } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { draftsFor, lineStatus, PurchaseDemandDetailPage } from '../PurchaseDemandDetailPage';
import { CHICKEN_LINE, demand, KETCHUP_REJECTED, OIL_LINE, T } from './fixtures';

vi.mock('../api');
vi.mock('../../../items/api');
vi.mock('../../../purchasing/api');
vi.mock('../../../catalog-settings/uom/api');

/* Mahir 4.3 F-3 (contract 5.1, 5.2, D-4..D-7; PKQ-140): demand → PO and reject. */

const VIEWER = ['purchase.demand.view', 'purchase.demand.create', 'item.view', 'location.view'];
const MANAGER = [...VIEWER, 'po.view', 'po.manage', 'supplier.view', 'purchase.view', 'pack_variant.view', 'brand.view', 'uom.view'];

function issued(poNumber: string): PurchaseOrderView {
  return { id: `po-${poNumber}`, po_number: poNumber, status: 'ISSUED', lines: [], created_at: T } as unknown as PurchaseOrderView;
}

function renderPage(permissions: string[]) {
  return renderWithAuth(
    <Routes>
      <Route path="/stock/purchase-demands/:id" element={<PurchaseDemandDetailPage />} />
    </Routes>,
    { route: '/stock/purchase-demands/dm-30', permissions },
  );
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(api.getPurchaseDemand).mockResolvedValue(demand());
  vi.mocked(purchasingApi.listSuppliers).mockResolvedValue(SUPPLIERS as never);
  vi.mocked(purchasingApi.listPackVariants).mockResolvedValue([]);
  vi.mocked(purchasingApi.listBrands).mockResolvedValue([]);
  vi.mocked(uomApi.listUoms).mockResolvedValue([]);
});

afterEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('lineStatus', () => {
  it('derives the words from the server quantities', () => {
    expect(lineStatus(CHICKEN_LINE)).toBe('Open');
    expect(lineStatus(KETCHUP_REJECTED)).toBe('Rejected');
    expect(lineStatus({ ordered_base: '10', rejected_base: '0', open_base: '15' })).toBe('Partly ordered');
    expect(lineStatus({ ordered_base: '10', rejected_base: '15', open_base: '0' })).toBe('Closed');
    expect(lineStatus({ ordered_base: '25', rejected_base: '0', open_base: '0' })).toBe('Ordered');
  });
});

describe('Purchase demand detail', () => {
  it('is read-only without po.manage: no ticks, supplier, Make POs or Reject', async () => {
    renderPage(VIEWER);
    const table = await screen.findByRole('table', { name: /Lines of DM-000030/ });
    expect(within(table).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Make POs/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject lines' })).not.toBeInTheDocument();
    expect(purchasingApi.listSuppliers).not.toHaveBeenCalled();
    expect(table).toHaveTextContent('Rejected “Abhi 8 bottle kaafi” · Bilal Khan');
    // The writer may cancel their own demand only while nothing is ordered or rejected (this one has a rejection).
    expect(screen.queryByRole('button', { name: 'Cancel demand' })).not.toBeInTheDocument();
  });

  it('shows the error state when the demand cannot be read', async () => {
    vi.mocked(api.getPurchaseDemand).mockRejectedValue(new ApiError(404, 'PURCHASE_DEMAND_NOT_FOUND', 'Not found'));
    renderPage(VIEWER);
    expect(await screen.findByText('This demand does not exist in your branch.')).toBeInTheDocument();
  });

  it('groups picked lines by the prefilled supplier and opens the PO dialog prefilled, with the Demand line column', async () => {
    vi.mocked(purchasingApi.createPurchaseOrder).mockResolvedValue(issued('PO-000125'));
    const after = demand({
      status: 'PARTLY_ORDERED',
      lines: [
        CHICKEN_LINE,
        { ...OIL_LINE, ordered_base: '32.000000', open_base: '32.000000', open_packs: '2.000000', links: [{ po_id: 'po-PO-000125', po_number: 'PO-000125', po_status: 'ISSUED', quantity_base: '32.000000' }] },
        KETCHUP_REJECTED,
      ],
    });
    renderPage(MANAGER);
    const table = await screen.findByRole('table', { name: /Lines of DM-000030/ });
    // Rejected lines cannot be picked.
    expect(within(table).getAllByRole('checkbox')).toHaveLength(2);
    await waitFor(() => expect(within(table).getByRole('combobox', { name: 'Supplier for Cooking oil' })).toHaveValue('sup-1'));
    expect(within(table).getByRole('combobox', { name: 'Supplier for Chicken (boneless)' })).toHaveValue('sup-2');

    await userEvent.click(within(table).getByRole('checkbox', { name: 'Pick Cooking oil' }));
    expect(screen.getByRole('button', { name: 'Make POs (1 line, 1 supplier)' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: 'Make POs (1 line, 1 supplier)' }));

    const dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    expect(dialog).toHaveTextContent('From demand DM-000030 · Al-Rehman Traders · 1 of 1');
    const lines = within(dialog).getByRole('region', { name: 'Order lines' });
    expect(within(lines).getByRole('columnheader', { name: 'Demand line' })).toBeInTheDocument();
    expect(lines).toHaveTextContent('DM-000030 · 2');
    expect(within(lines).getByRole('textbox', { name: /Quantity of Cooking oil/ })).toHaveValue('4');
    expect(within(lines).getByRole('textbox', { name: /Rate of Cooking oil/ })).toHaveValue('5400');

    // A lower quantity: the rest of the demand line stays open (server-derived after the save).
    const qty = within(lines).getByRole('textbox', { name: /Quantity of Cooking oil/ });
    await userEvent.clear(qty);
    await userEvent.type(qty, '2');
    vi.mocked(api.getPurchaseDemand).mockResolvedValue(after);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));

    await waitFor(() => expect(purchasingApi.createPurchaseOrder).toHaveBeenCalledTimes(1));
    const body = vi.mocked(purchasingApi.createPurchaseOrder).mock.calls[0]![0];
    expect(body.supplier_id).toBe('sup-1');
    expect(body.lines).toEqual([
      { item_id: 'item-oil', brand_id: 'brand-dalda', pack_variant_id: 'pack-oil-tin', ordered_quantity: '2', rate: '5400', demand_line_ids: ['oil'] },
    ]);
    expect(await screen.findByText('Purchase order issued')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('table', { name: /Lines of DM-000030/ })).toHaveTextContent('PO-000125'));
    expect(screen.getByRole('table', { name: /Lines of DM-000030/ })).toHaveTextContent('32 L');
  });

  it('asks for a supplier when a picked line has none', async () => {
    renderPage(MANAGER);
    const table = await screen.findByRole('table', { name: /Lines of DM-000030/ });
    await waitFor(() => expect(within(table).getByRole('combobox', { name: 'Supplier for Chicken (boneless)' })).toHaveValue('sup-2'));
    await userEvent.selectOptions(within(table).getByRole('combobox', { name: 'Supplier for Chicken (boneless)' }), '');
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Pick Chicken (boneless)' }));
    await userEvent.click(screen.getByRole('button', { name: /Make POs/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a supplier for Chicken (boneless).');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a pack-less demand line chooses its pack in the PO dialog; a closed demand line shows on its line', async () => {
    vi.mocked(purchasingApi.listPackVariants).mockResolvedValue([
      { id: 'pack-chicken-kg', item_id: 'item-chicken', brand_id: 'brand-loose', pack_uom_id: 'uom-kg', conversion_factor: '1.000000', active: true },
    ] as never);
    vi.mocked(purchasingApi.listBrands).mockResolvedValue([{ id: 'brand-loose', name: 'Loose', active: true }] as never);
    vi.mocked(uomApi.listUoms).mockResolvedValue([{ id: 'uom-kg', name: 'Kg', unit_type: 'PACKAGING', active: true, created_at: T, updated_at: T }]);
    vi.mocked(purchasingApi.createPurchaseOrder).mockRejectedValue(
      new ApiError(409, 'DEMAND_LINE_NOT_OPEN', 'not open', undefined, { error: 'DEMAND_LINE_NOT_OPEN', demand_line_id: 'chicken' }),
    );
    renderPage(MANAGER);
    const table = await screen.findByRole('table', { name: /Lines of DM-000030/ });
    await waitFor(() => expect(within(table).getByRole('combobox', { name: 'Supplier for Chicken (boneless)' })).toHaveValue('sup-2'));
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Pick Chicken (boneless)' }));
    await userEvent.click(screen.getByRole('button', { name: /Make POs/ }));
    const dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    const pack = within(dialog).getByRole('combobox', { name: 'Brand and pack of Chicken (boneless)' });
    await waitFor(() => expect(within(pack).getByRole('option', { name: /Loose/ })).toBeInTheDocument());
    await userEvent.selectOptions(pack, 'pack-chicken-kg');
    expect(within(dialog).getByRole('textbox', { name: /Quantity of Chicken/ })).toHaveValue('25');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    expect(await within(dialog).findByText(/This demand line is no longer open/)).toBeInTheDocument();
  });

  it('shows DEMAND_LINE_NOT_COVERED on the PO line it names', async () => {
    vi.mocked(purchasingApi.createPurchaseOrder).mockRejectedValue(
      new ApiError(400, 'DEMAND_LINE_NOT_COVERED', 'runs out', undefined, { error: 'DEMAND_LINE_NOT_COVERED', demand_line_id: 'oil' }),
    );
    renderPage(MANAGER);
    const table = await screen.findByRole('table', { name: /Lines of DM-000030/ });
    await waitFor(() => expect(within(table).getByRole('combobox', { name: 'Supplier for Cooking oil' })).toHaveValue('sup-1'));
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Pick Cooking oil' }));
    await userEvent.click(screen.getByRole('button', { name: /Make POs/ }));
    const dialog = await screen.findByRole('dialog', { name: 'New purchase order' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    expect(await within(dialog).findByText(/does not reach this demand line/)).toBeInTheDocument();
  });

  it('rejects picked lines with a required reason', async () => {
    const rejected = demand({
      status: 'PARTLY_ORDERED',
      lines: [{ ...CHICKEN_LINE, rejected_base: '25.000000', open_base: '0', rejections: [{ quantity_base: '25', reason: 'Stock kaafi hai', by_name: 'Bilal Khan', at: T }] }, OIL_LINE, KETCHUP_REJECTED],
    });
    vi.mocked(api.rejectPurchaseDemandLine).mockResolvedValue(rejected);
    renderPage(MANAGER);
    const table = await screen.findByRole('table', { name: /Lines of DM-000030/ });
    expect(screen.getByRole('button', { name: 'Reject lines' })).toBeDisabled();
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Pick Chicken (boneless)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reject lines' }));
    const dialog = screen.getByRole('dialog', { name: 'Reject Chicken (boneless)?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(within(dialog).getByText('Enter a reason.')).toBeInTheDocument();
    expect(api.rejectPurchaseDemandLine).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Stock kaafi hai');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.rejectPurchaseDemandLine).toHaveBeenCalledWith('dm-30', 'chicken', 'Stock kaafi hai'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('table', { name: /Lines of DM-000030/ })).toHaveTextContent('Rejected “Stock kaafi hai” · Bilal Khan');
  });
});

describe('draftsFor (D-4 prefill)', () => {
  const LAST_TIN = {
    brand_id: 'brand-dalda',
    brand_name: 'Dalda',
    pack_variant_id: 'pack-oil-tin',
    pack_uom_name: 'Tin',
    conversion_factor: '16.000000',
    active: true,
  };

  it("gives a pack-less demand line the item's last brand / pack, whole packs covering the open quantity, and its last rate", () => {
    const line = { ...OIL_LINE, brand: null, pack: null, open_packs: null, quantity: '40.000000', quantity_base: '40.000000', open_base: '40.000000', last_pack: LAST_TIN };
    const [draft] = draftsFor(demand({ lines: [line] }), [line.id], { [line.id]: 'sup-1' }, []);
    expect(draft!.lines[0]).toMatchObject({
      brand_id: 'brand-dalda',
      pack_variant_id: 'pack-oil-tin',
      pack_uom_name: 'Tin',
      ordered_quantity: '3',
      rate: '5400',
      choose_pack: false,
      demand_line_ids: [line.id],
    });
  });

  it('leaves the pack to be chosen when the last pack is inactive or unknown', () => {
    const inactive = { ...OIL_LINE, brand: null, pack: null, open_packs: null, last_pack: { ...LAST_TIN, active: false } };
    const unknown = { ...CHICKEN_LINE, last_pack: null };
    const [draft] = draftsFor(demand({ lines: [unknown, inactive] }), [inactive.id, unknown.id], { [inactive.id]: 'sup-1', [unknown.id]: 'sup-1' }, []);
    for (const entry of draft!.lines) {
      expect(entry).toMatchObject({ pack_variant_id: null, choose_pack: true, ordered_quantity: '' });
      expect(entry).not.toHaveProperty('rate');
    }
  });

  it("does not use the last rate for another pack than the last one", () => {
    const line = { ...OIL_LINE, last_pack: { ...LAST_TIN, pack_variant_id: 'pack-oil-can' } };
    const [draft] = draftsFor(demand({ lines: [line] }), [line.id], { [line.id]: 'sup-1' }, []);
    expect(draft!.lines[0]).toMatchObject({ pack_variant_id: 'pack-oil-tin', ordered_quantity: '4' });
    expect(draft!.lines[0]).not.toHaveProperty('rate');
  });
});
