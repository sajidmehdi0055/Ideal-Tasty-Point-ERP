import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CounterPosting, CounterPostingWorker } from '../../src/accounts/application/counter-posting.js';
import { PgAccountsRepository } from '../../src/accounts/persistence/pg-accounts-repository.js';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { accountsDays } from './helpers/accounts-days.js';
import { ITEM, key } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir parity slice 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 2, 5 to 8, 11 points 3 to 10) on real
 * PostgreSQL through the real login and HTTP as the runtime role: links, the worker, the month lock, the checks, "to sort"
 * and what the runtime role cannot do by SQL. The mixed days of the sales report tests; the books start with last month.
 */
const s = salesDays('mahir103');
const { h, f, days } = s;
const a = accountsDays(h, f, index => days[index]!);
const { API, post, get, tried, rows, asOwner, accountId, run } = a;
const thisMonth = `${s.today.slice(0, 8)}01`;
const start = `${addDays(thisMonth, -1).slice(0, 8)}01`;
const B = 'branch-main';
let heads: Record<string, string> = {};
let wallet = '';
const logger = () => ({ error: vi.fn<(details: Record<string, unknown>, message: string) => void>() });
const repository = new PgAccountsRepository(h.runtime);
const never = () => false;
const postDay = async (index: number, branch = B) => {
  for (let attempt = 0; ; attempt += 1) {
    const answer = await repository.postDay(branch, days[index]!, 1000, never);
    if (answer !== 'NOT_SETTLED' || attempt === 5) return answer;
  }
};
const entries = (index: number) => rows(`SELECT id, entry_number::int AS n, to_char(entry_date, 'YYYY-MM-DD') AS date FROM acc_entry WHERE source_id = $1`, [days[index]]);
const reasons = async () => Object.fromEntries((await rows('SELECT day_id, reason FROM acc_pending_days($1)', [B])).map(x => [days.indexOf(x.day_id), x.reason]));
const link = async (source: 'heads' | 'methods', id: string, code: string | null, who = 'Owner') =>
  tried(who, 'PUT', `/links/${source}/${id}`, { account_id: code === null ? null : await accountId(code) });
const monthOf = async (date: string): Promise<Json> => ((await get('Owner', `${API}/years`)).years as Json[]).flatMap(y => y.months as Json[]).find(m => m.start_date === date)!;
/** Slice 10.4b: the Owner locks a month of the books with the places that were not counted. */
const uncounted = async (id: string): Promise<string[]> => (await get('Owner', `${API}/months/${id}/close-preview`)).uncounted.map((x: Json) => x.location_id);
const lockMonth = async (id: string) => post('Owner', `${API}/months/${id}/lock`, { accept_uncounted: await uncounted(id) }, 200);
/** A posting that fails (or sleeps) on one day, planted by the schema owner. */
const plant = (index: number, work: string) => h.admin.query(`CREATE FUNCTION test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${work}; RETURN NEW; END $$;
  GRANT EXECUTE ON FUNCTION test_fault() TO PUBLIC; CREATE TRIGGER test_fault AFTER INSERT ON acc_entry FOR EACH ROW WHEN (NEW.source_id = '${days[index]}') EXECUTE FUNCTION test_fault()`);
const unplant = () => h.admin.query('DROP TRIGGER test_fault ON acc_entry; DROP FUNCTION test_fault()');
async function sellAndClose(date: string): Promise<number> {
  days.push((await post('Owner', '/api/pos/days/start', {})).id);
  await f.openShift('Cashier', f.m().counter, '0');
  await f.paid('Cashier', f.takeaway([ITEM(f.m().pepsi.size, 1, '100.00')], '100.00'), f.payment('100.00', [f.cash('100.00')]));
  await a.closeDay(days.at(-1)!, ['Cashier']);
  await a.moveDay(days.at(-1)!, date);
  return days.length - 1;
}

