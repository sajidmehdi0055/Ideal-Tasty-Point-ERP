import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { DiscountDialog } from '../approvals/DiscountDialog';
import { OrderMoney } from '../approvals/OrderMoney';
import { DayReportPage } from '../reports/DayReportPage';
import type { PosOrder } from '../types';
import { DAY } from './pos2-fixtures';
import { NO_TAX } from './pos3-fixtures';
import { approvalRequest, dayReport, discountOf, pos5Order } from './pos5-fixtures';

/* Mahir 1.8: the discount popup with the manager's password (mahir-1.8-discount-popup-contract.md 4 S-4, 6, 9 F-1, F-2, F-7). */

const ROUTE = '/api/pos/orders/o9/discounts';
const SECRET = 'Manager-Secret-1';
const PRINT = { printed_at: '2026-12-13T16:05:00.000Z', total: '2550.00' };
const GIVEN = { discount: discountOf({ requested_by_name: 'Bilal Khan', approved_by_name: 'Manager Person' }), order: pos5Order() };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

function renderPopup(extra: { knownPrint?: typeof PRINT; order?: PosOrder; mode?: 'DIRECT' | 'REQUEST' } = {}) {
  const onDone = vi.fn();
  const mode = extra.mode ?? 'REQUEST';
  renderWithAuth(<DiscountDialog order={extra.order ?? pos5Order()} mode={mode} knownPrint={extra.knownPrint ?? null} onDone={onDone} onClose={() => {}} />, {
    role: mode === 'DIRECT' ? 'MANAGER' : 'CASHIER',
  });
  const dialog = screen.getByTestId('discount-dialog').closest('dialog') as HTMLElement;
  return { onDone, user: userEvent.setup(), dialog };
}

const passwordField = (dialog: HTMLElement) => within(dialog).getByLabelText('Manager password') as HTMLInputElement;
const userField = (dialog: HTMLElement) => within(dialog).getByLabelText('Manager user name') as HTMLInputElement;

async function fillDiscount(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.click(within(dialog).getByRole('button', { name: '10 %' }));
  await user.click(within(dialog).getByRole('button', { name: 'Regular customer' }));
}

async function fillApprover(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, password = SECRET) {
  await user.clear(userField(dialog));
  await user.type(userField(dialog), 'manager');
  await user.type(passwordField(dialog), password);
}

const posts = (stub: ReturnType<typeof stubApi>) => stub.calls('POST', ROUTE);
const keyOf = (stub: ReturnType<typeof stubApi>, index: number) =>
  ((stub.fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')[index]?.[1] as RequestInit).headers as Record<string, string>)['Idempotency-Key'];

describe('Mahir 1.8 discount popup: fields (S-4)', () => {
  it('a Cashier sees the manager box with both buttons; the password field is masked, autocomplete off, not named "password", outside any form', () => {
    const { dialog } = renderPopup();
    expect(within(dialog).getByText('Manager / Owner ki manzoori')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Request bhejein' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Manager se pakka' })).toBeInTheDocument();
    const password = passwordField(dialog);
    expect(password).toHaveAttribute('type', 'password');
    expect(password).toHaveAttribute('autocomplete', 'off');
    expect(userField(dialog)).toHaveAttribute('autocomplete', 'off');
    expect(password.getAttribute('name')).not.toBe('password');
    expect(password.closest('form')).toBeNull();
    expect(userField(dialog).closest('form')).toBeNull();
  });

  it('a Manager / Owner (DIRECT) sees no manager box and no popup buttons', () => {
    const { dialog } = renderPopup({ mode: 'DIRECT' });
    expect(within(dialog).queryByTestId('approver-fields')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Manager se pakka' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Give discount' })).toBeInTheDocument();
  });
});

describe('Mahir 1.8 discount popup: Request path unchanged (D-5)', () => {
  it('"Request bhejein" sends the POS-5 request without any approver, even when a user name and password were typed', async () => {
    const stub = stubApi({ [`POST ${ROUTE}`]: () => json({ approval_request: approvalRequest(), order: pos5Order({ pending_approval: 'DISCOUNT' }) }, 202) });
    const { onDone, user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Request bhejein' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ASKED' })));
    expect(posts(stub)).toHaveLength(1);
    expect(posts(stub)[0]?.body).toEqual({ line_id: null, kind: 'PERCENT', value: '10.00', reason: 'Regular customer', expected_amount: '255.00' });
  });
});

