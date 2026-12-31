import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '../../../lib/api-client';
import type { PermissionCode, Role } from '../../../lib/auth-types';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { renderWithAuth } from '../../../test/auth';
import { stubMatchMedia } from '../../../test/media';
import * as api from '../api';
import { YearsPage } from '..';
import { openingLines, openingTotals, typedFromSaved, typedSides } from '../opening';
import type { OpeningPreview } from '../types';
import { CAPITAL, CLOSE_PREVIEW, CORRECTION, MACHINERY, NOT_SAVED, OFFICE, OPENING_ENTRY, PREVIEW, SALARY_DUE, SAVED, TEST_BANK, TEST_WALLET, UNVALUED, YEARS, YEAR } from './fixtures';

/* Mahir 10.2 (docs/engineering/mahir-10.2-opening-balances-contract.md 4, 5, 10, 11, 13; picture docs/design/mahir-10/Year). */
vi.mock('../api');

const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, `${code} text`, undefined, { error: code, ...details });
const key = expect.stringMatching(IDEMPOTENCY_KEY_PATTERN);
const open = (role: Role = 'OWNER', permissions?: PermissionCode[]) => renderWithAuth(<YearsPage />, { route: '/accounts/years', role, ...(permissions ? { permissions } : {}) });

const field = (name: string) => screen.getByRole('textbox', { name: `${name}: raqam (Rs)` });
const row = (code: string) => screen.getByTestId(`opening-${code}`);
async function type(name: string, text: string) {
  await userEvent.clear(field(name));
  await userEvent.type(field(name), text);
}
/** The amounts of the picture. */
async function typeAll() {
  await screen.findByRole('table', { name: 'Purane baqaye, 1 January 2027 ko' });
  await type('Office cash', '150,000');
  await type('Bank Alif', '620000');
  await type('Wallet Bay', '85000');
  await type('Machinery aur furniture', '1800000');
}
const LINES = [
  { account_id: OFFICE.id, debit: '150000.00' },
  { account_id: TEST_BANK.id, debit: '620000.00' },
  { account_id: TEST_WALLET.id, debit: '85000.00' },
  { account_id: MACHINERY.id, debit: '1800000.00' },
];
const FIRST = { cut_off_at: PREVIEW.cut_off_at, figures_hash: PREVIEW.figures_hash, lines: LINES, accept_unvalued_stock: false };
const askSave = () => userEvent.click(screen.getByRole('button', { name: 'Purane baqaye save karein' }));
const confirm = async () => userEvent.click(within(await screen.findByRole('dialog', { name: 'Purane baqaye save karein?' })).getByRole('button', { name: 'Haan, save karein' }));

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(api.getYears).mockResolvedValue(YEARS);
  vi.mocked(api.getOpeningBalances).mockResolvedValue(NOT_SAVED);
  vi.mocked(api.getOpeningPreview).mockResolvedValue(PREVIEW);
});
afterEach(() => vi.resetAllMocks());

describe('Purane baqaye: figures', () => {
  it("the picture's example: 3,370,000 on both sides, capital 2,900,000; exact in paisa", () => {
    const plain: OpeningPreview = { ...PREVIEW, software_rows: PREVIEW.software_rows.map(r => (r.account.code === '1210' ? { ...r, debit: '130000.00', credit: '0.00' } : r)) };
    const typed = { [OFFICE.id]: '150000', [TEST_BANK.id]: '620000', [TEST_WALLET.id]: '85000', [MACHINERY.id]: '1800000' };
    expect(openingTotals(plain, typed)).toEqual({ total: 337_000_000n, capital: { debit: 0n, credit: 290_000_000n } });
    const cents = { ...PREVIEW, software_rows: [] };
    expect(openingTotals(cents, { [OFFICE.id]: '0.10', [TEST_BANK.id]: '0.20', [SALARY_DUE.id]: '999999999999.99' })).toEqual({ total: 99_999_999_999_999n, capital: { debit: 99_999_999_999_969n, credit: 0n } });
  });

  it('a minus goes to the other side, 0 is sent on its own side, an empty account is not sent', () => {
    expect(typedSides(TEST_BANK, '-5000')).toEqual({ debit: 0n, credit: 500_000n });
    expect(typedSides(SALARY_DUE, '700')).toEqual({ debit: 0n, credit: 70_000n });
    expect(typedSides(SALARY_DUE, '−700')).toEqual({ debit: 70_000n, credit: 0n });
    expect(typedSides(TEST_BANK, '12.345')).toBeNull();
    expect(openingLines(PREVIEW, { [OFFICE.id]: '0', [TEST_BANK.id]: '-5000', [SALARY_DUE.id]: '0' })).toEqual([
      { account_id: OFFICE.id, debit: '0.00' },
      { account_id: TEST_BANK.id, credit: '5000.00' },
      { account_id: SALARY_DUE.id, credit: '0.00' },
    ]);
    const amounts: Record<string, { debit: string; credit: string }> = { [OFFICE.id]: { debit: '0.00', credit: '0.00' }, [TEST_BANK.id]: { debit: '0.00', credit: '5000.50' } };
    const saved = { ...PREVIEW, typed_accounts: PREVIEW.typed_accounts.map(account => ({ ...account, saved: amounts[account.id] ?? null })) };
    expect(typedFromSaved(saved)).toEqual({ [OFFICE.id]: '0', [TEST_BANK.id]: '-5000.50' });
  });
});

