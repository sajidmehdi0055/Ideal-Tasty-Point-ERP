import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../../lib/api-client';
import { karachiToday } from '../../../../lib/format';
import type { PermissionCode, Role } from '../../../../lib/auth-types';
import { renderWithAuth } from '../../../../test/auth';
import { pinToday, shortDays } from '../../../../test/dates';
import { stubMatchMedia } from '../../../../test/media';
import * as api from '../api';
import { SupplierBalancesPage, SupplierPaymentsPage, SupplierStatementPage } from '..';
import { OPENING_AFTER_FIRST, shortDay } from '../messages';
import { BALANCES, CHEQUE, COUNTED, IN_PARTS, KARACHI, OLD, part, REVERSAL_WAITING, NO_OPENING, OPENING, OPTIONS, payment, RECEIVING_CHEQUE, REJECTED, STATEMENT, SUMMARY, WAITING } from './fixtures';

/* Mahir 4.4 (docs/engineering/mahir-4.4-supplier-ledger-contract.md 5–8; pictures Main, Statement, Payment, Payments, Opening). */
vi.mock('../api');

const month = `${karachiToday().slice(0, 7)}-01`;
const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, `${code} text`, undefined, { error: code, ...details });

function open(route: string, role: Role, permissions?: PermissionCode[]) {
  return renderWithAuth(
    <Routes>
      <Route path="/supplier-balances" element={<SupplierBalancesPage />} />
      <Route path="/supplier-balances/:supplierId" element={<SupplierStatementPage />} />
      <Route path="/supplier-payments" element={<SupplierPaymentsPage />} />
    </Routes>,
    { route, role, ...(permissions ? { permissions } : {}) },
  );
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(api.getBalances).mockResolvedValue(BALANCES);
  vi.mocked(api.getStatement).mockResolvedValue({ ...STATEMENT, reversals_waiting: [REVERSAL_WAITING], opening: { version_no: 1, amount: '1.00', as_of_date: '2026-12-10' } });
  vi.mocked(api.getOpening).mockResolvedValue({ ...OPENING, after_first_entry: true });
  vi.mocked(api.getPaymentOptions).mockResolvedValue(OPTIONS);
  vi.mocked(api.getSupplierTotal).mockResolvedValue('171600.00');
  vi.mocked(api.listPayments).mockResolvedValue({ rows: [WAITING, CHEQUE, RECEIVING_CHEQUE, REJECTED, COUNTED], nextCursor: null, summary: SUMMARY });
});

afterEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe('Supplier balances', () => {
  it('shows the tiles, the columns, each balance and the total from the server', async () => {
    open('/supplier-balances', 'OWNER');
    const table = await screen.findByRole('table', { name: 'Supplier balances' });
    const tiles = screen.getByLabelText('Supplier balances ka khulasa');
    expect(tiles).toHaveTextContent('Suppliers ko dena haiRs 364,7503 suppliers');
    expect(tiles).toHaveTextContent('Suppliers se lena haiRs 3,2001 supplier ko zyada diya');
    expect(tiles).toHaveTextContent('Owner ki OK ka intezarRs 65,0002 entries, OK baqi');
    expect(tiles).toHaveTextContent('Cheque clear hona baqiRs 125,0002 cheque, baqaya abhi kam nahi hua');
    for (const name of ['Supplier', 'Aakhri bill', 'Aakhri payment', 'Intezar mein', 'Baqaya (Rs)']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    const first = screen.getByTestId('balance-sup-karachi');
    expect(first).toHaveTextContent('Karachi PoultryCredit18 Dec 202650,000');
    expect(first).toHaveTextContent('120,0001 OK baqi · 1 cheque171,600');
    expect(within(first).getByRole('link', { name: 'Statement: Karachi Poultry' })).toHaveAttribute('href', '/supplier-balances/sup-karachi');
    // Supplier owes us; an inactive supplier gets no new payment (D-6).
    const second = screen.getByTestId('balance-sup-pack');
    expect(second).toHaveTextContent('−3,200Supplier se lena hai');
    expect(within(second).queryByRole('button', { name: /Payment/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('balances-total')).toHaveTextContent('Kul120,000168,400');
    expect(api.getBalances).toHaveBeenCalledWith({ filter: 'WITH_BALANCE' });
  });

  it('sends the filters, reads again on focus, and shows empty and error states', async () => {
    open('/supplier-balances', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Supplier balances' });
    await userEvent.selectOptions(screen.getByLabelText('Dikhayein'), 'OWES_US');
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'CREDIT');
    vi.mocked(api.getBalances).mockResolvedValue({ ...BALANCES, rows: [] });
    await userEvent.type(screen.getByRole('searchbox', { name: 'Supplier' }), 'pack');
    await waitFor(() => expect(api.getBalances).toHaveBeenLastCalledWith({ filter: 'OWES_US', type: 'CREDIT', search: 'pack' }));
    expect(await screen.findByText('In filters par koi supplier nahi mila.')).toBeInTheDocument();
    vi.mocked(api.getBalances).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    fireEvent.focus(window);
    expect(await screen.findByText('Supplier balances nahi khul sake')).toBeInTheDocument();
  });

  it('prints what is on screen and says why a CSV could not be made', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {
      const root = screen.getByTestId('a4-print-root');
      expect(root).toHaveTextContent('Karachi Poultry');
      expect(root).toHaveTextContent('168,400');
    });
    vi.mocked(api.downloadBalancesCsv).mockRejectedValue(refuse(400, 'SUPPLIER_EXPORT_TOO_LARGE'));
    open('/supplier-balances', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Supplier balances' });
    await userEvent.click(screen.getByRole('button', { name: 'Print / PDF' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'CSV (Excel)' }));
    expect(await screen.findByText(/5000 se zyada lines/)).toBeInTheDocument();
    expect(api.downloadBalancesCsv).toHaveBeenCalledWith({ filter: 'WITH_BALANCE' });
  });

  it('is closed to the Cashier', () => {
    open('/supplier-balances', 'CASHIER');
    expect(screen.getByText("You don't have access to Supplier balances")).toBeInTheDocument();
    expect(api.getBalances).not.toHaveBeenCalled();
  });
});

describe('Statement', () => {
  it('shows the brought forward balance, every line, the totals and what is not counted yet', async () => {
    open('/supplier-balances/sup-karachi', 'ACCOUNTANT');
    expect(await screen.findByRole('heading', { name: 'Karachi Poultry: statement' })).toBeInTheDocument();
    expect(api.getStatement).toHaveBeenCalledWith('sup-karachi', { date_from: month, date_to: karachiToday() });
    const table = screen.getByRole('table', { name: 'Statement' });
    for (const name of ['Tareekh', 'Kya hua', 'Number', 'Tafseel', 'Barha (Rs)', 'Kam hua (Rs)', 'Baqaya (Rs)']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    expect(screen.getByTestId('brought-forward')).toHaveTextContent('Pichla baqaya');
    const lines = screen.getAllByTestId('statement-line');
    expect(lines[0]).toHaveTextContent(shortDays('12 Dec 2026BillGR-000139Bill no. 446788,400138,400'));
    // The server's cash source in the words of the picture; a note that looks alike is left alone.
    expect(lines[1]).toHaveTextContent('Maal lete waqt diyaGR-000139Cash, Galla20,000');
    expect(lines[2]).toHaveTextContent('Cash, Office cash · Cash · Counter wala note');
    expect(lines[3]).toHaveTextContent('Supplier ne wapas diya');
    expect(screen.getByTestId('statement-total')).toHaveTextContent('Kul89,40070,00069,400');
    const waiting = screen.getByRole('table', { name: 'Abhi baqaya mein shamil nahi' });
    expect(waiting).toHaveTextContent('SP-000018Cheque, Bank Alif · 003412Cheque clear hona baqi80,000');
    expect(within(waiting).getByRole('link', { name: 'SP-000018' })).toHaveAttribute('href', '/supplier-payments?open=sp-18');
    expect(screen.getByText(/Yeh sab lag jayein to supplier se Rs 50,600 lena hoga/)).toBeInTheDocument();
    // A waiting reversal is still in the balance: its own heading, never under "not included" (review M1).
    const reversals = screen.getByRole('table', { name: 'Ulti entry ka intezar (abhi baqaya mein shamil hai)' });
    expect(reversals).toHaveTextContent('SP-000012');
    expect(waiting).not.toHaveTextContent('SP-000012');
    expect(await screen.findByText(OPENING_AFTER_FIRST)).toBeInTheDocument();
    expect(api.getOpening).toHaveBeenCalledWith('sup-karachi');
    // Only the Owner writes the opening balance.
    expect(screen.queryByRole('button', { name: 'Purana baqaya' })).not.toBeInTheDocument();
  });

  it('asks the server for other dates and kinds, but not for a wrong range', async () => {
    open('/supplier-balances/sup-karachi', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Statement' });
    await userEvent.selectOptions(screen.getByLabelText('Dikhayein'), 'RETURN');
    await waitFor(() => expect(api.getStatement).toHaveBeenLastCalledWith('sup-karachi', { date_from: month, date_to: karachiToday(), kind: 'RETURN' }));
    const calls = vi.mocked(api.getStatement).mock.calls.length;
    fireEvent.change(screen.getByLabelText('Kab tak'), { target: { value: '2020-01-01' } });
    expect(await screen.findByText(/"Kab tak" se pehle honi chahiye/)).toBeInTheDocument();
    expect(api.getStatement).toHaveBeenCalledTimes(calls);
  });

  it('the Owner writes the first opening balance: not after the first bill, with expected_version 0', async () => {
    vi.mocked(api.getOpening).mockResolvedValue(NO_OPENING);
    vi.mocked(api.saveOpening).mockResolvedValue(OPENING);
    open('/supplier-balances/sup-karachi', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Purana baqaya' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Purana baqaya: Karachi Poultry' }));
    const date = await dialog.findByLabelText('Kis tareekh tak ka');
    expect(date).toHaveValue('2026-12-05');
    expect(dialog.queryByLabelText(/^Wajah/)).not.toBeInTheDocument();
    fireEvent.change(date, { target: { value: '2026-12-06' } });
    await userEvent.type(dialog.getByLabelText('Raqam (Rs)'), '42,000');
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    expect(dialog.getByText('05 Dec 2026 ya us se pehle ki tareekh chunein.')).toBeInTheDocument();
    expect(api.saveOpening).not.toHaveBeenCalled();
    fireEvent.change(date, { target: { value: '2026-12-01' } });
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.saveOpening).toHaveBeenCalledWith('sup-karachi', { side: 'WE_OWE', amount: '42000.00', as_of_date: '2026-12-01', expected_version: 0 }, expect.any(String));
    expect(api.getStatement).toHaveBeenCalledTimes(2);
  });

  it('splits the waiting reversals out of an older answer too; an opening date before 2000 is refused at the field', async () => {
    vi.mocked(api.getStatement).mockResolvedValue({ ...STATEMENT, pending: [...STATEMENT.pending, REVERSAL_WAITING] });
    vi.mocked(api.getOpening).mockResolvedValue({ ...NO_OPENING, after_first_entry: false });
    open('/supplier-balances/sup-karachi', 'OWNER');
    expect(await screen.findByRole('table', { name: 'Ulti entry ka intezar (abhi baqaya mein shamil hai)' })).toHaveTextContent('SP-000012');
    expect(screen.getByRole('table', { name: 'Abhi baqaya mein shamil nahi' })).not.toHaveTextContent('SP-000012');
    expect(screen.queryByText(OPENING_AFTER_FIRST)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Purana baqaya' }));
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.type(await dialog.findByLabelText('Raqam (Rs)'), '100');
    vi.mocked(api.saveOpening).mockRejectedValueOnce(refuse(400, 'OPENING_DATE_INVALID', { earliest: '2000-01-01' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    expect(await dialog.findByText(/Tareekh 01 Jan 2000 ya us ke baad ki honi chahiye/)).toBeInTheDocument();
  });

  it('a correction needs a reason; OPENING_CHANGED loads the new version', async () => {
    vi.mocked(api.getOpening).mockResolvedValue(OPENING);
    open('/supplier-balances/sup-karachi', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Purana baqaya' }));
    const dialog = within(await screen.findByRole('dialog'));
    const amount = await dialog.findByLabelText('Raqam (Rs)');
    expect(amount).toHaveValue('42,000');
    await userEvent.clear(amount);
    await userEvent.type(amount, '0');
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    expect(dialog.getByText('Wajah likhein.')).toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText(/^Wajah/), 'Ghalat raqam');
    vi.mocked(api.saveOpening).mockRejectedValue(refuse(409, 'OPENING_CHANGED'));
    vi.mocked(api.getOpening).mockResolvedValue({ ...OPENING, versions: [{ ...OPENING.versions[0]!, version_no: 2, amount: '-900.00' }, OPENING.versions[0]!] });
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    expect(await dialog.findByText(/Is dauran purana baqaya badal gaya/)).toBeInTheDocument();
    expect(api.saveOpening).toHaveBeenCalledWith('sup-karachi', expect.objectContaining({ amount: '0.00', expected_version: 1, reason: 'Ghalat raqam' }), expect.any(String));
    await waitFor(() => expect(dialog.getByLabelText('Kis ne dena hai')).toHaveValue('SUPPLIER_OWES'));
    expect(dialog.getByLabelText('Raqam (Rs)')).toHaveValue('900');
  });
});

describe('Nayi supplier payment', () => {
  async function openForm(role: Role, permissions?: PermissionCode[]) {
    open('/supplier-payments', role, permissions);
    await userEvent.click(await screen.findByRole('button', { name: 'Nayi payment' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Nayi supplier payment' }));
    await userEvent.selectOptions(await dialog.findByLabelText('Supplier'), KARACHI.id);
    return dialog;
  }

  it('Cashier: sees only the total, and the payment goes to the Owner', async () => {
    vi.mocked(api.createPayment).mockResolvedValue(payment());
    const dialog = await openForm('CASHIER');
    expect(await dialog.findByText('Rs 171,600')).toBeInTheDocument();
    expect(dialog.getByText('Kul baqaya, dena hai')).toBeInTheDocument();
    expect(dialog.getByText('Owner ko notification jayegi. Us ki OK ke baad baqaya kam hoga.')).toBeInTheDocument();
    expect(dialog.getByText('Ek hi tareeqa ho to raqam dobara nahi likhni parti.')).toBeInTheDocument();
    expect(dialog.queryByLabelText('Raqam (Rs)')).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    expect(dialog.getByText('Raqam likhein, maslan 40000 ya 99.50.')).toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '40,000');
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    expect(dialog.getByText('Galla ya Office cash chunein.')).toBeInTheDocument();
    expect(api.createPayment).not.toHaveBeenCalled();
    await userEvent.selectOptions(dialog.getByLabelText('Kahan se'), 'COUNTER');
    expect(dialog.getByText(/cashier apni shift mein Cash out bhi likhe/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.createPayment).toHaveBeenCalledWith({ direction: 'TO_SUPPLIER', supplier_id: KARACHI.id, amount: '40000.00', parts: [{ amount: '40000.00', method: 'CASH', cash_from: 'COUNTER' }] }, expect.any(String));
    expect(screen.getByText('SP-000019 save ho gayi')).toBeInTheDocument();
  });

  it('without the balance code the form asks for no total', async () => {
    const dialog = await openForm('CASHIER', ['supplier.payment.record']);
    expect(dialog.queryByTestId('supplier-total')).not.toBeInTheDocument();
    expect(api.getSupplierTotal).not.toHaveBeenCalled();
  });

  it('a cheque needs its bank and number; more than the balance is only a note (D-7, D-8)', async () => {
    vi.mocked(api.createPayment).mockResolvedValue(CHEQUE);
    const dialog = await openForm('ACCOUNTANT');
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '200000');
    expect(await dialog.findByText(/Yeh raqam baqaya se zyada hai/)).toBeInTheDocument();
    await userEvent.selectOptions(dialog.getByLabelText('Tareeqa'), 'CHEQUE');
    expect(dialog.getByText('Pehle Owner OK karega, phir cheque clear hoga, tab baqaya kam hoga.')).toBeInTheDocument();
    expect(dialog.queryByText(/Cash out bhi likhe/)).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    expect(dialog.getByText('Khata chunein.', { selector: '[role=alert]' })).toBeInTheDocument();
    expect(dialog.getByText('Cheque number likhein.')).toBeInTheDocument();
    await userEvent.selectOptions(dialog.getByLabelText('Kis khate se'), 'bank-1');
    await userEvent.type(dialog.getByLabelText('Cheque number'), '003412');
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    await waitFor(() =>
      expect(api.createPayment).toHaveBeenCalledWith(
        { direction: 'TO_SUPPLIER', supplier_id: KARACHI.id, amount: '200000.00', parts: [{ amount: '200000.00', method: 'CHEQUE', account_id: 'bank-1', reference: '003412' }] },
        expect.any(String),
      ),
    );
  });

  it('the Owner saves at once and is never asked for a password', async () => {
    vi.mocked(api.createPayment).mockResolvedValue(COUNTED);
    const dialog = await openForm('OWNER');
    await userEvent.selectOptions(dialog.getByLabelText('Kya hua'), 'FROM_SUPPLIER');
    await userEvent.selectOptions(dialog.getByLabelText('Kahan rakha'), 'COUNTER');
    expect(dialog.getByText(/cashier apni shift mein Cash in bhi likhe/)).toBeInTheDocument();
    expect(dialog.getByText('Baqaya foran zyada ho jayega. Kisi aur ki OK nahi chahiye.')).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Owner yahin password se OK kare' })).not.toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '500');
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createPayment).toHaveBeenCalledWith(expect.objectContaining({ direction: 'FROM_SUPPLIER', amount: '500.00' }), expect.any(String)));
  });

  it('password on the spot: each refusal stays in the popup with its text, then the right one saves with the same key', async () => {
    const dialog = await openForm('MANAGER');
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '40000');
    await userEvent.selectOptions(dialog.getByLabelText('Kahan se'), 'OFFICE');
    await userEvent.click(dialog.getByRole('button', { name: 'Owner yahin password se OK kare' }));
    const popup = within(await screen.findByRole('dialog', { name: 'Owner ki OK' }));
    expect(popup.getByText(/Karachi Poultry · Rs 40,000 · Cash/)).toBeInTheDocument();
    await userEvent.click(popup.getByRole('button', { name: 'OK karein' }));
    expect(popup.getByText('Owner ka user name aur password likhein.')).toBeInTheDocument();
    await userEvent.type(popup.getByLabelText('Owner user name'), 'owner');
    const tries: [ApiError, RegExp][] = [
      [refuse(403, 'APPROVER_NOT_ACCEPTED'), /yeh user Owner nahi/],
      [refuse(423, 'APPROVER_LOCKED', { locked_until: '2026-12-20T10:30:00Z' }), /Account band hai 15:30 tak/],
      [refuse(429, 'APPROVER_TOO_MANY_TRIES'), /Bohat ghalat koshishen/],
      [refuse(503, 'APPROVER_CHECK_UNAVAILABLE'), /Password abhi check nahi ho saka/],
    ];
    for (const [error, text] of tries) {
      vi.mocked(api.createPayment).mockRejectedValueOnce(error);
      await userEvent.type(popup.getByLabelText('Owner password'), 'test-only');
      await userEvent.click(popup.getByRole('button', { name: 'OK karein' }));
      expect(await popup.findByText(text)).toBeInTheDocument();
      expect(popup.getByLabelText('Owner password')).toHaveValue('');
    }
    vi.mocked(api.createPayment).mockResolvedValueOnce(COUNTED);
    await userEvent.type(popup.getByLabelText('Owner password'), 'test-only');
    await userEvent.click(popup.getByRole('button', { name: 'OK karein' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const calls = vi.mocked(api.createPayment).mock.calls;
    expect(calls.at(-1)![0]).toMatchObject({ amount: '40000.00', approver: { username: 'owner', password: 'test-only' } });
    expect(new Set(calls.map(([, key]) => key)).size).toBe(1);
  });

  it('puts a server refusal at its field or over the form', async () => {
    const dialog = await openForm('CASHIER');
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '100');
    await userEvent.selectOptions(dialog.getByLabelText('Tareeqa'), 'BANK');
    await userEvent.selectOptions(dialog.getByLabelText('Kis khate se'), 'bank-1');
    await userEvent.type(dialog.getByLabelText('Transaction number'), 'TRX 1');
    vi.mocked(api.createPayment).mockRejectedValueOnce(refuse(400, 'INVALID_SUPPLIER_PAYMENT', { reason: 'ACCOUNT_INVALID', part_no: 1 }));
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    expect(await dialog.findByText(/Yeh khata ab chalu nahi/)).toBeInTheDocument();
    vi.mocked(api.createPayment).mockRejectedValueOnce(refuse(409, 'SUPPLIER_INACTIVE'));
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    expect(await dialog.findByText(/Yeh supplier band hai/)).toBeInTheDocument();
  });

  it('"Aur hissa": three parts with the live rest, sent in order; the total must be met', async () => {
    vi.mocked(api.createPayment).mockResolvedValue(IN_PARTS);
    const dialog = await openForm('MANAGER');
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '10,000');
    await userEvent.selectOptions(dialog.getByLabelText('Tareeqa'), 'BANK');
    // A transfer may come from a wallet, a cheque and a card not.
    expect(within(dialog.getByLabelText('Kis khate se')).getAllByRole('option').map(option => option.textContent)).toEqual(['Khata chunein', 'Bank Alif · 4471', 'Wallet Bay']);
    await userEvent.selectOptions(dialog.getByLabelText('Kis khate se'), 'wallet-1');
    await userEvent.type(dialog.getByLabelText('Transaction number'), 'TRX 55210');
    await userEvent.click(dialog.getByRole('button', { name: 'Aur hissa' }));

    const hissa = (no: number) => within(dialog.getByRole('group', { name: `Hissa ${no}` }));
    expect(hissa(1).getByLabelText('Raqam (Rs)')).toHaveValue('10000');
    await waitFor(() => expect(hissa(2).getByLabelText('Raqam (Rs)')).toHaveFocus());
    await userEvent.clear(hissa(1).getByLabelText('Raqam (Rs)'));
    await userEvent.type(hissa(1).getByLabelText('Raqam (Rs)'), '6000');
    await userEvent.type(hissa(2).getByLabelText('Raqam (Rs)'), '1500');
    await userEvent.selectOptions(hissa(2).getByLabelText('Kahan se'), 'COUNTER');
    expect(dialog.getByTestId('parts-rest')).toHaveTextContent('Hisson ka total 7,500 · Baqi 2,500');
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    expect(dialog.getByText(/Hisson ka total kul raqam ke barabar nahi/)).toBeInTheDocument();
    expect(api.createPayment).not.toHaveBeenCalled();

    await userEvent.click(dialog.getByRole('button', { name: 'Aur hissa' }));
    expect(hissa(3).getByLabelText('Raqam (Rs)')).toHaveValue('2500');
    await userEvent.selectOptions(hissa(3).getByLabelText('Tareeqa'), 'CHEQUE');
    expect(within(hissa(3).getByLabelText('Kis khate se')).queryByRole('option', { name: 'Wallet Bay' })).not.toBeInTheDocument();
    await userEvent.selectOptions(hissa(3).getByLabelText('Kis khate se'), 'bank-1');
    await userEvent.type(hissa(3).getByLabelText('Cheque number'), 'CHQ 004512');
    expect(dialog.getByTestId('parts-rest')).toHaveTextContent('Hisson ka total 10,000 · Baqi 0');
    expect(dialog.getByText('Owner ek hi dafa OK karega. Cheque clear hone par lagega.')).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Owner ko bhejein' }));
    await waitFor(() =>
      expect(api.createPayment).toHaveBeenCalledWith(
        {
          direction: 'TO_SUPPLIER', supplier_id: KARACHI.id, amount: '10000.00',
          parts: [
            { amount: '6000.00', method: 'BANK', account_id: 'wallet-1', reference: 'TRX 55210' },
            { amount: '1500.00', method: 'CASH', cash_from: 'COUNTER' },
            { amount: '2500.00', method: 'CHEQUE', account_id: 'bank-1', reference: 'CHQ 004512' },
          ],
        },
        expect.any(String),
      ),
    );
  });

  it('every refusal of the server stands at its own part; at most ten; back to one part is the short form', async () => {
    const dialog = await openForm('OWNER');
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '100');
    await userEvent.selectOptions(dialog.getByLabelText('Kahan se'), 'OFFICE');
    await userEvent.click(dialog.getByRole('button', { name: 'Aur hissa' }));
    const hissa = (no: number) => within(dialog.getByRole('group', { name: `Hissa ${no}` }));
    await userEvent.clear(hissa(1).getByLabelText('Raqam (Rs)'));
    await userEvent.type(hissa(1).getByLabelText('Raqam (Rs)'), '40');
    await userEvent.type(hissa(2).getByLabelText('Raqam (Rs)'), '60');
    await userEvent.selectOptions(hissa(2).getByLabelText('Tareeqa'), 'CARD');
    await userEvent.selectOptions(hissa(2).getByLabelText('Kis khate se'), 'bank-1');
    const refusals: [string, RegExp][] = [
      ['CASH_FROM_REQUIRED', /Galla ya Office cash chunein/], ['ACCOUNT_REQUIRED', /^Khata chunein\.$/], ['ACCOUNT_INVALID', /ab chalu nahi/], ['REFERENCE_REQUIRED', /Number likhein/],
      ['CASH_FROM_NOT_ALLOWED', /Tareeqa dobara chunein/], ['ACCOUNT_NOT_ALLOWED', /Tareeqa dobara chunein/], ['REFERENCE_NOT_ALLOWED', /Tareeqa dobara chunein/],
    ];
    for (const [reason, text] of refusals) {
      // Cash has no account or number field, a card no cash source: such a fault is asked of the part that has the field.
      const no = reason === 'CASH_FROM_REQUIRED' ? 1 : 2;
      vi.mocked(api.createPayment).mockRejectedValueOnce(refuse(400, 'INVALID_SUPPLIER_PAYMENT', { reason, part_no: no }));
      await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
      expect(await hissa(no).findByRole('alert'), reason).toHaveTextContent(text);
      expect(hissa(no === 1 ? 2 : 1).queryByRole('alert')).not.toBeInTheDocument();
    }
    vi.mocked(api.createPayment).mockRejectedValueOnce(refuse(400, 'INVALID_SUPPLIER_PAYMENT', { reason: 'PARTS_NOT_EQUAL' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    expect(await dialog.findByText(/Hisson ka total kul raqam ke barabar nahi/)).toBeInTheDocument();
    vi.mocked(api.createPayment).mockRejectedValueOnce(new ApiError(400, 'VALIDATION_ERROR', 'x', [{ path: ['parts', 1, 'reference'], message: 'No line breaks' }]));
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    expect(await hissa(2).findByText('No line breaks')).toBeInTheDocument();

    for (let no = 3; no <= 10; no += 1) await userEvent.click(dialog.getByRole('button', { name: 'Aur hissa' }));
    expect(dialog.getByRole('button', { name: 'Aur hissa' })).toBeDisabled();
    for (let no = 10; no >= 2; no -= 1) await userEvent.click(dialog.getByRole('button', { name: `Hissa ${no} hatayein` }));
    expect(dialog.queryByLabelText('Raqam (Rs)')).not.toBeInTheDocument();
    vi.mocked(api.createPayment).mockResolvedValueOnce(COUNTED);
    await userEvent.click(dialog.getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createPayment).toHaveBeenLastCalledWith(expect.objectContaining({ amount: '100.00', parts: [{ amount: '100.00', method: 'CASH', cash_from: 'OFFICE' }] }), expect.any(String)));
  }, 30_000);

  it('a fault of a part found with the password goes back to the form', async () => {
    const dialog = await openForm('MANAGER');
    await userEvent.type(dialog.getByLabelText('Kul raqam (Rs)'), '100');
    await userEvent.selectOptions(dialog.getByLabelText('Kahan se'), 'OFFICE');
    await userEvent.click(dialog.getByRole('button', { name: 'Owner yahin password se OK kare' }));
    const popup = within(await screen.findByRole('dialog', { name: 'Owner ki OK' }));
    await userEvent.type(popup.getByLabelText('Owner user name'), 'owner');
    vi.mocked(api.createPayment).mockRejectedValueOnce(refuse(400, 'INVALID_SUPPLIER_PAYMENT', { reason: 'CASH_FROM_REQUIRED', part_no: 1 }));
    await userEvent.type(popup.getByLabelText('Owner password'), 'test-only{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Owner ki OK' })).not.toBeInTheDocument());
    expect(dialog.getByText('Galla ya Office cash chunein.')).toBeInTheDocument();
  });
});

describe('Supplier payments', () => {
  it('shows the Owner the tiles, the states with their notes and the buttons the server allows', async () => {
    open('/supplier-payments', 'OWNER');
    const row = await screen.findByTestId('payment-SP-000019');
    const tiles = screen.getByLabelText('Supplier payments ka khulasa');
    expect(tiles).toHaveTextContent('Aap ki OK ka intezar2Rs 65,000');
    expect(tiles).toHaveTextContent('Is mahine lag gayiRs 193,0005 payments');
    expect(row).toHaveTextContent('Owner ki OK ka intezar');
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['SP-000019', 'OK karein', 'Radd']);
    expect(screen.getByTestId('payment-GR-000139')).toHaveTextContent('Maal lete waqt diya');
    expect(screen.getByTestId('payment-SP-000017')).toHaveTextContent('RaddDo dafa likh di thi–');
    expect(within(screen.getByTestId('payment-SP-000015')).getByRole('button', { name: 'Ulti entry: SP-000015' })).toBeInTheDocument();
    expect(screen.getByText('5 payments dikh rahi hain.')).toBeInTheDocument();
    expect(api.listPayments).toHaveBeenCalledWith({ date_from: month }, { limit: 50, summary: true });
  });

  it('OK acts at once; "already decided" says so and reads the list again', async () => {
    open('/supplier-payments', 'OWNER');
    const row = within(await screen.findByTestId('payment-SP-000019'));
    vi.mocked(api.decidePayment).mockRejectedValueOnce(refuse(409, 'SUPPLIER_PAYMENT_NOT_WAITING'));
    await userEvent.click(row.getByRole('button', { name: 'OK karein: SP-000019' }));
    expect(await screen.findByText(/faisla pehle hi ho chuka hai/)).toBeInTheDocument();
    await waitFor(() => expect(api.listPayments).toHaveBeenCalledTimes(2));
    vi.mocked(api.decidePayment).mockResolvedValueOnce({ ...WAITING, state: 'COUNTED' });
    await userEvent.click(row.getByRole('button', { name: 'OK karein: SP-000019' }));
    await waitFor(() => expect(api.listPayments).toHaveBeenCalledTimes(3));
    expect(api.decidePayment).toHaveBeenLastCalledWith('sp-19', { decision: 'APPROVE' }, expect.any(String));
  });

  it('Radd needs a reason', async () => {
    vi.mocked(api.decidePayment).mockResolvedValue(REJECTED);
    open('/supplier-payments', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Radd: SP-000019' }));
    const dialog = within(screen.getByRole('dialog', { name: 'SP-000019: radd karein?' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Radd karein' }));
    expect(dialog.getByText('Wajah likhein.')).toBeInTheDocument();
    expect(api.decidePayment).not.toHaveBeenCalled();
    await userEvent.type(dialog.getByLabelText(/Wajah/), 'Do dafa');
    await userEvent.click(dialog.getByRole('button', { name: 'Radd karein' }));
    await waitFor(() => expect(api.decidePayment).toHaveBeenCalledWith('sp-19', { decision: 'REJECT', reason: 'Do dafa' }, expect.any(String)));
  });

  it('a waiting reversal is decided on the reversal, not on the payment', async () => {
    const waiting = { ...COUNTED, state: 'REVERSAL_WAITING' as const, reversal: { id: 'rev-1', reason: 'Ghalat supplier', by: 'Bilal Khan', at: '2026-12-20T09:00:00Z', reversed_at: null }, allowed: { ...COUNTED.allowed, reverse: false, decide_reversal: true } };
    vi.mocked(api.listPayments).mockResolvedValue({ rows: [waiting], nextCursor: null, summary: SUMMARY });
    vi.mocked(api.decideReversal).mockResolvedValue({ ...waiting, state: 'REVERSED' });
    open('/supplier-payments', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'OK karein: SP-000015' }));
    await waitFor(() => expect(api.decideReversal).toHaveBeenCalledWith('sp-15', 'rev-1', { decision: 'APPROVE' }, expect.any(String)));
    expect(api.decidePayment).not.toHaveBeenCalled();
  });

  it('Clear asks first (a receiving cheque has no way back) and goes to the right record; Bounce needs a reason', async () => {
    vi.mocked(api.recordCheque).mockResolvedValue(RECEIVING_CHEQUE);
    open('/supplier-payments', 'ACCOUNTANT');
    await userEvent.click(await screen.findByRole('button', { name: 'Clear ho gaya: GR-000139' }));
    const confirm = within(screen.getByRole('dialog', { name: 'GR-000139: cheque clear ho gaya?' }));
    expect(confirm.getByText(/is ki ulti entry nahi hoti/)).toBeInTheDocument();
    expect(api.recordCheque).not.toHaveBeenCalled();
    await userEvent.click(confirm.getByRole('button', { name: 'Haan, clear ho gaya' }));
    await waitFor(() => expect(api.recordCheque).toHaveBeenCalledWith(RECEIVING_CHEQUE, { outcome: 'CLEARED', part_id: 'part-bill-139' }, expect.any(String)));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Bounce: SP-000018' }));
    const bounce = within(screen.getByRole('dialog', { name: 'SP-000018: cheque bounce?' }));
    await userEvent.click(bounce.getByRole('button', { name: 'Bounce likhein' }));
    expect(bounce.getByText('Wajah likhein.')).toBeInTheDocument();
    await userEvent.type(bounce.getByLabelText(/Wajah/), 'Paise nahi thay');
    await userEvent.click(bounce.getByRole('button', { name: 'Bounce likhein' }));
    await waitFor(() => expect(api.recordCheque).toHaveBeenLastCalledWith(CHEQUE, { outcome: 'BOUNCED', reason: 'Paise nahi thay', part_id: 'part-sp-18' }, expect.any(String)));
  });

  it('Ulti entry: a reason, then to the Owner or his password on the spot', async () => {
    vi.mocked(api.createReversal).mockResolvedValue({ ...COUNTED, state: 'REVERSED' });
    open('/supplier-payments', 'ACCOUNTANT');
    await userEvent.click(await screen.findByRole('button', { name: 'Ulti entry: SP-000015' }));
    const dialog = within(screen.getByRole('dialog', { name: 'SP-000015: ulti entry' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Owner yahin password se OK kare' }));
    expect(dialog.getByText('Wajah likhein.')).toBeInTheDocument();
    await userEvent.type(dialog.getByLabelText(/Wajah/), 'Ghalat supplier');
    await userEvent.click(dialog.getByRole('button', { name: 'Owner yahin password se OK kare' }));
    const popup = within(await screen.findByRole('dialog', { name: 'Owner ki OK' }));
    await userEvent.type(popup.getByLabelText('Owner user name'), 'owner');
    await userEvent.type(popup.getByLabelText('Owner password'), 'test-only{Enter}');
    await waitFor(() => expect(api.createReversal).toHaveBeenCalledWith('sp-15', { reason: 'Ghalat supplier', approver: { username: 'owner', password: 'test-only' } }, expect.any(String)));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('the waiting tiles open their entries of every date; the month cannot hide them (review a)', async () => {
    open('/supplier-payments', 'OWNER');
    await screen.findByTestId('payment-SP-000019');
    await userEvent.click(screen.getByRole('button', { name: 'Aap ki OK ka intezar: dikhayein' }));
    await waitFor(() => expect(api.listPayments).toHaveBeenLastCalledWith({ state: 'OPEN' }, { limit: 50, summary: true }));
    expect(screen.getByRole('combobox', { name: 'Tareekh' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Cheque clear hona baqi: dikhayein' }));
    await waitFor(() => expect(api.listPayments).toHaveBeenLastCalledWith({ state: 'CHEQUE_TO_CLEAR' }, { limit: 50, summary: true }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Halat' }), 'COUNTED');
    await waitFor(() => expect(api.listPayments).toHaveBeenLastCalledWith({ state: 'COUNTED', date_from: month }, { limit: 50, summary: true }));
  });

  it('a waiting state opens all dates; search, method and ?supplier= go to the server', async () => {
    open('/supplier-payments?supplier=sup-karachi', 'ACCOUNTANT');
    await screen.findByTestId('payment-SP-000019');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Halat' }), 'WAITING_APPROVAL');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Tareeqa' }), 'CHEQUE');
    await userEvent.type(screen.getByRole('searchbox', { name: 'Talash' }), '0034');
    expect(screen.getByRole('combobox', { name: 'Tareekh' })).toHaveValue('all');
    await waitFor(() =>
      expect(api.listPayments).toHaveBeenLastCalledWith({ search: '0034', supplier_id: 'sup-karachi', state: 'WAITING_APPROVAL', method: 'CHEQUE' }, { limit: 50, summary: true }),
    );
  });

  it('Cashier: only his own list, without tiles, CSV, print or a summary', async () => {
    vi.mocked(api.listPayments).mockResolvedValue({ rows: [payment()], nextCursor: null, summary: null });
    open('/supplier-payments', 'CASHIER');
    expect(await screen.findByTestId('payment-SP-000019')).toBeInTheDocument();
    expect(screen.getByText('Aap ki likhi hui supplier payments aur un ki halat.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Supplier payments ka khulasa')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /CSV|Print/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /OK karein|Radd|Ulti|Clear/ })).not.toBeInTheDocument();
    expect(api.listPayments).toHaveBeenCalledWith({ date_from: month }, { limit: 50, summary: false });
  });

  it('?open= shows the payment with its steps (the notification link); one that is gone says so', async () => {
    vi.mocked(api.getPayment).mockResolvedValue({
      ...COUNTED,
      decision: { outcome: 'APPROVED', reason: null, by: 'Imran Ahmed', at: '2026-12-15T10:00:00Z', via_password: true },
      rejected_reversals: [{ reason: 'Shak tha', by: 'Bilal Khan', at: '2026-12-16T10:00:00Z', decision_reason: 'Sahi hai', decided_by: 'Imran Ahmed', decided_at: '2026-12-16T11:00:00Z' }],
    });
    const view = open('/supplier-payments?open=sp-15', 'OWNER');
    const dialog = within(await screen.findByRole('dialog', { name: 'SP-000015 · 20 Dec 2026' }));
    const steps = dialog.getByRole('list', { name: 'Ab tak kya hua' });
    expect(steps).toHaveTextContent('OK: Imran Ahmed · 15 Dec 2026, 15:00 · password se');
    expect(steps).toHaveTextContent('Ulti entry radd: Bilal Khan ne mangi (Shak tha)');
    await userEvent.click(dialog.getByRole('button', { name: 'Wapas' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    view.unmount();
    vi.mocked(api.getPayment).mockRejectedValue(refuse(404, 'SUPPLIER_PAYMENT_NOT_FOUND'));
    open('/supplier-payments?open=sp-x', 'CASHIER');
    expect(await screen.findByText(/Yeh payment nahi mili/)).toBeInTheDocument();
  });

  it('in parts: the list says how much counts, the payment shows each part, and each cheque has its own buttons (10.4a)', async () => {
    const two = payment({
      ...IN_PARTS, id: 'sp-62', number: 'SP-000062',
      parts: [part({ id: 'c-1', method: 'CHEQUE', cash_from: null, reference: 'CHQ 1', state: 'CHEQUE_TO_CLEAR' }), part({ id: 'c-2', part_no: 2, method: 'CHEQUE', cash_from: null, reference: 'CHQ 2', state: 'CHEQUE_TO_CLEAR' })],
    });
    const bounced = payment({ ...IN_PARTS, id: 'sp-63', number: 'SP-000063', state: 'COUNTED', to_clear_amount: '0.00', allowed: COUNTED.allowed, parts: IN_PARTS.parts.map(entry => (entry.id === 'p-3' ? { ...entry, state: 'BOUNCED', cheque: { outcome: 'BOUNCED', reason: 'Paise nahi thay', by: 'Hina Malik', at: '2026-12-21T09:00:00Z' } } : entry)) });
    vi.mocked(api.listPayments).mockResolvedValue({ rows: [IN_PARTS, two, bounced, OLD], nextCursor: null, summary: SUMMARY });
    vi.mocked(api.getPayment).mockResolvedValue(IN_PARTS);
    vi.mocked(api.recordCheque).mockResolvedValue(IN_PARTS);
    vi.mocked(api.createReversal).mockResolvedValue(bounced);
    open('/supplier-payments', 'ACCOUNTANT');
    const row = await screen.findByTestId('payment-SP-000061');
    expect(row).toHaveTextContent('3 hisse: Bank Alif, Galla, ChequeTRX 55210 · CHQ 00451210,000');
    expect(row).toHaveTextContent('Cheque clear hona baqi7,500 lag gaye, 2,500 baqi');
    expect(screen.getByTestId('payment-SP-000063')).toHaveTextContent('7,500 lag gaye, 2,500 bounce');
    expect(screen.getByTestId('payment-SP-000031')).toHaveTextContent('Cash (jagah nahi likhi)');
    await userEvent.click(screen.getByRole('button', { name: 'Clear ho gaya: SP-000062, cheque CHQ 2' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Haan, clear ho gaya' }));
    await waitFor(() => expect(api.recordCheque).toHaveBeenLastCalledWith(two, { outcome: 'CLEARED', part_id: 'c-2' }, expect.any(String)));

    // A reversal takes back what counted, not the bounced cheque.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Ulti entry: SP-000063' }));
    expect(screen.getByRole('dialog', { name: 'SP-000063: ulti entry' })).toHaveTextContent('Poori payment wapas hoti hai, jitni lagi thi: Rs 7,500 (7,500 lag gaye, 2,500 bounce).');
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Wapas' }));

    await userEvent.click(within(row).getByRole('button', { name: 'SP-000061' }));
    const dialog = within(await screen.findByRole('dialog', { name: /SP-000061/ }));
    const parts = await dialog.findByRole('table', { name: 'Hisse' });
    expect(parts).toHaveTextContent(shortDays('1Bank transferBank AlifTRX 552106,000Lag gaya, 20 Dec 20262CashGalla1,500Lag gaya, 20 Dec 20263ChequeBank AlifCHQ 0045122,500Clear hona baqi'));
    expect(parts).toHaveTextContent('Kul10,0007,500 lag gaye, 2,500 baqi');
    await userEvent.click(within(parts).getByRole('button', { name: 'Bounce: SP-000061, cheque CHQ 004512' }));
    const bounce = within(screen.getByRole('dialog', { name: 'SP-000061: cheque bounce?' }));
    expect(bounce.getByText(/Rs 2,500 · Cheque, Bank Alif · CHQ 004512/)).toBeInTheDocument();
    expect(bounce.getByText(/baqi hisse apni jagah rehte hain/)).toBeInTheDocument();
  });

  it('on a phone the parts are cards with the same buttons', async () => {
    stubMatchMedia({ wide: false, hover: false });
    vi.mocked(api.getPayment).mockResolvedValue(IN_PARTS);
    open('/supplier-payments?open=sp-61', 'ACCOUNTANT');
    const list = await screen.findByRole('list', { name: 'Hisse' });
    expect(within(list).getAllByRole('listitem')[2]).toHaveTextContent('3. Cheque, Bank Alif2,500CHQ 004512Clear hona baqi');
    expect(within(list).getByRole('button', { name: 'Clear ho gaya: SP-000061, cheque CHQ 004512' })).toBeInTheDocument();
  });

  it('is closed without either code', () => {
    open('/supplier-payments', 'STORE_KEEPER');
    expect(screen.getByText("You don't have access to Supplier payments")).toBeInTheDocument();
    expect(api.listPayments).not.toHaveBeenCalled();
  });
});

describe('A short day', () => {
  it('leaves the year out for a date of this year only, by the Karachi calendar', () => {
    pinToday('2027-06-15');
    expect(shortDay('2027-02-05')).toBe('05 Feb');
    expect(shortDay('2027-02-05T06:00:00.000Z')).toBe('05 Feb');
    expect(shortDay('2026-12-31')).toBe('31 Dec 2026');
    expect(shortDay('2028-01-01')).toBe('01 Jan 2028');
    expect(shortDay('2026-12-20T09:00:00.000Z')).toBe('20 Dec 2026');
    // 00:30 on 1 January 2028 in Karachi is still 31 December 2027 in UTC.
    vi.setSystemTime(new Date('2027-12-31T19:30:00.000Z'));
    expect(shortDay('2028-01-01')).toBe('01 Jan');
    expect(shortDay('2027-12-31')).toBe('31 Dec 2027');
  });
});
