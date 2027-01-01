import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { ApiError } from '../../../lib/api-client';
import type { PermissionCode, Role } from '../../../lib/auth-types';
import { karachiToday } from '../../../lib/format';
import { IDEMPOTENCY_KEY_PATTERN } from '../../../lib/idempotency';
import { renderWithAuth } from '../../../test/auth';
import { pinToday, shortDays } from '../../../test/dates';
import { stubMatchMedia } from '../../../test/media';
import * as api from '../api';
import { AutomaticEntriesPage, ChecksPage, EntriesPage, ToSortPage, YearsPage } from '..';
import { describeAccountsError } from '../messages';
import type { Checks, EntryRow, SourceRef } from '../types';
import {
  checkedDay, CLOSE_PREVIEW, COUNTER_ACCOUNTS, detail, DUE_LEFT, entry, EQUAL_CHECKS, FEBRUARY, FIGURES, JANUARY, KITCHEN, LINKS, MONTH_CLOSE, namedPaper, PAIR, pendingPaper, PURCHASE_CHECKS, REVERSED_PAIR, SAVED, STORE_2, TAX, TO_SORT, TO_SORT_BANK, UNCOUNTED_PREVIEW,
  YEAR, YEARS,
} from './fixtures';

/* Mahir 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3 to 6; pictures Tax, Checks2, Pairs, MonthClose). */
vi.mock('../api');
vi.mock('../../../lib/nav-badges', async original => ({ ...(await original<object>()), setNavBadge: vi.fn() }));

const refuse = (status: number, code: string, details: Record<string, unknown> = {}) => new ApiError(status, code, `${code} text`, undefined, { error: code, ...details });
const key = expect.stringMatching(IDEMPOTENCY_KEY_PATTERN);

function Elsewhere() {
  const { pathname, search } = useLocation();
  return <p>Page {pathname + search}</p>;
}
function open(route: string, role: Role, permissions?: PermissionCode[]) {
  return renderWithAuth(
    <Routes>
      <Route path="/accounts/automatic" element={<AutomaticEntriesPage />} />
      <Route path="/accounts/to-sort" element={<ToSortPage />} />
      <Route path="/accounts/checks" element={<ChecksPage />} />
      <Route path="/accounts/entries" element={<EntriesPage />} />
      <Route path="/accounts/years" element={<YearsPage />} />
      <Route path="*" element={<Elsewhere />} />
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
  vi.mocked(api.getSortPairs).mockResolvedValue([PAIR]);
  vi.mocked(api.getChecks).mockResolvedValue(PURCHASE_CHECKS);
  vi.mocked(api.getPurchaseTax).mockResolvedValue(TAX);
  vi.mocked(api.getClosePreview).mockResolvedValue(CLOSE_PREVIEW);
});
afterEach(() => {
  window.localStorage.clear();
  vi.resetAllMocks();
});

