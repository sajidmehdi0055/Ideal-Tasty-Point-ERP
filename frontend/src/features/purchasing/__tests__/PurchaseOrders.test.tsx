import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { stubMatchMedia } from '../../../test/media';
import * as itemsApi from '../../items/api';
import * as api from '../api';
import * as repeatApi from '../repeating-orders/api';
import { PurchaseOrderDetailPage } from '../purchase-orders/PurchaseOrderDetailPage';
import { PurchaseOrdersPage } from '../purchase-orders/PurchaseOrdersPage';
import { AL_REHMAN, GHEE_DALDA_TIN, NOW, RICE_GUARD_BAG, SUMMARIES, mockMasters, order, renderAt, userWith } from './fixtures';

vi.mock('../api');
vi.mock('../../items/api');
vi.mock('../../catalog-settings/uom/api');
// Mahir 4.4 Part C: the open-draft banner of the list page.
vi.mock('../repeating-orders/api');
beforeEach(() => {
  vi.mocked(repeatApi.getOpenDraftCount).mockResolvedValue({ today: '2026-12-09', open: 0 });
});

const VIEW = ['po.view', 'supplier.view', 'item.view'];
const CATALOG = ['pack_variant.view', 'brand.view', 'uom.view'];
const MANAGE = [...VIEW, ...CATALOG, 'po.manage'];

function renderDetail(permissions: string[] = MANAGE) {
  return renderAt(<PurchaseOrderDetailPage now={NOW} />, {
    path: '/purchase-orders/po-3',
    pattern: '/purchase-orders/:id',
    user: userWith(permissions),
  });
}