describe('Mahir 1.8 discount popup: Manager se pakka', () => {
  it('success: one call with approver, an Idempotency-Key, password cleared, GIVEN outcome', async () => {
    const stub = stubApi({ [`POST ${ROUTE}`]: () => json(GIVEN, 201) });
    const { onDone, user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ kind: 'GIVEN', order: GIVEN.order, discount: GIVEN.discount }));
    expect(posts(stub)).toHaveLength(1);
    expect(posts(stub)[0]?.body).toEqual({
      line_id: null, kind: 'PERCENT', value: '10.00', reason: 'Regular customer', expected_amount: '255.00', approver: { username: 'manager', password: SECRET },
    });
    expect(keyOf(stub, 0)).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(passwordField(dialog).value).toBe('');
  });

  it('needs the user name and the password before calling', async () => {
    const stub = stubApi({ [`POST ${ROUTE}`]: () => json(GIVEN, 201) });
    const { user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    expect(within(dialog).getByTestId('approver-problem')).toHaveTextContent('Manager ka user name aur password likhein.');
    expect(posts(stub)).toHaveLength(0);
  });

  it('wrong password (uniform 403 APPROVER_NOT_ACCEPTED): the popup stays open with the generic text, the password is cleared, the retry keeps the key', async () => {
    let first = true;
    const stub = stubApi({
      [`POST ${ROUTE}`]: () => {
        if (first) {
          first = false;
          return apiError(403, 'APPROVER_NOT_ACCEPTED', 'The user name or password is wrong, or this user may not approve a discount');
        }
        return json(GIVEN, 201);
      },
    });
    const { onDone, user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog, 'wrong-one');
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() =>
      expect(within(dialog).getByTestId('approver-problem')).toHaveTextContent('User name ya password ghalat hai, ya is user ko discount manzoor karne ki ijazat nahi. (403 · APPROVER_NOT_ACCEPTED)'),
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(passwordField(dialog).value).toBe('');
    expect(userField(dialog).value).toBe('manager');
    // The generic POS 403 ("no permission") text is not shown: the cashier is not signed out or told he lacks a permission.
    expect(within(dialog).queryByText(/permission/i)).not.toBeInTheDocument();
    await user.type(passwordField(dialog), SECRET);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'GIVEN' })));
    expect(keyOf(stub, 1)).toBe(keyOf(stub, 0));
    expect(posts(stub)[1]?.body).toMatchObject({ approver: { username: 'manager', password: SECRET } });
  });

  it('locked (423 APPROVER_LOCKED): "Account band hai hh:mm tak", password cleared', async () => {
    stubApi({ [`POST ${ROUTE}`]: () => apiError(423, 'APPROVER_LOCKED', 'Locked', { locked_until: '2026-12-13T16:20:00.000Z' }) });
    const { onDone, user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(within(dialog).getByTestId('approver-problem')).toHaveTextContent('Account band hai 21:20 tak. (423 · APPROVER_LOCKED)'));
    expect(passwordField(dialog).value).toBe('');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('too many tries (429 APPROVER_TOO_MANY_TRIES) stays in the popup', async () => {
    stubApi({ [`POST ${ROUTE}`]: () => apiError(429, 'APPROVER_TOO_MANY_TRIES') });
    const { user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(within(dialog).getByTestId('approver-problem')).toHaveTextContent('Bohat ghalat koshishen'));
    expect(passwordField(dialog).value).toBe('');
  });

  it('double-submit guard: a double click and Enter while the call runs send one request', async () => {
    let release: (value: Response) => void = () => {};
    const stub = stubApi({ [`POST ${ROUTE}`]: () => new Promise<Response>(resolve => (release = resolve)) });
    const { onDone, user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    const approve = within(dialog).getByRole('button', { name: 'Manager se pakka' });
    await user.dblClick(approve);
    await user.click(approve);
    expect(posts(stub)).toHaveLength(1);
    expect(within(dialog).getByRole('button', { name: 'Request bhejein' })).toBeDisabled();
    release(json(GIVEN, 201));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(posts(stub)).toHaveLength(1);
  });

  it('after an unpaid-bill print the banner shows and the call carries printed_bill_ack; a print in between (409) shows it and asks for the password again', async () => {
    let first = true;
    const stub = stubApi({
      [`POST ${ROUTE}`]: () => {
        if (first) {
          first = false;
          return apiError(409, 'UNPAID_BILL_PRINTED', 'Printed', PRINT);
        }
        return json(GIVEN, 201);
      },
    });
    const { onDone, user, dialog } = renderPopup();
    expect(within(dialog).queryByTestId('unpaid-print-banner')).not.toBeInTheDocument();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(within(dialog).getByTestId('unpaid-print-banner')).toHaveTextContent('Unpaid bill printed 21:05 for Rs 2,550'));
    expect(posts(stub)[0]?.body).not.toHaveProperty('printed_bill_ack');
    expect(passwordField(dialog).value).toBe('');
    await user.type(passwordField(dialog), SECRET);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts(stub)[1]?.body).toMatchObject({ printed_bill_ack: true, approver: { username: 'manager', password: SECRET } });
  });

  it('a known print is acknowledged in the first call', async () => {
    const stub = stubApi({ [`POST ${ROUTE}`]: () => json(GIVEN, 201) });
    const { onDone, user, dialog } = renderPopup({ knownPrint: PRINT });
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(posts(stub)[0]?.body).toMatchObject({ printed_bill_ack: true });
  });

  it('another error (409 ORDER_ALREADY_PAID) shows the POS message; the password is cleared', async () => {
    stubApi({ [`POST ${ROUTE}`]: () => apiError(409, 'ORDER_ALREADY_PAID') });
    const { user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(within(dialog).getAllByRole('alert').some(node => node.textContent?.includes('ORDER_ALREADY_PAID'))).toBe(true));
    expect(passwordField(dialog).value).toBe('');
  });

  it('the password never reaches localStorage or sessionStorage', async () => {
    stubApi({ [`POST ${ROUTE}`]: () => apiError(403, 'APPROVER_NOT_ACCEPTED') });
    const { user, dialog } = renderPopup();
    await fillDiscount(user, dialog);
    await fillApprover(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Manager se pakka' }));
    await waitFor(() => expect(within(dialog).getByTestId('approver-problem')).toBeInTheDocument());
    const stored = [localStorage, sessionStorage].flatMap(store => Array.from({ length: store.length }, (_, i) => store.getItem(store.key(i) ?? '') ?? ''));
    expect(stored.some(value => value.includes(SECRET))).toBe(false);
  });
});

