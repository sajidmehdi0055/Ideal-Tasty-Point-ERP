import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../lib/api-client';
import type { PermissionCode, Role } from '../../../lib/auth-types';
import { karachiToday } from '../../../lib/format';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { setNavBadge } from '../../../lib/nav-badges';
import { renderWithAuth } from '../../../test/auth';
import { shortDays } from '../../../test/dates';
import { stubMatchMedia } from '../../../test/media';
import * as api from '../api';
import { AutomaticEntriesPage, ChecksPage, EntriesPage, ToSortPage, YearsPage } from '..';
import { canTakeLink } from '../AutomaticEntriesPage';
import { describeAccountsError, describeSortError } from '../messages';
import {
  ACCOUNTS, ADVANCE, CASH_TO_SORT, CHECKS, checkedDay, COUNTER, COUNTER_ACCOUNTS, detail, DRAWINGS, entry, EQUAL_CHECKS, FEBRUARY, GAS, JANUARY, LINKS, NOT_SAVED, OFFICE, OLD_BANK, PREVIEW, SAVED, sortLine, TEST_BANK, TEST_WALLET,
  TO_SORT, TO_SORT_BANK, YEAR, YEARS,
} from './fixtures';

/* Mahir 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 5 to 9, 12, 14; pictures docs/design/mahir-10). */
vi.mock('../api');
vi.mock('../../../lib/nav-badges', async original => ({ ...(await original<object>()), setNavBadge: vi.fn() }));

const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, `${code} text`, undefined, { error: code, ...details });
const key = expect.stringMatching(IDEMPOTENCY_KEY_PATTERN);
const SORTED = detail(entry({ id: 'e-50', number: 'JV-000050', kind: 'SORT', state: 'WAITING', narration: 'Gas cylinder' }));

function open(route: string, role: Role, permissions?: PermissionCode[]) {
  return renderWithAuth(
    <Routes>
      <Route path="/accounts/automatic" element={<AutomaticEntriesPage />} />
      <Route path="/accounts/to-sort" element={<ToSortPage />} />
      <Route path="/accounts/checks" element={<ChecksPage />} />
      <Route path="/accounts/entries" element={<EntriesPage />} />
      <Route path="/accounts/years" element={<YearsPage />} />
      <Route path="/pos/reports/day" element={<p>Day report page</p>} />
    </Routes>,
    { route, role, ...(permissions ? { permissions } : {}) },
  );
}

