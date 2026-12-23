import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import { defaultPermissions } from '../../../../test/permissions';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../../stock/api';
import { LOCATIONS } from '../../../stock/__tests__/fixtures';
import * as receivingApi from '../../../stock/receiving/api';
import { GoodsReceivingPage } from '../../../stock/receiving/GoodsReceivingPage';
import * as rf from '../../../stock/receiving/__tests__/fixtures';
import * as purchasingApi from '../../api';
import { BRANDS, CHICKEN_KG, GHEE_DALDA_TIN, PACKS, RICE, RICE_GUARD_BAG, SUPPLIERS, UOMS } from '../../__tests__/fixtures';
import { PurchaseOrderFormDialog, type PurchaseOrderDraft } from '../../purchase-orders/PurchaseOrderFormDialog';
import type { CatalogState } from '../../lookups';
import { RateComparisonView, type RateTarget } from '../../purchases/RateComparisonView';
import type { RateComparisonResult } from '../../types';
import * as api from '../api';
import { agreedRateNote } from '../agreed-rate';

/* Mahir 4.4 Part B (contract 5, D-6, D-7, D-8): the agreed rate in PO, receiving and the rate comparison. */
vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/uom/api');
vi.mock('../../../stock/receiving/api');
vi.mock('../../../stock/api');

const VIEW = 'supplier.price.view';

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
});

afterEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe('agreedRateNote (contract 5 text and Z)', () => {
  it('receiving: the three sentences with Z from the exact line amount', () => {
    expect(agreedRateNote({ agreed: '860', typed: '900', quantity: '40', unit: 'kg', where: 'bill' })).toBe(
      'Rate alag hai. Tay rate 860 hai, bill mein 900. 40 kg par Rs 1,600 zyada.',
    );
    expect(agreedRateNote({ agreed: '5900.000000', typed: '5800', quantity: '2.5', unit: 'bag', where: 'bill' })).toBe(
      'Rate alag hai. Tay rate 5,900 hai, bill mein 5,800. 2.5 bag par Rs 250 kam.',
    );
    // Exact to the paisa: 3 × (100.335 − 100.33) = 0.015 → Rs 0.02 (half away from zero).
    expect(agreedRateNote({ agreed: '100.33', typed: '100.335', quantity: '3', unit: 'kg', where: 'bill' })).toBe(
      'Rate alag hai. Tay rate 100.33 hai, bill mein 100.34. 3 kg par Rs 0.02 zyada.',
    );
  });

  it('PO: "yahan Y"; without a quantity only the first two sentences; the same or an unreadable rate shows nothing', () => {
    expect(agreedRateNote({ agreed: '860', typed: '880', quantity: '10', unit: 'kg', where: 'po' })).toBe('Rate alag hai. Tay rate 860 hai, yahan 880. 10 kg par Rs 200 zyada.');
    expect(agreedRateNote({ agreed: '860', typed: '880', quantity: '', unit: 'kg', where: 'po' })).toBe('Rate alag hai. Tay rate 860 hai, yahan 880.');
    expect(agreedRateNote({ agreed: '860.000000', typed: '860.00', quantity: '4', unit: 'kg', where: 'bill' })).toBeNull();
    expect(agreedRateNote({ agreed: '860', typed: '', quantity: '4', unit: 'kg', where: 'bill' })).toBeNull();
    expect(agreedRateNote({ agreed: '860', typed: 'abc', quantity: '4', unit: 'kg', where: 'bill' })).toBeNull();
  });
});

function catalog(): CatalogState {
  return {
    status: 'live',
    data: {
      packs: PACKS,
      packsById: new Map(PACKS.map(pack => [pack.id, pack])),
      brandsById: new Map(BRANDS.map(brand => [brand.id, brand])),
      uomsById: new Map(UOMS.map(uom => [uom.id, uom])),
    },
  };
}

