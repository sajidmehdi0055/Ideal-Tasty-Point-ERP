import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { navSectionsFor } from '../../../app/shell/nav-items';
import { getBreadcrumb } from '../../../app/shell/breadcrumbs';
import { defaultPermissions } from '../../../test/permissions';
import { BillingSetupPage } from '../pay/BillingSetupPage';
import { BillReceipt, CollectionReceiptView, ShiftReport, TokenSlip } from '../pay/receipt/Receipts';
import { COLLECTION_RECEIPT, GST_EXCL, GST_INCL, json, METHODS, NO_TAX, receipt, shiftDetail } from './pos3-fixtures';

/* Receipts, token slip, collection receipt, shift report (10.3), Billing setup (13.10) and the POS-3 navigation (13.1). */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('receipts (10.3)', () => {
  it('the receipt: header, TOKEN big, Urdu lines right to left, deal parts without price, payments with change, footer (snapshot)', () => {
    const { container } = render(<BillReceipt receipt={receipt()} />);
    const token = screen.getByTestId('receipt-token');
    expect(token).toHaveTextContent('TOKEN 23');
    expect(token.style.fontSize).toBe('40px');
    const urdu = container.querySelectorAll('[lang="ur"]');
    expect(urdu.length).toBe(3);
    for (const node of urdu) expect(node).toHaveAttribute('dir', 'rtl');
    const part = container.querySelector('[data-kind="DEAL_PART"]')!;
    expect(part).toHaveTextContent('1 × Pizza: Chicken Tikka Pizza Medium');
    expect(part.textContent).not.toMatch(/0\.00|\b0\b$/);
    expect(screen.getByTestId('receipt-payments')).toHaveTextContent('Cash 1,000Change 150');
    expect(screen.queryByText(/GST/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('receipt-duplicate')).not.toBeInTheDocument();
    expect(container.firstChild).toMatchSnapshot();
  });

  it('the tax line only when the bill has tax: exclusive above the total, inclusive "Includes" below it', () => {
    const { unmount } = render(<BillReceipt receipt={receipt({ subtotal: '850.00', tax: { ...GST_EXCL.tax!, amount: '136.00' }, total: '986.00' })} />);
    expect(screen.getByText('GST 16%')).toBeInTheDocument();
    expect(screen.getByText('136')).toBeInTheDocument();
    unmount();
    render(<BillReceipt receipt={receipt({ subtotal: '1700.00', tax: { ...GST_INCL.tax!, amount: '234.48' }, total: '1700.00' })} />);
    expect(screen.getByText('Includes GST 16%')).toBeInTheDocument();
  });

  it('"DUPLICATE (2)" on a reprint; "UNPAID BILL — NOT A RECEIPT" without payments; dine-in shows TABLE', () => {
    const { unmount } = render(<BillReceipt receipt={receipt({ duplicate: true, reprint_no: 2 })} />);
    expect(screen.getByTestId('receipt-duplicate')).toHaveTextContent('DUPLICATE (2)');
    unmount();
    render(<BillReceipt receipt={receipt({ kind: 'UNPAID_BILL', bill_number: null, order_type: 'DINE_IN', token_no: null, table_name: 'T4', payments: [], paid_at: null })} />);
    expect(screen.getByTestId('receipt-unpaid')).toHaveTextContent('UNPAID BILL — NOT A RECEIPT');
    expect(screen.getByTestId('receipt-table')).toHaveTextContent('TABLE T4');
    expect(screen.queryByTestId('receipt-payments')).not.toBeInTheDocument();
  });

  it('a credit part: the outstanding as of that bill, "Approved by", the customer signature line; an advance that covered it reads "Advance left"', () => {
    const credit = { customer_name: 'Ali Traders', customer_phone: '0300-1234567', outstanding_after: '2300.00', advance_after: '0.00', approved_by_name: 'Imran Ahmed' };
    const { unmount } = render(<BillReceipt receipt={receipt({ credit, payments: [{ method_name: 'Credit (udhaar)', method_kind: 'CREDIT', amount: '1700.00', reference: null, tendered: null, change_due: null, customer_name: 'Ali Traders' }] })} />);
    const block = screen.getByTestId('receipt-credit');
    expect(block).toHaveTextContent('Outstanding after this bill: 2,300');
    expect(block).toHaveTextContent('Approved by Imran Ahmed');
    expect(screen.getByTestId('receipt-signature')).toHaveTextContent('Customer signature');
    expect(screen.getByTestId('receipt-payments')).toHaveTextContent('Credit (udhaar) — Ali Traders');
    unmount();
    render(<BillReceipt receipt={receipt({ credit: { ...credit, outstanding_after: '0.00', advance_after: '150.00', approved_by_name: null } })} />);
    expect(screen.getByTestId('receipt-credit')).toHaveTextContent('Outstanding 0 · Advance left Rs 150');
  });

  it('21 (MINOR-3): a receipt for a caller without customer.view (no `credit`, no customer name) prints without the credit block', () => {
    const { credit: _credit, ...reduced } = receipt({ payments: [{ method_name: 'Credit (udhaar)', method_kind: 'CREDIT', amount: '1700.00', reference: null, tendered: null, change_due: null, customer_name: null }] });
    void _credit;
    render(<BillReceipt receipt={reduced} />);
    expect(screen.queryByTestId('receipt-credit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('receipt-signature')).not.toBeInTheDocument();
    expect(screen.getByTestId('receipt-payments')).toHaveTextContent('Credit (udhaar)1,700');
    expect(screen.getByTestId('receipt-payments').textContent).not.toContain('—');
  });

  it('POS-4 13.3 / 19.2 item 17: a bill paid through a rider receipt prints "Received from rider Imran · Rider receipt 45"', () => {
    const { rerender } = render(<BillReceipt receipt={receipt({ rider_name: 'Imran', rider_receipt_number: 45 })} />);
    expect(screen.getByTestId('receipt-rider')).toHaveTextContent('Received from rider Imran · Rider receipt 45');
    rerender(<BillReceipt receipt={receipt()} />);
    expect(screen.queryByTestId('receipt-rider')).not.toBeInTheDocument();
  });

  it('the token slip: the token at 56 px, order and "Not paid" — no items, no prices', () => {
    render(<TokenSlip token={{ token_no: 23, table_name: null, order_number: 1043, order_type: 'TAKEAWAY', created_at: '2026-12-13T12:00:00.000Z' }} />);
    const slip = screen.getByTestId('token-slip');
    expect(slip).toHaveTextContent('TOKEN 23');
    expect(slip).toHaveTextContent('Order #1043 · Takeaway');
    expect(slip).toHaveTextContent('Not paid');
    expect(slip.textContent).not.toMatch(/Pepsi|Pizza|Rs|\d,\d{3}/);
    expect((slip.firstChild as HTMLElement).style.fontSize).toBe('56px');
  });

  it('the collection receipt shows "Outstanding 0 · Advance Rs 300"; the shift report has the difference and its reason', () => {
    render(<CollectionReceiptView receipt={COLLECTION_RECEIPT} />);
    expect(screen.getByTestId('collection-receipt')).toHaveTextContent('Payment received — Collection 45');
    expect(screen.getByTestId('collection-balance')).toHaveTextContent('Outstanding 0 · Advance Rs 300');
    render(<ShiftReport shift={shiftDetail({ status: 'CLOSED', expected_cash: '20150.00', counted_cash: '20100.00', cash_difference: '-50.00', close_note: 'Gave extra change', closed_at: '2026-12-13T16:00:00.000Z', closed_by_name: 'Sana Riaz' })} />);
    const report = screen.getByTestId('shift-report');
    expect(report).toHaveTextContent('Difference−50');
    expect(report).toHaveTextContent('Reason: Gave extra change');
    expect(report).toHaveTextContent('Cash out 200: Milk bought');
  });
});

describe('Billing setup (13.10)', () => {
  // Mahir 11.3 (approved design): "Exclusive" is "Added to the price", "Rate (%)" is the cash and the digital rate, the warning is in Roman Urdu.
  it('No tax by default; choosing a tax warns that every new bill changes, asks to confirm, and the preview shows the tax line', async () => {
    const api = stubApi({
      'GET /api/pos/bill-settings': () => json(NO_TAX),
      'GET /api/pos/payment-methods': () => json(METHODS),
      'PUT /api/pos/bill-settings': () => json(GST_EXCL),
    });
    const user = userEvent.setup();
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    expect(await screen.findByRole('radio', { name: /No tax/ })).toHaveAttribute('aria-checked', 'true');
    const preview = screen.getByTestId('receipt-preview');
    expect(within(preview).getAllByTestId('receipt-text')[0]).toHaveTextContent('Ideal Tasty Point');
    expect(within(preview).queryByText(/GST/)).not.toBeInTheDocument();
    // Cash cannot be switched off.
    await user.click(screen.getByRole('button', { name: 'Edit Cash' }));
    expect(screen.getByText('Cash is always on: every counter takes cash.')).toBeInTheDocument();
    await user.click(within(screen.getByRole('dialog', { name: 'Edit Cash' })).getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('radio', { name: /Added to the price/ }));
    await user.type(screen.getByLabelText(/^Cash rate/), '16');
    expect(screen.getByTestId('tax-warning')).toHaveTextContent('Is se har naye bill ka total badlega.');
    expect(within(preview).getByText('GST 16%')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save billing settings' }));
    expect(screen.getByTestId('tax-confirm')).toHaveTextContent('GST 16.00% will be added to every new bill');
    expect(api.calls('PUT', '/api/pos/bill-settings')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Yes, save' }));
    await waitFor(() => expect(api.calls('PUT', '/api/pos/bill-settings')).toHaveLength(1));
    expect(api.calls('PUT', '/api/pos/bill-settings')[0]!.body).toEqual({ ...NO_TAX, tax: { mode: 'EXCLUSIVE', rate: '16.00', digital_rate: '16.00', label: 'GST' } });
  });
});

describe('Billing setup: receipt text lines (21, N-4)', () => {
  it('a header of 9 lines says "At most 8 lines." and cannot be saved; blank-line runs count once and are saved collapsed', async () => {
    const api = stubApi({
      'GET /api/pos/bill-settings': () => json({ ...NO_TAX, receipt_header: null }),
      'GET /api/pos/payment-methods': () => json(METHODS),
      'PUT /api/pos/bill-settings': () => json(NO_TAX),
    });
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    const header = await screen.findByLabelText(/^Header/);
    fireEvent.change(header, { target: { value: Array.from({ length: 9 }, (_, i) => `Line ${i + 1}`).join('\n') } });
    expect(await screen.findByText('At most 8 lines.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save billing settings' })).toBeDisabled();
    fireEvent.change(header, { target: { value: 'A\n\n\n\nB\n  \n\nC\nD\nE\nF' } });
    expect(screen.queryByText('At most 8 lines.')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save billing settings' }));
    await waitFor(() => expect(api.calls('PUT', '/api/pos/bill-settings')).toHaveLength(1));
    expect(api.calls('PUT', '/api/pos/bill-settings')[0]!.body).toMatchObject({ receipt_header: 'A\n\nB\n\nC\nD\nE\nF' });
  });
});

describe('POS-3 navigation (13.1)', () => {
  const itemsOf = (role: Parameters<typeof defaultPermissions>[0], category: string) =>
    navSectionsFor(defaultPermissions(role), role)
      .find(section => section.label === category)
      ?.items.map(item => item.label) ?? [];
  const posItems = (role: Parameters<typeof defaultPermissions>[0]) => itemsOf(role, 'POS');

  it('a Cashier sees Counter, My shift, Customers, Business days; Owner and Manager see every entry in order', () => {
    // POS-5 (pos-5-contract 14.1): Approvals (a Cashier: his own requests) and Day report (Owner / Manager).
    expect(posItems('CASHIER')).toEqual(['Counter', 'Hall status', 'Bookings', 'My shift', 'Business days', 'Approvals']);
    const all = ['Counter', 'Hall status', 'Bookings', 'My shift', 'Shifts', 'Business days', 'Approvals', 'Kitchen screens'];
    expect(posItems('OWNER')).toEqual(all);
    expect(posItems('MANAGER')).toEqual(all);
    expect(posItems('STATION')).toEqual([]);
    expect(posItems('KITCHEN')).toEqual([]);
    // UI-MENU-001: the entries that left POS for their own categories.
    const reports = ['Z-report', 'Registers', 'Daily pack', 'Sale report', 'Bill wise', 'Item sale', 'Category & department', 'Hourly sales', 'Cancellations', 'Discounts', 'Kitchen & delivery time', 'Waiter', 'Day report'];
    for (const role of ['OWNER', 'MANAGER'] as const) {
      expect(itemsOf(role, 'Customers')).toEqual(['Customers', 'Customer lists', 'Follow-up calls', 'Special days', 'CRM reports', 'Complaints', 'Reviews', 'Credit approvals']);
      expect(itemsOf(role, 'Delivery')).toEqual(['Riders', 'Rider hub']);
      expect(itemsOf(role, 'Sale reports')).toEqual(reports);
      expect(itemsOf(role, 'Settings')).toEqual(expect.arrayContaining(['POS setup', 'Billing setup', 'Delivery setup']));
    }
    expect(itemsOf('CASHIER', 'Customers')).toEqual(['Customers', 'Customer lists', 'Follow-up calls', 'Complaints', 'Reviews']);
    expect(itemsOf('CASHIER', 'Delivery')).toEqual(['Riders', 'Rider hub']);
    for (const category of ['Sale reports', 'Settings']) expect(itemsOf('CASHIER', category)).toEqual([]);
    for (const role of ['STATION', 'KITCHEN'] as const) {
      for (const category of ['Customers', 'Delivery', 'Sale reports', 'Settings']) expect(itemsOf(role, category)).toEqual([]);
    }
  });

  it('the new screens are lazy chunks (posOrder: My shift; posPay: Shifts, Customers, Credit approvals, Billing setup); the shell and the notifications never import POS statically', () => {
    const src = resolve(__dirname, '../../..');
    const routes = readFileSync(resolve(src, 'app/routes.ts'), 'utf8');
    expect(routes).toContain("posPay: () => import('../features/pos/pay')");
    expect(routes).toContain("PosMyShiftPage: screen('posOrder', 'MyShiftPage')");
    for (const name of ['ShiftsPage', 'CustomersPage', 'CreditApprovalsPage', 'BillingSetupPage']) expect(routes).toContain(`screen('posPay', '${name}')`);
    const app = readFileSync(resolve(src, 'App.tsx'), 'utf8');
    for (const path of ['/pos/shift', '/pos/shifts', '/pos/customers', '/pos/credit-approvals', '/pos/billing']) expect(app).toContain(`path="${path}"`);
    for (const file of ['features/notifications/NotificationRow.tsx', 'features/notifications/NotificationPage.tsx', 'features/notifications/types.ts', 'app/shell/nav-items.ts']) {
      const text = readFileSync(resolve(src, file), 'utf8');
      expect(text.split('\n').filter(line => /^import[^;]*features\/pos|^import[^;]*\.\.\/pos\//.test(line)), file).toEqual([]);
    }
  });

  it('breadcrumbs of the new screens', () => {
    expect(getBreadcrumb('/pos/shift')).toEqual({ title: 'My shift', crumbs: ['POS', 'My shift'] });
    expect(getBreadcrumb('/pos/credit-approvals')).toEqual({ title: 'Credit approvals', crumbs: ['Customers', 'Credit approvals'] });
    expect(getBreadcrumb('/pos/approvals')).toEqual({ title: 'Approvals', crumbs: ['POS', 'Approvals'] });
    expect(getBreadcrumb('/pos/reports/day')).toEqual({ title: 'Day report', crumbs: ['Sale reports', 'Day report'] });
    expect(getBreadcrumb('/pos/billing').title).toBe('Billing setup');
  });
});
