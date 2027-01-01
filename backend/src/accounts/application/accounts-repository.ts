import type { AuthContext } from '../../auth/context.js';
import type { PostingStore } from './counter-posting.js';
import type { Page } from '../../platform/validation/paging.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import type { FileUpload, ServableFile } from '../../platform/files/file-routes.js';
import type {
  Account, AccountInput, AccountListQuery, AccountPatch, DecisionInput, EntryDetailData, EntryFile, EntryFilters, EntryInput, EntryRecord,
  Ledger, LedgerQuery, TrialBalance, TrialBalanceQuery, YearData, YearsData,
} from '../domain/ledger.js';
import type { Links, LinkSource, SortInput, ToSortCursor, ToSortFilters, ToSortLine, ToSortPage } from '../domain/counter.js';
import type { Checks, ClosePreviewData, PurchaseTax, SortPair } from '../domain/stock-entries.js';
import type { OpeningBalances, OpeningInput, OpeningPreview } from '../domain/opening.js';

/** The caller's Idempotency-Key and the request hash. */
export interface EntryRetry { key: string; hash: string }
/** `own`: only the entries the caller wrote (no accounts.ledger.view; PKQ-192 Q-16 a). */
export interface EntryScope { own: boolean }
export interface EntryPageQuery extends EntryFilters { limit: number; cursor?: [string, string] | undefined }
export type ToSortPageQuery = ToSortFilters & { limit: number; cursor?: ToSortCursor | undefined };
/** Whose names the caller may see in the checks. */
export interface CheckNames { customers: boolean; riders: boolean }
export interface ServableEntryFile extends ServableFile { entry_number: string }

/**
 * Mahir 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 4, 7): every method works on the caller's branch
 * (`auth.branchId`); null = missing or of another branch. An entry, decision or reversal written under an
 * Idempotency-Key the caller used before answers the first record's present view (409 IDEMPOTENCY_CONFLICT for
 * another body). The database guards repeat every rule and write the audit rows.
 */
