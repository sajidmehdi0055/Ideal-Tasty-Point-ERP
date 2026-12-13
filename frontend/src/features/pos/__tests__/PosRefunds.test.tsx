import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { renderWithAuth } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { lastRefundDate, RefundDialog, refundTooOld } from '../approvals/RefundDialog';
import { BillReceipt } from '../pay/receipt/Receipts';
import { RefundSlips } from '../pay/receipt/RefundSlip';
import { approvalRequest, paidBill, paidPos5Order, refundOf, refundReceipt } from './pos5-fixtures';
import { GST_EXCL, receipt, shiftDetail } from './pos3-fixtures';
import type { Bill } from '../types';

/* POS-5 refund of a paid bill (pos-5-contract 14.4, 13): bill 1201 = Cash 1 050 + Card 1 000 + Credit 500. */

/** Master addition (pos-5-contract 20 a): the payment parts carry their id and what earlier refunds took. */
function billWithIds(overrides: Partial<Bill> = {}): Bill {
  return paidBill(overrides);
}

const dialog = () => screen.getByTestId('refund-dialog').closest('dialog') as HTMLElement;
const part = (no: number) => within(dialog()).getByTestId(`refund-part-${no}`);
const amountOf = (no: number) => within(part(no)).getByLabelText('Refund (Rs)');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(mode: 'DIRECT' | 'REQUEST', { hasShift = true, bill = billWithIds(), routes = {} }: { hasShift?: boolean; bill?: Bill; routes?: Record<string, () => Response> } = {}) {
  const stub = stubApi({
    'GET /api/pos/orders/o9/bill': () => json({ bill, receipt: {} }),
    'GET /api/pos/shifts/current': () => json({ shift: shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '5465.00' } }) }),
    ...routes,
  });
  const onDone = vi.fn();
  const print = vi.fn<(node: ReactNode) => void>();
  renderWithAuth(<RefundDialog order={paidPos5Order()} mode={mode} hasShift={hasShift} openDate="2026-12-13" print={print} onDone={onDone} onClose={() => {}} />, {
    role: mode === 'DIRECT' ? 'MANAGER' : 'CASHIER',
  });
  return { stub, onDone, print, user: userEvent.setup({ advanceTimers: () => {} }) };
}

