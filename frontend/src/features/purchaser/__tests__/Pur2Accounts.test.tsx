import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { dispatchLiveData } from '../../../lib/live';
import { fakeUser, renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import { apiError, json, stubApi } from '../../catalog-settings/__tests__/fetch-routes';
import { PurchaserAccountDetailPage, PurchaserAccountsPage } from '../PurchaserAccountsPage';
import type { AccountRow, CashEntry, MoneyResult } from '../types';

/* PUR-2 (docs/engineering/pur-2-contract.md 13.2, 14.3): Purchaser accounts, Give advance, Settle, Adjust. */

const VIEW = ['purchaser.account.view_all'];
const MANAGER_CODES = [...VIEW, 'purchaser.advance.give', 'purchaser.account.settle', 'purchaser.advance.drawer', 'pos.cash.inout'];
const MANAGER = fakeUser('MANAGER', { permissions: MANAGER_CODES });

const ASLAM: AccountRow = { purchaser_id: 'pur-aslam', purchaser_name: 'Aslam', active: true, balance: '4200.00', last_entry_at: '2026-12-13T09:00:00Z', last_settlement_at: null, entry_count: 7 };
const BILAL: AccountRow = { purchaser_id: 'pur-bilal', purchaser_name: 'Bilal', active: true, balance: '0.00', last_entry_at: null, last_settlement_at: null, entry_count: 0 };

function entry(overrides: Partial<CashEntry> = {}): CashEntry {
  return {
    id: 'ce-1', kind: 'ADVANCE', amount: '20000.00', balance_after: '24200.00', entry_date: '2026-12-14', created_at: '2026-12-14T05:00:00Z',
    source: 'HAND', pos_counter_name: null, purchase: null, settlement_number: null, purchase_order_line_id: null, reason: null,
    recorded_by_name: 'Bilal Khan', origin: 'APP',
    ...overrides,
  };
}

const OPEN_SHIFT = { shift: { id: 'sh1', counter_name: 'Counter 1', status: 'OPEN', figures: { expected_cash: '34200.00' } } };

function keysOf(api: ReturnType<typeof stubApi>, part: string): string[] {
  return api.fetchMock.mock.calls
    .filter(([input, init]) => String(input).includes(part) && (init as RequestInit | undefined)?.method === 'POST')
    .map(([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']!);
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Purchaser accounts list (13.2)', () => {
  it('no access without purchaser.account.view_all', () => {
    renderWithAuth(<PurchaserAccountsPage />, { user: fakeUser('CASHIER', { permissions: ['purchaser.advance.drawer'] }) });
    expect(screen.getByText("You don't have access to Purchaser accounts")).toBeInTheDocument();
  });

  it('loading, then rows with signed balances; Settle disabled at 0; empty and error states', async () => {
    const api = stubApi({ 'GET /api/purchaser/accounts': () => json([ASLAM, { ...BILAL, balance: '-300.00' }, { ...BILAL, purchaser_id: 'pur-c', purchaser_name: 'Chand', active: false }]) });
    const first = renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    expect(screen.getByText('Loading purchaser accounts…')).toBeInTheDocument();
    const aslam = await screen.findByTestId('account-row-pur-aslam');
    expect(aslam).toHaveTextContent('Rs 4,200.00');
    expect(within(aslam).getByRole('button', { name: 'Settle' })).toBeEnabled();
    expect(within(screen.getByTestId('account-row-pur-bilal')).getByText('Rs −300.00')).toHaveClass('text-danger-700');
    const chand = screen.getByTestId('account-row-pur-c');
    expect(within(chand).getByRole('button', { name: 'Settle' })).toBeDisabled();
    expect(within(chand).queryByRole('button', { name: 'Give advance' })).not.toBeInTheDocument();
    expect(api.fetchMock).toHaveBeenCalledTimes(1);
    first.unmount();

    stubApi({ 'GET /api/purchaser/accounts': () => json([]) });
    const second = renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    expect(await screen.findByText(/No purchaser in this branch yet/)).toBeInTheDocument();
    second.unmount();

    stubApi({ 'GET /api/purchaser/accounts': () => apiError(500, 'INTERNAL', 'boom') });
    renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    expect(await screen.findByRole('button', { name: /Retry|Try again/ })).toBeInTheDocument();
  });

  it('a PURCHASER_ACCOUNT event re-reads the list with one request', async () => {
    let reads = 0;
    const api = stubApi({
      'GET /api/purchaser/accounts': () => {
        reads += 1;
        return json([reads === 1 ? ASLAM : { ...ASLAM, balance: '24200.00' }]);
      },
    });
    renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    expect(await screen.findByTestId('account-row-pur-aslam')).toHaveTextContent('Rs 4,200.00');
    act(() => {
      dispatchLiveData({ type: 'PURCHASER_ACCOUNT', id: 'pur-aslam', version: '3', op: 'UPSERT', fields: { purchaser_id: 'pur-aslam' } });
    });
    await waitFor(() => expect(screen.getByTestId('account-row-pur-aslam')).toHaveTextContent('Rs 24,200.00'));
    expect(api.calls('GET', '/api/purchaser/accounts')).toHaveLength(2);
  });
});

describe('Give advance (13.2)', () => {
  it('hides "My POS drawer" without pos.cash.inout; a hand advance sends source HAND with a key and updates the row from its answer', async () => {
    const answer: MoneyResult = { view: 'FULL', entry: entry(), balance: '24200.00' };
    const api = stubApi({
      'GET /api/purchaser/accounts': () => json([ASLAM]),
      'POST /api/purchaser/accounts/pur-aslam/advances': () => json(answer, 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserAccountsPage />, { user: fakeUser('MANAGER', { permissions: [...VIEW, 'purchaser.advance.give', 'purchaser.advance.drawer'] }) });
    await user.click(await screen.findByRole('button', { name: 'Give advance' }));
    const dialog = screen.getByRole('dialog', { name: 'Give advance to Aslam' });
    expect(within(dialog).getByRole('radio', { name: 'My hand' })).toBeChecked();
    expect(within(dialog).queryByRole('radio', { name: /My POS drawer/ })).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/^Amount/), '20000');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(within(dialog).getByTestId('advance-confirm')).toHaveTextContent('Give Rs 20,000.00 to Aslam from your hand?');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(await screen.findByText('Advance given to Aslam')).toBeInTheDocument();
    expect(screen.getByTestId('account-row-pur-aslam')).toHaveTextContent('Rs 24,200.00');
    expect(api.calls('POST', '/api/purchaser/accounts/pur-aslam/advances')[0]!.body).toEqual({ amount: '20000.00', source: 'HAND' });
    expect(keysOf(api, '/advances')[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    // ADR-0021: the row is updated from the answer, no list re-read.
    expect(api.calls('GET', '/api/purchaser/accounts')).toHaveLength(1);
  });

  it('"My POS drawer" is disabled with "Open your shift first" when the giver has no open shift', async () => {
    stubApi({
      'GET /api/purchaser/accounts': () => json([ASLAM]),
      'GET /api/pos/shifts/current': () => json({ shift: null }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    await user.click(await screen.findByRole('button', { name: 'Give advance' }));
    const dialog = screen.getByRole('dialog', { name: 'Give advance to Aslam' });
    expect(await within(dialog).findByText('Open your shift first')).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /My POS drawer/ })).toBeDisabled();
  });

  it('from the drawer: shows the shift, caps at the drawer, sends POS_DRAWER, maps CASH_OUT_EXCEEDS_DRAWER', async () => {
    const api = stubApi({
      'GET /api/purchaser/accounts': () => json([ASLAM]),
      'GET /api/pos/shifts/current': () => json(OPEN_SHIFT),
      'POST /api/purchaser/accounts/pur-aslam/advances': () => apiError(409, 'CASH_OUT_EXCEEDS_DRAWER', 'too much', { expected_cash: '1000.00' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    await user.click(await screen.findByRole('button', { name: 'Give advance' }));
    const dialog = screen.getByRole('dialog', { name: 'Give advance to Aslam' });
    expect(await within(dialog).findByText('Counter 1 · drawer Rs 34,200.00')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /My POS drawer/ }));
    await user.type(within(dialog).getByLabelText(/^Amount/), '40000');
    expect(within(dialog).getByText('Only Rs 34,200.00 in your drawer.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Give advance' })).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/^Amount/));
    await user.type(within(dialog).getByLabelText(/^Amount/), '20000');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(within(dialog).getByTestId('advance-confirm')).toHaveTextContent('Give Rs 20,000.00 to Aslam from Counter 1 drawer?');
    await user.click(within(dialog).getByRole('button', { name: 'Give advance' }));
    expect(await within(dialog).findByText(/Only Rs 1,000.00 in your drawer\. \(409 · CASH_OUT_EXCEEDS_DRAWER\)/)).toBeInTheDocument();
    expect(api.calls('POST', '/api/purchaser/accounts/pur-aslam/advances')[0]!.body).toEqual({ amount: '20000.00', source: 'POS_DRAWER' });
  });
});

describe('Settle (13.2)', () => {
  it('defaults to the full balance, caps at it, shows the direction and balance after, sends expected_balance', async () => {
    const answer: MoneyResult = {
      view: 'FULL', entry: entry({ kind: 'RETURNED', amount: '-1000.00', balance_after: '3200.00', settlement_number: 'SET-000004' }), balance: '3200.00',
      settlement: { id: 's1', settlement_number: 'SET-000004', purchaser_id: 'pur-aslam', balance_before: '4200.00', returned_amount: '1000.00', paid_amount: '0.00', balance_after: '3200.00', note: null, settled_by_name: 'Bilal Khan', created_at: '2026-12-14T06:00:00Z' },
    };
    const api = stubApi({
      'GET /api/purchaser/accounts': () => json([ASLAM]),
      'POST /api/purchaser/accounts/pur-aslam/settlements': () => json(answer, 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    await user.click(await screen.findByRole('button', { name: 'Settle' }));
    const dialog = screen.getByRole('dialog', { name: "Settle Aslam's account" });
    expect(within(dialog).getByTestId('settle-direction')).toHaveTextContent('Aslam returns');
    const amount = within(dialog).getByLabelText(/^Amount/);
    expect(amount).toHaveValue('4200.00');
    expect(within(dialog).getByTestId('settle-after')).toHaveTextContent('Rs 0.00');
    await user.clear(amount);
    await user.type(amount, '5000');
    expect(within(dialog).getByText('At most Rs 4,200.00.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Settle' })).toBeDisabled();
    await user.clear(amount);
    await user.type(amount, '1000');
    expect(within(dialog).getByTestId('settle-after')).toHaveTextContent('Rs 3,200.00');
    await user.click(within(dialog).getByRole('button', { name: 'Settle' }));
    expect(await screen.findByText('Settled: SET-000004')).toBeInTheDocument();
    expect(api.calls('POST', '/api/purchaser/accounts/pur-aslam/settlements')[0]!.body).toEqual({ expected_balance: '4200.00', amount: '1000.00' });
    expect(screen.getByTestId('account-row-pur-aslam')).toHaveTextContent('Rs 3,200.00');
  });

  it('a negative balance pays the purchaser; BALANCE_CHANGED shows the new figure and re-reads the list', async () => {
    let reads = 0;
    const api = stubApi({
      'GET /api/purchaser/accounts': () => {
        reads += 1;
        return json([{ ...ASLAM, balance: reads === 1 ? '-300.00' : '-500.00' }]);
      },
      'POST /api/purchaser/accounts/pur-aslam/settlements': () => apiError(409, 'BALANCE_CHANGED', 'changed', { balance: '-500.00' }),
    });
    const user = userEvent.setup();
    renderWithAuth(<PurchaserAccountsPage />, { user: MANAGER });
    await user.click(await screen.findByRole('button', { name: 'Settle' }));
    const dialog = screen.getByRole('dialog', { name: "Settle Aslam's account" });
    expect(within(dialog).getByTestId('settle-direction')).toHaveTextContent('Pay Aslam');
    expect(within(dialog).getByLabelText(/^Amount/)).toHaveValue('300.00');
    await user.click(within(dialog).getByRole('button', { name: 'Settle' }));
    expect(await within(dialog).findByText(/The balance changed meanwhile; it is now Rs 500.00/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('settle-balance')).toHaveTextContent('Rs −500.00');
    expect(within(dialog).getByLabelText(/^Amount/)).toHaveValue('500.00');
    await waitFor(() => expect(api.calls('GET', '/api/purchaser/accounts')).toHaveLength(2));
  });
});

describe('Account detail and Adjust (13.2)', () => {
  const DETAIL = {
    purchaser_id: 'pur-aslam', purchaser_name: 'Aslam', active: true, balance: '4200.00',
    entries: [
      entry({ id: 'ce-2', kind: 'ADJUSTMENT', amount: '-200.00', balance_after: '4200.00', reason: 'Wrong rate', recorded_by_name: 'Imran Ahmed' }),
      entry({ id: 'ce-1', amount: '4400.00', balance_after: '4400.00' }),
    ],
    settlements: [],
  };

  function renderDetail(user = MANAGER) {
    return renderWithAuth(
      <Routes>
        <Route path="/purchaser-accounts/:userId" element={<PurchaserAccountDetailPage />} />
      </Routes>,
      { user, route: '/purchaser-accounts/pur-aslam' },
    );
  }

  it('shows the balance, the entries with running balances, filters by kind with one request', async () => {
    const api = stubApi({ 'GET /api/purchaser/accounts/pur-aslam': ({ url }) => json(url.searchParams.get('kind') === 'ADJUSTMENT' ? { ...DETAIL, entries: [DETAIL.entries[0]] } : DETAIL) });
    const user = userEvent.setup();
    renderDetail();
    expect(await screen.findByTestId('account-balance')).toHaveTextContent('Holds Rs 4,200.00');
    expect(screen.getByTestId('entry-ce-2')).toHaveTextContent('Wrong rate');
    expect(screen.getByTestId('entry-ce-2')).toHaveTextContent('−200.00');
    expect(screen.getByText('No settlement yet.')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind' }), 'ADJUSTMENT');
    await waitFor(() => expect(screen.queryByTestId('entry-ce-1')).not.toBeInTheDocument());
    expect(api.calls('GET', '/api/purchaser/accounts/pur-aslam').at(-1)!.url.searchParams.get('kind')).toBe('ADJUSTMENT');
  });

  it('404 PURCHASER_NOT_FOUND says so', async () => {
    stubApi({ 'GET /api/purchaser/accounts/pur-aslam': () => apiError(404, 'PURCHASER_NOT_FOUND') });
    renderDetail();
    expect(await screen.findByText('This purchaser was not found in your branch.')).toBeInTheDocument();
  });

  it('Adjust needs a direction and a reason; sends the signed amount with a key and re-reads the account', async () => {
    let reads = 0;
    const api = stubApi({
      'GET /api/purchaser/accounts/pur-aslam': () => {
        reads += 1;
        return json(reads === 1 ? DETAIL : { ...DETAIL, balance: '3750.00' });
      },
      'POST /api/purchaser/accounts/pur-aslam/adjustments': () => json({ view: 'FULL', entry: entry({ kind: 'ADJUSTMENT', amount: '-450.00' }), balance: '3750.00' }, 201),
    });
    const user = userEvent.setup();
    renderDetail();
    await user.click(await screen.findByRole('button', { name: 'Adjust' }));
    const dialog = screen.getByRole('dialog', { name: "Adjust Aslam's account" });
    await user.type(within(dialog).getByLabelText(/^Amount/), '450');
    await user.click(within(dialog).getByRole('button', { name: 'Save adjustment' }));
    expect(within(dialog).getByText('Choose the direction.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter the reason.')).toBeInTheDocument();
    expect(api.calls('POST', '/api/purchaser/accounts/pur-aslam/adjustments')).toHaveLength(0);
    await user.click(within(dialog).getByRole('radio', { name: 'Restaurant owes purchaser (−)' }));
    await user.type(within(dialog).getByLabelText(/^Reason/), 'Fare not entered');
    await user.click(within(dialog).getByRole('button', { name: 'Save adjustment' }));
    expect(await screen.findByText('Adjustment saved')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('account-balance')).toHaveTextContent('Holds Rs 3,750.00'));
    expect(api.calls('POST', '/api/purchaser/accounts/pur-aslam/adjustments')[0]!.body).toEqual({ amount: '-450.00', reason: 'Fare not entered' });
    expect(keysOf(api, '/adjustments')[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
  });

  it('without purchaser.account.settle: no Settle or Adjust', async () => {
    stubApi({ 'GET /api/purchaser/accounts/pur-aslam': () => json(DETAIL) });
    renderDetail(fakeUser('MANAGER', { permissions: VIEW }));
    await screen.findByTestId('account-balance');
    expect(screen.queryByRole('button', { name: 'Adjust' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settle' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Give advance' })).not.toBeInTheDocument();
  });
});
