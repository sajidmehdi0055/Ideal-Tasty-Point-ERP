import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as billsApi from '../../purchase-bills/api';
import { PurchaseBillsPage } from '../../purchase-bills/PurchaseBillsPage';
import type { PurchaseBillSummary } from '../../purchase-bills/types';
import * as receivingApi from '../../receiving/api';
import { AL_REHMAN, RECEIPT_DIRECT_DETAIL, SUPPLIERS } from '../../receiving/__tests__/fixtures';
import type { GoodsReceipt } from '../../receiving/types';
import * as api from '../api';
import { PurchaseReturnsPage } from '../PurchaseReturnsPage';
import type { PurchaseReturnDraft, PurchaseReturnView } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../purchase-bills/api');
vi.mock('../../receiving/api');

/* Mahir 4.3 F-4 / F-5 (contract 5.3, 5.4, D-8..D-13; PKQ-141..145). Board figures: Atta 1 of 4 bags = 6,200 − 124 + 310. */

const VIEWER = ['receipt.view', 'purchase.view', 'supplier.view', 'item.view', 'location.view'];
const MANAGER = [...VIEWER, 'purchase.return'];

const BILL_ROW: PurchaseBillSummary = {
  bill_id: 'bill-1',
  receipt_id: 'rcpt-1',
  gr_number: 241,
  receipt_date: '2026-12-15',
  supplier_id: AL_REHMAN.id,
  supplier_name: AL_REHMAN.name,
  supplier_bill_no: '3390',
  location_name: 'Main Store',
  po_number: null,
  line_count: 2,
  items_amount: '42760.00',
  discount_amount: '855.20',
  tax_amount: '2138.00',
  other_charges: '64.40',
  bill_total: '44107.20',
  amount_paid: '20000.00',
  balance: '24107.20',
  payment_status: 'PARTLY',
  file_count: 0,
  returned_value: '0.00',
  net_balance: '24107.20',
};

const DETAIL: GoodsReceipt = {
  ...RECEIPT_DIRECT_DETAIL,
  bill: {
    id: 'bill-1',
    gr_number: 241,
    items_amount: '42760.00',
    discount_type: 'PERCENT',
    discount_value: '2',
    discount_amount: '855.20',
    tax_amount: '2138.00',
    other_charges: '64.40',
    bill_total: '44107.20',
    amount_paid: '20000.00',
    payments: [],
    payment_status: 'PARTLY',
    balance: '24107.20',
    files: [],
  },
  lines: RECEIPT_DIRECT_DETAIL.lines.map(line => ({ ...line, item_code: 'X', item_name: `Item ${line.line_no}`, base_uom: 'KG', brand_name: 'Dalda', pack_uom_name: 'Tin', returned_pack_quantity: '0' })),
};

const DRAFT: PurchaseReturnDraft = {
  receipt: {
    id: 'rcpt-1',
    gr_number: 241,
    receipt_date: '2026-12-15',
    supplier: { id: AL_REHMAN.id, name: AL_REHMAN.name },
    location: { id: 'loc-main', name: 'Main Store' },
    supplier_bill_no: '3390',
    bill_total: '44107.20',
    amount_paid: '20000.00',
    net_balance: '24107.20',
  },
  lines: [
    {
      goods_receipt_line_id: 'rl-atta',
      line_no: 1,
      item: { id: 'item-atta', item_code: 'AT-001', item_name: 'Atta (flour)', base_uom: 'KG' },
      brand: { id: 'brand-sunrise', name: 'Sunrise' },
      pack: { id: 'pack-atta-bag', pack_uom_name: 'Bag', conversion_factor: '50.000000' },
      pack_quantity: '4.000000',
      base_quantity: '200.000000',
      returned_pack_quantity: '0',
      returnable_pack_quantity: '4.000000',
      location_balance_base: '150.000000',
      per_pack: { rate: '6200.00', discount: '124.00', tax: '310.00', charges_not_refunded: '88.07', return_value: '6386.00' },
      landed_unit_cost: '123.280000',
    },
    {
      goods_receipt_line_id: 'rl-oil',
      line_no: 2,
      item: { id: 'item-oil', item_code: 'CO-001', item_name: 'Cooking oil', base_uom: 'LITER' },
      brand: { id: 'brand-dalda', name: 'Dalda' },
      pack: { id: 'pack-oil-tin', pack_uom_name: 'Tin', conversion_factor: '16.000000' },
      pack_quantity: '2.000000',
      base_quantity: '32.000000',
      returned_pack_quantity: '2.000000',
      returnable_pack_quantity: '0',
      location_balance_base: '40.000000',
      per_pack: { rate: '8600.00', discount: '172.00', tax: '553.60', charges_not_refunded: '12.00', return_value: '8981.60' },
    },
  ],
};