describe('Automatic entries, tab Kharid ka tax', () => {
  it('the Owner changes it; it says that only new bills change, and shows what stands to be claimed', async () => {
    vi.mocked(api.setPurchaseTax).mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'x')).mockResolvedValue({ ...TAX, claimed_back: false, changed_by: 'Imran Ahmed', changed_at: '2027-01-01T06:00:00.000Z' });
    open('/accounts/automatic', 'OWNER');
    await userEvent.click(screen.getByRole('tab', { name: 'Kharid ka tax' }));
    expect(await screen.findByRole('radio', { name: 'Haan, wapas lena hai' })).toBeChecked();
    expect(screen.getByText(/Tabdeeli sirf naye bills par lagegi/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ab tak jama tax, wapas lena hai: 37,500' })).toBeInTheDocument();
    expect(screen.getByText('Shuru se yehi hai, abhi tak kisi ne nahi badla.')).toBeInTheDocument();
    const live = screen.getByRole('table', { name: /ab khud chalti hain/ });
    for (const name of ['Supplier ka bill', 'Maal lete waqt diya paisa', 'Supplier ko payment', 'Cheque', 'Maal wapas kiya', 'Zaya maal', 'Mahine ki ginti']) expect(within(live).getByRole('rowheader', { name })).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save karein' });
    expect(save).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Nahi' }));
    // The other tab loses nothing.
    await userEvent.click(screen.getByRole('tab', { name: 'Kya kahan jata hai' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Kharid ka tax' }));
    expect(await screen.findByRole('radio', { name: 'Nahi' })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('NETWORK_ERROR');
    await userEvent.click(screen.getByRole('button', { name: 'Save karein' }));
    expect(await screen.findByText(shortDays('Aakhri tabdeeli: Imran Ahmed, 01 Jan 2027'))).toBeInTheDocument();
    expect(vi.mocked(api.setPurchaseTax).mock.calls).toEqual([[false], [false]]);
    expect(screen.getByRole('button', { name: 'Save karein' })).toBeDisabled();
  });

  it('the Accountant reads it; the Manager does not see the page; without the ledger right there is no such tab', async () => {
    const reader = open('/accounts/automatic?tab=tax', 'ACCOUNTANT');
    expect(await screen.findByRole('radio', { name: 'Nahi' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save karein' })).not.toBeInTheDocument();
    expect(screen.getByText('Yeh setting sirf Owner badal sakta hai.')).toBeInTheDocument();
    reader.unmount();
    vi.mocked(api.getPurchaseTax).mockClear();
    const manager = open('/accounts/automatic?tab=tax', 'MANAGER');
    expect(screen.getByText("You don't have access to Automatic entries")).toBeInTheDocument();
    manager.unmount();
    open('/accounts/automatic?tab=tax', 'MANAGER', ['accounts.chart.manage']);
    expect(screen.queryByRole('tab', { name: 'Kharid ka tax' })).not.toBeInTheDocument();
    const late = within(screen.getByRole('table', { name: 'Kharid aur stock' })).getByRole('row', { name: /^Shuru ka stock jo baad mein likha/ });
    expect([...late.children].map(cell => cell.textContent)).toEqual(['Shuru ka stock jo baad mein likha', 'Stock', 'Owner ka lagaya hua paisa', 'Mahina band karte waqt']);
    expect(api.getPurchaseTax).not.toHaveBeenCalled();
  });

  it('before the set-up and when it cannot be read', async () => {
    vi.mocked(api.getPurchaseTax).mockRejectedValue(refuse(409, 'NOT_SET_UP'));
    const early = open('/accounts/automatic?tab=tax', 'OWNER');
    expect(await screen.findByText('Hisaab abhi shuru nahi hua')).toBeInTheDocument();
    early.unmount();
    vi.mocked(api.getPurchaseTax).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    open('/accounts/automatic?tab=tax', 'OWNER');
    expect(await screen.findByText('Kharid ka tax nahi khul saka')).toBeInTheDocument();
  });
});

describe('To sort, the proposed pairs', () => {
  const SORT = detail(entry({ id: 'e-60', number: 'JV-000060', kind: 'SORT', state: 'WAITING', narration: 'Ek hi paisa' }));
  const BODY = {
    entry_date: '2027-01-04', narration: 'Cash out aur Supplier ko payment ek hi paisa hai: SP-000058, Supplier A',
    settles: [{ line_id: 'l-out', amount: '12000.00' }, { line_id: 'l-sp', amount: '12000.00' }], lines: [],
  };
  const yes = () => screen.getByRole('button', { name: /^Haan, barabar/ });

  it('the Manager confirms one: both lines in one entry, waiting for the Owner; nothing he may not read is asked', async () => {
    vi.mocked(api.createSortEntry).mockResolvedValue(SORT);
    open('/accounts/to-sort', 'MANAGER');
    expect(await screen.findByRole('heading', { name: 'Yeh do ek hi lagte hain (1)' })).toBeInTheDocument();
    expect(screen.getByTestId('sort-pair')).toHaveTextContent(
      shortDays('Galle se nikla03 Jan 2027 · Cash outWajah: Supplier ko diyaSupplier ko mila04 Jan 2027 · Payment SP-000058Supplier A · Galla seDono mein raqam 12,000Owner ki OK ke baad ginti hogi.Haan, barabar'),
    );
    vi.mocked(api.getSortPairs).mockResolvedValue([]);
    await userEvent.click(yes());
    expect(api.createSortEntry).toHaveBeenCalledWith(BODY, key);
    expect(await screen.findByText('JV-000060: Owner ki OK ka intezar')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Yeh do ek hi/ })).not.toBeInTheDocument());
    expect(api.getToSort).toHaveBeenCalledTimes(2);
    for (const call of [api.getYears, api.getEntry, api.listEntries, api.getChecks, api.getOpeningBalances]) expect(call).not.toHaveBeenCalled();
  });

  it('a save still running is not sent again after a change of the tab; the same body keeps its key until it is saved', async () => {
    let fail: (error: unknown) => void = () => {};
    vi.mocked(api.createSortEntry).mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject))).mockResolvedValue({ ...SORT, state: 'POSTED' });
    open('/accounts/to-sort', 'OWNER');
    await screen.findByTestId('sort-pair');
    expect(screen.queryByText('Owner ki OK ke baad ginti hogi.')).not.toBeInTheDocument();
    await userEvent.click(yes());
    await userEvent.click(screen.getByRole('tab', { name: /^Bank/ }));
    expect(screen.queryByTestId('sort-pair')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: /^Cash/ }));
    expect(yes()).toBeDisabled();
    fail(new ApiError(0, 'NETWORK_ERROR', 'x'));
    expect(await screen.findByRole('alert')).toHaveTextContent('NETWORK_ERROR');
    await userEvent.click(yes());
    expect(await screen.findByText(/^JV-000060: Hisaab mein lag gayi/)).toBeInTheDocument();
    const calls = vi.mocked(api.createSortEntry).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
  });

  it('a locked day: the entry goes to today after a second press; someone else was first: the list is read again', async () => {
    vi.mocked(api.createSortEntry).mockRejectedValueOnce(refuse(409, 'MONTH_LOCKED')).mockRejectedValueOnce(refuse(409, 'ALREADY_SORTED'));
    const old = { ...PAIR, lines: PAIR.lines.map(line => ({ ...line, date: '2020-01-02' })) as unknown as typeof PAIR.lines };
    vi.mocked(api.getSortPairs).mockResolvedValue([old]);
    open('/accounts/to-sort', 'ACCOUNTANT');
    await screen.findByTestId('sort-pair');
    await userEvent.click(yes());
    expect(await screen.findByRole('alert')).toHaveTextContent(/Ab entry aaj ki tareekh mein lagegi/);
    await userEvent.click(yes());
    expect(vi.mocked(api.createSortEntry).mock.calls.map(([body]) => body.entry_date)).toEqual(['2020-01-02', karachiToday()]);
    expect(await screen.findByText('Yeh do ab barabar nahi ho sakte')).toBeInTheDocument();
    await waitFor(() => expect(api.getSortPairs).toHaveBeenCalledTimes(2));
  });

  it('a payment with its own reversal; only a reader has no button; a failed reading leaves the list', async () => {
    vi.mocked(api.getSortPairs).mockResolvedValue([REVERSED_PAIR]);
    const reader = open('/accounts/to-sort', 'ACCOUNTANT', ['accounts.ledger.view']);
    expect(await screen.findByTestId('sort-pair')).toHaveTextContent(shortDays('Payment ulti hui05 Jan 2027 · Ulti entry, SP-000060Supplier B · Galle meinSupplier ko mila04 Jan 2027 · Payment SP-000060Supplier B · Galla se'));
    expect(screen.queryByRole('button', { name: /^Haan, barabar/ })).not.toBeInTheDocument();
    reader.unmount();
    vi.mocked(api.getSortPairs).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    open('/accounts/to-sort', 'OWNER');
    expect(await screen.findByText('Barabar lagne wali lines nahi khul sakin')).toBeInTheDocument();
    expect(await screen.findByRole('table', { name: 'To sort: Cash' })).toBeInTheDocument();
  });

  it('a pair that was also chosen for the form leaves the form when it is confirmed', async () => {
    vi.mocked(api.getToSort).mockResolvedValue({ ...TO_SORT, lines: [...TO_SORT.lines, ...PAIR.lines] });
    vi.mocked(api.createSortEntry).mockResolvedValue({ ...SORT, state: 'POSTED' });
    open('/accounts/to-sort', 'OWNER');
    const table = await screen.findByRole('table', { name: 'To sort: Cash' });
    await userEvent.click(within(table).getByRole('checkbox', { name: /Supplier ko payment/ }));
    expect(screen.getByRole('form', { name: 'Sort karein' })).toBeInTheDocument();
    await userEvent.click(yes());
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Sort karein' })).not.toBeInTheDocument());
  });
});

