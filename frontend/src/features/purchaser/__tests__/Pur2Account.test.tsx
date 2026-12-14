import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { clearSession } from '../../../lib/api-client';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { dispatchLiveData } from '../../../lib/live';
import { clearPurchaseFormStorage } from '../../../lib/pending-send-owner';
import { fakeUser, renderWithAuth } from '../../../test/auth';
import { PURCHASER_CODES } from '../../../test/permissions';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { AddExpensePage, EXPENSE_STORE_KEY } from '../AddExpensePage';
import { forgetAll } from '../memory';
import { MyAccountPage } from '../MyAccountPage';
import { PurchaserShell } from '../PurchaserShell';
import type { AccountView, CashEntry, MoneyResult } from '../types';

/* PUR-2 (docs/engineering/pur-2-contract.md 13.1, 14.3): My account and Add expense on the purchaser's phone. */

const PURCHASER = fakeUser('PURCHASER', { permissions: [...PURCHASER_CODES, 'purchaser.account.own', 'purchaser.expense.record'] });
/** 2026-12-14 10:00 in Asia/Karachi. */
const NOW = new Date('2026-12-14T05:00:00Z');

function entry(overrides: Partial<CashEntry> = {}): CashEntry {
  return {
    id: 'ce-1', kind: 'ADVANCE', amount: '20000.00', balance_after: '20000.00', entry_date: '2026-12-13', created_at: '2026-12-13T04:00:00Z',
    source: 'HAND', pos_counter_name: null, purchase: null, settlement_number: null, purchase_order_line_id: null, reason: null,
    recorded_by_name: 'Bilal Khan', origin: 'APP',
    ...overrides,
  };
}

const ENTRIES: CashEntry[] = [
  entry({ id: 'ce-3', kind: 'EXPENSE', amount: '-300.00', balance_after: '16500.00', reason: 'Rickshaw fare', created_at: '2026-12-13T09:00:00Z' }),
  entry({ id: 'ce-2', kind: 'PURCHASE', amount: '-3200.00', balance_after: '16800.00', purchase: { id: 'p1', purchase_number: 'PUR-000123', po_number: 'PO-000045' }, created_at: '2026-12-13T08:00:00Z' }),
  entry({ id: 'ce-1', source: 'POS_DRAWER', pos_counter_name: 'Counter 1' }),
];

function account(overrides: Partial<AccountView> = {}): AccountView {
  return { purchaser_id: PURCHASER.id, purchaser_name: 'Aslam Purchaser', active: true, balance: '16500.00', entries: ENTRIES, ...overrides };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  forgetAll();
  window.sessionStorage.clear();
  clearSession();
});

