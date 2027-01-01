import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../lib/api-client';
import type { PermissionCode, Role } from '../../../lib/auth-types';
import { karachiToday } from '../../../lib/format';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { renderWithAuth } from '../../../test/auth';
import { shortDays } from '../../../test/dates';
import { stubMatchMedia } from '../../../test/media';
import * as api from '../api';
import { ChartPage, EntriesPage, LedgerPage, TrialBalancePage, YearsPage } from '..';
import { ACCOUNTS_ERROR_CODES, describeAccountsError, NOT_SET_UP_TITLE } from '../messages';
import { ACCOUNTS, BANK, CLOSE_PREVIEW, DRAWINGS, ENTRIES, LEDGER, NOT_SAVED, OFFICE, POSTED, POWER, PREVIEW, TRIAL, WAITING, YEAR, YEARS, detail, entry } from './fixtures';

/* Mahir 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 7, 9, 11; pictures docs/design/mahir-10). */
vi.mock('../api');

const today = karachiToday();
const monthStart = `${today.slice(0, 7)}-01`;
const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, `${code} text`, undefined, { error: code, ...details });
const key = expect.stringMatching(IDEMPOTENCY_KEY_PATTERN);
/** Only writes entries: the Manager of PKQ-192 Q-16 a. */
const WRITER: PermissionCode[] = ['accounts.entry.record'];

function open(route: string, role: Role, permissions?: PermissionCode[]) {
  return renderWithAuth(
    <Routes>
      <Route path="/accounts/entries" element={<EntriesPage />} />
      <Route path="/accounts/ledger" element={<LedgerPage />} />
      <Route path="/accounts/trial-balance" element={<TrialBalancePage />} />
      <Route path="/accounts/chart" element={<ChartPage />} />
      <Route path="/accounts/years" element={<YearsPage />} />
    </Routes>,
    { route, role, ...(permissions ? { permissions } : {}) },
  );
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(api.listAccounts).mockResolvedValue(ACCOUNTS);
  vi.mocked(api.listEntries).mockResolvedValue({ rows: ENTRIES, nextCursor: null });
  vi.mocked(api.getEntry).mockImplementation(async id => detail(ENTRIES.find(row => row.id === id) ?? WAITING));
  vi.mocked(api.getLedger).mockResolvedValue(LEDGER);
  vi.mocked(api.getTrialBalance).mockResolvedValue(TRIAL);
  vi.mocked(api.getYears).mockResolvedValue(YEARS);
  vi.mocked(api.getOpeningBalances).mockResolvedValue(NOT_SAVED);
  vi.mocked(api.getOpeningPreview).mockResolvedValue(PREVIEW);
});

afterEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe('Manual entries: the list', () => {
  it('shows every entry with its state to the Owner, who approves at once', async () => {
    vi.mocked(api.decideEntry).mockResolvedValue(detail(entry({ state: 'POSTED' })));
    open('/accounts/entries', 'OWNER');
    const table = await screen.findByRole('table', { name: 'Pichli entries' });
    for (const name of ['Number', 'Tareekh', 'Qisam', 'Tafseel', 'Raqam', 'Halat']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    const waiting = screen.getByTestId('entry-JV-000033');
    expect(waiting).toHaveTextContent('KharchaOven ki repairBilal Khan18,000Owner ki OK ka intezar');
    expect(screen.getByTestId('entry-JV-000030')).toHaveTextContent('Cash se bank / bank se cashOffice cash se HBLDS 4411 · Imran Ahmed800,000Hisaab mein lag gayi');
    expect(screen.getByTestId('entry-JV-000024')).toHaveTextContent('RaddBill do dafa likha gaya');
    expect(screen.getByTestId('entry-JV-000019')).toHaveTextContent('Ulti ho gayiUlti entry: JV-000020');
    // The server's `allowed` decides the buttons.
    expect(within(screen.getByTestId('entry-JV-000030')).queryByRole('button', { name: /OK karein/ })).not.toBeInTheDocument();
    expect(within(screen.getByTestId('entry-JV-000030')).getByRole('button', { name: 'Ulti entry: JV-000030' })).toBeInTheDocument();
    expect(api.listEntries).toHaveBeenCalledWith({}, { limit: 50 });

    await userEvent.click(within(waiting).getByRole('button', { name: 'OK karein: JV-000033' }));
    await waitFor(() => expect(api.decideEntry).toHaveBeenCalledWith('e-33', { decision: 'APPROVE' }, key));
    expect(await screen.findByText('JV-000033: Hisaab mein lag gayi')).toBeInTheDocument();
    await waitFor(() => expect(api.listEntries).toHaveBeenCalledTimes(2));
  });

  it('rejects with a reason and asks for a reversal with a reason', async () => {
    vi.mocked(api.decideEntry).mockResolvedValue(detail(entry({ state: 'REJECTED' })));
    vi.mocked(api.reverseEntry).mockResolvedValue(detail(entry({ id: 'e-34', number: 'JV-000034', kind: 'REVERSAL', state: 'POSTED', reverses: { id: 'e-30', number: 'JV-000030' } })));
    open('/accounts/entries', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Radd: JV-000033' }));
    let dialog = screen.getByRole('dialog', { name: 'JV-000033: radd karein?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Radd karein' }));
    expect(within(dialog).getByText('Wajah likhein.')).toBeInTheDocument();
    expect(api.decideEntry).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText(/Wajah/), 'Ghalat khata');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Radd karein' }));
    await waitFor(() => expect(api.decideEntry).toHaveBeenCalledWith('e-33', { decision: 'REJECT', reason: 'Ghalat khata' }, key));

    await userEvent.click(screen.getByRole('button', { name: 'Ulti entry: JV-000030' }));
    dialog = screen.getByRole('dialog', { name: 'JV-000030: ulti entry' });
    expect(dialog).toHaveTextContent('Ulti entry foran hisaab mein lag jayegi. Us ki tareekh aaj ki hoti hai; jab tak purane baqaye save nahi hue, isi entry ki tareekh.');
    await userEvent.type(within(dialog).getByLabelText(/Wajah/), 'Raqam ghalat thi');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ulti entry karein' }));
    await waitFor(() => expect(api.reverseEntry).toHaveBeenCalledWith('e-30', 'Raqam ghalat thi', key));
    expect(await screen.findByText('JV-000034: Hisaab mein lag gayi')).toBeInTheDocument();
  });

  it('a reversal by someone who is not the Owner goes to him; "already done" reads the list again', async () => {
    vi.mocked(api.reverseEntry).mockRejectedValue(refuse(409, 'REVERSAL_EXISTS'));
    open('/accounts/entries', 'ACCOUNTANT');
    await userEvent.click(await screen.findByRole('button', { name: 'Ulti entry: JV-000030' }));
    const dialog = screen.getByRole('dialog', { name: 'JV-000030: ulti entry' });
    expect(dialog).toHaveTextContent('Owner ki OK ke baad ulti entry hisaab mein lagegi.');
    await userEvent.type(within(dialog).getByLabelText(/Wajah/), 'Do dafa likhi');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Owner ko bhejein' }));
    expect(await screen.findByText('Pehle hi ho chuka')).toBeInTheDocument();
    expect(screen.getByText('Is entry ki ulti entry pehle se hai. (409 · REVERSAL_EXISTS)')).toBeInTheDocument();
    await waitFor(() => expect(api.listEntries).toHaveBeenCalledTimes(2));
  });

  it('says why the opening entry and an entry of a locked month cannot be reversed', async () => {
    vi.mocked(api.reverseEntry).mockRejectedValueOnce(refuse(409, 'MONTH_LOCKED')).mockRejectedValueOnce(refuse(409, 'ENTRY_IS_OPENING'));
    open('/accounts/entries', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Ulti entry: JV-000030' }));
    const dialog = screen.getByRole('dialog', { name: 'JV-000030: ulti entry' });
    await userEvent.type(within(dialog).getByLabelText(/Wajah/), 'Test entry');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ulti entry karein' }));
    expect(await within(dialog).findByText(/usi entry ki tareekh mein lagti hai.*Pehle Owner "Years & months" mein woh mahina dobara khole\. \(409 · MONTH_LOCKED\)/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Ulti entry karein' }));
    expect(await within(dialog).findByText(/Purane baqaye ki ulti entry nahi hoti.*\(409 · ENTRY_IS_OPENING\)/)).toBeInTheDocument();
  });

  it('opens one entry with its lines, its decision and its photos', async () => {
    vi.mocked(api.getEntry).mockResolvedValue(
      detail(POSTED, {
        decision: { outcome: 'APPROVED', reason: null, by: 'Imran Ahmed', at: '2027-01-31T10:00:00.000Z' },
        files: [{ id: 'f-1', media_type: 'application/pdf', size_bytes: 2048, created_at: '2027-01-31T10:01:00.000Z', uploaded_by_name: null }],
      }),
    );
    open('/accounts/entries?open=e-30', 'OWNER');
    const dialog = await screen.findByRole('dialog', { name: /JV-000030/ });
    expect(await within(dialog).findByText('Rs 800,000')).toBeInTheDocument();
    const lines = within(dialog).getByRole('table', { name: 'Entry ki lines' });
    expect(lines).toHaveTextContent('6030 · BijliDecember800,000');
    expect(lines).toHaveTextContent('1110 · HBL800,000');
    expect(within(lines).getByRole('link', { name: '1110 · HBL' })).toHaveAttribute('href', '/accounts/ledger?account=acc-1110');
    expect(within(dialog).getByRole('list', { name: 'Ab tak kya hua' })).toHaveTextContent('OK: Imran Ahmed');
    expect(within(dialog).getByRole('button', { name: 'Download JV-000030-1 (PDF)' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Ulti entry: JV-000030' })).toBeInTheDocument();
    expect(api.getEntry).toHaveBeenCalledWith('e-30');
  });

  it('filters by state, shows the empty and error states, and reads again on focus', async () => {
    open('/accounts/entries', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Pichli entries' });
    vi.mocked(api.listEntries).mockResolvedValue({ rows: [], nextCursor: null });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Halat' }), 'WAITING');
    await waitFor(() => expect(api.listEntries).toHaveBeenLastCalledWith({ state: 'WAITING' }, { limit: 50 }));
    expect(await screen.findByText('Is halat ki koi entry nahi.')).toBeInTheDocument();
    vi.mocked(api.listEntries).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    fireEvent.focus(window);
    expect(await screen.findByText('Entries nahi khul sakin')).toBeInTheDocument();
  });

  it('gives CSV and print only with accounts.ledger.view, and says why a CSV could not be made', async () => {
    vi.mocked(api.downloadEntriesCsv).mockRejectedValue(refuse(400, 'REPORT_TOO_LARGE'));
    const { unmount } = open('/accounts/entries', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Pichli entries' });
    await userEvent.click(screen.getByRole('button', { name: 'CSV (Excel)' }));
    expect(await screen.findByText(/5000 se zyada lines/)).toBeInTheDocument();
    expect(api.downloadEntriesCsv).toHaveBeenCalledWith({});
    unmount();
    open('/accounts/entries', 'MANAGER', WRITER);
    expect(await screen.findByRole('heading', { name: 'Aap ki likhi hui entries' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSV (Excel)' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Print / PDF' })).not.toBeInTheDocument();
  });

  it('is closed without an accounts code, and shows no form with accounts.ledger.view alone', async () => {
    const { unmount } = open('/accounts/entries', 'CASHIER');
    expect(screen.getByText("You don't have access to Manual entries")).toBeInTheDocument();
    expect(api.listEntries).not.toHaveBeenCalled();
    unmount();
    open('/accounts/entries', 'STORE_KEEPER', ['accounts.ledger.view']);
    expect(await screen.findByRole('table', { name: 'Pichli entries' })).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Entry' })).not.toBeInTheDocument();
  });
});

describe('Manual entries: the form', () => {
  const saved = detail(entry({ id: 'e-40', number: 'JV-000040', narration: 'December ka bijli ka bill', amount: '310000.00' }));

  it('Kharcha: offers the right accounts, shows what will be written and sends a two-line entry to the Owner', async () => {
    vi.mocked(api.createEntry).mockResolvedValue(saved);
    vi.mocked(api.uploadEntryFile).mockResolvedValue({ id: 'f-9', media_type: 'application/pdf', size_bytes: 8, created_at: '2027-01-04T05:00:00.000Z', uploaded_by_name: 'Bilal Khan' });
    open('/accounts/entries', 'MANAGER', WRITER);
    const form = await screen.findByRole('form', { name: 'Entry' });
    expect(within(screen.getByRole('group', { name: 'Entry ki qisam' })).getAllByRole('button').map(button => button.textContent)).toEqual([
      'Kharcha', 'Paisa aaya', 'Cash se bank / bank se cash', 'Owner ne nikala', 'Journal',
    ]);
    expect(screen.getByRole('button', { name: 'Kharcha' })).toHaveAttribute('aria-pressed', 'true');
    // Only active accounts written by hand: expenses on one side, what we have on the other.
    const what = within(form).getByLabelText('Kis cheez ka kharcha');
    expect(within(what).getAllByRole('option').map(option => option.textContent)).toEqual(['Khata chunein', '6030 · Bijli']);
    const from = within(form).getByLabelText('Paisa kahan se gaya');
    expect(within(from).getAllByRole('option').map(option => option.textContent)).toEqual(['Khata chunein', '1020 · Office cash', '1110 · HBL']);

    fireEvent.change(within(form).getByLabelText('Tareekh'), { target: { value: '2027-01-04' } });
    await userEvent.selectOptions(what, POWER.id);
    await userEvent.selectOptions(from, BANK.id);
    await userEvent.type(within(form).getByLabelText('Raqam (Rs)'), '310,000');
    await userEvent.type(within(form).getByLabelText('Tafseel'), 'December ka bijli ka bill');
    await userEvent.type(within(form).getByLabelText('Reference / cheque no.'), 'TRX 55210');
    await userEvent.upload(within(form).getByLabelText('Choose bill files'), new File(['%PDF-1.4'], 'bill.pdf', { type: 'application/pdf' }));
    expect(screen.getByTestId('entry-summary')).toHaveTextContent('Bijli +310,000 · HBL −310,000');

    await userEvent.click(within(form).getByRole('button', { name: 'Save, Owner ko bhejein' }));
    await waitFor(() =>
      expect(api.createEntry).toHaveBeenCalledWith(
        {
          kind: 'EXPENSE',
          entry_date: '2027-01-04',
          narration: 'December ka bijli ka bill',
          reference: 'TRX 55210',
          lines: [
            { account_id: POWER.id, debit: '310000.00' },
            { account_id: BANK.id, credit: '310000.00' },
          ],
        },
        key,
      ),
    );
    await waitFor(() => expect(api.uploadEntryFile).toHaveBeenCalledWith('e-40', expect.any(Blob), 'application/pdf', key));
    expect(await screen.findByText('JV-000040: Owner ki OK ka intezar')).toBeInTheDocument();
    // The form is clean again and the list was read again.
    expect(within(form).getByLabelText('Tafseel')).toHaveValue('');
    await waitFor(() => expect(api.listEntries).toHaveBeenCalledTimes(2));
  });

  it('refuses an empty form and the same account twice, before any request', async () => {
    open('/accounts/entries', 'OWNER');
    const form = await screen.findByRole('form', { name: 'Entry' });
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    expect(within(form).getAllByText('Khata chunein.')).toHaveLength(2);
    expect(within(form).getByText('Raqam likhein, maslan 40000 ya 99.50.')).toBeInTheDocument();
    expect(within(form).getByText('Tafseel likhein.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Cash se bank / bank se cash' }));
    await userEvent.selectOptions(within(form).getByLabelText('Kahan se'), OFFICE.id);
    await userEvent.selectOptions(within(form).getByLabelText('Kahan'), OFFICE.id);
    await userEvent.type(within(form).getByLabelText('Raqam (Rs)'), '500');
    await userEvent.type(within(form).getByLabelText('Tafseel'), 'Jama');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    expect(within(form).getByText('Dono khate alag hone chahiye.')).toBeInTheDocument();
    expect(api.createEntry).not.toHaveBeenCalled();
  });

  it('Cash se bank and Owner ne nikala put each account on its side', async () => {
    vi.mocked(api.createEntry).mockResolvedValue(detail(entry({ state: 'POSTED' })));
    open('/accounts/entries', 'OWNER');
    const form = await screen.findByRole('form', { name: 'Entry' });
    await userEvent.click(screen.getByRole('button', { name: 'Cash se bank / bank se cash' }));
    await userEvent.selectOptions(within(form).getByLabelText('Kahan se'), OFFICE.id);
    await userEvent.selectOptions(within(form).getByLabelText('Kahan'), BANK.id);
    await userEvent.type(within(form).getByLabelText('Raqam (Rs)'), '800000');
    await userEvent.type(within(form).getByLabelText('Tafseel'), 'Office cash se HBL');
    expect(screen.getByTestId('entry-summary')).toHaveTextContent('HBL +800,000 · Office cash −800,000');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createEntry).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createEntry).mock.calls[0]![0]).toMatchObject({
      kind: 'TRANSFER',
      entry_date: today,
      lines: [
        { account_id: BANK.id, debit: '800000.00' },
        { account_id: OFFICE.id, credit: '800000.00' },
      ],
    });

    await userEvent.click(screen.getByRole('button', { name: 'Owner ne nikala' }));
    // The account is the one the software knows by its key, whatever its code or name.
    expect(within(form).getByLabelText('Khata')).toHaveValue('3020 · Owner ne ghar ke liye nikala');
    await userEvent.selectOptions(within(form).getByLabelText('Paisa kahan se gaya'), OFFICE.id);
    await userEvent.type(within(form).getByLabelText('Raqam (Rs)'), '250000');
    await userEvent.type(within(form).getByLabelText('Tafseel'), 'Ghar ke liye');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createEntry).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.createEntry).mock.calls[1]![0]).toMatchObject({
      kind: 'OWNER_DREW',
      lines: [
        { account_id: DRAWINGS.id, debit: '250000.00' },
        { account_id: OFFICE.id, credit: '250000.00' },
      ],
    });
  });

  it('Journal: saves only when both sides are equal', async () => {
    vi.mocked(api.createEntry).mockResolvedValue(detail(entry({ kind: 'JOURNAL', state: 'POSTED' })));
    open('/accounts/entries', 'OWNER');
    const form = await screen.findByRole('form', { name: 'Entry' });
    await userEvent.click(screen.getByRole('button', { name: 'Journal' }));
    expect(screen.getAllByTestId('journal-line')).toHaveLength(2);
    // Every active account written by hand is offered, the software's own are not.
    expect(within(screen.getByLabelText('Line 1: khata')).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Khata chunein', '1020 · Office cash', '1110 · HBL', '3010 · Owner ka lagaya hua paisa', '3020 · Owner ne ghar ke liye nikala', '4090 · Doosri aamdani', '6030 · Bijli',
    ]);
    await userEvent.type(within(form).getByLabelText('Tafseel'), 'Bank ki fees aur bijli');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    expect(within(form).getByText('Journal mein kam az kam do lines likhein.')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Line 1: khata'), POWER.id);
    await userEvent.type(screen.getByLabelText('Line 1: Dr'), '1000');
    await userEvent.selectOptions(screen.getByLabelText('Line 2: khata'), BANK.id);
    await userEvent.type(screen.getByLabelText('Line 2: Cr'), '900');
    expect(screen.getByTestId('journal-total')).toHaveTextContent('Kul1,000900Farq 100');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    expect(within(form).getByText('Dono taraf ka total barabar nahi: Dr 1,000, Cr 900.')).toBeInTheDocument();
    expect(api.createEntry).not.toHaveBeenCalled();

    await userEvent.click(within(form).getByRole('button', { name: 'Line barhayein' }));
    await userEvent.selectOptions(screen.getByLabelText('Line 3: khata'), OFFICE.id);
    await userEvent.type(screen.getByLabelText('Line 3: Cr'), '100');
    await userEvent.type(screen.getByLabelText('Line 3: note'), 'baqi cash se');
    expect(screen.getByTestId('journal-total')).toHaveTextContent('Kul1,0001,000Barabar');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createEntry).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.createEntry).mock.calls[0]![0]).toEqual({
      kind: 'JOURNAL',
      entry_date: today,
      narration: 'Bank ki fees aur bijli',
      lines: [
        { account_id: POWER.id, debit: '1000.00' },
        { account_id: BANK.id, credit: '900.00' },
        { account_id: OFFICE.id, credit: '100.00', remark: 'baqi cash se' },
      ],
    });
  });

  it("shows the server's refusal in the form and keeps what was typed", async () => {
    vi.mocked(api.createEntry).mockRejectedValueOnce(refuse(409, 'MONTH_LOCKED')).mockRejectedValueOnce(refuse(400, 'ENTRY_NOT_BALANCED', { reason: 'SIDES_DIFFER' }));
    open('/accounts/entries', 'OWNER');
    const form = await screen.findByRole('form', { name: 'Entry' });
    await userEvent.selectOptions(within(form).getByLabelText('Kis cheez ka kharcha'), POWER.id);
    await userEvent.selectOptions(within(form).getByLabelText('Paisa kahan se gaya'), BANK.id);
    await userEvent.type(within(form).getByLabelText('Raqam (Rs)'), '99.5');
    await userEvent.type(within(form).getByLabelText('Tafseel'), 'Bijli');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    expect(await within(form).findByText('Is tareekh ka mahina band hai, is mein entry nahi ho sakti. (409 · MONTH_LOCKED)')).toBeInTheDocument();
    expect(within(form).getByLabelText('Tafseel')).toHaveValue('Bijli');
    await userEvent.click(within(form).getByRole('button', { name: 'Save karein' }));
    expect(await within(form).findByText(/Dono taraf ka total barabar nahi\. Barabar ho to hi save hota hai\. \(400 · ENTRY_NOT_BALANCED\)/)).toBeInTheDocument();
    // The same form keeps its key for the retry.
    const keys = vi.mocked(api.createEntry).mock.calls.map(call => call[1]);
    expect(keys[0]).toBe(keys[1]);
  });

  it('before the set-up there is no form, only where the Owner starts', async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    vi.mocked(api.listEntries).mockResolvedValue({ rows: [], nextCursor: null });
    const { unmount } = open('/accounts/entries', 'OWNER');
    expect(await screen.findByText(NOT_SET_UP_TITLE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Years & months kholein' })).toHaveAttribute('href', '/accounts/years');
    expect(screen.queryByRole('form', { name: 'Entry' })).not.toBeInTheDocument();
    expect(await screen.findByText('Abhi koi entry nahi.')).toBeInTheDocument();
    unmount();
    open('/accounts/entries', 'MANAGER', WRITER);
    expect(await screen.findByText(NOT_SET_UP_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Years & months kholein' })).not.toBeInTheDocument();
    expect(await screen.findByText('Aap ne abhi koi entry nahi likhi.')).toBeInTheDocument();
  });
});

describe('Ledger', () => {
  it('shows the opening balance, every line with the balance after it and the totals', async () => {
    open('/accounts/ledger?account=acc-1110', 'ACCOUNTANT');
    expect(await screen.findByRole('heading', { name: 'Ledger: HBL' })).toBeInTheDocument();
    expect(api.getLedger).toHaveBeenCalledWith({ account_id: 'acc-1110', date_from: monthStart, date_to: today });
    const table = screen.getByRole('table', { name: 'Ledger' });
    for (const name of ['Tareekh', 'Tafseel', 'Number', 'Aaya', 'Gaya', 'Baqaya']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    expect(screen.getByTestId('ledger-opening')).toHaveTextContent('Shuru ka baqaya620,000');
    const lines = screen.getAllByTestId('ledger-line');
    expect(lines[0]).toHaveTextContent('December ka bijli ka billJV-000003310,000310,000');
    expect(lines[1]).toHaveTextContent('JazzCash se bank mein · slip 12JV-000008250,000560,000');
    expect(within(lines[0]!).getByRole('link', { name: 'JV-000003' })).toHaveAttribute('href', '/accounts/entries?open=e-3');
    // A long narration without a space breaks inside Tafseel and never runs over Number, Aaya, Gaya or Baqaya.
    const [, detailsCell, ...others] = within(lines[0]!).getAllByRole('cell');
    expect(detailsCell).toHaveClass('[overflow-wrap:anywhere]');
    expect(detailsCell).not.toHaveClass('whitespace-nowrap');
    for (const cell of others) expect(cell).toHaveClass('overflow-hidden', 'whitespace-nowrap');
    expect(screen.getByTestId('ledger-total')).toHaveTextContent('Kul250,000310,000560,000');
    // The Naam filter comes with slice 10.3.
    expect(screen.queryByLabelText('Naam')).not.toBeInTheDocument();
  });

  it('starts with the first account, changes account and dates, and refuses a wrong range without asking the server', async () => {
    open('/accounts/ledger', 'OWNER');
    await screen.findByRole('table', { name: 'Ledger' });
    expect(api.getLedger).toHaveBeenLastCalledWith({ account_id: 'acc-1010', date_from: monthStart, date_to: today });
    expect(within(screen.getByRole('combobox', { name: 'Khata' })).getByRole('option', { name: '6080 · Advertising (band)' })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Khata' }), BANK.id);
    await waitFor(() => expect(api.getLedger).toHaveBeenLastCalledWith({ account_id: 'acc-1110', date_from: monthStart, date_to: today }));
    const calls = vi.mocked(api.getLedger).mock.calls.length;
    fireEvent.change(screen.getByLabelText('Kab se'), { target: { value: '2099-01-01' } });
    expect(await screen.findByText('"Kab se" ki tareekh "Kab tak" se pehle honi chahiye.')).toBeInTheDocument();
    expect(api.getLedger).toHaveBeenCalledTimes(calls);
  });

  it('shows the empty, error and not-set-up states', async () => {
    vi.mocked(api.getLedger).mockResolvedValue({ ...LEDGER, lines: [] });
    const first = open('/accounts/ledger', 'OWNER');
    expect(await screen.findByText('In tareekhon mein is khate ki koi line nahi.')).toBeInTheDocument();
    first.unmount();
    vi.mocked(api.getLedger).mockRejectedValue(refuse(400, 'REPORT_TOO_LARGE'));
    const second = open('/accounts/ledger', 'OWNER');
    expect(await screen.findByText('Ledger nahi khul saka')).toBeInTheDocument();
    expect(screen.getByText('5000 se zyada lines aa rahi hain. Tareekh ya filter kam karein. (400 · REPORT_TOO_LARGE)')).toBeInTheDocument();
    second.unmount();
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    open('/accounts/ledger', 'ACCOUNTANT');
    expect(await screen.findByText(NOT_SET_UP_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSV (Excel)' })).not.toBeInTheDocument();
  });

  it('prints what is on screen, downloads the CSV of the filters, and is closed to the Manager', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {
      const root = screen.getByTestId('a4-print-root');
      expect(root).toHaveTextContent('Ledger: 1110 · HBL');
      expect(root).toHaveTextContent('Shuru ka baqaya');
      expect(root).toHaveTextContent('560,000');
    });
    vi.mocked(api.downloadLedgerCsv).mockRejectedValue(refuse(404, 'ACCOUNT_NOT_FOUND'));
    const { unmount } = open('/accounts/ledger?account=acc-1110', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Ledger' });
    await userEvent.click(screen.getByRole('button', { name: 'Print / PDF' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'CSV (Excel)' }));
    expect(await screen.findByText('Yeh khata is branch mein nahi mila. (404 · ACCOUNT_NOT_FOUND)')).toBeInTheDocument();
    expect(api.downloadLedgerCsv).toHaveBeenCalledWith({ account_id: 'acc-1110', date_from: monthStart, date_to: today });
    unmount();
    vi.mocked(api.getLedger).mockClear();
    open('/accounts/ledger', 'MANAGER');
    expect(screen.getByText("You don't have access to Ledger")).toBeInTheDocument();
    expect(api.getLedger).not.toHaveBeenCalled();
  });
});

describe('Trial balance', () => {
  it('shows each account, the totals and that both sides are equal', async () => {
    open('/accounts/trial-balance', 'ACCOUNTANT');
    const table = await screen.findByRole('table', { name: 'Trial balance' });
    expect(api.getTrialBalance).toHaveBeenCalledWith({ date_from: monthStart, date_to: today, hide_empty: true });
    for (const name of ['Khata', 'Shuru Dr', 'Shuru Cr', 'Aakhir Dr', 'Aakhir Cr']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    // Zero is left empty, as the picture.
    expect(screen.getByTestId('trial-1110')).toHaveTextContent('1110 · HBL620,000250,000310,000560,000');
    expect(screen.getByTestId('trial-3010')).toHaveTextContent('3010 · Owner ka lagaya hua paisa620,000620,000');
    expect(screen.getByTestId('trial-total')).toHaveTextContent('Kul620,000620,000560,000560,000620,000620,000');
    expect(screen.getByTestId('trial-summary')).toHaveTextContent(/dono taraf barabarFarq 0$/);
    expect(within(screen.getByTestId('trial-1110')).getByRole('link', { name: '1110 · HBL' })).toHaveAttribute('href', `/accounts/ledger?account=acc-1110&from=${monthStart}&to=${today}`);
  });

  it("names the middle columns after a whole month, sends the filters and shows the server's difference", async () => {
    open('/accounts/trial-balance', 'OWNER');
    const table = await screen.findByRole('table', { name: 'Trial balance' });
    vi.mocked(api.getTrialBalance).mockResolvedValue({ ...TRIAL, difference: '-150.00' });
    // "Kab tak" first: the range is never wrong on the way.
    fireEvent.change(screen.getByLabelText('Kab tak'), { target: { value: '2027-01-31' } });
    fireEvent.change(screen.getByLabelText('Kab se'), { target: { value: '2027-01-01' } });
    await userEvent.selectOptions(screen.getByLabelText('Khali khate'), 'Dikhayein');
    await waitFor(() => expect(api.getTrialBalance).toHaveBeenLastCalledWith({ date_from: '2027-01-01', date_to: '2027-01-31', hide_empty: false }));
    expect(await screen.findByRole('columnheader', { name: 'January Dr' })).toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: 'Muddat Dr' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('trial-summary')).toHaveTextContent('January 2027 · dono taraf barabar nahiFarq −150'));
  });

  it('shows the empty and error states and is closed to the Manager', async () => {
    vi.mocked(api.getTrialBalance).mockResolvedValue({ ...TRIAL, rows: [] });
    const first = open('/accounts/trial-balance', 'OWNER');
    expect(await screen.findByText(/In tareekhon tak kisi khate mein koi raqam nahi/)).toBeInTheDocument();
    vi.mocked(api.getTrialBalance).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    fireEvent.focus(window);
    expect(await screen.findByText('Trial balance nahi khul saka')).toBeInTheDocument();
    first.unmount();
    vi.mocked(api.getTrialBalance).mockClear();
    open('/accounts/trial-balance', 'MANAGER');
    expect(screen.getByText("You don't have access to Trial balance")).toBeInTheDocument();
    expect(api.getTrialBalance).not.toHaveBeenCalled();
  });
});

describe('Chart of accounts', () => {
  it('shows the six groups with who writes each account; the Accountant cannot change the chart', async () => {
    open('/accounts/chart', 'ACCOUNTANT');
    const assets = await screen.findByRole('table', { name: '1 · Hamare paas kya hai (assets)' });
    for (const heading of ['2 · Humein kya dena hai (liabilities)', '3 · Owner', '4 · Aamdani (income)', '5 · Khane ki laagat (food cost)', '6 · Kharche (expenses)']) {
      expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    }
    for (const name of ['Code', 'Khata', 'Kaun likhta hai']) expect(within(assets).getByRole('columnheader', { name })).toBeInTheDocument();
    expect(within(assets).getByRole('row', { name: /Counter ka galla/ })).toHaveTextContent('1010Counter ka gallaCashKhud');
    expect(within(assets).getByRole('row', { name: /HBL/ })).toHaveTextContent('1110HBLBankHath se');
    expect(screen.getByRole('row', { name: /Advertising/ })).toHaveTextContent('6080AdvertisingBandHath se');
    expect(screen.queryByRole('button', { name: 'Naya khata' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Badlein/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CSV (Excel)' })).toBeInTheDocument();
  });

  it('adds an account, with the refusal of a taken code on its field', async () => {
    vi.mocked(api.createAccount).mockRejectedValueOnce(refuse(409, 'ACCOUNT_CODE_EXISTS')).mockResolvedValue({ ...POWER, id: 'acc-6035', code: '6035', name: 'Generator ka diesel' });
    open('/accounts/chart', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Naya khata' }));
    const dialog = screen.getByRole('dialog', { name: 'Naya khata' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(within(dialog).getByText('Khate ka naam likhein.')).toBeInTheDocument();
    expect(within(dialog).getByText('Group chunein.')).toBeInTheDocument();
    expect(api.createAccount).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText('Code'), '6030');
    await userEvent.type(within(dialog).getByLabelText('Khate ka naam'), 'Generator ka diesel');
    await userEvent.selectOptions(within(dialog).getByLabelText('Group'), 'EXPENSE');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(await within(dialog).findByText('Yeh code pehle se kisi aur khate ka hai. (409 · ACCOUNT_CODE_EXISTS)')).toBeInTheDocument();
    await userEvent.clear(within(dialog).getByLabelText('Code'));
    await userEvent.type(within(dialog).getByLabelText('Code'), '6035');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createAccount).toHaveBeenLastCalledWith({ code: '6035', name: 'Generator ka diesel', account_group: 'EXPENSE' }, key));
    expect(await screen.findByText('Naya khata ban gaya')).toBeInTheDocument();
    await waitFor(() => expect(api.listAccounts).toHaveBeenCalledTimes(2));
  });

  it("changes only what was changed; a software account keeps its group and stays on", async () => {
    vi.mocked(api.updateAccount).mockResolvedValue({ ...BANK, name: 'HBL Saddar', active: false });
    open('/accounts/chart', 'STORE_KEEPER', ['accounts.chart.manage']);
    await userEvent.click(await screen.findByRole('button', { name: 'Badlein: HBL' }));
    let dialog = screen.getByRole('dialog', { name: 'Khata badlein: 1110' });
    await userEvent.clear(within(dialog).getByLabelText('Khate ka naam'));
    await userEvent.type(within(dialog).getByLabelText('Khate ka naam'), 'HBL Saddar');
    await userEvent.selectOptions(within(dialog).getByLabelText('Halat'), 'Band');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalledWith('acc-1110', { name: 'HBL Saddar', active: false }));
    expect(await screen.findByText('Khata badal gaya')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Badlein: Counter ka galla' }));
    dialog = screen.getByRole('dialog', { name: 'Khata badlein: 1010' });
    expect(within(dialog).getByLabelText('Group')).toBeDisabled();
    expect(within(dialog).getByLabelText('Halat')).toBeDisabled();
    expect(within(dialog).getByLabelText('Code')).toBeEnabled();
  });

  it('Cash, bank ya wallet: only on an ordinary asset account; sent when set, changed or taken away', async () => {
    vi.mocked(api.createAccount).mockResolvedValue({ ...BANK, id: 'acc-1111', code: '1111', name: 'Bank Bay' });
    vi.mocked(api.updateAccount).mockRejectedValueOnce(refuse(400, 'MONEY_KIND_NOT_ALLOWED')).mockResolvedValue({ ...BANK, money_kind: null });
    open('/accounts/chart', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Naya khata' }));
    let dialog = screen.getByRole('dialog', { name: 'Naya khata' });
    expect(within(dialog).queryByLabelText('Cash, bank ya wallet')).not.toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Code'), '1111');
    await userEvent.type(within(dialog).getByLabelText('Khate ka naam'), 'Bank Bay');
    await userEvent.selectOptions(within(dialog).getByLabelText('Group'), 'ASSET');
    await userEvent.selectOptions(within(dialog).getByLabelText('Cash, bank ya wallet'), 'Bank');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.createAccount).toHaveBeenCalledWith({ code: '1111', name: 'Bank Bay', account_group: 'ASSET', money_kind: 'BANK' }, key));

    // Another group takes the mark away; so does "In mein se koi nahi".
    await userEvent.click(screen.getByRole('button', { name: 'Badlein: HBL' }));
    dialog = screen.getByRole('dialog', { name: 'Khata badlein: 1110' });
    expect(within(dialog).getByLabelText('Cash, bank ya wallet')).toHaveValue('BANK');
    await userEvent.selectOptions(within(dialog).getByLabelText('Group'), 'LIABILITY');
    expect(within(dialog).queryByLabelText('Cash, bank ya wallet')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    expect(await within(dialog).findByText(/Cash, bank ya wallet sirf us aam khate par lagta hai.*\(400 · MONEY_KIND_NOT_ALLOWED\)/)).toBeInTheDocument();
    expect(api.updateAccount).toHaveBeenLastCalledWith('acc-1110', { account_group: 'LIABILITY', money_kind: null });
    await userEvent.selectOptions(within(dialog).getByLabelText('Group'), 'ASSET');
    await userEvent.selectOptions(within(dialog).getByLabelText('Cash, bank ya wallet'), '');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save karein' }));
    await waitFor(() => expect(api.updateAccount).toHaveBeenLastCalledWith('acc-1110', { money_kind: null }));

    await userEvent.click(await screen.findByRole('button', { name: 'Badlein: Office cash' }));
    dialog = screen.getByRole('dialog', { name: 'Khata badlein: 1020' });
    expect(within(dialog).queryByLabelText('Cash, bank ya wallet')).not.toBeInTheDocument();
  });

  it('shows the not-set-up and error states and is closed to the Manager', async () => {
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    const first = open('/accounts/chart', 'OWNER');
    expect(await screen.findByText(NOT_SET_UP_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Naya khata' })).not.toBeInTheDocument();
    vi.mocked(api.listAccounts).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    fireEvent.focus(window);
    expect(await screen.findByText('Chart of accounts nahi khul saki')).toBeInTheDocument();
    first.unmount();
    vi.mocked(api.listAccounts).mockClear();
    open('/accounts/chart', 'MANAGER');
    expect(screen.getByText("You don't have access to Chart of accounts")).toBeInTheDocument();
    expect(api.listAccounts).not.toHaveBeenCalled();
  });
});

describe('Years & months', () => {
  it('first time: the Owner gives the month and the books start on its first day', async () => {
    vi.mocked(api.getYears).mockResolvedValue({ today: '2026-12-24', years: [] });
    vi.mocked(api.setUpAccounts).mockResolvedValue({ accounts: ACCOUNTS, years: [YEAR] });
    open('/accounts/years', 'OWNER');
    const form = await screen.findByRole('form', { name: 'Hisaab shuru karein' });
    expect(form).toHaveTextContent('Pehla financial saal agle 30 June ko khatam hota hai');
    expect(within(form).getByLabelText('Shuru ka mahina')).toHaveValue('12');
    await userEvent.selectOptions(within(form).getByLabelText('Shuru ka mahina'), 'January');
    await userEvent.clear(within(form).getByLabelText('Saal'));
    await userEvent.type(within(form).getByLabelText('Saal'), '27');
    await userEvent.click(within(form).getByRole('button', { name: 'Hisaab shuru karein' }));
    expect(within(form).getByText('Saal 2000 se 2100 ke darmiyan likhein.')).toBeInTheDocument();
    await userEvent.clear(within(form).getByLabelText('Saal'));
    await userEvent.type(within(form).getByLabelText('Saal'), '2027');
    await userEvent.click(within(form).getByRole('button', { name: 'Hisaab shuru karein' }));
    const dialog = screen.getByRole('dialog', { name: '01 Jan 2027 se hisaab shuru karein?' });
    expect(api.setUpAccounts).not.toHaveBeenCalled();
    vi.mocked(api.getYears).mockResolvedValue(YEARS);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Haan, shuru karein' }));
    await waitFor(() => expect(api.setUpAccounts).toHaveBeenCalledWith('2027-01-01', key));
    expect(await screen.findByText('Hisaab shuru ho gaya')).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'Mahine' })).toBeInTheDocument();
  });

  it('first time, not the Owner: nothing to do yet; "already set up" reads the page again', async () => {
    vi.mocked(api.getYears).mockResolvedValue({ today: '2026-12-24', years: [] });
    const first = open('/accounts/years', 'ACCOUNTANT');
    expect(await screen.findByText(NOT_SET_UP_TITLE)).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Hisaab shuru karein' })).not.toBeInTheDocument();
    first.unmount();
    vi.mocked(api.setUpAccounts).mockRejectedValue(refuse(409, 'ALREADY_SET_UP'));
    open('/accounts/years', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Hisaab shuru karein' }));
    vi.mocked(api.getYears).mockResolvedValue(YEARS);
    await userEvent.click(screen.getByRole('button', { name: 'Haan, shuru karein' }));
    expect(await screen.findByText('Hisaab pehle hi shuru ho chuka hai. Page dobara kholein. (409 · ALREADY_SET_UP)')).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'Mahine' })).toBeInTheDocument();
  });

  it('shows the year and its months; locks a finished month and says why another cannot be locked', async () => {
    vi.mocked(api.lockMonth).mockRejectedValueOnce(refuse(409, 'MONTH_HAS_WAITING')).mockResolvedValue(YEAR);
    vi.mocked(api.getClosePreview).mockResolvedValue(CLOSE_PREVIEW);
    open('/accounts/years', 'OWNER');
    const years = await screen.findByRole('table', { name: 'Financial saal' });
    expect(within(years).getByRole('row', { name: /2026-27/ })).toHaveTextContent('2026-2701 Jan 202730 Jun 2027Khula');
    // "Saal band karein" is a later slice: no dead button.
    expect(screen.queryByRole('button', { name: /Saal band/ })).not.toBeInTheDocument();
    const months = screen.getByRole('table', { name: 'Mahine' });
    for (const name of ['Mahina', 'Halat', 'Khane ki laagat', 'Kis ne band kiya', 'Kaam']) expect(within(months).getByRole('columnheader', { name })).toBeInTheDocument();
    expect(within(months).getByRole('row', { name: /January 2027/ })).toHaveTextContent(shortDays('January 2027Band–Imran Ahmed, 05 Feb 2027Dobara kholein'));
    expect(within(months).getByRole('row', { name: /March 2027/ })).toHaveTextContent('KhulaAbhi nahi2 entry Owner ki OK ke intezar mein');
    expect(within(months).getByRole('row', { name: /April 2027/ })).toHaveTextContent('Khula–Mahina abhi khatam nahi hua');

    await userEvent.click(screen.getByRole('button', { name: 'Mahina band karein: February 2027' }));
    const dialog = screen.getByRole('dialog', { name: 'February 2027 band karein' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Mahina band karein' }));
    expect(await within(dialog).findByText(/Is mahine ki koi entry abhi Owner ki OK ka intezar kar rahi hai.*\(409 · MONTH_HAS_WAITING\)/)).toBeInTheDocument();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Mahina band karein' }));
    expect(await screen.findByText('February 2027 band ho gaya')).toBeInTheDocument();
    expect(api.lockMonth).toHaveBeenLastCalledWith('m-2', [], key);
    await waitFor(() => expect(api.getYears).toHaveBeenCalledTimes(2));
  });

  it('reopens a locked month only with a reason, and adds the next year from the day after the last one', async () => {
    vi.mocked(api.reopenMonth).mockResolvedValue(YEAR);
    vi.mocked(api.createYear).mockRejectedValue(refuse(400, 'YEAR_NOT_NEXT', { next_start: '2027-07-01' }));
    open('/accounts/years', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Dobara kholein: January 2027' }));
    let dialog = screen.getByRole('dialog', { name: 'January 2027 dobara kholein?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dobara kholein' }));
    expect(within(dialog).getByText('Wajah likhein.')).toBeInTheDocument();
    expect(api.reopenMonth).not.toHaveBeenCalled();
    await userEvent.type(within(dialog).getByLabelText(/Wajah/), 'Ek bill reh gaya tha');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dobara kholein' }));
    await waitFor(() => expect(api.reopenMonth).toHaveBeenCalledWith('m-1', 'Ek bill reh gaya tha', key));
    expect(await screen.findByText('January 2027 dobara khul gaya')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Agla saal banayein' }));
    dialog = screen.getByRole('dialog', { name: 'Agla financial saal banayein?' });
    expect(dialog).toHaveTextContent('Naya saal 01 Jul 2027 se shuru hoga');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Saal banayein' }));
    await waitFor(() => expect(api.createYear).toHaveBeenCalledWith('2027-07-01', key));
    expect(await within(dialog).findByText(/Agla saal pichle saal ke aakhri din ke agle din se shuru hota hai\. Agli tareekh: 01 Jul 2027\. \(400 · YEAR_NOT_NEXT\)/)).toBeInTheDocument();
  });

  it('a month before the books begin is not reopened: the refusal stays in the dialog', async () => {
    vi.mocked(api.reopenMonth).mockRejectedValue(refuse(409, 'MONTH_BEFORE_START'));
    open('/accounts/years', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Dobara kholein: January 2027' }));
    const dialog = screen.getByRole('dialog', { name: 'January 2027 dobara kholein?' });
    await userEvent.type(within(dialog).getByLabelText(/Wajah/), 'Test');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Dobara kholein' }));
    expect(await within(dialog).findByText('Hisaab is mahine ke baad shuru hota hai, is liye yeh mahina band hi rehta hai. (409 · MONTH_BEFORE_START)')).toBeInTheDocument();
  });

  it('without accounts.period.lock nothing can be changed; without any code the page is closed', async () => {
    // The server gives no `allowed` to a reader.
    const reader = { ...YEARS, years: [{ ...YEAR, months: YEAR.months.map(month => ({ ...month, allowed: { lock: false, reopen: false } })) }] };
    vi.mocked(api.getYears).mockResolvedValue(reader);
    const first = open('/accounts/years', 'ACCOUNTANT');
    const months = await screen.findByRole('table', { name: 'Mahine' });
    expect(within(months).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Agla saal banayein' })).not.toBeInTheDocument();
    vi.mocked(api.getYears).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    fireEvent.focus(window);
    expect(await screen.findByText('Financial saal nahi khul sake')).toBeInTheDocument();
    first.unmount();
    vi.mocked(api.getYears).mockClear();
    open('/accounts/years', 'MANAGER');
    expect(screen.getByText("You don't have access to Years & months")).toBeInTheDocument();
    expect(api.getYears).not.toHaveBeenCalled();
  });
});

describe('Error texts', () => {
  /** Contract 7 (10.1 routes) and 11 ("Extra error codes", the BILL_FILE_* codes of 4.2); 10.2 contract 5, 7, 9 and 13. */
  const CONTRACT_CODES = [
    'ACCOUNT_CODE_EXISTS', 'ACCOUNT_NAME_EXISTS', 'ACCOUNT_IN_USE', 'SYSTEM_ACCOUNT', 'ALREADY_SET_UP', 'YEAR_OVERLAP', 'MONTH_NOT_OVER', 'MONTH_HAS_WAITING',
    'MONTH_STATE_CHANGED', 'YEAR_CLOSED', 'MONTH_LOCKED', 'NO_YEAR', 'ACCOUNT_INACTIVE', 'ACCOUNT_NOT_BY_HAND', 'ENTRY_NOT_BALANCED', 'PARTY_REQUIRED',
    'ENTRY_NOT_WAITING', 'ENTRY_NOT_POSTED', 'REVERSAL_EXISTS', 'ENTRY_IS_AUTOMATIC', 'REPORT_TOO_LARGE',
    'ENTRY_IS_OPENING', 'MONEY_KIND_NOT_ALLOWED', 'MONTH_BEFORE_START', 'OPENING_EXISTS', 'OPENING_FIGURES_CHANGED', 'OPENING_TRY_AGAIN', 'OPENING_DAY_NOT_CLOSED',
    'OPENING_UNVALUED_STOCK', 'OPENING_CUT_OFF_FIXED', 'OPENING_TOO_EARLY', 'ENTRIES_BEFORE_START', 'OPENING_MONEY_MISSING', 'OPENING_ACCOUNT_NOT_TYPED', 'OPENING_EMPTY',
    'OPENING_TOO_MANY_LINES', 'OPENING_CUT_OFF_INVALID',
    // Mahir 10.3 contract 8.
    'MONTH_HAS_UNPOSTED', 'LINE_IS_SORTED', 'ALREADY_SORTED', 'SORT_BEFORE_LINE', 'LINE_NOT_FOUND', 'LINK_ACCOUNT_NOT_ALLOWED', 'METHOD_NOT_LINKABLE', 'EXPENSE_HEAD_NOT_FOUND',
    'PAYMENT_METHOD_NOT_FOUND', 'NO_OPENING', 'POSTING_OFF_HERE',
    // Mahir 10.4b contract 5.
    'MONTH_COUNT_MISSING', 'EARLIER_MONTH_OPEN', 'TRY_AGAIN',
    'NOT_SET_UP', 'YEAR_NOT_NEXT', 'ENTRY_IS_REVERSAL', 'ACCOUNT_NOT_FOUND', 'ENTRY_NOT_FOUND', 'MONTH_NOT_FOUND', 'PARTY_NOT_FOUND', 'IDEMPOTENCY_CONFLICT',
    'BILL_FILE_TOO_LARGE', 'BILL_FILE_TYPE_NOT_ALLOWED', 'BILL_FILE_INVALID', 'BILL_FILE_LIMIT', 'BILL_FILE_RATE_LIMITED', 'BILL_FILE_STORAGE_UNAVAILABLE',
    'BILL_FILE_NOT_FOUND', 'BILL_FILE_MISSING', 'BILL_FILE_INTEGRITY',
  ];

  it('every code of the contract has its own Roman Urdu text, with the code for support', () => {
    for (const code of CONTRACT_CODES) {
      expect(ACCOUNTS_ERROR_CODES, code).toContain(code);
      const text = describeAccountsError(refuse(409, code));
      expect(text, code).not.toContain(`${code} text`);
      expect(text, code).toMatch(new RegExp(`\\(409 · ${code}\\)$`));
    }
    expect(new Set(CONTRACT_CODES.map(code => describeAccountsError(refuse(409, code)).replace(/ \(409.*$/, ''))).size).toBe(CONTRACT_CODES.length);
  });

  it('adds the names and dates an opening refusal carries', () => {
    expect(describeAccountsError(refuse(409, 'OPENING_DAY_NOT_CLOSED', { open_day_date: '2026-12-31' }))).toMatch(/Khula din: 31 Dec 2026\./);
    expect(describeAccountsError(refuse(400, 'OPENING_MONEY_MISSING', { accounts: [{ name: 'Bank Alif' }, { name: 'Wallet Bay' }] }))).toMatch(/Baqi: Bank Alif, Wallet Bay\./);
    expect(describeAccountsError(refuse(400, 'OPENING_ACCOUNT_NOT_TYPED', { account: { name: 'Stock (maal)' } }))).toMatch(/Khata: Stock \(maal\)\./);
    expect(describeAccountsError(refuse(400, 'OPENING_TOO_MANY_LINES', { lines: 5200, max_lines: 5000 }))).toMatch(/5200 lines hain, zyada se zyada 5000\./);
  });

  it('explains each way an entry does not balance, a refused field and a missing permission', () => {
    expect(describeAccountsError(refuse(400, 'ENTRY_NOT_BALANCED', { reason: 'TOO_FEW_LINES' }))).toBe('Entry mein kam az kam do lines honi chahiye. (400 · ENTRY_NOT_BALANCED)');
    expect(describeAccountsError(refuse(400, 'ENTRY_NOT_BALANCED', { reason: 'LINE_ONE_SIDE' }))).toMatch(/sirf ek taraf raqam/);
    expect(describeAccountsError(new ApiError(400, 'VALIDATION_ERROR', 'x', [{ path: ['narration'], message: 'narration: 1 … 500 characters' }]))).toBe(
      'Form ki koi cheez server ne nahi maani: narration: 1 … 500 characters (400 · VALIDATION_ERROR)',
    );
    expect(describeAccountsError(refuse(403, 'FORBIDDEN'))).toMatch(/You don't have permission/);
  });
});
