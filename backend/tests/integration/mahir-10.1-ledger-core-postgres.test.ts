import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHART_SEED, SYSTEM_KEYS } from '../../src/accounts/domain/chart.js';
import { png } from '../helpers/image-fixtures.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 10.1, ledger core (docs/engineering/mahir-10.1-ledger-core-contract.md 9, points 1 to 10), on
 * real PostgreSQL through the real login and HTTP as the runtime role, and with direct SQL as the runtime role and as
 * the schema owner: balanced entries, insert-only tables, the Owner's approval, reversal, year and month lock, races,
 * system accounts, the unique source of an automatic entry, ledger and trial balance, branch isolation, permissions,
 * retries and the voucher photo. Point 11 (migration) is in mahir-10.1-migration-postgres.test.ts.
 */
const dir = mkdtempSync(join(tmpdir(), 'itp-acc-files-'));
const h = createHarness('mahir101', { billFiles: { dir, freeBytes: async () => 100 * 1024 ** 3 } });
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const API = '/api/accounts';
const NOWHERE = '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10';
const HASH = 'a'.repeat(64);
let today = '';
let lastMonth = '';
let startDate = '';
let keyNo = 0;
const key = () => ({ 'idempotency-key': `k101-${keyNo += 1}` });

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = key()) =>
  (await h.ok(who, 'POST', `${API}${url}`, body, status, headers)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', `${API}${url}`)).json();
const tried = async (who: string, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown, headers: Record<string, string> = key()) => {
  const response = await h.call(who, method, `${API}${url}`, body, method === 'POST' ? headers : {});
  let json: Json = {};
  try { json = response.json(); } catch { /* a CSV or a file */ }
  return { status: response.statusCode, error: json.error as string | undefined, body: json };
};
const count = (table: string, where = 'true', params: unknown[] = []) => h.count(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, params);
const paisa = (amount: string) => {
  const negative = amount.startsWith('-');
  const [whole = '0', decimals = ''] = amount.replace('-', '').split('.');
  const value = BigInt(whole) * 100n + BigInt(decimals.padEnd(2, '0'));
  return negative ? -value : value;
};

/** A new ordinary account of the group (the Owner holds accounts.chart.manage). */
let codeNo = 7000;
const account = async (group = 'EXPENSE', who = 'Owner'): Promise<string> =>
  (await post(who, '/accounts', { code: String(codeNo += 1), name: uniq('Khata'), account_group: group })).id;
const systemAccount = async (systemKey: string, branch = 'branch-main') =>
  (await h.admin.query('SELECT id FROM acc_account WHERE branch_id = $1 AND system_key = $2', [branch, systemKey])).rows[0].id as string;
const entryBody = (debit: string, credit: string, amount: string, extra: Json = {}): Json => ({
  kind: 'JOURNAL', entry_date: today, narration: 'Test entry',
  lines: [{ account_id: debit, debit: amount }, { account_id: credit, credit: amount }], ...extra,
});
const write = async (who: string, debit: string, credit: string, amount: string, extra: Json = {}) => post(who, '/entries', entryBody(debit, credit, amount, extra));
const balance = async (accountId: string) => (await get('Owner', `/ledger?account_id=${accountId}`)).closing_balance as string;
const approve = (id: string) => post('Owner', `/entries/${id}/decision`, { decision: 'APPROVE' }, 200);
const reject = (id: string, reason = 'Not this month') => post('Owner', `/entries/${id}/decision`, { decision: 'REJECT', reason }, 200);
const entry = (id: string, who = 'Owner') => get(who, `/entries/${id}`);
const monthOf = async (date: string, branch = 'branch-main') =>
  (await h.admin.query('SELECT id FROM acc_month WHERE branch_id = $1 AND $2::date BETWEEN start_date AND end_date', [branch, date])).rows[0].id as string;
const monthStatus = async (id: string) => (await h.admin.query('SELECT status FROM acc_month WHERE id = $1', [id])).rows[0].status as string;
/** Sets a month's state without its guard (schema owner only): for states the rules never let arise. */
const forceMonth = async (id: string, status: 'OPEN' | 'LOCKED') => {
  await h.admin.query(`BEGIN; ALTER TABLE acc_month DISABLE TRIGGER acc_month_guard; ALTER TABLE acc_month DISABLE TRIGGER acc_month_audit;
    UPDATE acc_month SET status = '${status}', changed_by = '${h.users.Owner!.id}', changed_at = now(), reason = 'test' WHERE id = '${id}';
    ALTER TABLE acc_month ENABLE TRIGGER acc_month_guard; ALTER TABLE acc_month ENABLE TRIGGER acc_month_audit; COMMIT;`);
};
/** One direct-SQL transaction on a pool; resolves with the error of the first failing statement (also COMMIT), else null. */
const sqlTx = async (pool: typeof h.admin, statements: [string, unknown[]?][]): Promise<string | null> => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [text, params] of statements) await client.query(text, params ?? []);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return (error as Error).message;
  } finally {
    client.release();
  }
};
const entrySql = (id: string, who: string, date = today): [string, unknown[]] => [
  `INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, created_by, request_key, request_hash) VALUES ($1, 'branch-main', 'JOURNAL', $2::date, 'Direct', $3, $4, $5)`,
  [id, date, h.users[who]!.id, `sql-${id}`, HASH]];
