import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithAuth } from '../../../test/auth';
import { apiError, stubApi, type RouteHandler } from '../../catalog-settings/__tests__/fetch-routes';
import { IDEMPOTENCY_KEY_PATTERN } from '../../stock/receiving/idempotency';
import { TOP_BAR_TEXT } from '../messages';
import { PosPage } from '../order/PosPage';
import { BillingSetupPage } from '../pay/BillingSetupPage';
import { dispatchLiveData } from '../../../lib/live';
import { DRAWER_LIVE_DEBOUNCE_MS, RegisterBar } from '../pay/RegisterBar';
import { cashOutSplit, ShiftReport } from '../pay/receipt/Receipts';
import { DayReportPage } from '../reports/DayReportPage';
import { DaySummary80 } from '../reports/DaySummary80';
import type { CashEntry, ExpenseHead, ExpenseListAnswer, ExpenseRow, ShiftDetail } from '../types';
import { DAY } from './pos2-fixtures';
import { json, METHODS, NO_TAX, payRoutes, shiftDetail } from './pos3-fixtures';
import { dayReport } from './pos5-fixtures';

/*
 * Mahir slice 1.10 (docs/engineering/mahir-1.10-top-bar-contract.md 9, 11 frontend): the Register bar, Add Expense,
 * Cash Handover (the 1.8 approver fields), Expense List with corrections, Register Detail, the Billing setup expense
 * heads, and the split cash out lines of the shift report and the day report. Only fetch is stubbed.
 */

const GAS: ExpenseHead = { id: 'h-gas', name: 'Gas / bijli', sort_order: 1, active: true, created_at: '2026-12-13T05:00:00.000Z', updated_at: '2026-12-13T05:00:00.000Z' };
const SAFAI: ExpenseHead = { id: 'h-safai', name: 'Safai', sort_order: 2, active: true, created_at: '2026-12-13T05:00:00.000Z', updated_at: '2026-12-13T05:00:00.000Z' };
const OLD: ExpenseHead = { id: 'h-old', name: 'Purana', sort_order: 3, active: false, created_at: '2026-12-13T05:00:00.000Z', updated_at: '2026-12-13T05:00:00.000Z' };
const CASH_ENTRIES = '/api/pos/shifts/sh1/cash-entries';

const entry = (overrides: Partial<CashEntry>): CashEntry => ({
  id: 'x', kind: 'CASH_OUT', amount: '-100.00', reason: null, bill_number: null, collection_number: null, created_at: '2026-12-13T09:00:00.000Z',
  rider_slip_number: null, rider_receipt_number: null, refund_number: null, debt_payment_number: null, rider_name: null, ...overrides,
});

/** A shift with 1.10's split: expense 750 (300 corrected), handover 20 000, other 200. */
function splitShift(overrides: Partial<ShiftDetail> = {}): ShiftDetail {
  const base = shiftDetail();
  return shiftDetail({
    figures: {
      ...base.figures, cash_in: '1300.00', cash_out: '20950.00', expected_cash: '-500.00',
      cash_out_expense: '750.00', cash_out_handover: '20000.00', cash_out_other: '200.00', expense_corrections: '300.00',
      expenses_by_head: [{ head_id: 'h-gas', head_name: 'Gas / bijli', count: 1, net: '450.00' }, { head_id: 'h-safai', head_name: 'Safai', count: 1, net: '0.00' }],
    },
    entries: [
      entry({ id: 'e7', kind: 'CASH_IN', amount: '300.00', reason: 'Ghalat likha', corrects_entry_id: 'e6' }),
      entry({ id: 'e6', amount: '-300.00', reason: 'Jharu', expense_head_name: 'Safai', corrected: true }),
      entry({ id: 'e5', amount: '-20000.00', reason: null, handover_to_name: 'Bilal Khan' }),
      entry({ id: 'e4b', amount: '-450.00', reason: 'Gas cylinder', expense_head_name: 'Gas / bijli' }),
      ...base.entries,
    ],
    ...overrides,
  });
}