describe('Purchase Orders list (Phase 2D)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    mockMasters();
    vi.mocked(api.listPurchaseOrderPage).mockImplementation(async query => {
      const term = query?.search?.toLowerCase();
      const rows = SUMMARIES.filter(
        summary =>
          (!query?.status || summary.status === query.status) &&
          (!term || summary.po_number.toLowerCase().includes(term) || summary.supplier_name.toLowerCase().includes(term)),
      );
      const counts = { ISSUED: 1, PARTIALLY_RECEIVED: 1, RECEIVED: 0, CLOSED: 0, CANCELLED: 1 };
      return { rows, nextCursor: null, counts: query?.summary ? counts : null };
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows the no-access state without po.view', () => {
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(['supplier.view', 'item.view']) });
    expect(screen.getByText("You don't have access to Purchase Orders")).toBeInTheDocument();
    expect(api.listPurchaseOrderPage).not.toHaveBeenCalled();
  });

  it('Mahir 4.4 Part C: shows today\'s open drafts with a link to Repeating orders, nothing when none', async () => {
    vi.mocked(repeatApi.getOpenDraftCount).mockResolvedValueOnce({ today: '2026-12-09', open: 2 });
    const first = renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(VIEW) });
    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('Aaj 2 kache order bane hain. Dekh kar confirm karein, tab PO banega.');
    expect(within(banner).getByRole('link', { name: 'Repeating orders kholein' })).toHaveAttribute('href', '/repeating-orders');
    first.unmount();
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(VIEW) });
    await screen.findByRole('table', { name: 'Purchase orders' });
    await waitFor(() => expect(repeatApi.getOpenDraftCount).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/kache order bane hain/)).not.toBeInTheDocument();
  });

  it('lists orders with the backend statuses and counts them in the tiles', async () => {
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(VIEW) });
    const table = await screen.findByRole('table', { name: 'Purchase orders' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByRole('link', { name: 'PO-000003' })).toHaveAttribute('href', '/purchase-orders/po-3');
    expect(within(rows[0]!).getByText('Issued')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Partially received')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Cancelled')).toBeInTheDocument();
    const tiles = screen.getByLabelText('Purchase order summary');
    expect(within(tiles).getByText('Issued').nextElementSibling).toHaveTextContent('1');
    expect(within(tiles).getByText('Closed or cancelled').nextElementSibling).toHaveTextContent('1');
    // po.manage missing: no create button.
    expect(screen.queryByRole('button', { name: 'New purchase order' })).not.toBeInTheDocument();
    // ADR-0021: one request (page + tile counts); suppliers and the pack catalog wait for "New purchase order".
    expect(api.listPurchaseOrderPage).toHaveBeenCalledTimes(1);
    expect(api.listPurchaseOrderPage).toHaveBeenCalledWith({ limit: 100, summary: true });
    expect(api.listSuppliers).not.toHaveBeenCalled();
    expect(api.listPackVariants).not.toHaveBeenCalled();
  });

  it('pages: Load more appends the next page', async () => {
    vi.mocked(api.listPurchaseOrderPage).mockImplementation(async query =>
      query?.cursor === 'n2'
        ? { rows: SUMMARIES.slice(2), nextCursor: null, counts: null }
        : { rows: SUMMARIES.slice(0, 2), nextCursor: 'n2', counts: null },
    );
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(VIEW) });
    const table = await screen.findByRole('table', { name: 'Purchase orders' });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(2);
    expect(screen.getByText('2+ orders')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Load more purchase orders' }));
    await waitFor(() => expect(within(table).getAllByRole('row').slice(1)).toHaveLength(3));
    expect(api.listPurchaseOrderPage).toHaveBeenLastCalledWith({ limit: 100, cursor: 'n2' });
  });

  it('filters by status and searches on the server', async () => {
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(VIEW) });
    await screen.findByRole('table', { name: 'Purchase orders' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'PARTIALLY_RECEIVED');
    await waitFor(() =>
      expect(api.listPurchaseOrderPage).toHaveBeenCalledWith({ status: 'PARTIALLY_RECEIVED', limit: 100, summary: true }),
    );
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Purchase orders' })).getAllByRole('row').slice(1)).toHaveLength(1));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Status' }), '');
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Purchase orders' })).getAllByRole('row').slice(1)).toHaveLength(3));
    await userEvent.type(screen.getByRole('searchbox', { name: /search po number or supplier/i }), '000001');
    await waitFor(() => expect(api.listPurchaseOrderPage).toHaveBeenLastCalledWith({ search: '000001', limit: 100, summary: true }));
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Purchase orders' })).getAllByRole('row').slice(1)).toHaveLength(1));
  });

  it('creates an order: active suppliers only, lines in packs, blank rate left out, then opens it', async () => {
    vi.mocked(api.createPurchaseOrder).mockResolvedValue(order('ISSUED'));
    const { router } = renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(MANAGE) });
    await screen.findByRole('table', { name: 'Purchase orders' });
    await userEvent.click(screen.getByRole('button', { name: 'New purchase order' }));
    const dialog = screen.getByRole('dialog', { name: 'New purchase order' });

    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    expect(within(dialog).getByText('Add at least one line.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose a supplier.')).toBeInTheDocument();

    const supplier = within(dialog).getByRole('combobox', { name: /supplier/i });
    await waitFor(() => expect(supplier).toBeEnabled());
    expect(within(supplier).queryByRole('option', { name: /Old Mandi Supplier/ })).not.toBeInTheDocument();
    await userEvent.selectOptions(supplier, AL_REHMAN.id);
    expect(within(dialog).getByLabelText(/Order date/)).toHaveValue('2026-12-09');

    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    const pack = within(dialog).getByRole('combobox', { name: /brand and pack/i });
    // Inactive pack variants cannot go on an order (ADR-0010 A-02).
    expect(within(pack).queryByRole('option', { name: /BAG of 50 kg/ })).not.toBeInTheDocument();
    await userEvent.selectOptions(pack, RICE_GUARD_BAG.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add line' }));

    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'ghee');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Ghee/ }));
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /brand and pack/i }), GHEE_DALDA_TIN.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add line' }));

    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Quantity of Basmati Rice (BAG)' }), '10');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Rate of Basmati Rice (optional)' }), '7800');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Quantity of Ghee (TIN)' }), '2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));

    await waitFor(() =>
      expect(api.createPurchaseOrder).toHaveBeenCalledWith({
        supplier_id: AL_REHMAN.id,
        order_date: '2026-12-09',
        lines: [
          { item_id: 'item-rice', brand_id: 'brand-guard', pack_variant_id: 'pv-rice-guard', ordered_quantity: '10', rate: '7800' },
          { item_id: 'item-ghee', brand_id: 'brand-dalda', pack_variant_id: 'pv-ghee-dalda', ordered_quantity: '2' },
        ],
      }),
    );
    expect(await screen.findByText('PO-000003 issued')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/purchase-orders/po-3');
  });

  it('does not offer a pack variant that is already on the order (one pack variant at most once)', async () => {
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(MANAGE) });
    await screen.findByRole('table', { name: 'Purchase orders' });
    await userEvent.click(screen.getByRole('button', { name: 'New purchase order' }));
    const dialog = screen.getByRole('dialog', { name: 'New purchase order' });
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /brand and pack/i }), RICE_GUARD_BAG.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add line' }));
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    expect(within(dialog).getByText(/already on the order/)).toBeInTheDocument();
  });

  it('maps a server line error (inactive pack variant) to that line', async () => {
    vi.mocked(api.createPurchaseOrder).mockRejectedValue(new ApiError(409, 'PACK_VARIANT_INACTIVE', 'lines[0]: pack variant is inactive'));
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(MANAGE) });
    await screen.findByRole('table', { name: 'Purchase orders' });
    await userEvent.click(screen.getByRole('button', { name: 'New purchase order' }));
    const dialog = screen.getByRole('dialog', { name: 'New purchase order' });
    const supplier = within(dialog).getByRole('combobox', { name: /supplier/i });
    await waitFor(() => expect(supplier).toBeEnabled());
    await userEvent.selectOptions(supplier, AL_REHMAN.id);
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Item' }), 'rice');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Basmati Rice/ }));
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: /brand and pack/i }), RICE_GUARD_BAG.id);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add line' }));
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Quantity of Basmati Rice (BAG)' }), '10');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Issue order' }));
    expect(await within(dialog).findByText(/This pack variant is inactive and cannot be used for new records\. Remove the line or choose another pack\./)).toBeInTheDocument();
  });
});

