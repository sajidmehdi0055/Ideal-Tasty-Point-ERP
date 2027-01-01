import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../platform/validation/paging.js';
import { readActor, type ActorRow } from '../../platform/db/actor-row.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import type { FileUpload } from '../../platform/files/file-routes.js';
import { storeFile } from '../../platform/files/file-store.js';
import { UPLOAD_FILE_EXTENSION } from '../../platform/files/file-types.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { paisa } from '../../platform/text/money.js';
import { fieldOf, isUniqueViolation } from '../../platform/pg-errors.js';
import { readStockValueAt } from '../../inventory/application/accounts-read-contract.js';
import { readDueOrdersUpTo, readLinkSources } from '../../pos/application/accounts-read-contract.js';
import type { AccountsRepository, CheckNames, EntryPageQuery, EntryRetry, EntryScope, ServableEntryFile, ToSortPageQuery } from '../application/accounts-repository.js';
import { CHART_SEED, type SystemKey } from '../domain/chart.js';
import {
  alreadySorted, buildChecks, LINKABLE_METHOD_KINDS, sortBeforeLine, TO_SORT_KEYS, type Links, type LinkSource, type PendingDay, type PostingAnswer,
  type SortInput, type ToSortFilters, type ToSortLine, type ToSortPage,
} from '../domain/counter.js';
import {
  buildPurchaseChecks, joinChecks, type Checks, type ClosePreviewData, type EventAnswer, type PendingEvent, type PurchaseTax, type SortPair,
} from '../domain/stock-entries.js';
import {
  checkBalanced, ENTRY_FILE_LIMIT, firstYearEnd, formatEntryNumber, notBalanced, partyRequired, yearName, type Account, type AccountInput, type AccountListQuery,
  type AccountPatch, type DecisionInput, type EntryDetailData, type EntryFile, type EntryFilters, type EntryInput, type EntryRecord, type LedgerQuery,
  type TrialBalanceQuery, type YearData,
} from '../domain/ledger.js';
import {
  checkTypedLines, openingAccountNotTyped, openingLines, openingNarration, type OpeningBalances, type OpeningBlocker, type OpeningInput, type OpeningPreview,
  typedAccounts, withSaved,
} from '../domain/opening.js';
import { booksStart, checkFigures, LINK_COLUMN, linksOf, pendingDays, sortTargets, toSortExport, toSortLines, toSortPage } from './counter-sql.js';
import { monthFigures, monthState, pendingEvents, purchaseCheckFigures, purchaseTaxOf, sortPairs } from './stock-sql.js';
import { answeredZero, cutOffIsValid, newCutOff, openingBlockers, openingEntry, openingFiguresOf, openingPlace, type OpeningPlace } from './opening-sql.js';
import { accountRows, entryDetail, entryFiles, entryRows, ledgerOf, trialBalanceOf, yearRows, yearsData } from './ledger-sql.js';

/**
 * Mahir parity slices 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 4, 7) and 10.2 (opening balances,
 * mahir-10.2-opening-balances-contract.md 2 to 5; reads in opening-sql.ts) and 10.3 (entries from the counter,
 * mahir-10.3-counter-entries-contract.md 2, 5 to 8; reads in counter-sql.ts) and 10.4b (entries from purchase and stock,
 * mahir-10.4-purchase-stock-entries-contract.md 3 to 5; reads in stock-sql.ts). Every write is one READ
 * COMMITTED transaction. An entry, decision or reversal: request lock → the first record of the same key → the acting
 * user's row → the checks → the insert-only rows; the database guards take the locks in the order of contract 4
 * (month row FOR SHARE → the entry's lock → the counter row), repeat the checks, give the number and write the audit
 * row. The application writes no audit row and never updates or deletes an entry.
 */
type Db = Pick<PoolClient, 'query'>;

const RAISED = 'P0001';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
/** Contract 10.2, 4: how long a save waits for older write transactions to end. */
const SETTLE_MS = 3000;
const SETTLE_POLL_MS = 100;
const forbidden = () => new AppError(403, 'FORBIDDEN', 'Your user cannot do this now; sign in again');
const ownerOnly = () => new AppError(403, 'FORBIDDEN', 'Only an Owner can do this');
const notSetUp = () => new AppError(409, 'NOT_SET_UP', 'The accounts are not set up yet; the Owner sets them up first');
const alreadySetUp = () => new AppError(409, 'ALREADY_SET_UP', 'The accounts of this branch are already set up');
const codeExists = () => new AppError(409, 'ACCOUNT_CODE_EXISTS', 'Another account already has this code');
const nameExists = () => new AppError(409, 'ACCOUNT_NAME_EXISTS', 'Another account already has this name');
const accountInUse = () => new AppError(409, 'ACCOUNT_IN_USE', 'The group cannot change once the account has an entry line');
const systemAccount = () => new AppError(409, 'SYSTEM_ACCOUNT', 'The software posts to this account: it cannot be switched off and keeps its group');
const accountNotFound = () => new AppError(404, 'ACCOUNT_NOT_FOUND', 'Account not found');
const partyNotFound = () => new AppError(404, 'PARTY_NOT_FOUND', 'The customer, supplier, rider or staff member of a line was not found');
const accountInactive = (details?: Record<string, unknown>) => new AppError(409, 'ACCOUNT_INACTIVE', 'A switched-off account takes no new entry', details);
const accountNotByHand = (details?: Record<string, unknown>) =>
  new AppError(409, 'ACCOUNT_NOT_BY_HAND', 'This account is written by the software only; no hand-written entry', details);
const monthLocked = () => new AppError(409, 'MONTH_LOCKED', 'The month of this date is locked');
const noYear = () => new AppError(409, 'NO_YEAR', 'No financial year holds this date');
const yearClosed = () => new AppError(409, 'YEAR_CLOSED', 'The financial year of this date is closed');
const yearOverlap = () => new AppError(409, 'YEAR_OVERLAP', 'The branch already has a financial year in these dates');
const monthNotOver = () => new AppError(409, 'MONTH_NOT_OVER', 'A month can be locked only after its last day');
const monthHasWaiting = (details?: Record<string, unknown>) =>
  new AppError(409, 'MONTH_HAS_WAITING', 'An entry of this month still waits for the Owner; approve or reject it first', details);
const monthHasUnposted = (details?: Record<string, unknown>) =>
  new AppError(409, 'MONTH_HAS_UNPOSTED', 'A business day, bill, payment or wastage of this month has no entry yet', details);
const monthCountMissing = (details?: Record<string, unknown>) =>
  new AppError(409, 'MONTH_COUNT_MISSING', 'A place was not counted on the last day of this month; only the Owner may lock it nevertheless', details);
