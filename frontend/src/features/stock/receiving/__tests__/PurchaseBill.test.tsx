import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as uomApi from '../../../catalog-settings/uom/api';
import * as itemsApi from '../../../items/api';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import { resetUploadQueueForTests } from '../../../../shared/files/file-pipeline';
import { clearFileUrls } from '../../../../shared/files/file-url';
import * as api from '../api';
import { GoodsReceivingPage } from '../GoodsReceivingPage';
import { newPart, type PartDraft } from '../../../purchasing/payment-parts/parts-form';
import { computeBill, EMPTY_BILL_FORM, formatGrNumber, formatRs, roundToPaisa } from '../helpers';
import type { GoodsReceipt, PurchaseBillView } from '../types';
import { AL_REHMAN, BRANDS, ITEMS, PACKS, PURCHASE_ORDERS, RECEIPT_DIRECT_DETAIL, RECEIPTS, SUPPLIERS, UOMS } from './fixtures';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../../items/api');
vi.mock('../../../catalog-settings/uom/api');

/** Mahir 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md F-1, F-2, D-8). */
const STORE_KEEPER = ['receipt.view', 'supplier.view', 'item.view', 'location.view', 'receipt.create', 'pack_variant.view', 'brand.view', 'uom.view'];
const WITH_BILL = [...STORE_KEEPER, 'purchase.view', 'supplier.balance.total'];
const WITH_COST = [...WITH_BILL, 'item.cost.view', 'stock.view'];

const BILL: PurchaseBillView = {
  id: 'bill-1',
  gr_number: 245,
  items_amount: '39802.000000',
  discount_type: 'AMOUNT',
  discount_value: '1000.00',
  discount_amount: '1000.00',
  tax_amount: '0.00',
  other_charges: '500.00',
  bill_total: '39302.00',
  amount_paid: '30000.00',
  payments: [
    { id: 'bp-1', part_no: 1, amount: '27000.00', method: 'CASH', cash_from: 'COUNTER', account_name: null, reference: null, state: 'COUNTED', counted_on: '2026-12-19', cheque: null },
    { id: 'bp-2', part_no: 2, amount: '3000.00', method: 'CHEQUE', cash_from: null, account_name: 'Bank Alif', reference: 'CHQ 1', state: 'CHEQUE_TO_CLEAR', counted_on: null, cheque: null },
  ],
  payment_status: 'PARTLY',
  balance: '9302.00',
  files: [],
};

const SAVED_WITH_BILL: GoodsReceipt = { ...RECEIPT_DIRECT_DETAIL, id: 'rcpt-new', bill: BILL };

const DETAIL_WITH_BILL: GoodsReceipt = {
  ...RECEIPT_DIRECT_DETAIL,
  bill: { ...BILL, files: [{ id: 'f-1', media_type: 'application/pdf', size_bytes: 2048, created_at: '2026-12-19T06:00:00Z', uploaded_by_name: 'Asad Ali' }] },
  lines: RECEIPT_DIRECT_DETAIL.lines.map((line, index) => ({
    ...line,
    amount: index === 0 ? '10800.000000' : '29002.000000',
    bill_shares:
      index === 0
        ? { discount_share: '271.34', tax_share: '0.00', charges_share: '135.67', landed_amount: '10664.330000' }
        : { discount_share: '728.66', tax_share: '0.00', charges_share: '364.33', landed_amount: '28637.670000' },
    cost: index === 0 ? { unit_rate: '333.260313', avg_before: null, avg_after: '333.260313' } : { unit_rate: '286.3767', avg_before: null, avg_after: '286.3767' },
  })),
};

function renderPage(permissions: string[]) {
  return renderWithAuth(<GoodsReceivingPage />, { route: '/receiving', permissions });
}