beforeAll(async () => {
  await s.seed();
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Accountant2', 'ACCOUNTANT', { overrides: [['customer.view', 'GRANT'], ['pos.order.view', 'GRANT'], ['pos.rider.view', 'GRANT']] });
  heads = Object.fromEntries((await rows('SELECT id, name FROM pos_expense_head')).map(x => [x.name, x.id]));
  wallet = (await post('Owner', '/api/pos/payment-methods', { name: 'Wallet A', kind: 'ONLINE', reference_required: false, sort_order: 5 })).id;
  await post('Owner', '/api/pos/payment-methods', { name: 'Bank A', kind: 'BANK', account_no: '12345678', reference_required: false, sort_order: 6 });
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('before the books begin; links (5, 7; 11 points 5, 7)', () => {
  it('before the set-up and before the opening nothing is posted', async () => {
    for (const url of ['/links', '/checks?month=2027-01']) expect(await tried('Owner', 'GET', url)).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
    await post('Owner', `${API}/setup`, { start_date: start });
    expect(await tried('Owner', 'POST', '/posting/run', {})).toMatchObject({ status: 409, error: 'NO_OPENING' });
    expect(await postDay(0)).toBe('NO_OPENING');
    await new CounterPosting(repository, logger()).runAll();
    expect(await h.count('SELECT count(*) AS n FROM acc_entry')).toBe(0);
    expect(await a.checks(thisMonth)).toMatchObject({ start_date: null, days: [], pending: [], differences: 0 });
    // Nothing is asked of the month either: an unused one can be locked and is opened again.
    const { id } = await monthOf(start);
    expect((await monthOf(start)).allowed.lock).toBe(true);
    await post('Owner', `${API}/months/${id}/lock`, {}, 200);
    await post('Owner', `${API}/months/${id}/reopen`, { reason: 'Test' }, 200);
  });

  it('right kinds only, by API and by SQL; no link, a changed one, the same one again; every change is audited', async () => {
    const list = await get('Accountant', `${API}/links`);
    expect(list.heads.map((x: Json) => [x.name, x.active, x.account, x.fits]).sort()).toEqual([['Gas', true, null, null], ['Riksha', true, null, null]]);
    expect(list.methods.map((x: Json) => [x.name, x.kind])).toEqual([['Wallet A', 'ONLINE'], ['Bank A', 'BANK']]);
    const refused = { status: 409, error: 'LINK_ACCOUNT_NOT_ALLOWED' };
    for (const code of ['1010', '1020', '1110', '1910', '1310', '2110', '3010', '4090', '6110']) expect({ code, ...await link('heads', heads.Gas!, code) }).toMatchObject({ code, ...refused });
    for (const code of ['1010', '1020', '1130', '6040', '1920']) expect({ code, ...await link('methods', wallet, code) }).toMatchObject({ code, ...refused });
    for (const code of ['1230', '3020', '5020']) expect({ code, status: (await link('heads', heads.Riksha!, code)).status }).toEqual({ code, status: code === '5020' ? 409 : 200 });
    for (const id of Object.values(f.methods())) expect(await link('methods', id, '1110')).toMatchObject({ status: 400, error: 'METHOD_NOT_LINKABLE' });
    const unknown = '00000000-0000-4000-8000-000000000001';
    expect(await link('heads', unknown, '6040')).toMatchObject({ status: 404, error: 'EXPENSE_HEAD_NOT_FOUND' });
    expect(await link('methods', heads.Gas!, '1110')).toMatchObject({ status: 404, error: 'PAYMENT_METHOD_NOT_FOUND' });
    expect(await tried('Owner', 'PUT', `/links/heads/${heads.Gas}`, { account_id: unknown })).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });
    expect(await link('heads', heads.Gas!, '6040', 'Accountant')).toMatchObject({ status: 403 });
    // Another branch sees neither the heads nor the accounts.
    await post('Other', `${API}/setup`, { start_date: start });
    expect(await get('Other', `${API}/links`)).toEqual({ heads: [], methods: [] });
    expect(await tried('Other', 'PUT', `/links/heads/${heads.Gas}`, { account_id: await accountId('6040', 'branch-two') })).toMatchObject({ status: 404 });
    expect(await tried('Owner', 'PUT', `/links/heads/${heads.Gas}`, { account_id: await accountId('6040', 'branch-two') })).toMatchObject({ status: 404, error: 'ACCOUNT_NOT_FOUND' });

    const audit = () => rows(`SELECT action, actor_role FROM acc_audit WHERE entity_id = (SELECT id FROM acc_link WHERE expense_head_id = $1) ORDER BY occurred_at`, [heads.Gas]);
    const saved = await link('heads', heads.Gas!, '6040');
    expect(saved.body.heads.find((x: Json) => x.id === heads.Gas)).toMatchObject({ account: { code: '6040' }, fits: true });
    await link('heads', heads.Gas!, '6040');
    expect(await audit()).toEqual([{ action: 'LINK_CREATE', actor_role: 'OWNER' }]);
    expect((await link('heads', heads.Gas!, null)).body.heads.find((x: Json) => x.id === heads.Gas)).toMatchObject({ account: null, fits: null });
    await link('heads', heads.Gas!, '6040');
    expect((await audit()).map(x => x.action)).toEqual(['LINK_CREATE', 'LINK_UPDATE', 'LINK_UPDATE']);
    // By SQL as the runtime role: the guard says the same, the row's source is fixed, no deletion.
    const sql = (text: string, params: unknown[]) => h.runtime.query(text, params).then(() => 'ok', (error: Error) => error.message);
    const cash = await accountId('1010');
    expect(await sql('UPDATE acc_link SET account_id = $2, updated_by = $3 WHERE expense_head_id = $1', [heads.Gas, cash, h.users.Owner!.id])).toMatch(/LINK_ACCOUNT_NOT_ALLOWED/);
    expect(await sql('UPDATE acc_link SET expense_head_id = $2 WHERE expense_head_id = $1', [heads.Gas, heads.Riksha])).toMatch(/permission denied/);
    expect(await sql('DELETE FROM acc_link WHERE expense_head_id = $1', [heads.Gas])).toMatch(/permission denied/);
    // Switched off since: shown as not fitting (and posted to "to sort" below).
    await link('heads', heads.Riksha!, '6190');
    await h.ok('Owner', 'PATCH', `${API}/accounts/${await accountId('6190')}`, { active: false });
    expect((await get('Owner', `${API}/links`)).heads.find((x: Json) => x.name === 'Riksha')).toMatchObject({ account: { code: '6190', active: false }, fits: false });
  });
});