const ROW_GAS: ExpenseRow = {
  entry_id: 'e4b', shift_id: 'sh1', business_date: '2026-12-13', counter_name: 'POS 1', cashier_id: 'user-cashier', cashier_name: 'Sana Riaz',
  created_at: '2026-12-13T09:40:00.000Z', head_id: 'h-gas', head_name: 'Gas / bijli', amount: '450.00', reason: 'Gas cylinder', corrected: null,
};
const ROW_SAFAI: ExpenseRow = { ...ROW_GAS, entry_id: 'e6', head_id: 'h-safai', head_name: 'Safai', amount: '300.00', reason: 'Jharu', corrected: { entry_id: 'e7', reason: 'Ghalat likha', created_at: '2026-12-13T10:00:00.000Z' } };
const ROW_OTHER: ExpenseRow = { ...ROW_GAS, entry_id: 'e9', shift_id: 'sh2', cashier_id: 'user-other', cashier_name: 'Ali Raza', counter_name: 'POS 2' };
function answer(items: ExpenseRow[], next: string | null = null): ExpenseListAnswer {
  return { items, next_cursor: next, totals: { count: items.length, gross: '750.00', corrected: '300.00', net: '450.00', by_head: [{ head_id: 'h-gas', head_name: 'Gas / bijli', count: 1, net: '450.00' }] } };
}

function stub(routes: Record<string, RouteHandler> = {}) {
  return stubApi({
    'GET /api/pos/shifts/current': () => json({ shift: shiftDetail() }),
    'GET /api/pos/expense-heads': () => json({ items: [GAS, SAFAI] }),
    'GET /api/pos/days': () => json([DAY]),
    ...routes,
  });
}

