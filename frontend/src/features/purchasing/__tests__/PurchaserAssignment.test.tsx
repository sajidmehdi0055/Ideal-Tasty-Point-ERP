import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { stubMatchMedia } from '../../../test/media';
import * as purchaserApi from '../../purchaser/api';
import { stubObjectUrls } from '../../purchaser/__tests__/fixtures';
import * as api from '../api';
import { PurchaseOrderDetailPage } from '../purchase-orders/PurchaseOrderDetailPage';
import { PurchaseOrdersPage } from '../purchase-orders/PurchaseOrdersPage';
import { NOW, SUMMARIES, mockMasters, order, renderAt, userWith } from './fixtures';

vi.mock('../api');
vi.mock('../../items/api');
vi.mock('../../catalog-settings/uom/api');
vi.mock('../../purchaser/api', () => ({ listPurchasers: vi.fn(), getPoPurchases: vi.fn(), fetchPhoto: vi.fn() }));

const VIEW = ['po.view', 'supplier.view', 'item.view'];
const MANAGE = [...VIEW, 'pack_variant.view', 'brand.view', 'uom.view', 'po.manage'];
const ASSIGN = [...MANAGE, 'po.assign'];
const PURCHASERS = [
  { id: 'user-aslam', display_name: 'Aslam', open_po_count: 3 },
  { id: 'user-hafeez', display_name: 'Hafeez', open_po_count: 0 },
];
const ASSIGNED = { assigned_purchaser_id: 'user-aslam', assigned_purchaser_name: 'Aslam', assigned_at: '2026-12-13T05:20:00Z' };

function renderDetail(permissions: string[]) {
  return renderAt(<PurchaseOrderDetailPage now={NOW} />, { path: '/purchase-orders/po-3', pattern: '/purchase-orders/:id', user: userWith(permissions) });
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  stubObjectUrls();
  mockMasters();
  vi.mocked(purchaserApi.listPurchasers).mockResolvedValue(PURCHASERS);
  vi.mocked(purchaserApi.fetchPhoto).mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' }));
});

afterEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('PO detail: the purchaser (pur-1-contract 9.1, 13.7)', () => {
  it('shows "Purchaser: Aslam (since …)" and Change / Remove with po.assign; Remove confirms and sends null', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED', ASSIGNED));
    vi.mocked(api.assignPurchaseOrder).mockResolvedValue(order('ISSUED', { assigned_purchaser_id: null, assigned_purchaser_name: null, assigned_at: null }));
    renderDetail(ASSIGN);
    const line = await screen.findByTestId('po-purchaser');
    expect(line).toHaveTextContent('Purchaser: Aslam (since 13 Dec 2026, 10:20)');
    await userEvent.click(within(line).getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove Aslam from PO-000003?' });
    expect(dialog).toHaveTextContent('The order leaves his list at once.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.assignPurchaseOrder).toHaveBeenCalledWith('po-3', null));
    expect(await screen.findByTestId('po-purchaser')).toHaveTextContent('No purchaser assigned');
    expect(within(screen.getByTestId('po-purchaser')).getByRole('button', { name: 'Assign' })).toBeInTheDocument();
  });

  it('Assign picks from GET /api/purchaser/purchasers and maps PURCHASER_NOT_ASSIGNABLE', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED'));
    vi.mocked(api.assignPurchaseOrder)
      .mockRejectedValueOnce(new ApiError(409, 'PURCHASER_NOT_ASSIGNABLE', 'no'))
      .mockResolvedValueOnce(order('ISSUED', { ...ASSIGNED, assigned_purchaser_id: 'user-hafeez', assigned_purchaser_name: 'Hafeez' }));
    renderDetail(ASSIGN);
    await userEvent.click(within(await screen.findByTestId('po-purchaser')).getByRole('button', { name: 'Assign' }));
    const dialog = screen.getByRole('dialog', { name: 'Assign PO-000003 to a purchaser' });
    const picker = await within(dialog).findByRole('combobox', { name: 'Purchaser' });
    await waitFor(() => expect(picker).toBeEnabled());
    expect(within(picker).getAllByRole('option').map(option => option.textContent)).toEqual(['Choose a purchaser', 'Aslam · 3 open orders', 'Hafeez · 0 open orders']);
    await userEvent.selectOptions(picker, 'user-hafeez');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign' }));
    expect(await within(dialog).findByText('This user is not an active purchaser of your branch. Choose another.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign' }));
    expect(await screen.findByText('PO-000003 assigned to Hafeez')).toBeInTheDocument();
    expect(api.assignPurchaseOrder).toHaveBeenLastCalledWith('po-3', 'user-hafeez');
  });

  it('without po.assign: the purchaser is shown but cannot be changed; nothing at all when nobody is assigned', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED', ASSIGNED));
    const first = renderDetail(MANAGE);
    const line = await screen.findByTestId('po-purchaser');
    expect(within(line).queryByRole('button')).not.toBeInTheDocument();
    expect(purchaserApi.listPurchasers).not.toHaveBeenCalled();
    first.unmount();
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED'));
    renderDetail(MANAGE);
    await screen.findByRole('heading', { name: 'PO-000003' });
    expect(screen.queryByTestId('po-purchaser')).not.toBeInTheDocument();
  });

  it('tab Purchases (view_all): matching and the purchase cards with photos; Edit warns when entries exist', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED', ASSIGNED));
    vi.mocked(purchaserApi.getPoPurchases).mockResolvedValue({
      purchase_order_id: 'po-3',
      po_number: 'PO-000003',
      po_status: 'ISSUED',
      assigned_purchaser_id: 'user-aslam',
      assigned_purchaser_name: 'Aslam',
      lines: [
        { purchase_order_line_id: 'pol-1', pack_variant_id: 'pv-rice-guard', item_name: 'Basmati Rice', item_name_ur: 'چاول', brand_name: 'Guard', pack_uom_name: 'Bag', ordered_quantity: '10', bought_quantity: '12', bought_received_quantity: '0', received_quantity: '0', to_buy_quantity: '0', difference_quantity: '0', over_bought: true },
      ],
      purchases: [
        {
          id: 'pur-1', purchase_number: 'PUR-000123', purchase_order_id: 'po-3', po_number: 'PO-000003', purchaser_id: 'user-aslam', purchaser_name: 'Aslam',
          shop_name: 'Chacha Kiryana', shop_typed: true, purchased_on: '2026-12-12', status: 'SUBMITTED', payment: 'CASH', no_bill: false, total: '55200.00',
          line_count: 1, photo_count: 1, submitted_at: '2026-12-13T09:00:00Z', received_at: null, updated_at: '2026-12-13T09:00:00Z', live_version: '1', back_dated: true,
          revision: 1, supplier_id: null, bill_no: null, no_bill_reason: null, note: null,
          lines: [{ id: 'pl-1', line_no: 1, purchase_order_line_id: 'pol-1', pack_variant_id: 'pv-rice-guard', item_code: 'ITM-1', item_name: 'Basmati Rice', item_name_ur: 'چاول', brand_name: 'Guard', pack_uom_name: 'Bag', quantity: '12', rate: '4600.00', amount: '55200.00', on_current_po: true }],
          photos: [{ id: 'photo-1', media_type: 'image/jpeg', size_bytes: 1, width: 1, height: 1, created_at: '2026-12-13T09:00:00Z', position: 1 }],
          received_goods_receipt_id: null, received_by_name: null, receive_source: null, cancelled_at: null, cancelled_by_name: null, cancel_reason: null,
          over_bought_line_ids: ['pl-1'], created_at: '2026-12-13T08:00:00Z',
        },
      ],
      not_on_po: [],
    });
    renderDetail([...ASSIGN, 'purchaser.purchase.view_all']);
    await userEvent.click(await screen.findByRole('tab', { name: 'Purchases' }));
    const panel = await screen.findByTestId('po-purchases-panel');
    expect(within(panel).getByTestId('matching-pol-1')).toHaveTextContent('over');
    const card = within(panel).getByTestId('po-purchase-pur-1');
    expect(card).toHaveTextContent('PUR-000123');
    expect(card).toHaveTextContent('Back-dated');
    expect(within(card).getByText('چاول').tagName).toBe('BDI');
    expect(await within(card).findByRole('button', { name: 'Bill photo 1' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Order' }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const warning = await screen.findByRole('dialog', { name: 'Purchaser entries exist' });
    expect(warning).toHaveTextContent('1 purchaser entry exists on this order.');
    await userEvent.click(within(warning).getByRole('button', { name: 'Edit anyway' }));
    expect(await screen.findByRole('dialog', { name: 'Edit PO-000003' })).toBeInTheDocument();
  });

  it('the edit maps 409 PO_DATE_LOCKED onto the order date', async () => {
    vi.mocked(api.getPurchaseOrder).mockResolvedValue(order('ISSUED'));
    vi.mocked(api.updatePurchaseOrder).mockRejectedValue(new ApiError(409, 'PO_DATE_LOCKED', 'locked'));
    renderDetail(MANAGE);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit PO-000003' });
    const date = within(dialog).getByLabelText(/Order date/);
    await userEvent.clear(date);
    await userEvent.type(date, '2026-12-02');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText(/Purchaser entries exist on this PO; its date cannot change\./)).toBeInTheDocument();
  });
});