const earlierMonthOpen = (details?: Record<string, unknown>) => new AppError(409, 'EARLIER_MONTH_OPEN', 'Months are locked in order; lock the earlier one first', details);
const monthNotFound = () => new AppError(404, 'MONTH_NOT_FOUND', 'Month not found');
const tryAgain = () => new AppError(409, 'TRY_AGAIN', 'Another record is just being saved; try again in a moment');
const readOnlyCopy = () => new AppError(409, 'POSTING_OFF_HERE', 'Automatic entries are written on the restaurant server only, not on this copy');
const lineIsSorted = () => new AppError(409, 'LINE_IS_SORTED', 'A line of this entry is already sorted; reverse the sorting first');
const lineNotFound = (details?: Record<string, unknown>) => new AppError(404, 'LINE_NOT_FOUND', 'This line is not in the list to sort', details);
const linkNotAllowed = () => new AppError(409, 'LINK_ACCOUNT_NOT_ALLOWED',
  'An expense head leads to an active expense account, an online or bank method to an active bank or wallet account');
const monthStateChanged = () => new AppError(409, 'MONTH_STATE_CHANGED', 'The month was locked or reopened meanwhile; look at it again');
const entryNotWaiting = () => new AppError(409, 'ENTRY_NOT_WAITING', 'This entry is not waiting for approval (any more)');
const entryNotPosted = () => new AppError(409, 'ENTRY_NOT_POSTED', 'Only an entry that counts can be reversed');
const reversalExists = () => new AppError(409, 'REVERSAL_EXISTS', 'This entry already has a reversal');
const entryIsAutomatic = () => new AppError(409, 'ENTRY_IS_AUTOMATIC', 'An automatic entry is corrected where it was written, not reversed by hand');
const monthBeforeStart = () => new AppError(409, 'MONTH_BEFORE_START', 'The books begin after this month; it stays locked');
const moneyKindNotAllowed = () => new AppError(400, 'MONEY_KIND_NOT_ALLOWED', 'Only an ordinary asset account is marked as cash, bank or wallet');
const entryIsOpening = () => new AppError(409, 'ENTRY_IS_OPENING', 'The opening balances are corrected on their own page, not reversed');
const openingExists = () => new AppError(409, 'OPENING_EXISTS', 'The opening balances are already saved; correct them instead');
const openingTooEarly = () => new AppError(409, 'OPENING_TOO_EARLY', 'The day the books start has not come yet');
const entriesBeforeStart = () => new AppError(409, 'ENTRIES_BEFORE_START', 'An entry dated before the start day still counts; reverse it first');
const openingTryAgain = () => new AppError(409, 'OPENING_TRY_AGAIN', 'Another record is just being saved; try again in a moment');
const openingCutOffFixed = (details?: Record<string, unknown>) =>
  new AppError(409, 'OPENING_CUT_OFF_FIXED', 'Automatic entries exist: the corrected opening keeps the day and time of the first one', details);
const openingCutOffInvalid = () => new AppError(400, 'OPENING_CUT_OFF_INVALID', 'The time of the figures is not valid; load the figures again');
const openingDayNotClosed = (details?: Record<string, unknown>) =>
  new AppError(409, 'OPENING_DAY_NOT_CLOSED', 'A business day before the start day is still open; close it first', details);
const entryIsReversal = () => new AppError(409, 'ENTRY_IS_REVERSAL', 'A reversal cannot be reversed; write the entry again');

/** The guards' message prefixes (migration 202612310500 part 11) as the API's errors; the raw text is never sent. */
const GUARD_ERRORS: Readonly<Record<string, () => AppError>> = {
  ACTOR_INVALID: forbidden,
  ACC_OWNER_ONLY: ownerOnly,
  SYSTEM_ACCOUNT: systemAccount,
  ACCOUNT_IN_USE: accountInUse,
  ACCOUNT_NOT_FOUND: accountNotFound,
  ACCOUNT_INACTIVE: accountInactive,
  ACCOUNT_NOT_BY_HAND: accountNotByHand,
  PARTY_NOT_FOUND: partyNotFound,
  PARTY_REQUIRED: () => new AppError(400, 'PARTY_REQUIRED', 'A line names exactly the kind of name its account asks for, and none otherwise'),
  ENTRY_NOT_BALANCED: () => notBalanced('SIDES_DIFFER'),
  MONTH_LOCKED: monthLocked,
  NO_YEAR: noYear,
  YEAR_CLOSED: yearClosed,
  YEAR_OVERLAP: yearOverlap,
  MONTH_NOT_OVER: monthNotOver,
  MONTH_HAS_WAITING: monthHasWaiting,
  MONTH_STATE_CHANGED: monthStateChanged,
  ENTRY_NOT_WAITING: entryNotWaiting,
  ENTRY_NOT_POSTED: entryNotPosted,
  REVERSAL_EXISTS: reversalExists,
  ENTRY_IS_AUTOMATIC: entryIsAutomatic,
  ENTRY_IS_REVERSAL: entryIsReversal,
  // Migration 202612310720 (10.2). OPENING_DATE_INVALID: a month was locked or reopened while the entry was being saved.
  MONTH_BEFORE_START: monthBeforeStart,
  OPENING_EXISTS: openingExists,
  OPENING_TOO_EARLY: openingTooEarly,
  OPENING_DATE_INVALID: openingTryAgain,
  OPENING_WRITERS_RUNNING: openingTryAgain,
  OPENING_CUT_OFF_INVALID: openingCutOffInvalid,
  OPENING_CUT_OFF_FIXED: openingCutOffFixed,
  OPENING_ACCOUNT: openingAccountNotTyped,
  ENTRIES_BEFORE_START: entriesBeforeStart,
  // Migration 202612310750 (10.3). SORT_LINE_REQUIRED and SORT_LINE_MISMATCH cannot come from the request: a 500 with a log line.
  LINK_ACCOUNT_NOT_ALLOWED: linkNotAllowed,
  MONTH_HAS_UNPOSTED: monthHasUnposted,
  LINE_IS_SORTED: lineIsSorted,
  LINE_NOT_FOUND: lineNotFound,
  ALREADY_SORTED: alreadySorted,
  SORT_BEFORE_LINE: sortBeforeLine,
  // Migration 202612310830 (10.4b). MONTH_CLOSE_REQUIRED and PURCHASE_TAX_UNCHANGED cannot come from the API: a 500 with a log line.
  MONTH_COUNT_MISSING: monthCountMissing,
  EARLIER_MONTH_OPEN: earlierMonthOpen,
  MONTH_NOT_FOUND: monthNotFound,
};
const BLOCKER_ERRORS: Readonly<Record<OpeningBlocker, (place: OpeningPlace) => AppError>> = {
  OPENING_TOO_EARLY: openingTooEarly,
  MONTH_LOCKED: monthLocked,
  ENTRIES_BEFORE_START: entriesBeforeStart,
  OPENING_DAY_NOT_CLOSED: place => openingDayNotClosed({ open_day_date: place.open_day_date }),
};