const lineSql = (entryId: string, lineNo: number, accountId: string, debit: string, credit: string, extra: Json = {}): [string, unknown[]] => [
  `INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit, customer_id, rider_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
  [randomUUID(), extra.branch ?? 'branch-main', entryId, lineNo, accountId, debit, credit, extra.customer ?? null, extra.rider ?? null]];
/** An automatic entry, written by the schema owner (the runtime role has no right on the source columns in 10.1). */
const autoEntry = async (source: { kind: string; id: string; step: string }, debit: string, credit: string, extra: Json = {}) => {
  const id = randomUUID();
  const error = await sqlTx(h.admin, [
    [`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, source_step, rule_version)
      VALUES ($1, 'branch-main', 'AUTO', $2::date, 'Automatic', $3, $4, $5, 1)`, [id, today, source.kind, source.id, source.step]],
    lineSql(id, 1, debit, '50', '0', extra.debit), lineSql(id, 2, credit, '0', '50', extra.credit),
  ]);
  return { id, error };
};

let cash = '';
let bank = '';
beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Manager2', 'MANAGER', { overrides: [['accounts.period.lock', 'GRANT'], ['accounts.chart.manage', 'GRANT'], ['accounts.ledger.view', 'GRANT']] });
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  const dates = (await h.admin.query(`SELECT to_char(d, 'YYYY-MM-DD') AS today, to_char((date_trunc('month', d) - interval '1 day')::date, 'YYYY-MM-DD') AS last_month,
    to_char((date_trunc('month', d) - interval '2 months')::date, 'YYYY-MM-DD') AS start FROM (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS d) t`)).rows[0];
  today = dates.today;
  lastMonth = dates.last_month;
  startDate = dates.start;
}, 120_000);
afterAll(async () => {
  await h.tearDown();
  await rm(dir, { recursive: true, force: true });
});

describe('set-up, chart and years', () => {
  it('before the set-up: an empty chart, no year, an entry is refused; only an Owner sets up, once', async () => {
    expect(await get('Owner', '/accounts')).toEqual([]);
    expect(await get('Owner', '/years')).toEqual({ today, years: [] });
    expect(await tried('Owner', 'POST', '/accounts', { code: '9000', name: 'Early', account_group: 'EXPENSE' })).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
    expect(await tried('Owner', 'POST', '/years', { start_date: '2027-07-01' })).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
    for (const who of ['Manager', 'Manager2', 'Accountant', 'Cashier']) expect((await tried(who, 'POST', '/setup', { start_date: startDate })).status).toBe(403);
    expect((await tried('Owner', 'POST', '/setup', { start_date: today.slice(0, 8) + '02' })).status).toBe(400);
    expect((await tried('Owner', 'POST', '/setup', { start_date: startDate }, {})).status).toBe(400);
    expect((await tried('Owner', 'POST', '/setup', { start_date: startDate, branch_id: 'branch-other' })).status).toBe(400);

    const done = await post('Owner', '/setup', { start_date: startDate });
    expect(done.accounts).toHaveLength(CHART_SEED.length);
    expect(done.accounts.map((a: Json) => [a.code, a.name, a.account_group, a.system_key, a.hand_allowed, a.party_kind]))
      .toEqual(CHART_SEED.map(a => [a.code, a.name, a.group, a.system_key, a.hand_allowed, a.party_kind]));
    expect(done.accounts.every((a: Json) => a.active)).toBe(true);
    expect(done.accounts.map((a: Json) => a.system_key).filter(Boolean).sort()).toEqual([...SYSTEM_KEYS].sort());
    expect(done.accounts.find((a: Json) => a.code === '1110')).toMatchObject({ name: 'Bank', system_key: null, hand_allowed: true });
    expect(done.accounts.find((a: Json) => a.code === '1120')).toMatchObject({ name: 'JazzCash / Easypaisa', system_key: null });
    // The first year: from the start date to the next 30 June, with its months.
    expect(done.years).toHaveLength(1);
    const year = done.years[0];
    const endYear = Number(startDate.slice(5, 7)) <= 6 ? Number(startDate.slice(0, 4)) : Number(startDate.slice(0, 4)) + 1;
    expect(year).toMatchObject({ name: `${endYear - 1}-${String(endYear % 100).padStart(2, '0')}`, start_date: startDate, end_date: `${endYear}-06-30`, status: 'OPEN' });
    expect(year.months[0]).toMatchObject({ start_date: startDate, status: 'OPEN', changed_by_name: null, reason: null, waiting_entries: 0, over: true, allowed: { lock: true, reopen: false } });
    expect(year.months.at(-1).end_date).toBe(`${endYear}-06-30`);
    for (const [index, month] of year.months.entries()) {
      expect(month.start_date.endsWith('-01')).toBe(true);
      if (index > 0) expect(month.start_date > year.months[index - 1].end_date).toBe(true);
    }
    expect(await tried('Owner', 'POST', '/setup', { start_date: startDate })).toMatchObject({ status: 409, error: 'ALREADY_SET_UP' });
    expect(await count('acc_account', `branch_id = 'branch-main'`)).toBe(CHART_SEED.length);
    expect(await count('acc_audit', `action = 'ACCOUNT_CREATE'`)).toBe(CHART_SEED.length);
    expect(await count('acc_audit', `action = 'YEAR_CREATE'`)).toBe(1);

    // A year for today, should the first one already be over (a run in July or August).
    for (;;) {
      const years = (await get('Owner', '/years')).years as Json[];
      if (years[0]!.end_date >= today) break;
      const next = (await h.admin.query(`SELECT to_char($1::date + 1, 'YYYY-MM-DD') AS d`, [years[0]!.end_date])).rows[0].d;
      await post('Owner', '/years', { start_date: next });
    }
    // The other branch has its own chart and year.
    await post('Other', '/setup', { start_date: startDate });
    expect(await count('acc_account')).toBe(2 * CHART_SEED.length);
    cash = await systemAccount('OFFICE_CASH');
    bank = (await h.admin.query(`SELECT id FROM acc_account WHERE branch_id = 'branch-main' AND code = '1110'`)).rows[0].id;
  });

  it('the next year follows the last one, July to June; an overlap or a gap is refused', async () => {
    const years = (await get('Owner', '/years')).years as Json[];
    const last = years[0]!;
    const next = (await h.admin.query(`SELECT to_char($1::date + 1, 'YYYY-MM-DD') AS d`, [last.end_date])).rows[0].d as string;
    expect(next.endsWith('-07-01')).toBe(true);
    expect(await tried('Owner', 'POST', '/years', { start_date: last.start_date })).toMatchObject({ status: 409, error: 'YEAR_OVERLAP' });
    const later = `${Number(next.slice(0, 4)) + 1}-07-01`;
    expect(await tried('Owner', 'POST', '/years', { start_date: later })).toMatchObject({ status: 400, error: 'YEAR_NOT_NEXT', body: { next_start: next } });
    expect((await tried('Manager', 'POST', '/years', { start_date: next })).status).toBe(403);
    expect((await tried('Accountant', 'POST', '/years', { start_date: next })).status).toBe(403);
    const created = await post('Manager2', '/years', { start_date: next });
    const endYear = Number(next.slice(0, 4)) + 1;
    expect(created).toMatchObject({ name: `${endYear - 1}-${String(endYear % 100).padStart(2, '0')}`, start_date: next, end_date: `${endYear}-06-30`, status: 'OPEN' });
    expect(created.months).toHaveLength(12);
    expect(created.months[0].allowed).toEqual({ lock: false, reopen: false });
    expect(await tried('Owner', 'POST', '/years', { start_date: next })).toMatchObject({ status: 409, error: 'YEAR_OVERLAP' });
    // The database refuses an overlapping year and a part-month year also from direct SQL.
    const direct = (start: string, end: string) => sqlTx(h.runtime, [[
      `INSERT INTO acc_year (id, branch_id, name, start_date, end_date, created_by) VALUES ($1, 'branch-main', $2, $3::date, $4::date, $5)`,
      [randomUUID(), uniq('Y').slice(0, 20), start, end, h.users.Owner!.id]]]);
    expect(await direct(last.start_date, last.end_date)).toMatch(/YEAR_OVERLAP/);
    expect(await direct('2031-07-02', '2032-06-30')).toMatch(/acc_year_whole_months/);
    expect(await sqlTx(h.runtime, [[`INSERT INTO acc_month (id, branch_id, year_id, start_date, end_date) VALUES ($1, 'branch-main', $2, '2040-01-01', '2040-01-31')`,
      [randomUUID(), last.id]]])).toMatch(/permission denied/);
  });
});

describe('1. an entry must balance', () => {
  it('the service refuses an unbalanced, one-line, zero or two-sided entry', async () => {
    const expense = await account();
    const before = await count('acc_entry');
    const refused = async (lines: Json[]) => tried('Owner', 'POST', '/entries', { kind: 'EXPENSE', entry_date: today, narration: 'Bijli', lines });
    expect(await refused([{ account_id: expense, debit: '100' }, { account_id: cash, credit: '90' }]))
      .toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED', body: { reason: 'SIDES_DIFFER', debit: '100.00', credit: '90.00' } });
    expect(await refused([{ account_id: expense, debit: '100' }])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED', body: { reason: 'TOO_FEW_LINES' } });
    expect(await refused([])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED' });
    expect(await refused([{ account_id: expense, debit: '0' }, { account_id: cash, credit: '0' }])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED', body: { reason: 'LINE_ONE_SIDE', line: 1 } });
    expect(await refused([{ account_id: expense }, { account_id: cash, credit: '10' }])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED' });
    expect(await refused([{ account_id: expense, debit: '10', credit: '10' }, { account_id: cash, credit: '10', debit: '10' }])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED' });
    for (const amount of ['-5', '1.234', '1e3', 100]) {
      expect((await refused([{ account_id: expense, debit: amount }, { account_id: cash, credit: '5' }])).status).toBe(400);
    }
    expect(await count('acc_entry')).toBe(before);
    const saved = await write('Owner', expense, cash, '100.5', { kind: 'EXPENSE', narration: 'Bijli ka bill', reference: 'REF-1' });
    expect(saved).toMatchObject({ number: expect.stringMatching(/^JV-\d{6}$/), kind: 'EXPENSE', entry_date: today, narration: 'Bijli ka bill', reference: 'REF-1',
      state: 'POSTED', amount: '100.50', created_by_name: 'Owner Person', created_role: 'OWNER', decision: null, reverses: null, reversal: null, file_count: 0,
      allowed: { decide: false, reverse: true, add_file: true } });
    expect(saved.lines).toMatchObject([{ line_no: 1, account: { id: expense }, debit: '100.50', credit: '0.00' }, { line_no: 2, account: { id: cash }, debit: '0.00', credit: '100.50' }]);
  });

  it('the database refuses the same from direct SQL as the runtime role, at commit', async () => {
    const expense = await account();
    const before = await count('acc_entry');
    const id = () => randomUUID();
    let e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Owner')])).toMatch(/ENTRY_NOT_BALANCED/);
    e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Owner'), lineSql(e, 1, expense, '100', '0')])).toMatch(/ENTRY_NOT_BALANCED/);
    e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Owner'), lineSql(e, 1, expense, '100', '0'), lineSql(e, 2, cash, '0', '99.99')])).toMatch(/ENTRY_NOT_BALANCED/);
    e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Owner'), lineSql(e, 1, expense, '0', '0'), lineSql(e, 2, cash, '0', '0')])).toMatch(/acc_entry_line_one_side/);
    e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Owner'), lineSql(e, 1, expense, '-5', '0'), lineSql(e, 2, cash, '0', '-5')])).toMatch(/acc_entry_line_one_side/);
    e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Owner'), lineSql(e, 1, expense, '5', '5'), lineSql(e, 2, cash, '5', '5')])).toMatch(/acc_entry_line_one_side/);
    // Lines not numbered 1 … n, and the check cannot be put off past the commit.
    e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Owner'), lineSql(e, 1, expense, '5', '0'), lineSql(e, 3, cash, '0', '5')])).toMatch(/ENTRY_NOT_BALANCED/);
    e = id();
    expect(await sqlTx(h.runtime, [['SET CONSTRAINTS ALL DEFERRED'], entrySql(e, 'Owner'), lineSql(e, 1, expense, '9', '0')])).toMatch(/ENTRY_NOT_BALANCED/);
    expect(await count('acc_entry')).toBe(before);
    // A balanced one is accepted; the database stamps number, role, state and date fields itself.
    e = id();
    expect(await sqlTx(h.runtime, [entrySql(e, 'Accountant'), lineSql(e, 1, expense, '7', '0'), lineSql(e, 2, cash, '0', '7')])).toBeNull();
    const row = (await h.admin.query('SELECT series, entry_number, created_role, needs_decision, event_date = entry_date AS same_day FROM acc_entry WHERE id = $1', [e])).rows[0];
    expect(row).toMatchObject({ series: 'JV', created_role: 'ACCOUNTANT', needs_decision: true, same_day: true });
    // The stamped columns and the kinds of later slices cannot be written by the runtime role.
    expect(await sqlTx(h.runtime, [[`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, created_by, request_key, request_hash, needs_decision)
      VALUES ($1, 'branch-main', 'JOURNAL', $2::date, 'x', $3, 'sql-nd', $4, false)`, [id(), today, h.users.Accountant!.id, HASH]]])).toMatch(/permission denied/);
    for (const kind of ['SORT', 'OPENING', 'YEAR_CLOSE']) {
      expect(await sqlTx(h.runtime, [[`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, created_by, request_key, request_hash)
        VALUES ($1, 'branch-main', $2, $3::date, 'x', $4, $5, $6)`, [id(), kind, today, h.users.Owner!.id, `sql-${kind}`, HASH]]])).toMatch(/ENTRY_KIND_NOT_BUILT/);
    }
    // REPEATABLE READ would hide what the last lock holder committed: refused.
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await expect(client.query(...entrySql(id(), 'Owner'))).rejects.toThrow(/READ COMMITTED/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('2. insert-only', () => {
  it('no role updates, deletes or truncates an entry, line, decision, file or audit row, or adds a line to an old entry', async () => {
    const expense = await account();
    const waiting = await write('Accountant', expense, cash, '10');
    await approve(waiting.id);
    for (const table of ['acc_entry', 'acc_entry_line', 'acc_entry_decision', 'acc_entry_file', 'acc_audit', 'acc_source_skip']) {
      const column = table === 'acc_audit' ? 'action' : table === 'acc_source_skip' ? 'reason' : 'branch_id';
      await expect(h.runtime.query(`UPDATE ${table} SET ${column} = ${column}`)).rejects.toThrow(/permission denied/);
      await expect(h.runtime.query(`DELETE FROM ${table}`)).rejects.toThrow(/permission denied/);
      await expect(h.runtime.query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/permission denied/);
      await expect(h.admin.query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/insert-only/);
    }
    // Also the owner of the tables is stopped by the triggers.
    for (const table of ['acc_entry', 'acc_entry_line', 'acc_entry_decision', 'acc_audit']) {
      const column = table === 'acc_audit' ? 'action' : 'branch_id';
      await expect(h.admin.query(`UPDATE ${table} SET ${column} = ${column}`)).rejects.toThrow(/insert-only/);
      await expect(h.admin.query(`DELETE FROM ${table}`)).rejects.toThrow(/insert-only/);
    }
    await expect(h.runtime.query(`INSERT INTO acc_audit (id, branch_id, action, entity_id, after_data, occurred_at) VALUES ($1, 'branch-main', 'ENTRY_CREATE', $1, '{}', now())`,
      [randomUUID()])).rejects.toThrow(/permission denied/);
    for (const pool of [h.runtime, h.admin]) {
      expect(await sqlTx(pool, [lineSql(waiting.id, 3, expense, '5', '0'), lineSql(waiting.id, 4, cash, '0', '5')])).toMatch(/only together with its entry/);
    }
    for (const table of ['acc_account', 'acc_year', 'acc_month', 'acc_doc_counter']) {
      await expect(h.runtime.query(`DELETE FROM ${table}`)).rejects.toThrow(/permission denied/);
      await expect(h.admin.query(`DELETE FROM ${table}`)).rejects.toThrow(/insert-only/);
      await expect(h.admin.query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/insert-only/);
    }
    // The entry counter moves only to the next number, also for the runtime role and the owner (Security review MINOR-1).
    const counter = async () => (await h.admin.query(`SELECT series, last_number::int AS n FROM acc_doc_counter WHERE branch_id = 'branch-main' ORDER BY series`)).rows;
    const counterBefore = await counter();
    expect(counterBefore.some(row => row.series === 'JV')).toBe(true);
    for (const pool of [h.runtime, h.admin]) {
      for (const value of ['0', '999', 'last_number', 'last_number - 1', 'last_number + 2']) {
        await expect(pool.query(`UPDATE acc_doc_counter SET last_number = ${value} WHERE branch_id = 'branch-main' AND series = 'JV'`)).rejects.toThrow(/only moves to the next number/);
      }
      for (const value of [0, 2, 500]) {
        await expect(pool.query(`INSERT INTO acc_doc_counter (branch_id, series, last_number) VALUES ('branch-counter-test', 'JV', $1)`, [value]))
          .rejects.toThrow(/starts at 1|acc_doc_counter_last_number_check/);
      }
    }
    await expect(h.runtime.query(`UPDATE acc_doc_counter SET series = 'AE' WHERE branch_id = 'branch-main' AND series = 'JV'`)).rejects.toThrow(/permission denied/);
    await expect(h.admin.query(`UPDATE acc_doc_counter SET branch_id = 'branch-counter-test', last_number = last_number + 1 WHERE branch_id = 'branch-main' AND series = 'JV'`))
      .rejects.toThrow(/only moves to the next number/);
    await expect(h.runtime.query('TRUNCATE acc_doc_counter')).rejects.toThrow(/permission denied/);
    expect(await counter()).toEqual(counterBefore);
    expect((await entry(waiting.id)).lines).toHaveLength(2);
    // One audit row per write, by the database.
    const audit = (await h.admin.query(`SELECT action, actor_id, actor_role FROM acc_audit WHERE entity_id = $1 OR entity_id = (SELECT id FROM acc_entry_decision WHERE entry_id = $1)
      ORDER BY occurred_at`, [waiting.id])).rows;
    expect(audit).toEqual([{ action: 'ENTRY_CREATE', actor_id: h.users.Accountant!.id, actor_role: 'ACCOUNTANT' }, { action: 'ENTRY_APPROVE', actor_id: h.users.Owner!.id, actor_role: 'OWNER' }]);
  });
});

describe('3. the Owner approves what others write (Q-7 a)', () => {
  it('an Accountant or Manager entry changes no balance until approved; the Owner\'s own counts at once; a rejected one never counts', async () => {
    const expense = await account();
    const paidFrom = await account('ASSET');
    let expected = 0;
    for (const [who, role] of [['Accountant', 'ACCOUNTANT'], ['Manager', 'MANAGER']] as const) {
      const saved = await write(who, expense, paidFrom, '250', { kind: 'EXPENSE' });
      expect(saved).toMatchObject({ state: 'WAITING', created_role: role, posted_at: null, decision: null, allowed: { decide: false, reverse: false } });
      expect(await balance(expense)).toBe(`${expected.toFixed(2)}`);
      expect((await entry(saved.id)).allowed).toMatchObject({ decide: true, reverse: false });
      expect((await tried(who, 'POST', `/entries/${saved.id}/decision`, { decision: 'APPROVE' })).status).toBe(403);
      expect((await tried('Owner', 'POST', `/entries/${saved.id}/decision`, { decision: 'REJECT' })).status).toBe(400);
      expect((await tried('Owner', 'POST', `/entries/${saved.id}/decision`, { decision: 'APPROVE', reason: 'ok' })).status).toBe(400);
      const done = await approve(saved.id);
      expect(done).toMatchObject({ state: 'POSTED', decision: { outcome: 'APPROVED', reason: null, by: 'Owner Person' }, allowed: { decide: false, reverse: true } });
      expect(done.posted_at).toBe(done.decision.at);
      expected += 250;
      expect(await balance(expense)).toBe(expected.toFixed(2));
      expect(await balance(paidFrom)).toBe((-expected).toFixed(2));
      expect(await tried('Owner', 'POST', `/entries/${saved.id}/decision`, { decision: 'REJECT', reason: 'Late' })).toMatchObject({ status: 409, error: 'ENTRY_NOT_WAITING' });
    }
    const own = await write('Owner', expense, paidFrom, '50');
    expect(own).toMatchObject({ state: 'POSTED', decision: null });
    expect(own.posted_at).toBe(own.created_at);
    expect(await balance(expense)).toBe('550.00');
    expect(await tried('Owner', 'POST', `/entries/${own.id}/decision`, { decision: 'APPROVE' })).toMatchObject({ status: 409, error: 'ENTRY_NOT_WAITING' });

    const refused = await write('Accountant', expense, paidFrom, '999');
    const rejected = await reject(refused.id, 'Bill nahi hai');
    expect(rejected).toMatchObject({ state: 'REJECTED', posted_at: null, decision: { outcome: 'REJECTED', reason: 'Bill nahi hai', by: 'Owner Person' }, allowed: { decide: false, reverse: false } });
    expect(await balance(expense)).toBe('550.00');
    expect(await tried('Owner', 'POST', `/entries/${refused.id}/decision`, { decision: 'APPROVE' })).toMatchObject({ status: 409, error: 'ENTRY_NOT_WAITING' });
    expect(await tried('Owner', 'POST', `/entries/${refused.id}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'ENTRY_NOT_POSTED' });
    // A rejected entry keeps its number: the next one follows it.
    const next = await write('Owner', expense, paidFrom, '1');
    expect(Number(next.number.slice(3))).toBe(Number(refused.number.slice(3)) + 1);
    // The database: a decision only by an Owner, once, only on an entry that waits.
    const waiting = await write('Manager', expense, paidFrom, '5');
    const decide = (entryId: string, who: string) => sqlTx(h.runtime, [[
      `INSERT INTO acc_entry_decision (id, branch_id, entry_id, decision, created_by, request_key, request_hash) VALUES ($1, 'branch-main', $2, 'APPROVED', $3, $4, $5)`,
      [randomUUID(), entryId, h.users[who]!.id, `sqld-${randomUUID()}`, HASH]]]);
    expect(await decide(waiting.id, 'Manager')).toMatch(/ACC_OWNER_ONLY/);
    expect(await decide(waiting.id, 'Other')).toMatch(/ACTOR_INVALID/);
    expect(await decide(own.id, 'Owner')).toMatch(/ENTRY_NOT_WAITING/);
    expect(await decide(waiting.id, 'Owner')).toBeNull();
    expect(await decide(waiting.id, 'Owner')).toMatch(/ENTRY_NOT_WAITING/);
  });

  it('the (b) variant is one function: with it nothing waits', async () => {
    expect((await h.admin.query(`SELECT acc_needs_decision('OWNER') AS owner, acc_needs_decision('MANAGER') AS manager, acc_needs_decision('ACCOUNTANT') AS accountant`)).rows[0])
      .toEqual({ owner: false, manager: true, accountant: true });
    const expense = await account();
    const id = randomUUID();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`CREATE OR REPLACE FUNCTION acc_needs_decision(p_role text) RETURNS boolean LANGUAGE sql IMMUTABLE RETURN false`);
      await client.query(...entrySql(id, 'Accountant'));
      await client.query(...lineSql(id, 1, expense, '40', '0'));
      await client.query(...lineSql(id, 2, cash, '0', '40'));
      expect((await client.query('SELECT needs_decision, (SELECT state FROM acc_entry_state WHERE id = e.id) AS state FROM acc_entry e WHERE id = $1', [id])).rows[0])
        .toEqual({ needs_decision: false, state: 'POSTED' });
      expect((await client.query('SELECT sum(debit) AS d FROM acc_ledger_line WHERE entry_id = $1', [id])).rows[0].d).toBe('40.00');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await count('acc_entry', 'id = $1', [id])).toBe(0);
    expect((await h.admin.query(`SELECT acc_needs_decision('MANAGER') AS manager`)).rows[0].manager).toBe(true);
  });
});

