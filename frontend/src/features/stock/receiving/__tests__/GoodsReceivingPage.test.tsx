import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as api from '../api';
import { GoodsReceivingPage } from '../GoodsReceivingPage';
import { karachiToday } from '../../../../lib/format';
import { IDEMPOTENCY_KEY_PATTERN } from '../idempotency';
import type { GoodsReceipt, GoodsReceiptSummary } from '../types';
import {
  AL_REHMAN,
  BRANDS,
  GHEE,
  GHEE_TIN,
  ITEMS,
  PACKS,
  PO_12,
  PO_12_DETAIL,
  PO_OLD_SUPPLIER,
  PO_9,
  PO_9_DETAIL,
  PURCHASE_ORDERS,
  RECEIPT_DIRECT,
  RECEIPT_DIRECT_DETAIL,
  RECEIPTS,
  RICE,
  RICE_BAG,
  SUPPLIERS,
  UOMS,
} from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/uom/api');

const VIEW_ONLY = ['receipt.view', 'supplier.view', 'item.view', 'location.view'];
const RECEIVER = [...VIEW_ONLY, 'receipt.create', 'po.view', 'pack_variant.view', 'brand.view', 'uom.view'];

const SAVED: GoodsReceipt = { ...RECEIPT_DIRECT_DETAIL, id: 'rcpt-new', lines: [RECEIPT_DIRECT_DETAIL.lines[0]!] };

/** A fake of `GET /api/inventory/receipts` (ADR-0021 batch 2): origin and search "on the server"; counts on the first page. */
function serveReceipts(all: GoodsReceiptSummary[]) {
  vi.mocked(api.listReceiptPage).mockImplementation(async (query = {}) => {
    const term = (query.search ?? '').toLowerCase();
    const rows = all.filter(
      entry =>
        (!query.origin || (query.origin === 'po') === (entry.purchase_order_id !== null)) &&
        (!term || [entry.supplier_name, entry.supplier_bill_no ?? '', entry.po_number ?? ''].some(text => text.toLowerCase().includes(term))),
    );
    const latest = all[0];
    const counts = {
      total: all.length,
      this_month: all.filter(entry => entry.receipt_date.slice(0, 7) === karachiToday().slice(0, 7)).length,
      against_po: all.filter(entry => entry.purchase_order_id !== null).length,
      suppliers: new Set(all.map(entry => entry.supplier_id)).size,
      latest: latest ? { receipt_date: latest.receipt_date, supplier_name: latest.supplier_name } : null,
    };
    return { rows, nextCursor: null, counts: query.summary ? counts : null };
  });
}

function renderPage(options: { permissions?: string[]; route?: string } = {}) {
  return renderWithAuth(<GoodsReceivingPage />, {
    route: options.route ?? '/receiving',
    ...(options.permissions ? { permissions: options.permissions } : {}),
  });
}

async function openForm() {
  await userEvent.click(await screen.findByRole('button', { name: 'Receive goods' }));
  const dialog = screen.getByRole('dialog', { name: 'Receive goods' });
  await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Supplier' })).toBeEnabled());
  return dialog;
}

async function pickItem(scope: HTMLElement, search: string, name: string) {
  const input = within(scope).getByRole('combobox', { name: 'Item' });
  await userEvent.type(input, search);
  await userEvent.click(await within(scope).findByRole('option', { name: new RegExp(name) }));
}

async function fillDirectReceipt(dialog: HTMLElement) {
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Supplier' }), AL_REHMAN.id);
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
  await userEvent.type(within(dialog).getByLabelText('Supplier bill no. (optional)'), ' INV-901 ');
  const line = within(dialog).getByRole('group', { name: 'Line 1' });
  await pickItem(line, 'ghee', 'Ghee');
  await userEvent.type(within(line).getByLabelText('Quantity (packs)'), '2');
  await userEvent.type(within(line).getByLabelText('Rate per pack'), '5400');
}