function keysOf(api: ReturnType<typeof stubApi>): string[] {
  return api.fetchMock.mock.calls
    .filter(([input, init]) => (init as RequestInit | undefined)?.method === 'POST' && String(input).includes('cash-entries'))
    .map(([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key'] ?? '');
}

const bar = () => screen.getByRole('toolbar', { name: 'Register' });
const dialogNamed = (name: string | RegExp) => screen.getByRole('dialog', { name });

/** What each window.print() printed (the print root is removed right after printing). */
let printed: string[] = [];
beforeEach(() => {
  printed = [];
  vi.spyOn(window, 'print').mockImplementation(() => {
    printed.push(document.getElementById('pos-receipt-print')?.textContent ?? '');
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Register bar (F-1)', () => {
  it('a Cashier sees the register line, the four buttons and the drawer cash of his open shift', async () => {
    stub();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    expect(await screen.findByTestId('drawer-cash')).toHaveTextContent('Drawer mein cash: 20,150 Rs');
    expect(screen.getByTestId('register-line')).toHaveTextContent(/^Register · Sana Riaz · Shift \d\d:\d\d se$/);
    for (const name of [TOP_BAR_TEXT.addExpense, TOP_BAR_TEXT.expenseList, TOP_BAR_TEXT.cashHandover, TOP_BAR_TEXT.registerDetail]) {
      expect(within(bar()).getByRole('button', { name })).toBeEnabled();
    }
  });

  it('without an open shift Add Expense / Cash Handover / Register Detail are disabled ("Pehle shift kholein"); no drawer figure', async () => {
    stub({ 'GET /api/pos/shifts/current': () => json({ shift: null }) });
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await waitFor(() => expect(screen.getByTestId('register-line')).toHaveTextContent(TOP_BAR_TEXT.noShift));
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.addExpense })).toBeDisabled();
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.cashHandover })).toBeDisabled();
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.cashHandover })).toHaveAttribute('title', TOP_BAR_TEXT.noShift);
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.registerDetail })).toBeDisabled();
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.expenseList })).toBeEnabled();
    expect(screen.queryByTestId('drawer-cash')).toBeNull();
  });

  it('the Counter mounts the bar once, with the open shift from the start data', async () => {
    localStorage.setItem('pos.counter_id', 'k1');
    stubApi(payRoutes());
    renderWithAuth(<PosPage />, { role: 'CASHIER', route: '/pos' });
    expect(await screen.findByTestId('drawer-cash')).toHaveTextContent('Drawer mein cash: 20,150 Rs');
    expect(screen.getAllByRole('toolbar', { name: 'Register' })).toHaveLength(1);
    localStorage.clear();
  });

  it('the drawer figure is read again after a live order row (a burst gives one read)', async () => {
    let cash = '20150.00';
    const api = stub({ 'GET /api/pos/shifts/current': () => json({ shift: shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: cash } }) }) });
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    expect(await screen.findByTestId('drawer-cash')).toHaveTextContent('20,150 Rs');
    cash = '19650.00'; // a Manager approved a cash refund of 500 on another computer
    for (const version of ['7', '8', '9']) dispatchLiveData({ type: 'POS_ORDER', id: 'o1', version, op: 'UPSERT', fields: {} });
    await waitFor(() => expect(screen.getByTestId('drawer-cash')).toHaveTextContent('19,650 Rs'), { timeout: DRAWER_LIVE_DEBOUNCE_MS + 1000 });
    expect(api.calls('GET', '/api/pos/shifts/current')).toHaveLength(2);
  });

  it('a read that started before a save and answers after it does not bring the old figure back', async () => {
    let release = () => {};
    let reads = 0;
    const gate = new Promise<void>(resolve => (release = resolve));
    stub({
      'GET /api/pos/shifts/current': async () => {
        reads += 1;
        if (reads === 2) await gate;
        return json({ shift: shiftDetail() });
      },
      [`POST ${CASH_ENTRIES}`]: () => json(shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '19300.00' } }), 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.addExpense }));
    const dialog = dialogNamed(TOP_BAR_TEXT.expenseTitle);
    await user.selectOptions(await within(dialog).findByLabelText(new RegExp(TOP_BAR_TEXT.head)), 'h-gas');
    await user.type(within(dialog).getByLabelText(/Raqam/), '850');
    await user.type(within(dialog).getByLabelText(/Tafseel/), 'Doodh');
    dispatchLiveData({ type: 'POS_ORDER', id: 'o1', version: '7', op: 'UPSERT', fields: {} });
    await waitFor(() => expect(reads).toBe(2), { timeout: DRAWER_LIVE_DEBOUNCE_MS + 1000 });
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveExpense }));
    await waitFor(() => expect(screen.getByTestId('drawer-cash')).toHaveTextContent('19,300 Rs'));
    release();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.getByTestId('drawer-cash')).toHaveTextContent('19,300 Rs');
  });

  it('shiftOpen false (the Counter start has no shift) reads nothing', () => {
    const api = stub();
    renderWithAuth(<RegisterBar shiftOpen={false} />, { role: 'CASHIER' });
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.addExpense })).toBeDisabled();
    expect(api.fetchMock).not.toHaveBeenCalled();
  });

  it('buttons follow the permissions; no bar for a session with none of them', async () => {
    stub();
    const { unmount } = renderWithAuth(<RegisterBar />, { permissions: ['pos.shift.manage'] });
    expect(within(bar()).queryByRole('button', { name: TOP_BAR_TEXT.addExpense })).toBeNull();
    expect(within(bar()).queryByRole('button', { name: TOP_BAR_TEXT.cashHandover })).toBeNull();
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.expenseList })).toBeEnabled();
    expect(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.registerDetail })).toBeEnabled(); // the open-shift picker
    unmount();
    renderWithAuth(<RegisterBar />, { permissions: ['pos.order.view', 'pos.order.create'] });
    expect(screen.queryByRole('toolbar', { name: 'Register' })).toBeNull();
  });

  it('a failed read shows the error with Try again', async () => {
    stub({ 'GET /api/pos/shifts/current': () => apiError(500, 'INTERNAL', 'Server down') });
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    expect(await within(bar()).findByRole('alert')).toHaveTextContent('Server down');
    expect(within(bar()).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('Add Expense (F-2 EXPENSE)', () => {
  it('head required; saves one CASH_OUT with the head through the one cash route; the drawer figure follows the answer', async () => {
    const api = stub({ [`POST ${CASH_ENTRIES}`]: () => json(shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '19300.00' } }), 201) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.addExpense }));
    const dialog = dialogNamed(TOP_BAR_TEXT.expenseTitle);
    const head = await within(dialog).findByLabelText(new RegExp(TOP_BAR_TEXT.head));
    await user.type(within(dialog).getByLabelText(/Raqam/), '850');
    await user.type(within(dialog).getByLabelText(/Tafseel/), 'Doodh 2 dabbe');
    expect(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveExpense })).toBeDisabled(); // no head yet
    await user.selectOptions(head, 'h-gas');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveExpense }));
    await waitFor(() => expect(screen.getByTestId('drawer-cash')).toHaveTextContent('19,300 Rs'));
    expect(api.calls('POST', CASH_ENTRIES)[0]!.body).toEqual({ kind: 'CASH_OUT', amount: '850.00', reason: 'Doodh 2 dabbe', expense_head_id: 'h-gas' });
    expect(keysOf(api)[0]).toMatch(IDEMPOTENCY_KEY_PATTERN);
    expect(screen.queryByRole('dialog', { name: TOP_BAR_TEXT.expenseTitle })).toBeNull();
  });

  it('no active head: the setup note and Save disabled; a server refusal stays in the dialog', async () => {
    stub({ 'GET /api/pos/expense-heads': () => json({ items: [] }) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.addExpense }));
    const dialog = dialogNamed(TOP_BAR_TEXT.expenseTitle);
    expect(await within(dialog).findByTestId('no-heads')).toHaveTextContent(TOP_BAR_TEXT.noHeads);
    expect(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveExpense })).toBeDisabled();
  });

  it('a switched-off head refused by the server (409 EXPENSE_HEAD_INACTIVE) shows its text', async () => {
    stub({ [`POST ${CASH_ENTRIES}`]: () => apiError(409, 'EXPENSE_HEAD_INACTIVE') });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.addExpense }));
    const dialog = dialogNamed(TOP_BAR_TEXT.expenseTitle);
    await user.selectOptions(await within(dialog).findByLabelText(new RegExp(TOP_BAR_TEXT.head)), 'h-safai');
    await user.type(within(dialog).getByLabelText(/Raqam/), '100');
    await user.type(within(dialog).getByLabelText(/Tafseel/), 'Phenyl');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveExpense }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Yeh expense head band ho chuka. Doosra head chunein. (409 · EXPENSE_HEAD_INACTIVE)');
  });
});

