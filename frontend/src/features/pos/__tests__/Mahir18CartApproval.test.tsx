import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { ApproverDialog } from '../approvals/ApproverDialog';
import { APPROVER_TEXT } from '../messages';
import { PosPage } from '../order/PosPage';
import { PENDING_SEND_KEY, savePendingSend, withoutApproverPassword, type PendingSend } from '../order/send-store';
import type { PosStart } from '../types';
import { createdOrder } from './pos2-fixtures';
import { bill, json, paidOrder, payRoutes, payStart, receipt } from './pos3-fixtures';

/*
 * Mahir 1.8, new order (cart): mahir-1.8-discount-popup-contract.md 2 D-3, 4 S-4, 9 F-1, F-3 – F-6. A Cashier's cart
 * discount waits in the cart ("Manager approval needed"); the approver popup comes at Send, Send & Print, Pay & Send
 * or Cash & Send and its password travels in that one call only. Only fetch is stubbed.
 */

type Stub = ReturnType<typeof stubApi>;
type User = ReturnType<typeof userEvent.setup>;

const SECRET = 'Manager-Secret-1';
const ORDERS = '/api/pos/orders';
const PAY_AND_SEND = '/api/pos/orders/pay-and-send';
const UNPAID_PRINT = 'POST /api/pos/orders/o9/unpaid-bill/print';
const CASHIER_DISCOUNT = { kind: 'PERCENT', value: '10.00', reason: 'Regular customer', expected_amount: '12.00' };