describe('My account (13.1)', () => {
  it('one request: the balance in words, signed amounts with the kind labels, running balance', async () => {
    const api = stubApi({ 'GET /api/purchaser/account': () => json(account()) });
    renderWithAuth(<MyAccountPage />, { user: PURCHASER, route: '/buy/account' });
    expect(await screen.findByTestId('account-balance')).toHaveTextContent('You hold Rs 16,500.00');
    const list = screen.getByRole('list', { name: 'Entries' });
    const expense = within(list).getByTestId('entry-ce-3');
    expect(expense).toHaveTextContent('Expense');
    expect(expense).toHaveTextContent('Rickshaw fare');
    expect(within(expense).getByTestId('signed-amount')).toHaveTextContent('−300.00');
    expect(within(expense).getByTestId('signed-amount')).toHaveClass('text-danger-700');
    expect(expense).toHaveTextContent('Balance Rs 16,500.00');
    expect(within(list).getByTestId('entry-ce-2')).toHaveTextContent('Purchase PUR-000123 / PO-000045');
    const advance = within(list).getByTestId('entry-ce-1');
    expect(within(advance).getByTestId('signed-amount')).toHaveTextContent('+20,000.00');
    expect(within(advance).getByTestId('signed-amount')).toHaveClass('text-success-700');
    expect(advance).toHaveTextContent('by Bilal Khan · from Counter 1 drawer');
    expect(screen.getByRole('link', { name: 'Add expense' })).toHaveAttribute('href', '/buy/account/expense');
    expect(api.fetchMock).toHaveBeenCalledTimes(1);
    expect(api.calls('GET', '/api/purchaser/account')[0]!.url.searchParams.get('limit')).toBe('50');
  });

  it('balance wording: < 0 "Restaurant owes you", 0 "Settled"', async () => {
    stubApi({ 'GET /api/purchaser/account': () => json(account({ balance: '-300.00' })) });
    const first = renderWithAuth(<MyAccountPage />, { user: PURCHASER, route: '/buy/account' });
    expect(await screen.findByTestId('account-balance')).toHaveTextContent('Restaurant owes you Rs 300.00');
    first.unmount();
    forgetAll();
    stubApi({ 'GET /api/purchaser/account': () => json(account({ balance: '0.00', entries: [] })) });
    renderWithAuth(<MyAccountPage />, { user: PURCHASER, route: '/buy/account' });
    expect(await screen.findByTestId('account-balance')).toHaveTextContent('Settled');
    expect(screen.getByText(/No entries yet/)).toBeInTheDocument();
  });

  it('a PURCHASER_ACCOUNT event re-reads the account with one request (no figures on the stream)', async () => {
    let reads = 0;
    const api = stubApi({
      'GET /api/purchaser/account': () => {
        reads += 1;
        return json(reads === 1 ? account() : account({ balance: '36500.00', entries: [entry({ id: 'ce-4', balance_after: '36500.00' }), ...ENTRIES] }));
      },
    });
    renderWithAuth(<MyAccountPage />, { user: PURCHASER, route: '/buy/account' });
    expect(await screen.findByTestId('account-balance')).toHaveTextContent('You hold Rs 16,500.00');
    act(() => {
      dispatchLiveData({ type: 'PURCHASER_ACCOUNT', id: PURCHASER.id, version: '5', op: 'UPSERT', fields: { purchaser_id: PURCHASER.id, entry_count: 4 } });
    });
    await waitFor(() => expect(screen.getByTestId('account-balance')).toHaveTextContent('You hold Rs 36,500.00'));
    expect(screen.getByTestId('entry-ce-4')).toBeInTheDocument();
    expect(api.calls('GET', '/api/purchaser/account')).toHaveLength(2);
  });

  it('loading, then a network failure keeps the last account with the banner; with nothing kept an error with Retry', async () => {
    stubApi({ 'GET /api/purchaser/account': () => Promise.reject(new TypeError('Failed to fetch')) });
    const first = renderWithAuth(<MyAccountPage />, { user: PURCHASER, route: '/buy/account' });
    expect(screen.getByText('Loading your account…')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Retry|Try again/ })).toBeInTheDocument();
    first.unmount();

    let reads = 0;
    stubApi({
      'GET /api/purchaser/account': () => {
        reads += 1;
        return reads === 1 ? json(account()) : Promise.reject(new TypeError('Failed to fetch'));
      },
    });
    renderWithAuth(<MyAccountPage />, { user: PURCHASER, route: '/buy/account' });
    expect(await screen.findByTestId('account-balance')).toHaveTextContent('Rs 16,500.00');
    act(() => {
      dispatchLiveData({ type: 'PURCHASER_ACCOUNT', id: PURCHASER.id, version: '6', op: 'UPSERT', fields: {} });
    });
    expect(await screen.findByText(/Cannot reach the server/)).toBeInTheDocument();
    expect(screen.getByTestId('account-balance')).toHaveTextContent('Rs 16,500.00');
  });

  it('without purchaser.account.own: no access; a non-Purchaser (404 PURCHASER_NOT_FOUND) sees that only a Purchaser has an account', async () => {
    const first = renderWithAuth(<MyAccountPage />, { user: fakeUser('PURCHASER', { permissions: PURCHASER_CODES }), route: '/buy/account' });
    expect(screen.getByText('No access to the cash account')).toBeInTheDocument();
    first.unmount();
    stubApi({ 'GET /api/purchaser/account': () => apiError(404, 'PURCHASER_NOT_FOUND') });
    renderWithAuth(<MyAccountPage />, { user: fakeUser('MANAGER', { permissions: ['purchaser.account.own'] }), route: '/buy/account' });
    expect(await screen.findByText('Only a Purchaser has a cash account.')).toBeInTheDocument();
  });

  it('the shell shows the Account tab only with purchaser.account.own', () => {
    const first = renderWithAuth(<PurchaserShell>body</PurchaserShell>, { user: PURCHASER, route: '/buy/account' });
    const tabs = screen.getByRole('navigation', { name: 'Purchaser sections' });
    expect(within(tabs).getByRole('link', { name: 'Account' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'My account' })).toBeInTheDocument();
    first.unmount();
    renderWithAuth(<PurchaserShell>body</PurchaserShell>, { user: fakeUser('PURCHASER', { permissions: PURCHASER_CODES }), route: '/buy' });
    expect(within(screen.getByRole('navigation', { name: 'Purchaser sections' })).queryByRole('link', { name: 'Account' })).not.toBeInTheDocument();
  });
});