describe('the worker on real days (2; 11 points 3 to 6)', () => {
  it('the opening saved late: the closed days since the start wait; the month with them is not locked', async () => {
    // Day 3 closes too, with an expense whose link does not fit; all days stand in last month, in the order of their closes.
    for (const { id } of await rows('SELECT id FROM pos_order WHERE business_day_id = $1 AND paid_at IS NULL', [days[2]])) await f.payLater('Cashier', id, f.payment('348.00', [f.cash('348.00')]));
    await post('Cashier', `/api/pos/shifts/${(await f.currentShift('Cashier')).id}/cash-entries`, { kind: 'CASH_OUT', amount: '80', reason: 'Bazar tak', expense_head_id: heads.Riksha });
    await a.closeDay(days[2]!, ['Cashier']);
    await a.moveDay(days[0]!, start);
    await a.moveDay(days[1]!, addDays(start, 1));
    await a.moveDay(days[2]!, addDays(start, 2));
    await a.saveOpening({ 1020: '50000' });
    expect(await reasons()).toEqual({ 0: 'WAITING', 1: 'WAITING', 2: 'WAITING' });
    const month = await monthOf(start);
    expect(month).toMatchObject({ unposted_days: 3, allowed: { lock: false } });
    expect(await tried('Owner', 'POST', `/months/${month.id}/lock`, {})).toMatchObject({ status: 409, error: 'MONTH_HAS_UNPOSTED',
      body: { unposted_days: [{ day_id: days[0], business_date: start, reason: 'WAITING' }, { day_id: days[1], business_date: addDays(start, 1), reason: 'WAITING' },
        { day_id: days[2], business_date: addDays(start, 2), reason: 'WAITING' }] } });
    await expect(h.runtime.query(`UPDATE acc_month SET status = 'LOCKED', changed_by = $2 WHERE id = $1`, [month.id, h.users.Owner!.id])).rejects.toThrow(/MONTH_HAS_UNPOSTED/);
  }, 60_000);

  it('stopped in the middle: nothing half, no number used', async () => {
    await plant(0, 'PERFORM pg_sleep(20)');
    // A process of its own, whose connection is cut: the day fails, the process lives (an unhandled error would fail this file).
    const dying = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${h.schema} -c role=${h.role}`, max: 1 });
    const running = new PgAccountsRepository(dying).postDay(B, days[0]!, 5000, never).then(() => 'posted', () => 'broken');
    await vi.waitFor(async () => expect(await h.count(`SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event = 'PgSleep' AND query LIKE '%acc_post_counter_day%' AND pid <> pg_backend_pid()`)).toBe(1), { timeout: 8000 });
    // Meanwhile another process finds the branch busy.
    expect(await repository.postDay(B, days[1]!, 0, never)).toBe('BUSY');
    expect(await post('Owner', `${API}/posting/run`, {}, 200)).toMatchObject({ busy: true, posted: 0 });
    await h.admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE wait_event = 'PgSleep' AND query LIKE '%acc_post_counter_day%' AND pid <> pg_backend_pid()`);
    expect(await running).toBe('broken');
    await dying.end();
    await unplant();
    expect(await entries(0)).toEqual([]);
    expect(await rows(`SELECT last_number FROM acc_doc_counter WHERE branch_id = $1 AND series = 'AE'`, [B])).toEqual([]);
    expect((await reasons())[0]).toBe('WAITING');
  }, 30_000);

  it('200 connections killed at any moment (connecting, BEGIN, posting, ROLLBACK): each try fails or answers, the process lives', async () => {
    await plant(0, `PERFORM pg_sleep(0.004); RAISE EXCEPTION 'fault'`);
    const name = `kill-${h.schema.slice(-12)}`;
    const dying = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${h.schema} -c role=${h.role}`, application_name: name, max: 1 });
    // An idle connection belongs to the pool, not to the posting; every other loss without a listener fails this file.
    dying.on('error', () => {});
    const victim = new PgAccountsRepository(dying);
    let killing = true;
    let kills = 0;
    const killer = (async () => {
      while (killing) {
        kills += (await h.admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1', [name])).rowCount ?? 0;
        await new Promise(done => setTimeout(done, Math.random() * 12));
      }
    })();
    const seen: Record<string, number> = {};
    for (const until = Date.now() + 60_000; kills < 200 && Date.now() < until;) {
      const answer = await victim.postDay(B, days[0]!, 0, never).then(x => x as string, () => 'failed');
      seen[answer] = (seen[answer] ?? 0) + 1;
    }
    killing = false;
    await killer;
    await dying.end();
    await unplant();
    expect(kills).toBeGreaterThanOrEqual(200);
    expect(seen.failed).toBeGreaterThan(0);
    expect(seen.POSTED).toBeUndefined();
    expect(await entries(0)).toEqual([]);
  }, 90_000);

  it('an error on day 2 of 3 posts 1 and 3; POS sells and closes meanwhile; the next run posts 2 and the new day', async () => {
    await plant(1, `RAISE EXCEPTION 'secret figure 4711'`);
    const log = logger();
    const worker = new CounterPostingWorker(new CounterPosting(repository, log), 60_000);
    worker.start();
    await vi.waitFor(async () => expect(await entries(2)).toHaveLength(1), { timeout: 20_000 });
    await worker.stop();
    expect([(await entries(0)).length, (await entries(1)).length]).toEqual([1, 0]);
    expect(log.error.mock.calls).toEqual([[{ branchId: B, dayId: days[1], errorCode: 'P0001' }, 'ACCOUNTS_DAY_NOT_POSTED']]);
    await asOwner(q => q(`UPDATE pos_setting SET tax_mode = NULL, tax_rate = NULL, tax_label = NULL WHERE branch_id = 'branch-main'`));
    await sellAndClose(addDays(start, 3));
    expect(await reasons()).toEqual({ 1: 'WAITING', 3: 'WAITING' });
    await unplant();
    expect(await run()).toMatchObject({ posted: 2, pending: [], busy: false });
    expect((await entries(1))[0]).toMatchObject({ date: addDays(start, 1) });
    expect((await rows(`SELECT array_agg(entry_number::int ORDER BY entry_number) AS n FROM acc_entry WHERE series = 'AE' AND branch_id = $1`, [B]))[0]!.n).toEqual([1, 2, 3, 4]);
    // The link of Riksha did not fit: to sort, with its name.
    expect((await a.entryLines(2)).filter(x => x.rule === 'C8').map(x => [x.code, x.debit, x.remark])).toEqual([['1910', 80, 'Riksha: Bazar tak'], ['1010', 0, null]]);
    expect(await postDay(0)).toBe('ALREADY_POSTED');
  }, 60_000);

  it('two processes at once: one entry; a record still being saved is waited for and then in', async () => {
    const index = await sellAndClose(addDays(start, 4));
    const customer = await f.customer();
    const open = await h.admin.connect();
    try {
      await open.query('BEGIN');
      await open.query('SET LOCAL session_replication_role = replica');
      await open.query(`INSERT INTO pos_customer_ledger (id, branch_id, customer_id, entry_no, kind, amount, balance_after, note, created_by, created_at)
        SELECT gen_random_uuid(), $1, $2, 1, 'OPENING', 640, 640, 'Old register', $3, closed_at FROM pos_business_day WHERE id = $4`, [B, customer.id, h.users.Owner!.id, days[index]]);
      expect(await repository.postDay(B, days[index]!, 250, never)).toBe('NOT_SETTLED');
      expect(await entries(index)).toEqual([]);
      const both = Promise.all([0, 1].map(() => new PgAccountsRepository(h.runtime).postDay(B, days[index]!, 10_000, never)));
      await new Promise(done => setTimeout(done, 300));
      await open.query('COMMIT');
      const answers = await both;
      expect(answers.filter(x => x === 'POSTED')).toHaveLength(1);
      expect(['BUSY', 'ALREADY_POSTED']).toContain(answers.find(x => x !== 'POSTED'));
    } finally {
      await open.query('ROLLBACK');
      open.release();
    }
    expect(await entries(index)).toHaveLength(1);
    expect((await a.entryLines(index)).filter(x => x.rule === 'C12').map(x => [x.code, x.debit, x.credit])).toEqual([['1210', 640, 0], ['3010', 0, 640]]);
  }, 60_000);

  it('a locked month: the day waits; reopened it is posted on its own date; an open day keeps the month open', async () => {
    const { id } = await monthOf(start);
    expect(await monthOf(start)).toMatchObject({ unposted_days: 0, allowed: { lock: true } });
    await lockMonth(id);
    const index = await sellAndClose(addDays(start, 5));
    expect(await run()).toMatchObject({ posted: 0, pending: [{ day_id: days[index], business_date: addDays(start, 5), reason: 'MONTH_LOCKED' }] });
    await expect(repository.postDay(B, days[index]!, 1000, never)).rejects.toMatchObject({ code: 'MONTH_LOCKED' });
    expect((await a.checks(start)).days.at(-1)).toMatchObject({ day_id: days[index], state: 'MONTH_LOCKED', sales: null, counter_cash: null });
    await post('Owner', `${API}/months/${id}/reopen`, { reason: 'Ek din reh gaya' }, 200);
    expect(await run()).toMatchObject({ posted: 1, pending: [] });
    expect((await entries(index))[0]).toMatchObject({ date: addDays(start, 5) });
    days.push((await post('Owner', '/api/pos/days/start', {})).id);
    await a.moveDay(days.at(-1)!, addDays(start, 6));
    expect(await tried('Owner', 'POST', `/months/${id}/lock`, {})).toMatchObject({ status: 409, error: 'MONTH_HAS_UNPOSTED', body: { unposted_days: [{ reason: 'DAY_OPEN' }] } });
    expect(await postDay(days.length - 1)).toBe('DAY_OPEN');
    await a.moveDay(days.at(-1)!, thisMonth);
  }, 60_000);

  it('a corrected opening keeps the cut-off and changes no automatic entry', async () => {
    const automatic = () => rows(`SELECT l.* FROM acc_entry_line l JOIN acc_entry e ON e.id = l.entry_id WHERE e.kind = 'AUTO' ORDER BY l.id`);
    const before = { lines: await automatic(), opening: (await get('Owner', `${API}/opening-balances`)).entry };
    const from = await get('Owner', `${API}/opening-balances/preview`);
    expect(from.cut_off_at).toBe(before.opening.cut_off_at);
    const after = await a.saveOpening({ 1020: '51000' }, { replaces_entry_id: before.opening.id, reason: 'Office cash ghalat' });
    expect(after.entry.cut_off_at).toBe(before.opening.cut_off_at);
    expect(await automatic()).toEqual(before.lines);
  }, 60_000);
});

describe('the checks (7; 11 points 2, 10)', () => {
  it('the mixed days agree with their day reports; pending is only the open day', async () => {
    for (const month of [start, thisMonth]) {
      const checks = await a.checks(month);
      expect({ month, differences: checks.differences, all: checks.all_equal, bad: checks.differences ? checks : null }).toEqual({ month, differences: 0, all: true, bad: null });
      expect(checks.pending.map((x: Json) => x.reason)).toEqual(['DAY_OPEN']);
    }
    const first = (await a.checks(start)).days[0];
    const report = await get('Owner', `/api/pos/reports/day?day_id=${days[0]}`);
    expect(first).toMatchObject({ entry: { number: 'AE-000001' }, sales: { source: report.sales.total.sales_total }, rider_cash: { source: report.outstanding.riders_total } });
    expect(first.counter_cash.counters).toHaveLength(3);
    const csv = (await h.ok('Accountant', 'GET', `${API}/checks/export.csv?month=${start.slice(0, 7)}`)).body.split('\r\n');
    expect(csv).toHaveLength((await a.checks(start)).days.length + 2);
    expect(csv[1]).toMatch(new RegExp(`^${start},.+,AE-000001,POSTED(,0\\.00){10},0,0\\.00,0\\.00,0(,0\\.00){3}$`));
    expect(await get('Other', `${API}/checks?month=${start.slice(0, 7)}`)).toMatchObject({ days: [], pending: [], start_date: null });
  });

  it('a planted difference shows with its amount, in its day; names only with the right to see them', async () => {
    const change = (index: number, rule: string, code: string, side: 'debit' | 'credit', by: number) => asOwner(q => q(
      `UPDATE acc_entry_line SET ${side} = ${side} + $4 WHERE id = (SELECT l.id FROM acc_entry_line l JOIN acc_entry e ON e.id = l.entry_id JOIN acc_account a ON a.id = l.account_id
        WHERE e.source_id = $1 AND l.rule = $2 AND a.code = $3 AND l.${side} > 0 LIMIT 1)`, [days[index], rule, code, by]));
    await change(1, 'C1', '4010', 'credit', 5);
    let checks = await a.checks(start);
    expect(checks).toMatchObject({ differences: 2, all_equal: false, both_sides: { difference: '-5.00' } });
    expect(checks.days.map((x: Json) => x.sales.difference)).toEqual(['0.00', '5.00', '0.00', '0.00', '0.00', '0.00']);
    await change(1, 'C1', '4010', 'credit', -5);

    await change(1, 'C1', '1010', 'debit', 7);
    checks = await a.checks(start);
    expect(checks.days.map((x: Json) => [x.methods[0].difference, x.counter_cash.difference])).toEqual([['0.00', '0.00'], ['7.00', '7.00'], ...Array(4).fill(['0.00', '7.00'])]);
    await change(1, 'C1', '1010', 'debit', -7);

    await change(0, 'C1', '1210', 'debit', 3);
    await change(0, 'C2', '1140', 'debit', 4);
    const names = async (who: string) => {
      const day = (await a.checks(start, who)).days[0];
      return [day.customers, day.rider_cash].map((x: Json) => [x.equal, x.difference, x.differing.map((y: Json) => [y.name !== null, y.difference])]);
    };
    expect(await names('Accountant')).toEqual([[false, '3.00', [[false, '3.00']]], [false, '4.00', [[false, '4.00']]]]);
    expect(await names('Accountant2')).toEqual([[false, '3.00', [[true, '3.00']]], [false, '4.00', [[true, '4.00']]]]);
    await change(0, 'C1', '1210', 'debit', -3);
    await change(0, 'C2', '1140', 'debit', -4);
    expect((await a.checks(start)).all_equal).toBe(true);
  });
});

describe('to sort (6; 11 point 8)', () => {
  const page = (query = '') => get('Accountant', `${API}/to-sort${query}`);
  const lineOf = async (remark: string, query = '?state=ALL') => (await page(query)).lines.find((x: Json) => x.remark === remark) as Json;
  const amounts = async (remark: string) => { const x = await lineOf(remark); return [x.sorted_amount, x.waiting_amount, x.left_amount]; };
  const sort = async (who: string, settles: [string, string][], lines: [string, 'debit' | 'credit', string][], extra: Json = {}, k = key()) =>
    tried(who, 'POST', '/to-sort/entries', { entry_date: s.today, narration: 'Sort kiya', settles: settles.map(([line_id, amount]) => ({ line_id, amount })),
      lines: await Promise.all(lines.map(async ([code, side, amount]) => ({ account_id: await accountId(code), [side]: amount }))), ...extra }, k);
  const decide = (id: string, decision: string) => post('Owner', `${API}/entries/${id}/decision`, { decision, ...(decision === 'REJECT' ? { reason: 'Nahi' } : {}) }, 200);

  it('the list: automatic lines oldest first with rule and reason, both accounts\' totals, filters, pages, CSV', async () => {
    const all = await page();
    expect(all.lines.length).toBeGreaterThan(3);
    expect(all.lines.map((x: Json) => x.date)).toEqual([...all.lines.map((x: Json) => x.date)].sort());
    expect(all.lines.find((x: Json) => x.remark === 'Chai')).toMatchObject({ account: 'CASH', rule: 'C10', kind: 'AUTO', entry_number: 'AE-000001', date: start, debit: '50.00', credit: '0.00', left_amount: '50.00', reversal_waiting: false });
    expect(all.lines.find((x: Json) => x.remark === 'Khulla')).toMatchObject({ debit: '0.00', credit: '100.00' });
    const [cash, bank] = all.totals;
    expect([cash.account, cash.lines, bank]).toEqual(['CASH', all.lines.length, { account: 'BANK', lines: 0, debit: '0.00', credit: '0.00', sorted: '0.00', waiting: '0.00', left_debit: '0.00', left_credit: '0.00' }]);
    expect(Number(cash.debit)).toBeCloseTo(all.lines.reduce((sum: number, x: Json) => sum + Number(x.debit), 0), 2);
    expect((await page('?account=BANK')).lines).toEqual([]);
    expect((await page(`?from=${addDays(start, 2)}`)).lines.map((x: Json) => x.line_id)).toEqual(all.lines.filter((x: Json) => x.date >= addDays(start, 2)).map((x: Json) => x.line_id));
    expect((await page(`?to=${start}`)).lines.map((x: Json) => x.date)).toEqual(all.lines.filter((x: Json) => x.date === start).map(() => start));
    const seen: string[] = [];
    for (let cursor = ''; ;) {
      const part = await page(`?limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...part.lines.map((x: Json) => x.line_id));
      if (!part.next_cursor) break;
      cursor = part.next_cursor;
    }
    expect(seen).toEqual(all.lines.map((x: Json) => x.line_id));
    const csv = await h.ok('Accountant', 'GET', `${API}/to-sort/export.csv`);
    expect(csv.body.split('\r\n')).toHaveLength(all.lines.length + 2);
    expect(csv.body).toContain(`${start},AE-000001,CASH,C10,Chai,50.00,0.00,0.00,0.00,50.00,`);
    expect((await get('Other', `${API}/to-sort?state=ALL`)).lines).toEqual([]);
  });

  it('part amounts; the Accountant\'s waits and counts as taken, the Owner\'s counts at once; rejected and reversed give back', async () => {
    const chai = (await lineOf('Chai')).line_id as string;
    const mine = await sort('Accountant', [[chai, '30']], [['6060', 'debit', '30']]);
    expect(mine).toMatchObject({ status: 201, body: { kind: 'SORT', state: 'WAITING', amount: '30.00' } });
    expect(await amounts('Chai')).toEqual(['0.00', '30.00', '20.00']);
    expect(await sort('Owner', [[chai, '21']], [['6060', 'debit', '21']])).toMatchObject({ status: 409, error: 'ALREADY_SORTED', body: { left_amount: '20.00' } });
    await decide(mine.body.id, 'REJECT');
    expect(await amounts('Chai')).toEqual(['0.00', '0.00', '50.00']);
    const again = await sort('Accountant', [[chai, '30']], [['6060', 'debit', '30']]);
    await decide(again.body.id, 'APPROVE');
    expect(await amounts('Chai')).toEqual(['30.00', '0.00', '20.00']);
    // Two at once for the last 20: one of them.
    const both = await Promise.all(['Owner', 'Accountant'].map(who => sort(who, [[chai, '20']], [['6110', 'debit', '20']])));
    expect(both.map(x => x.status).sort()).toEqual([201, 409]);
    expect(both.find(x => x.status === 409)).toMatchObject({ error: 'ALREADY_SORTED', body: { left_amount: '0.00' } });
    const won = both.find(x => x.status === 201)!.body;
    if (won.state === 'WAITING') await decide(won.id, 'APPROVE');
    expect(await lineOf('Chai', '')).toBeUndefined();
    await post('Owner', `${API}/entries/${won.id}/reversal`, { reason: 'Ghalat' });
    expect(await amounts('Chai')).toEqual(['30.00', '0.00', '20.00']);
    expect((await a.checks(start)).to_sort.map((x: Json) => x.difference)).toEqual(['0.00', '0.00']);
  });

  it('PKQ-260: the Manager sees the list and sorts, waiting for the Owner; nothing else opens; Cashier nothing; a custom role with the ledger only reads', async () => {
    const name = 'Hisaab dekhne wala';
    const role = (await post('Owner', '/api/permissions/roles', { name, base_role: 'ACCOUNTANT', permissions: ['accounts.ledger.view'] })).role_list.find((x: Json) => x.name === name);
    await h.addUser('Viewer', 'ACCOUNTANT');
    await h.ok('Owner', 'PATCH', `/api/users/${h.users.Viewer!.id}`, { custom_role_id: role.key });
    await h.login('Viewer', h.users.Viewer!.username);
    expect([...(await h.contextOf(h.users.Viewer!.id)).permissions!]).toEqual(['accounts.ledger.view']);
    const list = await get('Manager', `${API}/to-sort?state=ALL`);
    expect(list).toEqual(await page('?state=ALL'));
    expect(await get('Viewer', `${API}/to-sort?state=ALL`)).toEqual(list);
    expect((await h.ok('Manager', 'GET', `${API}/to-sort/export.csv`)).body).toContain('Chai');
    for (const url of ['/to-sort', '/to-sort/export.csv']) expect((await h.call('Cashier', 'GET', `${API}${url}`)).statusCode).toBe(403);
    const chai = list.lines.find((x: Json) => x.remark === 'Chai');
    for (const who of ['Cashier', 'Viewer']) expect(await sort(who, [[chai.line_id, '5']], [['6060', 'debit', '5']])).toMatchObject({ status: 403, error: 'FORBIDDEN' });

    // The accounts of the form: as for Manual entries, names without a balance.
    const accounts = await get('Manager', `${API}/accounts`) as unknown as Json[];
    expect(accounts.map(x => x.code)).toEqual(expect.arrayContaining(['6060', '6110', '1230']));
    expect(Object.keys(accounts[0]!).sort()).toEqual(['account_group', 'active', 'code', 'hand_allowed', 'id', 'money_kind', 'name', 'party_kind', 'system_key']);

    const mine = await sort('Manager', [[chai.line_id, '5']], [['6060', 'debit', '5']]);
    expect(mine).toMatchObject({ status: 201, body: { state: 'WAITING', created_role: 'MANAGER', amount: '5.00', source_day_id: null, allowed: { decide: false } } });
    expect(mine.body.lines).toHaveLength(2);
    expect((await get('Manager', `${API}/entries/${mine.body.id}`)).id).toBe(mine.body.id);
    expect(await amounts('Chai')).toEqual(['30.00', '5.00', '15.00']);
    const { message: _message, ...refusal } = (await sort('Manager', [[chai.line_id, '16']], [['6060', 'debit', '16']])).body;
    void _message;
    expect(refusal).toEqual({ error: 'ALREADY_SORTED', line_id: chai.line_id, left_amount: '15.00' });
    // The entry behind a line, the ledger, the checks and the decision stay closed.
    expect(await tried('Manager', 'GET', `/entries/${chai.entry_id}`)).toMatchObject({ status: 404 });
    for (const url of ['/trial-balance', `/ledger?account_id=${accounts[0]!.id}`, `/checks?month=${start.slice(0, 7)}`, '/links']) expect((await tried('Manager', 'GET', url)).status).toBe(403);
    expect((await tried('Manager', 'POST', `/entries/${mine.body.id}/decision`, { decision: 'APPROVE' })).status).toBe(403);
    await decide(mine.body.id, 'REJECT');
    expect(await amounts('Chai')).toEqual(['30.00', '0.00', '20.00']);
  });

  it('PKQ-260: the text of an entry is answered only for a line without a remark, to every reader', async () => {
    const text = 'Sirf Owner ke liye';
    const hand = await post('Owner', `${API}/entries`, { kind: 'JOURNAL', entry_date: s.today, narration: text, lines: [{ account_id: await accountId('1110'), debit: '12' },
      { account_id: await accountId('1910'), credit: '5', remark: 'Khula cash' }, { account_id: await accountId('1910'), credit: '7' }] });
    for (const who of ['Manager', 'Accountant', 'Owner']) {
      const lines = (await get(who, `${API}/to-sort?state=ALL`)).lines.filter((x: Json) => x.entry_id === hand.id);
      expect(lines.map((x: Json) => [x.credit, x.remark, x.narration])).toEqual([['5.00', 'Khula cash', null], ['7.00', null, text]]);
    }
    const csv = (await h.ok('Manager', 'GET', `${API}/to-sort/export.csv`)).body.split('\r\n').filter(x => x.includes(hand.number));
    expect(csv.map(x => x.split(',')[4])).toEqual(['Khula cash', text]);
    await post('Owner', `${API}/entries/${hand.id}/reversal`, { reason: 'x' });
  });

  it('several lines, and two opposite lines against each other without another account', async () => {
    const [khulla, bazar] = [await lineOf('Khulla'), await lineOf('Riksha: Bazar tak')];
    expect(await sort('Owner', [[khulla.line_id, '80'], [bazar.line_id, '80']], [])).toMatchObject({ status: 201, body: { state: 'POSTED', amount: '80.00' } });
    expect([await amounts('Khulla'), await amounts('Riksha: Bazar tak')]).toEqual([['80.00', '0.00', '20.00'], ['80.00', '0.00', '0.00']]);
  });

  it('refusals: other accounts, dates, balance, unknown lines; the same key once', async () => {
    const chai = (await lineOf('Chai')).line_id as string;
    const one: [string, string][] = [[chai, '10']];
    expect(await sort('Owner', one, [['4010', 'debit', '10']])).toMatchObject({ status: 409, error: 'ACCOUNT_NOT_BY_HAND' });
    expect(await sort('Owner', one, [['1910', 'debit', '10']])).toMatchObject({ status: 409, error: 'ACCOUNT_NOT_BY_HAND' });
    expect(await sort('Owner', one, [['1920', 'debit', '10']])).toMatchObject({ status: 409, error: 'ACCOUNT_NOT_BY_HAND' });
    expect(await sort('Owner', one, [['6190', 'debit', '10']])).toMatchObject({ status: 409, error: 'ACCOUNT_INACTIVE' });
    expect(await sort('Owner', one, [['6060', 'debit', '9']])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED' });
    expect(await sort('Owner', one, [['6060', 'credit', '10']])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED' });
    expect(await sort('Owner', [[chai, '0']], [['6060', 'debit', '0']])).toMatchObject({ status: 400, error: 'ENTRY_NOT_BALANCED' });
    expect(await sort('Owner', one, [['6060', 'debit', '10']], { entry_date: addDays(start, -1) })).toMatchObject({ status: 409, error: 'SORT_BEFORE_LINE', body: { line_date: start } });
    expect(await sort('Owner', one, [['6060', 'debit', '10']], { entry_date: '2099-01-01' })).toMatchObject({ status: 409, error: 'NO_YEAR' });
    const other = (await rows(`SELECT id FROM acc_entry_line WHERE rule = 'C1' LIMIT 1`))[0]!.id as string;
    expect(await sort('Owner', [[other, '10']], [['6060', 'debit', '10']])).toMatchObject({ status: 404, error: 'LINE_NOT_FOUND' });
    expect(await tried('Other', 'POST', '/to-sort/entries', { entry_date: s.today, narration: 'x', settles: [{ line_id: chai, amount: '10' }], lines: [{ account_id: await accountId('6060', 'branch-two'), debit: '10' }] }))
      .toMatchObject({ status: 404, error: 'LINE_NOT_FOUND' });
    const k = key();
    const first = await sort('Owner', one, [['6060', 'debit', '10']], {}, k);
    expect((await sort('Owner', one, [['6060', 'debit', '10']], {}, k)).body.id).toBe(first.body.id);
    expect(await sort('Owner', [[chai, '5']], [['6060', 'debit', '5']], {}, k)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    expect((await amounts('Chai'))[0]).toBe('40.00');
  });

  it('a hand-written line is listed; sorted (also waiting) its entry is not reversed; with a reversal waiting it is not sorted', async () => {
    const hand = await post('Owner', `${API}/entries`, { kind: 'JOURNAL', entry_date: s.today, narration: 'Bank mein aaya', lines: [
      { account_id: await accountId('1110'), debit: '70' }, { account_id: await accountId('1920'), credit: '70', remark: 'Kaun?' }] });
    const line = await lineOf('Kaun?');
    expect(line).toMatchObject({ account: 'BANK', rule: null, kind: 'JOURNAL', entry_number: hand.number, credit: '70.00' });
    const waiting = await sort('Accountant', [[line.line_id, '70']], [['4090', 'credit', '70']]);
    expect(waiting.status).toBe(201);
    expect(await tried('Owner', 'POST', `/entries/${hand.id}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'LINE_IS_SORTED' });
    await decide(waiting.body.id, 'REJECT');
    const reversal = await tried('Accountant', 'POST', `/entries/${hand.id}/reversal`, { reason: 'Ghalat' });
    expect(reversal).toMatchObject({ status: 201, body: { state: 'WAITING' } });
    expect((await lineOf('Kaun?')).reversal_waiting).toBe(true);
    expect(await sort('Owner', [[line.line_id, '70']], [['4090', 'credit', '70']])).toMatchObject({ status: 409, error: 'ENTRY_NOT_POSTED' });
    await decide(reversal.body.id, 'APPROVE');
    expect(await lineOf('Kaun?')).toBeUndefined();
    expect(await sort('Owner', [[line.line_id, '70']], [['4090', 'credit', '70']])).toMatchObject({ status: 404, error: 'LINE_NOT_FOUND' });
    const automatic = (await entries(0))[0]!.id as string;
    expect(await tried('Owner', 'POST', `/entries/${automatic}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'ENTRY_IS_AUTOMATIC' });
    expect(await get('Owner', `${API}/entries/${automatic}`)).toMatchObject({ kind: 'AUTO', number: 'AE-000001', source_day_id: days[0], allowed: { reverse: false } });
  });

  it('a sorting and a reversal together with a month lock do not deadlock', async () => {
    const { id } = await monthOf(start);
    const line = await lineOf('Khulla');
    const entryIds: string[] = [];
    for (let n = 0; n < 4; n += 1) entryIds.push((await post('Owner', `${API}/entries`, { kind: 'JOURNAL', entry_date: s.today, narration: 'x', lines: [{ account_id: await accountId('1110'), debit: '1' }, { account_id: await accountId('4090'), credit: '1' }] })).id);
    const places = await uncounted(id);
    const results = await Promise.all(entryIds.flatMap(entryId => [
      tried('Owner', 'POST', `/entries/${entryId}/reversal`, { reason: 'x' }), sort('Owner', [[line.line_id, '1']], [['4090', 'credit', '1']], { entry_date: start }), tried('Owner', 'POST', `/months/${id}/lock`, { accept_uncounted: places }),
    ]));
    for (const [index, result] of results.entries()) {
      if (index % 3 === 0) expect(result.status).toBe(201);
      else if (index % 3 === 1) expect(result.status === 201 || result.error === 'MONTH_LOCKED').toBe(true);
      else expect([200, 409]).toContain(result.status);
    }
    if ((await monthOf(start)).status === 'LOCKED') {
      expect(await sort('Owner', [[line.line_id, '1']], [['4090', 'credit', '1']], { entry_date: start })).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
      await post('Owner', `${API}/months/${id}/reopen`, { reason: 'x' }, 200);
    }
  });
});

describe('by SQL as the runtime role (2.1; 11 point 9)', () => {
  it('no automatic entry, no added line, no skip, no look inside; a TEMP table changes nothing; another branch posts nothing', async () => {
    const index = days.length - 1;
    await f.openShift('Cashier', f.m().counter, '0');
    await f.paid('Cashier', f.takeaway([ITEM(f.m().pepsi.size, 1, '100.00')], '100.00'), f.payment('100.00', [f.cash('100.00')]));
    await a.closeDay(days[index]!, ['Cashier']);
    await a.moveDay(days[index]!, thisMonth);
    const attempt = async (...statements: [string, unknown[]][]) => {
      const client = await h.runtime.connect();
      try {
        await client.query('BEGIN');
        for (const [sql, params] of statements) await client.query(sql, params);
        await client.query('COMMIT');
        return 'ok';
      } catch (error) {
        await client.query('ROLLBACK');
        return (error as Error).message;
      } finally {
        client.release();
      }
    };
    const day = days[index]!;
    const posting: [string, unknown[]] = ['SELECT acc_post_counter_day($1, $2)', [B, day]];
    const added: [string, unknown[]] = [`INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit)
      SELECT gen_random_uuid(), $1, (SELECT id FROM acc_entry WHERE kind = 'AUTO' ORDER BY entry_number DESC LIMIT 1), 900 + n, $2, 5 * n, 5 - 5 * n FROM generate_series(0, 1) n`, [B, await accountId('1020')]];
    expect(await attempt([`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration) VALUES (gen_random_uuid(), $1, 'AUTO', $2, 'x')`, [B, s.today]])).toMatch(/acc_entry_auto/);
    expect(await attempt([`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, source_step) VALUES (gen_random_uuid(), $1, 'AUTO', $2, 'x', 'POS_DAY', $3, 'CLOSE')`, [B, s.today, day]])).toMatch(/permission denied/);
    expect(await attempt([`INSERT INTO acc_source_skip (branch_id, source_kind, source_id, source_step, reason) VALUES ($1, 'POS_DAY', $2, 'CLOSE', 'x')`, [B, day]])).toMatch(/permission denied/);
    for (const call of ['acc_counter_day_lines', 'pos_accounts_day_read']) expect(await attempt([`SELECT * FROM ${call}($1, $2, now())`, [B, day]])).toMatch(/permission denied/);
    expect(await attempt(added)).toMatch(/only together with its entry/);
    // Another database with an open write transaction: NOT_SETTLED, nothing posted yet; asked again until it is.
    let refused = '';
    for (let n = 0; n < 100 && !/AUTO_BY_SOFTWARE_ONLY/.test(refused); n += 1) {
      if (n > 0) await new Promise(done => setTimeout(done, 100));
      refused = await attempt(posting, added);
    }
    expect(refused).toMatch(/AUTO_BY_SOFTWARE_ONLY/);
    expect(await entries(index)).toEqual([]);
    for (const table of ['acc_entry', 'acc_entry_line', 'acc_source_skip']) expect(await attempt([`DELETE FROM ${table}`, []])).toMatch(/permission denied/);
    expect((await rows(`SELECT acc_post_counter_day('branch-two', $1) AS answer`, [day]))[0]!.answer).toBe('NO_OPENING');
    // A table of the caller's own with the name of the real one: the posted figures are the real ones.
    for (let n = 0; n < 100 && (await entries(index)).length === 0; n += 1) {
      if (n > 0) await new Promise(done => setTimeout(done, 100));
      expect(await attempt(['CREATE TEMP TABLE pos_business_day (id uuid) ON COMMIT DROP', []], ['CREATE TEMP TABLE pos_bill (id uuid) ON COMMIT DROP', []], posting)).toBe('ok');
    }
    expect((await a.perAccount(index, ['C1']))).toEqual({ 1010: [100, 0], 4010: [0, 100] });
  }, 60_000);
});