beforeEach(() => {
  stubMatchMedia({ wide: true, hover: true });
  vi.mocked(api.listAccounts).mockResolvedValue(COUNTER_ACCOUNTS);
  vi.mocked(api.getLinks).mockResolvedValue(LINKS);
  vi.mocked(api.getOpeningBalances).mockResolvedValue(SAVED);
  vi.mocked(api.getYears).mockResolvedValue(YEARS);
  vi.mocked(api.getToSort).mockImplementation(async filters => (filters.account === 'CASH' ? TO_SORT : TO_SORT_BANK));
  vi.mocked(api.getChecks).mockResolvedValue(CHECKS);
  vi.mocked(api.getSortPairs).mockResolvedValue([]);
});
afterEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe('Automatic entries', () => {
  it('says what goes where, with the added rows; supplier and stock entries are live', async () => {
    open('/accounts/automatic', 'ACCOUNTANT');
    const counter = screen.getByRole('table', { name: 'Counter' });
    for (const name of [
      'Bill ki payment', 'Cash in jis ki sirf wajah likhi ho', 'Rider ne pichle din ke order ka paisa diya', 'Rider ke paas gaya order agle din cancel hua', 'Rider ne apne zimme ka paisa diya',
      'Customer ka purana baqaya baad mein likha', 'Rider ko change (khulla) diya', 'Rider ne change wapas diya',
    ]) expect(within(counter).getByRole('rowheader', { name })).toBeInTheDocument();
    const store = screen.getByRole('table', { name: 'Kharid aur stock' });
    expect(within(store).queryByText('Abhi hath se')).not.toBeInTheDocument();
    expect(within(store).getByRole('row', { name: /^Zaya maal/ })).toHaveTextContent('OK hone ke din');
    expect(within(store).getByRole('row', { name: /^Mahine ki ginti/ })).toHaveTextContent('Mahina band karte waqt');
    expect(await screen.findByRole('tab', { name: 'Links (2 baqi)' })).toHaveAttribute('aria-selected', 'false');
  });

  it('moves between the tabs with the arrow keys', async () => {
    open('/accounts/automatic', 'OWNER');
    screen.getByRole('tab', { name: 'Kya kahan jata hai' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /^Links/ })).toHaveFocus();
    expect(await screen.findByRole('table', { name: 'Counter ke kharche' })).toBeInTheDocument();
  });

  it('the Owner links a head and takes a link off; one request each, and what is wrong is red', async () => {
    const linked = { ...LINKS, heads: LINKS.heads.map(head => (head.id === 'h-chai' ? { ...head, account: GAS, fits: true } : head)) };
    vi.mocked(api.setLink).mockResolvedValueOnce(linked).mockResolvedValueOnce({ ...linked, methods: linked.methods.map(method => (method.id === 'p-a' ? { ...method, account: null, fits: null } : method)) });
    open('/accounts/automatic?tab=links', 'OWNER');
    const heads = await screen.findByRole('table', { name: 'Counter ke kharche' });
    const methods = screen.getByRole('table', { name: 'Payment ke tareeqe' });
    expect(screen.getByText(/2 cheezon ka khata nahi chuna ya band hai/)).toBeInTheDocument();
    expect(within(heads).getByRole('rowheader', { name: 'Purana kharcha (band)' })).toBeInTheDocument();
    expect(within(methods).getByRole('row', { name: /Bank transfer/ })).toHaveTextContent('Yeh khata band hai');
    expect(within(methods).getByRole('row', { name: /^Udhaar/ })).toHaveTextContent('Customers ka udhaarPakka, badalta nahi');
    const chai = within(heads).getByRole('combobox', { name: 'Chai pani: kis khate mein jaye' });
    expect(within(chai).getAllByRole('option').map(option => option.textContent)).toEqual(['Khata chunein', '1230 · Staff ka advance', '3020 · Owner ne ghar ke liye nikala', '6040 · Gas']);
    const wallet = within(methods).getByRole('combobox', { name: 'Wallet A (online): kis khate mein jaye' });
    expect(within(wallet).getAllByRole('option').map(option => option.textContent)).toEqual(['Khata hata dein', '1110 · Bank Alif', '1120 · Wallet Bay']);

    const save = screen.getByRole('button', { name: 'Save karein' });
    expect(save).toBeDisabled();
    expect(screen.getByText(/Jo din likhe ja chuke hain woh nahi badlenge/)).toBeInTheDocument();
    await userEvent.selectOptions(chai, GAS.id);
    await userEvent.selectOptions(wallet, '');
    await userEvent.click(save);
    await waitFor(() => expect(api.setLink).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.setLink).mock.calls).toEqual([['HEAD', 'h-chai', GAS.id], ['METHOD', 'p-a', null]]);
    expect(await screen.findByText('2 links save ho gaye')).toBeInTheDocument();
    expect(within(heads).getByRole('row', { name: /Chai pani/ })).toHaveTextContent('Jura hua');
    expect(save).toBeDisabled();
  });

  it('a refused link names the row and stays to be corrected', async () => {
    vi.mocked(api.setLink).mockRejectedValue(refuse(409, 'LINK_ACCOUNT_NOT_ALLOWED'));
    open('/accounts/automatic?tab=links', 'OWNER');
    const chai = await screen.findByRole('combobox', { name: 'Chai pani: kis khate mein jaye' });
    await userEvent.selectOptions(chai, GAS.id);
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Chai pani: Yeh khata yahan nahi lag sakta.*LINK_ACCOUNT_NOT_ALLOWED/);
    expect(chai).toHaveValue(GAS.id);
    expect(screen.queryByText('Link save ho gaya')).not.toBeInTheDocument();
  });

  it('the Accountant only reads the links', async () => {
    open('/accounts/automatic?tab=links', 'ACCOUNTANT');
    expect(await screen.findByRole('row', { name: /^Gas/ })).toHaveTextContent('6040 · GasJura hua');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save karein' })).not.toBeInTheDocument();
  });

  it('asks for the links before the opening balances, on both pages', async () => {
    vi.mocked(api.getOpeningBalances).mockResolvedValue(NOT_SAVED);
    vi.mocked(api.getOpeningPreview).mockResolvedValue(PREVIEW);
    const first = open('/accounts/automatic?tab=links', 'OWNER');
    expect(await screen.findByText(/Pehle yeh links chunein/)).toBeInTheDocument();
    first.unmount();
    open('/accounts/years', 'OWNER');
    expect(await screen.findByRole('link', { name: 'Automatic entries ke Links' })).toHaveAttribute('href', '/accounts/automatic?tab=links');
  });

  it('empty chart, failed reading and no permission', async () => {
    vi.mocked(api.getLinks).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    const failed = open('/accounts/automatic?tab=links', 'OWNER');
    expect(await screen.findByText('Links nahi khul sake')).toBeInTheDocument();
    failed.unmount();
    vi.mocked(api.listAccounts).mockResolvedValue([]);
    const empty = open('/accounts/automatic?tab=links', 'OWNER');
    expect(await screen.findByText('Hisaab abhi shuru nahi hua')).toBeInTheDocument();
    empty.unmount();
    vi.mocked(api.getLinks).mockClear();
    open('/accounts/automatic', 'MANAGER');
    expect(screen.getByText("You don't have access to Automatic entries")).toBeInTheDocument();
    expect(api.getLinks).not.toHaveBeenCalled();
  });

  it('offers the accounts the database takes', () => {
    const heads = COUNTER_ACCOUNTS.filter(account => canTakeLink(account, 'HEAD'));
    const methods = COUNTER_ACCOUNTS.filter(account => canTakeLink(account, 'METHOD'));
    expect(heads).toEqual([ADVANCE, DRAWINGS, GAS]);
    expect(methods).toEqual([TEST_BANK, TEST_WALLET]);
    for (const account of [COUNTER, OFFICE, OLD_BANK, CASH_TO_SORT]) expect([...heads, ...methods]).not.toContain(account);
  });
});

