import { apiClient, downloadCsv } from '../../lib/api-client';
import { getPage, queryString, type PageResult } from '../../lib/paging';
import { fetchBytes, uploadBytes } from '../../shared/files/file-transfer';
import type {
  Account,
  AccountInput,
  AccountPatch,
  Checks,
  ClosePreview,
  DecisionInput,
  EntryDetail,
  EntryFile,
  EntryFilters,
  EntryInput,
  EntryRow,
  Ledger,
  LedgerFilters,
  Links,
  LinkSource,
  OpeningBalances,
  OpeningInput,
  OpeningPreview,
  PostingRun,
  PurchaseTax,
  SortInput,
  SortPair,
  ToSortFilters,
  ToSortPage,
  TrialBalance,
  TrialBalanceFilters,
  Year,
  YearsAnswer,
} from './types';

/** Mahir 10.1 and 10.2 API client (docs/engineering/mahir-10.1-ledger-core-contract.md 7, 11; mahir-10.2-opening-balances-contract.md 9, 13). Every POST carries an `Idempotency-Key`. */
const BASE = '/api/accounts';
type Download = Promise<{ blob: Blob; filename: string }>;

const path = (...parts: string[]) => [BASE, ...parts.map(encodeURIComponent)].join('/');
const post = <T>(url: string, body: unknown, key: string) => apiClient.post<T>(url, body, { headers: { 'Idempotency-Key': key } });

/** The chart (`accounts.ledger.view`, `accounts.entry.record` for the form's lists, or `accounts.chart.manage`). Empty before the set-up. */
export function listAccounts(): Promise<Account[]> {
  return apiClient.get<Account[]>(path('accounts'));
}

export function downloadAccountsCsv(): Download {
  return downloadCsv(`${path('accounts')}/export.csv`, 'accounts.csv');
}

export function createAccount(input: AccountInput, key: string): Promise<Account> {
  return post<Account>(path('accounts'), input, key);
}

export function updateAccount(id: string, patch: AccountPatch): Promise<Account> {
  return apiClient.patch<Account>(path('accounts', id), patch);
}

/** Once per branch, Owner only: the chart and the first year from `startDate` (first day of a month). */
export function setUpAccounts(startDate: string, key: string): Promise<{ accounts: Account[]; years: Year[] }> {
  return post(path('setup'), { start_date: startDate }, key);
}

export function getYears(): Promise<YearsAnswer> {
  return apiClient.get<YearsAnswer>(path('years'));
}

export function createYear(startDate: string, key: string): Promise<Year> {
  return post<Year>(path('years'), { start_date: startDate }, key);
}

/** Mahir 10.4b: what "Mahina band karein" would write now, and what keeps the month open (`accounts.period.lock`). */
export function getClosePreview(id: string): Promise<ClosePreview> {
  return apiClient.get<ClosePreview>(`${path('months', id)}/close-preview`);
}

/** `acceptUncounted`: exactly the places without a count the Owner was shown (PKQ-261). */
export function lockMonth(id: string, acceptUncounted: readonly string[], key: string): Promise<Year> {
  return post<Year>(`${path('months', id)}/lock`, acceptUncounted.length > 0 ? { accept_uncounted: acceptUncounted } : {}, key);
}

export function reopenMonth(id: string, reason: string, key: string): Promise<Year> {
  return post<Year>(`${path('months', id)}/reopen`, { reason }, key);
}

/** The saved opening balances per account, or `entry: null` (`accounts.ledger.view` or `accounts.period.reopen`). */
export function getOpeningBalances(): Promise<OpeningBalances> {
  return apiClient.get<OpeningBalances>(path('opening-balances'));
}

/** The software's figures now and the accounts to type (`accounts.period.reopen`). */
export function getOpeningPreview(): Promise<OpeningPreview> {
  return apiClient.get<OpeningPreview>(`${path('opening-balances')}/preview`);
}

/** The first save, or with `replaces_entry_id` and `reason` the correction (`accounts.period.reopen`). */
export function saveOpeningBalances(input: OpeningInput, key: string): Promise<OpeningBalances> {
  return post<OpeningBalances>(path('opening-balances'), input, key);
}

/** All entries with `accounts.ledger.view`; with only `accounts.entry.record` the caller's own. */
export function listEntries(filters: EntryFilters, page: { limit?: number; cursor?: string | null } = {}): Promise<PageResult<EntryRow>> {
  return getPage<EntryRow>(`${path('entries')}${queryString({ ...filters, limit: page.limit, cursor: page.cursor })}`);
}

export function downloadEntriesCsv(filters: EntryFilters): Download {
  return downloadCsv(`${path('entries')}/export.csv${queryString({ ...filters })}`, 'accounting-entries.csv');
}

