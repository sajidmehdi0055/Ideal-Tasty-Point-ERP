import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AuthContext } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import { toPage, type Page } from '../../inventory/domain/paging.js';
import { readActor, type ActorRow } from '../../inventory/persistence/actor-row.js';
import { readerFor, withTransaction } from '../../inventory/persistence/transaction.js';
import { inTransaction } from '../../platform/db/pg-transaction.js';
import type { FileStorage } from '../../platform/files/file-storage.js';
import type { FileUpload } from '../../platform/files/file-routes.js';
import { storeFile } from '../../platform/files/file-store.js';
import { UPLOAD_FILE_EXTENSION } from '../../platform/files/file-types.js';
import { assertSameRequest } from '../../platform/idempotency/idempotency.js';
import { fieldOf, isUniqueViolation } from '../../platform/pg-errors.js';
import type { AccountsRepository, EntryPageQuery, EntryRetry, EntryScope, ServableEntryFile } from '../application/accounts-repository.js';
import { CHART_SEED } from '../domain/chart.js';
import {
  ENTRY_FILE_LIMIT, firstYearEnd, formatEntryNumber, notBalanced, partyRequired, yearName, type Account, type AccountInput, type AccountListQuery,
  type AccountPatch, type DecisionInput, type EntryDetailData, type EntryFile, type EntryFilters, type EntryInput, type EntryRecord, type LedgerQuery,
  type TrialBalanceQuery, type YearData,
} from '../domain/ledger.js';
import { accountRows, entryDetail, entryFiles, entryRows, ledgerOf, trialBalanceOf, yearRows, yearsData } from './ledger-sql.js';

/**
 * Mahir parity slice 10.1 (docs/engineering/mahir-10.1-ledger-core-contract.md 3, 4, 7). Every write is one READ
 * COMMITTED transaction. An entry, decision or reversal: request lock → the first record of the same key → the acting
 * user's row → the checks → the insert-only rows; the database guards take the locks in the order of contract 4
 * (month row FOR SHARE → the entry's lock → the counter row), repeat the checks, give the number and write the audit
 * row. The application writes no audit row and never updates or deletes an entry.
 */
type Db = Pick<PoolClient, 'query'>;

const RAISED = 'P0001';
const FOREIGN_KEY_VIOLATION = '23503';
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
const monthStateChanged = () => new AppError(409, 'MONTH_STATE_CHANGED', 'The month was locked or reopened meanwhile; look at it again');
const entryNotWaiting = () => new AppError(409, 'ENTRY_NOT_WAITING', 'This entry is not waiting for approval (any more)');
const entryNotPosted = () => new AppError(409, 'ENTRY_NOT_POSTED', 'Only an entry that counts can be reversed');
const reversalExists = () => new AppError(409, 'REVERSAL_EXISTS', 'This entry already has a reversal');
const entryIsAutomatic = () => new AppError(409, 'ENTRY_IS_AUTOMATIC', 'An automatic entry is corrected where it was written, not reversed by hand');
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
  if (code === FOREIGN_KEY_VIOLATION && /^acc_entry_line_(customer|rider|supplier|staff)/.test(constraint)) return partyNotFound();
  return error;
}

const lock = (db: Db, key: string) => db.query('SELECT acc_lock($1)', [key]);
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

export class PgAccountsRepository implements AccountsRepository {
  constructor(private readonly pool: Pool) {}

  /** One write transaction with the acting user's row (FOR SHARE); guard errors come back as the API's errors. */
  private async change<T>(auth: AuthContext, work: (client: PoolClient, actor: ActorRow) => Promise<T>): Promise<T> {
    try {
      return await withTransaction(this.pool, async client => work(client, await readActor(client, auth, { lock: true })));
    } catch (error) {
      throw mapAccountsGuard(error);
    }
  }

