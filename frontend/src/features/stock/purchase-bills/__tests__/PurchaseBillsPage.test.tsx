import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../../lib/api-client';
import { karachiToday } from '../../../../lib/format';
import { renderWithAuth } from '../../../../test/auth';
import { stubMatchMedia } from '../../../../test/media';
import * as stockApi from '../../api';
import { LOCATIONS } from '../../__tests__/fixtures';
import * as receivingApi from '../../receiving/api';
import { AL_REHMAN, RECEIPT_DIRECT_DETAIL, SUPPLIERS } from '../../receiving/__tests__/fixtures';
import * as api from '../api';
import { PURCHASE_BILL_COLUMNS, PurchaseBillsPage } from '../PurchaseBillsPage';
import type { PurchaseBillSummary } from '../types';

vi.mock('../api');
vi.mock('../../api');
vi.mock('../../receiving/api');

/** Mahir 4.2 F-3 (contract 5.3, D-8). */
const VIEWER = ['receipt.view', 'purchase.view', 'supplier.view', 'item.view', 'location.view'];

function bill(id: string, overrides: Partial<PurchaseBillSummary> = {}): PurchaseBillSummary {
  return {
    bill_id: id,
    receipt_id: `rcpt-${id}`,
    gr_number: 245,
    receipt_date: '2026-12-19',
    supplier_id: AL_REHMAN.id,
    supplier_name: AL_REHMAN.name,
    supplier_bill_no: '8812',
    location_name: 'Main Store',
    po_number: null,
    line_count: 3,
    items_amount: '53260.000000',
    discount_amount: '1000.00',
    tax_amount: '0.00',
    other_charges: '500.00',
    bill_total: '52760.00',
    amount_paid: '30000.00',
    balance: '22760.00',
    payment_status: 'PARTLY',
    file_count: 1,
    ...overrides,
  };
}

const ROWS = [
  bill('b1'),
  bill('b2', { gr_number: 244, payment_status: 'UNPAID', amount_paid: '0.00', balance: '17979.00', bill_total: '17979.00', file_count: 0 }),
];
const TOTALS = { month_total: '641300.00', we_owe: '364750.00', without_files: 4 };

const BALANCES = [...VIEWER, 'supplier.balance.view'];

function renderPage(permissions: string[] = VIEWER) {
  return renderWithAuth(<PurchaseBillsPage />, { route: '/stock/purchase-bills', permissions });
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(api.listPurchaseBillPage).mockResolvedValue({ rows: ROWS, nextCursor: null, totals: TOTALS });
  vi.mocked(receivingApi.listSuppliers).mockResolvedValue(SUPPLIERS);
  vi.mocked(stockApi.listLocations).mockResolvedValue(LOCATIONS);
});

afterEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe('Purchase bills page', () => {
  it('is absent without purchase.view', () => {
    renderPage(['receipt.view', 'supplier.view']);
    expect(screen.getByText("You don't have access to Purchase bills")).toBeInTheDocument();
    expect(api.listPurchaseBillPage).not.toHaveBeenCalled();
  });

  it('the amount columns are never narrower than a lakh with paisa (they were cut at 1366 px)', () => {
    const min = (id: string) => PURCHASE_BILL_COLUMNS.find(column => column.id === id)!.minWidth;
    for (const id of ['tax', 'paid', 'returned']) expect(min(id)).toBeGreaterThanOrEqual(104);
    for (const id of ['discount', 'charges']) expect(min(id)).toBeGreaterThanOrEqual(96);
    expect(min('items')).toBeGreaterThanOrEqual(116);
    expect(min('total')).toBeGreaterThanOrEqual(124);
  });

  it('shows the tiles, the columns and each bill with what was given at receiving and its photo', async () => {
    renderPage(BALANCES);
    const table = await screen.findByRole('table', { name: 'Purchase bills' });
    const tiles = screen.getByLabelText('Purchase bills summary');
    expect(tiles).toHaveTextContent('Is mahine ki khareedRs 641,300');
    // Mahir 4.4: the Supplier balances figure; the tile opens that page.
    expect(tiles).toHaveTextContent('Suppliers ka baqayaRs 364,750');
    expect(within(tiles).getByRole('link', { name: /Suppliers ka baqaya Rs 364,750/ })).toHaveAttribute('href', '/supplier-balances');
    expect(tiles).toHaveTextContent('Bina photo ke bills4');
    for (const name of ['GR no.', 'Date', 'Supplier', 'Bill no.', 'Items', 'Discount', 'Tax', 'Kiraya', 'Total', 'Maal lete waqt diya', 'Returned', 'Status', 'Photo']) {
      expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    }
    for (const name of ['Baqaya', 'Net baqaya', 'Diya']) expect(within(table).queryByRole('columnheader', { name })).not.toBeInTheDocument();
    const first = screen.getByTestId('bill-row-b1');
    expect(first).toHaveTextContent('GR-000245');
    expect(first).toHaveTextContent('52,760');
    expect(first).toHaveTextContent('Us waqt kuch diya');
    expect(first).toHaveTextContent('Hai');
    const second = screen.getByTestId('bill-row-b2');
    expect(second).toHaveTextContent('Us waqt kuch nahi diya');
    expect(second).toHaveTextContent('Nahi');
    // First page: this month, with the summary.
    const month = `${karachiToday().slice(0, 7)}-01`;
    expect(api.listPurchaseBillPage).toHaveBeenCalledWith({ date_from: month, limit: 50, summary: true });
  });

  it('sends the filters to the server', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Purchase bills' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Payment status' }), 'OPEN');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Supplier' }), AL_REHMAN.id);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Date' }), 'all');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Photo' }), 'no');
    await waitFor(() =>
      expect(api.listPurchaseBillPage).toHaveBeenLastCalledWith({ status: 'OPEN', supplier_id: AL_REHMAN.id, has_files: false, limit: 50, summary: true }),
    );
  });

  it('shows an error with Try again', async () => {
    vi.mocked(api.listPurchaseBillPage).mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    renderPage();
    expect(await screen.findByText("Couldn't load purchase bills")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Purchase bills' })).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    vi.mocked(api.listPurchaseBillPage).mockResolvedValue({ rows: [], nextCursor: null, totals: TOTALS });
    renderPage();
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Date' }), 'all');
    expect(await screen.findByText('No purchase bills yet')).toBeInTheDocument();
  });

  it('opens the receipt with its bill from a row', async () => {
    vi.mocked(receivingApi.getReceipt).mockResolvedValue({
      ...RECEIPT_DIRECT_DETAIL,
      bill: {
        id: 'b1',
        gr_number: 245,
        items_amount: '53260.000000',
        discount_type: 'AMOUNT',
        discount_value: '1000.00',
        discount_amount: '1000.00',
        tax_amount: '0.00',
        other_charges: '500.00',
        bill_total: '52760.00',
        amount_paid: '30000.00',
        payments: [],
        payment_status: 'PARTLY',
        balance: '22760.00',
        files: [],
      },
    });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'View GR-000245 from Al-Rehman Traders' }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('region', { name: 'Purchase bill' })).toHaveTextContent('Bill totalRs 52,760');
    expect(receivingApi.getReceipt).toHaveBeenCalledWith('rcpt-b1');
  });

  it('offers "New purchase bill" only with receipt.create', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Purchase bills' });
    expect(screen.queryByRole('button', { name: 'New purchase bill' })).not.toBeInTheDocument();
  });

  it('hides the balance tile without supplier.balance.view (Mahir 4.4)', async () => {
    renderPage();
    await screen.findByRole('table', { name: 'Purchase bills' });
    expect(screen.getByLabelText('Purchase bills summary')).not.toHaveTextContent('Suppliers ka baqaya');
  });

  it('shows Returned and the state of a receiving cheque, and no balance per bill (Mahir 4.4, PKQ-157)', async () => {
    vi.mocked(api.listPurchaseBillPage).mockResolvedValue({
      rows: [
        bill('b1', { returned_value: '2760.00', net_balance: '20000.00', cheque_state: 'TO_CLEAR' }),
        bill('b2', { gr_number: 244, payment_status: 'PAID', balance: '0.00', returned_value: '1200.00', net_balance: '-1200.00', cheque_state: 'BOUNCED' }),
      ],
      nextCursor: null,
      totals: TOTALS,
    });
    renderPage();
    await screen.findByRole('table', { name: 'Purchase bills' });
    const first = screen.getByTestId('bill-row-b1');
    expect(first).toHaveTextContent('2,760');
    expect(first).toHaveTextContent('Cheque clear hona baqi');
    expect(first).not.toHaveTextContent('20,000');
    const second = screen.getByTestId('bill-row-b2');
    expect(second).toHaveTextContent('Us waqt poora diya');
    expect(second).toHaveTextContent('Cheque bounce');
    // Health check 2026-12-24, row 1: a bounced cheque gave nothing, so "poora diya" is not shown in green.
    expect(within(second).getByText('Us waqt poora diya').className).not.toContain('success');
    expect(second).not.toHaveTextContent('owes us');
  });
});