describe('Cash Handover (F-2 HANDOVER, H-3)', () => {
  async function openHandover(routes: Record<string, RouteHandler>) {
    const api = stub(routes);
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.cashHandover }));
    const dialog = dialogNamed(TOP_BAR_TEXT.handoverTitle);
    return { api, user, dialog };
  }
  const password = (dialog: HTMLElement) => within(dialog).getByLabelText(/Manager password/) as HTMLInputElement;

  it('no <form>, autocomplete off; reason optional; the receiver goes in the body; 403 text stays and the password is cleared', async () => {
    let tries = 0;
    const { api, user, dialog } = await openHandover({
      [`POST ${CASH_ENTRIES}`]: () => (++tries === 1 ? apiError(403, 'APPROVER_NOT_ACCEPTED') : json(shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: '150.00' } }), 201)),
    });
    expect(within(dialog).getByTestId('handover-dialog').closest('form')).toBeNull();
    expect(within(dialog).getByTestId('drawer-now')).toHaveTextContent('Drawer mein cashRs 20,150');
    expect(within(dialog).getByText(TOP_BAR_TEXT.receiverHeading)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Manager user name/)).toHaveAttribute('autocomplete', 'off');
    expect(password(dialog)).toHaveAttribute('autocomplete', 'off');
    await user.type(within(dialog).getByLabelText(/Kitne paise/), '20000');
    await user.type(within(dialog).getByLabelText(/Manager user name/), 'bilal');
    await user.type(password(dialog), 'wrong-secret');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveHandover }));
    expect(await within(dialog).findByTestId('approver-problem')).toHaveTextContent(`${TOP_BAR_TEXT.receiverNotAccepted} (403 · APPROVER_NOT_ACCEPTED)`);
    expect(password(dialog).value).toBe('');
    await user.type(password(dialog), 'right-secret');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveHandover }));
    await waitFor(() => expect(screen.getByTestId('drawer-cash')).toHaveTextContent('150 Rs'));
    const bodies = api.calls('POST', CASH_ENTRIES).map(call => call.body);
    expect(bodies[0]).toEqual({ kind: 'CASH_OUT', amount: '20000.00', receiver: { username: 'bilal', password: 'wrong-secret' } });
    expect(bodies[1]).toEqual({ kind: 'CASH_OUT', amount: '20000.00', receiver: { username: 'bilal', password: 'right-secret' } });
    // The same body (the password aside) keeps its key.
    const keys = keysOf(api);
    expect(keys[0]).toBe(keys[1]);
  });

  it('423 and 429 stay in the dialog with the 1.8 texts', async () => {
    let tries = 0;
    const { user, dialog } = await openHandover({
      [`POST ${CASH_ENTRIES}`]: () => (++tries === 1 ? apiError(423, 'APPROVER_LOCKED', 'x', { locked_until: '2026-12-13T12:30:00.000Z' }) : apiError(429, 'APPROVER_TOO_MANY_TRIES')),
    });
    await user.type(within(dialog).getByLabelText(/Kitne paise/), '1000');
    await user.type(within(dialog).getByLabelText(/Manager user name/), 'bilal');
    await user.type(password(dialog), 'secret');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveHandover }));
    expect(await within(dialog).findByTestId('approver-problem')).toHaveTextContent(/Account band hai.*\(423 · APPROVER_LOCKED\)/);
    await user.type(password(dialog), 'secret');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveHandover }));
    await waitFor(() => expect(within(dialog).getByTestId('approver-problem')).toHaveTextContent('(429 · APPROVER_TOO_MANY_TRIES)'));
    expect(screen.getByRole('dialog', { name: TOP_BAR_TEXT.handoverTitle })).toBeInTheDocument();
  });

  it('a lost answer: Retry keeps the key (the password is typed again); the password is gone after Cancel', async () => {
    let tries = 0;
    const { api, user, dialog } = await openHandover({
      [`POST ${CASH_ENTRIES}`]: () => {
        if (++tries === 1) throw new TypeError('Failed to fetch');
        return json(shiftDetail(), 201);
      },
    });
    await user.type(within(dialog).getByLabelText(/Kitne paise/), '1000');
    await user.type(within(dialog).getByLabelText(/Wajah/), 'Drawer bhar gaya');
    await user.type(within(dialog).getByLabelText(/Manager user name/), 'bilal');
    await user.type(password(dialog), 'secret');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveHandover }));
    expect(await within(dialog).findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(password(dialog).value).toBe('');
    await user.type(password(dialog), 'secret');
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TOP_BAR_TEXT.handoverTitle })).toBeNull());
    const keys = keysOf(api);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(api.calls('POST', CASH_ENTRIES)[1]!.body).toMatchObject({ reason: 'Drawer bhar gaya' });
    // Reopened: empty fields (nothing kept after close).
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.cashHandover }));
    expect(password(dialogNamed(TOP_BAR_TEXT.handoverTitle)).value).toBe('');
    await user.click(within(dialogNamed(TOP_BAR_TEXT.handoverTitle)).getByRole('button', { name: 'Cancel' }));
  });
});