  /** An entry, decision or reversal: the request lock, the stored record of the same key, then `work`; answers the entry's view. */
  private async write(table: RetryTable, auth: AuthContext, retry: EntryRetry, work: (client: PoolClient, actor: ActorRow) => Promise<string | null>) {
    try {
      // The view is read after commit: the database checks the balance of an entry only then.
      const entryId = await withTransaction(this.pool, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [JSON.stringify([table, auth.branchId, auth.userId, retry.key])]);
        return await replayOf(client, table, auth, retry) ?? await work(client, await readActor(client, auth, { lock: true }));
      });
      return entryId === null ? null : await entryDetail(readerFor(this.pool), entryId, auth.branchId);
    } catch (error) {
      throw mapAccountsGuard(error);
    }
  }

  /** Several figures of one moment: one read-only snapshot. */
  private snapshot<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return inTransaction(this.pool, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', work, undefined, true);
  }

  listAccounts(query: AccountListQuery, auth: AuthContext): Promise<Account[]> {
    return accountRows(readerFor(this.pool), auth.branchId, query);
  }

  createAccount(input: AccountInput, auth: AuthContext): Promise<Account> {
    return this.change(auth, async (client, actor) => {
      if (!await isSetUp(client, auth.branchId)) throw notSetUp();
      const id = randomUUID();
      await client.query(
        `INSERT INTO acc_account (id, branch_id, code, name, account_group, system_key, hand_allowed, party_kind, created_by)
         VALUES ($1, $2, $3, $4, $5, NULL, true, NULL, $6)`,
        [id, auth.branchId, input.code, input.name, input.account_group, actor.id],
      );
      return (await accountRows(client, auth.branchId, { id }))[0]!;
    });
  }

  updateAccount(id: string, patch: AccountPatch, auth: AuthContext): Promise<Account | null> {
    return this.change(auth, async (client, actor) => {
      const current = (await client.query<{ system_key: string | null; account_group: string }>(
        'SELECT system_key, account_group FROM acc_account WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, auth.branchId])).rows[0];
      if (!current) return null;
      const regrouped = patch.account_group !== undefined && patch.account_group !== current.account_group;
      if (current.system_key !== null && (patch.active === false || regrouped)) throw systemAccount();
      if (regrouped && (await client.query('SELECT 1 FROM acc_entry_line WHERE account_id = $1 LIMIT 1', [id])).rowCount !== 0) throw accountInUse();
      await client.query(
        `UPDATE acc_account SET code = COALESCE($3, code), name = COALESCE($4, name), account_group = COALESCE($5, account_group),
           active = COALESCE($6, active), updated_by = $7
         WHERE id = $1 AND branch_id = $2`,
        [id, auth.branchId, patch.code ?? null, patch.name ?? null, patch.account_group ?? null, patch.active ?? null, actor.id],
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
        `INSERT INTO acc_account (id, branch_id, code, name, account_group, system_key, hand_allowed, party_kind, created_by)
         SELECT gen_random_uuid(), $1, t.code, t.name, t.account_group, t.system_key, t.hand_allowed, t.party_kind, $2
         FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::boolean[], $8::text[]) AS t(code, name, account_group, system_key, hand_allowed, party_kind)`,
        [auth.branchId, actor.id, CHART_SEED.map(a => a.code), CHART_SEED.map(a => a.name), CHART_SEED.map(a => a.group), CHART_SEED.map(a => a.system_key),
          CHART_SEED.map(a => a.hand_allowed), CHART_SEED.map(a => a.party_kind)],
      );
      const endDate = firstYearEnd(startDate);
      await client.query('INSERT INTO acc_year (id, branch_id, name, start_date, end_date, created_by) VALUES ($1, $2, $3, $4::date, $5::date, $6)',
        [randomUUID(), auth.branchId, yearName(endDate), startDate, endDate, actor.id]);
      return { accounts: await accountRows(client, auth.branchId), years: await yearRows(client, auth.branchId) };
    });
  }

  years(auth: AuthContext) {
    return yearsData(readerFor(this.pool), auth.branchId);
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

  setMonthState(monthId: string, action: 'LOCK' | 'REOPEN', reason: string | null, auth: AuthContext): Promise<YearData | null> {
    return this.change(auth, async (client, actor) => {
      if (action === 'REOPEN' && actor.role !== 'OWNER') throw ownerOnly();
      // The month row is taken first: this waits for every posting that holds it, and the checks see what they committed.
      const month = (await client.query<{ year_id: string; status: 'OPEN' | 'LOCKED'; year_status: string; over: boolean }>(
        `SELECT m.year_id, m.status, y.status AS year_status, (m.end_date < acc_today()) AS over
         FROM acc_month m JOIN acc_year y ON y.id = m.year_id WHERE m.id = $1 AND m.branch_id = $2 FOR UPDATE OF m`,
        [monthId, auth.branchId])).rows[0];
      if (!month) return null;
      const target = action === 'LOCK' ? 'LOCKED' : 'OPEN';
      if (month.status === target) throw monthStateChanged();
      if (month.year_status === 'CLOSED') throw yearClosed();
      if (action === 'LOCK') {
        if (!month.over) throw monthNotOver();
        // Its own statement, after the row lock: it sees the entries of the postings the lock waited for.
        const waiting = (await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM acc_entry e JOIN acc_month m ON m.id = $1 AND e.branch_id = m.branch_id AND e.entry_date BETWEEN m.start_date AND m.end_date
           WHERE e.needs_decision AND NOT EXISTS (SELECT 1 FROM acc_entry_decision d WHERE d.entry_id = e.id)`, [monthId])).rows[0]!.n;
        if (waiting > 0) throw monthHasWaiting({ waiting_entries: waiting });
      }
      await client.query('UPDATE acc_month SET status = $3, changed_by = $4, reason = $5 WHERE id = $1 AND branch_id = $2',
        [monthId, auth.branchId, target, actor.id, reason]);
      return (await yearRows(client, auth.branchId, month.year_id))[0]!;
    });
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
      await client.query(
        `INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, customer_id, supplier_id, rider_id, staff_id, remark)
         SELECT gen_random_uuid(), $1, $2, t.line_no, t.account_id, t.debit, t.credit, t.customer_id, t.supplier_id, t.rider_id, t.staff_id, t.remark
         FROM unnest($3::uuid[], $4::numeric[], $5::numeric[], $6::uuid[], $7::uuid[], $8::uuid[], $9::uuid[], $10::text[])
           WITH ORDINALITY AS t(account_id, debit, credit, customer_id, supplier_id, rider_id, staff_id, remark, line_no)`,
        [auth.branchId, id, input.lines.map(l => l.account_id), input.lines.map(l => l.debit ?? '0'), input.lines.map(l => l.credit ?? '0'),
          input.lines.map(l => l.customer_id ?? null), input.lines.map(l => l.supplier_id ?? null), input.lines.map(l => l.rider_id ?? null),
          input.lines.map(l => l.staff_id ?? null), input.lines.map(l => l.remark ?? null)],
      );
      return id;
    });
    return saved!;
  }

  async listEntries(query: EntryPageQuery, scope: EntryScope, auth: AuthContext): Promise<Page<EntryRecord>> {
    const rows = await entryRows(readerFor(this.pool), auth.branchId, { ...query, limit: query.limit + 1, ...(scope.own ? { writerId: auth.userId } : {}) });
    return toPage(rows, query.limit, entry => entry.key, entry => entry.row);
  }

  async exportEntries(filters: EntryFilters, max: number, auth: AuthContext): Promise<EntryRecord[]> {
    return (await entryRows(readerFor(this.pool), auth.branchId, { ...filters, limit: max + 1 })).map(entry => entry.row);
  }

  getEntry(id: string, scope: EntryScope, auth: AuthContext) {
    return entryDetail(readerFor(this.pool), id, auth.branchId, scope.own ? auth.userId : undefined);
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
    return this.write('acc_entry', auth, retry, async (client, actor) => {
      const target = (await client.query<{ kind: string; created_by: string | null }>(
        'SELECT kind, created_by FROM acc_entry WHERE id = $1 AND branch_id = $2', [id, auth.branchId])).rows[0];
      if (!target || (scope.own && target.created_by !== actor.id)) return null;
      await holdOpenMonth(client, auth.branchId, null);
      await lock(client, `acc_entry:${id}`);
      if (target.kind === 'AUTO') throw entryIsAutomatic();
      if (target.kind === 'REVERSAL') throw entryIsReversal();
      const state = (await client.query<{ state: string }>('SELECT state FROM acc_entry_state WHERE id = $1', [id])).rows[0]!.state;
      if (state === 'REVERSAL_WAITING' || state === 'REVERSED') throw reversalExists();
      if (state !== 'POSTED') throw entryNotPosted();
      const reversalId = randomUUID();
      await client.query(
        `INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, reverses_entry_id, created_by, request_key, request_hash)
         VALUES ($1, $2, 'REVERSAL', acc_today(), $3, $4, $5, $6, $7)`,
        [reversalId, auth.branchId, reason, id, actor.id, retry.key, retry.hash],
      );
      // The exact mirror (the database checks it at commit): the same lines with the sides exchanged.
      await client.query(
        `INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, customer_id, supplier_id, rider_id, staff_id, remark)
         SELECT gen_random_uuid(), l.branch_id, $1, l.line_no, l.account_id, l.credit, l.debit, l.customer_id, l.supplier_id, l.rider_id, l.staff_id, l.remark
         FROM acc_entry_line l WHERE l.entry_id = $2 ORDER BY l.line_no`,
        [reversalId, id],
      );
      return reversalId;
    });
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
    const row = (await readerFor(this.pool).query<Omit<ServableEntryFile, 'entry_number'> & { series: string; number: string }>(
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
