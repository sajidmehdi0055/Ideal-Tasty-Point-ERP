import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { KitchenSlip } from '../order/KitchenSlip';
import { PosPage } from '../order/PosPage';
import { validateCustomer, type CustomerFields } from '../order/cart';
import {
  isDeliveryLike,
  ORDER_REFERENCE_MAX,
  ORDER_TYPE_COLOURS,
  ORDER_TYPE_LABELS,
  ORDER_TYPES,
  paysFirst,
  referenceText,
  riderCanTake,
} from '../order-types';
import { PayDialog } from '../pay/PayDialog';
import { BillReceipt, TokenSlip } from '../pay/receipt/Receipts';
import { handoverCandidates } from '../riders/HandoverDialog';
import { DaySummary80 } from '../reports/DaySummary80';
import { PosCountersPage } from '../setup/PlacesPages';
import type { PosStart } from '../types';
import { ToastProvider } from '../../../design-system/components';
import { createdOrder } from './pos2-fixtures';
import { posJson, stubPosApi } from './pos-fake-api';
import { dayReport } from './pos5-fixtures';
import { listRow, SUMMARY } from './mahir2-fixtures';
import { bill, creditRequest, customer, customerDetail, json, METHODS, NO_TAX, orderRow, paidOrder, payRoutes, payStart, receipt } from './pos3-fixtures';

/*
 * Mahir parity slice 1.3 (docs/engineering/mahir-1.3-order-types-contract.md 10, frontend list):
 * the five order types, Market Delivery on credit only (PKQ-104), Car Service with its switch and
 * Car no., and the Reference / Token / Car no. on every order. Only fetch is stubbed.
 */

type User = ReturnType<typeof userEvent.setup>;

const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const orderType = () => within(cart()).getByRole('combobox', { name: 'Order type' });
const reference = () => screen.getByTestId('order-reference');
const payDialog = () => screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
const category = (name: RegExp) => within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name });

async function openCounter(role: 'CASHIER' | 'MANAGER' = 'CASHIER', permissions?: string[]) {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role, route: '/pos', ...(permissions ? { permissions } : {}) });
  await screen.findByTestId('tile-a1');
  return user;
}
async function addPepsi(user: User) {
  await user.click(category(/^Drinks/));
  await user.click(screen.getByTestId('tile-a2'));
}
/** The Counter customer "Ali" (pos2 fixtures: id cu1, no saved address); the credit read answers `credit`. */
async function pickAli(user: User) {
  await user.type(within(cart()).getByLabelText('Customer naam ya phone'), 'Ali');
  await user.click(await screen.findByRole('button', { name: /Ali Khan/ }));
}
async function fillAddress(user: User) {
  await user.type(within(cart()).getByLabelText(/^Delivery address/), 'House 1, Street 2');
  await user.selectOptions(within(cart()).getByLabelText(/^Delivery area/), 'ar1');
}

function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart()) {
  return stubApi(payRoutes(routes, start));
}

beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  vi.spyOn(window, 'print').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('Mahir 1.3: the one order type list (contract 4)', () => {
  it('isDeliveryLike, paysFirst, riderCanTake, labels, colours and the reference text', () => {
    expect(ORDER_TYPES).toEqual(['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE']);
    expect(ORDER_TYPES.filter(isDeliveryLike)).toEqual(['DELIVERY', 'MARKET_DELIVERY']);
    expect(ORDER_TYPES.filter(paysFirst)).toEqual(['TAKEAWAY', 'CAR_SERVICE']);
    expect(riderCanTake('DELIVERY', 'UNPAID')).toBe(true);
    expect(riderCanTake('MARKET_DELIVERY', 'UNPAID')).toBe(false);
    expect(riderCanTake('MARKET_DELIVERY', 'APPROVAL_PENDING')).toBe(false);
    expect(riderCanTake('MARKET_DELIVERY', 'PAID')).toBe(true);
    expect(riderCanTake('CAR_SERVICE', 'PAID')).toBe(false);
    for (const state of ['CANCELLED', 'WRITTEN_OFF', 'WITH_RIDER', 'APPROVAL_PENDING']) expect(riderCanTake('DELIVERY', state)).toBe(false);
    expect(ORDER_TYPE_LABELS.MARKET_DELIVERY).toBe('Market Delivery');
    expect(ORDER_TYPE_LABELS.CAR_SERVICE).toBe('Car Service');
    expect(ORDER_TYPE_COLOURS.MARKET_DELIVERY).toBe('bg-pos-type-market');
    expect(ORDER_TYPE_COLOURS.CAR_SERVICE).toBe('bg-pos-type-car');
    expect(referenceText('CAR_SERVICE', 'LEA-1234')).toBe('Car no.: LEA-1234');
    expect(referenceText('TAKEAWAY', '45')).toBe('Ref: 45');
    expect(referenceText('TAKEAWAY', null)).toBeNull();
  });

  it('validateCustomer: Car no. required for Car Service; at most 30 characters, one line; Market Delivery as Delivery', () => {
    const base: CustomerFields = { tableId: '', name: '', phone: '', address: '', reference: '' };
    expect(validateCustomer('CAR_SERVICE', base).reference).toBe('Car no. likhein.');
    expect(validateCustomer('CAR_SERVICE', { ...base, reference: 'LEA-1234' })).toEqual({});
    expect(validateCustomer('TAKEAWAY', base)).toEqual({});
    expect(validateCustomer('TAKEAWAY', { ...base, reference: 'x'.repeat(ORDER_REFERENCE_MAX + 1) }).reference).toBe('Use at most 30 characters.');
    expect(validateCustomer('DINE_IN', { ...base, tableId: 't1', reference: 'a\tb' }).reference).toBe('Use plain text only (one line).');
    expect(validateCustomer('MARKET_DELIVERY', base)).toMatchObject({ customerId: expect.any(String), areaId: expect.any(String), address: expect.any(String) });
  });

  it('hand-over candidates: an unpaid Market Delivery is not offered', () => {
    const unpaid = orderRow({ id: 'm1', order_type: 'MARKET_DELIVERY', payment_state: 'UNPAID' });
    const paid = orderRow({ id: 'm2', order_type: 'MARKET_DELIVERY', payment_state: 'PAID' });
    const delivery = orderRow({ id: 'd1', order_type: 'DELIVERY', payment_state: 'UNPAID' });
    expect(handoverCandidates([unpaid, paid, delivery], new Set()).map(row => row.id)).toEqual(['m2', 'd1']);
  });
});

describe('Mahir 1.3: the order type select (8.1)', () => {
  it('shows Car Service only while it is switched on, with the design colours', async () => {
    stub();
    const user = await openCounter();
    expect(within(orderType()).getAllByRole('option').map(option => option.textContent)).toEqual(['Takeaway', 'Dine-in', 'Delivery', 'Market Delivery']);
    expect(orderType()).toHaveClass('bg-pos-type-takeaway');
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    expect(orderType()).toHaveClass('bg-pos-type-market');
  });

  it('with the switch on, Car Service is offered and coloured teal', async () => {
    stub({}, payStart({ car_service_enabled: true }));
    const user = await openCounter();
    expect(within(orderType()).getAllByRole('option').map(option => option.textContent)).toEqual(['Takeaway', 'Dine-in', 'Delivery', 'Market Delivery', 'Car Service']);
    await user.selectOptions(orderType(), 'CAR_SERVICE');
    expect(orderType()).toHaveClass('bg-pos-type-car');
  });
});

