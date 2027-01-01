import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dispatchLiveData } from '../../../lib/live';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { PosPage } from '../order/PosPage';
import { PENDING_SEND_KEY } from '../order/send-store';
import { AUTO_PRINT_KEY, PRINT_ROOT_ID } from '../pay/receipt/print';
import type { PosStart } from '../types';
import { createdOrder, posStart } from './pos2-fixtures';
import {
  ALI,
  bill,
  creditRequest,
  customer,
  GST_EXCL,
  json,
  MY_SHIFT,
  orderRow,
  paidOrder,
  payRoutes,
  payStart,
  receipt,
} from './pos3-fixtures';

/* The Counter with POS-3 (docs/engineering/pos-3-contract.md 13.2 – 13.5, 14.3) against the contract's shapes: only fetch is stubbed. */

type Stub = ReturnType<typeof stubApi>;

function headersOf(stub: Stub, method: string, path: string): Record<string, string>[] {
  return stub.fetchMock.mock.calls
    .filter(([input, init]) => {
      const url = new URL(String(input), 'http://localhost');
      return `${(init as RequestInit | undefined)?.method ?? 'GET'} ${url.pathname}` === `${method} ${path}`;
    })
    .map(([, init]) => ((init as RequestInit).headers ?? {}) as Record<string, string>);
}

function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart()) {
  return stubApi(payRoutes(routes, start));
}

async function openCounter(role: 'CASHIER' | 'MANAGER' | 'OWNER' = 'CASHIER') {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role, route: '/pos' });
  await screen.findByTestId('tile-a1');
  return user;
}

const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });
async function addPepsi(user: ReturnType<typeof userEvent.setup>, times = 1) {
  await user.click(category(/^Drinks/));
  for (let i = 0; i < times; i += 1) await user.click(screen.getByTestId('tile-a2'));
}
const payDialog = () => screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
const cashGiven = () => within(payDialog()).getByLabelText('Amount given');

let printSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Pay & Send and the pay dialog (13.3, 13.4)', () => {
  // Mahir slice 1.1: Send sits left and Pay & Send right in every type; the filled (default) one follows the type.
  it('cart buttons per order type: Takeaway has Pay & Send filled; Dine-in and Delivery have Quick Order filled (PKQ-113)', async () => {
    stub();
    const user = await openCounter();
    await addPepsi(user);
    const cart = screen.getByRole('complementary', { name: 'Cart' });
    // Mahir 1.7 (F-5): Send & Print and (pay-first types) Cash & Send sit in a row above them; neither is filled.
    const sendNames = () => within(cart).getAllByRole('button').filter(button => /Send|Quick Order/.test(button.textContent ?? ''));
    const takeaway = sendNames();
    expect(takeaway.map(button => button.getAttribute('aria-keyshortcuts') ?? '')).toEqual(['Control+Shift+Enter', 'F9', 'Control+Enter', '']);
    expect(takeaway.map(button => button.textContent)).toEqual(['Send & PrintCtrl+Shift+Enter', 'Cash & SendF9', 'Quick OrderCtrl+Enter', 'Pay & Send']);
    expect(takeaway[3]).toHaveClass('bg-pos-pay!');
    expect(takeaway.slice(0, 3).filter(button => button.classList.contains('bg-pos-pay!'))).toHaveLength(0);
    await user.selectOptions(within(cart).getByRole('combobox', { name: 'Order type' }), 'DINE_IN');
    const dineIn = sendNames();
    expect(dineIn.map(button => button.textContent)).toEqual(['Send & PrintCtrl+Shift+Enter', 'Quick OrderCtrl+Enter', 'Pay & Send']);
    expect(dineIn[1]).toHaveClass('bg-pos-pay!');
    expect(dineIn[2]).not.toHaveClass('bg-pos-pay!');
  });

  it('without a shift: Pay & Send is disabled with "Open your shift to take payments"; Quick Order still works; the chip opens the shift dialog', async () => {
    stub({}, payStart({ my_shift: null, counters: [{ id: 'k1', name: 'POS 1', open_shift: null }, { id: 'k2', name: 'POS 2', open_shift: { cashier_name: 'Ali' } }] }));
    const user = await openCounter();
    expect(screen.getByTestId('shift-chip')).toHaveTextContent('No shift — Open shift');
    await addPepsi(user);
    expect(screen.getByRole('button', { name: 'Pay & Send' })).toBeDisabled();
    expect(screen.getByTestId('pay-blocked-hint')).toHaveTextContent('Open your shift to take payments.');
    expect(screen.getByRole('button', { name: 'Quick Order' })).toBeEnabled();

    await user.click(screen.getByTestId('shift-chip'));
    const dialog = screen.getByRole('dialog', { name: 'Open shift' });
    // A counter with an open shift is disabled and named.
    expect(within(dialog).getByRole('button', { name: /POS 2/ })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /POS 2/ })).toHaveTextContent('Open: Ali');
    expect(within(dialog).getByRole('button', { name: 'POS 1' })).toBeEnabled();
  });

  it('with a shift the chip says "Shift open · POS 1 · since …" and links to My shift', async () => {
    stub();
    await openCounter();
    const chip = screen.getByTestId('shift-chip');
    expect(chip).toHaveTextContent(/^Shift open · POS 1 · since \d\d:\d\d$/);
    expect(chip).toHaveAttribute('href', '/pos/shift');
  });

  it('opens from the cart with no request; cash: quick buttons and the change shown large; one POST with an Idempotency-Key; the result panel shows the change and prints the receipt once', async () => {
    const api = stub({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill({ total: '240.00', change_due: '760.00' }), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user, 2);
    const before = api.fetchMock.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    expect(api.fetchMock.mock.calls.length).toBe(before);
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 240');
    expect(within(payDialog()).queryByTestId('pay-tax')).not.toBeInTheDocument();
    expect(cashGiven()).toHaveFocus();
    const quick = within(within(payDialog()).getByRole('group', { name: 'Quick amounts' })).getAllByRole('button').map(button => button.textContent);
    expect(quick).toEqual(['Exact', 'Rs 300', 'Rs 500', 'Rs 1,000', 'Rs 5,000']);
    const pay = within(payDialog()).getByRole('button', { name: 'Pay Rs 240 & Send' });
    expect(pay).toBeDisabled();
    await user.click(within(payDialog()).getByRole('button', { name: 'Rs 1,000' }));
    expect(within(payDialog()).getByTestId('change-due')).toHaveTextContent('Change due Rs 760');
    await user.click(pay);

    expect(await screen.findByTestId('give-change')).toHaveTextContent('Give change Rs 760');
    expect(screen.getByTestId('pay-result')).toHaveTextContent('Paid · Bill 1201 · Token 23');
    const posts = api.calls('POST', '/api/pos/orders/pay-and-send');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({
      pos_counter_id: 'k1', order_type: 'TAKEAWAY', expected_total: '240.00',
      payment: { expected_bill_total: '240.00', parts: [{ method_id: 'm-cash', amount: '240.00', tendered: '1000.00' }] },
    });
    expect(headersOf(api, 'POST', '/api/pos/orders/pay-and-send')[0]!['Idempotency-Key']).toMatch(IDEMPOTENCY_KEY_PATTERN);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(document.getElementById(PRINT_ROOT_ID)).toBeNull();
    // The cart is empty; nothing kept for a retry.
    expect(within(screen.getByRole('complementary', { name: 'Cart' })).queryAllByTestId(/^cart-line-/)).toHaveLength(0);
    expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
  });

  it('Enter pays when the plan is valid (keyboard); "Print receipt after payment" off prints nothing', async () => {
    localStorage.setItem(AUTO_PRINT_KEY, 'off');
    const api = stub({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.type(cashGiven(), '500{Enter}');
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')).toHaveLength(1);
    // The drawer figure is read again after this Counter's own sale (no live row arrived here).
    await waitFor(() => expect(api.calls('GET', '/api/pos/shifts/current').length).toBeGreaterThanOrEqual(2));
    expect(printSpy).not.toHaveBeenCalled();
  });

  it('QA MINOR-2 (21): Enter on the "Paid" panel is Next customer; the Enter that paid and a held key do not close it', async () => {
    localStorage.setItem(AUTO_PRINT_KEY, 'off');
    const api = stub({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.type(cashGiven(), '500{Enter}');
    await screen.findByTestId('pay-result');
    // The Enter that paid did not also close the result panel.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(screen.getByTestId('pay-result')).toBeInTheDocument();
    // Auto-repeat of a held Enter is ignored.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter', repeat: true });
    expect(screen.getByTestId('pay-result')).toBeInTheDocument();
    // A fresh Enter: Next customer (the dialog closes once; nothing else is sent).
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')).toHaveLength(1);
  });

  it('QA MINOR-2 (21): Enter on a focused "Print receipt" button prints, it is not Next customer', async () => {
    localStorage.setItem(AUTO_PRINT_KEY, 'off');
    stub({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.type(cashGiven(), '500{Enter}');
    await screen.findByTestId('pay-result');
    within(payDialog()).getByRole('button', { name: 'Print receipt' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('pay-result')).toBeInTheDocument();
  });

  it('400 VALIDATION_ERROR on a payment part (an unknown method id, contract 18.2 item 10) keeps the dialog open and re-reads the methods', async () => {
    const api = stub({
      'POST /api/pos/orders/pay-and-send': () =>
        json({ error: 'VALIDATION_ERROR', message: 'Invalid', issues: [{ path: ['payment', 'parts', 0, 'method_id'], message: 'Unknown payment method' }] }, 400),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.click(within(payDialog()).getByRole('button', { name: 'Exact' }));
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' }));
    expect(await within(payDialog()).findByTestId('pay-error')).toHaveTextContent('Unknown payment method');
    await waitFor(() => expect(api.calls('GET', '/api/pos/start')).toHaveLength(2));
    // The cart is still there (nothing was sent).
    expect(within(screen.getByRole('complementary', { name: 'Cart' })).queryAllByTestId(/^cart-line-/)).toHaveLength(1);
  });

  it('the tax line and total come from money.ts (5.1) when tax is on', async () => {
    stub({}, payStart({ bill_settings: GST_EXCL }));
    const user = await openCounter();
    await addPepsi(user);
    expect(screen.getByTestId('cart-tax')).toHaveTextContent('GST 16%19.20');
    expect(screen.getByTestId('cart-total')).toHaveTextContent('139.20');
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    expect(within(payDialog()).getByTestId('pay-tax')).toHaveTextContent('GST 16%19.20');
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 139.20');
  });

  it('split: + Add method puts the uncovered amount into the new part, the cash part takes the rest; Pay is blocked until Σ = total; the card reference is required', async () => {
    const api = stub({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user, 5); // 600
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.click(within(payDialog()).getByRole('button', { name: '+ Add method' }));
    const adder = within(payDialog()).getByRole('group', { name: 'Add method' });
    // At most one cash part: Cash is not offered again.
    expect(within(adder).queryByRole('button', { name: 'Cash' })).not.toBeInTheDocument();
    await user.click(within(adder).getByRole('button', { name: 'Card' }));
    const card = within(payDialog()).getByTestId('pay-part-CARD');
    expect(within(card).getByTestId('reference-required')).toBeInTheDocument();
    expect(within(card).getByLabelText('Card amount')).toHaveValue('600.00');
    await user.clear(within(card).getByLabelText('Card amount'));
    await user.type(within(card).getByLabelText('Card amount'), '400');
    expect(within(within(payDialog()).getByTestId('pay-part-CASH')).getByLabelText('Cash amount')).toHaveValue('200');
    await user.type(cashGiven(), '200');
    expect(within(payDialog()).getByRole('button', { name: 'Pay Rs 600 & Send' })).toBeDisabled();
    expect(within(payDialog()).getByTestId('pay-blocked')).toHaveTextContent('Card needs a reference.');
    await user.type(within(card).getByLabelText(/Reference/), '4321');
    // The cashier types the cash amount himself: Remaining shows and Pay waits.
    const cashAmount = within(within(payDialog()).getByTestId('pay-part-CASH')).getByLabelText('Cash amount');
    await user.clear(cashAmount);
    await user.type(cashAmount, '150');
    expect(within(payDialog()).getByTestId('pay-remaining')).toHaveTextContent('Remaining Rs 50');
    expect(within(payDialog()).getByRole('button', { name: 'Pay Rs 600 & Send' })).toBeDisabled();
    await user.clear(cashAmount);
    await user.type(cashAmount, '200');
    expect(within(payDialog()).getByTestId('pay-remaining')).toHaveTextContent('Remaining Rs 0');
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 600 & Send' }));
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')[0]!.body).toMatchObject({
      payment: {
        expected_bill_total: '600.00',
        parts: [
          { method_id: 'm-cash', amount: '200.00', tendered: '200.00' },
          { method_id: 'm-card', amount: '400.00', reference: '4321' },
        ],
      },
    });
  });

  it('a network error shows Retry with the same key and body; a change of the parts makes a new key', async () => {
    let attempt = 0;
    const api = stub({
      'POST /api/pos/orders/pay-and-send': () => {
        attempt += 1;
        if (attempt <= 2) throw new TypeError('Failed to fetch');
        return json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201);
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.click(within(payDialog()).getByRole('button', { name: 'Exact' }));
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' }));
    await within(payDialog()).findByRole('button', { name: 'Retry' });
    expect(JSON.parse(sessionStorage.getItem(PENDING_SEND_KEY) ?? '{}')).toMatchObject({ kind: 'PAY_AND_SEND' });
    await user.click(within(payDialog()).getByRole('button', { name: 'Retry' }));
    await within(payDialog()).findByRole('button', { name: 'Retry' });
    const keys = headersOf(api, 'POST', '/api/pos/orders/pay-and-send').map(headers => headers['Idempotency-Key']);
    const bodies = api.calls('POST', '/api/pos/orders/pay-and-send').map(call => call.body);
    expect(keys[1]).toBe(keys[0]);
    expect(bodies[1]).toEqual(bodies[0]);
    // The parts change: the failed payment is dropped and the next Pay has a new key.
    await user.click(within(payDialog()).getByRole('button', { name: 'Rs 200' }));
    expect(within(payDialog()).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' }));
    await screen.findByTestId('pay-result');
    const after = headersOf(api, 'POST', '/api/pos/orders/pay-and-send').map(headers => headers['Idempotency-Key']);
    expect(after).toHaveLength(3);
    expect(after[2]).not.toBe(keys[0]);
  });

  it('409 BILL_TOTAL_CHANGED shows the new total, keeps the parts, re-reads the start data and pays with a new key', async () => {
    let attempt = 0;
    const api = stub({
      'POST /api/pos/orders/pay-and-send': () => {
        attempt += 1;
        if (attempt === 1) {
          return apiError(409, 'BILL_TOTAL_CHANGED', 'changed', {
            subtotal: '120.00', tax: { mode: 'EXCLUSIVE', rate: '16.00', label: 'GST', amount: '19.20' }, total: '139.20', bill_settings: GST_EXCL,
          });
        }
        return json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201);
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.type(cashGiven(), '500');
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' }));
    expect(await within(payDialog()).findByTestId('pay-error')).toHaveTextContent('The bill total changed');
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 139.20');
    expect(cashGiven()).toHaveValue('500');
    await waitFor(() => expect(api.calls('GET', '/api/pos/start')).toHaveLength(2));
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 139.20 & Send' }));
    await screen.findByTestId('pay-result');
    const keys = headersOf(api, 'POST', '/api/pos/orders/pay-and-send').map(headers => headers['Idempotency-Key']);
    expect(keys[1]).not.toBe(keys[0]);
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')[1]!.body).toMatchObject({ payment: { expected_bill_total: '139.20' } });
  });

  it('credit: the picker shows the available credit; over it the amount warns "approval needed"; 409 CREDIT_LIMIT_EXCEEDED gives the three choices and "Ask for approval" re-sends with REQUEST_APPROVAL', async () => {
    let attempt = 0;
    const api = stub({
      'GET /api/pos/customers': () => json([ALI]),
      'POST /api/pos/orders/pay-and-send': () => {
        attempt += 1;
        if (attempt === 1) return apiError(409, 'CREDIT_LIMIT_EXCEEDED', 'over', { customer: ALI, credit_amount: '1200.00', over_by: '800.00', can_request_approval: true });
        return json({ order: createdOrder({ payment_state: 'APPROVAL_PENDING', live_version: '30' }), bill: null, receipt: null, credit_request: creditRequest({ parts: [{ method_name: 'Credit (udhaar)', method_kind: 'CREDIT', amount: '1200.00', tendered: null, reference: null }], credit_amount: '1200.00', bill_total: '1200.00', over_by: '800.00' }) }, 201);
      },
    });
    const user = await openCounter();
    await addPepsi(user, 10); // 1,200
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.click(within(within(payDialog()).getByRole('group', { name: 'Pay by' })).getByRole('button', { name: 'Credit (udhaar)' }));
    await user.type(within(payDialog()).getByLabelText('Credit customer (phone or name)'), '0300');
    const option = await within(payDialog()).findByRole('button', { name: /Ali Traders · 0300-1234567 · Available Rs 400/ });
    expect(api.calls('GET', '/api/pos/customers')[0]!.url.searchParams.get('credit_allowed')).toBe('true');
    await user.click(option);
    expect(within(payDialog()).getByTestId('over-limit-warning')).toHaveTextContent('Over the limit by Rs 800 — approval needed');
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 1,200 & Send' }));

    const panel = await within(payDialog()).findByTestId('over-limit-panel');
    expect(panel).toHaveTextContent('Over the limit by Rs 800 (outstanding Rs 600, limit Rs 1,000)');
    expect(within(payDialog()).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(payDialog()).getByRole('button', { name: 'Pay by cash / card instead' })).toBeInTheDocument();
    await user.type(within(panel).getByLabelText('Note for the approver (optional)'), 'Pays on Friday');
    await user.click(within(payDialog()).getByRole('button', { name: 'Ask for approval' }));

    const waiting = await within(payDialog()).findByTestId('waiting-panel');
    expect(waiting).toHaveTextContent('Waiting for approval — CR-12 (Ali Traders, Rs 1,200)');
    expect(waiting).toHaveTextContent('The kitchen has the order');
    // No cash part in this plan: no "keep the cash aside" line.
    expect(within(waiting).queryByTestId('cash-aside')).not.toBeInTheDocument();
    const posts = api.calls('POST', '/api/pos/orders/pay-and-send');
    expect(posts[1]!.body).toMatchObject({ payment: { credit_over_limit: 'REQUEST_APPROVAL', credit_note: 'Pays on Friday', parts: [{ method_id: 'm-credit', customer_id: 'cu1', amount: '1200.00' }] } });
    const keys = headersOf(api, 'POST', '/api/pos/orders/pay-and-send').map(headers => headers['Idempotency-Key']);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('the waiting panel keeps the cash aside with a cash part; it closes on a POS_ORDER PAID row (reads the bill, prints) ', async () => {
    const api = stub({
      'POST /api/pos/orders/o2/payments': () =>
        json({ credit_request: creditRequest({ order_id: 'o2' }), order: orderRow({ id: 'o2', payment_state: 'APPROVAL_PENDING', live_version: '30' }) }, 202),
      'GET /api/pos/orders/o2/bill': () =>
        nextBillIsPaid() ? json({ bill: bill({ order_id: 'o2', approved_by_name: 'Imran Ahmed', change_due: '0.00' }), receipt: receipt() }) : json({ bill: null, receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, total: '1700.00', subtotal: '1700.00', payments: [] }) }),
      'GET /api/pos/customers': () => json([customer({ available_credit: '400.00' })]),
      'GET /api/pos/orders/unpaid': () => json([]),
    });
    let billReads = 0;
    function nextBillIsPaid() {
      billReads += 1;
      return billReads > 1;
    }
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    await act(async () => {});
    await user.click(await screen.findByRole('button', { name: 'Pay Table T4' }));
    await within(payDialog()).findByTestId('pay-total');
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 1,700');
    await user.click(within(payDialog()).getByRole('button', { name: '+ Add method' }));
    await user.click(within(within(payDialog()).getByRole('group', { name: 'Add method' })).getByRole('button', { name: 'Credit (udhaar)' }));
    const creditPart = within(payDialog()).getByTestId('pay-part-CREDIT');
    await user.clear(within(creditPart).getByLabelText('Credit (udhaar) amount'));
    await user.type(within(creditPart).getByLabelText('Credit (udhaar) amount'), '1100');
    await user.type(within(creditPart).getByLabelText('Credit customer (phone or name)'), 'Ali');
    await user.click(await within(payDialog()).findByRole('button', { name: /Ali Traders/ }));
    await user.click(within(payDialog()).getByRole('button', { name: 'Exact' }));
    // The server answers 202 (the request waits): the plan had 600 in cash.
    api.fetchMock.mockClear();
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 1,700' }));
    const waiting = await within(payDialog()).findByTestId('waiting-panel');
    expect(within(waiting).getByTestId('cash-aside')).toHaveTextContent("Keep the customer's cash Rs 600 aside — give it back if rejected");

    act(() => {
      dispatchLiveData({ type: 'POS_ORDER', id: 'o2', version: '31', op: 'UPSERT', fields: { ...orderRow({ id: 'o2', payment_state: 'PAID', live_version: '31' }) } as unknown as Record<string, unknown> });
    });
    expect(await screen.findByTestId('pay-result')).toHaveTextContent('Paid · Bill 1201');
    expect(screen.getByTestId('pay-result')).toHaveTextContent('Credit approved by Imran Ahmed');
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
  });

  it('a POS_ORDER UNPAID row shows the rejection with its note and "Give back Rs 600 or take it as the payment"', async () => {
    stub({
      'POST /api/pos/orders/pay-and-send': () =>
        json({ order: createdOrder({ payment_state: 'APPROVAL_PENDING', live_version: '30' }), bill: null, receipt: null, credit_request: creditRequest() }, 201),
      'GET /api/pos/credit-requests/cr12': () => json(creditRequest({ status: 'REJECTED', decided_by_name: 'Imran Ahmed', decided_at: '2026-12-13T12:10:00.000Z', decision_note: 'Too much this month' })),
      'GET /api/pos/customers': () => json([ALI]),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Pay & Send' }));
    await user.click(within(within(payDialog()).getByRole('group', { name: 'Pay by' })).getByRole('button', { name: 'Credit (udhaar)' }));
    await user.type(within(payDialog()).getByLabelText('Credit customer (phone or name)'), 'Ali');
    await user.click(await within(payDialog()).findByRole('button', { name: /Ali Traders/ }));
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' }));
    await within(payDialog()).findByTestId('waiting-panel');
    act(() => {
      dispatchLiveData({ type: 'POS_ORDER', id: 'o9', version: '31', op: 'UPSERT', fields: { ...orderRow({ id: 'o9', order_number: 1043, token_no: 23, payment_state: 'UNPAID', live_version: '31' }) } as unknown as Record<string, unknown> });
    });
    const rejected = await within(payDialog()).findByTestId('rejected-panel');
    expect(rejected).toHaveTextContent('Not approved by Imran Ahmed: Too much this month');
    expect(within(rejected).getByTestId('cash-give-back')).toHaveTextContent('Give back Rs 600 or take it as the payment');
    expect(within(payDialog()).getByRole('button', { name: 'Take payment (cash / card)' })).toBeInTheDocument();
  });
});

describe('Quick Order prints nothing at the counter (PKQ-113, contract 13, Q-1)', () => {
  it('"Quick Order" of a takeaway with a token sends once unpaid and prints no token slip, even with automatic printing on', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(screen.getByRole('button', { name: 'Quick Order' }));
    await waitFor(() => expect(within(screen.getByRole('complementary', { name: 'Cart' })).queryAllByTestId(/^cart-line-/)).toHaveLength(0));
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).not.toHaveProperty('payment');
    expect(printSpy).not.toHaveBeenCalled();
    expect(document.getElementById(PRINT_ROOT_ID)?.textContent ?? '').toBe('');
  });
});

describe('the board: Unpaid tab, badges, paid orders (13.5)', () => {
  it('Unpaid (n) lists unpaid and waiting orders; a row arriving PAID leaves, a new unpaid order enters (live)', async () => {
    const pending = orderRow({ id: 'o5', order_number: 1030, token_no: 10, kitchen_status: 'DONE', payment_state: 'APPROVAL_PENDING', live_version: '5', done_at: '2026-12-13T10:00:00.000Z' });
    const api = stub({ 'GET /api/pos/orders/unpaid': () => json([pending]) });
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    expect(screen.getByTestId('board-count-UNPAID')).toHaveTextContent('(3)');
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    // Counter v2 Part 1: the board is a table (one header row).
    const table = await screen.findByRole('table', { name: 'Unpaid orders' });
    expect(api.calls('GET', '/api/pos/orders/unpaid')).toHaveLength(1);
    expect(within(table).getAllByRole('row')).toHaveLength(5);
    expect(within(screen.getByTestId('board-row-o5')).getByText('Waiting for approval')).toBeInTheDocument();
    expect(within(screen.getByTestId('board-row-o1')).getByText('Unpaid')).toBeInTheDocument();
    expect(screen.getByTestId('board-count-UNPAID')).toHaveTextContent('(4)');

    act(() => {
      dispatchLiveData({ type: 'POS_ORDER', id: 'o1', version: '40', op: 'UPSERT', fields: { ...orderRow({ id: 'o1', order_number: 1041, token_no: 21, payment_state: 'PAID', live_version: '40' }) } as unknown as Record<string, unknown> });
      dispatchLiveData({ type: 'POS_ORDER', id: 'o7', version: '41', op: 'UPSERT', fields: { ...orderRow({ id: 'o7', order_number: 1050, token_no: 30, payment_state: 'UNPAID', live_version: '41' }) } as unknown as Record<string, unknown> });
    });
    expect(screen.queryByTestId('board-row-o1')).not.toBeInTheDocument();
    expect(screen.getByTestId('board-row-o7')).toBeInTheDocument();
    expect(screen.getByTestId('board-count-UNPAID')).toHaveTextContent('(4)');
  });

  it('a paid order: no Add items, "Paid — take a new order for the extra item", payments and Reprint (DUPLICATE)', async () => {
    const paid = paidOrder({ id: 'o1', order_number: 1041, token_no: 21 });
    const api = stub(
      {
        'GET /api/pos/orders/o1': () => json(paid),
        'GET /api/pos/orders/o1/bill': () => json({ bill: bill({ order_id: 'o1' }), receipt: receipt() }),
        'POST /api/pos/bills/b1201/reprint': () => json({ bill: bill({ reprint_count: 2 }), receipt: receipt({ duplicate: true, reprint_no: 2 }) }),
      },
      payStart({ board: { in_kitchen: [orderRow({ id: 'o1', order_number: 1041, token_no: 21, payment_state: 'PAID' })], ready: [], truncated: false } }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    expect(within(screen.getByTestId('board-row-o1')).getByText('Paid')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    const block = await within(detail).findByTestId('payment-block');
    expect(within(detail).queryByRole('button', { name: 'Add items' })).not.toBeInTheDocument();
    expect(block).toHaveTextContent('Paid — take a new order for the extra item.');
    expect(await within(block).findByText(/Cash 850 · change 150/)).toBeInTheDocument();
    await user.click(within(block).getByRole('button', { name: 'Reprint' }));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/pos/bills/b1201/reprint')).toHaveLength(1);
  });

  it('21 (MINOR-3): without customer.view the order detail shows "Credit approval: <status>" from the reduced request; a paid credit bill lists the part without a customer', async () => {
    const reduced = { id: 'cr12', request_number: 12, status: 'PENDING' as const };
    stub(
      {
        'GET /api/pos/orders/o1': () => json({ ...createdOrder({ id: 'o1', order_number: 1041, token_no: 21 }), payment_state: 'APPROVAL_PENDING', bill: null, credit_request: reduced }),
        'GET /api/pos/orders/o1/bill': () => json({ bill: null, receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [] }) }),
        'GET /api/pos/orders/o2': () => json(paidOrder({ id: 'o2', order_number: 1042, token_no: 22, credit_request: { ...reduced, status: 'CANCELLED' } })),
        'GET /api/pos/orders/o2/bill': () => {
          const paid = bill({ order_id: 'o2' });
          const parts = paid.payments.map(part => {
            const reduced = { ...part, method_name: 'Credit (udhaar)', method_kind: 'CREDIT' as const, tendered: null, change_due: null };
            delete reduced.customer; // left out for a caller without customer.view
            return reduced;
          });
          const { credit: _credit, ...reduced } = receipt();
          void _credit;
          return json({ bill: { ...paid, payments: parts, change_due: '0.00' }, receipt: reduced });
        },
      },
      payStart({
        board: {
          in_kitchen: [
            orderRow({ id: 'o1', order_number: 1041, token_no: 21, payment_state: 'APPROVAL_PENDING' }),
            orderRow({ id: 'o2', order_number: 1042, token_no: 22, payment_state: 'PAID' }),
          ],
          ready: [], truncated: false,
        },
      }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    expect(await within(detail).findByTestId('detail-request')).toHaveTextContent('Credit approval: Waiting (CR-12)');
    await user.click(within(detail).getByRole('button', { name: 'Close dialog' }));
    await user.click(screen.getByRole('button', { name: 'Open Token 22, order 1042' }));
    const paid = await screen.findByRole('dialog', { name: 'Token 22 · #1042' });
    const payments = await within(paid).findByRole('list', { name: 'Payments' });
    expect(payments).toHaveTextContent('Credit (udhaar)');
    expect(within(paid).queryByTestId('detail-request')).not.toBeInTheDocument();
  });

  it('an unpaid order: Pay opens the pay dialog with one bill read; "Print bill (unpaid)" prints the UNPAID BILL', async () => {
    const api = stub({
      'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21 })),
      'GET /api/pos/orders/o1/bill': () => json({ bill: null, receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [], total: '1440.00', subtotal: '1440.00' }) }),
      // POS-5 (pos-5-contract 6.15): every unpaid-bill print is recorded through its own route.
      'POST /api/pos/orders/o1/unpaid-bill/print': () => json({ receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [], total: '1440.00', subtotal: '1440.00' }) }),
    });
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    const block = await within(detail).findByTestId('payment-block');
    await user.click(within(block).getByRole('button', { name: /Print bill \(unpaid\)/ }));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    await user.click(within(block).getByRole('button', { name: 'Pay' }));
    expect(await within(payDialog()).findByTestId('pay-total')).toHaveTextContent('Rs 1,440');
    expect(api.calls('POST', '/api/pos/orders/o1/unpaid-bill/print')).toHaveLength(1);
    expect(api.calls('GET', '/api/pos/orders/o1/bill')).toHaveLength(1);
  });

  it('Close day lists all three blockers: not Done, unpaid (Pay), open shifts ("Ask a Manager")', async () => {
    stub({
      'GET /api/pos/days': () => json([posStart().day]),
      'POST /api/pos/days/day1/close': () =>
        apiError(409, 'DAY_HAS_OPEN_ORDERS', 'open', {
          blockers: {
            open_orders: { count: 1, orders: [orderRow({ id: 'o1', order_number: 1041, token_no: 21, items_total: '1000.00', grand_total: '1150.00' })] },
            unpaid_orders: { count: 1, orders: [orderRow({ id: 'o3', order_number: 1039, token_no: 19, kitchen_status: 'DONE', order_type: 'DELIVERY', items_total: '2400.00', grand_total: '2550.00' })] },
            // 21 (N-2): another cashier's cash out total is null for a closer without pos.shift.manage.
            open_shifts: [MY_SHIFT, { ...MY_SHIFT, id: 'sh2', cashier_id: 'user-ali', cashier_name: 'Ali', counter_name: 'POS 2', cash_out_total: null }],
          },
        }),
    });
    const user = await openCounter();
    await user.click(screen.getByRole('button', { name: 'Close day' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the day?' });
    await user.click(within(dialog).getByRole('button', { name: 'Close day' }));
    expect(await within(dialog).findByRole('list', { name: 'Orders not Done' })).toHaveTextContent('Token 21 · #1041');
    const unpaid = within(dialog).getByRole('list', { name: 'Unpaid orders' });
    // The bill's amount, with the delivery charge (2,400 + 150), in both lists.
    expect(within(dialog).getByRole('list', { name: 'Orders not Done' })).toHaveTextContent('· 1,150');
    expect(unpaid).toHaveTextContent('· 2,550');
    expect(unpaid).not.toHaveTextContent('2,400');
    expect(within(unpaid).getByRole('button', { name: 'Pay Token 19 · #1039' })).toBeInTheDocument();
    const shifts = within(dialog).getByRole('region', { name: 'Open shifts' });
    expect(within(shifts).getByRole('link', { name: 'Close my shift' })).toHaveAttribute('href', '/pos/shift');
    expect(shifts).toHaveTextContent("Ask a Manager to close Ali's shift");
  });
});