describe('Expense List (F-3) and corrections (D-9)', () => {
  it('a Cashier: his open shift by default (shift_id), corrected badge, Wapas only on his own uncorrected expense, total', async () => {
    const api = stub({ 'GET /api/pos/expenses': () => json(answer([ROW_GAS, ROW_SAFAI])) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.expenseList }));
    const dialog = dialogNamed(TOP_BAR_TEXT.listTitle);
    const gas = await within(dialog).findByTestId('expense-e4b');
    expect(api.calls('GET', '/api/pos/expenses')[0]!.url.searchParams.get('shift_id')).toBe('sh1');
    expect(api.calls('GET', '/api/pos/expenses')[0]!.url.searchParams.get('cashier_id')).toBeNull();
    expect(within(dialog).queryByLabelText('Cashier')).toBeNull(); // no cashier filter without pos.shift.manage
    expect(within(gas).getByRole('button', { name: TOP_BAR_TEXT.undo })).toBeInTheDocument();
    const safai = within(dialog).getByTestId('expense-e6');
    expect(within(safai).getByText(TOP_BAR_TEXT.corrected)).toBeInTheDocument();
    expect(within(safai).queryByRole('button', { name: TOP_BAR_TEXT.undo })).toBeNull();
    expect(within(dialog).getByTestId('expense-total')).toHaveTextContent('Kul expenseRs 450');
    expect(within(dialog).getByText(TOP_BAR_TEXT.listNote)).toBeInTheDocument();
  });

  it('the correction: a CASH_IN of the full amount naming the expense, amount read-only, reason required; back to the list', async () => {
    const api = stub({
      'GET /api/pos/expenses': () => json(answer([ROW_GAS])),
      [`POST ${CASH_ENTRIES}`]: () => json(shiftDetail(), 201),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.expenseList }));
    await user.click(await within(dialogNamed(TOP_BAR_TEXT.listTitle)).findByRole('button', { name: TOP_BAR_TEXT.undo }));
    const dialog = dialogNamed(TOP_BAR_TEXT.correctionTitle);
    expect(within(dialog).getByTestId('correction-of')).toHaveTextContent('Expense · Gas / bijli · Rs 450');
    expect(within(dialog).getByLabelText(/Raqam/)).toHaveAttribute('readonly');
    expect(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveCorrection })).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Wajah/), 'Ghalat head');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.saveCorrection }));
    expect(await screen.findByRole('dialog', { name: TOP_BAR_TEXT.listTitle })).toBeInTheDocument();
    expect(api.calls('POST', CASH_ENTRIES)[0]!.body).toEqual({ kind: 'CASH_IN', amount: '450.00', reason: 'Ghalat head', corrects_entry_id: 'e4b' });
    await waitFor(() => expect(api.calls('GET', '/api/pos/expenses').length).toBeGreaterThanOrEqual(2)); // read again
  });

  it('a Manager: a day of the branch, cashier filter (Meri shift sends cashier_id), no Wapas on another cashier\'s row; Print renders the slip', async () => {
    const api = stub({
      'GET /api/pos/shifts/current': () => json({ shift: null }),
      'GET /api/pos/expenses': () => json(answer([ROW_OTHER])),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'MANAGER' });
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.expenseList }));
    const dialog = dialogNamed(TOP_BAR_TEXT.listTitle);
    const row = await within(dialog).findByTestId('expense-e9');
    expect(within(row).queryByRole('button', { name: TOP_BAR_TEXT.undo })).toBeNull();
    expect(api.calls('GET', '/api/pos/expenses').at(-1)!.url.searchParams.get('day_id')).toBe(DAY.id);
    await user.selectOptions(within(dialog).getByLabelText('Cashier'), 'MINE');
    await waitFor(() => expect(api.calls('GET', '/api/pos/expenses').at(-1)!.url.searchParams.get('cashier_id')).toBe('user-manager'));
    await user.selectOptions(within(dialog).getByLabelText(TOP_BAR_TEXT.colHead), 'h-gas');
    await waitFor(() => expect(api.calls('GET', '/api/pos/expenses').at(-1)!.url.searchParams.get('head_id')).toBe('h-gas'));
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.print }));
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    expect(printed[0]).toContain('Expense List');
    expect(printed[0]).toContain('Ali Raza');
    expect(printed[0]).toContain('Kul expense450');
  });

  it('an error shows Try again; an empty list says so', async () => {
    let tries = 0;
    stub({ 'GET /api/pos/expenses': () => (++tries === 1 ? apiError(500, 'INTERNAL', 'Server down') : json({ ...answer([]), totals: { count: 0, gross: '0.00', corrected: '0.00', net: '0.00', by_head: [] } })) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.expenseList }));
    const dialog = dialogNamed(TOP_BAR_TEXT.listTitle);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Server down');
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByText(TOP_BAR_TEXT.noExpenses)).toBeInTheDocument();
  });
});