describe('To sort', () => {
  const box = (name: RegExp) => screen.getByRole('checkbox', { name });
  const sums = () => screen.getByTestId('sort-sums').textContent;
  beforeEach(() => {
    vi.mocked(api.getYears).mockResolvedValue({ ...YEARS, years: [{ ...YEAR, months: [{ ...JANUARY, status: 'OPEN' }] }] });
  });

  it('the Manager sees the list and sends an entry to the Owner; nothing he may not read is asked', async () => {
    vi.mocked(api.createSortEntry).mockResolvedValue(SORTED);
    open('/accounts/to-sort', 'MANAGER');
    const table = await screen.findByRole('table', { name: 'To sort: Cash' });
    expect(screen.getByRole('tab', { name: 'Cash (5)' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Bank (1)' })).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /Supplier ko diya/ })).toHaveTextContent('12,00012,000Owner ki OK0');
    expect(within(table).getByRole('row', { name: /Staff ko advance/ })).toHaveTextContent('5,0002,0003,000');
    expect(within(table).getByRole('row', { name: /Float pichli/ })).toHaveTextContent('Float pichli ginti se 500 kam');
    expect(screen.getByTestId('to-sort-total')).toHaveTextContent('Kul22,00010,0002,00012,0008,000 gaya10,000 aaya');
    expect(box(/Supplier ko diya/)).toBeDisabled();
    expect(within(table).queryByRole('link')).not.toBeInTheDocument();
    await waitFor(() => expect(setNavBadge).toHaveBeenCalledWith('/accounts/to-sort', 6));

    await userEvent.click(box(/Gas cylinder/));
    await userEvent.click(box(/Float pichli/));
    const form = screen.getByRole('form', { name: 'Sort karein' });
    expect(screen.getByRole('heading', { name: 'Sort karein, 2 lines chuni hain' })).toBeInTheDocument();
    expect(within(form).getByText('Yeh paisa asal mein kahan gaya')).toBeInTheDocument();
    expect(sums()).toBe('Chuna 5,000 · Bataya 5,000 · Farq 0');
    expect(within(form).getByLabelText('Tareekh')).toHaveValue('2027-01-06');
    const account = within(form).getByRole('combobox', { name: 'Khata 1' });
    expect(within(account).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Khata chunein', '1020 · Office cash', '1110 · Bank Alif', '1120 · Wallet Bay', '1230 · Staff ka advance', '3020 · Owner ne ghar ke liye nikala', '6040 · Gas', '6110 · Galle mein cash ka farq',
    ]);
    await userEvent.selectOptions(account, GAS.id);
    await userEvent.clear(within(form).getByLabelText('Raqam 1 (Rs)'));
    await userEvent.type(within(form).getByLabelText('Raqam 1 (Rs)'), '4500');
    expect(sums()).toBe('Chuna 5,000 · Bataya 4,500 · Farq 500');
    await userEvent.click(within(form).getByRole('button', { name: 'Aur khata' }));
    expect(within(form).getByLabelText('Raqam 2 (Rs)')).toHaveValue('500');
    expect(sums()).toBe('Chuna 5,000 · Bataya 5,000 · Farq 0');
    await userEvent.selectOptions(within(form).getByRole('combobox', { name: 'Khata 2' }), 'acc-6110');
    expect(form).toHaveTextContent('Owner ki OK ke baad ginti hogi.');

    await userEvent.click(within(form).getByRole('button', { name: 'Save, Owner ko bhejein' }));
    expect(within(form).getByText('Tafseel likhein.')).toBeInTheDocument();
    expect(api.createSortEntry).not.toHaveBeenCalled();
    await userEvent.type(within(form).getByLabelText('Tafseel'), 'Gas cylinder, 500 kam nikla');
    await userEvent.click(within(form).getByRole('button', { name: 'Save, Owner ko bhejein' }));
    await waitFor(() =>
      expect(api.createSortEntry).toHaveBeenCalledWith(
        {
          entry_date: '2027-01-06',
          narration: 'Gas cylinder, 500 kam nikla',
          settles: [{ line_id: 'l-gas', amount: '4500.00' }, { line_id: 'l-float', amount: '500.00' }],
          lines: [{ account_id: GAS.id, debit: '4500.00' }, { account_id: 'acc-6110', debit: '500.00' }],
        },
        key,
      ),
    );
    expect(await screen.findByText('JV-000050: Owner ki OK ka intezar')).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Sort karein' })).not.toBeInTheDocument();
    await waitFor(() => expect(api.getToSort).toHaveBeenCalledTimes(2));
    for (const call of [api.getYears, api.getEntry, api.listEntries, api.getLinks, api.getChecks, api.getOpeningBalances]) expect(call).not.toHaveBeenCalled();
  });

  it('two opposite lines clear each other, without another account', async () => {
    vi.mocked(api.createSortEntry).mockResolvedValue({ ...SORTED, state: 'POSTED' });
    open('/accounts/to-sort', 'OWNER');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await userEvent.click(box(/Staff ko advance/));
    await userEvent.click(box(/Khula cash/));
    expect(screen.getByText('Yeh paisa asal mein kahan se aaya')).toBeInTheDocument();
    expect(sums()).toBe('Chuna 7,000 · Bataya 7,000 · Farq 0');
    await userEvent.click(screen.getByRole('button', { name: 'Aapas mein barabar karein' }));
    expect(screen.getByText(/aapas mein barabar hain: kisi khate ki zaroorat nahi/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Khata 1' })).not.toBeInTheDocument();
    expect(sums()).toBe('Gaya 3,000 · Aaya 3,000 · Farq 0');
    expect(screen.queryByText('Owner ki OK ke baad ginti hogi.')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Tafseel'), 'Wohi paisa');
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    await waitFor(() =>
      expect(api.createSortEntry).toHaveBeenCalledWith(
        { entry_date: '2027-01-05', narration: 'Wohi paisa', settles: [{ line_id: 'l-advance', amount: '3000.00' }, { line_id: 'l-in', amount: '3000.00' }], lines: [] },
        key,
      ),
    );
  });

  it('checks part amounts, the difference and the date before it asks the server', async () => {
    open('/accounts/to-sort', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await userEvent.click(box(/Gas cylinder/));
    const part = screen.getByLabelText(/Gas cylinder: kitna sort karna hai/);
    await userEvent.clear(part);
    await userEvent.type(part, '5000');
    fireEvent.change(screen.getByLabelText('Tareekh'), { target: { value: '2027-01-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save, Owner ko bhejein' }));
    expect(screen.getByText('Is line mein sirf 4,500 baqi hai.')).toBeInTheDocument();
    expect(screen.getByText('Khata chunein.')).toBeInTheDocument();
    expect(screen.getByText('Tareekh chuni hui line se pehle ki nahi ho sakti.')).toBeInTheDocument();
    await userEvent.clear(part);
    await userEvent.type(part, '1000');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Khata 1' }), GAS.id);
    await userEvent.clear(screen.getByLabelText('Raqam 1 (Rs)'));
    await userEvent.type(screen.getByLabelText('Raqam 1 (Rs)'), '900');
    await userEvent.type(screen.getByLabelText('Tafseel'), 'x');
    fireEvent.change(screen.getByLabelText('Tareekh'), { target: { value: '2027-01-03' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save, Owner ko bhejein' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Farq 0 hona chahiye');
    expect(api.createSortEntry).not.toHaveBeenCalled();
  });

  it('someone else was first: says what is left, keeps the form and reads the list again', async () => {
    vi.mocked(api.createSortEntry).mockRejectedValue(refuse(409, 'ALREADY_SORTED', { line_id: 'l-gas', left_amount: '1500.00' }));
    open('/accounts/to-sort', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await userEvent.click(box(/Gas cylinder/));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Khata 1' }), GAS.id);
    await userEvent.type(screen.getByLabelText('Tafseel'), 'Gas');
    vi.mocked(api.getToSort).mockResolvedValue({ ...TO_SORT, lines: [sortLine({ sorted_amount: '3000.00', left_amount: '1500.00' })] });
    await userEvent.click(screen.getByRole('button', { name: 'Save, Owner ko bhejein' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Ab baqi: Rs 1,500\. \(409 · ALREADY_SORTED\)/);
    await waitFor(() => expect(screen.getByLabelText(shortDays('02 Jan 2027, Gas cylinder'))).toHaveValue('Baqi 1,500'));
    expect(screen.getByLabelText('Tafseel')).toHaveValue('Gas');
  });

  const PART = { entry_date: '2027-01-02', narration: 'Gas', settles: [{ line_id: 'l-gas', amount: '1000.00' }], lines: [{ account_id: GAS.id, debit: '1000.00' }] };
  async function fillPart() {
    await userEvent.click(box(/Gas cylinder/));
    const part = screen.getByLabelText(/Gas cylinder: kitna sort karna hai/);
    await userEvent.clear(part);
    await userEvent.type(part, '1000');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Khata 1' }), GAS.id);
    await userEvent.type(screen.getByLabelText('Tafseel'), 'Gas');
  }
  async function toBankAndBack() {
    await userEvent.click(screen.getByRole('tab', { name: /^Bank/ }));
    await screen.findByRole('table', { name: 'To sort: Bank' });
    await userEvent.click(screen.getByRole('tab', { name: /^Cash/ }));
    await screen.findByRole('table', { name: 'To sort: Cash' });
  }
  const saveButton = () => screen.getByRole('button', { name: 'Save, Owner ko bhejein' });

  it('a save still running is not sent again after a change of the tab', async () => {
    let answer: (saved: typeof SORTED) => void = () => {};
    vi.mocked(api.createSortEntry).mockReturnValue(new Promise(resolve => (answer = resolve)));
    open('/accounts/to-sort', 'MANAGER');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await fillPart();
    await userEvent.click(saveButton());
    await toBankAndBack();
    expect(saveButton()).toBeDisabled();
    expect(box(/Gas cylinder/)).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: 'Sort karein' }));
    expect(api.createSortEntry).toHaveBeenCalledTimes(1);
    answer(SORTED);
    expect(await screen.findByText('JV-000050: Owner ki OK ka intezar')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Sort karein' })).not.toBeInTheDocument());
    expect(box(/Gas cylinder/)).toBeEnabled();
  });

  it('after a lost answer the same body goes with the same key, also after a change of the tab; a second part gets a new one', async () => {
    vi.mocked(api.createSortEntry).mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'x')).mockResolvedValue(SORTED);
    open('/accounts/to-sort', 'MANAGER');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await fillPart();
    await userEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('NETWORK_ERROR');
    await toBankAndBack();
    expect(screen.getByRole('alert')).toHaveTextContent('NETWORK_ERROR');
    await userEvent.click(saveButton());
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Sort karein' })).not.toBeInTheDocument());
    await fillPart();
    await userEvent.click(saveButton());
    await waitFor(() => expect(api.createSortEntry).toHaveBeenCalledTimes(3));
    const calls = vi.mocked(api.createSortEntry).mock.calls;
    expect(calls.map(([body]) => body)).toEqual([PART, PART, PART]);
    expect(calls[1]![1]).toBe(calls[0]![1]);
    expect(calls[2]![1]).not.toBe(calls[0]![1]);
  });

  it('a line without a narration shows its own remark, or nothing', async () => {
    vi.mocked(api.getToSort).mockResolvedValue({
      ...TO_SORT,
      lines: [sortLine({ narration: null }), sortLine({ line_id: 'l-hand', rule: null, kind: 'JOURNAL', remark: null, narration: 'Hath ki entry' }), sortLine({ line_id: 'l-none', rule: null, kind: 'JOURNAL', remark: null, narration: null })],
    });
    open('/accounts/to-sort', 'OWNER');
    const table = await screen.findByRole('table', { name: 'To sort: Cash' });
    expect(within(table).getByRole('row', { name: /Cash out/ })).toHaveTextContent('Gas cylinder');
    expect(within(table).getByRole('row', { name: /Hath ki entry/ })).toBeInTheDocument();
    expect(table).not.toHaveTextContent('null');
  });

  it('proposes today when the month of the line is locked: known to the Accountant, told by the server to the Manager', async () => {
    vi.mocked(api.getYears).mockResolvedValue(YEARS); // January is locked
    const first = open('/accounts/to-sort', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await userEvent.click(box(/Gas cylinder/));
    await waitFor(() => expect(screen.getByLabelText('Tareekh')).toHaveValue(karachiToday()));
    first.unmount();

    vi.mocked(api.getToSort).mockResolvedValue({ ...TO_SORT, lines: [sortLine({ date: '2020-01-02' })] });
    vi.mocked(api.createSortEntry).mockRejectedValue(refuse(409, 'MONTH_LOCKED'));
    open('/accounts/to-sort', 'MANAGER');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await userEvent.click(box(/Gas cylinder/));
    expect(screen.getByLabelText('Tareekh')).toHaveValue('2020-01-02');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Khata 1' }), GAS.id);
    await userEvent.type(screen.getByLabelText('Tafseel'), 'Gas');
    await userEvent.click(screen.getByRole('button', { name: 'Save, Owner ko bhejein' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/mahina band hai.*Tareekh aaj ki kar di gayi hai/);
    expect(screen.getByLabelText('Tareekh')).toHaveValue(karachiToday());
  });

  it('Bank has its own list, headings and form; the choice under Cash is kept', async () => {
    open('/accounts/to-sort', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'To sort: Cash' });
    await userEvent.click(box(/Gas cylinder/));
    await userEvent.click(screen.getByRole('tab', { name: 'Bank (1)' }));
    const table = await screen.findByRole('table', { name: 'To sort: Bank' });
    expect(within(table).getByRole('columnheader', { name: 'Kahan gaya?' })).toBeInTheDocument();
    expect(within(table).getByTestId('to-sort-total')).toHaveTextContent(/kahan gaya\?$/);
    expect(within(table).getByRole('link', { name: 'AE-000002' })).toHaveAttribute('href', '/accounts/entries?open=e-ae2');
    expect(screen.queryByRole('form', { name: 'Sort karein' })).not.toBeInTheDocument();
    await userEvent.click(box(/Wallet B/));
    expect(within(screen.getByRole('combobox', { name: 'Khata 1' })).queryByRole('option', { name: /Galle mein cash ka farq/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Cash (5)' }));
    await screen.findByRole('table', { name: 'To sort: Cash' });
    expect(box(/Gas cylinder/)).toBeChecked();
  });

  it('filters, CSV and more pages', async () => {
    vi.mocked(api.downloadToSortCsv).mockRejectedValue(refuse(400, 'REPORT_TOO_LARGE'));
    vi.mocked(api.getToSort).mockImplementation(async (_filters, page) => (page?.cursor ? { ...TO_SORT, lines: [sortLine({ line_id: 'l-next', remark: 'Agla safha' })] } : { ...TO_SORT, next_cursor: 'c1' }));
    open('/accounts/to-sort', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Load more lines' }));
    expect(await screen.findByRole('row', { name: /Agla safha/ })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Dikhayein'), 'ALL');
    fireEvent.change(screen.getByLabelText('Kab se'), { target: { value: '2027-01-02' } });
    await waitFor(() => expect(api.getToSort).toHaveBeenLastCalledWith({ account: 'CASH', state: 'ALL', from: '2027-01-02' }, { limit: 50 }));
    const calls = vi.mocked(api.getToSort).mock.calls.length;
    fireEvent.change(screen.getByLabelText('Kab tak'), { target: { value: '2027-01-01' } });
    expect(await screen.findByText(/"Kab se" ki tareekh/)).toBeInTheDocument();
    expect(api.getToSort).toHaveBeenCalledTimes(calls);
    await userEvent.click(screen.getByRole('button', { name: 'CSV (Excel)' }));
    expect(api.downloadToSortCsv).toHaveBeenCalledWith({ account: 'CASH', state: 'ALL', from: '2027-01-02' });
    expect(await screen.findByText(/5000 se zyada lines/)).toBeInTheDocument();
  });

  it('on a phone each line is one card with its own choice', async () => {
    stubMatchMedia({ wide: false, hover: false });
    open('/accounts/to-sort', 'MANAGER');
    const list = await screen.findByRole('list', { name: 'To sort: Cash' });
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(shortDays('Cash outGas cylinder2 Jan 2027 · 5 din purani · AE-000002Galle se gaya4,500Baqi 4,500'.replace('2 Jan', '02 Jan')));
    await userEvent.click(within(list).getByRole('checkbox', { name: /Gas cylinder/ }));
    expect(screen.getByRole('form', { name: 'Sort karein' })).toBeInTheDocument();
  });

  it('only a reader chooses nothing; empty, failed and no permission', async () => {
    const reader = open('/accounts/to-sort', 'ACCOUNTANT', ['accounts.ledger.view']);
    await screen.findByRole('table', { name: 'To sort: Cash' });
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    reader.unmount();
    vi.mocked(api.getToSort).mockResolvedValue({ totals: TO_SORT.totals.map(total => ({ ...total, lines: 0 })), lines: [], next_cursor: null });
    const empty = open('/accounts/to-sort', 'OWNER');
    expect(await screen.findByText('Kuch sort karna baqi nahi.')).toBeInTheDocument();
    empty.unmount();
    vi.mocked(api.getToSort).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    const failed = open('/accounts/to-sort', 'OWNER');
    expect(await screen.findByText('To sort ki list nahi khul saki')).toBeInTheDocument();
    failed.unmount();
    vi.mocked(api.getToSort).mockClear();
    open('/accounts/to-sort', 'CASHIER');
    expect(screen.getByText("You don't have access to To sort")).toBeInTheDocument();
    expect(api.getToSort).not.toHaveBeenCalled();
  });
});

describe('Checks', () => {
  it('names the one difference and opens it with both figures; the days without an entry say why', async () => {
    open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('1 farq mila: 6 January se, counter cash')).toBeInTheDocument();
    expect(api.getChecks).toHaveBeenCalledWith(karachiToday().slice(0, 7));
    const days = screen.getByRole('table', { name: 'Din ke hisab se' });
    const rows = within(days).getAllByRole('row').slice(1);
    expect(rows.map(row => within(row).getByRole('rowheader').textContent)).toEqual([shortDays('08 Jan 2027'), shortDays('07 Jan 2027'), shortDays('06 Jan 2027AE-000006'), shortDays('04 Jan 2027AE-000004')]);
    expect(rows[0]).toHaveTextContent('Abhi likha nahi gaya');
    expect(rows[3]).toHaveTextContent('BarabarBaad mein cancel: 1,250');
    const detailTable = screen.getByRole('table', { name: shortDays('06 Jan 2027, counter cash') });
    expect(detailTable).toHaveTextContent('Counter 1 ki ginti25,000Counter 2 ki ginti15,500Asal ginti, kul40,500Hisaab mein41,000Farq500');
    const pending = screen.getByRole('table', { name: 'Abhi likha nahi gaya' });
    expect(within(pending).getByRole('row', { name: /^07 Jan/ })).toHaveTextContent('Ab tak likh jana chahiye tha');
    expect(within(pending).getByRole('row', { name: /^08 Jan/ })).toHaveTextContent('Abhi khula haiDin band hoga to khud likha jayega');
    expect(screen.getByRole('table', { name: 'Poore hisaab ki jaanch' })).toHaveTextContent('To sort ki list aur us ke khateBarabarHar entry ke dono taraf ka totalBarabar');
  });

  it('CSV of the month on screen, and why it could not be made', async () => {
    vi.mocked(api.downloadChecksCsv).mockRejectedValue(refuse(409, 'NOT_SET_UP'));
    open('/accounts/checks', 'ACCOUNTANT');
    fireEvent.change(await screen.findByLabelText('Mahina'), { target: { value: '2027-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'CSV (Excel)' }));
    expect(api.downloadChecksCsv).toHaveBeenCalledWith('2027-01');
    expect(await screen.findByText('CSV nahi ban saki')).toBeInTheDocument();
  });

  it('the Owner runs the missing days; a copy of the server refuses', async () => {
    vi.mocked(api.runPosting).mockResolvedValueOnce({ posted: 1, nothing: 0, posted_events: 2, nothing_events: 0, pending_events: [], pending: [{ day_id: 'd-08', business_date: '2027-01-08', reason: 'DAY_OPEN' }], busy: false }).mockRejectedValueOnce(refuse(409, 'POSTING_OFF_HERE'));
    open('/accounts/checks', 'OWNER');
    await userEvent.click(await screen.findByRole('button', { name: 'Abhi chalayein' }));
    expect(api.runPosting).toHaveBeenCalledWith(key);
    expect(await screen.findByText('1 din aur 2 kaghaz likhe gaye')).toBeInTheDocument();
    await waitFor(() => expect(api.getChecks).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole('button', { name: 'Abhi chalayein' }));
    expect(await screen.findByText(/sirf restaurant ke asal server par/)).toBeInTheDocument();
  });

  it('the Accountant sees no names of riders and customers, in words, and has no "Abhi chalayein"', async () => {
    const gap = { ledger: '900.00', source: '700.00', difference: '200.00' };
    const back = { ledger: '100.00', source: '300.00', difference: '-200.00' };
    const day = checkedDay('2027-01-06', {
      rider_cash: { ...gap, equal: false, differing: [{ id: 'r-1', name: null, ...gap }] },
      customers: { ledger: '1000.00', source: '1000.00', difference: '0.00', equal: false, differing: [{ id: 'c-1', name: null, ...gap }, { id: 'c-2', name: null, ...back }] },
    });
    vi.mocked(api.getChecks).mockResolvedValue({ ...CHECKS, differences: 2, days: [day] });
    open('/accounts/checks', 'ACCOUNTANT');
    expect(await screen.findByText('3 farq mile. Sab se naya: 6 January se, riders')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Abhi chalayein' })).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Rider ke paas cash' })).toHaveTextContent('Rider 1700900200');
    expect(screen.getByText(/Riders ke naam yahan nahi dikhte/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Customers: Naam ka farq/ }));
    expect(screen.getByRole('table', { name: 'Customer' })).toHaveTextContent('Customer 1700900200Customer 2300100−200Kul, sab naam1,0001,0000');
    expect(screen.getByText(/Customers ke naam yahan nahi dikhte/)).toBeInTheDocument();
  });

  it('all equal is green, and a waiting day is not', async () => {
    vi.mocked(api.getChecks).mockResolvedValue(EQUAL_CHECKS);
    const equal = open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('Sab barabar')).toBeInTheDocument();
    equal.unmount();
    vi.mocked(api.getChecks).mockResolvedValue({ ...EQUAL_CHECKS, all_equal: false, pending: [{ ...CHECKS.pending[0]!, reason: 'MONTH_LOCKED' }] });
    open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('Jo likha gaya hai woh barabar hai, 1 din abhi likhe nahi gaye')).toBeInTheDocument();
    expect(screen.getByText(/Is ka mahina band hai: Owner mahina dobara khole/)).toBeInTheDocument();
  });

  it('another month; before the opening, before the set-up, failed and no permission', async () => {
    vi.mocked(api.getChecks).mockResolvedValue({ ...EQUAL_CHECKS, start_date: null, days: [] });
    const early = open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('Purane baqaye abhi save nahi hue')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Mahina'), { target: { value: '2027-02' } });
    await waitFor(() => expect(api.getChecks).toHaveBeenLastCalledWith('2027-02'));
    early.unmount();
    vi.mocked(api.getChecks).mockRejectedValue(refuse(409, 'NOT_SET_UP'));
    const before = open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('Hisaab abhi shuru nahi hua')).toBeInTheDocument();
    before.unmount();
    vi.mocked(api.getChecks).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    const failed = open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('Checks nahi khul sake')).toBeInTheDocument();
    failed.unmount();
    vi.mocked(api.getChecks).mockClear();
    open('/accounts/checks', 'MANAGER');
    expect(screen.getByText("You don't have access to Checks")).toBeInTheDocument();
    expect(api.getChecks).not.toHaveBeenCalled();
  });
});

describe('The older Accounting screens', () => {
  it('an automatic entry opens the day report of its day; its lines stay reachable', async () => {
    const auto = entry({ id: 'e-ae', number: 'AE-000001', kind: 'AUTO', state: 'POSTED', created_by_name: null, source_day_id: 'day-1' });
    vi.mocked(api.listAccounts).mockResolvedValue(ACCOUNTS);
    vi.mocked(api.listEntries).mockResolvedValue({ rows: [auto], nextCursor: null });
    vi.mocked(api.getEntry).mockResolvedValue(detail(auto));
    open('/accounts/entries', 'ACCOUNTANT');
    expect(await screen.findByRole('link', { name: 'AE-000001: day report' })).toHaveAttribute('href', '/pos/reports/day?day=day-1');
    await userEvent.click(screen.getByRole('button', { name: 'Lines dekhein: AE-000001' }));
    const dialog = await screen.findByRole('dialog', { name: /AE-000001/ });
    await userEvent.click(await within(dialog).findByRole('link', { name: /ki day report kholein/ }));
    expect(await screen.findByText('Day report page')).toBeInTheDocument();
  });

  it('a month with an open or unwritten day says why it cannot be locked', async () => {
    vi.mocked(api.getYears).mockResolvedValue({ ...YEARS, years: [{ ...YEAR, months: [{ ...FEBRUARY, unposted_days: 2, allowed: { lock: false, reopen: false } }] }] });
    open('/accounts/years', 'OWNER');
    expect(await screen.findByText('2 din abhi khula hai ya likha nahi gaya')).toBeInTheDocument();
  });

  it('the new refusals carry their days, amounts and dates', () => {
    expect(describeAccountsError(refuse(409, 'MONTH_HAS_UNPOSTED', { unposted_days: [{ business_date: '2027-01-30', reason: 'WAITING' }, { business_date: '2027-01-31', reason: 'DAY_OPEN' }] }))).toMatch(
      /Baqi din: 30 Jan 2027 \(likha nahi gaya\), 31 Jan 2027 \(khula hai\)\. \(409 · MONTH_HAS_UNPOSTED\)$/,
    );
    expect(describeAccountsError(refuse(409, 'SORT_BEFORE_LINE', { line_date: '2027-01-05' }))).toMatch(/Line ki tareekh: 05 Jan 2027\./);
    expect(describeAccountsError(refuse(409, 'LINE_IS_SORTED'))).toMatch(/Pehle us sort ki ulti entry karein/);
    expect(describeSortError(refuse(409, 'ENTRY_NOT_POSTED'))).toMatch(/ulti entry Owner ki OK ke intezar mein/);
  });
});
