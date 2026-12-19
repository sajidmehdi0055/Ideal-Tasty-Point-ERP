import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { RefundDialog } from '../approvals/RefundDialog';
import { accountNoError, APPROVER_TEXT, BANK_TEXT, maskedAccount } from '../messages';
import { bankRowsOf, sumMoney } from '../money';
import { PosPage } from '../order/PosPage';
import { BillingSetupPage } from '../pay/BillingSetupPage';
import { MyShiftPage } from '../pay/MyShiftPage';
import { bankPlan, checkPlan, paymentInput } from '../pay/pay-plan';
import { DayReportPage } from '../reports/DayReportPage';
import { DaySummary80 } from '../reports/DaySummary80';
import type { PaymentMethod, PosStart } from '../types';
import { createdOrder, DAY } from './pos2-fixtures';
import { bill, CARD, CASH, CREDIT, JAZZ, json, NO_TAX, paidOrder, payRoutes, payStart, receipt, shiftDetail } from './pos3-fixtures';
import { dayReport, paidBill, paidPos5Order, refundOf, refundReceipt } from './pos5-fixtures';

/*
 * Mahir slice 1.9 (docs/engineering/mahir-1.9-pay-in-bank-contract.md 9, 11 frontend): Pay in Bank on the cart (the
 * 1.7 Cash & Send pattern with `quick: 'BANK'`), banks in the ordinary Pay window, the Bank kind in Billing setup with
 * the account number (masked outside the setup screen), the BANK refund payout and the "Bank (total)" rows. Only
 * fetch is stubbed.
 */

const MEEZAN: PaymentMethod = { id: 'm-meezan', name: 'Meezan Bank', kind: 'BANK', reference_required: true, sort_order: 4, active: true, account_last4: '4521' };
const HBL: PaymentMethod = { id: 'm-hbl', name: 'HBL', kind: 'BANK', reference_required: false, sort_order: 5, active: true, account_last4: '0098' };
const WITH_BANKS: PaymentMethod[] = [CASH, CARD, JAZZ, HBL, MEEZAN, CREDIT];
const PAY_AND_SEND = '/api/pos/orders/pay-and-send';

type Stub = ReturnType<typeof stubApi>;
type User = ReturnType<typeof userEvent.setup>;