async function openFilled(quantity = '2', rate = '5400') {
  await userEvent.click(await screen.findByRole('button', { name: 'Receive goods' }));
  const dialog = screen.getByRole('dialog', { name: 'Receive goods' });
  await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Supplier' })).toBeEnabled());
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Supplier' }), AL_REHMAN.id);
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Receiving location' }), 'loc-main');
  const line = within(dialog).getByRole('group', { name: 'Line 1' });
  await userEvent.type(within(line).getByRole('combobox', { name: 'Item' }), 'ghee');
  await userEvent.click(await within(line).findByRole('option', { name: /Ghee/ }));
  await userEvent.type(within(line).getByLabelText('Quantity (packs)'), quantity);
  await userEvent.type(within(line).getByLabelText('Rate per pack'), rate);
  return { dialog, line };
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  resetUploadQueueForTests();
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
  vi.mocked(api.getRateComparison).mockRejectedValue(new Error('not needed'));
  vi.mocked(api.getItemWithLevels).mockRejectedValue(new Error('not needed'));
  vi.mocked(api.getSupplierBalance).mockResolvedValue('22760.00');
  vi.mocked(api.createReceipt).mockResolvedValue(SAVED_WITH_BILL);
  vi.mocked(api.getPaymentAccounts).mockResolvedValue(ACCOUNTS);
});

afterEach(() => {
  window.localStorage.clear();
  clearFileUrls();
  vi.clearAllMocks();
});

const ACCOUNTS = [
  { id: 'bank-1', name: 'Bank Alif', kind: 'BANK' as const, account_last4: null },
  { id: 'wallet-1', name: 'Wallet Bay', kind: 'ONLINE' as const, account_last4: null },
];
const cash = (id: number, amount: string, cashFrom: PartDraft['cashFrom'] = 'OFFICE'): PartDraft => ({ ...newPart(id, amount), cashFrom });

describe('Bill sums (helpers, contract D-2 / D-5)', () => {
  it('adds up items, discount (Rs or %), tax and charges to paisa', () => {
    const items = 53_260_000_000n; // Rs 53,260
    const { sums, input } = computeBill(items, { ...EMPTY_BILL_FORM, discount: '1000', charges: '500', parts: [cash(1, '30000')] });
    expect(sums.total).toBe(52_760_000_000n);
    expect(sums.balance).toBe(22_760_000_000n);
    expect(input).toEqual({ discount_type: 'AMOUNT', discount_value: '1000', tax_amount: '0', other_charges: '500', amount_paid: '30000', payments: [{ amount: '30000.00', method: 'CASH', cash_from: 'OFFICE' }] });

    const percent = computeBill(18_040_000_000n, { ...EMPTY_BILL_FORM, discountType: 'PERCENT', discount: '2', charges: '300' });
    expect(percent.sums.discount).toBe(360_800_000n); // 2% of 18,040 = 360.80
    expect(percent.sums.total).toBe(17_979_200_000n);
    expect(percent.input).toMatchObject({ discount_type: 'PERCENT', discount_value: '2', amount_paid: '0', payments: [] });
  });

  it('checks the rules of 5.1 before sending', () => {
    const items = 1_000_000_000n; // Rs 1,000
    expect(computeBill(items, { ...EMPTY_BILL_FORM, discount: '1000' }).errors.discount).toMatch(/less than the items amount/);
    expect(computeBill(items, { ...EMPTY_BILL_FORM, discountType: 'PERCENT', discount: '100.5' }).errors.discount).toMatch(/over 100/);
    expect(computeBill(items, { ...EMPTY_BILL_FORM, tax: '1.234' }).errors.tax).toMatch(/2 decimals/);
    // The whole bill may be given, more than it not; a part says where it came from.
    expect(computeBill(items, { ...EMPTY_BILL_FORM, parts: [cash(1, '600'), cash(2, '400.01')] }).errors.paid).toMatch(/zyada nahi ho sakta/);
    expect(computeBill(items, { ...EMPTY_BILL_FORM, parts: [cash(1, '600'), cash(2, '400')] }).input).toMatchObject({ amount_paid: '1000' });
    expect(computeBill(items, { ...EMPTY_BILL_FORM, parts: [newPart(1, '500')] }).errors.parts?.parts[1]).toEqual({ cashFrom: 'Galla ya Office cash chunein.' });
    const wallet: PartDraft = { ...newPart(2, '100'), method: 'BANK', accountId: 'wallet-1', reference: 'TRX 1' };
    expect(computeBill(items, { ...EMPTY_BILL_FORM, parts: [newPart(1), wallet] }, ACCOUNTS).input?.payments).toEqual([{ amount: '100.00', method: 'BANK', account_id: 'wallet-1', reference: 'TRX 1' }]);
    expect(computeBill(items, { ...EMPTY_BILL_FORM, parts: [{ ...wallet, method: 'CHEQUE' }] }, ACCOUNTS).errors.parts?.parts[2]).toEqual({ accountId: 'Khata chunein.' });
  });

  it('rounds half away from zero and formats Rs and GR numbers', () => {
    expect(roundToPaisa(1_005_000n)).toBe(1_010_000n);
    expect(formatRs(52_760_500_000n)).toBe('Rs 52,760.50');
    expect(formatRs(53_260_000_000n)).toBe('Rs 53,260');
    expect(formatGrNumber(245)).toBe('GR-000245');
    expect(formatGrNumber('GR-000245')).toBe('GR-000245');
  });
});