const directBody = () => ({
  supplier_id: AL_REHMAN.id,
  location_id: 'loc-main',
  receipt_date: karachiToday(),
  supplier_bill_no: 'INV-901',
  lines: [{ item_id: GHEE.id, brand_id: 'brand-dalda', pack_variant_id: GHEE_TIN.id, pack_quantity: '2', rate: '5400' }],
});

describe('Goods Receiving (Phase 2E, ADR-0009 / ADR-0010)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    serveReceipts(RECEIPTS);
    vi.mocked(api.getReceipt).mockResolvedValue(RECEIPT_DIRECT_DETAIL);
    vi.mocked(api.listSuppliers).mockResolvedValue(SUPPLIERS);
    vi.mocked(api.listPurchaseOrders).mockResolvedValue(PURCHASE_ORDERS);
    vi.mocked(api.getPurchaseOrder).mockImplementation(async id => (id === PO_9.id ? PO_9_DETAIL : PO_12_DETAIL));
    vi.mocked(api.listPackVariants).mockResolvedValue(PACKS);
    vi.mocked(api.listBrands).mockResolvedValue(BRANDS);
    vi.mocked(uomApi.listUoms).mockResolvedValue(UOMS);
    vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
    vi.mocked(itemsApi.getItem).mockImplementation(async id => {
      const found = ITEMS.find(entry => entry.id === id);
      if (!found) throw new ApiError(404, 'ITEM_NOT_FOUND', 'Item not found');
      return found;
    });
    vi.mocked(itemsApi.listItems).mockImplementation(async query => {
      const term = (query?.search ?? '').toLowerCase();
      return { items: ITEMS.filter(entry => entry.item_name.toLowerCase().includes(term)), truncated: false };
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('shows the no-access state without receipt.view and requests nothing', () => {
    renderPage({ permissions: ['item.view', 'stock.view', 'location.view'] });
    expect(screen.getByText("You don't have access to Goods Receiving")).toBeInTheDocument();
    expect(api.listReceiptPage).not.toHaveBeenCalled();
  });

  it('lists receipts with tiles; a view-only user has no Receive goods button and no pack lookups', async () => {
    renderPage({ permissions: VIEW_ONLY });
    const table = await screen.findByRole('table', { name: 'Goods receipts' });
    const row = within(table).getByTestId(`receipt-row-${RECEIPT_DIRECT.id}`);
    expect(row).toHaveTextContent('08 Dec 2026');
    expect(row).toHaveTextContent('Al-Rehman Traders');
    expect(row).toHaveTextContent('INV-778');
    expect(row).toHaveTextContent('Direct');
    expect(within(table).getByTestId('receipt-row-rcpt-2')).toHaveTextContent('PO-000010');
    expect(within(table).getByTestId('receipt-row-rcpt-2')).toHaveTextContent('Main Store › Freezer 1');
    const tiles = screen.getByLabelText('Receiving summary');
    expect(tiles).toHaveTextContent('Receipts2');
    expect(tiles).toHaveTextContent('Against a purchase order11 direct receipt');
    expect(tiles).toHaveTextContent('Latest receipt08 Dec 2026Al-Rehman Traders');
    expect(screen.queryByRole('button', { name: 'Receive goods' })).not.toBeInTheDocument();
    expect(api.listPackVariants).not.toHaveBeenCalled();
    expect(screen.getByText('2 receipts')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Receipt type' }), 'po');
    expect(await screen.findByText('1 receipt')).toBeInTheDocument();
    expect(api.listReceiptPage).toHaveBeenLastCalledWith({ origin: 'po', limit: 50, summary: true });
    expect(screen.queryByTestId(`receipt-row-${RECEIPT_DIRECT.id}`)).not.toBeInTheDocument();
  });

  it('opens a read-only receipt with item names, pack labels and base quantities', async () => {
    renderPage({ permissions: RECEIVER });
    await screen.findByRole('table', { name: 'Goods receipts' });
    await userEvent.click(screen.getByRole('button', { name: 'View receipt from Al-Rehman Traders, 08 Dec 2026' }));
    const dialog = screen.getByRole('dialog', { name: 'Receipt · 08 Dec 2026 · Al-Rehman Traders' });
    const lines = await within(dialog).findByRole('table', { name: 'Receipt lines' });
    await waitFor(() => expect(within(lines).getByText('Ghee')).toBeInTheDocument());
    expect(within(lines).getByText('Dalda · Tin of 16 kg')).toBeInTheDocument();
    expect(within(lines).getByText('Guard · Bag of 25 kg')).toBeInTheDocument();
    expect(within(lines).getByText('100 kg')).toBeInTheDocument();
    expect(within(lines).getByText('7,250.5')).toBeInTheDocument();
    expect(within(dialog).getByText('Direct receipt')).toBeInTheDocument();
    expect(within(dialog).getByText(/cannot be edited or deleted/)).toBeInTheDocument();
    expect(api.getReceipt).toHaveBeenCalledWith(RECEIPT_DIRECT.id);
    // No edit or delete anywhere: receipts are create-only.
    expect(within(dialog).queryByRole('button', { name: /edit|delete/i })).not.toBeInTheDocument();
  });

  it('ADR-0021: a receipt answered with names shows them without reading items or packs one by one', async () => {
    vi.mocked(api.getReceipt).mockResolvedValue({
      ...RECEIPT_DIRECT_DETAIL,
      supplier_name: RECEIPT_DIRECT.supplier_name,
      lines: RECEIPT_DIRECT_DETAIL.lines.map((line, index) => ({
        ...line,
        item_code: `IT-${index}`,
        item_name: index === 0 ? 'Ghee (answer)' : 'Rice (answer)',
        base_uom: 'KG',
        brand_name: index === 0 ? 'Dalda' : 'Guard',
        pack_uom_name: index === 0 ? 'Tin' : 'Bag',
      })),
    });
    renderPage({ permissions: RECEIVER });
    await screen.findByRole('table', { name: 'Goods receipts' });
    await userEvent.click(screen.getByRole('button', { name: 'View receipt from Al-Rehman Traders, 08 Dec 2026' }));
    const lines = await within(screen.getByRole('dialog')).findByRole('table', { name: 'Receipt lines' });
    expect(within(lines).getByText('Ghee (answer)')).toBeInTheDocument();
    expect(within(lines).getByText('Dalda · Tin of 16 kg')).toBeInTheDocument();
    expect(itemsApi.getItem).not.toHaveBeenCalled();
    expect(api.listPackVariants).not.toHaveBeenCalled();
  });

  it('saves a direct receipt with an Idempotency-Key and the exact contract body', async () => {
    vi.mocked(api.createReceipt).mockResolvedValue(SAVED);
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    // Only active suppliers are offered.
    const supplierOptions = within(within(dialog).getByRole('combobox', { name: 'Supplier' })).getAllByRole('option');
    expect(supplierOptions.map(option => option.textContent)).toEqual(['Choose a supplier', 'Al-Rehman Traders', 'Karachi Meat Co']);
    await fillDirectReceipt(dialog);
    const line = within(dialog).getByRole('group', { name: 'Line 1' });
    // Ghee has one active pack variant, so it is preset; the base quantity is previewed.
    expect(within(line).getByRole('combobox', { name: 'Pack' })).toHaveValue(GHEE_TIN.id);
    expect(within(line).getByText('= 32 kg in stock')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    const [body, key] = vi.mocked(api.createReceipt).mock.calls[0]!;
    expect(body).toEqual(directBody());
    expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(await screen.findByText('Goods received')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Receive goods' })).not.toBeInTheDocument();
    // E (ADR-0021): the saved receipt is the first row and counted; the list is not read again.
    expect(api.listReceiptPage).toHaveBeenCalledTimes(1);
    const rows = within(screen.getByRole('table', { name: 'Goods receipts' })).getAllByTestId(/^receipt-row-/);
    expect(rows[0]).toHaveAttribute('data-testid', 'receipt-row-rcpt-new');
    expect(screen.getByLabelText('Receiving summary')).toHaveTextContent('Receipts3');
  });

  it('re-sends the same key and body when the user retries after a lost answer; a new form gets a new key', async () => {
    vi.mocked(api.createReceipt)
      .mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'unreachable'))
      .mockResolvedValueOnce(SAVED)
      .mockResolvedValueOnce(SAVED);
    renderPage({ permissions: RECEIVER });
    let dialog = await openForm();
    await fillDirectReceipt(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await within(dialog).findByText(/Pressing Save again is safe/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await screen.findByText('Goods received');

    const [first, second] = vi.mocked(api.createReceipt).mock.calls;
    expect(second![1]).toBe(first![1]);
    expect(second![0]).toEqual(first![0]);

    dialog = await openForm();
    await fillDirectReceipt(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(3));
    expect(vi.mocked(api.createReceipt).mock.calls[2]![1]).not.toBe(first![1]);
  });

  it('checks required fields before sending anything', async () => {
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(within(dialog).getByText('Choose a supplier.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose the location receiving the goods.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose an item.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose a pack.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter the quantity received.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter the rate from the bill.')).toBeInTheDocument();
    expect(api.createReceipt).not.toHaveBeenCalled();
  });

  it('refuses a future receipt date on the client (Asia/Karachi), as the server does', async () => {
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await fillDirectReceipt(dialog);
    fireEvent.change(within(dialog).getByLabelText('Receipt date'), { target: { value: '2999-01-01' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(within(dialog).getByText('The receipt date cannot be in the future.')).toBeInTheDocument();
    expect(api.createReceipt).not.toHaveBeenCalled();
  });

  it('maps server rules to the right field: inactive item on a line, opening date, retry-key conflict', async () => {
    vi.mocked(api.createReceipt)
      .mockRejectedValueOnce(new ApiError(409, 'ITEM_INACTIVE', 'lines[0]: item is inactive'))
      .mockRejectedValueOnce(
        new ApiError(409, 'RECEIPT_BEFORE_OPENING', `receipt_date is before the opening stock date (2026-12-07) for item ${GHEE.id}`),
      )
      .mockRejectedValueOnce(new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different receipt'));
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await fillDirectReceipt(dialog);
    const save = within(dialog).getByRole('button', { name: 'Save receipt' });

    await userEvent.click(save);
    const line = within(dialog).getByRole('group', { name: 'Line 1' });
    expect(await within(line).findByText('This item is inactive and cannot be used for new records. (409 · ITEM_INACTIVE)')).toBeInTheDocument();

    await userEvent.click(save);
    expect(
      await within(dialog).findByText(
        'Ghee has opening stock at Main Store dated 07 Dec 2026; the receipt cannot be dated before it. (409 · RECEIPT_BEFORE_OPENING)',
      ),
    ).toBeInTheDocument();

    await userEvent.click(save);
    expect(await within(dialog).findByText(/This form already saved a receipt with different details/)).toBeInTheDocument();
  });

  it.each([
    ['SUPPLIER_INACTIVE', 'Goods cannot be received from an inactive supplier', 'This supplier is inactive and cannot be used for new records. (409 · SUPPLIER_INACTIVE)'],
    ['LOCATION_INACTIVE', 'Stock cannot be received into an inactive location', 'This location is inactive and cannot be used for new records. (409 · LOCATION_INACTIVE)'],
    ['BRAND_INACTIVE', 'lines[0]: brand is inactive', 'This brand is inactive and cannot be used for new records. (409 · BRAND_INACTIVE)'],
  ])('ADR-0016 D-02: maps 409 %s to a clear message', async (code, message, text) => {
    vi.mocked(api.createReceipt).mockRejectedValue(new ApiError(409, code, message));
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await fillDirectReceipt(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await within(dialog).findByText(text)).toBeInTheDocument();
  });

  it('receives against an open purchase order: PO supplier, PO lines only, partial and excess shown', async () => {
    vi.mocked(api.createReceipt).mockResolvedValue({ ...SAVED, purchase_order_id: PO_12.id });
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Against a purchase order' }));
    const poSelect = within(dialog).getByRole('combobox', { name: 'Purchase order' });
    await waitFor(() => expect(within(poSelect).getAllByRole('option')).toHaveLength(3));
    // Only Issued and Partially received orders can take goods (409 PO_NOT_OPEN otherwise).
    expect(within(poSelect).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Choose a purchase order',
      'PO-000012 · Al-Rehman Traders · 05 Dec 2026 · Issued',
      'PO-000010 · Karachi Meat Co · 18 Nov 2026 · Partially received',
    ]);
    await userEvent.selectOptions(poSelect, PO_12.id);

    const rice = await within(dialog).findByRole('listitem', { name: 'PO line 1: Basmati Rice' });
    expect(within(dialog).getByRole('combobox', { name: 'Supplier' })).toHaveValue(AL_REHMAN.id);
    expect(within(dialog).getByRole('combobox', { name: 'Supplier' })).toBeDisabled();
    expect(within(rice).getByText('Guard · Bag of 25 kg')).toBeInTheDocument();
    expect(within(rice).getByText(/PO estimate 7,200/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: 'Item' })).not.toBeInTheDocument();

    await userEvent.type(within(rice).getByLabelText('Received now (packs)'), '12');
    expect(within(rice).getByText('Excess 2')).toBeInTheDocument();
    await userEvent.type(within(rice).getByLabelText('Rate per pack'), '7150');
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createReceipt).mock.calls[0]![0]).toEqual({
      supplier_id: AL_REHMAN.id,
      location_id: 'loc-main',
      receipt_date: karachiToday(),
      purchase_order_id: PO_12.id,
      // The ghee line was left empty: a partial receipt sends only what came.
      lines: [
        {
          item_id: RICE.id,
          brand_id: 'brand-guard',
          pack_variant_id: RICE_BAG.id,
          pack_quantity: '12',
          rate: '7150',
          purchase_order_line_id: 'pol-rice',
        },
      ],
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Receive goods' })).not.toBeInTheDocument());
    expect(await screen.findByText('Goods received')).toBeInTheDocument();
  });

  it('shows an open order of an inactive supplier disabled and labelled, so it cannot be chosen (ADR-0016 D-02)', async () => {
    vi.mocked(api.listPurchaseOrders).mockResolvedValue([...PURCHASE_ORDERS, PO_OLD_SUPPLIER]);
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Against a purchase order' }));
    const poSelect = within(dialog).getByRole('combobox', { name: 'Purchase order' });
    await waitFor(() => expect(within(poSelect).getAllByRole('option')).toHaveLength(4));
    const blocked = within(poSelect).getByRole('option', {
      name: 'PO-000011 · Old Supplier · 01 Dec 2026 · Issued (supplier inactive)',
    });
    expect(blocked).toBeDisabled();
    expect(within(poSelect).getByRole('option', { name: /PO-000012/ })).toBeEnabled();
    expect(within(dialog).getByText(/An order of an inactive supplier cannot be received\./)).toBeInTheDocument();
  });

  it('needs at least one PO line with a quantity, and a rate wherever a quantity is entered', async () => {
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Against a purchase order' }));
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Purchase order' })).toBeEnabled());
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Purchase order' }), PO_12.id);
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
    await within(dialog).findByRole('listitem', { name: 'PO line 2: Ghee' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(within(dialog).getByText('Enter the quantity received for at least one line.')).toBeInTheDocument();

    const ghee = within(dialog).getByRole('listitem', { name: 'PO line 2: Ghee' });
    await userEvent.type(within(ghee).getByLabelText('Received now (packs)'), '4');
    expect(within(ghee).getByText('Complete')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(within(ghee).getByText('Enter the rate from the bill.')).toBeInTheDocument();
    expect(api.createReceipt).not.toHaveBeenCalled();
  });

  it('opens the form on a purchase order from /receiving?po=<id>, and says so when that order is no longer open', async () => {
    const first = renderPage({ permissions: RECEIVER, route: `/receiving?po=${PO_12.id}` });
    const dialog = await screen.findByRole('dialog', { name: 'Receive goods' });
    expect(within(dialog).getByRole('radio', { name: 'Against a purchase order' })).toBeChecked();
    await within(dialog).findByRole('listitem', { name: 'PO line 1: Basmati Rice' });
    expect(within(dialog).getByRole('combobox', { name: 'Purchase order' })).toHaveValue(PO_12.id);
    expect(api.getPurchaseOrder).toHaveBeenCalledWith(PO_12.id);
    // Closing the form drops ?po= so a refresh does not reopen it.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Receive goods' })).not.toBeInTheDocument();
    expect(first.router.state.location.search).toBe('');
    first.unmount();

    renderPage({ permissions: RECEIVER, route: `/receiving?po=${PO_9.id}` });
    const second = await screen.findByRole('dialog', { name: 'Receive goods' });
    expect(await within(second).findByText(/PO-000009 is received and takes no more receipts/)).toBeInTheDocument();
  });

  it('without receipt.create, /receiving?po=<id> does not open the form and says why', async () => {
    renderPage({ permissions: VIEW_ONLY, route: `/receiving?po=${PO_12.id}` });
    await screen.findByRole('table', { name: 'Goods receipts' });
    expect(screen.queryByRole('dialog', { name: 'Receive goods' })).not.toBeInTheDocument();
    expect(screen.getByText(/Receiving goods needs the “Receive goods” permission/)).toBeInTheDocument();
  });

  it('without pack_variant.view a direct receipt explains that packs cannot be chosen', async () => {
    renderPage({ permissions: [...VIEW_ONLY, 'receipt.create', 'po.view'] });
    const dialog = await openForm();
    expect(within(dialog).getByText(/Choosing a pack needs permission to view pack variants/)).toBeInTheDocument();
    expect(api.listPackVariants).not.toHaveBeenCalled();
  });

  it('adds and removes lines (at most 100 per receipt)', async () => {
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add line' }));
    expect(within(dialog).getByRole('group', { name: 'Line 2' })).toBeInTheDocument();
    const line2 = within(dialog).getByRole('group', { name: 'Line 2' });
    await pickItem(line2, 'rice', 'Basmati Rice');
    // Two active rice packs (the inactive one is not offered): the user chooses.
    const packOptions = within(within(line2).getByRole('combobox', { name: 'Pack' })).getAllByRole('option');
    expect(packOptions.map(option => option.textContent)).toEqual(['Choose a pack', 'Guard · Bag of 25 kg', 'Guard · Bag of 10 kg']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove line 2' }));
    expect(within(dialog).queryByRole('group', { name: 'Line 2' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Remove line 1' })).not.toBeInTheDocument();
  });

  it('offers only packs whose brand and pack unit are active (ADR-0016 D-02)', async () => {
    const oldBrand = { id: 'brand-old', name: 'Old Brand', active: false };
    const oldTin = { ...UOMS[0]!, id: 'uom-old-tin', name: 'Old Tin', active: false };
    vi.mocked(api.listBrands).mockResolvedValue([...BRANDS, oldBrand]);
    vi.mocked(uomApi.listUoms).mockResolvedValue([...UOMS, oldTin]);
    vi.mocked(api.listPackVariants).mockResolvedValue([
      ...PACKS,
      { ...RICE_BAG, id: 'pack-rice-old-brand', brand_id: oldBrand.id, conversion_factor: '5.000000' },
      { ...RICE_BAG, id: 'pack-rice-old-tin', pack_uom_id: oldTin.id, conversion_factor: '20.000000' },
    ]);
    renderPage({ permissions: RECEIVER });
    const dialog = await openForm();
    const line = within(dialog).getByRole('group', { name: 'Line 1' });
    await pickItem(line, 'rice', 'Basmati Rice');
    const packOptions = within(within(line).getByRole('combobox', { name: 'Pack' })).getAllByRole('option');
    expect(packOptions.map(option => option.textContent)).toEqual(['Choose a pack', 'Guard · Bag of 25 kg', 'Guard · Bag of 10 kg']);
  });
});