describe('Register Detail (F-6) and the split figures (F-4, section 8)', () => {
  it('the open shift in a popup: the split cash out tiles, per head, the entries labels; Print (80 mm) = ShiftReport', async () => {
    stub({ 'GET /api/pos/shifts/current': () => json({ shift: splitShift() }) });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    await screen.findByTestId('drawer-cash');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.registerDetail }));
    const dialog = dialogNamed(TOP_BAR_TEXT.detailTitle);
    expect(within(dialog).getByTestId('register-detail-line')).toHaveTextContent(/Sana Riaz · POS 1 · Shift \d\d:\d\d se \(khuli\)/);
    expect(within(dialog).getByLabelText('Shift figures')).toHaveAttribute('data-compact');
    expect(within(dialog).getByTestId('tile-expense')).toHaveTextContent('Expense (300 corrected)Rs 750');
    expect(within(dialog).getByTestId('tile-handover')).toHaveTextContent('Cash handoverRs 20,000');
    expect(within(dialog).getByTestId('tile-other-out')).toHaveTextContent('Other cash outRs 200');
    expect(within(dialog).getByTestId('tile-cash-out')).toHaveTextContent('Cash out (total) Rs 20,950');
    expect(within(dialog).getByTestId('head-total-h-gas')).toHaveTextContent('Gas / bijli (1) Rs 450');
    const entries = within(within(dialog).getByRole('list', { name: 'Cash entries' })).getAllByRole('listitem');
    expect(entries[0]).toHaveTextContent('Expense wapas');
    expect(entries[1]).toHaveTextContent('Expense · Safai');
    expect(entries[1]).toHaveTextContent('corrected');
    expect(entries[2]).toHaveTextContent('Cash handover → Bilal Khan (pakka)');
    await user.click(within(dialog).getByRole('button', { name: TOP_BAR_TEXT.printSlip }));
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    expect(printed[0]).toContain('Shift report');
    expect(printed[0]).toContain('Cash handover20,000');
  });

  it('opens with figures read then, not the bar\'s; a failed read shows no figures to print', async () => {
    let reads = 0;
    let fail = false;
    stub({
      'GET /api/pos/shifts/current': () =>
        fail ? apiError(500, 'INTERNAL', 'Server down') : json({ shift: shiftDetail({ figures: { ...shiftDetail().figures, expected_cash: ++reads === 1 ? '20150.00' : '20400.00' } }) }),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'CASHIER' });
    expect(await screen.findByTestId('drawer-cash')).toHaveTextContent('20,150 Rs');
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.registerDetail }));
    const dialog = dialogNamed(TOP_BAR_TEXT.detailTitle);
    expect(await within(dialog).findByLabelText('Shift figures')).toHaveTextContent('20,400');
    await user.keyboard('{Escape}');
    fail = true;
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.registerDetail }));
    expect(await within(dialogNamed(TOP_BAR_TEXT.detailTitle)).findByRole('alert')).toHaveTextContent('Server down');
    expect(within(dialogNamed(TOP_BAR_TEXT.detailTitle)).getByRole('button', { name: TOP_BAR_TEXT.printSlip })).toBeDisabled();
  });

  it('a Manager picks any open shift of the branch (GET /api/pos/shifts?status=OPEN, then the shift)', async () => {
    const other = splitShift({ id: 'sh2', cashier_name: 'Ali Raza', counter_name: 'POS 2' });
    const api = stub({
      'GET /api/pos/shifts/current': () => json({ shift: null }),
      'GET /api/pos/shifts': () => json([{ ...shiftDetail(), id: 'sh2', cashier_name: 'Ali Raza', counter_name: 'POS 2' }]),
      'GET /api/pos/shifts/sh2': () => json(other),
    });
    const user = userEvent.setup();
    renderWithAuth(<RegisterBar />, { role: 'MANAGER' });
    await user.click(within(bar()).getByRole('button', { name: TOP_BAR_TEXT.registerDetail }));
    const dialog = dialogNamed(TOP_BAR_TEXT.detailTitle);
    expect(await within(dialog).findByTestId('register-detail-line')).toHaveTextContent('Ali Raza · POS 2');
    expect(api.calls('GET', '/api/pos/shifts')[0]!.url.searchParams.get('status')).toBe('OPEN');
    expect(within(dialog).getByLabelText(TOP_BAR_TEXT.pickShift)).toHaveValue('sh2');
  });

  it('a server before 1.10 (no split fields): all the cash out is Other cash out', () => {
    expect(cashOutSplit(shiftDetail().figures)).toEqual({ expense: '0.00', handover: '0.00', other: '200.00', corrections: '0.00' });
    render(<ShiftReport shift={shiftDetail()} />);
    expect(screen.getByTestId('shift-report')).toHaveTextContent('Other cash out200');
    expect(screen.getByTestId('shift-report')).toHaveTextContent('Cash out 200: Milk bought');
  });

  it('ShiftReport: split lines, per head, the entries with head / receiver / corrected', () => {
    render(<ShiftReport shift={splitShift()} />);
    const report = screen.getByTestId('shift-report');
    expect(report).toHaveTextContent('Expense (300 corrected)750');
    expect(report).toHaveTextContent('Gas / bijli (1)450');
    expect(report).toHaveTextContent('Expense · Safai 300: Jharu (corrected)');
    expect(report).toHaveTextContent('Cash handover → Bilal Khan (pakka) 20,000');
    expect(report).toHaveTextContent('Expense wapas 300: Ghalat likha');
  });
});