describe('4. reversal', () => {
  it('restores every balance, both entries stay, a second live one is refused; a rejected one allows a new one', async () => {
    const expense = await account();
    const paidFrom = await account('ASSET');
    const original = await write('Owner', expense, paidFrom, '300', { lines: [
      { account_id: expense, debit: '200', remark: 'Part one' }, { account_id: expense, debit: '100' }, { account_id: paidFrom, credit: '300' }] });
    expect([await balance(expense), await balance(paidFrom)]).toEqual(['300.00', '-300.00']);
    expect((await tried('Owner', 'POST', `/entries/${original.id}/reversal`, {})).status).toBe(400);

    // An Accountant's reversal waits: nothing changes, and a second one is refused.
    const asked = await post('Accountant', `/entries/${original.id}/reversal`, { reason: 'Ghalat khata' });
    expect(asked).toMatchObject({ kind: 'REVERSAL', state: 'WAITING', entry_date: today, narration: 'Ghalat khata', amount: '300.00', reverses: { id: original.id, number: original.number } });
    expect(asked.lines).toMatchObject([{ account: { id: expense }, debit: '0.00', credit: '200.00', remark: 'Part one' }, { account: { id: expense }, credit: '100.00' },
      { account: { id: paidFrom }, debit: '300.00', credit: '0.00' }]);
    expect(await entry(original.id)).toMatchObject({ state: 'REVERSAL_WAITING', reversal: { id: asked.id, number: asked.number }, allowed: { reverse: false } });
    expect([await balance(expense), await balance(paidFrom)]).toEqual(['300.00', '-300.00']);
    expect(await tried('Owner', 'POST', `/entries/${original.id}/reversal`, { reason: 'Again' })).toMatchObject({ status: 409, error: 'REVERSAL_EXISTS' });
    await reject(asked.id, 'Theek hai');
    expect(await entry(original.id)).toMatchObject({ state: 'POSTED', reversal: null, allowed: { reverse: true } });
    expect([await balance(expense), await balance(paidFrom)]).toEqual(['300.00', '-300.00']);

    const reversal = await post('Owner', `/entries/${original.id}/reversal`, { reason: 'Do dafa likh di' });
    expect(reversal).toMatchObject({ kind: 'REVERSAL', state: 'POSTED', reverses: { id: original.id }, allowed: { reverse: false } });
    expect([await balance(expense), await balance(paidFrom)]).toEqual(['0.00', '0.00']);
    expect(await entry(original.id)).toMatchObject({ state: 'REVERSED', reversal: { id: reversal.id, number: reversal.number }, amount: '300.00' });
    expect((await entry(original.id)).lines).toEqual(original.lines);
    expect(await tried('Owner', 'POST', `/entries/${original.id}/reversal`, { reason: 'Again' })).toMatchObject({ status: 409, error: 'REVERSAL_EXISTS' });
    expect(await tried('Owner', 'POST', `/entries/${reversal.id}/reversal`, { reason: 'Back' })).toMatchObject({ status: 409, error: 'ENTRY_IS_REVERSAL' });
    // Both stay in the ledger of the account, and add up to zero.
    const ledger = await get('Owner', `/ledger?account_id=${paidFrom}`);
    expect(ledger.lines.map((line: Json) => [line.number, line.debit, line.credit, line.balance]))
      .toEqual([[original.number, '0.00', '300.00', '-300.00'], [reversal.number, '300.00', '0.00', '0.00']]);
    // A waiting entry and an automatic one are not reversed.
    const waiting = await write('Manager', expense, paidFrom, '5');
    expect(await tried('Manager', 'POST', `/entries/${waiting.id}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'ENTRY_NOT_POSTED' });
    const auto = await autoEntry({ kind: 'TEST_EVENT', id: randomUUID(), step: 'POST' }, expense, paidFrom);
    expect(auto.error).toBeNull();
    expect(await entry(auto.id)).toMatchObject({ number: expect.stringMatching(/^AE-\d{6}$/), kind: 'AUTO', state: 'POSTED', created_by_name: null, created_role: null, allowed: { reverse: false } });
    expect(await tried('Owner', 'POST', `/entries/${auto.id}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'ENTRY_IS_AUTOMATIC' });
  });

  it('the database refuses a reversal that is not the exact mirror, of a waiting entry, or a second one', async () => {
    const expense = await account();
    const posted = await write('Owner', expense, cash, '80');
    const reversalSql = (id: string, of: string): [string, unknown[]] => [
      `INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, reverses_entry_id, created_by, request_key, request_hash)
       VALUES ($1, 'branch-main', 'REVERSAL', '2001-01-01', 'Direct reversal', $2, $3, $4, $5)`, [id, of, h.users.Owner!.id, `sqlr-${id}`, HASH]];
    let id = randomUUID();
    expect(await sqlTx(h.runtime, [reversalSql(id, posted.id), lineSql(id, 1, expense, '0', '70'), lineSql(id, 2, cash, '70', '0')])).toMatch(/REVERSAL_NOT_MIRROR/);
    id = randomUUID();
    expect(await sqlTx(h.runtime, [reversalSql(id, posted.id), lineSql(id, 1, expense, '80', '0'), lineSql(id, 2, cash, '0', '80')])).toMatch(/REVERSAL_NOT_MIRROR/);
    id = randomUUID();
    expect(await sqlTx(h.runtime, [reversalSql(id, posted.id), lineSql(id, 1, cash, '80', '0'), lineSql(id, 2, expense, '0', '80')])).toMatch(/REVERSAL_NOT_MIRROR/);
    const waiting = await write('Accountant', expense, cash, '5');
    id = randomUUID();
    expect(await sqlTx(h.runtime, [reversalSql(id, waiting.id)])).toMatch(/ENTRY_NOT_POSTED/);
    // The exact mirror is accepted, dated today whatever date was sent; then a second one is refused.
    id = randomUUID();
    expect(await sqlTx(h.runtime, [reversalSql(id, posted.id), lineSql(id, 1, expense, '0', '80'), lineSql(id, 2, cash, '80', '0')])).toBeNull();
    expect((await entry(id)).entry_date).toBe(today);
    expect(await sqlTx(h.runtime, [reversalSql(randomUUID(), posted.id)])).toMatch(/REVERSAL_EXISTS/);
    expect(await sqlTx(h.runtime, [reversalSql(randomUUID(), id)])).toMatch(/ENTRY_IS_REVERSAL/);
  });
});