describe('Receive goods with the purchase bill (F-1)', () => {
  it('shows the line amount and the live sums, and sends the bill block', async () => {
    renderPage(WITH_BILL);
    const { dialog, line } = await openFilled();
    expect(within(line).getByTestId('line-amount')).toHaveTextContent('Rs 10,800');
    const panel = within(dialog).getByRole('region', { name: 'Bill ka hisaab' });
    expect(within(panel).getByTestId('bill-items')).toHaveTextContent('Rs 10,800');

    await userEvent.selectOptions(within(panel).getByRole('combobox', { name: 'Discount type' }), 'PERCENT');
    await userEvent.type(within(panel).getByLabelText('Discount (%)'), '10');
    await userEvent.type(within(panel).getByLabelText('Tax (GST)'), '500');
    await userEvent.type(within(panel).getByLabelText('Kiraya / doosre kharche'), '300');
    expect(within(panel).getByText('= Rs 1,080')).toBeInTheDocument();
    expect(within(panel).getByTestId('bill-total')).toHaveTextContent('Rs 10,520');

    const money = within(within(dialog).getByRole('region', { name: 'Abhi kitna paisa diya' }));
    expect(await within(dialog).findByTestId('supplier-balance')).toHaveTextContent('Rs 22,760');
    expect(api.getSupplierBalance).toHaveBeenCalledWith(AL_REHMAN.id);
    expect(within(dialog).getByTestId('bill-balance')).toHaveTextContent('Rs 10,520');

    // Two parts: Galla (with the cashier's hint) and a wallet transfer, which needs its number.
    await userEvent.type(money.getByLabelText('Raqam (Rs)'), '2,000');
    await userEvent.selectOptions(money.getByLabelText('Kahan se'), 'COUNTER');
    expect(money.getByText('Galle se diya hai to cashier apni shift mein Cash out bhi likhe.')).toBeInTheDocument();
    await userEvent.click(money.getByRole('button', { name: 'Aur hissa' }));
    const second = within(money.getByRole('group', { name: 'Hissa 2' }));
    await userEvent.selectOptions(second.getByLabelText('Tareeqa'), 'BANK');
    await userEvent.type(second.getByLabelText('Raqam (Rs)'), '3000');
    await userEvent.selectOptions(second.getByLabelText('Kis khate se'), 'wallet-1');
    expect(within(dialog).getByTestId('bill-paid')).toHaveTextContent('Rs 5,000');
    expect(within(dialog).getByText('Abhi diya (2 hisse)')).toBeInTheDocument();
    expect(within(dialog).getByTestId('bill-balance')).toHaveTextContent('Rs 5,520');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await second.findByText('Transaction number likhein.')).toBeInTheDocument();
    expect(api.createReceipt).not.toHaveBeenCalled();
    await userEvent.type(second.getByLabelText('Transaction number'), 'TRX 88107');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createReceipt).mock.calls[0]![0].bill).toEqual({
      discount_type: 'PERCENT',
      discount_value: '10',
      tax_amount: '500',
      other_charges: '300',
      amount_paid: '5000',
      payments: [{ amount: '2000.00', method: 'CASH', cash_from: 'COUNTER' }, { amount: '3000.00', method: 'BANK', account_id: 'wallet-1', reference: 'TRX 88107' }],
    });
  });

  it('left empty the whole bill goes on credit; more than the bill is refused; a part can be taken away', async () => {
    renderPage(WITH_BILL);
    const { dialog } = await openFilled();
    const money = within(within(dialog).getByRole('region', { name: 'Abhi kitna paisa diya' }));
    await userEvent.type(money.getByLabelText('Raqam (Rs)'), '10801');
    await userEvent.selectOptions(money.getByLabelText('Kahan se'), 'OFFICE');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await money.findByText('Jitna diya woh bill ke total se zyada nahi ho sakta.')).toBeInTheDocument();
    expect(api.createReceipt).not.toHaveBeenCalled();
    await userEvent.click(money.getByRole('button', { name: 'Hissa 1 hatayein' }));
    expect(money.getByLabelText('Raqam (Rs)')).toHaveValue('');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createReceipt).mock.calls[0]![0].bill).toMatchObject({ amount_paid: '0', payments: [] });
  });

  it('a server refusal stands at its part, counted without the empty ones; the accounts can be read again', async () => {
    vi.mocked(api.getPaymentAccounts).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'x'));
    vi.mocked(api.createReceipt).mockRejectedValue(new ApiError(400, 'INVALID_BILL', 'x', undefined, { error: 'INVALID_BILL', reason: 'ACCOUNT_INVALID', part_no: 1 }));
    renderPage(WITH_BILL);
    const { dialog } = await openFilled();
    const money = within(within(dialog).getByRole('region', { name: 'Abhi kitna paisa diya' }));
    await userEvent.click(await money.findByRole('button', { name: 'Dobara layein' }));
    await userEvent.click(money.getByRole('button', { name: 'Aur hissa' }));
    const second = within(money.getByRole('group', { name: 'Hissa 2' }));
    await userEvent.type(second.getByLabelText('Raqam (Rs)'), '100');
    await userEvent.selectOptions(second.getByLabelText('Tareeqa'), 'CHEQUE');
    // A wallet writes no cheque.
    await waitFor(() => expect(within(second.getByLabelText('Kis khate se')).getAllByRole('option')).toHaveLength(2));
    await userEvent.selectOptions(second.getByLabelText('Kis khate se'), 'bank-1');
    await userEvent.type(second.getByLabelText('Cheque number'), 'CHQ 9');
    expect(within(dialog).getByText(/tab tak us ki raqam bhi supplier ke udhaar mein rehti hai/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await second.findByText(/Yeh khata ab chalu nahi/)).toBeInTheDocument();
    expect(second.getByLabelText('Kis khate se')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows a server INVALID_BILL reason on its field', async () => {
    vi.mocked(api.createReceipt).mockRejectedValue(
      new ApiError(400, 'INVALID_BILL', 'Paid over total', undefined, { error: 'INVALID_BILL', reason: 'PAID_OVER_TOTAL' }),
    );
    renderPage(WITH_BILL);
    const { dialog } = await openFilled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await within(dialog).findByText(/zyada nahi ho sakta\. \(400 · INVALID_BILL\)/)).toBeInTheDocument();
  });

  it('hides the supplier balance without either balance code (Mahir 4.4); below zero it reads "Supplier se lena hai"', async () => {
    const view = renderPage([...STORE_KEEPER, 'purchase.view']);
    const { dialog } = await openFilled();
    expect(within(dialog).getByRole('region', { name: 'Abhi kitna paisa diya' })).toBeInTheDocument();
    expect(within(dialog).queryByTestId('supplier-balance')).not.toBeInTheDocument();
    expect(api.getSupplierBalance).not.toHaveBeenCalled();
    view.unmount();

    vi.mocked(api.getSupplierBalance).mockResolvedValue('-3200.00');
    renderPage(WITH_BILL);
    const second = await openFilled();
    expect(await within(second.dialog).findByText('Supplier se lena hai Rs 3,200')).toBeInTheDocument();
  });

  it('without purchase.view: no panel, no files, no bill block and no balance read (zero bill on the server)', async () => {
    vi.mocked(api.createReceipt).mockResolvedValue({ ...RECEIPT_DIRECT_DETAIL, id: 'rcpt-new' });
    renderPage(STORE_KEEPER);
    const { dialog, line } = await openFilled();
    expect(within(line).getByTestId('line-amount')).toHaveTextContent('Rs 10,800');
    expect(within(dialog).queryByRole('region', { name: 'Bill ka hisaab' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Abhi kitna paisa diya' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Bill ki photo' })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await waitFor(() => expect(api.createReceipt).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createReceipt).mock.calls[0]![0]).not.toHaveProperty('bill');
    expect(api.getSupplierBalance).not.toHaveBeenCalled();
  });

  it('uploads the chosen files right after the save', async () => {
    vi.mocked(api.uploadBillFile).mockResolvedValue({ id: 'f-9', media_type: 'application/pdf', size_bytes: 4, created_at: '2026-12-19T06:00:00Z', uploaded_by_name: 'Asad Ali' });
    renderPage(WITH_BILL);
    const { dialog } = await openFilled();
    const pdf = new File(['%PDF-1.4 %%EOF'], 'bill.pdf', { type: 'application/pdf' });
    await userEvent.upload(within(dialog).getByLabelText('Choose bill files'), pdf);
    expect(within(dialog).getByRole('list', { name: 'Chosen bill files' })).toHaveTextContent('bill.pdf');
    expect(api.uploadBillFile).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    await screen.findByText('Goods received');
    expect(api.uploadBillFile).toHaveBeenCalledTimes(1);
    const [billId, body, mediaType, key] = vi.mocked(api.uploadBillFile).mock.calls[0]!;
    expect(billId).toBe('bill-1');
    expect(body).toBe(pdf);
    expect(mediaType).toBe('application/pdf');
    expect(key).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(screen.queryByText('Photo not saved — add it from the bill')).not.toBeInTheDocument();
  });

  it('keeps the bill saved and says so when an upload fails', async () => {
    vi.mocked(api.uploadBillFile).mockRejectedValue(new ApiError(503, 'BILL_FILE_STORAGE_UNAVAILABLE', 'no folder'));
    renderPage(WITH_BILL);
    const { dialog } = await openFilled();
    await userEvent.upload(within(dialog).getByLabelText('Choose bill files'), new File(['%PDF-1.4'], 'bill.pdf', { type: 'application/pdf' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save receipt' }));
    expect(await screen.findByText('Photo not saved — add it from the bill')).toBeInTheDocument();
    expect(screen.getByText(/cannot store bill files right now/)).toBeInTheDocument();
    expect(await screen.findByText('Goods received')).toBeInTheDocument();
    expect(api.createReceipt).toHaveBeenCalledTimes(1);
  });

  it('refuses a sixth file and a non-photo file before sending', async () => {
    renderPage(WITH_BILL);
    const { dialog } = await openFilled();
    const input = within(dialog).getByLabelText('Choose bill files');
    const pdfs = Array.from({ length: 6 }, (_, index) => new File(['%PDF'], `b${index}.pdf`, { type: 'application/pdf' }));
    await userEvent.upload(input, pdfs);
    expect(within(dialog).getAllByRole('button', { name: /^Remove b\d\.pdf$/ })).toHaveLength(5);
    expect(within(dialog).getByText('A bill can have at most 5 files.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Lagao' })).toBeDisabled();
  });
});