beforeEach(() => {
  localStorage.setItem('pos.counter_id', 'k1');
  vi.spyOn(window, 'print').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

function stub(routes: Record<string, RouteHandler> = {}, start: PosStart = payStart()) {
  return stubApi(payRoutes(routes, start));
}

function keysOf(api: Stub, path: string): string[] {
  return api.fetchMock.mock.calls
    .filter(([input, init]) => `${(init as RequestInit | undefined)?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}` === `POST ${path}`)
    .map(([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key'] ?? '');
}

async function openCounter(role: 'CASHIER' | 'MANAGER' = 'CASHIER') {
  const user = userEvent.setup();
  renderWithAuth(<PosPage />, { role, route: '/pos' });
  await screen.findByTestId('tile-a1');
  return user;
}

const cart = () => screen.getByRole('complementary', { name: 'Cart' });
const approverDialog = () => screen.getByTestId('approver-dialog').closest('dialog') as HTMLElement;
const queryApprover = () => screen.queryByTestId('approver-dialog');
const userField = () => within(approverDialog()).getByLabelText('Manager user name') as HTMLInputElement;
const passwordField = () => within(approverDialog()).getByLabelText('Manager password') as HTMLInputElement;
const payDialog = () => screen.getByTestId('pay-dialog').closest('dialog') as HTMLElement;
const stored = () => sessionStorage.getItem(PENDING_SEND_KEY);

async function addPepsi(user: User) {
  await user.click(within(screen.getByRole('navigation', { name: 'Menu categories' })).getByRole('button', { name: /^Drinks/ }));
  await user.click(screen.getByTestId('tile-a2'));
}

/** The Cashier's cart discount: 10 % "Regular customer" on the Pepsi (Rs 120 → Rs 108). */
async function giveCartDiscount(user: User) {
  await user.click(within(cart()).getByRole('button', { name: 'Discount' }));
  const dialog = await screen.findByRole('dialog', { name: 'Discount on this order' });
  await user.click(within(dialog).getByRole('button', { name: '10 %' }));
  await user.click(within(dialog).getByRole('button', { name: 'Regular customer' }));
  await user.click(within(dialog).getByRole('button', { name: 'Apply discount' }));
}

async function approve(user: User, password = SECRET, name = 'manager') {
  if (userField().value !== name) {
    await user.clear(userField());
    await user.type(userField(), name);
  }
  await user.type(passwordField(), password);
  await user.click(within(approverDialog()).getByRole('button', { name: APPROVER_TEXT.approve }));
}

describe('Mahir 1.8 F-3: the Cashier\'s cart discount', () => {
  it('a Cashier (REQUEST) has the Discount button; the cart dialog says the password comes at Send; the row shows "Manager approval needed"', async () => {
    stub();
    const user = await openCounter();
    await addPepsi(user);
    await user.click(within(cart()).getByRole('button', { name: 'Discount' }));
    const dialog = await screen.findByRole('dialog', { name: 'Discount on this order' });
    expect(within(dialog).getByTestId('cart-discount-counter-note')).toHaveTextContent(APPROVER_TEXT.cartNote);
    expect(within(dialog).queryByTestId('approver-fields')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '10 %' }));
    await user.click(within(dialog).getByRole('button', { name: 'Regular customer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Apply discount' }));
    expect(within(cart()).getByTestId('cart-discount')).toHaveTextContent('DISCOUNT 10 % (RS):−12');
    expect(within(cart()).getByTestId('cart-discount-approval')).toHaveTextContent('Manager approval needed');
    expect(queryApprover()).not.toBeInTheDocument();
  });

  it('a Manager (DIRECT) gives it with no badge and Quick Order sends at once, with no popup and no approver', async () => {
    const api = stub({ 'POST /api/pos/orders': () => json(createdOrder(), 201) }, payStart({ can: { discount: 'DIRECT', cancel: 'DIRECT', refund: 'DIRECT' } }));
    const user = await openCounter('MANAGER');
    await addPepsi(user);
    await giveCartDiscount(user);
    expect(within(cart()).queryByTestId('cart-discount-approval')).not.toBeInTheDocument();
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await waitFor(() => expect(api.calls('POST', ORDERS)).toHaveLength(1));
    expect(queryApprover()).not.toBeInTheDocument();
    expect(api.calls('POST', ORDERS)[0]!.body).toMatchObject({ discount: CASHIER_DISCOUNT });
    expect((api.calls('POST', ORDERS)[0]!.body as { discount: object }).discount).not.toHaveProperty('approver');
    expect((api.calls('POST', ORDERS)[0]!.body as { discount: object }).discount).not.toHaveProperty('approval');
  });

  it('Hold order still drops the discount (1.6 D-7): no popup, no discount in the held body', async () => {
    const api = stub({ 'POST /api/pos/drafts': () => json({ id: 'dr9' }, 201) });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Hold order' }));
    await waitFor(() => expect(api.calls('POST', '/api/pos/drafts')).toHaveLength(1));
    expect(queryApprover()).not.toBeInTheDocument();
    expect(api.calls('POST', '/api/pos/drafts')[0]!.body).not.toHaveProperty('discount');
    expect(api.calls('POST', ORDERS)).toHaveLength(0);
  });
});

describe('Mahir 1.8 F-1, F-4: Send and Send & Print with a Cashier\'s cart discount', () => {
  it('Quick Order opens the popup (nothing posted); "Manager se pakka" makes one call with discount.approver; nothing of the password is stored', async () => {
    const seenInStorage: (string | null)[] = [];
    const api = stub({
      'POST /api/pos/orders': () => {
        seenInStorage.push(stored());
        return json(createdOrder(), 201);
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    expect(api.calls('POST', ORDERS)).toHaveLength(0);
    const summary = within(approverDialog()).getByTestId('approver-summary');
    expect(summary).toHaveTextContent('10 % · Rs 12');
    expect(summary).toHaveTextContent('Rs 108');
    expect(summary).toHaveTextContent('Regular customer');
    expect(passwordField()).toHaveAttribute('type', 'password');
    expect(passwordField()).toHaveAttribute('autocomplete', 'off');
    expect(userField()).toHaveAttribute('autocomplete', 'off');
    expect(passwordField().getAttribute('name')).not.toBe('password');
    expect(passwordField().closest('form')).toBeNull();

    await approve(user);
    await waitFor(() => expect(queryApprover()).not.toBeInTheDocument());
    const posts = api.calls('POST', ORDERS);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({ discount: { ...CASHIER_DISCOUNT, approver: { username: 'manager', password: SECRET } } });
    expect(keysOf(api, ORDERS)[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    // The send was kept during the call, with the user name but never the password (F-6).
    expect(seenInStorage[0]).toContain('"username":"manager"');
    expect(seenInStorage[0]).not.toContain(SECRET);
    expect(stored()).toBeNull();
    expect(within(cart()).queryByTestId('cart-discount-approval')).not.toBeInTheDocument();
  });

  it('refusals stay in the popup with their text, the password is cleared each time, and every try keeps the same key', async () => {
    const answers = [
      () => apiError(403, 'APPROVER_NOT_ACCEPTED'),
      () => apiError(423, 'APPROVER_LOCKED', 'locked', { details: { locked_until: '2026-12-13T12:15:00.000Z' } }),
      () => apiError(429, 'APPROVER_TOO_MANY_TRIES'),
      () => json(createdOrder(), 201),
    ];
    const api = stub({ 'POST /api/pos/orders': () => answers.shift()!() });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));

    await approve(user, 'wrong-1');
    expect(await within(approverDialog()).findByTestId('approver-problem')).toHaveTextContent(APPROVER_TEXT.notAccepted);
    expect(passwordField().value).toBe('');
    expect(stored() ?? '').not.toContain('wrong-1');

    await approve(user, 'wrong-2');
    await waitFor(() => expect(within(approverDialog()).getByTestId('approver-problem')).toHaveTextContent('Account band hai'));
    expect(passwordField().value).toBe('');

    await approve(user, 'wrong-3');
    await waitFor(() => expect(within(approverDialog()).getByTestId('approver-problem')).toHaveTextContent(APPROVER_TEXT.tooMany));

    await approve(user);
    await waitFor(() => expect(queryApprover()).not.toBeInTheDocument());
    const keys = keysOf(api, ORDERS);
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(1);
    // No toast or text on the page carries a password.
    expect(document.body.textContent).not.toContain('wrong-');
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('needs both fields; "Wapas" closes with nothing posted and nothing kept', async () => {
    const api = stub();
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await user.click(within(approverDialog()).getByRole('button', { name: APPROVER_TEXT.approve }));
    expect(within(approverDialog()).getByTestId('approver-problem')).toHaveTextContent(APPROVER_TEXT.missing);
    await user.type(passwordField(), SECRET);
    await user.click(within(approverDialog()).getByRole('button', { name: APPROVER_TEXT.back }));
    expect(queryApprover()).not.toBeInTheDocument();
    expect(api.calls('POST', ORDERS)).toHaveLength(0);
    expect(stored()).toBeNull();
    // The cart keeps the discount, still waiting for approval.
    expect(within(cart()).getByTestId('cart-discount-approval')).toBeInTheDocument();
  });

  it('Send & Print: the popup first, then one call with the approver, then the unpaid bill prints', async () => {
    const api = stub({
      'POST /api/pos/orders': () => json(createdOrder(), 201),
      [UNPAID_PRINT]: () => json({ receipt: receipt({ kind: 'UNPAID_BILL', bill_number: null, payments: [] }) }),
    });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Send & Print' }));
    expect(api.calls('POST', ORDERS)).toHaveLength(0);
    await approve(user);
    await waitFor(() => expect(api.calls('POST', '/api/pos/orders/o9/unpaid-bill/print')).toHaveLength(1));
    expect(api.calls('POST', ORDERS)[0]!.body).toMatchObject({ discount: { approver: { username: 'manager', password: SECRET } } });
  });

  it('a lost answer: the Retry banner keeps no password; Retry answered 409 APPROVER_PASSWORD_REQUIRED re-opens the popup (user name kept) with the same key', async () => {
    const seen: unknown[] = [];
    const answers: (() => Response)[] = [
      () => {
        throw new TypeError('Failed to fetch');
      },
      () => apiError(409, 'APPROVER_PASSWORD_REQUIRED'),
      () => json(createdOrder(), 201),
    ];
    const api = stub({
      'POST /api/pos/orders': ({ body }) => {
        seen.push(body);
        return answers.shift()!();
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await approve(user);
    const retry = await screen.findByRole('button', { name: 'Retry sending' });
    expect(queryApprover()).not.toBeInTheDocument();
    expect(stored()).toContain('"username":"manager"');
    expect(stored()).not.toContain(SECRET);

    // 1.7 failure guard: while Retry waits, nothing else is sent and no popup opens.
    await user.keyboard('{Control>}{Enter}{/Control}');
    await user.keyboard('{F9}');
    expect(queryApprover()).not.toBeInTheDocument();
    expect(screen.queryByTestId('pay-dialog')).not.toBeInTheDocument();
    expect(api.calls('POST', ORDERS)).toHaveLength(1);

    await user.click(retry);
    await screen.findByTestId('approver-dialog');
    expect(seen[1]).toMatchObject({ discount: { approver: { username: 'manager' } } });
    expect((seen[1] as { discount: { approver: object } }).discount.approver).not.toHaveProperty('password');
    expect(userField().value).toBe('manager');
    expect(passwordField().value).toBe('');

    await approve(user);
    await waitFor(() => expect(queryApprover()).not.toBeInTheDocument());
    const keys = keysOf(api, ORDERS);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(seen[2]).toMatchObject({ discount: { approver: { username: 'manager', password: SECRET } } });
    expect(stored()).toBeNull();
  });

  it('another refusal after the password (e.g. a closed day) closes the popup and is handled as today', async () => {
    const api = stub({ 'POST /api/pos/orders': () => apiError(409, 'NO_OPEN_DAY', 'No business day is open.') });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Quick Order' }));
    await approve(user);
    await waitFor(() => expect(queryApprover()).not.toBeInTheDocument());
    expect(api.calls('POST', ORDERS)).toHaveLength(1);
    expect(stored()).toBeNull();
  });
});

describe('Mahir 1.8 F-5: Pay & Send and Cash & Send with a Cashier\'s cart discount', () => {
  const PAID = () => json({ order: paidOrder(), bill: bill({ total: '108.00', change_due: '0.00' }), receipt: receipt() }, 201);

  it('Cash & Send (F9): Pay opens the popup over the Pay window; the payment and the approver go in one call; nothing stored keeps the password', async () => {
    const seenInStorage: (string | null)[] = [];
    const api = stub({
      'POST /api/pos/orders/pay-and-send': () => {
        seenInStorage.push(stored());
        return PAID();
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.keyboard('{F9}');
    expect(within(payDialog()).getByTestId('pay-total')).toHaveTextContent('Rs 108');
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 108 & Send' }));
    expect(api.calls('POST', PAY_AND_SEND)).toHaveLength(0);
    expect(within(approverDialog()).getByTestId('approver-summary')).toHaveTextContent('Rs 108');
    await approve(user);
    await screen.findByTestId('pay-result');
    expect(queryApprover()).not.toBeInTheDocument();
    const posts = api.calls('POST', PAY_AND_SEND);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.body).toMatchObject({
      discount: { ...CASHIER_DISCOUNT, approver: { username: 'manager', password: SECRET } },
      payment: { expected_bill_total: '108.00', parts: [{ method_id: 'm-cash', amount: '108.00' }] },
    });
    expect(seenInStorage[0]).toContain('"username":"manager"');
    expect(seenInStorage[0]).not.toContain(SECRET);
    expect(api.calls('POST', ORDERS)).toHaveLength(0);
  });

  it('Pay & Send: a 403 stays in the popup (Pay window still open); the next try keeps the key and pays', async () => {
    const answers = [() => apiError(403, 'APPROVER_NOT_ACCEPTED'), PAID];
    const api = stub({ 'POST /api/pos/orders/pay-and-send': () => answers.shift()!() });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.click(within(cart()).getByRole('button', { name: 'Pay & Send' }));
    await user.type(within(payDialog()).getByLabelText('Amount given'), '200');
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 108 & Send' }));
    await approve(user, 'wrong-1');
    expect(await within(approverDialog()).findByTestId('approver-problem')).toHaveTextContent(APPROVER_TEXT.notAccepted);
    expect(passwordField().value).toBe('');
    expect(screen.getByTestId('pay-dialog')).toBeInTheDocument();
    await approve(user);
    await screen.findByTestId('pay-result');
    const keys = keysOf(api, PAY_AND_SEND);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it('a lost payment answer: Retry without the password answers 409 and re-opens the popup with the same key', async () => {
    const seen: unknown[] = [];
    const answers: (() => Response)[] = [
      () => {
        throw new TypeError('Failed to fetch');
      },
      () => apiError(409, 'APPROVER_PASSWORD_REQUIRED'),
      PAID,
    ];
    const api = stub({
      'POST /api/pos/orders/pay-and-send': ({ body }) => {
        seen.push(body);
        return answers.shift()!();
      },
    });
    const user = await openCounter();
    await addPepsi(user);
    await giveCartDiscount(user);
    await user.keyboard('{F9}');
    await user.click(within(payDialog()).getByRole('button', { name: 'Pay Rs 108 & Send' }));
    await approve(user);
    const retry = await within(payDialog()).findByRole('button', { name: 'Retry' });
    expect(queryApprover()).not.toBeInTheDocument();
    expect(stored()).not.toContain(SECRET);
    await user.click(retry);
    await screen.findByTestId('approver-dialog');
    expect((seen[1] as { discount: { approver: object } }).discount.approver).toEqual({ username: 'manager' });
    expect(userField().value).toBe('manager');
    await approve(user);
    await screen.findByTestId('pay-result');
    const keys = keysOf(api, PAY_AND_SEND);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });
});

describe('Mahir 1.8 F-6: savePendingSend strips the password', () => {
  it('approver.password and discount.approver.password never reach sessionStorage; the user name stays', () => {
    const owner = { userId: 'u1', branchId: 'b1' };
    const pending = {
      ...owner,
      key: 'k-1',
      kind: 'PAY_AND_SEND',
      orderId: null,
      label: 'Takeaway',
      body: {
        pos_counter_id: 'k1', order_type: 'TAKEAWAY', menu_version: '1', expected_total: '120.00', lines: [],
        discount: { ...CASHIER_DISCOUNT, approver: { username: 'manager', password: SECRET } },
        approver: { username: 'manager', password: SECRET },
        payment: { expected_bill_total: '108.00', parts: [] },
      },
    } as unknown as PendingSend;
    savePendingSend(pending);
    const raw = stored()!;
    expect(raw).not.toContain(SECRET);
    expect(raw).not.toContain('password');
    expect(JSON.parse(raw).body.discount.approver).toEqual({ username: 'manager' });
    expect(JSON.parse(raw).body.approver).toEqual({ username: 'manager' });
    // The original object is not changed (the in-flight call still carries the password).
    expect((pending.body as { discount: { approver: { password: string } } }).discount.approver.password).toBe(SECRET);
    expect(JSON.stringify(withoutApproverPassword(pending))).not.toContain(SECRET);
  });
});

describe('Mahir 1.8 F-1: ApproverDialog', () => {
  const SUMMARY = { discount: '10 %', amount: '12.00', newTotal: '108.00', reason: 'Regular customer' };

  it('clears the password after a success and a failure; Esc and "Wapas" close it', async () => {
    const onClose = vi.fn();
    let fail = true;
    const onSubmit = vi.fn(async (approver: { username: string; password: string }) => {
      expect(approver.username).toBe('manager');
      await Promise.resolve();
      if (fail) {
        fail = false;
        throw new ApiError(403, 'APPROVER_NOT_ACCEPTED', 'x');
      }
    });
    const user = userEvent.setup();
    renderWithAuth(<ApproverDialog summary={SUMMARY} onSubmit={onSubmit} onClose={onClose} />, { role: 'CASHIER' });
    expect(userField()).toHaveFocus();
    await approve(user, 'wrong-1');
    expect(await within(approverDialog()).findByTestId('approver-problem')).toHaveTextContent(APPROVER_TEXT.notAccepted);
    expect(passwordField().value).toBe('');
    await user.type(passwordField(), SECRET);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit).toHaveBeenLastCalledWith({ username: 'manager', password: SECRET });
    expect(passwordField().value).toBe('');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(within(approverDialog()).getByRole('button', { name: APPROVER_TEXT.back }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('a retry starts with the user name filled and the focus on the password; a double press sends once', async () => {
    let release: () => void = () => undefined;
    const onSubmit = vi.fn(() => new Promise<void>(resolve => (release = resolve)));
    const user = userEvent.setup();
    renderWithAuth(<ApproverDialog summary={{ ...SUMMARY, newTotal: null }} initialUsername="manager" onSubmit={onSubmit} onClose={() => {}} />, { role: 'CASHIER' });
    expect(userField().value).toBe('manager');
    expect(passwordField()).toHaveFocus();
    expect(within(approverDialog()).getByTestId('approver-summary')).not.toHaveTextContent('Naya total');
    await user.type(passwordField(), SECRET);
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    release();
  });
});