describe('Billing setup: expense heads (F-5)', () => {
  function billingStub(routes: Record<string, RouteHandler> = {}) {
    return stubApi({
      'GET /api/pos/bill-settings': () => json(NO_TAX),
      'GET /api/pos/payment-methods': () => json(METHODS),
      'GET /api/pos/expense-heads': () => json({ items: [GAS, OLD] }),
      ...routes,
    });
  }

  it('lists every head (switched-off too, ?all=true); add, rename, switch off; never a delete button', async () => {
    const api = billingStub({
      'POST /api/pos/expense-heads': () => json({ ...SAFAI, id: 'h-new', name: 'Staff khana', sort_order: 4 }, 201),
      'PATCH /api/pos/expense-heads/h-gas': () => json({ ...GAS, name: 'Gas', active: false }),
    });
    const user = userEvent.setup();
    renderWithAuth(<BillingSetupPage />, { role: 'MANAGER', route: '/pos/billing' });
    const section = await screen.findByRole('region', { name: TOP_BAR_TEXT.headsSection });
    expect(await within(section).findByTestId('head-h-old')).toHaveTextContent('Inactive');
    expect(api.calls('GET', '/api/pos/expense-heads')[0]!.url.searchParams.get('all')).toBe('true');
    expect(within(section).queryByRole('button', { name: /delete|remove|hatayen/i })).toBeNull();

    await user.click(within(section).getByRole('button', { name: TOP_BAR_TEXT.addHead }));
    let dialog = dialogNamed(TOP_BAR_TEXT.addHead);
    await user.type(within(dialog).getByLabelText(/Head ka naam/), 'Staff khana');
    await user.clear(within(dialog).getByLabelText(/Order/));
    await user.type(within(dialog).getByLabelText(/Order/), '4');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(section).findByTestId('head-h-new')).toHaveTextContent('Staff khana');
    expect(api.calls('POST', '/api/pos/expense-heads')[0]!.body).toEqual({ name: 'Staff khana', sort_order: 4 });

    await user.click(within(section).getByRole('button', { name: TOP_BAR_TEXT.editHead('Gas / bijli') }));
    dialog = dialogNamed(TOP_BAR_TEXT.editHead('Gas / bijli'));
    await user.clear(within(dialog).getByLabelText(/Head ka naam/));
    await user.type(within(dialog).getByLabelText(/Head ka naam/), 'Gas');
    await user.click(within(dialog).getByLabelText(TOP_BAR_TEXT.headActive));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(section).getByTestId('head-h-gas')).toHaveTextContent('Gas1InactiveEdit'));
    expect(api.calls('PATCH', '/api/pos/expense-heads/h-gas')[0]!.body).toEqual({ name: 'Gas', active: false });
  });

  it('a duplicate name (409 DUPLICATE_EXPENSE_HEAD_NAME) stays in the dialog with its text; a list error shows Try again', async () => {
    let reads = 0;
    billingStub({
      'GET /api/pos/expense-heads': () => (++reads === 1 ? apiError(500, 'INTERNAL', 'Server down') : json({ items: [GAS] })),
      'POST /api/pos/expense-heads': () => apiError(409, 'DUPLICATE_EXPENSE_HEAD_NAME'),
    });
    const user = userEvent.setup();
    renderWithAuth(<BillingSetupPage />, { role: 'OWNER', route: '/pos/billing' });
    const section = await screen.findByRole('region', { name: TOP_BAR_TEXT.headsSection });
    expect(await within(section).findByRole('alert')).toHaveTextContent('Server down');
    await user.click(within(section).getByRole('button', { name: 'Try again' }));
    await within(section).findByTestId('head-h-gas');
    await user.click(within(section).getByRole('button', { name: TOP_BAR_TEXT.addHead }));
    const dialog = dialogNamed(TOP_BAR_TEXT.addHead);
    await user.type(within(dialog).getByLabelText(/Head ka naam/), 'gas / BIJLI');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Is naam ka expense head pehle se hai (shayad band hai — usay on karein). (409 · DUPLICATE_EXPENSE_HEAD_NAME)');
  });
});