describe('5. year and month lock', () => {
  it('no year, a locked month and a closed year refuse entry, approval and reversal', async () => {
    const expense = await account();
    expect(await tried('Owner', 'POST', '/entries', entryBody(expense, cash, '10', { entry_date: '2001-03-05' }))).toMatchObject({ status: 409, error: 'NO_YEAR' });
    expect(await sqlTx(h.runtime, [entrySql(randomUUID(), 'Owner', '2001-03-05')])).toMatch(/NO_YEAR/);

    const month = await monthOf(today);
    const posted = await write('Owner', expense, cash, '20');
    const waiting = await write('Accountant', expense, cash, '30');
    // The current month is never locked by the rules; forced here to prove the refusals.
    await forceMonth(month, 'LOCKED');
    expect(await tried('Owner', 'POST', '/entries', entryBody(expense, cash, '10'))).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    expect(await tried('Owner', 'POST', `/entries/${waiting.id}/decision`, { decision: 'APPROVE' })).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    expect(await tried('Owner', 'POST', `/entries/${waiting.id}/decision`, { decision: 'REJECT', reason: 'x' })).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    expect(await tried('Owner', 'POST', `/entries/${posted.id}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    expect(await sqlTx(h.runtime, [entrySql(randomUUID(), 'Owner')])).toMatch(/MONTH_LOCKED/);
    expect(await sqlTx(h.runtime, [[`INSERT INTO acc_entry_decision (id, branch_id, entry_id, decision, created_by, request_key, request_hash)
      VALUES ($1, 'branch-main', $2, 'APPROVED', $3, 'sql-locked', $4)`, [randomUUID(), waiting.id, h.users.Owner!.id, HASH]]])).toMatch(/MONTH_LOCKED/);
    await forceMonth(month, 'OPEN');

    const year = (await h.admin.query('SELECT year_id FROM acc_month WHERE id = $1', [month])).rows[0].year_id;
    await h.admin.query(`UPDATE acc_year SET status = 'CLOSED', closed_by = $2, closed_at = now() WHERE id = $1`, [year, h.users.Owner!.id]);
    expect(await tried('Owner', 'POST', '/entries', entryBody(expense, cash, '10'))).toMatchObject({ status: 409, error: 'YEAR_CLOSED' });
    expect(await tried('Owner', 'POST', `/entries/${waiting.id}/decision`, { decision: 'APPROVE' })).toMatchObject({ status: 409, error: 'YEAR_CLOSED' });
    expect(await tried('Owner', 'POST', `/entries/${posted.id}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'YEAR_CLOSED' });
    expect(await tried('Owner', 'POST', `/months/${await monthOf(lastMonth)}/lock`, {})).toMatchObject({ status: 409, error: 'YEAR_CLOSED' });
    await h.admin.query(`UPDATE acc_year SET status = 'OPEN', closed_by = NULL, closed_at = NULL WHERE id = $1`, [year]);
    // A year's dates never change, also for the owner of the table.
    await expect(h.admin.query(`UPDATE acc_year SET end_date = end_date + 30 WHERE id = $1`, [year])).rejects.toThrow(/only its status changes/);
    await expect(h.runtime.query(`UPDATE acc_year SET status = 'CLOSED' WHERE id = $1`, [year])).rejects.toThrow(/permission denied/);

    expect(await balance(expense)).toBe('20.00');
    await approve(waiting.id);
    await post('Owner', `/entries/${posted.id}/reversal`, { reason: 'Ab theek' });
    expect(await balance(expense)).toBe('30.00');
  });

  it('lock: not the current month, not with a waiting entry; reopen: Owner only, with a reason, audited', async () => {
    const expense = await account();
    const current = await monthOf(today);
    const previous = await monthOf(lastMonth);
    expect(await tried('Owner', 'POST', `/months/${current}/lock`, {})).toMatchObject({ status: 409, error: 'MONTH_NOT_OVER' });
    expect(await tried('Owner', 'POST', `/months/${NOWHERE}/lock`, {})).toMatchObject({ status: 404, error: 'MONTH_NOT_FOUND' });
    expect(await tried('Owner', 'POST', `/months/not-an-id/lock`, {})).toMatchObject({ status: 404, error: 'MONTH_NOT_FOUND' });
    expect((await tried('Owner', 'POST', `/months/${previous}/lock`, { reason: 'x' })).status).toBe(400);

    const waiting = await write('Accountant', expense, cash, '15', { entry_date: lastMonth });
    expect(await tried('Owner', 'POST', `/months/${previous}/lock`, {})).toMatchObject({ status: 409, error: 'MONTH_HAS_WAITING', body: { waiting_entries: 1 } });
    const listed = ((await get('Owner', '/years')).years as Json[]).flatMap(y => y.months).find((m: Json) => m.id === previous);
    expect(listed).toMatchObject({ status: 'OPEN', over: true, waiting_entries: 1, allowed: { lock: false, reopen: false } });
    await approve(waiting.id);

    for (const who of ['Manager', 'Accountant', 'Cashier']) expect((await tried(who, 'POST', `/months/${previous}/lock`, {})).status).toBe(403);
    const locked = await post('Manager2', `/months/${previous}/lock`, {}, 200);
    const lockedMonth = locked.months.find((m: Json) => m.id === previous);
    expect(lockedMonth).toMatchObject({ status: 'LOCKED', changed_by_name: 'Manager2 Person', reason: null, allowed: { lock: false, reopen: false } });
    expect(await tried('Owner', 'POST', `/months/${previous}/lock`, {})).toMatchObject({ status: 409, error: 'MONTH_STATE_CHANGED' });
    expect(await tried('Owner', 'POST', '/entries', entryBody(expense, cash, '10', { entry_date: lastMonth }))).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    expect(await balance(expense)).toBe('15.00');

    // Reopen: Owner only (the code is never grantable), with a reason.
    expect((await tried('Manager2', 'POST', `/months/${previous}/reopen`, { reason: 'Bhool gaye' })).status).toBe(403);
    expect((await tried('Accountant', 'POST', `/months/${previous}/reopen`, { reason: 'Bhool gaye' })).status).toBe(403);
    expect((await tried('Owner', 'POST', `/months/${previous}/reopen`, {})).status).toBe(400);
    expect((await tried('Owner', 'POST', `/months/${previous}/reopen`, { reason: '   ' })).status).toBe(400);
    expect(await monthStatus(previous)).toBe('LOCKED');
    const reopened = await post('Owner', `/months/${previous}/reopen`, { reason: 'Ek bill reh gaya' }, 200);
    expect(reopened.months.find((m: Json) => m.id === previous)).toMatchObject({ status: 'OPEN', changed_by_name: 'Owner Person', reason: 'Ek bill reh gaya', allowed: { lock: true, reopen: false } });
    expect(await tried('Owner', 'POST', `/months/${previous}/reopen`, { reason: 'Again' })).toMatchObject({ status: 409, error: 'MONTH_STATE_CHANGED' });
    await write('Owner', expense, cash, '10', { entry_date: lastMonth });
    const audit = (await h.admin.query(`SELECT action, actor_id, actor_role, before_data->>'status' AS before, after_data->>'status' AS after, after_data->>'reason' AS reason
      FROM acc_audit WHERE entity_id = $1 ORDER BY occurred_at`, [previous])).rows;
    expect(audit).toEqual([
      { action: 'MONTH_LOCK', actor_id: h.users.Manager2!.id, actor_role: 'MANAGER', before: 'OPEN', after: 'LOCKED', reason: null },
      { action: 'MONTH_REOPEN', actor_id: h.users.Owner!.id, actor_role: 'OWNER', before: 'LOCKED', after: 'OPEN', reason: 'Ek bill reh gaya' },
    ]);
    // The database repeats every rule for direct SQL as the runtime role.
    const set = (monthId: string, status: string, who: string, reason: string | null = null) =>
      sqlTx(h.runtime, [['UPDATE acc_month SET status = $2, changed_by = $3, reason = $4 WHERE id = $1', [monthId, status, h.users[who]!.id, reason]]]);
    expect(await set(current, 'LOCKED', 'Owner')).toMatch(/MONTH_NOT_OVER/);
    const again = await write('Accountant', expense, cash, '1', { entry_date: lastMonth });
    expect(await set(previous, 'LOCKED', 'Owner')).toMatch(/MONTH_HAS_WAITING/);
    await reject(again.id);
    expect(await set(previous, 'LOCKED', 'Owner')).toBeNull();
    expect(await set(previous, 'OPEN', 'Manager2', 'Reason')).toMatch(/ACC_OWNER_ONLY/);
    expect(await set(previous, 'OPEN', 'Owner')).toMatch(/needs its reason/);
    expect(await set(previous, 'LOCKED', 'Owner')).toMatch(/MONTH_STATE_CHANGED/);
    await expect(h.runtime.query(`UPDATE acc_month SET end_date = end_date + 1 WHERE id = $1`, [previous])).rejects.toThrow(/permission denied/);
    expect(await set(previous, 'OPEN', 'Owner', 'Test ke baad')).toBeNull();
  });
});