describe('Checks, suppliers and stock', () => {
  it('goes by calendar day, opens a difference with both figures, and names late, unwritten and unrated papers', async () => {
    open('/accounts/checks', 'ACCOUNTANT');
    expect(await screen.findByText('2 farq mile. Sab se naya: 6 January se, suppliers')).toBeInTheDocument();
    const days = screen.getByRole('table', { name: 'Din ke hisab se' });
    expect(within(days).getAllByRole('columnheader').map(head => head.textContent)).toEqual(['Din', 'Sale', 'Counter cash', 'Payment', 'Riders', 'Customers', 'Due orders', 'Suppliers', 'Stock']);
    const rows = within(days).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent(shortDays('07 Jan 2027Koi business day nahiAbhi nahiAbhi nahi'));
    expect(rows[1]).toHaveTextContent('Farq 2,000Barabar');
    expect(rows[2]).toHaveTextContent(shortDays('05 Jan 2027Koi business day nahiBarabarFarq −500'));
    expect(rows[3]).toHaveTextContent('Barabar1 kaghaz der se aayaBarabar1 kaghaz der se aaya');
    expect(screen.getByRole('table', { name: 'Supplier' })).toHaveTextContent('SupplierHisaab meinSupplier ki list meinFarqSupplier B20,50018,5002,000Kul, sab suppliers64,70062,7002,000');
    await userEvent.click(screen.getByRole('button', { name: shortDays('05 Jan 2027, Stock: Farq −500, tafseel dekhein') }));
    expect(screen.getByRole('heading', { name: shortDays('05 Jan 2027, stock') })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Stock, us din ka' })).toHaveTextContent('Kharid (tax ke baghair)9,8009,8000Supplier ko wapas000Zaya maal0500−500');

    expect(screen.getByRole('table', { name: 'Kharid ke kaghaz jo abhi nahi likhe gaye' })).toHaveTextContent(shortDays('Bill GR-000230, Supplier C07 Jan 2027Abhi baari aani hai, ek minute mein likha jayega'));
    expect(screen.getByRole('table', { name: 'Zaya maal jis ka rate nahi' })).toHaveTextContent(shortDays('Item AWST-00000305 Jan 20272 kgKuch nahi likhaIs ki kharid ka rate likhein'));
    const late = screen.getByRole('table', { name: 'Kaghaz jo der se aaye' });
    expect(within(late).getByRole('row', { name: /GR-000212/ })).toHaveTextContent(shortDays('04 Jan 202702 Feb 2027'));
    expect(within(late).getByRole('link', { name: 'AE-000031' })).toHaveAttribute('href', '/accounts/entries?open=e-late');
    expect(screen.getByRole('table', { name: 'January 2027 ke aakhir ka stock' })).toHaveTextContent('560,000Mahina band karte waqt stock560,000Farq0Stock value report (sirf maloomat)558,000');
  });

  it('print has the same words as the screen for a date without a business day', async () => {
    open('/accounts/checks', 'ACCOUNTANT');
    await screen.findByRole('table', { name: 'Din ke hisab se' });
    let printed: string[] = [];
    vi.spyOn(window, 'print').mockImplementation(() => {
      const row = [...document.querySelectorAll('tr')].filter(entry => entry.textContent?.startsWith(shortDays('07 Jan 2027'))).at(-1)!;
      printed = [...row.children].map(cell => cell.textContent ?? '');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Print / PDF' }));
    await waitFor(() => expect(printed).toEqual([shortDays('07 Jan 2027'), '', ...Array<string>(6).fill('Koi business day nahi'), 'Abhi nahi', 'Abhi nahi']));
  });

  type Party = [id: string, difference: string];
  const owed = (date: string, ...parties: Party[]) => ({
    date,
    suppliers: {
      ledger: '0.00', source: '0.00', difference: `${parties.reduce((sum, [, amount]) => sum + Number(amount), 0).toFixed(2)}`, equal: parties.length === 0,
      differing: parties.map(([id, difference]) => ({ id, name: `Supplier ${id}`, ledger: difference, source: '0.00', difference })),
    },
  });
  /** A month with suppliers only; the server counts every unequal day. */
  const owing = (month: string, start: string, ...days: ReturnType<typeof owed>[]): Checks => ({
    ...EQUAL_CHECKS, month, start_date: start, days: [], stock: days.map(({ date }) => ({ ...EQUAL_CHECKS.stock[0]!, date })), suppliers: days,
    differences: days.filter(day => !day.suppliers.equal).length, all_equal: false,
  });
  const supplierCells = () => within(screen.getByRole('table', { name: 'Din ke hisab se' })).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[1]!.textContent);

  it('a balance that goes on differing is one difference: named with its first day, quieter afterwards, never equal', async () => {
    vi.mocked(api.getChecks).mockResolvedValue(owing('2027-01', '2027-01-01', owed('2027-01-05'), owed('2027-01-06', ['B', '150.00']), owed('2027-01-07', ['B', '150.00']), owed('2027-01-08', ['B', '150.00'])));
    open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('1 farq mila: 6 January se, suppliers')).toBeInTheDocument();
    expect(supplierCells()).toEqual([shortDays('Wahi farq, 06 Jan 2027 se'), shortDays('Wahi farq, 06 Jan 2027 se'), 'Farq 150', 'Barabar']);
    // Its first day is open by itself; a later day opens too.
    expect(screen.getByRole('heading', { name: shortDays('06 Jan 2027, suppliers') })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: shortDays('08 Jan 2027, Suppliers: Wahi farq, 06 Jan 2027 se, tafseel dekhein') }));
    expect(screen.getByRole('heading', { name: shortDays('08 Jan 2027, suppliers') })).toBeInTheDocument();
    expect(api.getChecks).toHaveBeenCalledTimes(1);
  });

  it('per name, not per total: another supplier with the same or the opposite amount and a changed amount are new', async () => {
    vi.mocked(api.getChecks).mockResolvedValue(
      owing('2027-01', '2027-01-01', owed('2027-01-05', ['A', '150.00']), owed('2027-01-06', ['B', '150.00']), owed('2027-01-07', ['B', '150.00'], ['C', '-150.00']), owed('2027-01-08', ['B', '200.00'], ['C', '-150.00']), owed('2027-01-09')),
    );
    open('/accounts/checks', 'OWNER');
    // A, B, C, and B with its new amount; the last one was put right on the 9th.
    expect(await screen.findByText('4 farq mile. Sab se naya: 8 January, suppliers')).toBeInTheDocument();
    expect(supplierCells()).toEqual(['Barabar', shortDays('Naya farq 200Wahi farq, 07 Jan 2027 se'), shortDays('Naya farq −150Wahi farq, 06 Jan 2027 se'), 'Farq 150', 'Farq 150']);
  });

  it('a difference that was put right says until when', async () => {
    vi.mocked(api.getChecks).mockResolvedValue(owing('2027-01', '2027-01-01', owed('2027-01-05', ['A', '10.00']), owed('2027-01-06', ['A', '10.00']), owed('2027-01-07')));
    open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('1 farq mila: 5 January se 6 January tak, suppliers')).toBeInTheDocument();
  });

  it('on the first day of a later month the month before is asked: the same, or new; without an answer only what is known', async () => {
    // The page opens on the running month: February 2027, so its dates are of this year.
    pinToday('2027-02-02');
    const february = owing('2027-02', '2027-01-01', owed('2027-02-01', ['A', '10.00']), owed('2027-02-02', ['A', '10.00']));
    const answer = (before: Checks | null) => vi.mocked(api.getChecks).mockImplementation(async month => {
      if (month !== '2027-01') return february;
      if (!before) throw refuse(500, 'INTERNAL_ERROR');
      return before;
    });
    answer(owing('2027-01', '2027-01-01', owed('2027-01-30'), owed('2027-01-31', ['A', '10.00'])));
    const same = open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('1 farq mila: pichle mahine se, suppliers')).toBeInTheDocument();
    expect(supplierCells()).toEqual(['Wahi farq, pichle mahine se', 'Wahi farq, pichle mahine se']);
    expect(screen.getByRole('heading', { name: '01 Feb, suppliers' })).toBeInTheDocument();
    same.unmount();
    answer(owing('2027-01', '2027-01-01', owed('2027-01-31', ['A', '20.00'])));
    const fresh = open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('1 farq mila: 1 February se, suppliers')).toBeInTheDocument();
    fresh.unmount();
    // The same amount under another name is another difference.
    answer(owing('2027-01', '2027-01-01', owed('2027-01-31', ['B', '10.00'])));
    const other = open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('1 farq mila: 1 February se, suppliers')).toBeInTheDocument();
    expect(supplierCells()).toEqual(['Wahi farq, 01 Feb se', 'Farq 10']);
    other.unmount();
    answer(null);
    open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('1 farq mila: mahine ke shuru se, suppliers')).toBeInTheDocument();
    expect(supplierCells()).toEqual(['Wahi farq, mahine ke shuru se', 'Farq 10']);
  });

  it('the counter cash goes on as one total: a changed total is new, also over the end of a month', async () => {
    pinToday('2027-02-02');
    const till = (date: string, difference: string) => checkedDay(date, { counter_cash: { ledger: difference, source: '0.00', difference, counters: [] } });
    const month = (name: string, count: number, ...days: ReturnType<typeof till>[]): Checks => ({ ...EQUAL_CHECKS, month: name, days, suppliers: [], stock: [], differences: count, all_equal: false });
    const january = month('2027-01', 3, till('2027-01-28', '0.00'), till('2027-01-29', '500.00'), till('2027-01-30', '500.00'), till('2027-01-31', '300.00'));
    vi.mocked(api.getChecks).mockImplementation(async asked => (asked === '2027-01' ? january : month('2027-02', 2, till('2027-02-01', '300.00'), till('2027-02-02', '300.00'))));
    const cells = () => within(screen.getByRole('table', { name: 'Din ke hisab se' })).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[1]!.textContent);
    open('/accounts/checks', 'ACCOUNTANT');
    expect(await screen.findByText('1 farq mila: pichle mahine se, counter cash')).toBeInTheDocument();
    expect(cells()).toEqual(['Wahi farq, pichle mahine se', 'Wahi farq, pichle mahine se']);
    fireEvent.change(screen.getByLabelText('Mahina'), { target: { value: '2027-01' } });
    expect(await screen.findByText('2 farq mile. Sab se naya: 31 January se, counter cash')).toBeInTheDocument();
    expect(cells()).toEqual(['Farq 300', 'Wahi farq, 29 Jan se', 'Farq 500', 'Barabar']);
    let printed = 0;
    vi.spyOn(window, 'print').mockImplementation(() => {
      printed = screen.getAllByText('Wahi farq, 29 Jan se').length;
    });
    await userEvent.click(screen.getByRole('button', { name: 'Print / PDF' }));
    await waitFor(() => expect(printed).toBe(2));
  });

  it('riders and customers go on in the same way; sale stays per day; print says the same', async () => {
    const gap = { ledger: '700.00', source: '500.00', difference: '200.00' };
    const both = (id: string) => ({ ...gap, equal: false, differing: [{ id, name: null, ...gap }] });
    const day = (date: string) => checkedDay(date, { rider_debt: both('r-1'), customers: both('c-1'), sales: { ...gap, cancelled_later: '0.00' } });
    vi.mocked(api.getChecks).mockResolvedValue({ ...EQUAL_CHECKS, days: [day('2027-01-05'), day('2027-01-06')], suppliers: [], stock: [], differences: 6, all_equal: false });
    const words = () => screen.getAllByText(shortDays('Wahi farq, 05 Jan 2027 se')).length;
    let printed = 0;
    vi.spyOn(window, 'print').mockImplementation(() => {
      printed = words();
    });
    open('/accounts/checks', 'ACCOUNTANT');
    // Two sales, one rider, one customer.
    expect(await screen.findByText('4 farq mile. Sab se naya: 6 January, sale')).toBeInTheDocument();
    const row = within(screen.getByRole('table', { name: 'Din ke hisab se' })).getByRole('row', { name: new RegExp(`^${shortDays('06 Jan 2027')}`) });
    expect(within(row).getAllByRole('cell').map(cell => cell.textContent).slice(0, 5)).toEqual(['Farq 200', 'Barabar', 'Barabar', shortDays('Wahi farq, 05 Jan 2027 se'), shortDays('Wahi farq, 05 Jan 2027 se')]);
    expect(words()).toBe(2);
    await userEvent.click(screen.getByRole('button', { name: 'Print / PDF' }));
    await waitFor(() => expect(printed).toBe(4));
  });

  it('Due orders (PKQ-266): the cell is red, opens both figures and a lasting difference counts once, on paper too', async () => {
    const lost = { ledger: '1650.00', source: '1980.00', difference: '-330.00' };
    vi.mocked(api.getChecks).mockResolvedValue({
      ...EQUAL_CHECKS, days: [checkedDay('2027-01-04'), checkedDay('2027-01-05', { due_orders: lost }), checkedDay('2027-01-06', { due_orders: lost }), checkedDay('2027-01-07', { due_orders: null })],
      suppliers: [], stock: [], differences: 2, all_equal: false,
    });
    const since = shortDays('Wahi farq, 05 Jan 2027 se');
    let printed = 0;
    vi.spyOn(window, 'print').mockImplementation(() => {
      printed = screen.getAllByText(since).length;
    });
    open('/accounts/checks', 'ACCOUNTANT');
    expect(await screen.findByText('1 farq mila: 5 January se, due orders')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Din ke hisab se' });
    expect(within(table).getAllByRole('columnheader').map(head => head.textContent)).toEqual(['Din', 'Sale', 'Counter cash', 'Payment', 'Riders', 'Customers', 'Due orders', 'Suppliers', 'Stock']);
    expect(within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[5]!.textContent)).toEqual(['Abhi nahi', since, 'Farq −330', 'Barabar']);
    expect(screen.getByRole('table', { name: shortDays('05 Jan 2027, due orders') })).toHaveTextContent('Due orders ka paisa, din ke aakhir meinRsDue orders ki list mein1,980Hisaab mein1,650Farq−330');
    await userEvent.click(screen.getByRole('button', { name: 'Print / PDF' }));
    await waitFor(() => expect(printed).toBe(2));
  });

  it('opening stock that a closed month does not hold: named with what to do, never green on top, on paper too', async () => {
    vi.mocked(api.getChecks).mockResolvedValue({ ...EQUAL_CHECKS, all_equal: false, unbooked_opening: [{ item_name: 'Item A', location_name: 'Store 2', date: '2027-01-20', quantity: '20.000000', unit: 'KG' }] });
    const shown = open('/accounts/checks', 'ACCOUNTANT');
    const table = await screen.findByRole('table', { name: 'Shuru ka stock jo hisaab mein nahi laga' });
    const cells = [['Item', 'Jagah', 'Din', 'Kitna'], ['Item A', 'Store 2', shortDays('20 Jan 2027'), '20 kg']];
    const read = (from: Element) => [...from.querySelectorAll('tr')].map(row => [...row.children].map(cell => cell.textContent));
    expect(read(table)).toEqual(cells);
    expect(screen.getByText('Owner yeh mahina dobara khol kar band kare, phir theek ho jayega.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/^Shuru ka stock jo hisaab mein nahi laga$/);
    expect(screen.queryByText('Sab barabar')).not.toBeInTheDocument();
    let printed: unknown;
    vi.spyOn(window, 'print').mockImplementation(() => {
      const heading = [...document.querySelectorAll('h2')].find(entry => entry.textContent === 'Shuru ka stock jo hisaab mein nahi laga. Owner yeh mahina dobara khol kar band kare, phir theek ho jayega.');
      printed = heading && read(heading.parentElement!);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Print / PDF' }));
    await waitFor(() => expect(printed).toEqual(cells));
    shown.unmount();
    vi.mocked(api.getChecks).mockResolvedValue(EQUAL_CHECKS);
    open('/accounts/checks', 'ACCOUNTANT');
    expect(await screen.findByText('Sab barabar')).toBeInTheDocument();
    expect(screen.queryByText(/Shuru ka stock jo/)).not.toBeInTheDocument();
  });

  it('without differences the papers not written yet are named on top, never green', async () => {
    vi.mocked(api.getChecks).mockResolvedValue({ ...PURCHASE_CHECKS, differences: 0, suppliers: [], stock: [], pending_events: [namedPaper(), namedPaper({ source_id: 'w-1', kind: 'WASTAGE', number: 'WST-000009', supplier_name: null, reason: 'NO_YEAR' })] });
    open('/accounts/checks', 'OWNER');
    expect(await screen.findByText('Jo likha gaya hai woh barabar hai, 2 kaghaz abhi likhe nahi gaye')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Zaya maal WST-000009/ })).toHaveTextContent('Is tareekh ka financial saal nahi bana');
  });
});