export function mapAccountsGuard(error: unknown): unknown {
  const code = fieldOf(error, 'code');
  if (code === RAISED) {
    const prefix = /^([A-Z_]+):/.exec(fieldOf(error, 'message') ?? '')?.[1];
    return prefix !== undefined && Object.hasOwn(GUARD_ERRORS, prefix) ? GUARD_ERRORS[prefix]!() : error;
  }
  const constraint = fieldOf(error, 'constraint') ?? '';
  if (isUniqueViolation(error)) {
    if (constraint === 'acc_account_code_unique') return codeExists();
    if (constraint === 'acc_account_name_unique') return nameExists();
    if (constraint === 'acc_entry_decision_entry_unique') return entryNotWaiting();
    if (constraint === 'acc_year_start_unique' || constraint === 'acc_year_name_unique') return yearOverlap();
  }
  if (code === CHECK_VIOLATION && constraint === 'acc_account_money_kind_asset') return moneyKindNotAllowed();
  if (code === FOREIGN_KEY_VIOLATION && /^acc_entry_line_(customer|rider|supplier|staff)/.test(constraint)) return partyNotFound();
  return error;
}

const lock = (db: Db, key: string) => db.query('SELECT acc_lock($1)', [key]);
const openingLock = (branchId: string) => `acc_opening:${branchId}`;
/** What is left of a line to sort; taken before any month row (10.3), as the guard does. */
const sortLock = (branchId: string) => `acc_sort:${branchId}`;
const holdOpenMonth = (db: Db, branchId: string, date: string | null) =>
  db.query('SELECT acc_hold_open_month($1, COALESCE($2::date, acc_today()))', [branchId, date]);

type RetryTable = 'acc_entry' | 'acc_entry_decision';
/** The entry the caller already wrote (or decided) under this key; null when none; another body → 409 IDEMPOTENCY_CONFLICT. */
async function replayOf(db: Db, table: RetryTable, auth: AuthContext, retry: EntryRetry): Promise<string | null> {
  const previous = (await db.query<{ subject: string; request_hash: string }>(
    `SELECT ${table === 'acc_entry' ? 'id' : 'entry_id'} AS subject, request_hash FROM ${table} WHERE branch_id = $1 AND created_by::text = $2 AND request_key = $3`,
    [auth.branchId, auth.userId, retry.key],
  )).rows[0];
  if (!previous) return null;
  assertSameRequest(previous.request_hash, retry.hash);
  return previous.subject;
}

const isSetUp = async (db: Db, branchId: string) => (await db.query('SELECT 1 FROM acc_account WHERE branch_id = $1 LIMIT 1', [branchId])).rowCount !== 0;

/** Lines of one entry; missing sides are 0, missing names NULL. */
interface LineRow {
  account_id: string; debit?: string | undefined; credit?: string | undefined; customer_id?: string | null | undefined; supplier_id?: string | null | undefined;
  rider_id?: string | null | undefined; staff_id?: string | null | undefined; remark?: string | null | undefined; settles_line_id?: string | null | undefined;
}
async function insertLines(db: Db, branchId: string, entryId: string, lines: readonly LineRow[]): Promise<void> {
  await db.query(
    `INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, customer_id, supplier_id, rider_id, staff_id, remark, settles_line_id)
     SELECT gen_random_uuid(), $1, $2, t.line_no, t.account_id, t.debit, t.credit, t.customer_id, t.supplier_id, t.rider_id, t.staff_id, t.remark, t.settles_line_id
     FROM unnest($3::uuid[], $4::numeric[], $5::numeric[], $6::uuid[], $7::uuid[], $8::uuid[], $9::uuid[], $10::text[], $11::uuid[])
       WITH ORDINALITY AS t(account_id, debit, credit, customer_id, supplier_id, rider_id, staff_id, remark, settles_line_id, line_no) ORDER BY t.line_no`,
    [branchId, entryId, lines.map(l => l.account_id), lines.map(l => l.debit ?? '0'), lines.map(l => l.credit ?? '0'), lines.map(l => l.customer_id ?? null),
      lines.map(l => l.supplier_id ?? null), lines.map(l => l.rider_id ?? null), lines.map(l => l.staff_id ?? null), lines.map(l => l.remark ?? null),
      lines.map(l => l.settles_line_id ?? null)],
  );
}

/** The reversal of an entry: the exact mirror (the database checks it at commit); the guard gives it its date. */
async function insertReversal(db: Db, branchId: string, entryId: string, reason: string, actorId: string, retry: EntryRetry): Promise<string> {
  const reversalId = randomUUID();
  await db.query(
    `INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, reverses_entry_id, created_by, request_key, request_hash)
     VALUES ($1, $2, 'REVERSAL', acc_today(), $3, $4, $5, $6, $7)`,
    [reversalId, branchId, reason, entryId, actorId, retry.key, retry.hash],
  );
  await db.query(
    `INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, customer_id, supplier_id, rider_id, staff_id, remark)
     SELECT gen_random_uuid(), l.branch_id, $1, l.line_no, l.account_id, l.credit, l.debit, l.customer_id, l.supplier_id, l.rider_id, l.staff_id, l.remark
     FROM acc_entry_line l WHERE l.entry_id = $2 ORDER BY l.line_no`,
    [reversalId, entryId],
  );
  return reversalId;
}

/** True once every older write transaction has ended (contract 10.2, 4); asks again for up to SETTLE_MS. */
async function writersSettled(db: Db): Promise<boolean> {
  for (const until = Date.now() + SETTLE_MS; ;) {
    if ((await db.query<{ settled: boolean }>('SELECT acc_writers_settled() AS settled')).rows[0]!.settled) return true;
    if (Date.now() >= until) return false;
    await sleep(SETTLE_POLL_MS);
  }
}

export class PgAccountsRepository implements AccountsRepository {
  constructor(private readonly pool: Pool) {}

  /** One write transaction with the acting user's row (FOR SHARE); guard errors come back as the API's errors. */
  private async change<T>(auth: AuthContext, work: (client: PoolClient, actor: ActorRow) => Promise<T>): Promise<T> {
    try {
      return await inTransaction(this.pool, 'BEGIN', async client => work(client, await readActor(client, auth, { lock: true })));
    } catch (error) {
      throw mapAccountsGuard(error);
    }
  }