describe('6. races', () => {
  it('20 parallel entries get 20 numbers without a gap', async () => {
    const expense = await account();
    const before = Number((await h.admin.query(`SELECT COALESCE(max(entry_number), 0) AS n FROM acc_entry WHERE branch_id = 'branch-main' AND series = 'JV'`)).rows[0].n);
    const writers = ['Owner', 'Accountant', 'Manager', 'Manager2'];
    const saved = await Promise.all(Array.from({ length: 20 }, (_, index) => write(writers[index % 4]!, expense, cash, String(index + 1))));
    const numbers = saved.map(e => Number(e.number.slice(3))).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, index) => before + index + 1));
    expect(Number((await h.admin.query(`SELECT last_number AS n FROM acc_doc_counter WHERE branch_id = 'branch-main' AND series = 'JV'`)).rows[0].n)).toBe(before + 20);
    for (const waiting of saved.filter(e => e.state === 'WAITING')) await approve(waiting.id);
    expect(await balance(expense)).toBe('210.00');
  });

  it('two approvals, and approve against reject: exactly one decision', async () => {
    const expense = await account();
    for (const second of [{ decision: 'APPROVE' }, { decision: 'REJECT', reason: 'No' }]) {
      const waiting = await write('Accountant', expense, bank, '60');
      const results = await Promise.all([
        tried('Owner', 'POST', `/entries/${waiting.id}/decision`, { decision: 'APPROVE' }), tried('Owner', 'POST', `/entries/${waiting.id}/decision`, second)]);
      expect(results.map(r => r.status).sort()).toEqual([200, 409]);
      expect(results.find(r => r.status === 409)!.error).toBe('ENTRY_NOT_WAITING');
      expect(await count('acc_entry_decision', 'entry_id = $1', [waiting.id])).toBe(1);
      const winner = results.find(r => r.status === 200)!.body;
      expect((await entry(waiting.id)).state).toBe(winner.state);
    }
    const counted = await count('acc_entry e JOIN acc_entry_state s ON s.id = e.id JOIN acc_entry_line l ON l.entry_id = e.id', `l.account_id = $1 AND s.state = 'POSTED'`, [expense]);
    expect(await balance(expense)).toBe((counted * 60).toFixed(2));
  });

  it('two reversals of one entry in parallel: one is written, the other refused', async () => {
    const expense = await account();
    for (const pair of [['Owner', 'Owner'], ['Owner', 'Accountant'], ['Accountant', 'Manager2']] as const) {
      const posted = await write('Owner', expense, bank, '45');
      const results = await Promise.all(pair.map(who => tried(who, 'POST', `/entries/${posted.id}/reversal`, { reason: 'Race' })));
      expect(results.map(r => r.status).sort()).toEqual([201, 409]);
      expect(results.find(r => r.status === 409)!.error).toBe('REVERSAL_EXISTS');
      expect(await count('acc_entry', 'reverses_entry_id = $1', [posted.id])).toBe(1);
    }
  });

  it('posting against the month lock: whichever is first wins, and a locked month never holds a waiting entry or a later entry', async () => {
    const expense = await account();
    const previous = await monthOf(lastMonth);
    for (const writer of ['Owner', 'Accountant']) {
      expect(await monthStatus(previous)).toBe('OPEN');
      const posts = Array.from({ length: 6 }, () => tried(writer, 'POST', '/entries', entryBody(expense, bank, '10', { entry_date: lastMonth })));
      const [locked, ...written] = await Promise.all([tried('Manager2', 'POST', `/months/${previous}/lock`, {}), ...posts]);
      for (const result of written) expect([201, 409]).toContain(result.status);
      for (const result of written.filter(r => r.status === 409)) expect(result.error).toBe('MONTH_LOCKED');
      const waitingInMonth = await count('acc_entry e JOIN acc_entry_state s ON s.id = e.id JOIN acc_month m ON e.entry_date BETWEEN m.start_date AND m.end_date AND m.branch_id = e.branch_id',
        `m.id = $1 AND s.state = 'WAITING'`, [previous]);
      if (locked!.status === 200) {
        expect(await monthStatus(previous)).toBe('LOCKED');
        expect(waitingInMonth).toBe(0);
        // Every entry of the month was committed before the lock.
        expect(await count('acc_entry e JOIN acc_month m ON e.entry_date BETWEEN m.start_date AND m.end_date AND m.branch_id = e.branch_id', 'm.id = $1 AND e.created_at > m.changed_at', [previous])).toBe(0);
        await post('Owner', `/months/${previous}/reopen`, { reason: 'Race test' }, 200);
      } else {
        expect(locked).toMatchObject({ status: 409, error: 'MONTH_HAS_WAITING' });
        expect(await monthStatus(previous)).toBe('OPEN');
        expect(waitingInMonth).toBeGreaterThan(0);
      }
      for (const result of written.filter(r => r.status === 201 && r.body.state === 'WAITING')) await reject(result.body.id);
    }
    // Deterministic: a posting transaction that holds the month makes the lock wait, and the lock then sees its entry.
    const client = await h.runtime.connect();
    const id = randomUUID();
    try {
      await client.query('BEGIN');
      await client.query(...entrySql(id, 'Accountant', lastMonth));
      await client.query(...lineSql(id, 1, expense, '3', '0'));
      await client.query(...lineSql(id, 2, bank, '0', '3'));
      let settled = false;
      const locking = tried('Owner', 'POST', `/months/${previous}/lock`, {}).then(result => { settled = true; return result; });
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(settled).toBe(false);
      await client.query('COMMIT');
      expect(await locking).toMatchObject({ status: 409, error: 'MONTH_HAS_WAITING' });
    } finally {
      client.release();
    }
    await reject(id);
    // And the other way round: a lock that is not yet committed makes the posting wait, then refuses it.
    const locker = await h.runtime.connect();
    try {
      await locker.query('BEGIN');
      await locker.query(`UPDATE acc_month SET status = 'LOCKED', changed_by = $2 WHERE id = $1`, [previous, h.users.Owner!.id]);
      let settled = false;
      const posting = tried('Owner', 'POST', '/entries', entryBody(expense, bank, '10', { entry_date: lastMonth })).then(result => { settled = true; return result; });
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(settled).toBe(false);
      await locker.query('COMMIT');
      expect(await posting).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    } finally {
      locker.release();
    }
    await post('Owner', `/months/${previous}/reopen`, { reason: 'Race test done' }, 200);
  });
});

describe('7. accounts', () => {
  it('renaming or renumbering a system account changes no behaviour; switching it off, its key or its group is refused', async () => {
    const expense = await account();
    const office = await systemAccount('OFFICE_CASH');
    await write('Owner', expense, office, '10');
    const before = await balance(office);
    const renamed = (await h.ok('Owner', 'PATCH', `${API}/accounts/${office}`, { code: '1021', name: uniq('Daftar ka cash') })).json();
    expect(renamed).toMatchObject({ id: office, code: '1021', system_key: 'OFFICE_CASH', hand_allowed: true, active: true, account_group: 'ASSET' });
    expect(await systemAccount('OFFICE_CASH')).toBe(office);
    await write('Owner', expense, office, '5');
    expect(paisa(await balance(office))).toBe(paisa(before) - 500n);
    expect((await get('Owner', `/ledger?account_id=${office}`)).account).toMatchObject({ code: '1021', name: renamed.name });
    expect(await tried('Owner', 'PATCH', `/accounts/${office}`, { active: false })).toMatchObject({ status: 409, error: 'SYSTEM_ACCOUNT' });
    expect(await tried('Owner', 'PATCH', `/accounts/${office}`, { account_group: 'EXPENSE' })).toMatchObject({ status: 409, error: 'SYSTEM_ACCOUNT' });
    for (const body of [{ system_key: null }, { system_key: 'SALES' }, { hand_allowed: false }, { party_kind: 'STAFF' }, {}]) {
      expect((await tried('Owner', 'PATCH', `/accounts/${office}`, body)).status).toBe(400);
    }
    // The same group and "still on" are no change, so they pass.
    expect((await tried('Owner', 'PATCH', `/accounts/${office}`, { account_group: 'ASSET', active: true })).status).toBe(200);
    // The database: the key, hand_allowed and party_kind are fixed for everybody.
    const set = (pool: typeof h.admin, change: string) => sqlTx(pool, [[`UPDATE acc_account SET ${change}, updated_by = $2 WHERE id = $1`, [office, h.users.Owner!.id]]]);
    expect(await set(h.admin, `system_key = NULL`)).toMatch(/SYSTEM_ACCOUNT/);
    expect(await set(h.admin, `system_key = 'SALES'`)).toMatch(/SYSTEM_ACCOUNT|acc_account_system_key_unique/);
    expect(await set(h.admin, `active = false`)).toMatch(/SYSTEM_ACCOUNT/);
    expect(await set(h.admin, `account_group = 'EXPENSE'`)).toMatch(/SYSTEM_ACCOUNT/);
    expect(await set(h.admin, `hand_allowed = false`)).toMatch(/fixed/);
    expect(await set(h.admin, `party_kind = 'STAFF'`)).toMatch(/fixed/);
    expect(await set(h.runtime, `system_key = NULL`)).toMatch(/permission denied/);
    expect(await set(h.runtime, `hand_allowed = false`)).toMatch(/permission denied/);
    expect(await set(h.runtime, `active = false`)).toMatch(/SYSTEM_ACCOUNT/);
    await h.ok('Owner', 'PATCH', `${API}/accounts/${office}`, { code: '1020', name: 'Office cash' });
    const audit = (await h.admin.query(`SELECT before_data->>'code' AS before, after_data->>'code' AS after FROM acc_audit WHERE entity_id = $1 AND action = 'ACCOUNT_UPDATE' ORDER BY occurred_at`, [office])).rows;
    expect(audit[0]).toEqual({ before: '1020', after: '1021' });
    expect(audit.at(-1)).toEqual({ before: '1021', after: '1020' });
  });

  it('an ordinary account: code and name are unique, the group is fixed once it has a line, a switched-off or software-only account takes no hand entry', async () => {
    expect((await tried('Manager', 'POST', '/accounts', { code: '8001', name: 'X', account_group: 'EXPENSE' })).status).toBe(403);
    expect((await tried('Accountant', 'POST', '/accounts', { code: '8001', name: 'X', account_group: 'EXPENSE' })).status).toBe(403);
    for (const body of [{ code: '80 01', name: 'X', account_group: 'EXPENSE' }, { code: '8001', name: ' ', account_group: 'EXPENSE' }, { code: '8001', name: 'X', account_group: 'PROFIT' },
      { code: '8001', name: 'X', account_group: 'EXPENSE', system_key: 'SALES' }, { code: '8001', name: 'X', account_group: 'EXPENSE', hand_allowed: false }]) {
      expect((await tried('Owner', 'POST', '/accounts', body)).status).toBe(400);
    }
    expect((await tried('Owner', 'POST', '/accounts', { code: '8001', name: 'X', account_group: 'EXPENSE' }, {})).status).toBe(400);
    const name = uniq('Chai pani');
    const created = await post('Manager2', '/accounts', { code: '8001', name, account_group: 'EXPENSE' });
    expect(created).toMatchObject({ code: '8001', name, account_group: 'EXPENSE', system_key: null, hand_allowed: true, party_kind: null, active: true });
    expect(await tried('Owner', 'POST', '/accounts', { code: '8001', name: uniq('Other'), account_group: 'EXPENSE' })).toMatchObject({ status: 409, error: 'ACCOUNT_CODE_EXISTS' });
    expect(await tried('Owner', 'POST', '/accounts', { code: '8002', name: name.toUpperCase(), account_group: 'ASSET' })).toMatchObject({ status: 409, error: 'ACCOUNT_NAME_EXISTS' });
    expect(await tried('Owner', 'PATCH', `/accounts/${created.id}`, { code: '1010' })).toMatchObject({ status: 409, error: 'ACCOUNT_CODE_EXISTS' });
    expect(await tried('Owner', 'PATCH', `/accounts/${created.id}`, { name: 'counter ka galla' })).toMatchObject({ status: 409, error: 'ACCOUNT_NAME_EXISTS' });
    expect(await tried('Owner', 'PATCH', `/accounts/${NOWHERE}`, { name: 'x' })).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
    // The group may change while the account has no line, never after.
    expect((await h.ok('Owner', 'PATCH', `${API}/accounts/${created.id}`, { account_group: 'FOOD_COST' })).json().account_group).toBe('FOOD_COST');
    const waiting = await write('Accountant', created.id, cash, '10');
    expect(await tried('Owner', 'PATCH', `/accounts/${created.id}`, { account_group: 'EXPENSE' })).toMatchObject({ status: 409, error: 'ACCOUNT_IN_USE' });
    expect(await sqlTx(h.runtime, [[`UPDATE acc_account SET account_group = 'EXPENSE', updated_by = $2 WHERE id = $1`, [created.id, h.users.Owner!.id]]])).toMatch(/ACCOUNT_IN_USE/);
    // Switched off: no new hand-written line, but it stays in the chart and an entry that waits can still be decided.
    expect((await h.ok('Owner', 'PATCH', `${API}/accounts/${created.id}`, { active: false })).json().active).toBe(false);
    expect(await tried('Owner', 'POST', '/entries', entryBody(created.id, cash, '10'))).toMatchObject({ status: 409, error: 'ACCOUNT_INACTIVE', body: { line: 1, account_id: created.id } });
    const direct = randomUUID();
    expect(await sqlTx(h.runtime, [entrySql(direct, 'Owner'), lineSql(direct, 1, created.id, '5', '0'), lineSql(direct, 2, cash, '0', '5')])).toMatch(/ACCOUNT_INACTIVE/);
    await approve(waiting.id);
    expect((await get('Owner', '/accounts?active=false')).map((a: Json) => a.id)).toContain(created.id);
    expect((await get('Owner', '/accounts?active=true')).map((a: Json) => a.id)).not.toContain(created.id);
    // Reversing an entry of a switched-off account still restores its balance.
    await post('Owner', `/entries/${waiting.id}/reversal`, { reason: 'Khata band kar diya' });
    expect(await balance(created.id)).toBe('0.00');
    // An account the software writes takes no hand-written line.
    const counter = await systemAccount('COUNTER_CASH');
    expect(await tried('Owner', 'POST', '/entries', entryBody(await account(), counter, '10'))).toMatchObject({ status: 409, error: 'ACCOUNT_NOT_BY_HAND', body: { line: 2 } });
    const byHand = randomUUID();
    expect(await sqlTx(h.runtime, [entrySql(byHand, 'Owner'), lineSql(byHand, 1, created.id, '5', '0'), lineSql(byHand, 2, counter, '0', '5')])).toMatch(/ACCOUNT_INACTIVE|ACCOUNT_NOT_BY_HAND/);
    const csv = await h.ok('Owner', 'GET', `${API}/accounts/export.csv`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.body).toContain('Code,Account,Group,Written by,Names,Active');
    expect(csv.body).toContain('1010,Counter ka galla,ASSET,Software,,Yes');
    expect(csv.body).toContain('1210,Customers ka udhaar,ASSET,Software,CUSTOMER,Yes');
  });
});

