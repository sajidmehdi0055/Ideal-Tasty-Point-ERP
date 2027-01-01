import { hasPermission, requireAnyPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { PAGE_DEFAULT_LIMIT } from '../../platform/validation/paging.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import type { FileUpload } from '../../platform/files/file-routes.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { CSV_EXPORT_MAX_ROWS, csvFile } from '../../platform/text/csv.js';
import { idSchema } from '../../platform/validation/schemas.js';
import { DUE_ORDERS_VIEW } from '../../pos/application/accounts-read-contract.js';
import {
  ACCOUNT_CSV_COLUMNS, accountCells, accountInputSchema, accountListQuerySchema, accountPatchSchema, checkBalanced, decisionSchema, ENTRY_CSV_COLUMNS,
  ENTRY_FILE_LIMIT, entryCells, entryExportQuerySchema, entryInputSchema, entryListQuerySchema, LEDGER_CSV_COLUMNS, ledgerCells, ledgerQuerySchema,
  monthLockSchema, monthReopenSchema, reversalInputSchema, setupSchema, TRIAL_BALANCE_CSV_COLUMNS, trialBalanceCells, trialBalanceQuerySchema,
  yearInputSchema, type Account, type EntryDetail, type EntryRecord, type EntryRow, type Ledger, type TrialBalance, type Year, type YearData,
  type YearsData,
} from '../domain/ledger.js';
import {
  CHECKS_CSV_COLUMNS, checksQuerySchema, linkInputSchema, postingRunSchema, sortInputSchema, TO_SORT_CSV_COLUMNS, toSortCells, toSortExportQuerySchema, toSortQuerySchema,
  type Links, type LinkSource, type PostingRun, type ToSortPage,
} from '../domain/counter.js';
import { checksRows, PURCHASE_CHECK_CSV_COLUMNS, purchaseTaxSchema, type Checks, type ClosePreview, type PurchaseTax, type SortPair } from '../domain/stock-entries.js';
import { openingInputSchema, type OpeningBalances, type OpeningPreview } from '../domain/opening.js';
import type { AccountsRepository, EntryScope } from './accounts-repository.js';
import type { CounterPosting } from './counter-posting.js';

/** The six codes of contract 7 (`accounts.entry.approve` and `accounts.period.reopen` are Owner-only). */
const RECORD = 'accounts.entry.record';
const VIEW = 'accounts.ledger.view';
const CHART = 'accounts.chart.manage';
const LOCK = 'accounts.period.lock';
const APPROVE = 'accounts.entry.approve';
const REOPEN = 'accounts.period.reopen';

/**
 * Mahir 10.3 (PKQ-260): whoever writes entries sees the whole list "To sort" and sorts from it, also without the ledger (the
 * Manager). Everything else of an entry he did not write stays closed to him, and his sorting entry waits for the Owner.
 */
const sortReader = (context: unknown): AuthContext => requireAnyPermission(context, [VIEW, RECORD]);
const sortWriter = (context: unknown): AuthContext => requirePermission(context, RECORD);

const headNotFound = () => new AppError(404, 'EXPENSE_HEAD_NOT_FOUND', 'Expense head not found');
const methodNotFound = () => new AppError(404, 'PAYMENT_METHOD_NOT_FOUND', 'Payment method not found');
const noOpening = () => new AppError(409, 'NO_OPENING', 'The opening balances are not saved yet, so the books have not begun');
const postingOff = () => new AppError(409, 'POSTING_OFF_HERE', 'Automatic entries are written on the restaurant server only, not on this copy');
const accountNotFound = () => new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found');
const monthNotFound = () => new AppError(404, 'MONTH_NOT_FOUND', 'Month not found');
const entryNotFound = () => new AppError(404, 'ENTRY_NOT_FOUND', 'Entry not found');
const fileNotFound = () => new AppError(404, 'BILL_FILE_NOT_FOUND', 'Bill file not found');
const exportTooLarge = () => new AppError(400, 'REPORT_TOO_LARGE', `At most ${CSV_EXPORT_MAX_ROWS} rows in one file; narrow the dates or filters`,
  { max_rows: CSV_EXPORT_MAX_ROWS });

const idOf = (value: unknown, notFound: () => AppError): string => {
  const parsed = idSchema.safeParse(value);
  if (!parsed.success) throw notFound();
  return parsed.data;
};
const found = <T>(value: T | null, notFound: () => AppError): T => {
  if (value === null) throw notFound();
  return value;
};
const keyOf = (header: unknown) => idempotencyKeyOf(header as string | string[] | undefined);

/** All entries with accounts.ledger.view; only his own with accounts.entry.record (PKQ-192 Q-16 a). */
function entryReader(context: unknown): { auth: AuthContext; scope: EntryScope } {
  const auth = requireAnyPermission(context, [VIEW, RECORD]);
  return { auth, scope: { own: !hasPermission(auth, VIEW) } };
}
function entryWriter(context: unknown): { auth: AuthContext; scope: EntryScope } {
  const auth = requirePermission(context, RECORD);
  return { auth, scope: { own: !hasPermission(auth, VIEW) } };
}

/** `allowed`: the caller's permission and the state together; the write routes check both again. */
const row = <T extends EntryRecord>(entry: T, auth: AuthContext): T & Pick<EntryRow, 'allowed'> => ({
  ...entry,
  allowed: {
    decide: entry.state === 'WAITING' && hasPermission(auth, APPROVE),
    reverse: entry.state === 'POSTED' && entry.kind !== 'AUTO' && entry.kind !== 'REVERSAL' && entry.kind !== 'OPENING' && hasPermission(auth, RECORD),
    add_file: entry.file_count < ENTRY_FILE_LIMIT && hasPermission(auth, RECORD),
  },
});

const year = (data: YearData, auth: AuthContext): Year => ({
  ...data,
  months: data.months.map(({ before_start: beforeStart, ...month }) => ({
    ...month,
    allowed: {
      lock: data.status === 'OPEN' && month.status === 'OPEN' && month.over && month.waiting_entries === 0 && !month.unposted_days && !month.unposted_events
        && hasPermission(auth, LOCK),
      reopen: data.status === 'OPEN' && month.status === 'LOCKED' && beforeStart !== true && hasPermission(auth, REOPEN),
    },
  })),
});

/**
 * Mahir 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 7): chart of accounts, set-up, years and month lock,
 * hand-written entries with the Owner's approval and reversal, ledger and trial balance. Permission first (403), then
 * the request (400), then the repository. The branch is always the caller's.
 */
export class AccountsService {
  /** `posting` null: this server is a copy (ACCOUNTS_WORKER=off) and writes no automatic entry. */
  constructor(private readonly repository: AccountsRepository, private readonly posting: CounterPosting | null = null) {}

  /** The chart: for whoever sees the ledger, writes entries (the names for the form) or manages the chart. */
  listAccounts(query: unknown, context: unknown): Promise<Account[]> {
    const auth = requireAnyPermission(context, [VIEW, RECORD, CHART]);
    return this.repository.listAccounts(accountListQuerySchema.parse(query ?? {}), auth);
  }

  async accountsCsv(query: unknown, context: unknown) {
    return { filename: 'accounts.csv', body: csvFile(ACCOUNT_CSV_COLUMNS, (await this.listAccounts(query, context)).map(accountCells)) };
  }

  createAccount(body: unknown, context: unknown, keyHeader: unknown): Promise<Account> {
    const auth = requirePermission(context, CHART);
    keyOf(keyHeader);
    return this.repository.createAccount(accountInputSchema.parse(body), auth);
  }

  async updateAccount(id: unknown, body: unknown, context: unknown): Promise<Account> {
    const auth = requirePermission(context, CHART);
    const patch = accountPatchSchema.parse(body);
    return found(await this.repository.updateAccount(idOf(id, accountNotFound), patch, auth), accountNotFound);
  }

  async setup(body: unknown, context: unknown, keyHeader: unknown): Promise<{ accounts: Account[]; years: Year[] }> {
    const auth = requirePermission(context, REOPEN);
    keyOf(keyHeader);
    const saved = await this.repository.setup(setupSchema.parse(body).start_date, auth);
    return { accounts: saved.accounts, years: saved.years.map(data => year(data, auth)) };
  }

  async years(context: unknown): Promise<YearsData<Year['months'][number]>> {
    const auth = requireAnyPermission(context, [VIEW, LOCK]);
    const data = await this.repository.years(auth);
    return { today: data.today, years: data.years.map(entry => year(entry, auth)) };
  }

  async createYear(body: unknown, context: unknown, keyHeader: unknown): Promise<Year> {
    const auth = requirePermission(context, LOCK);
    keyOf(keyHeader);
    return year(await this.repository.createYear(yearInputSchema.parse(body).start_date, auth), auth);
  }

  async lockMonth(id: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<Year> {
    const auth = requirePermission(context, LOCK);
    keyOf(keyHeader);
    const accepted = monthLockSchema.parse(body ?? {}).accept_uncounted ?? [];
    // PKQ-261: only the Owner locks a month in which a place was not counted.
    if (accepted.length > 0) requirePermission(auth, REOPEN);
    // The lock writes an automatic entry: on the restaurant server only, as the posting.
    if (this.posting === null) throw postingOff();
    return year(found(await this.repository.setMonthState(idOf(id, monthNotFound), 'LOCK', null, auth, accepted), monthNotFound), auth);
  }

  /** Mahir 10.4b: the food cost the month would get now, and what is missing before it can be locked. */
  async closePreview(id: unknown, context: unknown): Promise<ClosePreview> {
    const auth = requirePermission(context, LOCK);
    const preview = found(await this.repository.closePreview(idOf(id, monthNotFound), auth), monthNotFound);
    const needsOwner = preview.uncounted.length > 0;
    const { due_orders: due } = preview;
    return {
      ...preview, needs_owner: needsOwner, can_lock: this.posting !== null && preview.blocked_by.length === 0 && (!needsOwner || hasPermission(auth, REOPEN)),
      due_orders: DUE_ORDERS_VIEW.every(code => hasPermission(auth, code)) ? due : { ...due, rows: due.rows.map(order => ({ ...order, customer_name: null, customer_phone: null })) },
    };
  }

  /** Mahir 10.4b (PKQ-256): is the tax on purchases claimed back? */
  purchaseTax(context: unknown): Promise<PurchaseTax> {
    return this.repository.purchaseTax(requirePermission(context, VIEW));
  }

  setPurchaseTax(body: unknown, context: unknown): Promise<PurchaseTax> {
    const auth = requirePermission(context, REOPEN);
    return this.repository.setPurchaseTax(purchaseTaxSchema.parse(body).claimed_back, auth);
  }

  async reopenMonth(id: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<Year> {
    const auth = requirePermission(context, REOPEN);
    keyOf(keyHeader);
    const { reason } = monthReopenSchema.parse(body);
    return year(found(await this.repository.setMonthState(idOf(id, monthNotFound), 'REOPEN', reason, auth), monthNotFound), auth);
  }

  /** Mahir 10.2: the saved opening entry per account (no names), or null, and the day the books start. */
  openingBalances(context: unknown): Promise<OpeningBalances> {
    return this.repository.openingBalances(requireAnyPermission(context, [VIEW, REOPEN]));
  }

  openingPreview(context: unknown): Promise<OpeningPreview> {
    return this.repository.openingPreview(requirePermission(context, REOPEN));
  }

  /** The opening entry, or with `replaces_entry_id` its correction (reversal and new entry together). */
  saveOpening(body: unknown, context: unknown, keyHeader: unknown): Promise<OpeningBalances> {
    const auth = requirePermission(context, REOPEN);
    const key = keyOf(keyHeader);
    const input = openingInputSchema.parse(body);
    return this.repository.saveOpening(input, { key, hash: requestHash('POST /api/accounts/opening-balances', input) }, auth);
  }

  async createEntry(body: unknown, context: unknown, keyHeader: unknown): Promise<EntryDetail> {
    const auth = requirePermission(context, RECORD);
    const key = keyOf(keyHeader);
    const input = entryInputSchema.parse(body);
    checkBalanced(input.lines);
    return row(await this.repository.createEntry(input, { key, hash: requestHash('POST /api/accounts/entries', input) }, auth), auth);
  }

  async listEntries(query: unknown, context: unknown) {
    const { auth, scope } = entryReader(context);
    const { limit = PAGE_DEFAULT_LIMIT, cursor, ...filters } = entryListQuerySchema.parse(query ?? {});
    const page = await this.repository.listEntries({ ...filters, limit, cursor }, scope, auth);
    return { ...page, rows: page.rows.map(entry => row(entry, auth)) };
  }

  async entriesCsv(query: unknown, context: unknown) {
    const auth = requirePermission(context, VIEW);
    const rows = await this.repository.exportEntries(entryExportQuerySchema.parse(query ?? {}), CSV_EXPORT_MAX_ROWS, auth);
    if (rows.length > CSV_EXPORT_MAX_ROWS) throw exportTooLarge();
    return { filename: 'accounting-entries.csv', body: csvFile(ENTRY_CSV_COLUMNS, rows.map(entryCells)) };
  }

  async getEntry(id: unknown, context: unknown): Promise<EntryDetail> {
    const { auth, scope } = entryReader(context);
    return row(found(await this.repository.getEntry(idOf(id, entryNotFound), scope, auth), entryNotFound), auth);
  }

  async decide(id: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<EntryDetail> {
    const auth = requirePermission(context, APPROVE);
    const key = keyOf(keyHeader);
    const input = decisionSchema.parse(body);
    const entryId = idOf(id, entryNotFound);
    return row(found(await this.repository.decide(entryId, input, { key, hash: requestHash(`DECIDE:${entryId}`, input) }, auth), entryNotFound), auth);
  }

  /** Answers the new reversal entry (dated today; before the books have begun, on the entry's own day, Mahir 10.2); the reversed entry then shows it as `reversal`. */
  async reverse(id: unknown, body: unknown, context: unknown, keyHeader: unknown): Promise<EntryDetail> {
    const { auth, scope } = entryWriter(context);
    const key = keyOf(keyHeader);
    const { reason } = reversalInputSchema.parse(body);
    const entryId = idOf(id, entryNotFound);
    const saved = await this.repository.reverse(entryId, reason, scope, { key, hash: requestHash(`REVERSE:${entryId}`, { reason }) }, auth);
    return row(found(saved, entryNotFound), auth);
  }

  /** Permission of the upload route (before the body is read): as writing the entry. */
  requireFileAdd(context: unknown): AuthContext {
    return requirePermission(context, RECORD);
  }

  /** Permission of the download route: as seeing the entry. */
  requireFileView(context: unknown): AuthContext {
    return entryReader(context).auth;
  }

  async addFile(entryId: unknown, upload: FileUpload, context: unknown, storage: FileStorage, minFreeBytes: number,
    onOrphan?: (storagePath: string, removed: boolean) => void) {
    const { auth, scope } = entryWriter(context);
    return found(await this.repository.addFile(idOf(entryId, entryNotFound), upload, scope, auth, storage, minFreeBytes, onOrphan), entryNotFound);
  }

  async file(entryId: unknown, fileId: unknown, context: unknown) {
    const { auth, scope } = entryReader(context);
    return found(await this.repository.file(idOf(entryId, fileNotFound), idOf(fileId, fileNotFound), scope, auth), fileNotFound);
  }

  links(context: unknown): Promise<Links> {
    return this.repository.links(requireAnyPermission(context, [VIEW, CHART]));
  }

  /** Mahir 10.3: the account a head or method leads to from the next posted day on; null takes the link off. Answers every link. */
  async setLink(source: LinkSource, id: unknown, body: unknown, context: unknown): Promise<Links> {
    const auth = requirePermission(context, CHART);
    const input = linkInputSchema.parse(body);
    const notFound = source === 'HEAD' ? headNotFound : methodNotFound;
    return found(await this.repository.setLink(source, idOf(id, notFound), input.account_id, auth), notFound);
  }

  toSort(query: unknown, context: unknown): Promise<ToSortPage> {
    const auth = sortReader(context);
    const { limit = PAGE_DEFAULT_LIMIT, ...rest } = toSortQuerySchema.parse(query ?? {});
    return this.repository.toSort({ ...rest, limit }, auth);
  }

  async toSortCsv(query: unknown, context: unknown) {
    const auth = sortReader(context);
    const lines = await this.repository.exportToSort(toSortExportQuerySchema.parse(query ?? {}), CSV_EXPORT_MAX_ROWS, auth);
    if (lines.length > CSV_EXPORT_MAX_ROWS) throw exportTooLarge();
    return { filename: 'to-sort.csv', body: csvFile(TO_SORT_CSV_COLUMNS, lines.map(toSortCells)) };
  }

  /** Mahir 10.4b: only proposed; a person confirms with an entry like any other (sortEntry). */
  sortPairs(context: unknown): Promise<SortPair[]> {
    return this.repository.sortPairs(sortReader(context));
  }

  async sortEntry(body: unknown, context: unknown, keyHeader: unknown): Promise<EntryDetail> {
    const auth = sortWriter(context);
    const key = keyOf(keyHeader);
    const input = sortInputSchema.parse(body);
    return row(await this.repository.sortEntry(input, { key, hash: requestHash('POST /api/accounts/to-sort/entries', input) }, auth), auth);
  }

  checks(query: unknown, context: unknown): Promise<Checks> {
    const auth = requirePermission(context, VIEW);
    const { month } = checksQuerySchema.parse(query ?? {});
    return this.repository.checks(month, { customers: hasPermission(auth, 'customer.view'), riders: hasPermission(auth, 'pos.rider.view') }, auth);
  }

  /** The days of the month with their differences, without names of customers, riders or suppliers. */
  async checksCsv(query: unknown, context: unknown) {
    const checks = await this.checks(query, context);
    return { filename: `checks-${checks.month}.csv`, body: csvFile([...CHECKS_CSV_COLUMNS, ...PURCHASE_CHECK_CSV_COLUMNS], checksRows(checks)) };
  }

  /** "Run now": what the worker does each minute, for the caller's branch only. */
  async runPosting(body: unknown, context: unknown, keyHeader: unknown): Promise<PostingRun> {
    const auth = requirePermission(context, CHART);
    keyOf(keyHeader);
    postingRunSchema.parse(body ?? {});
    if (this.posting === null) throw postingOff();
    if (!await this.repository.booksBegun(auth.branchId)) throw noOpening();
    const { readOnly, ...result } = await this.posting.runBranch(auth.branchId);
    if (readOnly) throw postingOff();
    return result;
  }

  async ledger(query: unknown, context: unknown): Promise<Ledger> {
    const auth = requirePermission(context, VIEW);
    return found(await this.repository.ledger(ledgerQuerySchema.parse(query ?? {}), auth), accountNotFound);
  }

  async ledgerCsv(query: unknown, context: unknown) {
    return { filename: 'ledger.csv', body: csvFile(LEDGER_CSV_COLUMNS, ledgerCells(await this.ledger(query, context))) };
  }

  trialBalance(query: unknown, context: unknown): Promise<TrialBalance> {
    const auth = requirePermission(context, VIEW);
    return this.repository.trialBalance(trialBalanceQuerySchema.parse(query ?? {}), auth);
  }

  async trialBalanceCsv(query: unknown, context: unknown) {
    return { filename: 'trial-balance.csv', body: csvFile(TRIAL_BALANCE_CSV_COLUMNS, trialBalanceCells(await this.trialBalance(query, context))) };
  }
}
