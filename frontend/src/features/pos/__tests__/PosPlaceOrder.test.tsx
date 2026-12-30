import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { PosPage } from '../order/PosPage';
import { PENDING_SEND_KEY } from '../order/send-store';
import { exactCashPlan } from '../pay/pay-plan';
import { AUTO_PRINT_KEY, PRINT_ROOT_ID } from '../pay/receipt/print';
import type { PosStart } from '../types';
import { createdOrder } from './pos2-fixtures';
import { bill, CARD, CASH, json, METHODS, paidOrder, payRoutes, payStart, receipt } from './pos3-fixtures';

/* Mahir slice 1.7 (docs/engineering/mahir-1.7-place-order-contract.md 9, frontend): Send & Print and Cash & Send; only fetch is stubbed. */

type Stub = ReturnType<typeof stubApi>;
type User = ReturnType<typeof userEvent.setup>;

const UNPAID_PRINT = 'POST /api/pos/orders/o9/unpaid-bill/print';
const unpaidReceipt = () => receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [], total: '1440.00', subtotal: '1440.00' });

function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart()) {
  return stubApi(payRoutes(routes, start));
}

function keysOf(api: Stub, path: string): string[] {
  return api.fetchMock.mock.calls
    .filter(([input, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}` === `POST ${path}`)
    .map(([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key'] ?? '');
}

async function openCounter(options: { permissions?: string[] } = {}) {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, options.permissions ? { permissions: options.permissions, route: '/pos' } : { role: 'CASHIER', route: '/pos' });
  await screen.findByTestId('tile-a1');
  return user;
}

const cart = () => screen.getByRole('complementary', { name: 'Cart' });
async function addPepsi(user: User) {
  await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
  await user.click(screen.getByTestId('tile-a2'));
}
const sendAndPrint = () => within(cart()).queryByRole('button', { name: 'Send & Print' });
const cashAndSend = () => within(cart()).queryByRole('button', { name: 'Cash & Send' });
const payDialog = () => screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
const cashGiven = () => within(payDialog()).getByLabelText('Amount given');
const pressCtrlShiftEnter = (user: User) => user.keyboard('{Control>}{Shift>}{Enter}{/Shift}{/Control}');
const pressCtrlEnter = (user: User) => user.keyboard('{Control>}{Enter}{/Control}');

let printSpy: ReturnType<typeof vi.spyOn>;
let printed: string[];
beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  printed = [];
  printSpy = vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(document.getElementById(PRINT_ROOT_ID)?.textContent ?? '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('exactCashPlan (F-7)', () => {
  it('one Cash part of the whole bill with the amount given = the total; paisa kept', () => {
    const [part, ...rest] = exactCashPlan('120.00', METHODS);
    expect(rest).toHaveLength(0);
    expect(part).toMatchObject({ kind: 'CASH', methodId: 'm-cash', auto: true, tendered: '120' });
    expect(exactCashPlan('120.50', METHODS)[0]).toMatchObject({ tendered: '120.50' });
    expect(exactCashPlan('1700.00', METHODS)[0]).toMatchObject({ tendered: '1700' });
  });

  it('without a Cash method it is the ordinary first plan (amount given empty); a total of 0 has no part', () => {
    expect(exactCashPlan('120.00', [CARD])).toEqual([expect.objectContaining({ kind: 'CARD', tendered: '' })]);
    expect(exactCashPlan('0.00', METHODS)).toEqual([]);
  });
});

describe('Send & Print (D-2, D-3, F-2, F-3)', () => {
  it('posts the same body as Send with an Idempotency-Key, then calls the print route once and prints the UNPAID BILL (no token slip)', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201), [UNPAID_PRINT]: () => json({ receipt: unpaidReceipt() }) });
    const user = await openCounter();
    await addPepsi(user);
    const button = sendAndPrint()!;
    expect(button).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+Enter');
    expect(button).toHaveTextContent('Ctrl+Shift+Enter');
    await user.click(button);
    await screen.findByText('Token 23 · #1043 sent');
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toEqual({
      pos_counter_id: 'k1', order_type: 'TAKEAWAY', menu_version: '58', expected_total: '120.00',
      lines: [{ kind: 'ITEM', size_id: 'b3', quantity: 1, expected_line_total: '120.00' }],
    });
    expect(keysOf(api, '/api/pos/orders')[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1);
    expect(printed[0]).toContain('UNPAID BILL');
    expect(printed[0]).not.toContain('Not paid');
    expect(sessionStorage.getItem(PENDING_SEND_KEY)).toBeNull();
    expect(within(screen.getByTestId('cart-lines')).getByText(/Abhi koi item nahi/)).toBeInTheDocument();
  });

  it('prints even when the device does not print automatically; Quick Order then prints nothing (PKQ-113)', async () => {
    localStorage.setItem(AUTO_PRINT_KEY, 'off');
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201), [UNPAID_PRINT]: () => json({ receipt: unpaidReceipt() }) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(sendAndPrint()!);
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(2));
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1);
  });

  it('Quick Order (PKQ-113, contract 13, Q-1) shows Ctrl+Enter, sends once, prints nothing (no token slip) and never calls the print route', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201), [UNPAID_PRINT]: () => json({ receipt: unpaidReceipt() }) });
    const user = await openCounter();
    await addPepsi(user);
    const quick = within(cart()).getByRole('button', { name: 'Quick Order' });
    expect(quick).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(quick).toHaveTextContent('Ctrl+Enter');
    await user.click(quick);
    await screen.findByText('Token 23 · #1043 sent');
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1);
    expect(printSpy).not.toHaveBeenCalled();
    expect(printed).toHaveLength(0);
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(0);
  });

  it('a print failure keeps the order sent: the cart empties, an error toast says so, no second create, nothing printed', async () => {
    const api = stub({
      'POST /api/pos/orders': () => json(createdOrder(), 201),
      [UNPAID_PRINT]: () => apiError(409, 'ORDER_CANCELLED', 'The order is cancelled'),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(sendAndPrint()!);
    expect(await screen.findByText(/^Token 23 · #1043 bhej diya gaya, lekin bill print nahi hua: .*Order detail se 'Print bill \(unpaid\)' karein\.$/)).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1);
    expect(printSpy).not.toHaveBeenCalled();
    expect(within(screen.getByTestId('cart-lines')).getByText(/Abhi koi item nahi/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry sending' })).not.toBeInTheDocument();
  });

  it('a send that did not arrive: the kept send carries printAfter; Retry uses the same key and body and prints after success', async () => {
    let attempt = 0;
    const api = stub({
      'POST /api/pos/orders': () => {
        attempt += 1;
        if (attempt === 1) throw new TypeError('Failed to fetch');
        return json(createdOrder(), 201);
      },
      [UNPAID_PRINT]: () => json({ receipt: unpaidReceipt() }),
    });
    const user = await openCounter();
    await addPepsi(user);
    await pressCtrlShiftEnter(user);
    await screen.findByRole('button', { name: 'Retry sending' });
    expect(JSON.parse(sessionStorage.getItem(PENDING_SEND_KEY) ?? '{}')).toMatchObject({ kind: 'CREATE', printAfter: true });
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Retry sending' }));
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    const keys = keysOf(api, '/api/pos/orders');
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(api.calls('POST', '/api/pos/orders')[1]!.body).toEqual(api.calls('POST', '/api/pos/orders')[0]!.body);
    expect(printed[0]).toContain('UNPAID BILL');
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1);
  });

  it.each([
    ['with printAfter prints the unpaid bill', true, 1],
    ['without printAfter (an older entry or a Quick Order) prints nothing', false, 0],
  ])('a send restored after a reload %s', async (_label, printAfter, prints) => {
    sessionStorage.setItem(PENDING_SEND_KEY, JSON.stringify({
      userId: 'user-cashier', branchId: 'branch-main', key: 'kept-key-1', kind: 'CREATE', orderId: null, label: 'New order',
      body: { pos_counter_id: 'k1', order_type: 'TAKEAWAY', menu_version: '58', expected_total: '120.00', lines: [{ kind: 'ITEM', size_id: 'b3', quantity: 1, expected_line_total: '120.00' }] },
      ...(printAfter ? { printAfter: true } : {}),
    }));
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201, { 'Idempotent-Replay': 'true' }), [UNPAID_PRINT]: () => json({ receipt: unpaidReceipt() }) });
    const user = await openCounter();
    await user.click(screen.getByRole('button', { name: 'Send again' }));
    await screen.findByText('Token 23 · #1043 sent');
    await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(prints));
    expect(keysOf(api, '/api/pos/orders')).toEqual(['kept-key-1']);
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(prints);
    if (printAfter) expect(printed[0]).toContain('UNPAID BILL');
    else expect(printed).toHaveLength(0);
  });

  it('is offered on Dine-in and Delivery too, not on Market Delivery (D-5): Ctrl+Shift+Enter there sends nothing', async () => {
    const api = stub();
    const user = await openCounter();
    await addPepsi(user);
    const type = within(cart()).getByRole('combobox', { name: 'Order type' });
    for (const value of ['DINE_IN', 'DELIVERY']) {
      await user.selectOptions(type, value);
      expect(sendAndPrint()).toBeInTheDocument();
    }
    await user.selectOptions(type, 'MARKET_DELIVERY');
    expect(sendAndPrint()).not.toBeInTheDocument();
    expect(cashAndSend()).not.toBeInTheDocument();
    await pressCtrlShiftEnter(user);
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('is not offered while adding items (D-6): Ctrl+Shift+Enter there sends nothing', async () => {
    const api = stub({ 'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, live_version: '10' })) });
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    await addPepsi(user);
    expect(within(cart()).getByRole('button', { name: 'Send added items' })).toBeEnabled();
    expect(sendAndPrint()).not.toBeInTheDocument();
    expect(cashAndSend()).not.toBeInTheDocument();
    await pressCtrlShiftEnter(user);
    expect(api.calls('POST', '/api/pos/orders/o1/lines')).toHaveLength(0);
  });
});

describe('keyboard (D-10)', () => {
  it('Ctrl+Shift+Enter = Send & Print, Ctrl+Enter = Quick Order; both inert while a dialog is open or the cart is empty', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201), [UNPAID_PRINT]: () => json({ receipt: unpaidReceipt() }) });
    const user = await openCounter();
    await pressCtrlEnter(user);
    await pressCtrlShiftEnter(user);
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);

    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Pay & Send' }));
    await pressCtrlEnter(user);
    await pressCtrlShiftEnter(user);
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
    await user.click(within(payDialog()).getByRole('button', { name: 'Cancel' }));

    await pressCtrlShiftEnter(user);
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1));
    await addPepsi(user);
    await pressCtrlEnter(user);
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1);
  });

  it('a failed send waiting for Retry: F9, Cash & Send, Pay & Send, Ctrl+Enter and Ctrl+Shift+Enter open no Pay window and post nothing', async () => {
    const api = stub({ 'POST /api/pos/orders': () => { throw new TypeError('Failed to fetch'); } });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await screen.findByRole('button', { name: 'Retry sending' });
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1);

    await user.keyboard('{F9}');
    expect(cashAndSend()).toBeDisabled();
    await user.click(cashAndSend()!);
    expect(within(cart()).getByRole('button', { name: 'Pay & Send' })).toBeDisabled();
    await user.click(within(cart()).getByRole('button', { name: 'Pay & Send' }));
    await pressCtrlEnter(user);
    await pressCtrlShiftEnter(user);
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Retry sending' })).toBeInTheDocument();
  });
});

describe('Cash & Send (D-7, F-4 – F-7; PKQ-113 option 1)', () => {
  it('only on Takeaway and Car Service with pos.payment.take; not on Dine-in, Delivery or Market Delivery', async () => {
    stub({}, payStart({ car_service_enabled: true }));
    const user = await openCounter();
    await addPepsi(user);
    expect(cashAndSend()).toHaveAttribute('aria-keyshortcuts', 'F9');
    expect(cashAndSend()).toHaveTextContent('F9');
    const type = within(cart()).getByRole('combobox', { name: 'Order type' });
    await user.selectOptions(type, 'CAR_SERVICE');
    expect(cashAndSend()).toBeEnabled();
    for (const value of ['DINE_IN', 'DELIVERY', 'MARKET_DELIVERY']) {
      await user.selectOptions(type, value);
      expect(cashAndSend()).not.toBeInTheDocument();
    }
    await user.selectOptions(type, 'DINE_IN');
    await user.keyboard('{F9}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('absent without pos.payment.take (Send & Print stays)', async () => {
    stub();
    const user = await openCounter({ permissions: ['pos.order.view', 'pos.order.create'] });
    await addPepsi(user);
    expect(cashAndSend()).not.toBeInTheDocument();
    expect(within(cart()).queryByRole('button', { name: 'Pay & Send' })).not.toBeInTheDocument();
    expect(sendAndPrint()).toBeEnabled();
    await user.keyboard('{F9}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('disabled without an open shift (F9 does nothing)', async () => {
    stub({}, payStart({ my_shift: null }));
    const user = await openCounter();
    await addPepsi(user);
    expect(cashAndSend()).toBeDisabled();
    expect(screen.getByTestId('pay-blocked-hint')).toHaveTextContent('Open your shift to take payments.');
    await user.keyboard('{F9}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('disabled with "Cash method band hai" without an active Cash method; Pay & Send stays', async () => {
    stub({}, payStart({ payment_methods: [{ ...CASH, active: false }, CARD] }));
    const user = await openCounter();
    await addPepsi(user);
    expect(cashAndSend()).toBeDisabled();
    expect(screen.getByTestId('cash-blocked-hint')).toHaveTextContent('Cash method band hai');
    expect(within(cart()).getByRole('button', { name: 'Pay & Send' })).toBeEnabled();
    await user.keyboard('{F9}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('F9 opens the Pay window with Cash = total, amount given = total, change 0, focus on Pay; Enter pays and sends that payment', async () => {
    const api = stub({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill({ total: '120.00', change_due: '0.00' }), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.keyboard('{F9}');
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 120');
    expect(within(payDialog()).getByLabelText('Cash amount')).toHaveValue('120');
    expect(cashGiven()).toHaveValue('120');
    expect(within(payDialog()).getByTestId('pay-remaining')).toHaveTextContent('Remaining Rs 0');
    expect(within(payDialog()).queryByTestId('change-due')).not.toBeInTheDocument();
    // UI Counter 4: with no change to give, what remains stands beside the total.
    expect(within(payDialog()).getByTestId('pay-figures').parentElement).toContainElement(within(payDialog()).getByTestId('pay-remaining'));
    const pay = within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' });
    expect(pay).toHaveFocus();
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')).toHaveLength(0);

    await user.keyboard('{Enter}');
    await screen.findByTestId('pay-result');
    const posts = api.calls('POST', '/api/pos/orders/pay-and-send');
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({
      pos_counter_id: 'k1', order_type: 'TAKEAWAY', expected_total: '120.00',
      payment: { expected_bill_total: '120.00', parts: [{ method_id: 'm-cash', amount: '120.00', tendered: '120.00' }] },
    });
    expect(keysOf(api, '/api/pos/orders/pay-and-send')[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
  });

  it('the click opens the same window; the amount given can be changed as in Pay & Send', async () => {
    const api = stub({ 'POST /api/pos/orders/pay-and-send': () => json({ order: paidOrder(), bill: bill({ total: '120.00', change_due: '80.00' }), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(cashAndSend()!);
    await user.clear(cashGiven());
    await user.type(cashGiven(), '200');
    expect(within(payDialog()).getByTestId('change-due')).toHaveTextContent('Change due Rs 80');
    // UI Counter 4: the change due stands beside the total; what remains moves to the Add method row (one of each).
    const totalRow = within(payDialog()).getByTestId('pay-figures').parentElement as HTMLElement;
    expect(totalRow).toContainElement(within(payDialog()).getByTestId('change-due'));
    expect(within(payDialog()).getAllByTestId('pay-remaining')).toHaveLength(1);
    expect(totalRow).not.toContainElement(within(payDialog()).getByTestId('pay-remaining'));
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' }));
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')[0]!.body).toMatchObject({
      payment: { parts: [{ method_id: 'm-cash', amount: '120.00', tendered: '200.00' }] },
    });
  });

  it('plain Pay & Send is unchanged: amount given empty and focused, Pay disabled', async () => {
    stub();
    const user = await openCounter();
    await addPepsi(user);
    await user.keyboard('{F9}');
    await user.click(within(payDialog()).getByRole('button', { name: 'Cancel' }));
    await user.click(within(cart()).getByRole('button', { name: 'Pay & Send' }));
    expect(cashGiven()).toHaveValue('');
    expect(cashGiven()).toHaveFocus();
    expect(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' })).toBeDisabled();
  });
});