describe('Purchase order detail (Phase 2D)', () => {
  beforeEach(() => {
    stubMatchMedia({ wide: true, hover: true });
    mockMasters();
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows lines with ordered / received / pending / excess and the receipts', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('PARTIALLY_RECEIVED'));
    renderDetail();
    const table = await screen.findByRole('table', { name: 'Purchase order lines' });
    const [rice, ghee] = within(table).getAllByRole('row').slice(1);
    await waitFor(() => expect(within(rice!).getByText('Basmati Rice')).toBeInTheDocument());
    expect(within(rice!).getByText('Guard · BAG of 25 kg')).toBeInTheDocument();
    expect(within(rice!).getByText('10')).toBeInTheDocument();
    expect(within(rice!).getByText('6')).toBeInTheDocument();
    expect(within(ghee!).getByText('+1 TIN')).toBeInTheDocument();
    expect(screen.getByText('Bill INV-778')).toBeInTheDocument();
    expect(screen.getByText('Partially received')).toBeInTheDocument();
    expect(screen.getByText(/Al-Rehman Traders · ordered/)).toBeInTheDocument();
    // ADR-0021: one request — the order carries every name; no master list or item read.
    expect(api.getPurchaseOrder).toHaveBeenCalledTimes(1);
    for (const lookup of [api.listSuppliers, api.listPackVariants, api.listBrands, itemsApi.listItems, itemsApi.getItem]) {
      expect(lookup).not.toHaveBeenCalled();
    }
  });

  it('ISSUED: Edit and Cancel (po.manage), no Close; Receive goods only with receipt.create', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED'));
    const { unmount } = renderDetail();
    await screen.findByRole('table', { name: 'Purchase order lines' });
    expect(screen.getByRole('button', { name: 'Cancel order' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Close order' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /receive goods/i })).not.toBeInTheDocument();
    unmount();

    renderDetail([...MANAGE, 'receipt.create', 'receipt.view', 'location.view']);
    await screen.findByRole('table', { name: 'Purchase order lines' });
    expect(screen.getByRole('link', { name: /receive goods/i })).toHaveAttribute('href', '/receiving?po=po-3');
  });

  it('PARTIALLY_RECEIVED: Close only; view-only users see no actions', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('PARTIALLY_RECEIVED'));
    const { unmount } = renderDetail();
    await screen.findByRole('table', { name: 'Purchase order lines' });
    expect(screen.getByRole('button', { name: 'Close order' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel order' })).not.toBeInTheDocument();
    unmount();

    renderDetail(VIEW);
    await screen.findByRole('table', { name: 'Purchase order lines' });
    expect(screen.queryByRole('button', { name: 'Close order' })).not.toBeInTheDocument();
  });

  it('final orders show their reason and offer no action, not even Receive goods', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('CANCELLED', { status_reason: 'Supplier out of stock' }));
    renderDetail([...MANAGE, 'receipt.create', 'receipt.view', 'location.view']);
    expect(await screen.findByText('Supplier out of stock')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit|cancel order|close order/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /receive goods/i })).not.toBeInTheDocument();
  });

  it('cancels with a mandatory reason and shows the new status', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED'));
    vi.mocked(api.cancelPurchaseOrder).mockResolvedValue(order('CANCELLED', { status_reason: 'Ordered by mistake' }));
    renderDetail();
    await screen.findByRole('table', { name: 'Purchase order lines' });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    const dialog = screen.getByRole('dialog', { name: 'Cancel PO-000003?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel order' }));
    expect(within(dialog).getByText('Enter a reason.')).toBeInTheDocument();
    expect(api.cancelPurchaseOrder).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText(/Reason/), '  Ordered by mistake ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel order' }));
    await waitFor(() => expect(api.cancelPurchaseOrder).toHaveBeenCalledWith('po-3', 'Ordered by mistake'));
    expect(await screen.findByText('Purchase order cancelled')).toBeInTheDocument();
    expect(screen.getByText('Ordered by mistake')).toBeInTheDocument();
  });

  it('shows the server’s status conflict when closing is no longer allowed', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('PARTIALLY_RECEIVED'));
    vi.mocked(api.closePurchaseOrder).mockRejectedValue(
      new ApiError(409, 'PO_STATUS_CONFLICT', 'Purchase order PO-000003 is RECEIVED. Only a partly received purchase order can be closed; one without receipts is cancelled instead'),
    );
    renderDetail();
    await screen.findByRole('table', { name: 'Purchase order lines' });
    await userEvent.click(screen.getByRole('button', { name: 'Close order' }));
    const dialog = screen.getByRole('dialog', { name: 'Close PO-000003?' });
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Rest will not come');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close order' }));
    expect(await within(dialog).findByText(/is RECEIVED\. Only a partly received.*cancelled instead\. Close this dialog.*\(409 · PO_STATUS_CONFLICT\)/)).toBeInTheDocument();
  });

  it('edits only what changed: a new quantity sends the whole line set; nothing changed sends nothing', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED'));
    vi.mocked(api.updatePurchaseOrder).mockResolvedValue(order('ISSUED', { revision: 2 }));
    renderDetail();
    await screen.findByRole('table', { name: 'Purchase order lines' });
    const edit = screen.getByRole('button', { name: 'Edit' });
    await waitFor(() => expect(edit).toBeEnabled());
    await userEvent.click(edit);
    const dialog = screen.getByRole('dialog', { name: 'Edit PO-000003' });
    const quantity = within(dialog).getByRole('textbox', { name: 'Quantity of Basmati Rice (BAG)' });
    expect(quantity).toHaveValue('10');
    expect(within(dialog).getByRole('textbox', { name: 'Rate of Ghee (optional)' })).toHaveValue('');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(within(dialog).getByText('Nothing has changed yet.')).toBeInTheDocument();
    expect(api.updatePurchaseOrder).not.toHaveBeenCalled();

    await userEvent.clear(quantity);
    await userEvent.type(quantity, '12');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.updatePurchaseOrder).toHaveBeenCalledWith('po-3', {
        lines: [
          { item_id: 'item-rice', brand_id: 'brand-guard', pack_variant_id: 'pv-rice-guard', ordered_quantity: '12', rate: '7800' },
          { item_id: 'item-ghee', brand_id: 'brand-dalda', pack_variant_id: 'pv-ghee-dalda', ordered_quantity: '2' },
        ],
      }),
    );
    expect(await screen.findByText('Purchase order updated')).toBeInTheDocument();
  });

  it('tells the user when the order received goods meanwhile (409 PO_NOT_EDITABLE)', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED'));
    vi.mocked(api.updatePurchaseOrder).mockRejectedValue(
      new ApiError(409, 'PO_NOT_EDITABLE', 'Purchase order PO-000003 is PARTIALLY_RECEIVED; it can only be edited before its first receipt'),
    );
    renderDetail();
    await screen.findByRole('table', { name: 'Purchase order lines' });
    const edit = screen.getByRole('button', { name: 'Edit' });
    await waitFor(() => expect(edit).toBeEnabled());
    await userEvent.click(edit);
    const dialog = screen.getByRole('dialog', { name: 'Edit PO-000003' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Rate of Ghee (optional)' }), '9000');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText(/only be edited before its first receipt.*PO_NOT_EDITABLE/)).toBeInTheDocument();
  });

  it('shows "not found" for an order of another branch', async () => {
    vi.mocked(api.getPurchaseOrder).mockRejectedValue(new ApiError(404, 'PURCHASE_ORDER_NOT_FOUND', 'Purchase order not found'));
    renderDetail();
    expect(await screen.findByText('Purchase order not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Purchase orders' })).toHaveAttribute('href', '/purchase-orders');
  });
});