describe('Mahir 1.3: Market Delivery at the Counter (7.2, PKQ-104)', () => {
  it('shows the note, area and address like Delivery, "Quick Order" and "Send (udhaar)" (no cash / card Pay & Send), and the credit available', async () => {
    const api = stub({ 'GET /api/pos/customers/cu1': () => json(customerDetail()) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    expect(screen.getByTestId('market-note')).toHaveTextContent('Market Delivery: sirf udhaar (credit) wale customer; bill unke khate mein jayega');
    expect(within(cart()).getByLabelText(/^Delivery address/)).toBeInTheDocument();
    expect(within(cart()).getByTestId('area-picker')).toBeInTheDocument();
    // PKQ-113 (contract 13, Q-1, Q-2): the unpaid send "Quick Order" (filled, Ctrl+Enter) and "Send (udhaar)"; no cash / card Pay & Send.
    expect(within(cart()).queryByRole('button', { name: 'Pay & Send' })).not.toBeInTheDocument();
    expect(within(cart()).getByRole('button', { name: 'Quick Order' })).toHaveClass('bg-pos-pay!');
    expect(within(cart()).getByRole('button', { name: 'Quick Order' })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(within(cart()).getByRole('button', { name: 'Send (udhaar)' })).not.toHaveClass('bg-pos-pay!');
    expect(within(cart()).getByRole('button', { name: 'Send (udhaar)' })).not.toHaveAttribute('aria-keyshortcuts');

    await pickAli(user);
    expect(await screen.findByTestId('market-credit')).toHaveTextContent('Udhaar: available Rs 400');
    expect(api.calls('GET', '/api/pos/customers/cu1')).toHaveLength(1);
    await fillAddress(user);
    // The area's charge is a line of the bill, as for Delivery.
    expect(screen.getByTestId('cart-delivery')).toHaveTextContent('Gulberg');
    expect(screen.getByTestId('cart-total')).toHaveTextContent('270');
    expect(within(cart()).getByRole('button', { name: 'Send (udhaar)' })).toBeEnabled();
    expect(within(cart()).getByRole('button', { name: 'Quick Order' })).toBeEnabled();
  });

  it('a customer who is not credit-allowed keeps "Quick Order" and "Send (udhaar)" disabled', async () => {
    stub({ 'GET /api/pos/customers/cu1': () => json(customerDetail({ credit_allowed: false, available_credit: '0.00' })) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    await pickAli(user);
    expect(await screen.findByTestId('market-credit')).toHaveTextContent('Yeh customer udhaar wala nahi');
    await fillAddress(user);
    expect(within(cart()).getByRole('button', { name: 'Send (udhaar)' })).toBeDisabled();
    expect(within(cart()).getByRole('button', { name: 'Quick Order' })).toBeDisabled();
    expect(screen.getByTestId('send-blocked')).toHaveTextContent('udhaar wala nahi');
  });

  it('without the credit right "Send (udhaar)" is disabled and says why; "Quick Order" (unpaid) still sends', async () => {
    stub();
    const user = await openCounter('CASHIER', ['menu.view', 'pos.order.view', 'pos.order.create', 'pos.payment.take', 'pos.shift.own', 'customer.view']);
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    expect(within(cart()).getByRole('button', { name: 'Send (udhaar)' })).toBeDisabled();
    expect(screen.getByTestId('pay-blocked-hint')).toHaveTextContent('cannot take credit payments');
    expect(within(cart()).getByRole('button', { name: 'Quick Order' })).toBeEnabled();
  });

  it('PKQ-113 (Q-1, Q-2): "Quick Order" sends a Market Delivery order unpaid once — customer and address in the body, no Pay window, nothing printed', async () => {
    const api = stub({
      'GET /api/pos/customers/cu1': () => json(customerDetail()),
      'POST /api/pos/orders': () => json(createdOrder({ order_type: 'MARKET_DELIVERY', customer_id: 'cu1' }), 201),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    // Without a customer nothing is sent: the customer error shows (customer required, Q-2).
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
    await pickAli(user);
    await screen.findByText('Udhaar: available Rs 400');
    await fillAddress(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({ order_type: 'MARKET_DELIVERY', customer_id: 'cu1', delivery_area_id: 'ar1', delivery_address: 'House 1, Street 2' });
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).not.toHaveProperty('payment');
    expect(api.calls('POST', '/api/pos/orders/pay-and-send')).toHaveLength(0);
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
    expect(window.print).not.toHaveBeenCalled();
  });

  it('PKQ-113: Ctrl+Enter on a Market Delivery cart is Quick Order (sends unpaid), not the credit Pay window', async () => {
    const api = stub({
      'GET /api/pos/customers/cu1': () => json(customerDetail()),
      'POST /api/pos/orders': () => json(createdOrder({ order_type: 'MARKET_DELIVERY', customer_id: 'cu1' }), 201),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    await pickAli(user);
    await screen.findByText('Udhaar: available Rs 400');
    await fillAddress(user);
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(1));
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('PKQ-113 (Q-3): Pay on an unpaid Market Delivery order in Orders → Unpaid opens the credit-only Pay window for its customer', async () => {
    const unpaid = orderRow({ id: 'o9', order_number: 1043, token_no: 23, order_type: 'MARKET_DELIVERY', customer_id: 'cu1', payment_state: 'UNPAID' });
    const api = stub({
      'GET /api/pos/orders/unpaid': () => json([unpaid]),
      'GET /api/pos/orders/o9/bill': () => json({ bill: null, receipt: receipt({ kind: 'UNPAID_BILL', order_type: 'MARKET_DELIVERY', bill_number: null, total: '850.00', paid_at: null, payments: [] }) }),
      'GET /api/pos/customers/cu1': () => json(customerDetail({ available_credit: '900.00' })),
      'POST /api/pos/orders/o9/payments': () => json({ order: paidOrder({ order_type: 'MARKET_DELIVERY' }), bill: bill(), receipt: receipt(), credit_request: null }, 201),
    });
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('tab', { name: /^Unpaid/ }));
    await user.click(await within(await screen.findByTestId('board-row-o9')).findByRole('button', { name: 'Pay Token 23' }));
    const dialog = payDialog();
    expect(await within(dialog).findByTestId('credit-only')).toHaveTextContent('Available Rs 900');
    expect(within(dialog).queryByRole('group', { name: 'Pay by' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Cash$|^Card$|Add method/ })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Udhaar Rs 850' }));
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', '/api/pos/orders/o9/payments')[0]!.body).toMatchObject({ parts: [{ method_id: 'm-credit', amount: '850.00', customer_id: 'cu1' }] });
  });

  it('"Send (udhaar)" opens the credit-only pay dialog: no cash or card; Pay & Send sends one Credit part of the whole bill for the order customer, with the reference', async () => {
    const api = stub({
      'GET /api/pos/customers/cu1': () => json(customerDetail()),
      'POST /api/pos/orders/pay-and-send': () =>
        json({ order: paidOrder({ order_type: 'MARKET_DELIVERY', customer_id: 'cu1', order_reference: 'Shop 4' }), bill: bill({ order_type: 'MARKET_DELIVERY', total: '270.00' }), receipt: receipt({ order_type: 'MARKET_DELIVERY' }), credit_request: null }, 201),
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    await pickAli(user);
    await screen.findByText('Udhaar: available Rs 400');
    await fillAddress(user);
    await user.type(reference(), 'Shop 4');
    await user.click(within(cart()).getByRole('button', { name: 'Send (udhaar)' }));

    const dialog = payDialog();
    expect(within(dialog).queryByRole('group', { name: 'Pay by' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Cash$|^Card$|Add method/ })).not.toBeInTheDocument();
    expect(within(dialog).getByTestId('credit-only')).toHaveTextContent('Ali Traders');
    expect(within(dialog).getByTestId('credit-only')).toHaveTextContent('Available Rs 400');
    await user.click(within(dialog).getByRole('button', { name: 'Send (udhaar) Rs 270' }));
    await screen.findByTestId('pay-result');
    const body = api.calls('POST', '/api/pos/orders/pay-and-send')[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      order_type: 'MARKET_DELIVERY',
      customer_id: 'cu1',
      delivery_area_id: 'ar1',
      order_reference: 'Shop 4',
      payment: { parts: [{ method_id: 'm-credit', amount: '270.00', customer_id: 'cu1' }] },
    });
    expect((body.payment as { parts: unknown[] }).parts).toHaveLength(1);
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
  });

  it('over the limit: only Cancel and Ask for approval (no cash / card); the waiting panel offers no cash / card either', async () => {
    let attempt = 0;
    stub({
      'GET /api/pos/customers/cu1': () => json(customerDetail({ available_credit: '100.00' })),
      'POST /api/pos/orders/pay-and-send': () => {
        attempt += 1;
        if (attempt === 1) return apiError(409, 'CREDIT_LIMIT_EXCEEDED', 'over', { customer: customer({ available_credit: '100.00' }), credit_amount: '270.00', over_by: '170.00', can_request_approval: true });
        return json(
          {
            order: createdOrder({ order_type: 'MARKET_DELIVERY', payment_state: 'APPROVAL_PENDING', live_version: '30' }),
            bill: null,
            receipt: null,
            credit_request: creditRequest({ parts: [{ method_name: 'Credit (udhaar)', method_kind: 'CREDIT', amount: '270.00', tendered: null, reference: null }], credit_amount: '270.00', bill_total: '270.00', over_by: '170.00' }),
          },
          201,
        );
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    await pickAli(user);
    await screen.findByText('Udhaar: available Rs 100');
    await fillAddress(user);
    await user.click(within(cart()).getByRole('button', { name: 'Send (udhaar)' }));
    expect(within(payDialog()).getByTestId('over-limit-warning')).toHaveTextContent('Over the limit by Rs 170');
    await user.click(within(payDialog()).getByRole('button', { name: 'Send (udhaar) Rs 270' }));

    await screen.findByTestId('over-limit-panel');
    expect(within(payDialog()).queryByRole('button', { name: /cash \/ card/i })).not.toBeInTheDocument();
    expect(within(payDialog()).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    await user.click(within(payDialog()).getByRole('button', { name: 'Ask for approval' }));
    await screen.findByTestId('waiting-panel');
    expect(within(payDialog()).getByRole('button', { name: 'Withdraw request' })).toBeInTheDocument();
    expect(within(payDialog()).queryByRole('button', { name: /cash \/ card/i })).not.toBeInTheDocument();
  });
});

describe('Mahir 1.3: credit-only pay later of a Market Delivery order (7.3)', () => {
  function renderPay(routes: Record<string, RouteHandler>, resume?: Parameters<typeof PayDialog>[0]['resume']) {
    const api = stubApi(routes);
    const onClose = vi.fn();
    render(
      <ToastProvider>
        <PayDialog
          target={{ kind: 'ORDER', orderId: 'o9', label: 'Token 23 · #1043' }}
          creditOnly={{ customerId: 'cu1' }}
          resume={resume}
          methods={METHODS}
          billSettings={NO_TAX}
          canCredit
          owner={{ userId: 'user-cashier', branchId: 'branch-main' }}
          liveRowOf={() => undefined}
          onOrder={() => {}}
          onCartSent={() => {}}
          onCartRefusal={() => {}}
          onStartChanged={() => {}}
          onWatch={() => {}}
          print={() => {}}
          onClose={onClose}
        />
      </ToastProvider>,
    );
    return api;
  }

  it('reads the bill and the customer, fixes one Credit part, and pays with it', async () => {
    const api = renderPay({
      'GET /api/pos/orders/o9/bill': () => json({ bill: null, receipt: receipt({ kind: 'UNPAID_BILL', order_type: 'MARKET_DELIVERY', bill_number: null, total: '850.00', paid_at: null, payments: [] }) }),
      'GET /api/pos/customers/cu1': () => json(customerDetail({ available_credit: '900.00' })),
      'POST /api/pos/orders/o9/payments': () => json({ order: paidOrder({ order_type: 'MARKET_DELIVERY' }), bill: bill(), receipt: receipt(), credit_request: null }, 201),
    });
    const user = userEvent.setup();
    expect(await screen.findByTestId('credit-only')).toHaveTextContent('Available Rs 900');
    expect(screen.queryByRole('group', { name: 'Pay by' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Udhaar Rs 850' }));
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', '/api/pos/orders/o9/payments')[0]!.body).toMatchObject({ parts: [{ method_id: 'm-credit', amount: '850.00', customer_id: 'cu1' }] });
  });

  it('a customer read error is shown and Pay stays disabled', async () => {
    renderPay({
      'GET /api/pos/orders/o9/bill': () => json({ bill: null, receipt: receipt({ kind: 'UNPAID_BILL', order_type: 'MARKET_DELIVERY', bill_number: null, paid_at: null, payments: [] }) }),
      'GET /api/pos/customers/cu1': () => apiError(500, 'INTERNAL_ERROR', 'Server down'),
    });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Udhaar Rs 850' })).toBeDisabled();
  });

  it('a 422 MARKET_DELIVERY_CREDIT_ONLY is shown, not swallowed', async () => {
    renderPay({
      'GET /api/pos/orders/o9/bill': () => json({ bill: null, receipt: receipt({ kind: 'UNPAID_BILL', order_type: 'MARKET_DELIVERY', bill_number: null, paid_at: null, payments: [] }) }),
      'GET /api/pos/customers/cu1': () => json(customerDetail({ available_credit: '900.00' })),
      'POST /api/pos/orders/o9/payments': () => apiError(422, 'MARKET_DELIVERY_CREDIT_ONLY', "A Market Delivery order is sent with its bill on the customer's credit"),
    });
    const user = userEvent.setup();
    await screen.findByTestId('credit-only');
    await user.click(screen.getByRole('button', { name: 'Udhaar Rs 850' }));
    expect(await screen.findByTestId('pay-error')).toHaveTextContent("only on this customer's credit");
  });
});

describe('Mahir 1.3: Car Service and the Reference box (8.2 – 8.4)', () => {
  it('Car Service pays first; an empty Car no. blocks Send with "Car no. likhein."; the car number is sent', async () => {
    const api = stub(
      { 'POST /api/pos/orders': () => json(createdOrder({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' }), 201) },
      payStart({ car_service_enabled: true }),
    );
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'CAR_SERVICE');
    expect(reference()).toHaveAttribute('placeholder', 'LEA-1234 (zaroori)');
    expect(reference()).toHaveAttribute('title', 'Car no. (zaroori), maslan LEA-1234');
    expect(within(cart()).getByLabelText(/^Car no\./)).toBeInTheDocument();
    // Takeaway-like: Pay & Send is the filled default, the unpaid send is "Quick Order" (F-2, PKQ-113).
    const send = within(cart()).getByRole('button', { name: 'Quick Order' });
    await user.click(send);
    expect(await within(cart()).findByText('Car no. likhein.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
    await user.type(reference(), 'LEA-1234');
    await user.click(send);
    await screen.findByText(/sent$/);
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).toMatchObject({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' });
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).not.toHaveProperty('delivery_address');
  });

  it('409 ORDER_TYPE_OFF: "Car Service band hai", the cart goes to Takeaway and keeps its lines', async () => {
    stub({ 'POST /api/pos/orders': () => apiError(409, 'ORDER_TYPE_OFF', 'Car Service is switched off', { details: { order_type: 'CAR_SERVICE' } }) }, payStart({ car_service_enabled: true }));
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'CAR_SERVICE');
    await user.type(reference(), 'LEA-1234');
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    expect(await screen.findByText('Car Service band hai')).toBeInTheDocument();
    expect(orderType()).toHaveValue('TAKEAWAY');
    expect(within(screen.getByTestId('cart-lines')).getByText('Pepsi')).toBeInTheDocument();
  });

  it('the Reference box is on every type; a Takeaway reference is sent trimmed; an empty one is left out', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201) });
    const user = await openCounter();
    for (const type of ['TAKEAWAY', 'DINE_IN', 'DELIVERY', 'MARKET_DELIVERY']) {
      await user.selectOptions(orderType(), type);
      expect(reference()).toHaveAttribute('placeholder', 'Token / Car no.');
      expect(reference()).toHaveAttribute('title', 'Reference / Token / Car no.');
    }
    await user.selectOptions(orderType(), 'TAKEAWAY');
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await screen.findByText(/sent$/);
    expect(api.calls('POST', '/api/pos/orders')[0]!.body).not.toHaveProperty('order_reference');
    await addPepsi(user);
    await user.type(reference(), '  Table 9 wala  ');
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders')).toHaveLength(2));
    expect(api.calls('POST', '/api/pos/orders')[1]!.body).toMatchObject({ order_reference: 'Table 9 wala' });
  });

  it('GRAND TOTAL and the buttons stay in the fixed bottom part of the cart with the note and the box (slice 1.2 layout)', async () => {
    stub({ 'GET /api/pos/customers/cu1': () => json(customerDetail()) });
    const user = await openCounter();
    await addPepsi(user);
    await user.selectOptions(orderType(), 'MARKET_DELIVERY');
    const middle = screen.getByTestId('cart-customer-details').parentElement as HTMLElement;
    // The note scrolls with the middle; the reference box (UI Counter 1: in the fixed top row), GRAND TOTAL and Send are outside it.
    expect(middle).toContainElement(screen.getByTestId('market-note'));
    expect(middle).not.toContainElement(reference());
    expect(cart()).toContainElement(reference());
    expect(middle).toHaveClass('overflow-y-auto');
    expect(middle).not.toContainElement(screen.getByText('GRAND TOTAL'));
    expect(middle).not.toContainElement(within(cart()).getByRole('button', { name: 'Send (udhaar)' }));
    expect(screen.getByText('GRAND TOTAL').closest('.shrink-0')).not.toBeNull();
  });
});

describe('Mahir 1.3: the reference on the lists, detail and prints (8.3); hand-over of Market Delivery (F-9)', () => {
  const MD_READY = orderRow({ id: 'm1', order_number: 1050, token_no: 30, order_type: 'MARKET_DELIVERY', kitchen_status: 'READY', payment_state: 'UNPAID', order_reference: 'Shop 4', customer_id: 'cu1' });
  const CAR = orderRow({ id: 'c1', order_number: 1051, token_no: 31, order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' });

  it('board rows show "Ref:" and "Car no.:"; an unpaid Market Delivery has no rider button, a paid one has', async () => {
    const start = payStart({ board: { in_kitchen: [CAR], ready: [MD_READY, { ...MD_READY, id: 'm2', order_number: 1052, token_no: 32, payment_state: 'PAID' }], truncated: false } });
    stub({}, start);
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    expect(screen.getByTestId('board-row-c1')).toHaveTextContent('Car no.: LEA-1234');
    expect(within(screen.getByTestId('board-row-c1')).getByTestId('order-reference-note')).toHaveClass('font-bold');
    await user.click(screen.getByRole('tab', { name: /^Ready/ }));
    expect(screen.getByTestId('board-row-m1')).toHaveTextContent('Ref: Shop 4');
    expect(screen.getByTestId('board-row-m1')).toHaveTextContent('Market Delivery');
    expect(screen.queryByRole('button', { name: 'Hand over Token 30 to a rider' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hand over Token 32 to a rider' })).toBeInTheDocument();
  });

  it('Done orders rows carry the reference; the Market Delivery type filter goes to the server (Mahir 2.3)', async () => {
    const api = stub(
      {
        'GET /api/pos/orders': () => json([listRow({ ...MD_READY, id: 'm1' }), listRow({ ...CAR, id: 'c1' })]),
        'GET /api/pos/orders/summary': () => json(SUMMARY),
      },
      payStart({ board: { in_kitchen: [CAR, MD_READY], ready: [], truncated: false } }),
    );
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: 'Done orders' }));
    expect(await screen.findByTestId('done-row-m1')).toHaveTextContent('Ref: Shop 4');
    // Car Service is switched off: no Car Service choice in the type filter.
    await user.click(screen.getByRole('button', { name: /^Filters/ }));
    const types = screen.getByRole('group', { name: 'Order type' });
    expect(within(types).queryByRole('button', { name: 'Car Service' })).not.toBeInTheDocument();
    await user.click(within(types).getByRole('button', { name: 'Market Delivery' }));
    await user.click(screen.getByRole('button', { name: 'Dikhao' }));
    await waitFor(() => expect(api.calls('GET', '/api/pos/orders').at(-1)?.url.searchParams.get('order_type')).toBe('MARKET_DELIVERY'));
  });

  it('the order detail shows the reference', async () => {
    stub({ 'GET /api/pos/orders/c1': () => json(createdOrder({ ...CAR, id: 'c1' })) }, payStart({ board: { in_kitchen: [CAR], ready: [], truncated: false } }));
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 31, order 1051' }));
    expect(await screen.findByTestId('detail-reference')).toHaveTextContent('LEA-1234');
  });

  it('receipt, token slip and kitchen slip print the reference (Car no. for Car Service)', () => {
    const { unmount } = render(<BillReceipt receipt={receipt({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' })} />);
    expect(screen.getByTestId('receipt-reference')).toHaveTextContent('Car no.: LEA-1234');
    expect(screen.getByTestId('receipt')).toHaveTextContent('Car Service');
    unmount();
    const second = render(<TokenSlip token={{ token_no: 30, table_name: null, order_number: 1050, order_type: 'MARKET_DELIVERY', created_at: '2026-12-13T12:00:00.000Z', order_reference: 'Shop 4' }} />);
    expect(screen.getByTestId('token-slip')).toHaveTextContent('Market Delivery');
    expect(screen.getByTestId('receipt-reference')).toHaveTextContent('Ref: Shop 4');
    second.unmount();
    const order = createdOrder({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' });
    render(<KitchenSlip order={order} ticket={order.tickets[0]!} />);
    expect(screen.getByTestId('slip-reference')).toHaveTextContent('Car no.: LEA-1234');
  });

  it('the day summary lists Market Delivery and Car Service as their own order type lines (D-11)', () => {
    const report = dayReport();
    const row = report.sales.by_order_type[0]!;
    render(
      <DaySummary80
        report={{ ...report, sales: { ...report.sales, by_order_type: [{ ...row, order_type: 'MARKET_DELIVERY' }, { ...row, order_type: 'CAR_SERVICE' }] } }}
        printedBy="Bilal Khan"
        printedAt="2026-12-13T23:58:00.000Z"
      />,
    );
    expect(document.body).toHaveTextContent('Market Delivery');
    expect(document.body).toHaveTextContent('Car Service');
  });

  it('a receipt without a reference prints no reference line', () => {
    render(<BillReceipt receipt={receipt()} />);
    expect(screen.queryByTestId('receipt-reference')).not.toBeInTheDocument();
  });
});

describe('Mahir 1.3: the Car Service switch in POS setup (8.5, D-8)', () => {
  const MANAGER_CODES = ['menu.view', 'pos.setup', 'pos.order.view'];

  it('reads the switch from the start data (off) and saves it with PATCH /api/pos/settings', async () => {
    const api = stubPosApi({
      'GET /api/pos/start': () => json(posStartOf(false)),
      'PATCH /api/pos/settings': ({ body }) => posJson({ late_after_minutes: 15, car_service_enabled: (body as { car_service_enabled: boolean }).car_service_enabled }, { menuVersion: null }),
    });
    renderWithAuth(<PosCountersPage />, { route: '/pos-setup/counters', permissions: MANAGER_CODES });
    const toggle = await screen.findByRole('switch', { name: 'Car Service' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(api.calls('PATCH', '/api/pos/settings')[0]!.body).toEqual({ car_service_enabled: true });
  });

  it('a refused save is shown and the switch stays as it was', async () => {
    stubPosApi({
      'GET /api/pos/start': () => json(posStartOf(true)),
      'PATCH /api/pos/settings': () => apiError(403, 'FORBIDDEN', 'No'),
    });
    renderWithAuth(<PosCountersPage />, { route: '/pos-setup/counters', permissions: MANAGER_CODES });
    const toggle = await screen.findByRole('switch', { name: 'Car Service' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(toggle);
    expect(await screen.findByText(/Couldn't switch Car Service off/)).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('a start read error offers Retry; without pos.order.view the value cannot be read', async () => {
    stubPosApi({ 'GET /api/pos/start': () => apiError(500, 'INTERNAL_ERROR', 'Down') });
    const first = renderWithAuth(<PosCountersPage />, { route: '/pos-setup/counters', permissions: MANAGER_CODES });
    expect(await screen.findByText("Couldn't load the order types")).toBeInTheDocument();
    first.unmount();
    stubPosApi();
    renderWithAuth(<PosCountersPage />, { route: '/pos-setup/counters', permissions: ['menu.view', 'pos.setup'] });
    expect(await screen.findByText(/You need access to the Counter/)).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Car Service' })).not.toBeInTheDocument();
  });
});

function posStartOf(carService: boolean): PosStart {
  return payStart({ car_service_enabled: carService });
}