describe('Receipt detail with the bill (F-2)', () => {
  async function openDetail(permissions: string[]) {
    vi.mocked(api.getReceipt).mockResolvedValue(DETAIL_WITH_BILL);
    renderPage(permissions);
    await userEvent.click(await screen.findByRole('button', { name: 'View receipt from Al-Rehman Traders, 08 Dec 2026' }));
    const dialog = screen.getByRole('dialog');
    const lines = await within(dialog).findByRole('table', { name: 'Receipt lines' });
    return { dialog, lines };
  }

  it('shows the bill, payment status, amounts, shares and the landed unit cost from the server', async () => {
    const { dialog, lines } = await openDetail(WITH_COST);
    const bill = within(dialog).getByRole('region', { name: 'Purchase bill' });
    expect(bill).toHaveTextContent('GR-000245');
    expect(bill).toHaveTextContent('Bill totalRs 39,302');
    expect(bill).toHaveTextContent('Us waqt kuch diya');
    expect(bill).not.toHaveTextContent('Baqaya');
    const parts = within(bill).getByRole('table', { name: 'Maal lete waqt diya' });
    expect(parts).toHaveTextContent('1CashGalla27,000Lag gaya, 19 Dec');
    expect(parts).toHaveTextContent('2ChequeBank AlifCHQ 13,000Clear hona baqi');
    for (const name of ['Amount', 'Discount share', 'Tax share', 'Charges share', 'Asal qeemat / unit']) {
      expect(within(lines).getByRole('columnheader', { name })).toBeInTheDocument();
    }
    const rows = within(lines).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('Rs 10,800');
    expect(rows[1]).toHaveTextContent('Rs 271.34');
    expect(rows[1]).toHaveTextContent('333.26');
  });

  it('has no landed column without item.cost.view, but keeps the bill for purchase.view', async () => {
    const { dialog, lines } = await openDetail(WITH_BILL);
    expect(within(dialog).getByRole('region', { name: 'Purchase bill' })).toBeInTheDocument();
    expect(within(lines).queryByRole('columnheader', { name: 'Asal qeemat / unit' })).not.toBeInTheDocument();
    expect(within(lines).getByRole('columnheader', { name: 'Discount share' })).toBeInTheDocument();
  });

  it('lists the files and adds a photo, updating the list in place', async () => {
    vi.mocked(api.uploadBillFile).mockResolvedValue({ id: 'f-2', media_type: 'application/pdf', size_bytes: 10, created_at: '2026-12-19T07:00:00Z', uploaded_by_name: 'Asad Ali' });
    const { dialog } = await openDetail(WITH_BILL);
    const files = within(dialog).getByRole('region', { name: 'Bill files' });
    expect(within(files).getByRole('button', { name: 'Download GR-000245-1 (PDF)' })).toBeInTheDocument();
    await userEvent.upload(within(files).getByLabelText('Choose bill files to add'), new File(['%PDF'], 'second.pdf', { type: 'application/pdf' }));
    expect(await within(files).findByRole('button', { name: 'Download GR-000245-2 (PDF)' })).toBeInTheDocument();
    expect(api.uploadBillFile).toHaveBeenCalledWith('bill-1', expect.any(File), 'application/pdf', expect.any(String));
    expect(api.getReceipt).toHaveBeenCalledTimes(1);
  });

  it('shows no bill block, files or shares when the server sent no bill (no purchase.view)', async () => {
    vi.mocked(api.getReceipt).mockResolvedValue(RECEIPT_DIRECT_DETAIL);
    renderPage(STORE_KEEPER);
    await userEvent.click(await screen.findByRole('button', { name: 'View receipt from Al-Rehman Traders, 08 Dec 2026' }));
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByRole('table', { name: 'Receipt lines' });
    expect(within(dialog).queryByRole('region', { name: 'Purchase bill' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: 'Bill files' })).not.toBeInTheDocument();
  });
});