describe('Mahir 1.8 labels (F-7)', () => {
  it('OrderMoney names a counter approval "(counter)" and a request approval without it', () => {
    const order = pos5Order({
      discounts: [
        discountOf({ id: 'd1', requested_by_name: 'Ali', approved_by_name: 'Bilal', approval_request_number: null }),
        discountOf({ id: 'd2', status: 'REMOVED', counted_amount: '0.00', requested_by_name: 'Ali', approved_by_name: 'Bilal', approval_request_number: 12 }),
      ],
    });
    renderWithAuth(
      <OrderMoney
        order={order}
        knownPrint={null}
        onOrder={() => {}}
        actions={{ can: { discount: 'REQUEST', cancel: 'REQUEST', refund: 'REQUEST' }, hasShift: true, openDate: '2026-12-13', print: () => {}, onSaved: () => {} }}
      />,
      { role: 'CASHIER' },
    );
    const list = screen.getByRole('list', { name: 'Discounts' });
    expect(within(list).getByText(/Ali, approved by Bilal \(counter\)/)).toBeInTheDocument();
    expect(within(list).getAllByText(/Ali, approved by Bilal/)).toHaveLength(2);
  });
});

describe('Mahir 1.8 labels (F-8)', () => {
  it('the day report names a counter approval "Bilal Khan (counter)" and a request "Bilal Khan (AR-12)"', async () => {
    const base = dayReport();
    const [asked] = base.actions.discounts;
    const report = { ...base, actions: { ...base.actions, discounts: [asked!, { ...asked!, id: 'ds2', approval_request_number: null, unpaid_bill_printed: null }] } };
    stubApi({
      'GET /api/pos/reports/day': () => json(report),
      'GET /api/pos/days': () => json([{ ...DAY, status: 'CLOSED' as const, closed_at: '2026-12-13T18:41:00.000Z', closed_by_name: 'Bilal Khan' }]),
      'GET /api/pos/bill-settings': () => json(NO_TAX),
    });
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day' });
    expect(await screen.findByText(/Sana Riaz \/ Bilal Khan \(counter\)/)).toBeInTheDocument();
    expect(screen.getByText(/Sana Riaz \/ Bilal Khan \(AR-12\)/)).toBeInTheDocument();
  });
});