describe('Years & months, closing a month', () => {
  const dialogOf = () => screen.findByRole('dialog', { name: 'February 2027 band karein' });
  const openClose = async (role: Role, permissions?: PermissionCode[]) => {
    open('/accounts/years', role, permissions);
    await userEvent.click(await screen.findByRole('button', { name: 'Mahina band karein: February 2027' }));
    return dialogOf();
  };
  const CLOSER: PermissionCode[] = ['accounts.ledger.view', 'accounts.period.lock'];

  it('shows the food cost, stock without a rate and the places; the Owner ticks for exactly those places', async () => {
    vi.mocked(api.getClosePreview).mockResolvedValueOnce({ ...UNCOUNTED_PREVIEW, uncounted: [STORE_2] }).mockResolvedValue(UNCOUNTED_PREVIEW);
    vi.mocked(api.lockMonth).mockRejectedValueOnce(refuse(409, 'MONTH_COUNT_MISSING', { places: [STORE_2, KITCHEN] })).mockRejectedValueOnce(refuse(409, 'TRY_AGAIN')).mockResolvedValue(YEAR);
    const dialog = await openClose('OWNER');
    const figures = await within(dialog).findByRole('table', { name: 'Khane ki laagat, February 2027' });
    expect(figures).toHaveTextContent(
      'Mahine ke shuru mein stock620,000+ Kharid (tax ke baghair)1,130,000− Supplier ko wapas45,000− Zaya maal18,000− Mahine ke aakhir mein stock (ginti)560,000Khane mein istemal1,127,000Istemal hua1,098,000Stock adjustments9,000Ginti ke farq20,000+ Zaya maal18,000Khane ki kul laagat1,145,000',
    );
    expect(within(dialog).getByRole('table', { name: 'Stock jis ka rate nahi' })).toHaveTextContent('Item BStore 26 kgLaagat mein nahi gina');
    const lock = within(dialog).getByRole('button', { name: 'Mahina band karein' });
    expect(lock).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /Mujhe pata hai ke Store 2 ki ginti poori nahi/ }));
    await userEvent.click(lock);
    expect(api.lockMonth).toHaveBeenLastCalledWith('m-2', ['loc-2'], key);
    // One more place meanwhile: named, and the tick is given again.
    expect(await within(dialog).findByText(/Jagah: Store 2 aur Kitchen\. \(409 · MONTH_COUNT_MISSING\)/)).toBeInTheDocument();
    const again = await within(dialog).findByRole('checkbox', { name: /Store 2 aur Kitchen ki ginti poori nahi/ });
    expect(again).not.toBeChecked();
    const places = within(dialog).getByRole('table', { name: 'Jagah jin ki ginti poori nahi' });
    expect(within(places).getByRole('row', { name: /Store 2/ })).toHaveTextContent(shortDays('1428 Feb 2027 ki ginti nahi hui'));
    expect(within(places).getByRole('row', { name: /Kitchen/ })).toHaveTextContent('3Ginti khuli hai, post nahi hui');
    expect(within(dialog).getByRole('button', { name: 'Mahina band karein' })).toBeDisabled();
    await userEvent.click(again);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mahina band karein' }));
    expect(await within(dialog).findByText(/Chand second baad dobara karein\. \(409 · TRY_AGAIN\)/)).toBeInTheDocument();
    expect(again).toBeChecked();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mahina band karein' }));
    expect(await screen.findByText('February 2027 band ho gaya')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(vi.mocked(api.lockMonth).mock.calls.at(-1)).toEqual(['m-2', ['loc-2', 'loc-k'], key]);
  });

  it('Due orders still unpaid (PKQ-265; picture MonthDue): named with their total and the way to them; the month closes all the same', async () => {
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...CLOSE_PREVIEW, due_orders: DUE_LEFT });
    vi.mocked(api.lockMonth).mockResolvedValue(YEAR);
    const dialog = await openClose('OWNER');
    const section = await within(dialog).findByRole('region', { name: '3 Due orders ke paise abhi baqi hain: Rs 4,850' });
    const table = within(section).getByRole('table');
    expect(within(table).getAllByRole('row').map(row => [...row.children].map(cell => cell.textContent))).toEqual([
      ['Order ka din', 'Order', 'Naam', 'Phone', 'Due mein kis ne dala', 'Baqi Rs'],
      [shortDays('12 Jan 2027'), '#1042', 'Customer A', '0300-0000001', 'Cashier 1', '1,850'],
      [shortDays('27 Feb 2027'), '#1391', 'Customer B', '', 'Cashier 2', '2,400'],
      [shortDays('28 Feb 2027'), '#1467', 'Customer C', '0300-0000003', 'Cashier 1', '600'],
      ['Kul', '4,850'],
    ]);
    expect(section).toHaveTextContent('Mahina phir bhi band ho sakta hai. Yeh orders Due mein hi rahenge. Jab paisa aayega to usi mahine ke hisaab mein lagega jis mein aaya.');
    expect(section).not.toHaveTextContent('ijazat nahi');
    expect(within(section).getByRole('link', { name: 'Due orders kholein' })).toHaveAttribute('href', '/pos?view=due');
    // It asks for nothing: no tick, and the same request as without them.
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mahina band karein' }));
    expect(api.lockMonth).toHaveBeenCalledExactlyOnceWith('m-2', [], key);
  });

  it('one Due order; none, or a locked month: no section; a blocked month does not say that it can be closed', async () => {
    const section = (dialog: HTMLElement) => within(dialog).queryByRole('region', { name: /ke paise abhi baqi/ });
    const again = async (patch: Partial<typeof CLOSE_PREVIEW>) => {
      vi.mocked(api.getClosePreview).mockResolvedValue({ ...CLOSE_PREVIEW, ...patch });
      const shown = open('/accounts/years', 'OWNER');
      await userEvent.click(await screen.findByRole('button', { name: 'Mahina band karein: February 2027' }));
      const dialog = await dialogOf();
      await within(dialog).findByText(/^Band hone ke baad is mahine mein/);
      return { dialog, close: shown.unmount };
    };
    const one = await again({ due_orders: { count: 1, total: '600.00', rows: DUE_LEFT.rows.slice(2) } });
    expect(section(one.dialog)).toHaveAccessibleName('1 Due order ke paise abhi baqi hain: Rs 600');
    one.close();
    const none = await again({});
    expect(section(none.dialog)).toBeNull();
    none.close();
    const locked = await again({ status: 'LOCKED', blocked_by: ['MONTH_LOCKED'], can_lock: false, due_orders: DUE_LEFT });
    expect(section(locked.dialog)).toBeNull();
    locked.close();
    const blocked = await again({ blocked_by: ['MONTH_NOT_OVER'], can_lock: false, due_orders: DUE_LEFT });
    expect(section(blocked.dialog)).toHaveTextContent('Yeh orders Due mein hi rahenge.');
    expect(section(blocked.dialog)).not.toHaveTextContent('Mahina phir bhi band ho sakta hai');
  });

  it('Due orders with a place not counted: only the Owner reads that the month can still be closed', async () => {
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...UNCOUNTED_PREVIEW, due_orders: DUE_LEFT });
    for (const [role, rights, said] of [['OWNER', undefined, true], ['ACCOUNTANT', CLOSER, false]] as const) {
      const shown = open('/accounts/years', role, rights ? [...rights] : undefined);
      await userEvent.click(await screen.findByRole('button', { name: 'Mahina band karein: February 2027' }));
      const section = await within(await dialogOf()).findByRole('region', { name: /ke paise abhi baqi/ });
      expect(section.textContent!.includes('Mahina phir bhi band ho sakta hai')).toBe(said);
      shown.unmount();
    }
  });

  it('a login without one of the two rights sees the amounts, no names and no link; 200 orders are all there', async () => {
    const rows = Array.from({ length: 200 }, (_, n) => ({ ...DUE_LEFT.rows[0]!, order_id: `o-${n}`, order_number: 2000 + n, customer_name: null, customer_phone: null, due: '100.00' }));
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...CLOSE_PREVIEW, due_orders: { count: 200, total: '20000.00', rows } });
    for (const right of ['customer.view', 'pos.order.view'] as const) {
      const shown = open('/accounts/years', 'ACCOUNTANT', [...CLOSER, right]);
      await userEvent.click(await screen.findByRole('button', { name: 'Mahina band karein: February 2027' }));
      const section = await within(await dialogOf()).findByRole('region', { name: '200 Due orders ke paise abhi baqi hain: Rs 20,000' });
      expect(within(section).getAllByRole('row')).toHaveLength(202);
      expect(within(section).getByRole('region', { name: 'Due orders, list' })).toHaveAttribute('tabindex', '0');
      expect(section).toHaveTextContent('Customers ke naam yahan nahi dikhte: aap ke login ko customers dekhne ki ijazat nahi.');
      expect(within(section).queryByRole('link')).not.toBeInTheDocument();
      shown.unmount();
    }
  });

  it('a tick given while the places are read again holds only for the places it was given for', async () => {
    let arrive: (preview: typeof UNCOUNTED_PREVIEW) => void = () => undefined;
    vi.mocked(api.getClosePreview).mockResolvedValueOnce({ ...UNCOUNTED_PREVIEW, uncounted: [STORE_2] }).mockImplementation(() => new Promise(done => { arrive = done; }));
    vi.mocked(api.lockMonth).mockRejectedValueOnce(refuse(409, 'MONTH_COUNT_MISSING', { places: [STORE_2, KITCHEN] }));
    const dialog = await openClose('OWNER');
    const tick = () => within(dialog).findByRole('checkbox', { name: /Mujhe pata hai/ });
    await userEvent.click(await tick());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mahina band karein' }));
    await waitFor(() => expect(api.getClosePreview).toHaveBeenCalledTimes(2));
    await userEvent.click(await tick());
    expect(await tick()).toBeChecked();
    arrive(UNCOUNTED_PREVIEW);
    expect(await within(dialog).findByRole('checkbox', { name: /Store 2 aur Kitchen/ })).not.toBeChecked();
    expect(within(dialog).getByRole('button', { name: 'Mahina band karein' })).toBeDisabled();
    expect(api.lockMonth).toHaveBeenCalledTimes(1);
  });

  it('who is not the Owner has no tick and no button while a place is missing; with every place counted he locks', async () => {
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...UNCOUNTED_PREVIEW, can_lock: false });
    vi.mocked(api.lockMonth).mockResolvedValue(YEAR);
    const first = await openClose('ACCOUNTANT', CLOSER);
    expect(await within(first).findByText('Sirf Owner band kar sakta hai')).toBeInTheDocument();
    expect(within(first).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(first).queryByRole('button', { name: 'Mahina band karein' })).not.toBeInTheDocument();
    await userEvent.click(within(first).getByRole('button', { name: 'Cancel' }));
    vi.mocked(api.getClosePreview).mockResolvedValue(CLOSE_PREVIEW);
    await userEvent.click(screen.getByRole('button', { name: 'Mahina band karein: February 2027' }));
    await userEvent.click(await within(await dialogOf()).findByRole('button', { name: 'Mahina band karein' }));
    expect(api.lockMonth).toHaveBeenCalledWith('m-2', [], key);
  });

  it('says in words what keeps it open instead of the button, and that a copy does not lock', async () => {
    vi.mocked(api.getClosePreview).mockResolvedValue({
      ...CLOSE_PREVIEW, can_lock: false, blocked_by: ['MONTH_HAS_WAITING', 'MONTH_HAS_UNPOSTED', 'EARLIER_MONTH_OPEN'], waiting_entries: 2, earlier_month: '2027-01-01',
      unposted_days: [{ day_id: 'd-1', business_date: '2027-02-27', reason: 'DAY_OPEN' }], unposted_events: [pendingPaper({ event_date: '2027-02-26' })],
    });
    const dialog = await openClose('OWNER');
    const why = await within(dialog).findByRole('list', { name: 'Mahina abhi kyun band nahi hota' });
    for (const text of ['2 entry Owner ki OK ke intezar mein', shortDays('Din 27 Feb 2027: Din band hoga to khud likha jayega'), shortDays('Bill GR-000230, 26 Feb 2027'), 'pehle January 2027 band karein']) expect(why).toHaveTextContent(text);
    expect(within(dialog).queryByRole('button', { name: 'Mahina band karein' })).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...CLOSE_PREVIEW, can_lock: false });
    await userEvent.click(screen.getByRole('button', { name: 'Mahina band karein: February 2027' }));
    expect(await within(await dialogOf()).findByText(/sirf restaurant ke asal server par band hota hai/)).toBeInTheDocument();
  });

  it('a month before the books has no figures and is locked as before; locked by someone else meanwhile closes the question', async () => {
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...CLOSE_PREVIEW, figures: null });
    vi.mocked(api.lockMonth).mockRejectedValue(refuse(409, 'MONTH_STATE_CHANGED'));
    const dialog = await openClose('OWNER');
    expect(await within(dialog).findByText(/purane baqaye se pehle ka hai/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('table')).not.toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mahina band karein' }));
    expect(await screen.findByText('Pehle hi ho chuka')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('the part of returned goods the supplier did not credit is its own line', async () => {
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...CLOSE_PREVIEW, figures: { ...CLOSE_PREVIEW.figures!, returned_lost: '30.00' } });
    const dialog = await openClose('OWNER');
    expect(await within(dialog).findByRole('row', { name: /^\+ Wapsi mein jo supplier ne kam diya/ })).toHaveTextContent('30');
  });

  /* docs/engineering/late-opening-stock-contract.md 7 (PKQ-267, PKQ-268). */
  const shownWith = async (patch: Partial<typeof CLOSE_PREVIEW>, role: Role = 'OWNER') => {
    vi.mocked(api.getClosePreview).mockResolvedValue({ ...CLOSE_PREVIEW, ...patch });
    const shown = open('/accounts/years', role, role === 'OWNER' ? undefined : CLOSER);
    await userEvent.click(await screen.findByRole('button', { name: 'Mahina band karein: February 2027' }));
    const dialog = await dialogOf();
    await within(dialog).findByText(/^Band hone ke baad is mahine mein/);
    return { dialog, unmount: shown.unmount };
  };
  const figuresWith = (patch: Partial<typeof FIGURES>) => ({ figures: { ...FIGURES, ...patch } });
  const before = (first: HTMLElement, second: HTMLElement) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
  const BELOW = 'Khane ka kharcha minus mein hai. Aakhri stock, shuru ke stock aur kharid se zyada nikal raha hai.';
  const REASONS = ['Kisi supplier ka bill nahi likha gaya', 'Ginti mein maal zyada likha gaya', 'Stock adjustment se maal barhaya gaya', 'Kisi item ka rate badla'];

  it('Due orders: one line first in the window, above what blocks the month; none without them or when the month is locked', async () => {
    const line = (dialog: HTMLElement) => within(dialog).queryByText(/List neeche hai\.$/);
    const three = await shownWith({ due_orders: DUE_LEFT, blocked_by: ['MONTH_NOT_OVER'], can_lock: false });
    expect(line(three.dialog)).toHaveTextContent(/^3 Due orders ke paise abhi baqi hain\. List neeche hai\.$/);
    expect(before(line(three.dialog)!, within(three.dialog).getByRole('list', { name: 'Mahina abhi kyun band nahi hota' }))).toBe(true);
    expect(before(line(three.dialog)!, within(three.dialog).getByRole('region', { name: /^3 Due orders/ }))).toBe(true);
    expect(line(three.dialog)!.previousElementSibling).toBeNull();
    three.unmount();
    const one = await shownWith({ due_orders: { count: 1, total: '600.00', rows: DUE_LEFT.rows.slice(2) } });
    expect(line(one.dialog)).toHaveTextContent(/^1 Due order ke paise abhi baqi hain\. List neeche hai\.$/);
    one.unmount();
    for (const patch of [{}, { status: 'LOCKED', blocked_by: ['MONTH_LOCKED'], can_lock: false, due_orders: DUE_LEFT } as const]) {
      const none = await shownWith(patch as Partial<typeof CLOSE_PREVIEW>);
      expect(line(none.dialog)).toBeNull();
      none.unmount();
    }
  });

  it('opening stock written late has its row after the purchases, only when there is some', async () => {
    const some = await shownWith(figuresWith({ late_opening: '10000.00' }));
    const names = (dialog: HTMLElement) => within(within(dialog).getByRole('table', { name: 'Khane ki laagat, February 2027' })).getAllByRole('rowheader').map(row => row.textContent);
    expect(names(some.dialog).slice(1, 4)).toEqual(['+ Kharid (tax ke baghair)', '+ Shuru ka stock jo baad mein likha', '− Supplier ko wapas']);
    expect(within(some.dialog).getByRole('row', { name: /^\+ Shuru ka stock jo baad mein likha/ })).toHaveTextContent('10,000');
    some.unmount();
    expect(names((await shownWith({})).dialog)).not.toContain('+ Shuru ka stock jo baad mein likha');
  });

  it('food used below zero: a warning with the usual reasons right above the figures; the month closes all the same', async () => {
    vi.mocked(api.lockMonth).mockResolvedValue(YEAR);
    for (const [patch, warned] of [[{ food_used: '0.00' }, false], [{ food_used: '0.00', other_used: '-500.00' }, false], [{ food_used: '-0.01', food_cost: '17999.99' }, true]] as const) {
      const { dialog, unmount } = await shownWith(figuresWith(patch));
      expect(within(dialog).queryByText(BELOW) !== null).toBe(warned);
      if (!warned) { unmount(); continue; }
      const reasons = within(dialog).getByRole('list', { name: 'Khane ka kharcha minus mein kyun' });
      expect(within(reasons).getAllByRole('listitem').map(item => item.textContent)).toEqual(REASONS);
      expect(reasons.previousElementSibling).toHaveTextContent(/^Aam wajah:$/);
      expect(reasons.nextElementSibling).toHaveTextContent(/^Pehle yeh dekh lein\. Mahina phir bhi band ho sakta hai\.$/);
      const table = within(dialog).getByRole('table', { name: 'Khane ki laagat, February 2027' });
      expect(table.parentElement!.previousElementSibling).toBe(reasons.parentElement);
      expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Mahina band karein' }));
      expect(api.lockMonth).toHaveBeenCalledExactlyOnceWith('m-2', [], key);
      unmount();
    }
  });

  it('the warning waits while an entry is missing or an earlier month is open; who cannot close does not read that he can', async () => {
    const minus = figuresWith({ food_used: '-10000.00' });
    for (const [patch, said] of [[{ blocked_by: ['MONTH_HAS_UNPOSTED'], can_lock: false }, null], [{ blocked_by: ['MONTH_NOT_OVER', 'EARLIER_MONTH_OPEN'], can_lock: false, earlier_month: '2027-01-01' }, null],
      [{ blocked_by: ['MONTH_NOT_OVER'], can_lock: false }, 'Pehle yeh dekh lein.'], [{ can_lock: false }, 'Pehle yeh dekh lein.'], [{ uncounted: [STORE_2], needs_owner: true, can_lock: false }, 'Pehle yeh dekh lein.']] as [Partial<typeof CLOSE_PREVIEW>, string | null][]) {
      const { dialog, unmount } = await shownWith({ ...minus, ...patch }, 'ACCOUNTANT');
      expect(within(dialog).queryByText(/^Pehle yeh dekh lein\./)?.textContent ?? null).toBe(said);
      expect(within(dialog).queryByText(BELOW) !== null).toBe(said !== null);
      unmount();
    }
  });

  it('a saved month below zero: badge in the list, the notice with one more reason and the way to put it right', async () => {
    const close = { ...MONTH_CLOSE, uncounted: [], figures: { ...FIGURES, food_used: '-10000.00', food_cost: '8000.00' } };
    vi.mocked(api.getYears).mockResolvedValue({ ...YEARS, years: [{ ...YEAR, months: [{ ...JANUARY, close }, FEBRUARY] }] });
    const shown = open('/accounts/years?month=m-1', 'OWNER');
    const dialog = await screen.findByRole('dialog', { name: 'January 2027: khane ki laagat' });
    expect(within(dialog).getByText(BELOW)).toBeInTheDocument();
    const reasons = within(dialog).getByRole('list', { name: 'Khane ka kharcha minus mein kyun' });
    expect(within(reasons).getAllByRole('listitem').map(item => item.textContent)).toEqual([...REASONS, 'Shuru ka stock hisaab shuru hone ke baad likha gaya tha']);
    expect(reasons.nextElementSibling).toHaveTextContent(/^Pehle wajah theek karein, phir Owner mahina dobara khole aur band kare\.$/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Wapas' }));
    expect(screen.getByRole('row', { name: /January 2027/ })).toHaveTextContent('January 2027BandKharcha minus mein8,000');
    shown.unmount();
    // Such stock is in this close already: it stands in the table and is no reason.
    vi.mocked(api.getYears).mockResolvedValue({ ...YEARS, years: [{ ...YEAR, months: [{ ...JANUARY, close: { ...close, figures: { ...close.figures, late_opening: '250.00' } } }, FEBRUARY] }] });
    const taken = open('/accounts/years?month=m-1', 'OWNER');
    const held = await screen.findByRole('dialog', { name: 'January 2027: khane ki laagat' });
    expect(within(held).getByRole('row', { name: /^\+ Shuru ka stock jo baad mein likha/ })).toHaveTextContent('250');
    expect(within(within(held).getByRole('list', { name: 'Khane ka kharcha minus mein kyun' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(REASONS);
    taken.unmount();
    vi.mocked(api.getYears).mockResolvedValue({ ...YEARS, years: [{ ...YEAR, months: [{ ...JANUARY, close: { ...close, figures: { ...FIGURES, food_used: '0.00', other_used: '-5.00' } } }, FEBRUARY] }] });
    open('/accounts/years?month=m-1', 'OWNER');
    expect(within(await screen.findByRole('dialog', { name: 'January 2027: khane ki laagat' })).queryByText(BELOW)).not.toBeInTheDocument();
    expect(screen.queryByText('Kharcha minus mein')).not.toBeInTheDocument();
  });

  it('the list: food cost and "Ginti poori nahi" of locked months, what is not written of open ones; a failed preview', async () => {
    const months = [{ ...JANUARY, close: MONTH_CLOSE }, { ...FEBRUARY, unposted_days: 1, unposted_events: 3, allowed: { lock: false, reopen: false } }];
    vi.mocked(api.getYears).mockResolvedValue({ ...YEARS, years: [{ ...YEAR, months }] });
    vi.mocked(api.getClosePreview).mockRejectedValue(refuse(500, 'INTERNAL_ERROR'));
    open('/accounts/years', 'OWNER');
    const table = await screen.findByRole('table', { name: 'Mahine' });
    expect(within(table).getByRole('row', { name: /January 2027/ })).toHaveTextContent('January 2027BandGinti poori nahi1,145,000');
    expect(within(table).getByRole('row', { name: /February 2027/ })).toHaveTextContent('Abhi nahi1 din abhi khula hai ya likha nahi gaya, 3 kaghaz abhi likhe nahi gaye Kya baqi hai');
    await userEvent.click(within(table).getByRole('button', { name: 'Khane ki laagat dekhein: January 2027, 1,145,000' }));
    const figures = screen.getByRole('dialog', { name: 'January 2027: khane ki laagat' });
    expect(figures).toHaveTextContent('Imran Ahmed ne 05 Feb 2027');
    expect(within(figures).getByRole('link', { name: 'AE-000040' })).toHaveAttribute('href', '/accounts/entries?open=e-close');
    expect(within(figures).getByRole('table', { name: 'Jagah jin ki ginti poori nahi' })).toHaveTextContent('Store 2');
    await userEvent.click(within(figures).getByRole('button', { name: 'Wapas' }));
    await userEvent.click(within(table).getByRole('button', { name: 'Kya baqi hai: February 2027' }));
    expect(await screen.findByText('Mahine ki laagat nahi khul saki')).toBeInTheDocument();
  });

  it('?month= opens the month of an automatic entry; the Accountant only reads it', async () => {
    vi.mocked(api.getYears).mockResolvedValue({ ...YEARS, years: [{ ...YEAR, months: [{ ...JANUARY, close: MONTH_CLOSE, allowed: { lock: false, reopen: false } }, FEBRUARY] }] });
    const closed = open('/accounts/years?month=m-1', 'ACCOUNTANT');
    const dialog = await screen.findByRole('dialog', { name: 'January 2027: khane ki laagat' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Wapas' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    closed.unmount();
    open('/accounts/years?month=m-2', 'ACCOUNTANT');
    expect(await screen.findByText(/khane ki laagat mahina band karte waqt banti hai/)).toBeInTheDocument();
    expect(api.getClosePreview).not.toHaveBeenCalled();
  });

  it('the refusals name papers, places and the earlier month', () => {
    expect(describeAccountsError(refuse(409, 'MONTH_HAS_UNPOSTED', { unposted_days: [], unposted_events: [pendingPaper(), pendingPaper({ kind: 'SUPPLIER_OPENING', number: null })] }))).toMatch(/Baqi kaghaz: Bill GR-000230, Supplier ka purana baqaya\./);
    expect(describeAccountsError(refuse(409, 'EARLIER_MONTH_OPEN', { earlier_month: '2027-01-01' }))).toMatch(/Baqi: January 2027\./);
  });
});

describe('Entries, the paper of an automatic entry', () => {
  const REFS: [SourceRef['kind'], string, string][] = [
    ['RECEIPT', 'purchase bill', '/stock/purchase-bills?open=x-1'],
    ['PURCHASE_RETURN', 'purchase return', '/stock/purchase-returns?open=x-1'],
    ['SUPPLIER_PAYMENT', 'supplier payment', '/supplier-payments?open=x-1'],
    ['SUPPLIER', 'supplier ka hisaab', '/supplier-balances/x-1'],
    ['WASTAGE', 'wastage', '/stock/wastage?open=x-1'],
    ['MONTH', 'mahine ki laagat', '/accounts/years?month=x-1'],
    ['POS_DAY', 'day report', '/pos/reports/day?day=x-1'],
  ];
  const auto = (kind: SourceRef['kind']): EntryRow => entry({ id: `e-${kind}`, number: `AE-${kind}`, kind: 'AUTO', state: 'POSTED', created_by_name: null, source_ref: { kind, id: 'x-1' } });

  it('opens each kind for the Owner, and only what the Accountant may read', async () => {
    vi.mocked(api.listEntries).mockResolvedValue({ rows: REFS.map(([kind]) => auto(kind)), nextCursor: null });
    const owner = open('/accounts/entries', 'OWNER');
    await screen.findByTestId('entry-AE-RECEIPT');
    for (const [kind, label, to] of REFS) expect(screen.getByRole('link', { name: `AE-${kind}: ${label}` })).toHaveAttribute('href', to);
    owner.unmount();
    vi.mocked(api.getEntry).mockResolvedValue(detail(auto('WASTAGE')));
    open('/accounts/entries', 'ACCOUNTANT');
    await screen.findByTestId('entry-AE-RECEIPT');
    expect(screen.queryByRole('link', { name: /AE-WASTAGE/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'AE-RECEIPT: purchase bill' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'AE-WASTAGE' }));
    const dialog = await screen.findByRole('dialog', { name: /AE-WASTAGE/ });
    expect(await within(dialog).findByText('Khud bani')).toBeInTheDocument();
    expect(within(dialog).queryByText('Kis se bani')).not.toBeInTheDocument();
  });

  it('the lines stay reachable and lead to the paper', async () => {
    vi.mocked(api.listEntries).mockResolvedValue({ rows: [auto('SUPPLIER_PAYMENT')], nextCursor: null });
    vi.mocked(api.getEntry).mockResolvedValue(detail(auto('SUPPLIER_PAYMENT')));
    open('/accounts/entries', 'ACCOUNTANT');
    await userEvent.click(await screen.findByRole('button', { name: 'Lines dekhein: AE-SUPPLIER_PAYMENT' }));
    await userEvent.click(await screen.findByRole('link', { name: 'supplier payment kholein' }));
    expect(await screen.findByText('Page /supplier-payments?open=x-1')).toBeInTheDocument();
  });
});