const SAVED: PurchaseReturnView = {
  id: 'rt-14',
  return_number: 'RT-000014',
  return_date: '2026-12-19',
  receipt: { id: 'rcpt-1', gr_number: 241 },
  supplier: { id: AL_REHMAN.id, name: AL_REHMAN.name },
  location: { id: 'loc-main', name: 'Main Store' },
  lines: [
    {
      goods_receipt_line_id: 'rl-atta',
      item: DRAFT.lines[0]!.item,
      pack: DRAFT.lines[0]!.pack,
      pack_quantity: '1.000000',
      base_quantity: '50.000000',
      goods_amount: '6200.00',
      discount_amount: '124.00',
      tax_amount: '310.00',
      return_value: '6386.00',
      reason: 'Damaged',
    },
  ],
  goods_amount: '6200.00',
  discount_amount: '124.00',
  tax_amount: '310.00',
  return_value: '6386.00',
  bill_net_balance_after: '17721.20',
  created_by_name: 'Bilal Khan',
};

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(billsApi.listPurchaseBillPage).mockResolvedValue({
    rows: [BILL_ROW],
    nextCursor: null,
    totals: { month_total: '44107.20', without_files: 1 },
  });
  vi.mocked(receivingApi.listSuppliers).mockResolvedValue(SUPPLIERS);
  vi.mocked(receivingApi.getReceipt).mockResolvedValue(DETAIL);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
  vi.mocked(api.getPurchaseReturnDraft).mockResolvedValue(DRAFT);
  vi.mocked(api.createPurchaseReturn).mockResolvedValue(SAVED);
});

afterEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

async function openReceipt(permissions: string[]) {
  renderWithAuth(<PurchaseBillsPage />, { route: '/stock/purchase-bills', permissions });
  await userEvent.click(await screen.findByRole('button', { name: 'View GR-000241 from Al-Rehman Traders' }));
  const dialog = screen.getByRole('dialog');
  await within(dialog).findByRole('table', { name: 'Receipt lines' });
  return dialog;
}

async function openReturn() {
  const detail = await openReceipt(MANAGER);
  await userEvent.click(within(detail).getByRole('button', { name: 'Return goods' }));
  const dialog = await screen.findByRole('dialog', { name: 'Purchase return' });
  await within(dialog).findByRole('table', { name: 'Lines that can go back' });
  return dialog;
}