describe('8. one source event posts once', () => {
  it('the same source_kind, source_id and source_step twice: the second is refused', async () => {
    const expense = await account();
    const source = { kind: 'POS_DAY', id: randomUUID(), step: 'CLOSE' };
    const first = await autoEntry(source, expense, cash);
    expect(first.error).toBeNull();
    expect((await autoEntry(source, expense, cash)).error).toMatch(/acc_entry_source_unique/);
    // Another step or another record of the same kind is another event.
    expect((await autoEntry({ ...source, step: 'LATE' }, expense, cash)).error).toBeNull();
    expect((await autoEntry({ ...source, id: randomUUID() }, expense, cash)).error).toBeNull();
    expect(await count('acc_entry', 'source_id = $1', [source.id])).toBe(2);
    expect(await balance(expense)).toBe('150.00');
    const numbers = (await h.admin.query(`SELECT entry_number FROM acc_entry WHERE branch_id = 'branch-main' AND series = 'AE' ORDER BY entry_number`)).rows.map(r => Number(r.entry_number));
    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
    // An automatic entry without all three source fields, or with a writer, is refused; the runtime role cannot write one at all.
    expect(await sqlTx(h.admin, [[`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, rule_version)
      VALUES ($1, 'branch-main', 'AUTO', $2::date, 'x', 'POS_DAY', $3, 1)`, [randomUUID(), today, randomUUID()]]])).toMatch(/acc_entry_auto/);
    expect(await sqlTx(h.admin, [[`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, source_step, rule_version, created_by)
      VALUES ($1, 'branch-main', 'AUTO', $2::date, 'x', 'POS_DAY', $3, 'CLOSE', 1, $4)`, [randomUUID(), today, randomUUID(), h.users.Owner!.id]]])).toMatch(/acc_entry_auto/);
    expect(await sqlTx(h.runtime, [[`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, source_step, rule_version)
      VALUES ($1, 'branch-main', 'AUTO', $2::date, 'x', 'POS_DAY', $3, 'CLOSE', 1)`, [randomUUID(), today, randomUUID()]]])).toMatch(/permission denied/);
    await expect(h.runtime.query(`INSERT INTO acc_source_skip (branch_id, source_kind, source_id, source_step, reason) VALUES ('branch-main', 'POS_DAY', $1, 'CLOSE', 'x')`, [randomUUID()]))
      .rejects.toThrow(/permission denied/);
  });
});

describe('9. ledger and trial balance', () => {
  it('both sides are equal for any dates; opening + movement = closing; each account equals its ledger', async () => {
    const expense = await account();
    const asset = await account('ASSET');
    const earlier = (await h.admin.query(`SELECT to_char($1::date - 10, 'YYYY-MM-DD') AS d`, [lastMonth])).rows[0].d as string;
    await write('Owner', expense, asset, '1000', { entry_date: earlier });
    await write('Owner', expense, asset, '200.25', { entry_date: lastMonth });
    await write('Owner', asset, expense, '50', { entry_date: today });
    const waiting = await write('Accountant', expense, asset, '7777', { entry_date: today });
    const windows = ['', `?date_from=${today}`, `?date_to=${lastMonth}`, `?date_from=${lastMonth}&date_to=${lastMonth}`, `?date_from=${earlier}&date_to=${today}`,
      `?date_from=${startDate}`, '?date_from=2001-01-01&date_to=2001-12-31', `?date_from=${today}&hide_empty=false`];
    const pairs = [['opening_debit', 'opening_credit'], ['movement_debit', 'movement_credit'], ['closing_debit', 'closing_credit']] as const;
    for (const window of windows) {
      const report = await get('Owner', `/trial-balance${window}`);
      for (const [debit, credit] of pairs) {
        expect({ window, pair: debit, value: report.totals[debit] }).toEqual({ window, pair: debit, value: report.totals[credit] });
        // The totals are those of the rows (hidden rows are all zero).
        expect(report.rows.reduce((sum: bigint, row: Json) => sum + paisa(row[debit]), 0n)).toBe(paisa(report.totals[debit]));
        expect(report.rows.reduce((sum: bigint, row: Json) => sum + paisa(row[credit]), 0n)).toBe(paisa(report.totals[credit]));
      }
      expect(report.difference).toBe('0.00');
      const sep = window.includes('?') ? '&' : '?';
      for (const row of report.rows as Json[]) {
        const opening = paisa(row.opening_debit) - paisa(row.opening_credit);
        const closing = paisa(row.closing_debit) - paisa(row.closing_credit);
        expect(opening + paisa(row.movement_debit) - paisa(row.movement_credit)).toBe(closing);
        expect(paisa(row.opening_debit) === 0n || paisa(row.opening_credit) === 0n).toBe(true);
        expect(paisa(row.closing_debit) === 0n || paisa(row.closing_credit) === 0n).toBe(true);
        if (row.account.id === expense || row.account.id === asset || row.account.id === cash) {
          const ledger = await get('Owner', `/ledger${window.replace('&hide_empty=false', '')}${sep}account_id=${row.account.id}`.replace('?&', '?'));
          expect({ window, opening: paisa(ledger.opening_balance), closing: paisa(ledger.closing_balance), debit: ledger.totals.debit, credit: ledger.totals.credit })
            .toEqual({ window, opening, closing, debit: row.movement_debit, credit: row.movement_credit });
        }
      }
    }
    const all = await get('Owner', '/trial-balance');
    expect(all.rows.find((row: Json) => row.account.id === expense)).toMatchObject({ opening_debit: '0.00', opening_credit: '0.00', movement_debit: '1200.25', movement_credit: '50.00',
      closing_debit: '1150.25', closing_credit: '0.00' });
    expect(all.rows.find((row: Json) => row.account.id === asset)).toMatchObject({ movement_debit: '50.00', movement_credit: '1200.25', closing_debit: '0.00', closing_credit: '1150.25' });
    const fromToday = await get('Owner', `/trial-balance?date_from=${today}`);
    expect(fromToday.rows.find((row: Json) => row.account.id === expense)).toMatchObject({ opening_debit: '1200.25', opening_credit: '0.00', movement_debit: '0.00', movement_credit: '50.00',
      closing_debit: '1150.25' });
    // Empty accounts are hidden unless asked for; rows are in code order.
    const empty = await account();
    expect(all.rows.map((row: Json) => row.account.id)).not.toContain(empty);
    const shown = await get('Owner', '/trial-balance?hide_empty=false');
    expect(shown.rows.map((row: Json) => row.account.id)).toContain(empty);
    expect(shown.rows).toHaveLength(await count('acc_account', `branch_id = 'branch-main'`));
    expect(shown.rows.map((row: Json) => row.account.code)).toEqual([...shown.rows.map((row: Json) => row.account.code)].sort());
    expect(shown.totals).toEqual(all.totals);
    // The ledger: the running balance over all lines, a piece cut out by the dates; a waiting entry is not in it.
    const ledger = await get('Owner', `/ledger?account_id=${expense}&date_from=${lastMonth}`);
    expect(ledger).toMatchObject({ account: { id: expense }, date_from: lastMonth, date_to: null, opening_balance: '1000.00', totals: { debit: '200.25', credit: '50.00' }, closing_balance: '1150.25' });
    expect(ledger.lines.map((line: Json) => [line.date, line.debit, line.credit, line.balance]))
      .toEqual([[lastMonth, '200.25', '0.00', '1200.25'], [today, '0.00', '50.00', '1150.25']]);
    expect(ledger.lines[0]).toMatchObject({ number: expect.stringMatching(/^JV-\d{6}$/), kind: 'JOURNAL', narration: 'Test entry', remark: null });
    await approve(waiting.id);
    expect((await get('Owner', `/ledger?account_id=${expense}`)).closing_balance).toBe('8927.25');
    expect((await get('Owner', '/trial-balance')).difference).toBe('0.00');
    expect(await tried('Owner', 'GET', `/ledger?account_id=${NOWHERE}`)).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
    for (const url of ['/ledger', '/ledger?account_id=x', `/ledger?account_id=${expense}&date_from=${today}&date_to=${lastMonth}`, `/ledger?account_id=${expense}&date_from=2026-02-30`,
      '/trial-balance?date_from=yesterday', '/trial-balance?hide_empty=yes', `/trial-balance?date_from=${today}&date_to=${lastMonth}`, '/trial-balance?branch_id=branch-other']) {
      expect({ url, status: (await tried('Owner', 'GET', url)).status }).toEqual({ url, status: 400 });
    }
    // The whole database: every entry that counts balances, so the ledger view does.
    expect((await h.admin.query('SELECT sum(debit) = sum(credit) AS equal FROM acc_ledger_line')).rows[0].equal).toBe(true);
    const ledgerCsv = await h.ok('Owner', 'GET', `${API}/ledger/export.csv?account_id=${expense}&date_from=${lastMonth}&date_to=${lastMonth}`);
    expect(ledgerCsv.body.split('\r\n').slice(0, 4)).toEqual(['\ufeffDate,Number,Narration,Remark,Debit,Credit,Balance', `${lastMonth},,Opening balance,,,,1000.00`,
      expect.stringMatching(new RegExp(`^${lastMonth},JV-\\d{6},Test entry,,200.25,0.00,1200.25$`)), `${lastMonth},,Total,,200.25,0.00,1200.25`]);
    const trialCsv = await h.ok('Owner', 'GET', `${API}/trial-balance/export.csv`);
    expect(trialCsv.body).toContain('Code,Account,Opening Dr,Opening Cr,Dr,Cr,Closing Dr,Closing Cr');
    const totals = (await get('Owner', '/trial-balance')).totals as Json;
    expect(trialCsv.body.trimEnd().split('\r\n').at(-1)).toBe(`,Total,${['opening_debit', 'opening_credit', 'movement_debit', 'movement_credit', 'closing_debit', 'closing_credit']
      .map(name => totals[name]).join(',')}`);
  });
});