describe('PO list and create form (13.7)', () => {
  beforeEach(() => {
    vi.mocked(api.listPurchaseOrderPage).mockImplementation(async query => ({
      rows: SUMMARIES.map((row, index) => (index === 0 ? { ...row, assigned_purchaser_id: 'user-aslam', assigned_purchaser_name: 'Aslam' } : row)).filter(
        row => !query?.assigned || (query.assigned === 'yes') === Boolean(row.assigned_purchaser_id),
      ),
      nextCursor: null,
      counts: null,
    }));
  });

  it('column "Purchaser" and filter "Assigned to" (all / anyone / nobody / a name)', async () => {
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(ASSIGN) });
    const table = await screen.findByRole('table', { name: 'Purchase orders' });
    expect(within(table).getByRole('columnheader', { name: /Purchaser/ })).toBeInTheDocument();
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Aslam');
    const filter = screen.getByRole('combobox', { name: 'Assigned to' });
    await waitFor(() => expect(within(filter).getAllByRole('option').map(option => option.textContent)).toEqual(['All orders', 'Assigned to anyone', 'Not assigned', 'Aslam', 'Hafeez']));
    await userEvent.selectOptions(filter, 'no');
    await waitFor(() => expect(api.listPurchaseOrderPage).toHaveBeenLastCalledWith(expect.objectContaining({ assigned: 'no' })));
    await userEvent.selectOptions(filter, 'user-aslam');
    await waitFor(() => expect(api.listPurchaseOrderPage).toHaveBeenLastCalledWith(expect.objectContaining({ purchaser_id: 'user-aslam' })));
  });

  it('the create form offers "Purchaser (optional)" only with po.assign', async () => {
    const first = renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(MANAGE) });
    await userEvent.click(await screen.findByRole('button', { name: 'New purchase order' }));
    expect(within(screen.getByRole('dialog', { name: 'New purchase order' })).queryByRole('combobox', { name: /Purchaser/ })).not.toBeInTheDocument();
    first.unmount();
    renderAt(<PurchaseOrdersPage now={NOW} />, { user: userWith(ASSIGN) });
    await userEvent.click(await screen.findByRole('button', { name: 'New purchase order' }));
    const dialog = screen.getByRole('dialog', { name: 'New purchase order' });
    const picker = within(dialog).getByRole('combobox', { name: 'Purchaser (optional)' });
    await waitFor(() => expect(picker).toBeEnabled());
    expect(within(picker).getAllByRole('option').map(option => option.textContent)).toEqual(['No purchaser', 'Aslam · 3 open orders', 'Hafeez · 0 open orders']);
  });
});