describe('Return goods from a receipt (F-4)', () => {
  it('is offered only with purchase.return; the receipt shows the Returned column', async () => {
    const detail = await openReceipt(VIEWER);
    expect(within(detail).queryByRole('button', { name: 'Return goods' })).not.toBeInTheDocument();
    expect(within(detail).getByRole('columnheader', { name: 'Returned' })).toBeInTheDocument();
  });

  it('limits the quantity to what can still go back, needs a reason, and previews from the server per-pack value', async () => {
    const dialog = await openReturn();
    const table = within(dialog).getByRole('table', { name: 'Lines that can go back' });
    // A fully returned line cannot be entered.
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('All returned');
    expect(within(table).queryByRole('textbox', { name: /Return quantity of Cooking oil/ })).not.toBeInTheDocument();

    const qty = within(table).getByRole('textbox', { name: 'Return quantity of Atta (flour) (Bag)' });
    await userEvent.type(qty, '5');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save return' }));
    expect(within(dialog).getByText('At most 4 can go back.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter a reason.')).toBeInTheDocument();
    expect(api.createPurchaseReturn).not.toHaveBeenCalled();

    await userEvent.clear(qty);
    await userEvent.type(qty, '1');
    await userEvent.click(within(table).getByRole('button', { name: 'Damaged' }));
    expect(within(table).getByRole('textbox', { name: 'Reason for Atta (flour)' })).toHaveValue('Damaged');
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Rs 6,386');

    const breakdown = within(dialog).getByRole('region', { name: 'How the value is made' });
    expect(breakdown).toHaveTextContent('Supplier rateRs 6,200');
    expect(breakdown).toHaveTextContent('− Bill discount share− Rs 124');
    expect(breakdown).toHaveTextContent('+ Tax share+ Rs 310');
    expect(breakdown).toHaveTextContent('Charges share (Rs 88.07): not refunded');
    expect(breakdown).not.toHaveTextContent('123.28'); // cost only for item.cost.view
    const balance = within(dialog).getByRole('region', { name: 'Supplier balance' });
    expect(balance).toHaveTextContent('Supplier balance goes down by Rs 6,386 (preview)');
    expect(balance).not.toHaveTextContent('24,107.20');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save return' }));
    expect(within(dialog).getByText(/cannot be edited or deleted/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm return' }));

    await waitFor(() => expect(api.createPurchaseReturn).toHaveBeenCalledTimes(1));
    const [body, key] = vi.mocked(api.createPurchaseReturn).mock.calls[0]!;
    expect(body).toEqual({ receipt_id: 'rcpt-1', lines: [{ goods_receipt_line_id: 'rl-atta', pack_quantity: '1', reason: 'Damaged' }] });
    expect(key).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    const saved = await screen.findByRole('dialog', { name: 'Return RT-000014 saved' });
    expect(saved).toHaveTextContent('Supplier balance goes down by Rs 6,386.');
    expect(saved).not.toHaveTextContent('17,721.20');

    // The bills list row follows the saved figures, without reading the list again.
    await userEvent.click(within(saved).getByRole('button', { name: 'Close' }));
    const row = screen.getByTestId('bill-row-bill-1');
    expect(row).toHaveTextContent('6,386');
    // Mahir 4.4: no balance per bill.
    expect(row).not.toHaveTextContent('17,721.20');
    expect(billsApi.listPurchaseBillPage).toHaveBeenCalledTimes(1);
  });

  it('shows the stock-short refusal on its line', async () => {
    vi.mocked(api.createPurchaseReturn).mockRejectedValue(
      new ApiError(409, 'PURCHASE_RETURN_STOCK_SHORT', 'short', undefined, { error: 'PURCHASE_RETURN_STOCK_SHORT', item_id: 'item-atta', balance: '20.000000', quantity_base: '50.000000' }),
    );
    const dialog = await openReturn();
    const table = within(dialog).getByRole('table', { name: 'Lines that can go back' });
    await userEvent.type(within(table).getByRole('textbox', { name: 'Return quantity of Atta (flour) (Bag)' }), '1');
    await userEvent.type(within(table).getByRole('textbox', { name: 'Reason for Atta (flour)' }), 'Bori phati');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save return' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm return' }));
    expect(await within(table).findByText(/Not enough stock at Main Store — only 20 kg there now/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save return' })).toBeInTheDocument();
  });

  it('explains a reused Idempotency-Key (409 IDEMPOTENCY_CONFLICT)', async () => {
    vi.mocked(api.createPurchaseReturn).mockRejectedValue(
      new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for another request'),
    );
    const dialog = await openReturn();
    const table = within(dialog).getByRole('table', { name: 'Lines that can go back' });
    await userEvent.type(within(table).getByRole('textbox', { name: 'Return quantity of Atta (flour) (Bag)' }), '1');
    await userEvent.type(within(table).getByRole('textbox', { name: 'Reason for Atta (flour)' }), 'Bori phati');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save return' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm return' }));
    expect(await within(dialog).findByText(/already saved a return with other details/)).toBeInTheDocument();
  });

  it('explains a receipt without a bill (PKQ-148 default)', async () => {
    vi.mocked(api.getPurchaseReturnDraft).mockRejectedValue(new ApiError(409, 'RECEIPT_HAS_NO_BILL', 'no bill'));
    const detail = await openReceipt(MANAGER);
    await userEvent.click(within(detail).getByRole('button', { name: 'Return goods' }));
    const dialog = await screen.findByRole('dialog', { name: 'Purchase return' });
    expect(await within(dialog).findByText(/saved before purchase bills existed/)).toBeInTheDocument();
  });
});