describe('10. branches, permissions, own entries, retries', () => {
  it('another branch answers 404 everywhere and its rows cannot be named on a line', async () => {
    const expense = await account();
    const mine = await write('Accountant', expense, cash, '10');
    const posted = await write('Owner', expense, cash, '10');
    const otherCash = await systemAccount('OFFICE_CASH', 'branch-other');
    const otherExpense = (await h.admin.query(`SELECT id FROM acc_account WHERE branch_id = 'branch-other' AND code = '6030'`)).rows[0].id as string;
    const month = await monthOf(lastMonth);
    expect(await tried('Other', 'GET', `/entries/${mine.id}`)).toMatchObject({ status: 404, error: 'ENTRY_NOT_FOUND' });
    expect(await tried('Other', 'POST', `/entries/${mine.id}/decision`, { decision: 'APPROVE' })).toMatchObject({ status: 404, error: 'ENTRY_NOT_FOUND' });
    expect(await tried('Other', 'POST', `/entries/${posted.id}/reversal`, { reason: 'x' })).toMatchObject({ status: 404, error: 'ENTRY_NOT_FOUND' });
    expect(await tried('Other', 'PATCH', `/accounts/${expense}`, { name: 'Taken' })).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
    expect(await tried('Other', 'GET', `/ledger?account_id=${expense}`)).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
    expect(await tried('Other', 'POST', `/months/${month}/lock`, {})).toMatchObject({ status: 404, error: 'MONTH_NOT_FOUND' });
    expect(await tried('Other', 'POST', `/months/${month}/reopen`, { reason: 'x' })).toMatchObject({ status: 404, error: 'MONTH_NOT_FOUND' });
    expect(await tried('Other', 'POST', '/entries', entryBody(otherExpense, cash, '10'))).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
    expect(await tried('Owner', 'POST', '/entries', entryBody(expense, otherCash, '10'))).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
    expect(await monthStatus(month)).toBe('OPEN');
    expect((await entry(mine.id)).state).toBe('WAITING');
    // Lists, the chart, the years and the reports hold only the caller's branch.
    const otherOwn = (await h.ok('Other', 'POST', `${API}/entries`, entryBody(otherExpense, otherCash, '77'), 201, key())).json();
    const otherList = (await get('Other', '/entries')) as Json[];
    expect(otherList.map(e => e.id)).toEqual([otherOwn.id]);
    expect(((await get('Owner', '/entries?limit=500')) as Json[]).map(e => e.id)).not.toContain(otherOwn.id);
    expect((await get('Other', '/accounts')).map((a: Json) => a.id)).not.toContain(expense);
    expect((await get('Other', '/accounts'))).toHaveLength(CHART_SEED.length);
    expect((await get('Other', '/years')).years).toHaveLength(1);
    const otherTrial = await get('Other', '/trial-balance');
    expect(otherTrial.totals).toMatchObject({ movement_debit: '77.00', movement_credit: '77.00' });
    expect(otherOwn.number).toBe('JV-000001');
    expect(await tried('Owner', 'GET', `/entries/${otherOwn.id}`)).toMatchObject({ status: 404 });

    // The database: a line of one branch never names another branch's account, customer or rider.
    const customerOf = async (who: string) => (await h.ok(who, 'POST', '/api/pos/customers', { name: uniq('Customer'), phone: `0300${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`, credit_allowed: false, credit_limit: '0' })).json().id as string;
    const riderOf = async (who: string) => (await h.ok(who, 'POST', '/api/pos/riders', { name: uniq('Rider').slice(0, 30), phone: `0301${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}` })).json().id as string;
    const [customer, otherCustomer, rider, otherRider] = [await customerOf('Owner'), await customerOf('Other'), await riderOf('Owner'), await riderOf('Other')];
    const customers = await systemAccount('CUSTOMERS');
    const riderCash = await systemAccount('RIDER_CASH');
    const source = () => ({ kind: 'TEST_PARTY', id: randomUUID(), step: 'POST' });
    expect((await autoEntry(source(), otherExpense, cash)).error).toMatch(/ACCOUNT_NOT_FOUND|acc_entry_line_account_fk/);
    expect((await autoEntry(source(), customers, cash, { debit: { customer: otherCustomer } })).error).toMatch(/acc_entry_line_customer_fk/);
    expect((await autoEntry(source(), riderCash, cash, { debit: { rider: otherRider } })).error).toMatch(/acc_entry_line_rider_fk/);
    expect((await autoEntry(source(), cash, expense, { debit: { branch: 'branch-other' } })).error).toMatch(/must be of the branch|acc_entry_line_entry_fk/);
    // A name is required on an account that asks for one, of that kind only, and refused elsewhere.
    expect((await autoEntry(source(), customers, cash)).error).toMatch(/PARTY_REQUIRED/);
    expect((await autoEntry(source(), customers, cash, { debit: { rider } })).error).toMatch(/PARTY_REQUIRED/);
    expect((await autoEntry(source(), expense, cash, { debit: { customer } })).error).toMatch(/PARTY_REQUIRED/);
    expect((await autoEntry(source(), customers, cash, { debit: { customer } })).error).toBeNull();
    expect((await autoEntry(source(), riderCash, cash, { debit: { rider } })).error).toBeNull();
    expect(await tried('Owner', 'POST', '/entries', { ...entryBody(expense, cash, '10'), lines: [{ account_id: expense, debit: '10', customer_id: customer }, { account_id: cash, credit: '10' }] }))
      .toMatchObject({ status: 400, error: 'PARTY_REQUIRED', body: { line: 1, party_kind: null } });
    expect(await tried('Owner', 'POST', '/entries', entryBody(customers, cash, '10'))).toMatchObject({ status: 409, error: 'ACCOUNT_NOT_BY_HAND' });
  });

  it('every route answers 403 without its code; a Manager sees and reverses only his own entries', async () => {
    const expense = await account();
    const ownerEntry = await write('Owner', expense, cash, '10');
    const managerEntry = await write('Manager', expense, cash, '20');
    const accountantEntry = await write('Accountant', expense, cash, '30');
    const month = await monthOf(lastMonth);
    const routes: [('GET' | 'POST' | 'PATCH'), string, unknown, string[]][] = [
      ['GET', '/accounts', undefined, ['Owner', 'Manager', 'Manager2', 'Accountant']],
      ['GET', '/accounts/export.csv', undefined, ['Owner', 'Manager', 'Manager2', 'Accountant']],
      ['POST', '/accounts', { code: 'x' }, ['Owner', 'Manager2']],
      ['PATCH', `/accounts/${NOWHERE}`, { name: 'x' }, ['Owner', 'Manager2']],
      ['POST', '/setup', { start_date: startDate }, ['Owner']],
      ['GET', '/years', undefined, ['Owner', 'Manager2', 'Accountant']],
      ['POST', '/years', { start_date: 'x' }, ['Owner', 'Manager2']],
      ['POST', `/months/${NOWHERE}/lock`, {}, ['Owner', 'Manager2']],
      ['POST', `/months/${month}/reopen`, { reason: 'x' }, ['Owner']],
      ['POST', '/entries', { kind: 'x' }, ['Owner', 'Manager', 'Manager2', 'Accountant']],
      ['GET', '/entries', undefined, ['Owner', 'Manager', 'Manager2', 'Accountant']],
      ['GET', `/entries/${NOWHERE}`, undefined, ['Owner', 'Manager', 'Manager2', 'Accountant']],
      ['GET', '/entries/export.csv', undefined, ['Owner', 'Manager2', 'Accountant']],
      ['POST', `/entries/${NOWHERE}/decision`, { decision: 'APPROVE' }, ['Owner']],
      ['POST', `/entries/${NOWHERE}/reversal`, { reason: 'x' }, ['Owner', 'Manager', 'Manager2', 'Accountant']],
      ['GET', `/entries/${NOWHERE}/files/${NOWHERE}`, undefined, ['Owner', 'Manager', 'Manager2', 'Accountant']],
      ['GET', `/ledger?account_id=${expense}`, undefined, ['Owner', 'Manager2', 'Accountant']],
      ['GET', `/ledger/export.csv?account_id=${expense}`, undefined, ['Owner', 'Manager2', 'Accountant']],
      ['GET', '/trial-balance', undefined, ['Owner', 'Manager2', 'Accountant']],
      ['GET', '/trial-balance/export.csv', undefined, ['Owner', 'Manager2', 'Accountant']],
    ];
    for (const [method, url, payload, allowed] of routes) {
      for (const who of ['Owner', 'Manager', 'Manager2', 'Accountant', 'Cashier']) {
        const status = (await tried(who, method, url, payload)).status;
        expect({ route: `${method} ${url}`, who, forbidden: status === 403 }).toEqual({ route: `${method} ${url}`, who, forbidden: !allowed.includes(who) });
      }
      const anonymous = await h.app.inject({ method, url: `${API}${url}`, ...(payload === undefined ? {} : { payload: payload as object }) });
      expect({ route: `${method} ${url}`, status: anonymous.statusCode }).toEqual({ route: `${method} ${url}`, status: 401 });
    }
    const upload = await h.app.inject({ method: 'POST', url: `${API}/entries/${ownerEntry.id}/files`, payload: png(), headers: { authorization: `Bearer ${h.users.Cashier!.token}`,
      'content-type': 'image/png', 'idempotency-key': 'k-cashier-file' } });
    expect(upload.statusCode).toBe(403);
    expect(await count('acc_entry', 'created_by = $1', [h.users.Cashier!.id])).toBe(0);

    // Q-16 (a): the Manager sees only his own entries; the Accountant (accounts.ledger.view) sees all.
    const managerList = (await get('Manager', '/entries?limit=500')) as Json[];
    expect(managerList.length).toBeGreaterThan(0);
    expect(new Set(managerList.map(e => e.created_by_name))).toEqual(new Set(['Manager Person']));
    expect(managerList.map(e => e.id)).toContain(managerEntry.id);
    expect(await tried('Manager', 'GET', `/entries/${ownerEntry.id}`)).toMatchObject({ status: 404, error: 'ENTRY_NOT_FOUND' });
    expect(await tried('Manager', 'GET', `/entries/${accountantEntry.id}`)).toMatchObject({ status: 404, error: 'ENTRY_NOT_FOUND' });
    expect(await tried('Manager', 'POST', `/entries/${ownerEntry.id}/reversal`, { reason: 'Not mine' })).toMatchObject({ status: 404, error: 'ENTRY_NOT_FOUND' });
    expect((await entry(ownerEntry.id)).state).toBe('POSTED');
    expect((await entry(managerEntry.id, 'Manager'))).toMatchObject({ id: managerEntry.id, state: 'WAITING', allowed: { decide: false, reverse: false, add_file: true } });
    const accountantList = (await get('Accountant', '/entries?limit=500')) as Json[];
    expect(accountantList.map(e => e.id)).toEqual(expect.arrayContaining([ownerEntry.id, managerEntry.id, accountantEntry.id]));
    await approve(managerEntry.id);
    const own = await post('Manager', `/entries/${managerEntry.id}/reversal`, { reason: 'Meri ghalti' });
    expect(own).toMatchObject({ kind: 'REVERSAL', state: 'WAITING', reverses: { id: managerEntry.id } });
    await approve(accountantEntry.id);
    expect((await post('Accountant', `/entries/${ownerEntry.id}/reversal`, { reason: 'Accountant sees all' })).state).toBe('WAITING');

    // The list: filters, paging and the CSV.
    const waitingList = (await get('Owner', '/entries?state=WAITING&limit=500')) as Json[];
    expect(waitingList.length).toBeGreaterThanOrEqual(2);
    expect(new Set(waitingList.map(e => e.state))).toEqual(new Set(['WAITING']));
    expect(((await get('Owner', '/entries?kind=REVERSAL&limit=500')) as Json[]).every(e => e.kind === 'REVERSAL')).toBe(true);
    expect(((await get('Owner', `/entries?search=${ownerEntry.number}`)) as Json[]).map(e => e.id)).toEqual([ownerEntry.id]);
    expect(((await get('Owner', '/entries?date_from=2001-01-01&date_to=2001-12-31')) as Json[])).toEqual([]);
    const firstPage = await h.ok('Owner', 'GET', `${API}/entries?limit=3`);
    expect(firstPage.json()).toHaveLength(3);
    const cursor = String(firstPage.headers['x-next-cursor']);
    const secondPage = (await get('Owner', `/entries?limit=3&cursor=${cursor}`)) as Json[];
    expect(secondPage).toHaveLength(3);
    expect(secondPage.map(e => e.id).some(id => firstPage.json().map((e: Json) => e.id).includes(id))).toBe(false);
    expect((await tried('Owner', 'GET', '/entries?state=DELETED')).status).toBe(400);
    expect((await tried('Owner', 'GET', '/entries?cursor=abc')).status).toBe(400);
    const csv = await h.ok('Accountant', 'GET', `${API}/entries/export.csv?search=${ownerEntry.number}`);
    expect(csv.body.split('\r\n')[0]).toBe('\ufeffNumber,Date,Kind,Narration,Reference,Amount,State,Written by,Written at,Decided by,Reason');
    expect(csv.body.split('\r\n')[1]).toContain(`${ownerEntry.number},${today},JOURNAL,Test entry,,10.00,REVERSAL_WAITING,Owner Person,`);
  });

  it('the same Idempotency-Key is one entry, one decision, one reversal', async () => {
    const expense = await account();
    const headers = key();
    const body = entryBody(expense, cash, '11');
    const first = await post('Accountant', '/entries', body, 201, headers);
    const again = await post('Accountant', '/entries', body, 201, headers);
    expect(again.id).toBe(first.id);
    expect(await count('acc_entry_line', 'account_id = $1', [expense])).toBe(1);
    expect(await tried('Accountant', 'POST', '/entries', entryBody(expense, cash, '12'), headers)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    // The key belongs to its user: another user's same key is another entry.
    expect((await post('Manager', '/entries', body, 201, headers)).id).not.toBe(first.id);
    expect((await tried('Accountant', 'POST', '/entries', body, {})).status).toBe(400);
    expect((await tried('Accountant', 'POST', '/entries', body, { 'idempotency-key': 'bad key!' })).status).toBe(400);
    const parallel = key();
    const both = await Promise.all([tried('Owner', 'POST', '/entries', body, parallel), tried('Owner', 'POST', '/entries', body, parallel)]);
    expect(both.map(r => r.status)).toEqual([201, 201]);
    expect(both[0]!.body.id).toBe(both[1]!.body.id);

    const decision = key();
    const approved = await post('Owner', `/entries/${first.id}/decision`, { decision: 'APPROVE' }, 200, decision);
    expect((await post('Owner', `/entries/${first.id}/decision`, { decision: 'APPROVE' }, 200, decision)).decision).toEqual(approved.decision);
    expect(await tried('Owner', 'POST', `/entries/${first.id}/decision`, { decision: 'REJECT', reason: 'x' }, decision)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    expect(await count('acc_entry_decision', 'entry_id = $1', [first.id])).toBe(1);
    const reversal = key();
    const reversed = await post('Owner', `/entries/${first.id}/reversal`, { reason: 'Wapas' }, 201, reversal);
    expect((await post('Owner', `/entries/${first.id}/reversal`, { reason: 'Wapas' }, 201, reversal)).id).toBe(reversed.id);
    expect(await tried('Owner', 'POST', `/entries/${first.id}/reversal`, { reason: 'Kuch aur' }, reversal)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    expect(await tried('Owner', 'POST', '/entries', body, reversal)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    expect(await count('acc_entry', 'reverses_entry_id = $1', [first.id])).toBe(1);
    // Strict bodies: the branch, the number, the state and the writer never come from the request.
    for (const extra of [{ branch_id: 'branch-other' }, { entry_number: 5 }, { state: 'POSTED' }, { needs_decision: false }, { created_by: h.users.Owner!.id }, { kind: 'AUTO' },
      { kind: 'REVERSAL' }, { kind: 'OPENING' }, { narration: ' ' }, { narration: 'x'.repeat(501) }, { reference: 'a\nb' }, { entry_date: '2026-02-30' }]) {
      expect({ extra, status: (await tried('Owner', 'POST', '/entries', { ...body, ...extra })).status }).toEqual({ extra, status: 400 });
    }
  });

  it('the voucher photo: the entry\'s writer adds it, whoever sees the entry opens it, at most 5, never another branch', async () => {
    const expense = await account();
    const mine = await write('Manager', expense, cash, '90');
    const upload = async (who: string, entryId: string, bytes: Buffer = png(), fileKey: string = randomUUID(), type = 'image/png') => {
      const response = await h.app.inject({ method: 'POST', url: `${API}/entries/${entryId}/files`, payload: bytes,
        headers: { authorization: `Bearer ${h.users[who]!.token}`, 'idempotency-key': fileKey, 'content-type': type } });
      return { status: response.statusCode, body: response.json() as Json };
    };
    const fileKey = randomUUID();
    const saved = await upload('Manager', mine.id, png(), fileKey);
    expect(saved).toMatchObject({ status: 201, body: { media_type: 'image/png', uploaded_by_name: 'Manager Person' } });
    expect((await upload('Manager', mine.id, png(), fileKey))).toMatchObject({ status: 200, body: { id: saved.body.id } });
    expect((await entry(mine.id, 'Manager'))).toMatchObject({ file_count: 1, files: [{ id: saved.body.id, media_type: 'image/png' }] });
    const opened = await h.call('Owner', 'GET', `${API}/entries/${mine.id}/files/${saved.body.id}`);
    expect(opened.statusCode).toBe(200);
    expect(opened.headers['content-type']).toBe('image/png');
    expect(String(opened.headers['content-disposition'])).toContain(`${mine.number}-${saved.body.id.slice(0, 8)}.png`);
    expect((await h.call('Manager', 'GET', `${API}/entries/${mine.id}/files/${saved.body.id}`)).statusCode).toBe(200);
    expect((await h.call('Accountant', 'GET', `${API}/entries/${mine.id}/files/${saved.body.id}`)).statusCode).toBe(200);
    // Another writer without accounts.ledger.view, and another branch: 404.
    const ownerEntry = await write('Owner', expense, cash, '5');
    const ownerFile = await upload('Owner', ownerEntry.id);
    expect(ownerFile.status).toBe(201);
    expect((await h.call('Manager', 'GET', `${API}/entries/${ownerEntry.id}/files/${ownerFile.body.id}`)).statusCode).toBe(404);
    expect((await upload('Manager', ownerEntry.id)).status).toBe(404);
    expect((await h.call('Other', 'GET', `${API}/entries/${mine.id}/files/${saved.body.id}`)).statusCode).toBe(404);
    expect((await upload('Other', mine.id)).status).toBe(404);
    expect((await h.call('Owner', 'GET', `${API}/entries/${ownerEntry.id}/files/${saved.body.id}`)).statusCode).toBe(404);
    expect((await upload('Manager', mine.id, Buffer.from('not a picture'))).status).toBe(415);
    expect((await upload('Manager', mine.id, png(), randomUUID(), 'application/json')).status).toBe(415);
    for (let n = 2; n <= 5; n += 1) expect((await upload('Manager', mine.id)).status).toBe(201);
    expect(await upload('Manager', mine.id)).toMatchObject({ status: 409, body: { error: 'BILL_FILE_LIMIT' } });
    expect((await entry(mine.id, 'Manager'))).toMatchObject({ file_count: 5, allowed: { add_file: false } });
    expect(await count('acc_audit', `action = 'FILE_ADD' AND after_data->>'entry_id' = $1`, [mine.id])).toBe(5);
    // The database refuses a sixth row and a file of another branch's entry.
    const direct = (entryId: string, branch: string) => {
      const id = randomUUID();
      return sqlTx(h.runtime, [[`INSERT INTO acc_entry_file (id, branch_id, entry_id, media_type, size_bytes, original_size_bytes, sha256, storage_path, uploaded_by, request_key)
        VALUES ($1, $2, $3, 'image/png', 10, 10, $4, $5, $6, $7)`, [id, branch, entryId, HASH, `2027/01/${id}.png`, h.users.Manager!.id, `sqlf-${id}`]]]);
    };
    expect(await direct(mine.id, 'branch-main')).toMatch(/at most 5 files/);
    expect(await direct(ownerEntry.id, 'branch-other')).toMatch(/branch must be the entry|acc_entry_file_entry_fk/);
  });
});
