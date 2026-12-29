import { hasPermission, requireAnyPermission, requirePermission, type AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { PAGE_DEFAULT_LIMIT } from '../../platform/validation/paging.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import type { FileUpload } from '../../platform/files/file-routes.js';
import { idempotencyKeyOf, requestHash } from '../../platform/idempotency/idempotency.js';
import { CSV_EXPORT_MAX_ROWS, csvFile } from '../../platform/text/csv.js';
import { idSchema } from '../../platform/validation/schemas.js';
import {
  ACCOUNT_CSV_COLUMNS, accountCells, accountInputSchema, accountListQuerySchema, accountPatchSchema, checkBalanced, decisionSchema, ENTRY_CSV_COLUMNS,
  ENTRY_FILE_LIMIT, entryCells, entryExportQuerySchema, entryInputSchema, entryListQuerySchema, LEDGER_CSV_COLUMNS, ledgerCells, ledgerQuerySchema,
  monthLockSchema, monthReopenSchema, reversalInputSchema, setupSchema, TRIAL_BALANCE_CSV_COLUMNS, trialBalanceCells, trialBalanceQuerySchema,
  yearInputSchema, type Account, type EntryDetail, type EntryRecord, type EntryRow, type Ledger, type TrialBalance, type Year, type YearData,
  type YearsData,
} from '../domain/ledger.js';
import { openingInputSchema, type OpeningBalances, type OpeningPreview } from '../domain/opening.js';
import type { AccountsRepository, EntryScope } from './accounts-repository.js';

/** The six codes of contract 7 (`accounts.entry.approve` and `accounts.period.reopen` are Owner-only). */
const RECORD = 'accounts.entry.record';
const VIEW = 'accounts.ledger.view';
const CHART = 'accounts.chart.manage';
const LOCK = 'accounts.period.lock';
const APPROVE = 'accounts.entry.approve';
const REOPEN = 'accounts.period.reopen';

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
      lock: data.status === 'OPEN' && month.status === 'OPEN' && month.over && month.waiting_entries === 0 && hasPermission(auth, LOCK),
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
  constructor(private readonly repository: AccountsRepository) {}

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
    monthLockSchema.parse(body ?? {});
    return year(found(await this.repository.setMonthState(idOf(id, monthNotFound), 'LOCK', null, auth), monthNotFound), auth);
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