describe('Purane baqaye: first save', () => {
  it('shows the software rows read only with their source and names, and what to do first', async () => {
    open();
    const table = await screen.findByRole('table', { name: 'Purane baqaye, 1 January 2027 ko' });
    for (const name of ['Khata', 'Raqam kahan se', 'Hamare paas', 'Dena hai / Owner ka']) expect(within(table).getByRole('columnheader', { name })).toBeInTheDocument();
    expect(row('1010')).toHaveTextContent('Counter ka galla2 counterCashier ki aakhri ginti se (khud)45,000');
    expect(row('1210')).toHaveTextContent('Customers ki list se (khud)132,000.502,000.50');
    expect(row('1310')).toHaveTextContent('Stock (maal)Stock ki ginti se (khud)540,000');
    expect(row('2010')).toHaveTextContent('Suppliers ki list se (khud)470,000');
    expect(within(row('1010')).queryByRole('textbox')).not.toBeInTheDocument();
    expect(row('1020')).toHaveTextContent('Ginti karke');
    expect(row('1110')).toHaveTextContent('Bank statement se');
    expect(row('1120')).toHaveTextContent('App ka balance');
    expect(row('1510')).toHaveTextContent('Andaza, aap batayein');
    // Chart order, the capital last.
    expect(within(table).getAllByTestId(/^opening-(\d+|capital)$/).map(r => r.dataset.testid)).toEqual(['1010', '1020', '1110', '1120', '1210', '1310', '1510', '2010', 'capital'].map(code => `opening-${code}`));
    expect(screen.getByText('Aakhri business day band karein.')).toBeInTheDocument();

    // The counters, each with its count: also the one counted at 0.
    await userEvent.click(screen.getByRole('button', { name: 'Counter ka galla: 2 counter' }));
    expect(screen.getByRole('row', { name: /^Counter 1/ })).toHaveTextContent('Counter 1Ginti: 31 Dec 2026, 23:4045,000');
    expect(screen.getByRole('row', { name: /^Counter 2/ })).toHaveTextContent('Counter 2Ginti: 30 Dec 2026, 22:150');

    expect(screen.queryByText('Zubair Test')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Customers ka udhaar: 2 naam' }));
    expect(screen.getByRole('row', { name: 'Zubair Test 132,000.50' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'Advance Test 2,000.50' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Customers ka udhaar: 2 naam' }));
    expect(screen.queryByText('Zubair Test')).not.toBeInTheDocument();
  });

  it('counts the capital and both totals while he types, adds an account, confirms and saves', async () => {
    vi.mocked(api.saveOpeningBalances).mockResolvedValue(SAVED);
    open();
    await screen.findByRole('table', { name: 'Purane baqaye, 1 January 2027 ko' });
    expect(screen.getByTestId('opening-capital')).toHaveTextContent('Owner ka lagaya hua paisaBaqi raqam (khud)245,000');
    await typeAll();
    expect(screen.getByTestId('opening-capital')).toHaveTextContent('2,900,000');
    expect(screen.getByTestId('opening-total')).toHaveTextContent('Kul3,372,000.503,372,000.50');
    await userEvent.selectOptions(screen.getByLabelText('Khata shamil karein'), SALARY_DUE.id);
    expect(screen.queryByLabelText('Khata shamil karein')).not.toBeInTheDocument();
    await type('Tankhwah jo deni baqi hai', '3000000');
    // More owed than owned: the capital stands on the other side.
    expect(screen.getByTestId('opening-capital')).toHaveTextContent('Baqi raqam (khud)100,000');
    expect(screen.getByTestId('opening-total')).toHaveTextContent('Kul3,472,000.503,472,000.50');
    await userEvent.clear(field('Tankhwah jo deni baqi hai'));

    await askSave();
    const dialog = screen.getByRole('dialog', { name: 'Purane baqaye save karein?' });
    expect(dialog).toHaveTextContent('Tareekh1 January 2027KulRs 3,372,000.50Owner ka lagaya hua paisaRs 2,900,000');
    expect(api.saveOpeningBalances).not.toHaveBeenCalled();
    vi.mocked(api.getOpeningBalances).mockResolvedValue(SAVED);
    await confirm();
    await waitFor(() => expect(api.saveOpeningBalances).toHaveBeenCalledWith(FIRST, key));
    expect(await screen.findByText('Purane baqaye save ho gaye')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Durust karein' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    // The months before the books begin can no longer be reopened: the years are read again.
    await waitFor(() => expect(api.getYears).toHaveBeenCalledTimes(2));
  });

  it('refuses a missing cash, bank or wallet amount and an unreadable one before any request; a minus bank is shown on the other side', async () => {
    open();
    await screen.findByRole('table', { name: 'Purane baqaye, 1 January 2027 ko' });
    await type('Bank Alif', '12.345');
    await userEvent.tab();
    expect(within(row('1110')).getByRole('alert')).toHaveTextContent('Raqam aise likhein');
    await type('Bank Alif', '-5000');
    expect(row('1110')).toHaveTextContent('Bank statement se5,000');
    await askSave();
    expect(screen.getByText('Raqam dekhein: Office cash, Wallet Bay.')).toBeInTheDocument();
    expect(within(row('1020')).getByRole('alert')).toHaveTextContent('Raqam likhein, na ho to 0.');
    // Machinery may stay empty.
    expect(within(row('1510')).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.saveOpeningBalances).not.toHaveBeenCalled();
  });

  it('lists the stock without a rate and saves only with the tick', async () => {
    vi.mocked(api.getOpeningPreview).mockResolvedValue({ ...PREVIEW, unvalued_stock: UNVALUED });
    vi.mocked(api.saveOpeningBalances).mockResolvedValue(SAVED);
    open();
    const list = await screen.findByRole('table', { name: '2 items stock ki raqam mein shamil nahi' });
    expect(list).toHaveTextContent('Paper cup ITM-1Main Store120Rate nahi');
    expect(list).toHaveTextContent('Paper cup ITM-1Raaste mein10Rate nahi');
    expect(list).toHaveTextContent('Maida ITM-2Main Store−3.5Stock minus mein');
    await typeAll();
    await askSave();
    expect(screen.getByText(/list dekhein aur tick lagayein/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'In ke baghair save karein' }));
    await askSave();
    expect(screen.getByRole('dialog', { name: 'Purane baqaye save karein?' })).toHaveTextContent('Stock mein shamil nahi2 items');
    await confirm();
    await waitFor(() => expect(api.saveOpeningBalances).toHaveBeenCalledWith({ ...FIRST, accept_unvalued_stock: true }, key));
  });

  it('says before saving what would refuse it', async () => {
    vi.mocked(api.getOpeningPreview).mockResolvedValue({ ...PREVIEW, blocked_by: ['OPENING_TOO_EARLY', 'MONTH_LOCKED', 'ENTRIES_BEFORE_START', 'OPENING_DAY_NOT_CLOSED'], open_day_date: '2026-12-31' });
    open();
    expect(await screen.findByText('Hisaab 1 January 2027 se shuru hota hai. Us din se pehle save nahi ho sakta.')).toBeInTheDocument();
    expect(screen.getByText(/1 January 2027 ka mahina band hai/)).toBeInTheDocument();
    expect(screen.getByText('31 December 2026 ka business day abhi khula hai. Pehle use band karein.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Entries kholein' })).toHaveAttribute('href', '/accounts/entries');
    expect(screen.getByRole('button', { name: 'Purane baqaye save karein' })).toBeDisabled();
    // The day was closed meanwhile.
    await type('Office cash', '700');
    vi.mocked(api.getOpeningPreview).mockResolvedValue(PREVIEW);
    await userEvent.click(screen.getByRole('button', { name: 'Raqam dobara layein' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Purane baqaye save karein' })).toBeEnabled());
    expect(field('Office cash')).toHaveValue('700');
  });

  it('OPENING_FIGURES_CHANGED: keeps what was typed, shows the new figures and saves those', async () => {
    const figures = {
      start_date: PREVIEW.start_date, cut_off_at: PREVIEW.cut_off_at, figures_hash: 'b'.repeat(64), unvalued_stock: UNVALUED,
      software_rows: PREVIEW.software_rows.map(r => (r.account.code === '1310' ? { ...r, debit: '541000.00' } : r)),
    };
    vi.mocked(api.saveOpeningBalances).mockRejectedValueOnce(refuse(409, 'OPENING_FIGURES_CHANGED', { figures })).mockResolvedValue(SAVED);
    open();
    await typeAll();
    await askSave();
    await confirm();
    expect(await screen.findByText(/Is dauran software ki raqam badal gayi.*OPENING_FIGURES_CHANGED\) Badla: Stock \(maal\)\. Aap ki likhi raqam waisi hi hai\./)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(field('Bank Alif')).toHaveValue('620000');
    expect(row('1310')).toHaveTextContent('541,000');
    expect(screen.getByTestId('opening-capital')).toHaveTextContent('2,901,000');
    // The list of left out stock is new: it needs its own tick.
    await userEvent.click(screen.getByRole('checkbox', { name: 'In ke baghair save karein' }));
    await askSave();
    await confirm();
    await waitFor(() => expect(api.saveOpeningBalances).toHaveBeenLastCalledWith({ ...FIRST, figures_hash: 'b'.repeat(64), accept_unvalued_stock: true }, key));
    const keys = vi.mocked(api.saveOpeningBalances).mock.calls.map(call => call[1]);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('OPENING_TRY_AGAIN stays in the dialog and the retry has the same key; a day still open is read again', async () => {
    vi.mocked(api.saveOpeningBalances).mockRejectedValueOnce(refuse(409, 'OPENING_TRY_AGAIN')).mockRejectedValueOnce(refuse(409, 'OPENING_DAY_NOT_CLOSED', { open_day_date: '2026-12-31' }));
    open();
    await typeAll();
    await askSave();
    await confirm();
    expect(await screen.findByText(/Chand second baad dobara save karein\. \(409 · OPENING_TRY_AGAIN\)/)).toBeInTheDocument();
    vi.mocked(api.getOpeningPreview).mockResolvedValue({ ...PREVIEW, blocked_by: ['OPENING_DAY_NOT_CLOSED'], open_day_date: '2026-12-31' });
    await confirm();
    expect(await screen.findByText(/Khula din: 31 Dec 2026\. \(409 · OPENING_DAY_NOT_CLOSED\)/)).toBeInTheDocument();
    const keys = vi.mocked(api.saveOpeningBalances).mock.calls.map(call => call[1]);
    expect(keys[0]).toBe(keys[1]);
    expect(await screen.findByText('31 December 2026 ka business day abhi khula hai. Pehle use band karein.')).toBeInTheDocument();
    expect(field('Office cash')).toHaveValue('150,000');
  });

  it('OPENING_EXISTS: someone else saved first, the saved block is shown', async () => {
    vi.mocked(api.saveOpeningBalances).mockRejectedValue(refuse(409, 'OPENING_EXISTS'));
    open();
    await typeAll();
    await askSave();
    vi.mocked(api.getOpeningBalances).mockResolvedValue(SAVED);
    await confirm();
    expect(await screen.findByText('Pehle hi ho chuka')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Durust karein' })).toBeInTheDocument();
  });

  it('keeps the typed amounts when the years cannot be read again or a month changes, and warns when he leaves the page', async () => {
    vi.mocked(api.lockMonth).mockResolvedValue(YEAR);
    vi.mocked(api.getClosePreview).mockResolvedValue(CLOSE_PREVIEW);
    const { router } = open();
    await screen.findByRole('table', { name: 'Purane baqaye, 1 January 2027 ko' });
    await type('Office cash', '150000');
    vi.mocked(api.getOpeningPreview).mockResolvedValue({ ...PREVIEW, start_date: '2027-03-01' });
    await userEvent.click(screen.getByRole('button', { name: 'Mahina band karein: February 2027' }));
    await userEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Mahina band karein' }));
    expect(await screen.findByRole('table', { name: 'Purane baqaye, 1 March 2027 ko' })).toBeInTheDocument();
    expect(field('Office cash')).toHaveValue('150000');
    vi.mocked(api.getYears).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    fireEvent.focus(window);
    expect(await screen.findByText('Financial saal nahi khul sake')).toBeInTheDocument();
    expect(field('Office cash')).toHaveValue('150000');

    await act(() => router.navigate('/elsewhere'));
    const dialog = screen.getByRole('dialog', { name: 'Leave without saving?' });
    expect(dialog).toHaveTextContent('Purane baqaye ki likhi hui raqam abhi save nahi hui.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(field('Office cash')).toHaveValue('150000');
    await userEvent.clear(field('Office cash'));
    await act(() => router.navigate('/elsewhere'));
    expect(await screen.findByText('Elsewhere page')).toBeInTheDocument();
  });

  it('shows the loading and error states of the figures, and that no month is open', async () => {
    vi.mocked(api.getOpeningPreview).mockRejectedValueOnce(refuse(409, 'NO_YEAR')).mockReturnValue(new Promise(() => {}));
    open();
    expect(await screen.findByText(/Koi mahina khula nahi, is liye purane baqaye ka din tay nahi hota/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Software apni list se raqam la raha hai…')).toBeInTheDocument();
  });
});

describe('Purane baqaye: saved and corrected', () => {
  beforeEach(() => {
    vi.mocked(api.getOpeningBalances).mockResolvedValue(SAVED);
    vi.mocked(api.getOpeningPreview).mockResolvedValue(CORRECTION);
  });
  const begin = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Durust karein' }));
    await screen.findByLabelText(/Durusti ki wajah/);
  };

  it('shows the saved block read only to accounts.ledger.view, without a preview or a correction', async () => {
    open('ACCOUNTANT');
    const table = await screen.findByRole('table', { name: 'Purane baqaye, 1 January 2027 ko' });
    expect(row('1310')).toHaveTextContent('Stock (maal)2 items ke baghair (rate nahi ya minus stock)Stock ki ginti se (khud)540,000');
    expect(row('1210')).toHaveTextContent('132,000.502,000.50');
    expect(row('3010')).toHaveTextContent('Owner ka lagaya hua paisaBaqi raqam (khud)2,900,000');
    expect(screen.getByTestId('opening-total')).toHaveTextContent('Kul3,372,000.503,372,000.50');
    expect(screen.getByRole('link', { name: 'JV-000041' })).toHaveAttribute('href', '/accounts/entries?open=e-op');
    expect(within(table).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Durust karein' })).not.toBeInTheDocument();
    expect(api.getOpeningPreview).not.toHaveBeenCalled();
  });

  it('tells a reader that nothing is saved yet; shows nothing without either code; shows a failed reading', async () => {
    vi.mocked(api.getOpeningBalances).mockResolvedValue(NOT_SAVED);
    const reader = open('ACCOUNTANT');
    expect(await screen.findByText('Owner ne purane baqaye abhi save nahi kiye.')).toBeInTheDocument();
    expect(api.getOpeningPreview).not.toHaveBeenCalled();
    reader.unmount();
    vi.mocked(api.getOpeningBalances).mockClear();
    const other = open('STORE_KEEPER', ['accounts.period.lock']);
    expect(await screen.findByRole('table', { name: 'Mahine' })).toBeInTheDocument();
    expect(screen.queryByText(/Purane baqaye/)).not.toBeInTheDocument();
    expect(api.getOpeningBalances).not.toHaveBeenCalled();
    other.unmount();
    vi.mocked(api.getOpeningBalances).mockRejectedValueOnce(refuse(500, 'INTERNAL_ERROR'));
    open('ACCOUNTANT');
    expect(await screen.findByText('Purane baqaye nahi khul sake')).toBeInTheDocument();
  });

  it('Durust karein: starts with the saved amounts, needs a reason and sends the entry it replaces', async () => {
    vi.mocked(api.saveOpeningBalances).mockResolvedValue(SAVED);
    open();
    await begin();
    expect(field('Bank Alif')).toHaveValue('620000');
    await type('Bank Alif', '600000.50');
    await userEvent.click(screen.getByRole('button', { name: 'Durusti save karein' }));
    expect(screen.getByText('Durusti ki wajah likhein.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Durusti ki wajah/), ' Statement ghalat parhi ');
    await userEvent.click(screen.getByRole('button', { name: 'Durusti save karein' }));
    const dialog = screen.getByRole('dialog', { name: 'Purane baqaye durust karein?' });
    expect(dialog).toHaveTextContent('JV-000041 ki ulti entry aur nayi entry ek saath banti hain, dono 1 January 2027 ki tareekh mein.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Haan, durust karein' }));
    await waitFor(() =>
      expect(api.saveOpeningBalances).toHaveBeenCalledWith(
        {
          ...FIRST, cut_off_at: CORRECTION.cut_off_at, figures_hash: CORRECTION.figures_hash, replaces_entry_id: 'e-op', reason: 'Statement ghalat parhi',
          lines: LINES.map(line => (line.account_id === TEST_BANK.id ? { ...line, debit: '600000.50' } : line)),
        },
        key,
      ),
    );
    expect(await screen.findByText('Purane baqaye durust ho gaye')).toBeInTheDocument();
  });

  it('a changed figure keeps the reason too; "Wapas" asks when something was changed', async () => {
    vi.mocked(api.saveOpeningBalances).mockRejectedValue(refuse(409, 'OPENING_FIGURES_CHANGED', { figures: { ...CORRECTION, figures_hash: 'd'.repeat(64) } }));
    open();
    await begin();
    await userEvent.click(screen.getByRole('button', { name: 'Wapas' }));
    await begin();
    await userEvent.type(screen.getByLabelText(/Durusti ki wajah/), 'Bhool');
    await userEvent.click(screen.getByRole('button', { name: 'Durusti save karein' }));
    await userEvent.click(screen.getByRole('button', { name: 'Haan, durust karein' }));
    expect(await screen.findByText(/Aap ki likhi raqam waisi hi hai/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Durusti ki wajah/)).toHaveValue('Bhool');
    await userEvent.click(screen.getByRole('button', { name: 'Wapas' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Durusti chhor dein?' })).getByRole('button', { name: 'Chhor dein' }));
    expect(await screen.findByRole('button', { name: 'Durust karein' })).toBeInTheDocument();
  });

  const withSaved = (id: string, saved: { debit: string; credit: string } | null) => CORRECTION.typed_accounts.map(account => (account.id === id ? { ...account, saved } : account));
  const askCorrection = async () => {
    await userEvent.type(screen.getByLabelText(/Durusti ki wajah/), 'Bhool');
    await userEvent.click(screen.getByRole('button', { name: 'Durusti save karein' }));
    return screen.getByRole('dialog', { name: 'Purane baqaye durust karein?' });
  };

  it('shows the old figure beside every one that changed, also those of the software, and lists them before saving', async () => {
    const riders = { id: 'acc-1140', code: '1140', name: 'Rider ke paas cash', account_group: 'ASSET' as const, system_key: 'RIDER_CASH', hand_allowed: false, party_kind: 'RIDER' as const, money_kind: null, active: true };
    vi.mocked(api.getOpeningPreview).mockResolvedValue({
      ...CORRECTION,
      saved_entry: { ...OPENING_ENTRY, rows: [{ account: riders, debit: '700.00', credit: '0.00', remark: null }, ...OPENING_ENTRY.rows.map(r => (r.account.id === CAPITAL.id ? { ...r, account: { ...CAPITAL, name: 'Malik ka paisa' }, credit: '2900700.00' } : r))] },
      software_rows: CORRECTION.software_rows.map(r => (r.account.code === '1310' ? { ...r, debit: '512000.00' } : r.account.code === '1210' ? { ...r, credit: '3000.50' } : r)),
    });
    open();
    await begin();
    expect(row('1310')).toHaveTextContent('512,000Pehle 540,000');
    expect(row('1210')).toHaveTextContent('132,000.503,000.50Pehle 2,000.50');
    // A rider who owed then and nothing now has no software row any more.
    expect(row('1140')).toHaveTextContent('Rider ke paas cashRiders ke hisab se (khud)0Pehle 700');
    expect(row('1010')).not.toHaveTextContent('Pehle');
    expect(row('1110')).not.toHaveTextContent('Pehle');
    await type('Bank Alif', '-5000');
    expect(row('1110')).toHaveTextContent('Bank statement sePehle 620,0005,000Pehle 0');
    expect(screen.getByTestId('opening-capital')).toHaveTextContent('Malik ka paisaBaqi raqam (khud)2,246,000Pehle 2,900,700');

    const list = within(await askCorrection()).getByRole('table', { name: 'Kya badla' });
    expect(within(list).getAllByRole('row').map(r => [...r.children].map(cell => cell.textContent))).toEqual([
      ['Kya badla', 'Pehle', 'Ab'],
      ['Stock (maal)', '540,000', '512,000'],
      ['Rider ke paas cash', '700', '0'],
      ['Customers ka udhaar', '132,000.50, dena hai 2,000.50', '132,000.50, dena hai 3,000.50'],
      ['Bank Alif', '620,000', 'dena hai 5,000'],
      ['Malik ka paisa', '2,900,700', '2,246,000'],
    ]);
  });

  it('says so when nothing changed; a first save has no comparison', async () => {
    const view = open();
    await begin();
    expect(screen.queryByText(/^Pehle /)).not.toBeInTheDocument();
    const dialog = await askCorrection();
    expect(dialog).toHaveTextContent('Koi raqam nahi badli: pehle aur ab sab barabar hai.');
    expect(within(dialog).queryByRole('table')).not.toBeInTheDocument();
    view.unmount();
    vi.mocked(api.getOpeningBalances).mockResolvedValue(NOT_SAVED);
    vi.mocked(api.getOpeningPreview).mockResolvedValue(PREVIEW);
    open();
    await typeAll();
    await askSave();
    expect(screen.getByRole('dialog', { name: 'Purane baqaye save karein?' })).not.toHaveTextContent(/badl/);
  });

  it('an account answered 0 starts with 0; one without a saved answer is asked again; a cleared row stays', async () => {
    vi.mocked(api.getOpeningPreview).mockResolvedValue({
      ...CORRECTION,
      typed_accounts: withSaved(TEST_WALLET.id, null).map(account => (account.id === OFFICE.id ? { ...account, saved: { debit: '0.00', credit: '0.00' } } : account.id === SALARY_DUE.id ? { ...account, saved: { debit: '0.00', credit: '900.00' } } : account)),
    });
    open();
    await begin();
    expect(field('Office cash')).toHaveValue('0');
    expect(field('Wallet Bay')).toHaveValue('');
    expect(field('Tankhwah jo deni baqi hai')).toHaveValue('900');
    await userEvent.clear(field('Tankhwah jo deni baqi hai'));
    expect(field('Tankhwah jo deni baqi hai')).toHaveValue('');
    await userEvent.click(screen.getByRole('button', { name: 'Durusti save karein' }));
    expect(within(row('1120')).getByRole('alert')).toHaveTextContent('Raqam likhein, na ho to 0.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('names a saved account that is switched off now and would be left out', async () => {
    vi.mocked(api.getOpeningPreview).mockResolvedValue({ ...CORRECTION, typed_accounts: CORRECTION.typed_accounts.filter(account => account.id !== MACHINERY.id) });
    open();
    await begin();
    expect(screen.getByText(/Yeh khate ab band hain.*Machinery aur furniture \(1,800,000\)/)).toBeInTheDocument();
    expect(row('1510')).toHaveTextContent('0Pehle 1,800,000');
  });
});