export function getEntry(id: string): Promise<EntryDetail> {
  return apiClient.get<EntryDetail>(path('entries', id));
}

export function createEntry(input: EntryInput, key: string): Promise<EntryDetail> {
  return post<EntryDetail>(path('entries'), input, key);
}

export function decideEntry(id: string, input: DecisionInput, key: string): Promise<EntryDetail> {
  return post<EntryDetail>(`${path('entries', id)}/decision`, input, key);
}

/** Answers the new reversal entry: dated today, or on the entry's own day while there are no opening balances (PKQ-259). */
export function reverseEntry(id: string, reason: string, key: string): Promise<EntryDetail> {
  return post<EntryDetail>(`${path('entries', id)}/reversal`, { reason }, key);
}

/** The file's bytes as the body, as the purchase bill's photos (same store and limits). */
export function uploadEntryFile(entryId: string, body: Blob, mediaType: string, key: string): Promise<EntryFile> {
  return uploadBytes<EntryFile>(`${path('entries', entryId)}/files`, body, mediaType, key);
}

export function fetchEntryFile(entryId: string, fileId: string): Promise<Blob> {
  return fetchBytes(path('entries', entryId, 'files', fileId));
}

export function getLedger(filters: LedgerFilters): Promise<Ledger> {
  return apiClient.get<Ledger>(`${path('ledger')}${queryString({ ...filters })}`);
}

export function downloadLedgerCsv(filters: LedgerFilters): Download {
  return downloadCsv(`${path('ledger')}/export.csv${queryString({ ...filters })}`, 'ledger.csv');
}

export function getTrialBalance(filters: TrialBalanceFilters): Promise<TrialBalance> {
  return apiClient.get<TrialBalance>(`${path('trial-balance')}${queryString({ ...filters })}`);
}

export function downloadTrialBalanceCsv(filters: TrialBalanceFilters): Download {
  return downloadCsv(`${path('trial-balance')}/export.csv${queryString({ ...filters })}`, 'trial-balance.csv');
}

/* Mahir 10.3, entries from the counter (docs/engineering/mahir-10.3-counter-entries-contract.md 8, 14). */

/** Every expense head and every online or bank method with its account (`accounts.ledger.view` or `accounts.chart.manage`). */
export function getLinks(): Promise<Links> {
  return apiClient.get<Links>(path('links'));
}

/** `null` takes the link off. Answers every link (`accounts.chart.manage`). */
export function setLink(source: LinkSource, id: string, accountId: string | null): Promise<Links> {
  return apiClient.put<Links>(path('links', source === 'HEAD' ? 'heads' : 'methods', id), { account_id: accountId });
}

/** What the software could not place (`accounts.ledger.view`, or `accounts.entry.record`: PKQ-260). */
export function getToSort(filters: ToSortFilters, page: { limit?: number; cursor?: string | null } = {}): Promise<ToSortPage> {
  return apiClient.get<ToSortPage>(`${path('to-sort')}${queryString({ ...filters, limit: page.limit, cursor: page.cursor })}`);
}

export function downloadToSortCsv(filters: ToSortFilters): Download {
  return downloadCsv(`${path('to-sort')}/export.csv${queryString({ ...filters })}`, 'to-sort.csv');
}

export function createSortEntry(input: SortInput, key: string): Promise<EntryDetail> {
  return post<EntryDetail>(path('to-sort', 'entries'), input, key);
}

/** Lines that are very likely the same money (Mahir 10.4b; rights as `getToSort`); a person confirms them with `createSortEntry`. */
export function getSortPairs(): Promise<SortPair[]> {
  return apiClient.get<SortPair[]>(path('to-sort', 'pairs'));
}

/** Is the tax on supplier bills claimed back (Mahir 10.4b; `accounts.ledger.view`)? */
export function getPurchaseTax(): Promise<PurchaseTax> {
  return apiClient.get<PurchaseTax>(path('purchase-tax'));
}

/** Owner only (`accounts.period.reopen`); touches only bills written after it. */
export function setPurchaseTax(claimedBack: boolean): Promise<PurchaseTax> {
  return apiClient.put<PurchaseTax>(path('purchase-tax'), { claimed_back: claimedBack });
}

/** `month`: YYYY-MM (`accounts.ledger.view`). */
export function getChecks(month: string): Promise<Checks> {
  return apiClient.get<Checks>(`${path('checks')}${queryString({ month })}`);
}

/** The days of the month with their differences, without names. */
export function downloadChecksCsv(month: string): Download {
  return downloadCsv(`${path('checks')}/export.csv${queryString({ month })}`, `checks-${month}.csv`);
}

/** "Abhi chalayein": what the worker does each minute (`accounts.chart.manage`). */
export function runPosting(key: string): Promise<PostingRun> {
  return post<PostingRun>(path('posting', 'run'), {}, key);
}