const SAVED: MoneyResult = { view: 'FULL', entry: entry({ id: 'ce-9', kind: 'EXPENSE', amount: '-450.00', reason: 'Labour', balance_after: '16050.00' }), balance: '16050.00' };

function renderExpense() {
  return renderWithAuth(
    <Routes>
      <Route path="/buy/account/expense" element={<AddExpensePage now={NOW} />} />
      <Route path="/buy/account" element={<p>Account page</p>} />
    </Routes>,
    { user: PURCHASER, route: '/buy/account/expense' },
  );
}

function expenseKeys(api: ReturnType<typeof stubApi>): string[] {
  return api.fetchMock.mock.calls
    .filter(([input]) => String(input).includes('/api/purchaser/expenses'))
    .map(([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']!);
}

describe('Add expense (13.1)', () => {
  it('date today by default, range today − 2 … today; reason required', async () => {
    const api = stubApi({});
    const user = userEvent.setup();
    renderExpense();
    const date = screen.getByLabelText(/^Date/);
    expect(date).toHaveValue('2026-12-14');
    expect(date).toHaveAttribute('min', '2026-12-12');
    expect(date).toHaveAttribute('max', '2026-12-14');
    await user.type(screen.getByLabelText(/^Amount/), '450');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter the reason.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Reason/), 'ab');
    expect(screen.getByText('Reason: at least 3 characters.')).toBeInTheDocument();
    await user.clear(date);
    await user.type(date, '2026-12-11');
    expect(screen.getByText('The date must be from 12 Dec 2026 to 14 Dec 2026.')).toBeInTheDocument();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('saves with one Idempotency-Key kept for the retry after a lost answer, then "Expense saved" and back to My account', async () => {
    let posts = 0;
    const api = stubApi({
      'POST /api/purchaser/expenses': () => {
        posts += 1;
        return posts === 1 ? Promise.reject(new TypeError('Failed to fetch')) : json(SAVED, 201);
      },
    });
    const user = userEvent.setup();
    const { router } = renderExpense();
    await user.type(screen.getByLabelText(/^Amount/), '450');
    await user.type(screen.getByLabelText(/^Reason/), 'Labour');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Your entries are kept on this phone/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Expense saved')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/buy/account');
    const keys = expenseKeys(api);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(keys[1]).toBe(keys[0]);
    expect(api.calls('POST', '/api/purchaser/expenses')[0]!.body).toEqual({ amount: '450.00', reason: 'Labour', spent_on: '2026-12-14' });
    expect(window.sessionStorage.getItem(EXPENSE_STORE_KEY)).toBeNull();
  });

  it('the half-entered form survives the idle logout (sessionStorage) with its key; sign-out clears it', async () => {
    const api = stubApi({ 'POST /api/purchaser/expenses': () => json(SAVED, 201) });
    const user = userEvent.setup();
    const first = renderExpense();
    await user.type(screen.getByLabelText(/^Amount/), '450');
    await user.type(screen.getByLabelText(/^Reason/), 'Labour');
    const stored = JSON.parse(window.sessionStorage.getItem(EXPENSE_STORE_KEY)!) as { key: string; amount: string; userId: string };
    expect(stored).toMatchObject({ amount: '450', userId: PURCHASER.id });
    first.unmount();

    renderExpense();
    expect(screen.getByText('Your unsaved entries were brought back.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Amount/)).toHaveValue('450');
    expect(screen.getByLabelText(/^Reason/)).toHaveValue('Labour');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Expense saved');
    expect(expenseKeys(api)[0]).toBe(stored.key);

    window.sessionStorage.setItem(EXPENSE_STORE_KEY, JSON.stringify(stored));
    clearPurchaseFormStorage();
    expect(window.sessionStorage.getItem(EXPENSE_STORE_KEY)).toBeNull();
  });

  it('EXPENSE_DATE_INVALID shows the window from the server', async () => {
    stubApi({ 'POST /api/purchaser/expenses': () => apiError(400, 'EXPENSE_DATE_INVALID', 'bad date', { earliest: '2026-12-13', latest: '2026-12-15' }) });
    const user = userEvent.setup();
    renderExpense();
    await user.type(screen.getByLabelText(/^Amount/), '450');
    await user.type(screen.getByLabelText(/^Reason/), 'Labour');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/The date must be from 2026-12-13 to 2026-12-15/)).toBeInTheDocument();
  });

  it('without purchaser.expense.record: no access', () => {
    renderWithAuth(<AddExpensePage now={NOW} />, { user: fakeUser('PURCHASER', { permissions: [...PURCHASER_CODES, 'purchaser.account.own'] }) });
    expect(screen.getByText('No access to expenses')).toBeInTheDocument();
  });
});