const DRAFT: PurchaseOrderDraft = {
  supplier_id: 'sup-alrehman',
  lines: [
    { item_id: 'item-rice', item_name: 'Basmati Rice', item_code: 'ITM-000004', brand_id: 'brand-guard', pack_variant_id: RICE_GUARD_BAG.id, pack_label: 'Guard · BAG of 25 kg', pack_uom_name: 'BAG', ordered_quantity: '10' },
    // The last rate of the reorder list is kept.
    { item_id: 'item-ghee', item_name: 'Ghee', item_code: 'ITM-000002', brand_id: 'brand-dalda', pack_variant_id: GHEE_DALDA_TIN.id, pack_label: 'Dalda · TIN of 16 kg', pack_uom_name: 'TIN', ordered_quantity: '2', rate: '5400' },
    { item_id: 'item-chicken', item_name: 'Chicken', item_code: 'ITM-000007', brand_id: 'brand-generic', pack_variant_id: CHICKEN_KG.id, pack_label: 'KG', pack_uom_name: 'KG', ordered_quantity: '5' },
  ],
};

function renderPo(permissions: string[]) {
  return renderWithAuth(
    <PurchaseOrderFormDialog draft={DRAFT} suppliers={{ status: 'live', data: SUPPLIERS }} onRetrySuppliers={vi.fn()} catalog={catalog()} onRetryCatalog={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} />,
    { permissions },
  );
}

describe('PO dialog: agreed rate prefill and note', () => {
  it('fills only the empty rate fields, keeps the last rate of the draft, shows the note and saves unchanged', async () => {
    vi.mocked(api.getInForceRates).mockResolvedValue({
      date: '2026-12-21',
      rates: [
        { pack_variant_id: RICE_GUARD_BAG.id, rate: '7600.000000', start_date: '2026-12-01' },
        { pack_variant_id: GHEE_DALDA_TIN.id, rate: '5300.000000', start_date: '2026-12-01' },
      ],
    });
    vi.mocked(purchasingApi.createPurchaseOrder).mockImplementation(async () => ({}) as never);
    renderPo(defaultPermissions('MANAGER'));
    const dialog = screen.getByRole('dialog', { name: 'New purchase order' });
    await waitFor(() => expect(within(dialog).getByRole('textbox', { name: 'Rate of Basmati Rice (optional)' })).toHaveValue('7600'));
    expect(api.getInForceRates).toHaveBeenCalledTimes(1);
    expect(api.getInForceRates).toHaveBeenCalledWith('sup-alrehman', [CHICKEN_KG.id, GHEE_DALDA_TIN.id, RICE_GUARD_BAG.id]);
    // Typed earlier (the draft's last rate): never overwritten; it differs, so the note says so.
    expect(within(dialog).getByRole('textbox', { name: 'Rate of Ghee (optional)' })).toHaveValue('5400');
    expect(within(dialog).getByRole('note', { name: 'Tay rate' })).toHaveTextContent('Rate alag hai. Tay rate 5,300 hai, yahan 5,400. 2 TIN par Rs 200 zyada.');
    // No agreed rate: the field stays empty.
    expect(within(dialog).getByRole('textbox', { name: 'Rate of Chicken (optional)' })).toHaveValue('');

    // A field emptied by the user stays empty.
    await userEvent.clear(within(dialog).getByRole('textbox', { name: 'Rate of Basmati Rice (optional)' }));
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(within(dialog).getByRole('textbox', { name: 'Rate of Basmati Rice (optional)' })).toHaveValue('');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    await waitFor(() => expect(purchasingApi.createPurchaseOrder).toHaveBeenCalledTimes(1));
    const body = vi.mocked(purchasingApi.createPurchaseOrder).mock.calls[0]![0];
    expect(body.lines.map(line => line.rate)).toEqual([undefined, '5400', undefined]);
  });

  it('without supplier.price.view: no in-force call, no prefill, no note', async () => {
    const permissions = defaultPermissions('MANAGER').filter(code => !code.startsWith('supplier.price.'));
    renderPo(permissions);
    const dialog = screen.getByRole('dialog', { name: 'New purchase order' });
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(api.getInForceRates).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('textbox', { name: 'Rate of Basmati Rice (optional)' })).toHaveValue('');
    expect(within(dialog).getByRole('textbox', { name: 'Rate of Ghee (optional)' })).toHaveValue('5400');
    expect(within(dialog).queryByRole('note', { name: 'Tay rate' })).not.toBeInTheDocument();
  });
});