export interface AccountsRepository extends PostingStore {
  listAccounts(query: AccountListQuery, auth: AuthContext): Promise<Account[]>;
  /** Throws 409 NOT_SET_UP, ACCOUNT_CODE_EXISTS, ACCOUNT_NAME_EXISTS; 400 MONEY_KIND_NOT_ALLOWED. */
  createAccount(input: AccountInput, auth: AuthContext): Promise<Account>;
  /** Throws 409 ACCOUNT_CODE_EXISTS, ACCOUNT_NAME_EXISTS, ACCOUNT_IN_USE, SYSTEM_ACCOUNT; 400 MONEY_KIND_NOT_ALLOWED. */
  updateAccount(id: string, patch: AccountPatch, auth: AuthContext): Promise<Account | null>;
  /** The chart and the first year (start date to the next 30 June), once per branch. Throws 409 ALREADY_SET_UP. */
  setup(startDate: string, auth: AuthContext): Promise<{ accounts: Account[]; years: YearData[] }>;
  years(auth: AuthContext): Promise<YearsData>;
  /** The year after the last one. Throws 409 NOT_SET_UP, YEAR_OVERLAP; 400 YEAR_NOT_NEXT. */
  createYear(startDate: string, auth: AuthContext): Promise<YearData>;
  /**
   * LOCK posts the food cost of the month and locks it (10.4b); `acceptUncounted`: the places the Owner locks without a count.
   * Throws 409 MONTH_STATE_CHANGED, YEAR_CLOSED, MONTH_NOT_OVER, MONTH_HAS_WAITING, MONTH_HAS_UNPOSTED, EARLIER_MONTH_OPEN,
   * MONTH_COUNT_MISSING, TRY_AGAIN, MONTH_BEFORE_START; 403 for a reopening, or places accepted, by anyone but an Owner.
   */
  setMonthState(monthId: string, action: 'LOCK' | 'REOPEN', reason: string | null, auth: AuthContext, acceptUncounted?: readonly string[]): Promise<YearData | null>;
  /** Null when the month is missing or of another branch. Throws 409 NOT_SET_UP. */
  closePreview(monthId: string, auth: AuthContext): Promise<ClosePreviewData | null>;
  /** Mahir 10.4b (PKQ-256). Throws 409 NOT_SET_UP. */
  purchaseTax(auth: AuthContext): Promise<PurchaseTax>;
  /** The choice in force again writes nothing. Throws 409 NOT_SET_UP; 403 for anyone but an Owner. */
  setPurchaseTax(claimedBack: boolean, auth: AuthContext): Promise<PurchaseTax>;
  /** Throws 404 ACCOUNT_NOT_FOUND, PARTY_NOT_FOUND; 409 MONTH_LOCKED, NO_YEAR, YEAR_CLOSED, ACCOUNT_INACTIVE, ACCOUNT_NOT_BY_HAND; 400 ENTRY_NOT_BALANCED, PARTY_REQUIRED. */
  createEntry(input: EntryInput, retry: EntryRetry, auth: AuthContext): Promise<EntryDetailData>;
  /** Mahir 10.2: the live opening entry per account and the start day; both null before the set-up. */
  openingBalances(auth: AuthContext): Promise<OpeningBalances>;
  /** The software's figures as of a new cut-off, read in one snapshot. Throws 409 NOT_SET_UP, NO_YEAR (no month is open). */
  openingPreview(auth: AuthContext): Promise<OpeningPreview>;
  /** Reads the figures again with the same cut-off and saves only the same ones. Throws the codes of contract 10.2 section 9. */
  saveOpening(input: OpeningInput, retry: EntryRetry, auth: AuthContext): Promise<OpeningBalances>;
  listEntries(query: EntryPageQuery, scope: EntryScope, auth: AuthContext): Promise<Page<EntryRecord>>;
  /** At most `max + 1` rows, newest first. */
  exportEntries(filters: EntryFilters, max: number, auth: AuthContext): Promise<EntryRecord[]>;
  getEntry(id: string, scope: EntryScope, auth: AuthContext): Promise<EntryDetailData | null>;
  /** Throws 409 ENTRY_NOT_WAITING, MONTH_LOCKED, YEAR_CLOSED. */
  decide(id: string, input: DecisionInput, retry: EntryRetry, auth: AuthContext): Promise<EntryDetailData | null>;
  /** The new reversal entry (dated today; while the branch has no live opening entry, on the entry's own day). Throws 409 ENTRY_NOT_POSTED, REVERSAL_EXISTS, ENTRY_IS_AUTOMATIC, ENTRY_IS_REVERSAL, ENTRY_IS_OPENING, LINE_IS_SORTED, MONTH_LOCKED, NO_YEAR, YEAR_CLOSED. */
  reverse(id: string, reason: string, scope: EntryScope, retry: EntryRetry, auth: AuthContext): Promise<EntryDetailData | null>;
  /** Null when the entry is missing, in another branch or outside the scope. Throws 409 BILL_FILE_LIMIT, 503 BILL_FILE_STORAGE_UNAVAILABLE. */
  addFile(entryId: string, upload: FileUpload, scope: EntryScope, auth: AuthContext, storage: FileStorage, minFreeBytes: number,
    onOrphan?: (storagePath: string, removed: boolean) => void): Promise<{ file: EntryFile; replay: boolean } | null>;
  file(entryId: string, fileId: string, scope: EntryScope, auth: AuthContext): Promise<ServableEntryFile | null>;
  /** Null when the account is missing or of another branch. Throws 400 REPORT_TOO_LARGE. */
  ledger(query: LedgerQuery, auth: AuthContext): Promise<Ledger | null>;
  trialBalance(query: TrialBalanceQuery, auth: AuthContext): Promise<TrialBalance>;
  /** Mahir 10.3: every expense head and every online or bank method with its account. Throws 409 NOT_SET_UP. */
  links(auth: AuthContext): Promise<Links>;
  /** Null when the head or method is missing or of another branch. Throws 404 ACCOUNT_NOT_FOUND; 409 LINK_ACCOUNT_NOT_ALLOWED; 400 METHOD_NOT_LINKABLE. */
  setLink(source: LinkSource, id: string, accountId: string | null, auth: AuthContext): Promise<Links | null>;
  toSort(query: ToSortPageQuery, auth: AuthContext): Promise<ToSortPage>;
  /** At most `max + 1` lines, oldest first. */
  exportToSort(filters: ToSortFilters, max: number, auth: AuthContext): Promise<ToSortLine[]>;
  /** Mahir 10.4b: lines that are very likely the same money, exactly as the list shows them. */
  sortPairs(auth: AuthContext): Promise<SortPair[]>;
  /** Throws the codes of contract 10.3 section 8. */
  sortEntry(input: SortInput, retry: EntryRetry, auth: AuthContext): Promise<EntryDetailData>;
  /** Throws 409 NOT_SET_UP. */
  checks(month: string, names: CheckNames, auth: AuthContext): Promise<Checks>;
  /** The branch has a live opening entry. */
  booksBegun(branchId: string): Promise<boolean>;
}