describe('Purchase returns list (F-5)', () => {
  const ROW = {
    id: 'rt-13',
    return_number: 'RT-000013',
    return_date: '2026-12-17',
    supplier_name: 'Karachi Meat Co',
    gr_number: 238,
    items_text: 'Chicken 3 kg',
    return_value: '2760.00',
    reasons_text: 'Maal kharab',
    created_by_name: 'Bilal Khan',
    created_role: 'MANAGER' as const,
  };

  it('is absent without purchase.view', () => {
    renderWithAuth(<PurchaseReturnsPage />, { permissions: ['receipt.view'] });
    expect(screen.getByText("You don't have access to Purchase returns")).toBeInTheDocument();
    expect(api.listPurchaseReturnPage).not.toHaveBeenCalled();
  });

  it('lists returns with the month total; New return only with purchase.return', async () => {
    vi.mocked(api.listPurchaseReturnPage).mockResolvedValue({ rows: [ROW], nextCursor: null, totals: { month_total: '18127.60' } });
    renderWithAuth(<PurchaseReturnsPage />, { permissions: VIEWER });
    const table = await screen.findByRole('table', { name: 'Purchase returns' });
    const row = within(table).getAllByRole('row')[1]!;
    for (const text of ['RT-000013', '17 Dec 2026', 'Karachi Meat Co', 'GR-000238', 'Chicken 3 kg', '2,760', 'Maal kharab', 'Bilal Khan(Manager)']) {
      expect(row).toHaveTextContent(text);
    }
    expect(screen.getByLabelText('Purchase returns summary')).toHaveTextContent('Rs 18,127.60');
    expect(screen.queryByRole('button', { name: 'New return' })).not.toBeInTheDocument();
    expect(api.listPurchaseReturnPage).toHaveBeenCalledWith(expect.objectContaining({ summary: true, date_from: expect.stringMatching(/-01$/) }));
  });

  it('shows the empty and error states, and New return picks a receipt then opens the return', async () => {
    vi.mocked(api.listPurchaseReturnPage).mockResolvedValue({ rows: [], nextCursor: null, totals: { month_total: '0' } });
    const view = renderWithAuth(<PurchaseReturnsPage />, { permissions: MANAGER });
    expect(await screen.findByText('No returns match your search or filters.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Date' }), 'all');
    expect(await screen.findByText('No purchase returns yet')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'New return' })[0]!);
    const picker = screen.getByRole('dialog', { name: 'Return goods from which receipt?' });
    await userEvent.click(await within(picker).findByRole('button', { name: /GR-000241/ }));
    expect(await screen.findByRole('dialog', { name: 'Purchase return' })).toBeInTheDocument();
    expect(api.getPurchaseReturnDraft).toHaveBeenCalledWith('rcpt-1');
    view.unmount();

    vi.mocked(api.listPurchaseReturnPage).mockRejectedValue(new ApiError(500, 'INTERNAL', 'Database unavailable'));
    renderWithAuth(<PurchaseReturnsPage />, { permissions: VIEWER });
    expect(await screen.findByText('Database unavailable')).toBeInTheDocument();
  });

  it('?open= shows one saved return by its id, whatever the filters (Mahir 10.4b), and says when it cannot', async () => {
    vi.mocked(api.listPurchaseReturnPage).mockResolvedValue({ rows: [], nextCursor: null, totals: { month_total: '0' } });
    vi.mocked(api.getPurchaseReturn).mockResolvedValue(SAVED);
    const view = renderWithAuth(<PurchaseReturnsPage />, { route: '/stock/purchase-returns?open=rt-14', permissions: VIEWER });
    const dialog = await screen.findByRole('dialog', { name: 'Return RT-000014' });
    expect(api.getPurchaseReturn).toHaveBeenCalledWith('rt-14');
    expect(within(dialog).getByRole('table', { name: 'Returned items' })).toHaveTextContent('Atta (flour)1 BagRs 6,386Damaged');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.unmount();
    vi.mocked(api.getPurchaseReturn).mockRejectedValue(new ApiError(404, 'PURCHASE_RETURN_NOT_FOUND', 'x'));
    renderWithAuth(<PurchaseReturnsPage />, { route: '/stock/purchase-returns?open=rt-99', permissions: VIEWER });
    expect(await screen.findByText("Couldn't load the return")).toBeInTheDocument();
  });

  it('?open= on Purchase bills shows the receipt by its id, with the supplier of the receipt itself', async () => {
    vi.mocked(receivingApi.getReceipt).mockResolvedValue({ ...DETAIL, supplier_name: AL_REHMAN.name });
    renderWithAuth(<PurchaseBillsPage />, { route: '/stock/purchase-bills?open=rcpt-1', permissions: VIEWER });
    const dialog = await screen.findByRole('dialog', { name: /^Receipt · .* · Al-Rehman Traders$/ });
    expect(receivingApi.getReceipt).toHaveBeenCalledWith('rcpt-1');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