function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart({ payment_methods: WITH_BANKS })) {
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
const bankButton = () => within(cart()).queryByRole('button', { name: /^Pay in Bank/ });
const payDialog = () => screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
const confirmButton = () => within(payDialog()).getByRole('button', { name: BANK_TEXT.confirm });
const tile = (name: string) => within(payDialog()).getByRole('button', { name: new RegExp(`^${name}`) });
const referenceField = () => within(payDialog()).getByLabelText(/Transaction \/ reference no\./);

async function addPepsi(user: User) {
  await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
  await user.click(screen.getByTestId('tile-a2'));
}

beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  vi.spyOn(window, 'print').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('bankPlan and the reference rule (F-1, D-2)', () => {
  it('one part of the chosen bank for the whole total; paisa kept; never "takes the rest"', () => {
    const [part, ...rest] = bankPlan('120.50', MEEZAN);
    expect(rest).toHaveLength(0);
    expect(part).toMatchObject({ kind: 'BANK', methodId: 'm-meezan', name: 'Meezan Bank', amount: '120.50', auto: false, referenceRequired: true, tendered: '' });
    expect(paymentInput(bankPlan('120.00', HBL), '120.00')).toEqual({ expected_bill_total: '120.00', parts: [{ method_id: 'm-hbl', amount: '120.00' }] });
  });

  it('a bank with "Transaction number zaroori" needs the reference; a bank without it does not; the reference is sent trimmed', () => {
    const plan = bankPlan('120.00', MEEZAN);
    expect(checkPlan(plan, '120.00')).toMatchObject({ valid: false, blocked: 'Meezan Bank needs a reference.' });
    const typed = plan.map(part => ({ ...part, reference: '  TRX-1 ' }));
    expect(checkPlan(typed, '120.00').valid).toBe(true);
    expect(paymentInput(typed, '120.00').parts).toEqual([{ method_id: 'm-meezan', amount: '120.00', reference: 'TRX-1' }]);
    expect(checkPlan(bankPlan('120.00', HBL), '120.00').valid).toBe(true);
  });

  it('masks the account as "A/c …1234" and checks the account number like the server (D-7)', () => {
    expect(maskedAccount('4521')).toBe('A/c …4521');
    expect(maskedAccount(null)).toBeNull();
    expect(accountNoError('0123-4567890-01')).toBeNull();
    expect(accountNoError('PK36 MEZN 0001 2345 6789 0123')).toBeNull();
    for (const bad of ['123', 'A'.repeat(35), '12/34', '-1234', '1 - -']) expect(accountNoError(bad)).toBe(BANK_TEXT.accountError);
  });

  it('the "Bank (total)" helpers sum only the BANK rows', () => {
    const rows = [{ kind: 'CASH', v: '10.00' }, { kind: 'BANK', v: '20.50' }, { kind: 'BANK', v: '30.00' }];
    expect(bankRowsOf(rows)).toHaveLength(2);
    expect(sumMoney(bankRowsOf(rows).map(row => row.v))).toBe('50.50');
    expect(sumMoney([])).toBe('0.00');
  });
});

describe('Pay in Bank on the cart (D-4, F-3, F-4)', () => {
  it('in the last row between Quick Order and Pay & Send with the F8 hint, on Takeaway, Dine-in and Delivery; not on Market Delivery', async () => {
    stub();
    const user = await openCounter();
    await addPepsi(user);
    const row = within(cart()).getByTestId('pay-row');
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Quick OrderCtrl+Enter', 'Pay in BankF8', 'Pay & Send']);
    expect(bankButton()).toHaveAttribute('aria-keyshortcuts', 'F8');
    expect(bankButton()).toBeEnabled();
    const type = within(cart()).getByRole('combobox', { name: 'Order type' });
    for (const value of ['DINE_IN', 'DELIVERY']) {
      await user.selectOptions(type, value);
      expect(bankButton()).toBeInTheDocument();
    }
    await user.selectOptions(type, 'MARKET_DELIVERY');
    expect(bankButton()).not.toBeInTheDocument();
    await user.keyboard('{F8}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('absent without pos.payment.take (F8 does nothing)', async () => {
    stub();
    const user = await openCounter({ permissions: ['pos.order.view', 'pos.order.create'] });
    await addPepsi(user);
    expect(bankButton()).not.toBeInTheDocument();
    await user.keyboard('{F8}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('absent while adding items to a sent order (F8 does nothing)', async () => {
    const api = stub({ 'GET /api/pos/orders/o1': () => json(createdOrder({ id: 'o1', order_number: 1041, token_no: 21, live_version: '10' })) });
    const user = await openCounter();
    await user.click(screen.getByRole('tab', { name: /^Orders/ }));
    await user.click(screen.getByRole('button', { name: 'Open Token 21, order 1041' }));
    const detail = await screen.findByRole('dialog', { name: 'Token 21 · #1041' });
    await user.click(await within(detail).findByRole('button', { name: 'Add items' }));
    await addPepsi(user);
    expect(within(cart()).getByRole('button', { name: 'Send added items' })).toBeEnabled();
    expect(bankButton()).not.toBeInTheDocument();
    await user.keyboard('{F8}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
    expect(api.calls('POST', PAY_AND_SEND)).toHaveLength(0);
  });

  it('disabled without an open shift (the Pay & Send hint) and without an active bank ("Koi bank set nahi"); F8 does nothing', async () => {
    stub({}, payStart({ payment_methods: WITH_BANKS, my_shift: null }));
    const user = await openCounter();
    await addPepsi(user);
    expect(bankButton()).toBeDisabled();
    expect(screen.getByTestId('pay-blocked-hint')).toHaveTextContent('Open your shift to take payments.');
    await user.keyboard('{F8}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('without an active bank: disabled with the setup text; Pay & Send stays', async () => {
    stub({}, payStart({ payment_methods: [CASH, CARD, { ...MEEZAN, active: false }] }));
    const user = await openCounter();
    await addPepsi(user);
    expect(bankButton()).toBeDisabled();
    expect(screen.getByTestId('bank-blocked-hint')).toHaveTextContent(BANK_TEXT.bankOff);
    expect(within(cart()).getByRole('button', { name: 'Pay & Send' })).toBeEnabled();
    await user.keyboard('{F8}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
  });

  it('F8 with an empty cart or with a dialog open does nothing', async () => {
    stub();
    const user = await openCounter();
    await user.keyboard('{F8}');
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Pay & Send' }));
    expect(within(payDialog()).getByRole('heading', { name: /^Pay & Send/ })).toBeInTheDocument();
    await user.keyboard('{F8}');
    expect(within(payDialog()).queryByRole('heading', { name: BANK_TEXT.payInBank })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('pay-dialog')).toHaveLength(1);
  });
});

describe('The Pay in Bank window (F-2, D-3)', () => {
  it('F8 opens it: Total, only the active banks as tiles with "A/c …", the first by setup order chosen; another tile changes the part', async () => {
    stub({}, payStart({ payment_methods: [...WITH_BANKS, { ...MEEZAN, id: 'm-ubl', name: 'UBL', active: false, sort_order: 1 }] }));
    const user = await openCounter();
    await addPepsi(user);
    await user.keyboard('{F8}');
    expect(within(payDialog()).getByRole('heading', { name: BANK_TEXT.payInBank })).toBeInTheDocument();
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 120');
    expect(within(payDialog()).getByText(BANK_TEXT.chooseBank)).toBeInTheDocument();
    const tiles = within(within(payDialog()).getByRole('group', { name: BANK_TEXT.chooseBank })).getAllByRole('button');
    expect(tiles.map(button => button.textContent)).toEqual(['Meezan BankA/c …4521', 'HBLA/c …0098']);
    expect(tile('Meezan Bank')).toHaveAttribute('aria-pressed', 'true');
    expect(tile('HBL')).toHaveAttribute('aria-pressed', 'false');
    // Not cash: no amount given, no change, no Cash / Card / Credit choice.
    expect(within(payDialog()).queryByLabelText('Amount given')).not.toBeInTheDocument();
    expect(within(payDialog()).queryByRole('button', { name: 'Cash' })).not.toBeInTheDocument();
    expect(within(payDialog()).queryByTestId('bank-none')).not.toBeInTheDocument();
    expect(referenceField()).toHaveFocus();
    await user.click(tile('HBL'));
    expect(tile('HBL')).toHaveAttribute('aria-pressed', 'true');
    expect(tile('Meezan Bank')).toHaveAttribute('aria-pressed', 'false');
  });

  it('the reference is required only for a bank with the setting: the button waits for it on Meezan, not on HBL', async () => {
    stub();
    const user = await openCounter();
    await addPepsi(user);
    await user.click(bankButton()!);
    expect(within(payDialog()).getByTestId('reference-required')).toBeInTheDocument();
    expect(referenceField()).toHaveAttribute('placeholder', BANK_TEXT.referencePlaceholder);
    expect(confirmButton()).toBeDisabled();
    expect(within(payDialog()).getByTestId('pay-blocked')).toHaveTextContent('Meezan Bank needs a reference.');
    await user.click(tile('HBL'));
    expect(within(payDialog()).queryByTestId('reference-required')).not.toBeInTheDocument();
    expect(confirmButton()).toBeEnabled();
  });

  it('"Bank mein paid · Send" posts pay-and-send with one BANK part = the total and the reference; the receipt panel follows', async () => {
    const api = stub({ [`POST ${PAY_AND_SEND}`]: () => json({ order: paidOrder(), bill: bill({ total: '120.00', change_due: '0.00' }), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(bankButton()!);
    await user.type(referenceField(), 'TRX-123456');
    await user.click(confirmButton());
    await screen.findByTestId('pay-result');
    const posts = api.calls('POST', PAY_AND_SEND);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({
      pos_counter_id: 'k1', order_type: 'TAKEAWAY', expected_total: '120.00',
      payment: { expected_bill_total: '120.00', parts: [{ method_id: 'm-meezan', amount: '120.00', reference: 'TRX-123456' }] },
    });
    expect((posts[0]!.body as { payment: { parts: object[] } }).payment.parts[0]).not.toHaveProperty('tendered');
    expect(keysOf(api, PAY_AND_SEND)[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(api.calls('POST', '/api/pos/orders')).toHaveLength(0);
  });

  it('Enter in the reference field pays when valid', async () => {
    const api = stub({ [`POST ${PAY_AND_SEND}`]: () => json({ order: paidOrder(), bill: bill({ total: '120.00', change_due: '0.00' }), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.keyboard('{F8}');
    await user.keyboard('{Enter}');
    expect(api.calls('POST', PAY_AND_SEND)).toHaveLength(0);
    await user.type(referenceField(), 'TRX-9{Enter}');
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', PAY_AND_SEND)).toHaveLength(1);
  });

  it('a lost answer shows Retry (the button stays disabled); Retry sends the same key and body', async () => {
    let attempt = 0;
    const api = stub({
      [`POST ${PAY_AND_SEND}`]: () => {
        attempt += 1;
        if (attempt === 1) throw new TypeError('Failed to fetch');
        return json({ order: paidOrder(), bill: bill({ total: '120.00' }), receipt: receipt() }, 201);
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(bankButton()!);
    await user.click(tile('HBL'));
    await user.click(confirmButton());
    const retry = await within(payDialog()).findByRole('button', { name: 'Retry' });
    expect(confirmButton()).toBeDisabled();
    await user.click(retry);
    await screen.findByTestId('pay-result');
    const keys = keysOf(api, PAY_AND_SEND);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(api.calls('POST', PAY_AND_SEND)[1]!.body).toEqual(api.calls('POST', PAY_AND_SEND)[0]!.body);
  });

  it('a refusal (inactive bank) stays in the window with its message and reads the start data again', async () => {
    const api = stub({ [`POST ${PAY_AND_SEND}`]: () => apiError(409, 'PAYMENT_METHOD_INACTIVE', 'Switched off') });
    const user = await openCounter();
    await addPepsi(user);
    const starts = api.calls('GET', '/api/pos/start').length;
    await user.click(bankButton()!);
    await user.click(tile('HBL'));
    await user.click(confirmButton());
    expect(await within(payDialog()).findByTestId('pay-error')).toHaveTextContent('PAYMENT_METHOD_INACTIVE');
    await waitFor(() => expect(api.calls('GET', '/api/pos/start').length).toBeGreaterThan(starts));
  });

  it('with a Cashier\'s COUNTER cart discount (1.8) the approver popup opens first and the payment and the approver go in one call', async () => {
    const api = stub({ [`POST ${PAY_AND_SEND}`]: () => json({ order: paidOrder(), bill: bill({ total: '108.00' }), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Discount' }));
    const discount = await screen.findByRole('dialog', { name: 'Discount on this order' });
    await user.click(within(discount).getByRole('button', { name: '10 %' }));
    await user.click(within(discount).getByRole('button', { name: 'Regular customer' }));
    await user.click(within(discount).getByRole('button', { name: 'Apply discount' }));
    await user.keyboard('{F8}');
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 108');
    await user.click(tile('HBL'));
    await user.click(confirmButton());
    expect(api.calls('POST', PAY_AND_SEND)).toHaveLength(0);
    const approver = screen.getByTestId('approver-dialog').closest('dialog') as HTMLElement;
    await user.type(within(approver).getByLabelText('Manager user name'), 'manager');
    await user.type(within(approver).getByLabelText('Manager password'), 'Secret-1');
    await user.click(within(approver).getByRole('button', { name: APPROVER_TEXT.approve }));
    await screen.findByTestId('pay-result');
    const posts = api.calls('POST', PAY_AND_SEND);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({
      discount: { kind: 'PERCENT', value: '10.00', approver: { username: 'manager', password: 'Secret-1' } },
      payment: { expected_bill_total: '108.00', parts: [{ method_id: 'm-hbl', amount: '108.00' }] },
    });
  });

  it('the ordinary Pay window lists the banks as methods (split: cash + bank with its reference field)', async () => {
    const api = stub({ [`POST ${PAY_AND_SEND}`]: () => json({ order: paidOrder(), bill: bill(), receipt: receipt() }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Pay & Send' }));
    const methods = within(within(payDialog()).getByRole('group', { name: 'Pay by' })).getAllByRole('button');
    expect(methods.map(button => button.textContent)).toEqual(['Cash', 'Card', 'JazzCash', 'Meezan Bank', 'HBL', 'Credit (udhaar)']);
    await user.click(within(payDialog()).getByRole('button', { name: '+ Add method' }));
    await user.click(within(within(payDialog()).getByRole('group', { name: 'Add method' })).getByRole('button', { name: 'Meezan Bank' }));
    const bank = within(payDialog()).getByTestId('pay-part-BANK');
    expect(within(bank).getByTestId('reference-required')).toBeInTheDocument();
    await user.clear(within(bank).getByLabelText('Meezan Bank amount'));
    await user.type(within(bank).getByLabelText('Meezan Bank amount'), '100');
    await user.type(within(bank).getByLabelText(/Reference/), 'TRX-7');
    await user.type(within(payDialog()).getByLabelText('Amount given'), '20');
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 120 & Send' }));
    await screen.findByTestId('pay-result');
    expect(api.calls('POST', PAY_AND_SEND)[0]!.body).toMatchObject({
      payment: { parts: [{ method_id: 'm-cash', amount: '20.00', tendered: '20.00' }, { method_id: 'm-meezan', amount: '100.00', reference: 'TRX-7' }] },
    });
  });
});

describe('Billing setup: banks (F-5, D-7)', () => {
  const SETUP_MEEZAN = { ...MEEZAN, account_no: '0123-4567890-01', account_last4: '9001' };
  function setup(routes: Record<string, RouteHandler> = {}) {
    return stubApi({
      'GET /api/pos/bill-settings': () => json(NO_TAX),
      'GET /api/pos/payment-methods': () => json([CASH, CARD, SETUP_MEEZAN]),
      ...routes,
    });
  }

  it('the list shows the kind Bank and only "A/c …9001", never the full number', async () => {
    setup();
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    const row = await screen.findByTestId('method-m-meezan');
    expect(row).toHaveTextContent('Meezan BankA/c …9001Bank');
    expect(screen.getByRole('table', { name: 'Payment methods' })).not.toHaveTextContent('0123-4567890-01');
  });

  it('adds a bank: Card / Online / Bank; Bank asks the account number (checked), "Transaction number zaroori" starts on; the server\'s answer joins the list', async () => {
    const created = { ...HBL, id: 'm-new', name: 'Bank Alfalah', account_no: 'PK36 ALFH 0001 2345 6789 3346', account_last4: '3346', reference_required: true };
    const api = setup({ 'POST /api/pos/payment-methods': () => json(created, 201) });
    const user = userEvent.setup();
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    await user.click(await screen.findByRole('button', { name: 'Add method' }));
    const dialog = screen.getByRole('dialog', { name: 'Add payment method' });
    expect(within(within(dialog).getByRole('radiogroup', { name: 'Kind' })).getAllByRole('radio').map(radio => radio.textContent)).toEqual(['Card', 'Online', 'Bank']);
    expect(within(dialog).queryByLabelText(/Account number/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'Bank' }));
    expect(within(dialog).getByRole('checkbox', { name: BANK_TEXT.referenceRequired })).toBeChecked();
    await user.type(within(dialog).getByLabelText(/^Name/), 'Bank Alfalah');
    await user.type(within(dialog).getByLabelText(/Account number/), '12/3');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText(BANK_TEXT.accountError)).toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/payment-methods')).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText(/Account number/));
    await user.type(within(dialog).getByLabelText(/Account number/), ' PK36 ALFH 0001 2345 6789 3346 ');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/payment-methods')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/payment-methods')[0]!.body).toEqual({
      name: 'Bank Alfalah', kind: 'BANK', reference_required: true, sort_order: 5, account_no: 'PK36 ALFH 0001 2345 6789 3346',
    });
    expect(await screen.findByTestId('account-m-new')).toHaveTextContent('A/c …3346');
  });

  it('a Card method sends no account number', async () => {
    const api = setup({ 'POST /api/pos/payment-methods': () => json({ ...CARD, id: 'm-c2', name: 'Visa' }, 201) });
    const user = userEvent.setup();
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    await user.click(await screen.findByRole('button', { name: 'Add method' }));
    const dialog = screen.getByRole('dialog', { name: 'Add payment method' });
    await user.type(within(dialog).getByLabelText(/^Name/), 'Visa');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/payment-methods')).toHaveLength(1));
    expect(api.calls('POST', '/api/pos/payment-methods')[0]!.body).not.toHaveProperty('account_no');
  });

  it('edit shows the full number; a change sends only account_no; the server\'s refusal is shown', async () => {
    const answers = [() => apiError(400, 'VALIDATION_ERROR', 'Bad', { issues: [{ path: ['account_no'], message: 'Account number is not valid' }] }), () => json({ ...SETUP_MEEZAN, account_no: '0123-4567890-02', account_last4: '9002' })];
    const api = setup({ 'PATCH /api/pos/payment-methods/m-meezan': () => answers.shift()!() });
    const user = userEvent.setup();
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    await user.click(await screen.findByRole('button', { name: 'Edit Meezan Bank' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Meezan Bank' });
    expect(within(dialog).getByText('Kind: Bank (a method keeps its kind).')).toBeInTheDocument();
    const field = within(dialog).getByLabelText(/Account number/);
    expect(field).toHaveValue('0123-4567890-01');
    await user.clear(field);
    await user.type(field, '0123-4567890-02');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Account number is not valid');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.calls('PATCH', '/api/pos/payment-methods/m-meezan')).toHaveLength(2));
    expect(api.calls('PATCH', '/api/pos/payment-methods/m-meezan')[1]!.body).toEqual({ account_no: '0123-4567890-02' });
    expect(await screen.findByTestId('account-m-meezan')).toHaveTextContent('A/c …9002');
  });
});

describe('Refund of a bank part (F-6, D-8)', () => {
  it('a BANK part refunds to the bank with an optional reference, or offers "Pay back in cash" like a card', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
    const base = paidBill();
    const bankBill = paidBill({
      payments: base.payments.map(payment => (payment.method_kind === 'CARD' ? { ...payment, method_id: 'm-meezan', method_name: 'Meezan Bank', method_kind: 'BANK', reference: 'TRX-1' } : payment)),
    });
    const stubbed = stubApi({
      'GET /api/pos/orders/o9/bill': () => json({ bill: bankBill, receipt: {} }),
      'GET /api/pos/shifts/current': () => json({ shift: shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '5465.00' } }) }),
      'POST /api/pos/bills/b1201/refunds': () => json({ refund: refundOf(), receipt: refundReceipt(), order: paidPos5Order() }, 201),
    });
    const onDone = vi.fn();
    renderWithAuth(
      <RefundDialog order={paidPos5Order()} mode="DIRECT" hasShift openDate="2026-12-13" print={vi.fn<(node: ReactNode) => void>()} onDone={onDone} onClose={() => {}} />,
      { role: 'MANAGER' },
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    const dialog = (await screen.findByTestId('refund-dialog')).closest('dialog') as HTMLElement;
    const part = (no: number) => within(dialog).getByTestId(`refund-part-${no}`);
    expect(within(part(2)).getByRole('checkbox', { name: 'Pay back in cash' })).toBeInTheDocument();
    for (const no of [1, 2, 3]) await user.clear(within(part(no)).getByLabelText('Refund (Rs)'));
    await user.type(within(part(2)).getByLabelText('Refund (Rs)'), '200');
    await user.type(within(part(2)).getByLabelText('Reference (optional)'), 'TRX-BACK');
    await user.click(within(dialog).getByRole('button', { name: 'Wrong item' }));
    await user.click(within(dialog).getByRole('button', { name: 'Refund' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(stubbed.calls('POST', '/api/pos/bills/b1201/refunds')[0]?.body).toMatchObject({
      parts: [{ payment_id: 'p2', amount: '200.00', payout_kind: 'BANK', reference: 'TRX-BACK' }],
    });
  });
});

describe('"Bank (total)" in the reports (F-9, D-6)', () => {
  const banks = [
    { method_id: 'm-meezan', method_name: 'Meezan Bank', kind: 'BANK' as const, received: '5000.00', refunded: '200.00', net: '4800.00', parts: 3, from_riders: '0.00' },
    { method_id: 'm-hbl', method_name: 'HBL', kind: 'BANK' as const, received: '1500.50', refunded: '0.00', net: '1500.50', parts: 1, from_riders: '0.00' },
  ];
  const withBanks = () => {
    const report = dayReport();
    return { ...report, money: { ...report.money, by_method: [...report.money.by_method, ...banks] } };
  };

  it('the day report lists each bank and a "Bank (total)" row after them; none without a bank', async () => {
    stubApi({
      'GET /api/pos/reports/day': () => json(withBanks()),
      'GET /api/pos/days': () => json([{ ...DAY, status: 'CLOSED' as const, closed_at: '2026-12-13T18:41:00.000Z', closed_by_name: 'Bilal Khan' }]),
      'GET /api/pos/bill-settings': () => json(NO_TAX),
    });
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day' });
    const table = await screen.findByRole('table', { name: 'Payment methods' });
    expect(table).toHaveTextContent('Meezan Bank');
    expect(table).toHaveTextContent('HBL');
    const footer = within(table).getByTestId('bank-total').closest('tr')!;
    expect(footer).toHaveTextContent('Bank (total)6,500.502006,300.5040');
  });

  it('the day report without a bank has no Bank row', async () => {
    stubApi({
      'GET /api/pos/reports/day': () => json(dayReport()),
      'GET /api/pos/days': () => json([{ ...DAY, status: 'CLOSED' as const, closed_at: '2026-12-13T18:41:00.000Z', closed_by_name: 'Bilal Khan' }]),
      'GET /api/pos/bill-settings': () => json(NO_TAX),
    });
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day' });
    await screen.findByRole('table', { name: 'Payment methods' });
    expect(screen.queryByTestId('bank-total')).not.toBeInTheDocument();
  });

  it('the 80 mm summary prints "Bank (total)" under the bank lines', () => {
    render(<DaySummary80 report={withBanks()} printedBy="Bilal Khan" printedAt="2026-12-13T18:58:00.000Z" />);
    expect(screen.getByTestId('day-summary-80')).toHaveTextContent('Bank (total)6,500.50 / -200 / 6,300.50');
  });

  it('my shift lists each bank and the Bank total; the expected cash does not change', async () => {
    const detail = shiftDetail();
    stubApi({
      'GET /api/pos/shifts/current': () =>
        json({
          shift: {
            ...detail,
            figures: {
              ...detail.figures,
              by_method: [
                ...detail.figures.by_method,
                { method_id: 'm-meezan', method_name: 'Meezan Bank', kind: 'BANK', sales: '2000.00', collections: '0.00', count: 2 },
                { method_id: 'm-hbl', method_name: 'HBL', kind: 'BANK', sales: '500.00', collections: '0.00', count: 1 },
              ],
            },
          },
        }),
    });
    renderWithAuth(<MyShiftPage />, { role: 'CASHIER', route: '/pos/shift' });
    expect(await screen.findByTestId('method-bank-total')).toHaveTextContent('Bank (total) (3)Rs 2,500');
    expect(screen.getAllByTestId('method-BANK').map(row => row.textContent)).toEqual(['Meezan Bank (2)Rs 2,000', 'HBL (1)Rs 500']);
    expect(screen.getByTestId('tile-expected')).toHaveTextContent('Rs 20,150');
  });
});