  /** An entry, decision or reversal: the request lock, the stored record of the same key, then `work`; answers the entry's id. */
  private async writeId(table: RetryTable, auth: AuthContext, retry: EntryRetry, work: (client: PoolClient, actor: ActorRow) => Promise<string | null>,
    lockKey?: string): Promise<string | null> {
    try {
      return await inTransaction(this.pool, 'BEGIN', async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify([table, auth.branchId, auth.userId, retry.key])]);
        if (lockKey !== undefined) await lock(client, lockKey);
        return await replayOf(client, table, auth, retry) ?? await work(client, await readActor(client, auth, { lock: true }));
      });
    } catch (error) {
      throw mapAccountsGuard(error);
    }
  }

  /** writeId, answered with the entry's view, read after commit: the database checks the balance of an entry only then. */
  private async write(table: RetryTable, auth: AuthContext, retry: EntryRetry, work: (client: PoolClient, actor: ActorRow) => Promise<string | null>,
    lockKey?: string) {
    const entryId = await this.writeId(table, auth, retry, work, lockKey);
    return entryId === null ? null : entryDetail(this.pool, entryId, auth.branchId);
  }

  /** Several figures of one moment: one read-only snapshot. */
  private snapshot<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return inTransaction(this.pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', work, undefined, true);
  }

  listAccounts(query: AccountListQuery, auth: AuthContext): Promise<Account[]> {
    return accountRows(this.pool, auth.branchId, query);
  }

  createAccount(input: AccountInput, auth: AuthContext): Promise<Account> {
    return this.change(auth, async (client, actor) => {
      if (!await isSetUp(client, auth.branchId)) throw notSetUp();
      if (input.money_kind && input.account_group !== 'ASSET') throw moneyKindNotAllowed();
      const id = randomUUID();
      await client.query(
        `INSERT INTO acc_account (id, branch_id, code, name, account_group, system_key, hand_allowed, party_kind, money_kind, created_by)
         VALUES ($1, $2, $3, $4, $5, NULL, true, NULL, $6, $7)`,
        [id, auth.branchId, input.code, input.name, input.account_group, input.money_kind ?? null, actor.id],
      );
      return (await accountRows(client, auth.branchId, { id }))[0]!;
    });
  }

  updateAccount(id: string, patch: AccountPatch, auth: AuthContext): Promise<Account | null> {
    return this.change(auth, async (client, actor) => {
      const current = (await client.query<{ system_key: string | null; account_group: string; money_kind: string | null }>(
        'SELECT system_key, account_group, money_kind FROM acc_account WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, auth.branchId])).rows[0];
      if (!current) return null;
      const regrouped = patch.account_group !== undefined && patch.account_group !== current.account_group;
      if (current.system_key !== null && (patch.active === false || regrouped)) throw systemAccount();
      if (regrouped && (await client.query('SELECT 1 FROM acc_entry_line WHERE account_id = $1 LIMIT 1', [id])).rowCount !== 0) throw accountInUse();
      const moneyKind = patch.money_kind === undefined ? current.money_kind : patch.money_kind;
      if ((patch.money_kind !== undefined && current.system_key !== null) || (moneyKind !== null && (patch.account_group ?? current.account_group) !== 'ASSET')) {
        throw moneyKindNotAllowed();
      }
      await client.query(
        `UPDATE acc_account SET code = COALESCE($3, code), name = COALESCE($4, name), account_group = COALESCE($5, account_group),
           active = COALESCE($6, active), money_kind = $7, updated_by = $8
         WHERE id = $1 AND branch_id = $2`,
        [id, auth.branchId, patch.code ?? null, patch.name ?? null, patch.account_group ?? null, patch.active ?? null, moneyKind, actor.id],
      );
      return (await accountRows(client, auth.branchId, { id }))[0]!;
    });
  }

  setup(startDate: string, auth: AuthContext): Promise<{ accounts: Account[]; years: YearData[] }> {
    return this.change(auth, async (client, actor) => {
      if (actor.role !== 'OWNER') throw ownerOnly();
      await lock(client, `acc_setup:${auth.branchId}`);
      if (await isSetUp(client, auth.branchId) || (await client.query('SELECT 1 FROM acc_year WHERE branch_id = $1 LIMIT 1', [auth.branchId])).rowCount !== 0) {
        throw alreadySetUp();
      }
      await client.query(
        `INSERT INTO acc_account (id, branch_id, code, name, account_group, system_key, hand_allowed, party_kind, money_kind, created_by)
         SELECT gen_random_uuid(), $1, t.code, t.name, t.account_group, t.system_key, t.hand_allowed, t.party_kind, t.money_kind, $2
         FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[], $8::text[], $9::text[])
           AS t(code, name, account_group, system_key, hand_allowed, party_kind, money_kind)`,
        [auth.branchId, actor.id, CHART_SEED.map(a => a.code), CHART_SEED.map(a => a.name), CHART_SEED.map(a => a.group), CHART_SEED.map(a => a.system_key),
          CHART_SEED.map(a => a.hand_allowed), CHART_SEED.map(a => a.party_kind), CHART_SEED.map(a => a.money_kind)],
      );
      const endDate = firstYearEnd(startDate);
      await client.query('INSERT INTO acc_year (id, branch_id, name, start_date, end_date, created_by) VALUES ($1, $2, $3, $4::date, $5::date, $6)',
        [randomUUID(), auth.branchId, yearName(endDate), startDate, endDate, actor.id]);
      return { accounts: await accountRows(client, auth.branchId), years: await yearRows(client, auth.branchId) };
    });
  }

  years(auth: AuthContext) {
    return yearsData(this.pool, auth.branchId);
  }

  createYear(startDate: string, auth: AuthContext): Promise<YearData> {
    return this.change(auth, async (client, actor) => {
      await lock(client, `acc_year:${auth.branchId}`);
      const last = (await client.query<{ last_end: string | null; next_start: string | null; next_end: string | null }>(
        `SELECT to_char(max(end_date), 'YYYY-MM-DD') AS last_end, to_char(max(end_date) + 1, 'YYYY-MM-DD') AS next_start,
                to_char((max(end_date) + interval '1 year')::date, 'YYYY-MM-DD') AS next_end
         FROM acc_year WHERE branch_id = $1`, [auth.branchId])).rows[0]!;
      if (last.last_end === null) throw notSetUp();
      // Dates as YYYY-MM-DD text compare as dates.
      if (startDate <= last.last_end) throw yearOverlap();
      if (startDate !== last.next_start) {
        throw new AppError(400, 'YEAR_NOT_NEXT', 'The next financial year starts on the day after the last one ends', { next_start: last.next_start });
      }
      const id = randomUUID();
      await client.query('INSERT INTO acc_year (id, branch_id, name, start_date, end_date, created_by) VALUES ($1, $2, $3, $4::date, $5::date, $6)',
        [id, auth.branchId, yearName(last.next_end!), startDate, last.next_end, actor.id]);
      return (await yearRows(client, auth.branchId, id))[0]!;
    });
  }

  setMonthState(monthId: string, action: 'LOCK' | 'REOPEN', reason: string | null, auth: AuthContext, acceptUncounted: readonly string[] = []): Promise<YearData | null> {
    if (action === 'LOCK') return this.closeMonth(monthId, acceptUncounted, auth);
    return this.change(auth, async (client, actor) => {
      if (actor.role !== 'OWNER') throw ownerOnly();
      const month = (await client.query<{ year_id: string; status: 'OPEN' | 'LOCKED'; year_status: string }>(
        `SELECT m.year_id, m.status, y.status AS year_status FROM acc_month m JOIN acc_year y ON y.id = m.year_id WHERE m.id = $1 AND m.branch_id = $2 FOR UPDATE OF m`,
        [monthId, auth.branchId])).rows[0];
      if (!month) return null;
      if (month.status === 'OPEN') throw monthStateChanged();
      if (month.year_status === 'CLOSED') throw yearClosed();
      await client.query(`UPDATE acc_month SET status = 'OPEN', changed_by = $3, reason = $4 WHERE id = $1 AND branch_id = $2`, [monthId, auth.branchId, actor.id, reason]);
      return (await yearRows(client, auth.branchId, month.year_id))[0]!;
    });
  }

  /**
   * Contract 10.4, 4: acc_close_month posts the food cost and locks, as the first statement of its transaction (nothing of
   * ours is locked before, or it could never settle). NOT_SETTLED: a record is just being saved; begun again for up to SETTLE_MS.
   */
  private async closeMonth(monthId: string, accepted: readonly string[], auth: AuthContext): Promise<YearData> {
    for (const until = Date.now() + SETTLE_MS; ;) {
      const year = await this.tryClose(monthId, accepted, auth);
      if (year) return year;
      if (Date.now() >= until) throw tryAgain();
      await sleep(SETTLE_POLL_MS);
    }
  }

  private async tryClose(monthId: string, accepted: readonly string[], auth: AuthContext): Promise<YearData | null> {
    try {
      return await inTransaction(this.pool, 'BEGIN', async client => {
        const answer = (await client.query<{ answer: 'LOCKED' | 'NOT_SETTLED' | 'READ_ONLY_COPY' }>(
          'SELECT acc_close_month($1, $2, $3, $4::uuid[]) AS answer', [auth.branchId, monthId, auth.userId, accepted])).rows[0]!.answer;
        if (answer === 'READ_ONLY_COPY') throw readOnlyCopy();
        if (answer === 'NOT_SETTLED') return null;
        const { year_id: yearId } = (await client.query<{ year_id: string }>('SELECT year_id FROM acc_month WHERE id = $1', [monthId])).rows[0]!;
        return (await yearRows(client, auth.branchId, yearId))[0]!;
      });
    } catch (error) {
      const mapped = mapAccountsGuard(error);
      throw mapped instanceof AppError ? await this.withMonthDetails(mapped, monthId, auth) : mapped;
    }
  }

  /** The refusal with what the page names: read after the rolled-back try, so in the rarest case it is already less. */
  private async withMonthDetails(refusal: AppError, monthId: string, auth: AuthContext): Promise<AppError> {
    const NAMED: Readonly<Record<string, (details: Record<string, unknown>) => AppError>> = {
      MONTH_HAS_WAITING: monthHasWaiting, MONTH_HAS_UNPOSTED: monthHasUnposted, EARLIER_MONTH_OPEN: earlierMonthOpen, MONTH_COUNT_MISSING: monthCountMissing,
    };
    const named = Object.hasOwn(NAMED, refusal.code) ? NAMED[refusal.code] : undefined;
    if (!named) return refusal;
    return this.snapshot(async client => {
      if (refusal.code === 'MONTH_COUNT_MISSING') return named({ places: (await monthFigures(client, auth.branchId, monthId)).uncounted });
      const state = (await monthState(client, auth.branchId, monthId))!;
      if (refusal.code === 'MONTH_HAS_WAITING') return named({ waiting_entries: state.waiting_entries });
      if (refusal.code === 'EARLIER_MONTH_OPEN') return named({ earlier_month: state.earlier_month });
      return named({ unposted_days: state.unposted_days, unposted_events: state.unposted_events });
    });
  }

  closePreview(monthId: string, auth: AuthContext): Promise<ClosePreviewData | null> {
    return this.snapshot(async client => {
      if (!await isSetUp(client, auth.branchId)) throw notSetUp();
      const state = await monthState(client, auth.branchId, monthId);
      if (!state) return null;
      const { of_books: ofBooks, ...month } = state;
      const figures = ofBooks ? await monthFigures(client, auth.branchId, monthId) : { figures: null, uncounted: [], unvalued: [] };
      return { ...month, ...figures, due_orders: await readDueOrdersUpTo(client, auth.branchId, month.end_date) };
    });
  }

  purchaseTax(auth: AuthContext): Promise<PurchaseTax> {
    return this.snapshot(async client => {
      if (!await isSetUp(client, auth.branchId)) throw notSetUp();
      return purchaseTaxOf(client, auth.branchId);
    });
  }

  async setPurchaseTax(claimedBack: boolean, auth: AuthContext): Promise<PurchaseTax> {
    await this.change(auth, async (client, actor) => {
      if (actor.role !== 'OWNER') throw ownerOnly();
      if (!await isSetUp(client, auth.branchId)) throw notSetUp();
      // The guard's own lock, taken before the comparison: the same choice again writes nothing.
      await lock(client, `acc_purchase_tax:${auth.branchId}`);
      const inForce = (await client.query<{ claimed: boolean }>('SELECT acc_purchase_tax_claimed($1, clock_timestamp()) AS claimed', [auth.branchId])).rows[0]!.claimed;
      if (inForce === claimedBack) return;
      await client.query('INSERT INTO acc_purchase_tax_setting (id, branch_id, claimed_back, created_by) VALUES ($1, $2, $3, $4)', [randomUUID(), auth.branchId, claimedBack, actor.id]);
    });
    return this.purchaseTax(auth);
  }

  async createEntry(input: EntryInput, retry: EntryRetry, auth: AuthContext): Promise<EntryDetailData> {
    const saved = await this.write('acc_entry', auth, retry, async (client, actor) => {
      const accounts = new Map((await client.query<{ id: string; active: boolean; hand_allowed: boolean; party_kind: Account['party_kind'] }>(
        'SELECT id, active, hand_allowed, party_kind FROM acc_account WHERE branch_id = $1 AND id = ANY ($2::uuid[])',
        [auth.branchId, input.lines.map(line => line.account_id)])).rows.map(row => [row.id, row]));
      input.lines.forEach((line, index) => {
        const account = accounts.get(line.account_id);
        const details = { line: index + 1, account_id: line.account_id };
        if (!account) throw accountNotFound();
        if (!account.active) throw accountInactive(details);
        if (!account.hand_allowed) throw accountNotByHand(details);
        const named = { CUSTOMER: line.customer_id, SUPPLIER: line.supplier_id, RIDER: line.rider_id, STAFF: line.staff_id };
        const given = Object.entries(named).filter(([, id]) => id !== undefined).map(([kind]) => kind);
        if (given.length !== (account.party_kind === null ? 0 : 1) || (account.party_kind !== null && given[0] !== account.party_kind)) {
          throw partyRequired(index + 1, account.party_kind);
        }
      });
      const id = randomUUID();
      await client.query(
        `INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, reference, created_by, request_key, request_hash)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9)`,
        [id, auth.branchId, input.kind, input.entry_date, input.narration, input.reference ?? null, actor.id, retry.key, retry.hash],
      );
      await insertLines(client, auth.branchId, id, input.lines);
      return id;
    });
    return saved!;
  }

  openingBalances(auth: AuthContext): Promise<OpeningBalances> {
    return this.snapshot(async client => {
      const place = await openingPlace(client, auth.branchId);
      return { start_date: place.start_date, entry: place.live && await openingEntry(client, auth.branchId, place.live.id) };
    });
  }

  openingPreview(auth: AuthContext): Promise<OpeningPreview> {
    return this.snapshot(async client => {
      const chart = await accountRows(client, auth.branchId);
      if (chart.length === 0) throw notSetUp();
      const place = await openingPlace(client, auth.branchId);
      if (place.start_date === null) throw noYear();
      const cutOffAt = place.fixed_cut_off_at ?? await newCutOff(client);
      const saved = place.live && await openingEntry(client, auth.branchId, place.live.id);
      const accounts = typedAccounts(chart);
      return {
        ...await openingFiguresOf(client, auth.branchId, place.start_date, cutOffAt, chart),
        typed_accounts: saved ? withSaved(accounts, saved, await answeredZero(client, auth.branchId, saved.id)) : accounts,
        replaces_entry_id: place.live?.id ?? null, saved_entry: saved, blocked_by: openingBlockers(place), open_day_date: place.open_day_date,
      };
    });
  }

  /**
   * Contract 10.2, 4 and 5. The branch's opening lock is taken before the actor's row: that row gives the transaction
   * its id, and two saves would otherwise each wait for the other's id to end. After the settle check every statement
   * sees all records up to the cut-off, so the figures can differ from the preview only for a reason the page shows.
   */
  async saveOpening(input: OpeningInput, retry: EntryRetry, auth: AuthContext): Promise<OpeningBalances> {
    const entryId = await this.writeId('acc_entry', auth, retry, async (client, actor) => {
      if (actor.role !== 'OWNER') throw ownerOnly();
      if (!await isSetUp(client, auth.branchId)) throw notSetUp();
      if (!await writersSettled(client)) throw openingTryAgain();
      const place = await openingPlace(client, auth.branchId);
      const replaces = input.replaces_entry_id;
      if (replaces === undefined && place.live) throw openingExists();
      if (replaces !== undefined && replaces !== place.live?.id) {
        const known = (await client.query(`SELECT 1 FROM acc_entry WHERE id = $1 AND branch_id = $2 AND kind = 'OPENING'`, [replaces, auth.branchId])).rowCount !== 0;
        throw known ? reversalExists() : new AppError(404, 'ENTRY_NOT_FOUND', 'Entry not found');
      }
      if (place.start_date === null) throw noYear();
      const blocker = openingBlockers(place)[0];
      if (blocker !== undefined) throw BLOCKER_ERRORS[blocker](place);
      if (place.fixed_cut_off_at !== null && input.cut_off_at !== place.fixed_cut_off_at) throw openingCutOffFixed({ cut_off_at: place.fixed_cut_off_at });
      if (!await cutOffIsValid(client, input.cut_off_at, place.start_date)) throw openingCutOffInvalid();
      const chart = await accountRows(client, auth.branchId);
      checkTypedLines(input.lines, chart);
      const figures = await openingFiguresOf(client, auth.branchId, place.start_date, input.cut_off_at, chart);
      if (figures.figures_hash !== input.figures_hash) {
        throw new AppError(409, 'OPENING_FIGURES_CHANGED', 'The software figures have changed meanwhile; look at them and save again', { figures });
      }
      if (figures.unvalued_stock.length > 0 && !input.accept_unvalued_stock) {
        throw new AppError(409, 'OPENING_UNVALUED_STOCK', 'Some stock has no rate or is below zero and is in no total; confirm to save without it',
          { unvalued_stock: figures.unvalued_stock });
      }
      const lines = openingLines(figures, input.lines, chart);
      if (replaces !== undefined) {
        await insertReversal(client, auth.branchId, replaces, input.reason!, actor.id,
          { key: `opr_${createHash('sha256').update(retry.key).digest('hex')}`, hash: retry.hash });
      }
      const id = randomUUID();
      await client.query(
        `INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, cut_off_at, created_by, request_key, request_hash)
         VALUES ($1, $2, 'OPENING', $3::date, $4, $5::timestamptz, $6, $7, $8)`,
        [id, auth.branchId, place.start_date, openingNarration(figures), input.cut_off_at, actor.id, retry.key, retry.hash],
      );
      await insertLines(client, auth.branchId, id, lines);
      return id;
    }, openingLock(auth.branchId));
    const entry = await this.snapshot(client => openingEntry(client, auth.branchId, entryId!));
    return { start_date: entry.entry_date, entry };
  }

  async links(auth: AuthContext): Promise<Links> {
    if (!await isSetUp(this.pool, auth.branchId)) throw notSetUp();
    const sources = await readLinkSources(this.pool, auth.branchId);
    return this.snapshot(client => linksOf(client, auth.branchId, sources));
  }

  async setLink(source: LinkSource, id: string, accountId: string | null, auth: AuthContext): Promise<Links | null> {
    const sources = await readLinkSources(this.pool, auth.branchId);
    const method = source === 'METHOD' ? sources.methods.find(x => x.id === id) : undefined;
    if (source === 'METHOD' ? !method : !sources.heads.some(x => x.id === id)) return null;
    if (method && !LINKABLE_METHOD_KINDS.includes(method.kind)) {
      throw new AppError(400, 'METHOD_NOT_LINKABLE', 'Only an online or bank method is linked; cash, card and credit have their own account');
    }
    await this.change(auth, async (client, actor) => {
      await lock(client, `acc_link:${id}`);
      const column = LINK_COLUMN[source];
      const current = (await client.query<{ id: string; account_id: string | null }>(`SELECT id, account_id FROM acc_link WHERE ${column} = $1 AND branch_id = $2`, [id, auth.branchId])).rows[0];
      if (accountId !== null) {
        const fits = (await client.query<{ fits: boolean }>('SELECT acc_link_fits(id, $3) AS fits FROM acc_account WHERE id = $1 AND branch_id = $2',
          [accountId, auth.branchId, source === 'METHOD'])).rows[0];
        if (!fits) throw accountNotFound();
        if (!fits.fits) throw linkNotAllowed();
      }
      // The same choice again writes nothing (no audit row without a change).
      if ((current?.account_id ?? null) === accountId) return;
      if (current) await client.query('UPDATE acc_link SET account_id = $2, updated_by = $3 WHERE id = $1', [current.id, accountId, actor.id]);
      else {
        await client.query(`INSERT INTO acc_link (id, branch_id, ${column}, method_kind, account_id, updated_by) VALUES ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), auth.branchId, id, method?.kind ?? null, accountId, actor.id]);
      }
    });
    return this.snapshot(client => linksOf(client, auth.branchId, sources));
  }

  toSort({ limit, cursor, ...filters }: ToSortPageQuery, auth: AuthContext): Promise<ToSortPage> {
    return this.snapshot(client => toSortPage(client, auth.branchId, filters, limit, cursor));
  }

  exportToSort(filters: ToSortFilters, max: number, auth: AuthContext): Promise<ToSortLine[]> {
    return toSortExport(this.pool, auth.branchId, filters, max);
  }

  /** Contract 10.3, 6: the first lines clear the chosen ones on their own account; under acc_sort nothing is sorted twice. */
  async sortEntry(input: SortInput, retry: EntryRetry, auth: AuthContext): Promise<EntryDetailData> {
    const saved = await this.write('acc_entry', auth, retry, async (client, actor) => {
      const targets = await sortTargets(client, auth.branchId, input.settles.map(x => x.line_id));
      const cleared = input.settles.map(({ line_id, amount }) => {
        const target = targets.get(line_id);
        if (!target) throw lineNotFound({ line_id });
        if (target.reversal_waiting) throw new AppError(409, 'ENTRY_NOT_POSTED', 'A reversal of the entry of this line waits for the Owner', { line_id });
        if (paisa(amount) > paisa(target.left)) throw alreadySorted({ line_id, left_amount: target.left });
        if (input.entry_date < target.date) throw sortBeforeLine({ line_id, line_date: target.date });
        return { account_id: target.account_id, [target.is_debit ? 'credit' : 'debit']: amount, settles_line_id: line_id };
      });
      const accounts = new Map((await accountRows(client, auth.branchId)).map(account => [account.id, account]));
      const NEVER: readonly (SystemKey | null)[] = Object.values(TO_SORT_KEYS);
      input.lines.forEach((line, index) => {
        const account = accounts.get(line.account_id);
        const details = { line: index + 1, account_id: line.account_id };
        if (!account) throw accountNotFound();
        if (!account.active) throw accountInactive(details);
        // Cash that is really gone may go to the cash difference; an account "to sort" is only cleared, by `settles`.
        if (NEVER.includes(account.system_key) || (!account.hand_allowed && account.system_key !== 'CASH_DIFFERENCE')) throw accountNotByHand(details);
      });
      const lines = [...cleared, ...input.lines];
      checkBalanced(lines);
      const id = randomUUID();
      await client.query(
        `INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, created_by, request_key, request_hash) VALUES ($1, $2, 'SORT', $3::date, $4, $5, $6, $7)`,
        [id, auth.branchId, input.entry_date, input.narration, actor.id, retry.key, retry.hash],
      );
      await insertLines(client, auth.branchId, id, lines);
      return id;
    }, sortLock(auth.branchId));
    return saved!;
  }

  async checks(month: string, names: CheckNames, auth: AuthContext): Promise<Checks> {
    const lockedEnd = (await this.pool.query<{ last_day: string }>(
      `SELECT to_char(end_date, 'YYYY-MM-DD') AS last_day FROM acc_month WHERE branch_id = $1 AND start_date = $2::date AND status = 'LOCKED'`, [auth.branchId, `${month}-01`])).rows[0]?.last_day;
    // Only for information beside S-9b, so not of the snapshot below.
    const reportValue = lockedEnd === undefined ? null : await readStockValueAt(this.pool, auth, lockedEnd);
    return this.snapshot(async client => {
      if (!await isSetUp(client, auth.branchId)) throw notSetUp();
      const books = await booksStart(client, auth.branchId);
      const counter = buildChecks(month, books?.start_date ?? null, new Date().toISOString(), await checkFigures(client, auth.branchId, month, books), names);
      const purchase = await purchaseCheckFigures(client, auth.branchId, month, reportValue);
      return joinChecks(counter, books === null || purchase === null
        ? { suppliers: [], stock: [], closing_stock: null, late: [], unrated_wastage: [], unbooked_opening: [], pending_events: [] } : buildPurchaseChecks(books.start_date, purchase));
    });
  }

  sortPairs(auth: AuthContext): Promise<SortPair[]> {
    return this.snapshot(async client => {
      const pairs = await sortPairs(client, auth.branchId);
      const lines = new Map((await toSortLines(client, auth.branchId, pairs.flatMap(pair => pair.lines))).map(line => [line.line_id, line]));
      return pairs.map(({ lines: [cash, supplier], amount }) => ({ lines: [lines.get(cash)!, lines.get(supplier)!], amount }));
    });
  }

  async booksBegun(branchId: string): Promise<boolean> {
    return await booksStart(this.pool, branchId) !== null;
  }

  async postingBranches(): Promise<string[]> {
    return (await this.pool.query<{ branch_id: string }>(`SELECT DISTINCT branch_id FROM acc_entry WHERE kind = 'OPENING' ORDER BY branch_id`)).rows.map(row => row.branch_id);
  }

  pendingDays(branchId: string): Promise<PendingDay[]> {
    return pendingDays(this.pool, branchId);
  }

  pendingEvents(branchId: string): Promise<PendingEvent[]> {
    return pendingEvents(this.pool, branchId);
  }

  postDay(branchId: string, dayId: string, waitMs: number, stopped: () => boolean): Promise<PostingAnswer> {
    return this.ask('SELECT acc_post_counter_day($1, $2) AS answer', [branchId, dayId], waitMs, stopped);
  }

  postEvent(branchId: string, event: PendingEvent, waitMs: number, stopped: () => boolean): Promise<EventAnswer> {
    return this.ask('SELECT acc_post_event($1, $2, $3, $4) AS answer', [branchId, event.kind, event.source_id, event.step], waitMs, stopped);
  }

  /**
   * Asks again in the same transaction: its id is fixed by the first try, so only writers older than that are waited for
   * and later ones cannot put it off for ever. The deferred check of both sides runs at COMMIT.
   */
  private async ask<Answer extends string>(sql: string, params: unknown[], waitMs: number, stopped: () => boolean): Promise<Answer> {
    // A connection lost meanwhile (database restart) fails this day or event only: without a listener it would end the API process,
    // POS too. The listener covers the connection from the moment it is taken until it is given back, BEGIN and ROLLBACK too.
    // By callback, not await: the server's last word can come in the same packet as "ready", before an awaited step goes on.
    const lost = () => {};
    let used: PoolClient | undefined;
    const connect = () => new Promise<PoolClient>((done, failed) => {
      this.pool.connect((error, client) => {
        if (!client) return failed(error ?? new Error('No connection'));
        used = client.on('error', lost);
        done(client);
      });
    });
    try {
      return await inTransaction({ connect } as Pick<Pool, 'connect'> as Pool, 'BEGIN', async client => {
        for (const until = Date.now() + waitMs; ;) {
          const answer = (await client.query<{ answer: Answer }>(sql, params)).rows[0]!.answer;
          if (answer !== 'NOT_SETTLED' || stopped() || Date.now() >= until) return answer;
          await sleep(SETTLE_POLL_MS);
        }
      }, undefined, true);
    } catch (error) {
      throw mapAccountsGuard(error);
    } finally {
      used?.off('error', lost);
    }
  }

  async listEntries(query: EntryPageQuery, scope: EntryScope, auth: AuthContext): Promise<Page<EntryRecord>> {
    const rows = await entryRows(this.pool, auth.branchId, { ...query, limit: query.limit + 1, ...(scope.own ? { writerId: auth.userId } : {}) });
    return toPage(rows, query.limit, entry => entry.key, entry => entry.row);
  }

  async exportEntries(filters: EntryFilters, max: number, auth: AuthContext): Promise<EntryRecord[]> {
    return (await entryRows(this.pool, auth.branchId, { ...filters, limit: max + 1 })).map(entry => entry.row);
  }

  getEntry(id: string, scope: EntryScope, auth: AuthContext) {
    return entryDetail(this.pool, id, auth.branchId, scope.own ? auth.userId : undefined);
  }

  decide(id: string, input: DecisionInput, retry: EntryRetry, auth: AuthContext) {
    return this.write('acc_entry_decision', auth, retry, async (client, actor) => {
      if (actor.role !== 'OWNER') throw ownerOnly();
      const entry = (await client.query<{ entry_date: string }>(
        `SELECT to_char(entry_date, 'YYYY-MM-DD') AS entry_date FROM acc_entry WHERE id = $1 AND branch_id = $2`, [id, auth.branchId])).rows[0];
      if (!entry) return null;
      await holdOpenMonth(client, auth.branchId, entry.entry_date);
      await lock(client, `acc_entry:${id}`);
      const state = (await client.query<{ state: string }>('SELECT state FROM acc_entry_state WHERE id = $1', [id])).rows[0]!.state;
      if (state !== 'WAITING') throw entryNotWaiting();
      await client.query(
        `INSERT INTO acc_entry_decision (id, branch_id, entry_id, decision, reason, created_by, request_key, request_hash) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [randomUUID(), auth.branchId, id, input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', input.reason ?? null, actor.id, retry.key, retry.hash],
      );
      return id;
    });
  }

  reverse(id: string, reason: string, scope: EntryScope, retry: EntryRetry, auth: AuthContext) {
    // The opening lock, as saveOpening before the actor's row: whether the books have begun decides the date.
    return this.write('acc_entry', auth, retry, async (client, actor) => {
      const target = (await client.query<{ kind: string; created_by: string | null; entry_date: string }>(
        `SELECT kind, created_by, to_char(entry_date, 'YYYY-MM-DD') AS entry_date FROM acc_entry WHERE id = $1 AND branch_id = $2`, [id, auth.branchId])).rows[0];
      if (!target || (scope.own && target.created_by !== actor.id)) return null;
      if (target.kind === 'AUTO') throw entryIsAutomatic();
      if (target.kind === 'REVERSAL') throw entryIsReversal();
      if (target.kind === 'OPENING') throw entryIsOpening();
      // Contract 10.2, 5: on the entry's own day until an opening entry is live, then today (null). The guard repeats it.
      const begun = (await openingPlace(client, auth.branchId)).live !== null;
      await lock(client, sortLock(auth.branchId));
      await holdOpenMonth(client, auth.branchId, begun ? null : target.entry_date);
      await lock(client, `acc_entry:${id}`);
      const state = (await client.query<{ state: string }>('SELECT state FROM acc_entry_state WHERE id = $1', [id])).rows[0]!.state;
      if (state === 'REVERSAL_WAITING' || state === 'REVERSED') throw reversalExists();
      if (state !== 'POSTED') throw entryNotPosted();
      if ((await client.query('SELECT 1 FROM acc_to_sort_line WHERE entry_id = $1 AND sorted_amount + waiting_amount > 0 LIMIT 1', [id])).rowCount !== 0) throw lineIsSorted();
      return insertReversal(client, auth.branchId, id, reason, actor.id, retry);
    }, openingLock(auth.branchId));
  }

  async addFile(entryId: string, upload: FileUpload, scope: EntryScope, auth: AuthContext, storage: FileStorage, minFreeBytes: number,
    onOrphan?: (storagePath: string, removed: boolean) => void): Promise<{ file: EntryFile; replay: boolean } | null> {
    return this.change(auth, async (client, actor) => {
      const entry = (await client.query<{ created_by: string | null }>('SELECT created_by FROM acc_entry WHERE id = $1 AND branch_id = $2', [entryId, auth.branchId])).rows[0];
      if (!entry || (scope.own && entry.created_by !== actor.id)) return null;
      const stored = await storeFile(client, storage, {
        lockKey: JSON.stringify(['acc_entry_file', auth.branchId, auth.userId, upload.request_key]),
        replay: async c => {
          const previous = (await c.query<{ id: string; sha256: string; entry_id: string }>(
            'SELECT id, sha256, entry_id FROM acc_entry_file WHERE branch_id = $1 AND uploaded_by = $2 AND request_key = $3',
            [auth.branchId, actor.id, upload.request_key])).rows[0];
          if (!previous) return null;
          // The same key for another entry is another request.
          if (previous.entry_id !== entryId) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a file of another entry');
          return { sha256: previous.sha256, value: (await entryFiles(c, entryId, previous.id))[0]! };
        },
        check: async c => {
          // The insert guard takes the same per-entry lock and refuses a sixth file; checked first for a clear answer.
          await lock(c, `acc_entry_file:${entryId}`);
          const files = (await c.query<{ n: number }>('SELECT count(*)::int AS n FROM acc_entry_file WHERE entry_id = $1', [entryId])).rows[0]!.n;
          if (files >= ENTRY_FILE_LIMIT) throw new AppError(409, 'BILL_FILE_LIMIT', `An entry has at most ${ENTRY_FILE_LIMIT} files`, { limit: ENTRY_FILE_LIMIT });
        },
        insert: async (c, file) => {
          await c.query(
            `INSERT INTO acc_entry_file (id, branch_id, entry_id, media_type, size_bytes, original_size_bytes, sha256, storage_path, uploaded_by, request_key)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [file.id, auth.branchId, entryId, upload.media_type, file.size_bytes, upload.original_size_bytes, file.sha256, file.storage_path, actor.id,
              upload.request_key],
          );
          return (await entryFiles(c, entryId, file.id))[0]!;
        },
      }, {
        bytes: upload.bytes, extension: UPLOAD_FILE_EXTENSION[upload.media_type], minFreeBytes,
        storageFull: () => new AppError(503, 'BILL_FILE_STORAGE_UNAVAILABLE', 'The server disk is almost full; bill files cannot be stored. Tell the Owner.',
          { reason: 'DISK_FULL' }),
        ...(onOrphan ? { onOrphan } : {}),
      });
      return { file: stored.value, replay: stored.replay };
    });
  }

  async file(entryId: string, fileId: string, scope: EntryScope, auth: AuthContext): Promise<ServableEntryFile | null> {
    const row = (await this.pool.query<Omit<ServableEntryFile, 'entry_number'> & { series: string; number: string }>(
      `SELECT f.id, f.media_type, f.sha256, f.storage_path, e.series, e.entry_number::text AS number
       FROM acc_entry_file f JOIN acc_entry e ON e.id = f.entry_id
       WHERE f.id = $1 AND f.entry_id = $2 AND f.branch_id = $3 AND e.branch_id = $3 AND ($4::text IS NULL OR e.created_by::text = $4)`,
      [fileId, entryId, auth.branchId, scope.own ? auth.userId : null],
    )).rows[0];
    if (!row) return null;
    const { series, number, ...file } = row;
    return { ...file, entry_number: formatEntryNumber(series, number) };
  }

  ledger(query: LedgerQuery, auth: AuthContext) {
    return this.snapshot(client => ledgerOf(client, query, auth.branchId));
  }

  trialBalance(query: TrialBalanceQuery, auth: AuthContext) {
    return this.snapshot(client => trialBalanceOf(client, query, auth.branchId));
  }
}
