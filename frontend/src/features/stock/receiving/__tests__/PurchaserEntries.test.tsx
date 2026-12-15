import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as itemsApi from '../../../items/api';
import * as purchaserApi from '../../../purchaser/api';
import { RECEIVABLE, stubObjectUrls } from '../../../purchaser/__tests__/fixtures';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as api from '../api';
import { GoodsReceivingPage } from '../GoodsReceivingPage';
import { BRANDS, ITEMS, PACKS, PO_12, PO_12_DETAIL, PURCHASE_ORDERS, RECEIPT_DIRECT_DETAIL, SUPPLIERS, UOMS } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/uom/api');
vi.mock('../../../purchaser/api', () => ({ getReceivable: vi.fn(), fetchPhoto: vi.fn() }));

const RECEIVER = ['receipt.view', 'supplier.view', 'item.view', 'location.view', 'receipt.create', 'po.view', 'pack_variant.view', 'brand.view', 'uom.view'];

/** PO-000012's lines are pol-rice (pack-rice-bag) and pol-ghee (pack-ghee-tin), the packs of the receivable fixture. */
const RECEIVABLE_12 = { ...RECEIVABLE, purchase_order_id: PO_12.id };

async function openOnPo() {
  renderWithAuth(<GoodsReceivingPage />, { permissions: RECEIVER, route: `/receiving?purchase_order_id=${PO_12.id}` });
  const dialog = await screen.findByRole('dialog', { name: 'Receive goods' });
  await within(dialog).findByRole('listitem', { name: 'PO line 1: Basmati Rice' });
  return dialog;
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  stubObjectUrls();
  vi.mocked(api.listReceiptPage).mockResolvedValue({ rows: [], nextCursor: null, counts: null });
  vi.mocked(api.getReceipt).mockResolvedValue(RECEIPT_DIRECT_DETAIL);
  vi.mocked(api.listSuppliers).mockResolvedValue(SUPPLIERS);
  vi.mocked(api.listPurchaseOrders).mockResolvedValue(PURCHASE_ORDERS);
  vi.mocked(api.getPurchaseOrder).mockResolvedValue(PO_12_DETAIL);
  vi.mocked(api.listPackVariants).mockResolvedValue(PACKS);
  vi.mocked(api.listBrands).mockResolvedValue(BRANDS);
  vi.mocked(api.createReceipt).mockResolvedValue({ ...RECEIPT_DIRECT_DETAIL, purchase_order_id: PO_12.id });
  vi.mocked(uomApi.listUoms).mockResolvedValue(UOMS);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(itemsApi.getItem).mockImplementation(async id => {
    const found = ITEMS.find(entry => entry.id === id);
    if (!found) throw new ApiError(404, 'ITEM_NOT_FOUND', 'Item not found');
    return found;
  });
  vi.mocked(itemsApi.listItems).mockResolvedValue({ items: ITEMS, truncated: false });
  vi.mocked(purchaserApi.getReceivable).mockResolvedValue(RECEIVABLE_12);
  vi.mocked(purchaserApi.fetchPhoto).mockResolvedValue(new Blob([new Uint8Array(4)], { type: 'image/jpeg' }));
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Receive goods: purchaser entries (pur-1-contract 6.4, 13.7; O-1, MINOR-8)', () => {
  it('opens from ?purchase_order_id=, lists the entries with photo thumbnails, every entry unticked', async () => {
    const dialog = await openOnPo();
    const panel = await within(dialog).findByRole('region', { name: 'Purchaser entries' });
    const first = await within(panel).findByTestId('purchaser-entry-pur-a');
    expect(first).toHaveTextContent('PUR-000123');
    expect(first).toHaveTextContent('Back-dated');
    expect(within(first).getByText('Chacha Kiryana')).toHaveClass('italic');
    expect(within(panel).getByTestId('purchaser-entry-pur-b')).toHaveTextContent('No bill');
    expect(within(panel).getByRole('checkbox', { name: 'Goods of PUR-000123 arrived' })).not.toBeChecked();
    expect(within(panel).getByRole('checkbox', { name: 'Goods of PUR-000124 arrived' })).not.toBeChecked();
    expect(await within(first).findByRole('button', { name: 'PUR-000123 bill photo 1' })).toBeInTheDocument();
    expect(within(first).getByRole('button', { name: 'PUR-000123 bill photo 2' })).toBeInTheDocument();
    expect(purchaserApi.getReceivable).toHaveBeenCalledWith(PO_12.id);
    expect(purchaserApi.fetchPhoto).toHaveBeenCalledWith('photo-a1');
    // Nothing ticked: no per-line purchaser hint yet.
    expect(within(dialog).queryByTestId('po-line-purchaser-pol-rice')).not.toBeInTheDocument();
  });

  it('ticking adds the id (with the hint and the difference), unticking removes it; the receipt sends only the ticked ids', async () => {
    const dialog = await openOnPo();
    const panel = await within(dialog).findByRole('region', { name: 'Purchaser entries' });
    const tickA = await within(panel).findByRole('checkbox', { name: 'Goods of PUR-000123 arrived' });
    const tickB = within(panel).getByRole('checkbox', { name: 'Goods of PUR-000124 arrived' });
    await userEvent.click(tickA);
    await userEvent.click(tickB);
    const rice = within(dialog).getByRole('listitem', { name: 'PO line 1: Basmati Rice' });
    expect(within(rice).getByTestId('po-line-purchaser-pol-rice')).toHaveTextContent('Purchaser: 10 @ 450');
    // PUR-2 R-106: the line starts filled from the ticked entry; the Store Keeper types what he counts.
    await userEvent.clear(within(rice).getByLabelText('Received now (packs)'));
    await userEvent.type(within(rice).getByLabelText('Received now (packs)'), '9');
    expect(within(rice).getByTestId('po-line-purchaser-pol-rice')).toHaveTextContent('difference −1');
    await userEvent.click(tickB);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createReceipt).mock.calls[0]![0]).toMatchObject({ purchase_order_id: PO_12.id, purchaser_purchase_ids: ['pur-a'] });
  });

  it('nothing ticked: the receipt is saved without purchaser_purchase_ids (the purchases stay waiting)', async () => {
    const dialog = await openOnPo();
    await within(dialog).findByTestId('purchaser-entry-pur-a');
    const rice = within(dialog).getByRole('listitem', { name: 'PO line 1: Basmati Rice' });
    await userEvent.type(within(rice).getByLabelText('Received now (packs)'), '10');
    await userEvent.type(within(rice).getByLabelText('Rate per pack'), '450');
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createReceipt).mock.calls[0]![0]).not.toHaveProperty('purchaser_purchase_ids');
  });

  it('409 PURCHASE_NOT_RECEIVABLE says so and reads the entries again', async () => {
    vi.mocked(api.createReceipt).mockRejectedValueOnce(new ApiError(409, 'PURCHASE_NOT_RECEIVABLE', 'not receivable'));
    const dialog = await openOnPo();
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Goods of PUR-000123 arrived' }));
    const rice = within(dialog).getByRole('listitem', { name: 'PO line 1: Basmati Rice' });
    // PUR-2 R-106: filled from the ticked entry (10 @ 450).
    expect(within(rice).getByLabelText('Received now (packs)')).toHaveValue('10');
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await within(dialog).findByText(/A ticked purchaser entry can no longer be received/)).toBeInTheDocument();
    await waitFor(() => expect(purchaserApi.getReceivable).toHaveBeenCalledTimes(2));
  });

  describe('PUR-2 R-106: the receipt starts filled from the ticked entries (pur-2-contract 13.3)', () => {
    it('ticking fills the untouched lines of its pack; unticking removes its share; the body sends the filled figures', async () => {
      const dialog = await openOnPo();
      const rice = within(dialog).getByRole('listitem', { name: 'PO line 1: Basmati Rice' });
      const quantity = within(rice).getByLabelText('Received now (packs)');
      const rate = within(rice).getByLabelText('Rate per pack');
      expect(quantity).toHaveValue('');
      const tickA = await within(dialog).findByRole('checkbox', { name: 'Goods of PUR-000123 arrived' });
      await userEvent.click(tickA);
      expect(quantity).toHaveValue('10');
      expect(rate).toHaveValue('450');
      // The ghee line belongs to the other (unticked) entry: untouched.
      const ghee = within(dialog).getByRole('listitem', { name: /PO line 2/ });
      expect(within(ghee).getByLabelText('Received now (packs)')).toHaveValue('');
      await userEvent.click(tickA);
      expect(quantity).toHaveValue('');
      expect(rate).toHaveValue('');
      await userEvent.click(tickA);
      await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
      await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
      expect(vi.mocked(api.createReceipt).mock.calls[0]![0]).toMatchObject({ purchaser_purchase_ids: ['pur-a'] });
      expect(vi.mocked(api.createReceipt).mock.calls[0]![0].lines).toEqual([
        expect.objectContaining({ purchase_order_line_id: 'pol-rice', pack_quantity: '10', rate: '450' }),
      ]);
    });

    it('two parts of one pack: quantity = the sum, rate = round(Σ amount / Σ quantity, 2), the parts shown', async () => {
      const second = {
        ...RECEIVABLE.purchases[1]!,
        id: 'pur-c',
        purchase_number: 'PUR-000125',
        lines: [{ purchase_order_line_id: 'pol-rice', pack_variant_id: 'pack-rice-bag', quantity: '2.000000', rate: '470.00' }],
      };
      vi.mocked(purchaserApi.getReceivable).mockResolvedValue({ ...RECEIVABLE_12, purchases: [RECEIVABLE_12.purchases[0]!, second] });
      const dialog = await openOnPo();
      await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Goods of PUR-000123 arrived' }));
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Goods of PUR-000125 arrived' }));
      const rice = within(dialog).getByRole('listitem', { name: 'PO line 1: Basmati Rice' });
      expect(within(rice).getByLabelText('Received now (packs)')).toHaveValue('12');
      expect(within(rice).getByLabelText('Rate per pack')).toHaveValue('453.33');
      expect(within(rice).getByTestId('po-line-purchaser-pol-rice')).toHaveTextContent('10 @ 450 + 2 @ 470');
      // Unticking one part leaves the other's figures.
      await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Goods of PUR-000123 arrived' }));
      expect(within(rice).getByLabelText('Received now (packs)')).toHaveValue('2');
      expect(within(rice).getByLabelText('Rate per pack')).toHaveValue('470');
    });

    it('a line the Store Keeper typed in is never overwritten by a tick', async () => {
      const dialog = await openOnPo();
      const rice = within(dialog).getByRole('listitem', { name: 'PO line 1: Basmati Rice' });
      await userEvent.type(within(rice).getByLabelText('Received now (packs)'), '8');
      await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Goods of PUR-000123 arrived' }));
      expect(within(rice).getByLabelText('Received now (packs)')).toHaveValue('8');
      // The rate was not typed: it is filled.
      expect(within(rice).getByLabelText('Rate per pack')).toHaveValue('450');
      expect(within(rice).getByTestId('po-line-purchaser-pol-rice')).toHaveTextContent('difference −2');
    });
  });
});