const RECEIVER = ['receipt.view', 'supplier.view', 'item.view', 'location.view', 'receipt.create', 'pack_variant.view', 'brand.view', 'uom.view', 'po.view'];

function mockReceiving() {
  vi.mocked(receivingApi.listReceiptPage).mockResolvedValue({ rows: rf.RECEIPTS, nextCursor: null, counts: null });
  vi.mocked(receivingApi.listSuppliers).mockResolvedValue(rf.SUPPLIERS);
  vi.mocked(receivingApi.listPurchaseOrders).mockResolvedValue(rf.PURCHASE_ORDERS);
  vi.mocked(receivingApi.getPurchaseOrder).mockResolvedValue(rf.PO_12_DETAIL);
  vi.mocked(receivingApi.listPackVariants).mockResolvedValue(rf.PACKS);
  vi.mocked(receivingApi.listBrands).mockResolvedValue(rf.BRANDS);
  vi.mocked(uomApi.listUoms).mockResolvedValue(rf.UOMS);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(itemsApi.getItem).mockImplementation(async id => rf.ITEMS.find(entry => entry.id === id)!);
  vi.mocked(itemsApi.listItems).mockImplementation(async query => {
    const term = (query?.search ?? '').toLowerCase();
    return { items: rf.ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
  });
  vi.mocked(receivingApi.createReceipt).mockResolvedValue({ ...rf.RECEIPT_DIRECT_DETAIL, id: 'rcpt-new' });
  vi.mocked(api.getInForceRates).mockResolvedValue({ date: '2026-12-21', rates: [{ pack_variant_id: rf.GHEE_TIN.id, rate: '5300.000000', start_date: '2026-12-01' }] });
}

async function openDirectGhee(permissions: string[]) {
  renderWithAuth(<GoodsReceivingPage />, { route: '/receiving', permissions });
  await userEvent.click(await screen.findByRole('button', { name: 'Receive goods' }));
  const dialog = screen.getByRole('dialog', { name: 'Receive goods' });
  await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Supplier' })).toBeEnabled());
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Supplier' }), rf.AL_REHMAN.id);
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
  const line = within(dialog).getByRole('group', { name: 'Line 1' });
  await userEvent.type(within(line).getByRole('combobox', { name: 'Item' }), 'ghee');
  await userEvent.click(await within(line).findByRole('option', { name: /Ghee/ }));
  return { dialog, line };
}

describe('Receive goods dialog: agreed rate prefill and note', () => {
  beforeEach(mockReceiving);

  it('direct: the empty rate gets the agreed rate; a different bill rate shows the note and the receipt still saves', async () => {
    const { dialog, line } = await openDirectGhee([...RECEIVER, VIEW]);
    await waitFor(() => expect(within(line).getByLabelText('Rate per pack')).toHaveValue('5300'));
    expect(api.getInForceRates).toHaveBeenCalledWith(rf.AL_REHMAN.id, [rf.GHEE_TIN.id]);
    await userEvent.type(within(line).getByLabelText('Quantity (packs)'), '4');
    await userEvent.clear(within(line).getByLabelText('Rate per pack'));
    await userEvent.type(within(line).getByLabelText('Rate per pack'), '5450');
    expect(within(line).getByRole('note', { name: 'Tay rate' })).toHaveTextContent('Rate alag hai. Tay rate 5,300 hai, bill mein 5,450. 4 Tin par Rs 600 zyada.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(receivingApi.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(receivingApi.createReceipt).mock.calls[0]![0].lines[0]).toMatchObject({ pack_variant_id: rf.GHEE_TIN.id, pack_quantity: '4', rate: '5450' });
  });

  it('direct: a rate typed before the answer is not overwritten', async () => {
    let answer: (value: Awaited<ReturnType<typeof api.getInForceRates>>) => void = () => undefined;
    vi.mocked(api.getInForceRates).mockReturnValue(new Promise(resolve => (answer = resolve)));
    const { line } = await openDirectGhee([...RECEIVER, VIEW]);
    await userEvent.type(within(line).getByLabelText('Rate per pack'), '5000');
    await waitFor(() => expect(api.getInForceRates).toHaveBeenCalled());
    answer({ date: '2026-12-21', rates: [{ pack_variant_id: rf.GHEE_TIN.id, rate: '5300.000000', start_date: '2026-12-01' }] });
    expect(await within(line).findByRole('note', { name: 'Tay rate' })).toHaveTextContent('Tay rate 5,300 hai, bill mein 5,000.');
    expect(within(line).getByLabelText('Rate per pack')).toHaveValue('5000');
  });

  it('against a PO: the rate is filled but an untouched line still needs no quantity', async () => {
    renderWithAuth(<GoodsReceivingPage />, { route: '/receiving', permissions: [...RECEIVER, VIEW] });
    await userEvent.click(await screen.findByRole('button', { name: 'Receive goods' }));
    const dialog = screen.getByRole('dialog', { name: 'Receive goods' });
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Against a purchase order' }));
    const poSelect = within(dialog).getByRole('combobox', { name: 'Purchase order' });
    await waitFor(() => expect(within(poSelect).getAllByRole('option').length).toBeGreaterThan(1));
    await userEvent.selectOptions(poSelect, rf.PO_12.id);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
    const ghee = await within(dialog).findByRole('listitem', { name: 'PO line 2: Ghee' });
    await waitFor(() => expect(within(ghee).getByLabelText('Rate per pack')).toHaveValue('5300'));
    const rice = within(dialog).getByRole('listitem', { name: 'PO line 1: Basmati Rice' });
    expect(within(rice).getByLabelText('Rate per pack')).toHaveValue('');
    await userEvent.type(within(rice).getByLabelText('Received now (packs)'), '2');
    await userEvent.type(within(rice).getByLabelText('Rate per pack'), '7200');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(receivingApi.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(receivingApi.createReceipt).mock.calls[0]![0].lines).toHaveLength(1);
  });

  it('without supplier.price.view: no in-force call and the dialog is as before', async () => {
    const { line } = await openDirectGhee(RECEIVER);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(api.getInForceRates).not.toHaveBeenCalled();
    expect(within(line).getByLabelText('Rate per pack')).toHaveValue('');
    expect(within(line).queryByRole('note', { name: 'Tay rate' })).not.toBeInTheDocument();
  });
});

const COMPARISON: RateComparisonResult = {
  item_id: 'item-rice',
  brand_id: 'brand-guard',
  pack_variant_id: RICE_GUARD_BAG.id,
  records_considered: 3,
  current_rate: '7800.000000',
  previous_rate: '7500.000000',
  average_rate_last_3: '7650.000000',
  current_rate_per_base_uom: '312.000000',
  percentage_change: '4.000000',
  supplier_breakdown: [
    { supplier_id: 'sup-madina', supplier_name: 'Madina Chicken', purchase_count: 3, latest_rate: '845.000000', average_rate: '855.000000', min_rate: '840.000000', max_rate: '870.000000', last_purchase_date: '2026-12-09', agreed_rate: null },
    { supplier_id: 'sup-karachi', supplier_name: 'Karachi Poultry', purchase_count: 9, latest_rate: '900.000000', average_rate: '872.000000', min_rate: '850.000000', max_rate: '900.000000', last_purchase_date: '2026-12-18', agreed_rate: '860.000000' },
    { supplier_id: 'sup-new', supplier_name: 'New Farm', purchase_count: 0, latest_rate: null, average_rate: null, min_rate: null, max_rate: null, last_purchase_date: null, agreed_rate: '880.000000' },
  ],
};

function renderComparison(permissions: string[]) {
  const target: RateTarget = { item: RICE, brandId: 'brand-guard', packId: RICE_GUARD_BAG.id };
  return renderWithAuth(<RateComparisonView isWide catalog={catalog()} target={target} onTargetChange={vi.fn()} />, { permissions });
}

describe('Rate comparison (picture Comparison)', () => {
  it('with the code: Tay rate column, min / max / count / last purchase, "Sab se sasta" on the first row with a last rate; dates and CSV', async () => {
    vi.mocked(purchasingApi.getRateComparison).mockResolvedValue(COMPARISON);
    vi.mocked(purchasingApi.downloadRateComparisonCsv).mockResolvedValue({ blob: new Blob(['x']), filename: 'rate.csv' });
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    renderComparison(['purchase.view', 'supplier.view', 'item.view', VIEW]);
    const table = await screen.findByRole('table', { name: 'Rates by supplier' });
    for (const name of ['Supplier', 'Tay rate', 'Aakhri rate', 'Kam se kam', 'Zyada se zyada', 'Average', 'Kitni dafa', 'Aakhri khareed']) {
      expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    }
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Madina ChickenSab se sasta–845840870855309 Dec');
    expect(rows[1]).toHaveTextContent('Karachi Poultry860900850900872918 Dec');
    expect(rows[1]).not.toHaveTextContent('Sab se sasta');
    expect(rows[2]).toHaveTextContent('New Farm880––––0–');
    expect(screen.getAllByText('Sab se sasta')).toHaveLength(1);

    await userEvent.type(screen.getByLabelText('Kab se'), '2026-11-01');
    await userEvent.type(screen.getByLabelText('Kab tak'), '2026-12-20');
    await waitFor(() =>
      expect(purchasingApi.getRateComparison).toHaveBeenLastCalledWith({ item_id: 'item-rice', brand_id: 'brand-guard', pack_variant_id: RICE_GUARD_BAG.id, date_from: '2026-11-01', date_to: '2026-12-20' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'CSV (Excel)' }));
    expect(purchasingApi.downloadRateComparisonCsv).toHaveBeenCalledWith({ item_id: 'item-rice', brand_id: 'brand-guard', pack_variant_id: RICE_GUARD_BAG.id, date_from: '2026-11-01', date_to: '2026-12-20' });
  });

  it('without the code: no Tay rate column; a reversed date range is not sent', async () => {
    const { agreed_rate: _ignored, ...plain } = COMPARISON.supplier_breakdown[0]!;
    void _ignored;
    vi.mocked(purchasingApi.getRateComparison).mockResolvedValue({ ...COMPARISON, supplier_breakdown: [plain] });
    renderComparison(['purchase.view', 'supplier.view', 'item.view']);
    const table = await screen.findByRole('table', { name: 'Rates by supplier' });
    expect(within(table).queryByRole('columnheader', { name: 'Tay rate' })).not.toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Aakhri rate' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Kab se'), '2026-12-20');
    await userEvent.type(screen.getByLabelText('Kab tak'), '2026-11-01');
    expect(await screen.findByText(/“Kab se” “Kab tak” se pehle honi chahiye/)).toBeInTheDocument();
    // The first date alone was a valid filter; the reversed pair is never sent.
    expect(purchasingApi.getRateComparison).toHaveBeenCalledTimes(2);
    expect(purchasingApi.getRateComparison).not.toHaveBeenCalledWith(expect.objectContaining({ date_to: '2026-11-01' }));
  });
});