describe('Day report (F-8)', () => {
  function splitReport() {
    const base = dayReport();
    return dayReport({
      money: {
        ...base.money,
        shifts: base.money.shifts.map(shift => ({ ...shift, cash_out: '20950.00', cash_out_expense: '750.00', cash_out_handover: '20000.00', cash_out_other: '200.00', expense_corrections: '300.00' })),
        expenses_by_head: [{ head_id: 'h-gas', head_name: 'Gas / bijli', count: 2, net: '450.00' }],
        handovers_by_receiver: [{ user_id: 'user-manager', name: 'Bilal Khan', count: 1, amount: '20000.00' }],
      },
    });
  }

  it('the shift row: Cash in, Expense, Handover, Other out; sections Expenses by head and Cash handed over', async () => {
    stubApi({
      'GET /api/pos/days': () => json([DAY]),
      'GET /api/pos/reports/day': () => json(splitReport()),
      'GET /api/pos/bill-settings': () => json(NO_TAX),
    });
    renderWithAuth(<DayReportPage />, { role: 'MANAGER', route: '/pos/reports/day?day_id=day1' });
    const table = await screen.findByRole('table', { name: 'Shifts' });
    const headers = within(table).getAllByRole('columnheader').map(cell => cell.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Cash in', 'Expense', 'Handover', 'Other out']));
    expect(headers).not.toContain('In / out');
    const row = within(table).getAllByRole('row')[1]!;
    expect(row).toHaveTextContent('750');
    expect(row).toHaveTextContent('(300 corrected)');
    expect(row).toHaveTextContent('20,000');
    expect(screen.getByTestId('expenses-by-head')).toHaveTextContent('Gas / bijli 450 (2)');
    expect(screen.getByTestId('handovers-by-receiver')).toHaveTextContent('Bilal Khan 20,000 (1)');
  });

  it('the 80 mm summary: the split line per shift and the two sections', () => {
    render(<DaySummary80 report={splitReport()} printedBy="Bilal Khan" printedAt="2026-12-13T18:45:00.000Z" />);
    expect(screen.getByTestId('summary-shift-cash')).toHaveTextContent('in 0 · expense 750 · handover 20,000 · other out 200');
    const summary = screen.getByTestId('day-summary-80');
    expect(summary).toHaveTextContent('Expenses by headGas / bijli (2)450');
    expect(summary).toHaveTextContent('Cash handed overBilal Khan (1)20,000');
  });
});