describe('Refund dialog (14.4)', () => {
  it('proposes credit first, then card, then cash, and refunds directly with the parts, a reference and the slip printed once', async () => {
    const answer = { refund: refundOf(), receipt: refundReceipt(), order: paidPos5Order() };
    const { stub, onDone, print, user } = open('DIRECT', { routes: { 'POST /api/pos/bills/b1201/refunds': () => json(answer, 201) } });
    await screen.findByTestId('refund-dialog');
    expect(within(dialog()).getByTestId('refundable')).toHaveTextContent('Refundable Rs 2,550');
    expect(amountOf(3)).toHaveValue('500.00');
    expect(amountOf(2)).toHaveValue('1000.00');
    expect(amountOf(1)).toHaveValue('1050.00');
    expect(await within(part(1)).findByText('From my drawer (Rs 5,465)')).toBeInTheDocument();
    await user.clear(amountOf(1));
    await user.clear(amountOf(3));
    await user.clear(amountOf(2));
    await user.type(amountOf(2), '200');
    await user.type(within(part(2)).getByLabelText('Reference (optional)'), '4321');
    await user.click(within(dialog()).getByRole('button', { name: 'Wrong item' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Refund' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'REFUNDED' })));
    expect(stub.calls('POST', '/api/pos/bills/b1201/refunds')[0]?.body).toEqual({
      parts: [{ payment_id: 'p2', amount: '200.00', payout_kind: 'CARD', reference: '4321' }],
      reason: 'Wrong item',
      expected_refundable: '2550.00',
    });
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('a part above what is left of it and cash above the drawer are refused on screen', async () => {
    const { stub, user } = open('DIRECT', {
      routes: { 'GET /api/pos/shifts/current': () => json({ shift: shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '1500.00' } }) }) },
    });
    await screen.findByTestId('refund-dialog');
    await within(part(1)).findByText('From my drawer (Rs 1,500)');
    await user.clear(amountOf(2));
    await user.type(amountOf(2), '1200');
    expect(within(part(2)).getByText(/Not more than Rs 1,000 \(left of this payment\)/)).toBeInTheDocument();
    await user.clear(amountOf(2));
    await user.click(within(part(2)).getByRole('checkbox', { name: 'Pay back in cash' }));
    expect(within(part(2)).getByText(/From my drawer \(Rs 1,500\) — recorded with your name and the reason/)).toBeInTheDocument();
    await user.type(amountOf(2), '1000');
    await user.clear(amountOf(3));
    await user.type(within(dialog()).getByLabelText(/^Reason/), 'Bad quality food');
    await user.click(within(dialog()).getByRole('button', { name: 'Refund' }));
    // Cash 1 050 + the card part paid out in cash 1 000 = 2 050, above the drawer's 1 500.
    expect(within(dialog()).getByText('Not more cash than your drawer holds (Rs 1,500).')).toBeInTheDocument();
    expect(within(dialog()).getByText(/Card \/ JazzCash refunded as cash/)).toBeInTheDocument();
    expect(stub.calls('POST', '/api/pos/bills/b1201/refunds')).toHaveLength(0);
  });

  it('a Cashier: "Pay back in cash" needs approval; the request names the payout (202); keep your shift open', async () => {
    const { stub, onDone, user } = open('REQUEST', {
      routes: {
        'GET /api/pos/shifts/current': () => json({ shift: shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '800.00' } }) }),
        'POST /api/pos/bills/b1201/refunds': () => json({ approval_request: approvalRequest({ kind: 'REFUND' }), order: paidPos5Order({ pending_approval: 'REFUND' }) }, 202),
      },
    });
    await screen.findByTestId('refund-dialog');
    await within(part(1)).findByText('From my drawer (Rs 800)');
    for (const no of [1, 2, 3]) await user.clear(amountOf(no));
    await user.click(within(part(2)).getByRole('checkbox', { name: 'Pay back in cash' }));
    expect(within(part(2)).getByText('Needs Manager / Owner approval')).toBeInTheDocument();
    await user.type(amountOf(2), '900');
    await user.type(within(dialog()).getByLabelText(/^Reason/), 'Customer complaint');
    await user.click(within(dialog()).getByRole('button', { name: 'Ask for approval' }));
    expect(within(dialog()).getByText('Not more cash than your drawer holds (Rs 800).')).toBeInTheDocument();
    await user.clear(amountOf(2));
    await user.type(amountOf(2), '500');
    expect(within(dialog()).getByText('Cash will be paid from your drawer when approved; keep your shift open.')).toBeInTheDocument();
    await user.click(within(dialog()).getByRole('button', { name: 'Ask for approval' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ASKED' })));
    expect(stub.calls('POST', '/api/pos/bills/b1201/refunds')[0]?.body).toMatchObject({ parts: [{ payment_id: 'p2', amount: '500.00', payout_kind: 'CASH' }] });
  });

  it('without an open shift the cash part is disabled; a credit part never offers cash', async () => {
    open('DIRECT', { hasShift: false });
    await screen.findByTestId('refund-dialog');
    expect(amountOf(1)).toBeDisabled();
    expect(within(part(1)).getByText('Open your shift to refund cash.')).toBeInTheDocument();
    expect(within(part(2)).getByRole('checkbox', { name: 'Pay back in cash' })).toBeDisabled();
    expect(within(part(3)).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(amountOf(1)).toHaveValue('');
  });

  it('items returned set the amount and are sent as the cancellation', async () => {
    const { stub, user } = open('DIRECT', { routes: { 'POST /api/pos/bills/b1201/refunds': () => json({ refund: refundOf(), receipt: refundReceipt(), order: paidPos5Order() }, 201) } });
    await screen.findByTestId('refund-dialog');
    await within(part(1)).findByText('From my drawer (Rs 5,465)');
    await user.click(within(dialog()).getByText('Items returned (optional)'));
    await user.click(within(within(dialog()).getByTestId('cancel-line-l1')).getByRole('button', { name: 'More: Cancel Pizza Large' }));
    expect(within(dialog()).getByTestId('refund-total')).toHaveTextContent('Refund Rs 850');
    await user.click(within(dialog()).getByRole('button', { name: 'Bad quality' }));
    // 20 c: the order is Done — the items returned need "Did the food come back to the counter?".
    await user.click(within(dialog()).getByRole('button', { name: 'Refund' }));
    expect(within(dialog()).getAllByText('Say whether the food came back.').length).toBeGreaterThan(0);
    expect(stub.calls('POST', '/api/pos/bills/b1201/refunds')).toHaveLength(0);
    await user.click(within(dialog()).getByRole('radio', { name: 'Yes — keep it as a spare' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Refund' }));
    await waitFor(() => expect(stub.calls('POST', '/api/pos/bills/b1201/refunds')).toHaveLength(1));
    expect(stub.calls('POST', '/api/pos/bills/b1201/refunds')[0]?.body).toMatchObject({
      parts: [{ payment_id: 'p2', amount: '350.00', payout_kind: 'CARD' }, { payment_id: 'p3', amount: '500.00', payout_kind: 'CREDIT' }],
      cancel: { scope: 'LINES', lines: [{ line_id: 'l1', quantity: 1 }], food_came_back: true },
    });
  });

  it('a bill older than 7 days shows the message and no Refund button (PKQ-67)', async () => {
    open('DIRECT', { bill: billWithIds({ paid_at: '2026-12-05T10:00:00.000Z' }) });
    expect(await screen.findByTestId('refund-too-old')).toHaveTextContent('Bills older than 7 days are not refunded (paid 2026-12-05; the last refund day was 2026-12-12).');
    expect(within(dialog()).queryByRole('button', { name: 'Refund' })).not.toBeInTheDocument();
    expect(lastRefundDate('2026-11-01')).toBe('2026-11-08');
    expect(refundTooOld('2026-12-06T10:00:00.000Z', '2026-12-13')).toBe(false);
  });

  it('REFUNDABLE_CHANGED shows the message and reads the bill again', async () => {
    const { stub, user } = open('DIRECT', { routes: { 'POST /api/pos/bills/b1201/refunds': () => apiError(409, 'REFUNDABLE_CHANGED', 'changed', { refundable: '2050.00', refunds: [] }) } });
    await screen.findByTestId('refund-dialog');
    await within(part(1)).findByText('From my drawer (Rs 5,465)');
    await user.click(within(dialog()).getByRole('button', { name: 'Charged twice' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Refund' }));
    expect(await within(dialog()).findByText(/Another refund of this bill was made meanwhile \(Rs 2,050 left\)/)).toBeInTheDocument();
    await waitFor(() => expect(stub.calls('GET', '/api/pos/orders/o9/bill')).toHaveLength(2));
  });

  it('shows what is left of each part after earlier refunds (refunded, 20 a) and never proposes more', async () => {
    const earlier = paidBill();
    const bill = { ...earlier, payments: earlier.payments.map(part => (part.part_no === 2 ? { ...part, refunded: '400.00' } : part)) };
    open('DIRECT', { bill });
    await screen.findByTestId('refund-dialog');
    expect(within(part(2)).getByText('Left Rs 600')).toBeInTheDocument();
    expect(amountOf(2)).toHaveValue('600.00');
  });
});

describe('Refund slip (13)', () => {
  it('prints two copies with the parts, "paid in cash" for a card part, the tax share and the credit line', () => {
    render(<RefundSlips receipt={refundReceipt({ parts: [{ method_name: 'Cash', amount: '300.00', reference: null, customer_name: null }, { method_name: 'Card', amount: '200.00', reference: null, customer_name: null }] })} payouts={refundOf().parts} />);
    const slips = screen.getAllByTestId('refund-slip');
    expect(slips.map(slip => slip.getAttribute('data-copy'))).toEqual(['CUSTOMER', 'SHOP']);
    expect(slips[0]).toHaveTextContent('REFUND 12');
    expect(slips[0]).toHaveTextContent('Bill 1201 · Order #1043 · Token 23');
    expect(within(slips[0]!).getByTestId('refund-parts')).toHaveTextContent('Card — paid in cash200');
    expect(slips[0]).toHaveTextContent('REFUND TOTALRs 500');
    expect(slips[0]).toHaveTextContent('Includes GSTRs 68.97');
    expect(slips[0]).toHaveTextContent('Ali Traders · outstanding now 0');
  });

  it('a reprint is one DUPLICATE', () => {
    render(<RefundSlips receipt={refundReceipt({ duplicate: true })} />);
    expect(screen.getAllByTestId('refund-slip')).toHaveLength(1);
    expect(screen.getByTestId('refund-duplicate')).toBeInTheDocument();
  });
});

describe('Bill receipt with POS-5 figures (13)', () => {
  it('prints the line and order discounts above the tax on the discounted base; no reason', () => {
    const tax = GST_EXCL.tax!;
    render(
      <BillReceipt
        receipt={receipt({
          subtotal: '1350.00', tax: { ...tax, amount: '180.00' }, total: '1305.00',
          discounts: [{ label: 'Discount · Pizza Large', amount: '100.00' }, { label: 'Discount 10 %', amount: '125.00' }],
        })}
      />,
    );
    const text = screen.getByTestId('receipt').textContent ?? '';
    expect(text).toContain('Subtotal1,350Discount · Pizza Large-100Discount 10 %-125GST 16%180TOTAL1,305');
    expect(text).not.toContain('Regular customer');
  });

  it('the unpaid bill shows "Cancelled items"; the paid receipt prints the subtotal as items − cancelled', () => {
    const { unmount } = render(<BillReceipt receipt={receipt({ kind: 'UNPAID_BILL', bill_number: null, subtotal: '3400.00', cancelled_total: '2550.00', total: '850.00', payments: [] })} />);
    expect(screen.getByTestId('receipt')).toHaveTextContent('Subtotal3,400Cancelled items-2,550');
    unmount();
    render(<BillReceipt receipt={receipt({ subtotal: '3400.00', cancelled_total: '2550.00', total: '850.00' })} />);
    expect(screen.getByTestId('receipt')).toHaveTextContent('Subtotal850');
    expect(screen.getByTestId('receipt')).not.toHaveTextContent('Cancelled items');
  });

  it('a reprint of a refunded bill: "REFUNDED" in full, "Refunded Rs 500 (Refund 12)" in part', () => {
    const { unmount } = render(<BillReceipt receipt={receipt({ duplicate: true, reprint_no: 1 })} refunds={{ total: '850.00', refunded_total: '850.00', refunds: [refundOf()] }} />);
    expect(screen.getByTestId('receipt-refunded')).toHaveTextContent('REFUNDED');
    unmount();
    render(<BillReceipt receipt={receipt({ duplicate: true, reprint_no: 2 })} refunds={{ total: '2550.00', refunded_total: '500.00', refunds: [refundOf()] }} />);
    expect(screen.getByTestId('receipt-refunded')).toHaveTextContent('Refunded Rs 500 (Refund 12)');
  });
});
