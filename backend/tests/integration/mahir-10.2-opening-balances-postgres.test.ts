import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 10.2, opening balances (docs/engineering/mahir-10.2-opening-balances-contract.md 11, points 1, 3 to 8),
 * on real PostgreSQL through the real login and HTTP as the runtime role, and with direct SQL. The books of the main
 * branch start on the first day of last month (its first month is locked unused), so that month can be locked too.
 * Point 2 (every figure against its report) is in mahir-10.2-figures-postgres.test.ts.
 */
const h = createHarness('mahir102');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const API = '/api/accounts';
const OPEN = '/opening-balances';
const HASH = 'a'.repeat(64);
let start = '';
let unused = '';
let nextMonth = '';
let today = '';
let keyNo = 0;
const key = () => ({ 'idempotency-key': `k102-${keyNo += 1}` });
const raw = async (sql: string, params: unknown[] = []) => {
  const client = await h.admin.connect();
  try {
    await client.query('SET session_replication_role = replica');
    return await client.query(sql, params);
  } finally {
    await client.query('SET session_replication_role = origin');
    client.release();
  }
};
const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status, key())).json();
const get = async (who: string, url: string): Promise<Json> => (await h.ok(who, 'GET', `${API}${url}`)).json();
const tried = async (who: string, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown, headers: Record<string, string> = key()) => {
  const response = await h.call(who, method, `${API}${url}`, body, method === 'POST' ? headers : {});
  return { status: response.statusCode, error: response.json().error as string | undefined, body: response.json() as Json };
};
const accountId = async (code: string, branch = 'branch-main') =>
  (await h.admin.query('SELECT id FROM acc_account WHERE branch_id = $1 AND code = $2', [branch, code])).rows[0].id as string;
const typed = async (amounts: Record<string, string>, branch = 'branch-main') => Promise.all(Object.entries({ 1020: '0', 1110: '0', 1120: '0', ...amounts })
  .map(async ([code, amount]) => ({ account_id: await accountId(code, branch), [code.startsWith('2') ? 'credit' : 'debit']: amount })));
const preview = (who = 'Owner') => get(who, `${OPEN}/preview`);
/** Another test database on the same server may hold a write transaction for a moment: asked again, as the page tells the Owner to. */
const save = async (body: Json, who = 'Owner', headers = key()) => {
  for (let attempt = 0; ; attempt += 1) {
    const answer = await tried(who, 'POST', OPEN, body, headers);
    if (answer.error !== 'OPENING_TRY_AGAIN' || attempt === 5) return answer;
  }
};
const bodyOf = (from: Json, lines: Json[], extra: Json = {}): Json => ({ cut_off_at: from.cut_off_at, figures_hash: from.figures_hash, lines, ...extra });
const software = (from: Json, code: string) => from.software_rows.find((r: Json) => r.account.code === code);
const openings = (branch = 'branch-main') => h.count(`SELECT count(*) AS n FROM acc_entry WHERE branch_id = $1 AND kind = 'OPENING'`, [branch]);
const balances = async (date: string, who = 'Owner') => Object.fromEntries((await get(who, `/trial-balance?date_to=${date}`)).rows
  .map((r: Json) => [r.account.code, r.closing_debit !== '0.00' ? r.closing_debit : `-${r.closing_credit}`]).filter((r: string[]) => r[1] !== '-0.00'));
const months = async (who = 'Owner') => ((await get(who, '/years')).years as Json[]).flatMap(y => y.months as Json[]);
const monthOf = async (date: string) => (await months()).find(m => m.start_date === date)!;

const EXAMPLE = { 1020: '150000', 1110: '620000', 1120: '85000', 1510: '1800000' };
let item: Json;
let customer = '';
let counterName = '';
let first: Json;
let live = '';

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER', { overrides: [['accounts.ledger.view', 'GRANT'], ['accounts.period.lock', 'GRANT']] });
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  await h.addUser('Early', 'OWNER', { branch: 'branch-early' });
  await h.addUser('EarlyClerk', 'ACCOUNTANT', { branch: 'branch-early' });
  for (const n of [0, 1, 2, 3]) await h.addUser(`Race${n}`, 'OWNER', { branch: `branch-race${n}` });
  await h.addUser('Late', 'OWNER', { branch: 'branch-late' });
  const d = (await h.admin.query(`SELECT to_char(m - interval '1 month', 'YYYY-MM-DD') AS start, to_char(m - interval '2 months', 'YYYY-MM-DD') AS unused,
    to_char(m + interval '1 month', 'YYYY-MM-DD') AS next, to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS today
    FROM (SELECT date_trunc('month', now() AT TIME ZONE 'Asia/Karachi') AS m) t`)).rows[0];
  ({ start, unused, today } = d);
  nextMonth = d.next;

  // The example of the design, through the API of each module, then moved to before the start day.
  counterName = uniq('Counter');
  const counter = (await post('Owner', '/api/pos/counters', { name: counterName })).id;
  const day = (await post('Owner', '/api/pos/days/start', {})).id;
  const shift = (await post('Cashier', '/api/pos/shifts', { pos_counter_id: counter, opening_float: '45000' })).id;
  await post('Cashier', `/api/pos/shifts/${shift}/close`, { counted_cash: '45000.00', expected_cash: '45000.00' }, 200);
  await post('Owner', `/api/pos/days/${day}/close`, {}, 200);
  await raw(`UPDATE pos_business_day SET business_date = $2::date - 1 WHERE id = $1`, [day, start]);
  customer = (await post('Owner', '/api/pos/customers', { name: 'Customer A', phone: '0300 1000001', credit_allowed: true, credit_limit: '500000' })).id;
  await post('Owner', `/api/pos/customers/${customer}/opening-balance`, { amount: '130000', note: 'Old register' });
  const supplier = (await post('Owner', '/api/inventory/suppliers', { name: 'Supplier A', type: 'CREDIT' })).id;
  await post('Owner', `/api/inventory/supplier-balances/${supplier}/opening`, { side: 'WE_OWE', amount: '470000', as_of_date: today, expected_version: 0 });
  const store = (await post('Owner', '/api/inventory/locations', { name: 'Store A', location_type: 'STORE' })).id;
  item = await post('Owner', '/api/inventory/items', { item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', default_price: '540' });
  await post('Owner', '/api/inventory/stock/opening', { item_id: item.id, location_id: store, quantity: '1000' });
  await raw(`UPDATE stock_movement SET created_at = $1::date::timestamp AT TIME ZONE 'Asia/Karachi' - interval '1 hour'`, [start]);
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('before the set-up, money accounts and the start day', () => {
  it('nothing to show before the set-up; preview and save are refused', async () => {
    expect(await get('Owner', OPEN)).toEqual({ start_date: null, entry: null });
    expect(await tried('Owner', 'GET', `${OPEN}/preview`)).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
    expect(await tried('Owner', 'POST', OPEN, { cut_off_at: new Date().toISOString(), figures_hash: HASH, lines: [] })).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
  });

  it('the set-up marks bank and wallet; money_kind only on an ordinary asset account (API and database)', async () => {
    const done = await post('Owner', `${API}/setup`, { start_date: unused });
    expect(done.accounts.filter((a: Json) => a.money_kind).map((a: Json) => [a.code, a.money_kind])).toEqual([['1010', 'CASH'], ['1020', 'CASH'], ['1110', 'BANK'], ['1120', 'WALLET']]);
    expect(await h.count(`SELECT count(*) AS n FROM acc_account WHERE system_key IS NOT NULL AND money_kind IS NOT NULL`)).toBe(0);
    if (!(await months()).some(m => m.start_date === today.slice(0, 8) + '01')) await post('Owner', `${API}/years`, { start_date: `${today.slice(0, 4)}-07-01` });
    const petty = await post('Owner', `${API}/accounts`, { code: '1021', name: 'Chhota cash', account_group: 'ASSET', money_kind: 'CASH' });
    expect(petty.money_kind).toBe('CASH');
    const refused = { status: 400, error: 'MONEY_KIND_NOT_ALLOWED' };
    expect(await tried('Owner', 'POST', '/accounts', { code: '6999', name: 'Kharcha X', account_group: 'EXPENSE', money_kind: 'CASH' })).toMatchObject(refused);
    for (const [code, patch] of [['1020', { money_kind: 'BANK' }], ['1020', { money_kind: null }], ['1310', { money_kind: 'CASH' }], ['6020', { money_kind: 'BANK' }], ['1021', { account_group: 'LIABILITY' }]] as const) {
      expect({ code, ...await tried('Owner', 'PATCH', `/accounts/${await accountId(code)}`, patch) }).toMatchObject({ code, ...refused });
    }
    await expect(h.runtime.query(`UPDATE acc_account SET money_kind = 'CASH' WHERE code = '6020' AND branch_id = 'branch-main'`)).rejects.toThrow(/acc_account_money_kind_asset/);
    const audited = await h.count(`SELECT count(*) AS n FROM acc_audit WHERE action = 'ACCOUNT_UPDATE'`);
    expect((await h.ok('Owner', 'PATCH', `${API}/accounts/${petty.id}`, { money_kind: null })).json().money_kind).toBeNull();
    expect((await h.ok('Owner', 'PATCH', `${API}/accounts/${petty.id}`, { money_kind: 'WALLET' })).json().money_kind).toBe('WALLET');
    // Another field leaves the mark; a switched-off account needs no answer.
    expect((await h.ok('Owner', 'PATCH', `${API}/accounts/${petty.id}`, { active: false })).json()).toMatchObject({ money_kind: 'WALLET', active: false });
    expect(await h.count(`SELECT count(*) AS n FROM acc_audit WHERE action = 'ACCOUNT_UPDATE'`)).toBe(audited + 3);
  });

  it('7. unused first months are locked: the start day moves; not before the day has come', async () => {
    expect(await get('Accountant', OPEN)).toEqual({ start_date: unused, entry: null });
    await post('Owner', `${API}/months/${(await monthOf(unused)).id}/lock`, {}, 200);
    expect(await preview()).toMatchObject({ start_date: start, blocked_by: [], replaces_entry_id: null, open_day_date: null });
    // A branch whose books begin next month: not yet.
    await post('Late', `${API}/setup`, { start_date: nextMonth });
    const tooEarly = await preview('Late');
    expect(tooEarly).toMatchObject({ start_date: nextMonth, blocked_by: ['OPENING_TOO_EARLY'] });
    expect(await save(bodyOf(tooEarly, await typed({ 1510: '5' }, 'branch-late')), 'Late')).toMatchObject({ status: 409, error: 'OPENING_TOO_EARLY' });
  });
});

describe('preview and save (1, 3, 4, 5, 6)', () => {
  it('6. roles: only the Owner, also in the database; the Accountant sees the saved block only', async () => {
    const from = await preview();
    for (const who of ['Manager', 'Accountant', 'Cashier']) {
      expect((await tried(who, 'GET', `${OPEN}/preview`)).status).toBe(403);
      expect((await tried(who, 'POST', OPEN, bodyOf(from, await typed(EXAMPLE)))).status).toBe(403);
    }
    expect((await tried('Accountant', 'GET', OPEN)).status).toBe(200);
    expect((await tried('Cashier', 'GET', OPEN)).status).toBe(403);
    const direct = (who: string, extra = '') => h.runtime.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, cut_off_at, created_by, request_key, request_hash)
      VALUES ($1, 'branch-main', 'OPENING', $2::date, 'x', now()${extra}, $3, $4, $5)`, [randomUUID(), start, h.users[who]!.id, randomUUID(), HASH]);
    await expect(direct('Accountant')).rejects.toThrow(/ACC_OWNER_ONLY/);
    await expect(direct('Manager')).rejects.toThrow(/ACC_OWNER_ONLY/);
    await expect(direct('Owner', ` + interval '1 hour'`)).rejects.toThrow(/OPENING_CUT_OFF_INVALID/);
  });

  it('1. the example: what the preview shows, and every refusal of a save; nothing is written', async () => {
    const from = await preview();
    first = from;
    expect(from.figures_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(from.software_rows.map((r: Json) => [r.account.code, r.debit, r.credit, r.parts.map((p: Json) => p.name)])).toEqual([['1010', '45000.00', '0.00', [counterName]], ['1210', '130000.00', '0.00', ['Customer A']],
      ['1310', '540000.00', '0.00', []], ['2010', '0.00', '470000.00', ['Supplier A']]]);
    expect(software(from, '1010').parts).toEqual([{ id: expect.any(String), name: counterName, debit: '45000.00', credit: '0.00', counted_at: expect.stringMatching(/^\d{4}-.*Z$/) }]);
    expect(from.saved_entry).toBeNull();
    expect(from.typed_accounts.every((a: Json) => a.saved === null)).toBe(true);
    expect(from.typed_accounts.map((a: Json) => [a.code, a.required])).toEqual([['1020', true], ['1110', true], ['1120', true], ['1130', false], ['1230', false], ['1320', false], ['1510', false], ['2110', false], ['2120', false]]);
    const lines = await typed(EXAMPLE);
    const refusals: [Json, number, string][] = [
      [bodyOf(from, lines.slice(1)), 400, 'OPENING_MONEY_MISSING'],
      [bodyOf(from, [...lines, { account_id: await accountId('1010'), debit: '45000' }]), 400, 'OPENING_ACCOUNT_NOT_TYPED'],
      [bodyOf(from, [...lines, { account_id: await accountId('1021'), debit: '1' }]), 400, 'OPENING_ACCOUNT_NOT_TYPED'],
      [bodyOf(from, [...lines, { account_id: await accountId('1010', 'branch-late'), debit: '1' }]), 404, 'ACCOUNT_NOT_FOUND'],
      [bodyOf({ ...from, cut_off_at: '2099-01-01T00:00:00.000Z' }, lines), 400, 'OPENING_CUT_OFF_INVALID'],
      [bodyOf({ ...from, cut_off_at: `${unused}T00:00:00.000Z` }, lines), 400, 'OPENING_CUT_OFF_INVALID'],
      [bodyOf({ ...from, figures_hash: HASH }, lines), 409, 'OPENING_FIGURES_CHANGED'],
      [bodyOf(from, lines, { replaces_entry_id: randomUUID(), reason: 'x' }), 404, 'ENTRY_NOT_FOUND'],
    ];
    for (const [body, status, error] of refusals) expect(await save(body)).toMatchObject({ status, error });
    expect(await openings()).toBe(0);
  });

  it('4. a record after the preview changes nothing; a changed default price answers the new figures; a write open since before waits', async () => {
    const lines = await typed(EXAMPLE);
    const late = (await post('Owner', '/api/pos/customers', { name: 'Customer B', phone: '0300 1000002', credit_allowed: true, credit_limit: '0' })).id;
    await post('Owner', `/api/pos/customers/${late}/opening-balance`, { amount: '70', note: 'After the preview' });
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${item.id}`, { default_price: '541' });
    const changed = await save(bodyOf(first, lines));
    expect(changed).toMatchObject({ status: 409, error: 'OPENING_FIGURES_CHANGED', body: { figures: { cut_off_at: first.cut_off_at, start_date: start } } });
    expect([software(changed.body.figures, '1310').debit, software(changed.body.figures, '1210').debit]).toEqual(['541000.00', '130000.00']);
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${item.id}`, { default_price: '540' });

    // A customer's old balance, begun before the preview and committed after it.
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      const slow = (await client.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by) VALUES (gen_random_uuid(), 'branch-main', 'Customer C', '0300 1000003', $1) RETURNING id`, [h.users.Owner!.id])).rows[0].id;
      await client.query(`INSERT INTO pos_customer_ledger (id, branch_id, customer_id, entry_no, kind, amount, balance_after, note, created_by)
        VALUES (gen_random_uuid(), 'branch-main', $1, 1, 'OPENING', 5, 5, 'Slow', $2)`, [slow, h.users.Owner!.id]);
      const from = await preview();
      expect(software(from, '1210').debit).toBe('130070.00');
      const waited = Date.now();
      expect(await tried('Owner', 'POST', OPEN, bodyOf(from, lines))).toMatchObject({ status: 409, error: 'OPENING_TRY_AGAIN' });
      expect(Date.now() - waited).toBeGreaterThanOrEqual(2900);
      await client.query('COMMIT');
      const after = await save(bodyOf(from, lines));
      expect(after).toMatchObject({ status: 409, error: 'OPENING_FIGURES_CHANGED' });
      expect(software(after.body.figures, '1210').debit).toBe('130075.00');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await openings()).toBe(0);
  }, 30_000);

  it('3. stock without a rate and below zero is listed; without the tick nothing is saved', async () => {
    const plain = await post('Owner', '/api/inventory/items', { item_name: 'A no rate', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    const place = (await h.admin.query('SELECT id FROM stock_location LIMIT 1')).rows[0].id;
    await raw(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) VALUES (gen_random_uuid(), $1, $2, 'OPENING', 3, $3::date - 2)`, [plain.id, place, start]);
    const from = await preview();
    expect(from.unvalued_stock).toEqual([{ item_id: plain.id, item_code: plain.item_code, item_name: 'A no rate', location_id: place, location_name: 'Store A', quantity: '3.000000', reason: 'NO_RATE' }]);
    expect(software(from, '1310').debit).toBe('540000.00');
    const refused = await save(bodyOf(from, await typed(EXAMPLE)));
    expect(refused).toMatchObject({ status: 409, error: 'OPENING_UNVALUED_STOCK', body: { unvalued_stock: [{ item_id: plain.id }] } });
    expect(await openings()).toBe(0);
  });

  it('5, 6. five saves at once give one entry: 3,370,000 on both sides, capital 2,900,000; the same key gives it again', async () => {
    // Back to the numbers of the design: the two balances of the tests above are taken off again.
    await raw(`DELETE FROM pos_customer_ledger WHERE customer_id <> $1`, [customer]);
    const from = await preview();
    const body = bodyOf(from, await typed(EXAMPLE), { accept_unvalued_stock: true });
    const keys = Array.from({ length: 5 }, key);
    const answers = await Promise.all(keys.map(k => save(body, 'Owner', k)));
    expect(answers.map(a => a.error ?? a.status).sort()).toEqual([201, 'OPENING_EXISTS', 'OPENING_EXISTS', 'OPENING_EXISTS', 'OPENING_EXISTS']);
    const won = answers.findIndex(a => a.status === 201);
    const saved = answers[won]!.body;
    live = saved.entry.id;
    expect(saved).toMatchObject({ start_date: start, entry: { entry_date: start, cut_off_at: from.cut_off_at, state: 'POSTED', created_by_name: 'Owner Person', totals: { debit: '3370000.00', credit: '3370000.00' } } });
    expect(saved.entry.rows.map((r: Json) => [r.account.code, r.debit, r.credit])).toEqual([['1010', '45000.00', '0.00'], ['1020', '150000.00', '0.00'], ['1110', '620000.00', '0.00'], ['1120', '85000.00', '0.00'],
      ['1210', '130000.00', '0.00'], ['1310', '540000.00', '0.00'], ['1510', '1800000.00', '0.00'], ['2010', '0.00', '470000.00'], ['3010', '0.00', '2900000.00']]);
    expect(saved.entry.rows.find((r: Json) => r.account.code === '1310').remark).toMatch(/^1 items/);
    expect((await save(body, 'Owner', keys[won]!)).body).toEqual(saved);
    expect(await save({ ...body, accept_unvalued_stock: false }, 'Owner', keys[won]!)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    expect(await openings()).toBe(1);
    // The saved block for whoever sees the ledger: totals, no names.
    const block = await get('Accountant', OPEN);
    expect(block).toEqual(saved);
    expect(JSON.stringify(block)).not.toMatch(/Customer A|Supplier A/);
    const lines = (await get('Owner', `/entries/${live}`)).lines as Json[];
    expect(lines.map(l => l.line_no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(lines.find(l => l.account.code === '1210')!.customer_id).toBe(customer);
    expect((await h.admin.query(`SELECT after_data->>'cut_off_at' AS at FROM acc_audit WHERE entity_id = $1`, [live])).rows.map(r => new Date(r.at).toISOString())).toEqual([from.cut_off_at]);
    const before = (await h.admin.query(`SELECT to_char($1::date - 1, 'YYYY-MM-DD') AS d`, [start])).rows[0].d;
    expect(await balances(before)).toEqual({});
    expect((await balances(start))['3010']).toBe('-2900000.00');
  });

  it('6. a TEMP table of the caller never stands in for a real one in a guard', async () => {
    const attempt = async (shadow: (id: string) => string, who: string, amounts: [number, number] = [5, 5]) => {
      const client = await h.runtime.connect();
      const id = randomUUID();
      try {
        await client.query('BEGIN');
        await client.query(shadow(id));
        await client.query(`INSERT INTO ${h.schema}.acc_entry (id, branch_id, kind, entry_date, narration, cut_off_at, created_by, request_key, request_hash)
          VALUES ($1, 'branch-main', $6, $2::date, 'x', $7, $3, $4, $5)`, [id, start, h.users[who]!.id, randomUUID(), HASH, amounts[0] === amounts[1] ? 'OPENING' : 'JOURNAL', amounts[0] === amounts[1] ? new Date(Date.now() - 1000) : null]);
        await client.query(`INSERT INTO ${h.schema}.acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit) VALUES (gen_random_uuid(), 'branch-main', $1, 1, $2, $4, 0), (gen_random_uuid(), 'branch-main', $1, 2, $3, 0, $5)`,
          [id, await accountId('1510'), await accountId('3010'), ...amounts]);
        await client.query('COMMIT');
        return 'COMMITTED';
      } catch (error) {
        await client.query('ROLLBACK');
        return (error as Error).message;
      } finally { client.release(); }
    };
    // The live opening hidden: a second one. The user row faked: an Accountant as Owner. An unbalanced entry behind fake lines.
    expect(await attempt(() => 'CREATE TEMP TABLE acc_entry_state (id uuid, state text) ON COMMIT DROP', 'Owner')).toMatch(/OPENING_EXISTS/);
    expect(await attempt(() => `CREATE TEMP TABLE app_user ON COMMIT DROP AS SELECT '${h.users.Accountant!.id}'::uuid AS id, 'OWNER'::text AS role, 'branch-main'::text AS branch_id, true AS active`, 'Accountant')).toMatch(/ACC_OWNER_ONLY/);
    expect(await attempt(id => `CREATE TEMP TABLE acc_entry_line ON COMMIT DROP AS SELECT '${id}'::uuid AS entry_id, n AS line_no, 5 * (2 - n) AS debit, 5 * (n - 1) AS credit FROM generate_series(1, 2) n`, 'Owner', [5, 4])).toMatch(/ENTRY_NOT_BALANCED/);
    expect(await openings()).toBe(1);
  });

  it('the balance and mirror checks read an entry once, and still refuse every wrong entry', async () => {
    const [asset, capital] = [await accountId('1510'), await accountId('3010')];
    /** Lines as [no, debit, credit]; `then` after SET CONSTRAINTS ALL IMMEDIATE. */
    const attempt = async (lines: number[][], options: { then?: number[][]; only?: string; reverses?: string; order?: 'one by one' } = {}) => {
      const client = await h.runtime.connect();
      const id = randomUUID();
      const write = async (rows: number[][]) => {
        for (const batch of options.order ? rows.map(r => [r]) : [rows]) {
          await client.query(`INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit)
            SELECT gen_random_uuid(), 'branch-main', $1, n, CASE WHEN d > 0 THEN $2::uuid ELSE $3::uuid END, d, c FROM unnest($4::int[], $5::numeric[], $6::numeric[]) AS t(n, d, c)`,
          [id, asset, capital, batch.map(r => r[0]), batch.map(r => r[1]), batch.map(r => r[2])]);
        }
      };
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, reverses_entry_id, created_by, request_key, request_hash) VALUES ($1, 'branch-main', $2, $3::date, 'x', $4, $5, $6, $7)`,
          [id, options.reverses ? 'REVERSAL' : 'JOURNAL', today, options.reverses ?? null, h.users.Owner!.id, randomUUID(), HASH]);
        if (lines.length > 0) await write(lines);
        if (options.then) {
          await client.query(`SET CONSTRAINTS ${options.only ?? 'ALL'} IMMEDIATE`);
          await write(options.then);
        }
        await client.query('COMMIT');
        return id;
      } catch (error) {
        await client.query('ROLLBACK');
        return (error as Error).message;
      } finally { client.release(); }
    };
    const NOT = /ENTRY_NOT_BALANCED/;
    const good = [[1, 5, 0], [2, 3, 0], [3, 0, 8]];
    for (const bad of [[], [[1, 5, 0]], [[1, 6, 0], [2, 3, 0], [3, 0, 8]], [[1, 5, 0], [2, 4, 0], [3, 0, 8]], [[1, 5, 0], [2, 3, 0], [3, 0, 9]], [[1, 5, 0], [3, 0, 5]], [[2, 5, 0], [3, 0, 5]]]) {
      expect(await attempt(bad)).toMatch(NOT);
      expect(await attempt([...bad].reverse(), { order: 'one by one' })).toMatch(NOT);
    }
    // A line, or a balanced pair with a gap, added after the check of the first ones.
    for (const only of ['ALL', 'acc_entry_balanced', 'acc_entry_line_balanced']) {
      expect(await attempt(good, { then: [[4, 1, 0]], only })).toMatch(NOT);
      expect(await attempt(good, { then: [[5, 1, 0], [6, 0, 1]], only })).toMatch(NOT);
    }
    const first = await attempt(good, { order: 'one by one' });
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(await attempt(good, { then: [[4, 1, 0], [5, 0, 1]] })).toMatch(/^[0-9a-f-]{36}$/);
    // Not the mirror: another split, one line more, the same side.
    for (const wrong of [[[1, 0, 4], [2, 0, 4], [3, 8, 0]], [[1, 0, 5], [2, 0, 3], [3, 8, 0], [4, 1, 0], [5, 0, 1]], good]) expect(await attempt(wrong, { reverses: first })).toMatch(/REVERSAL_NOT_MIRROR/);
    // These journals would move the balances of the tests below: the two good ones are taken back out.
    await raw(`DELETE FROM acc_entry_line WHERE entry_id IN (SELECT id FROM acc_entry WHERE narration = 'x' AND kind = 'JOURNAL' AND branch_id = 'branch-main')`);
    await raw(`DELETE FROM acc_entry WHERE narration = 'x' AND kind = 'JOURNAL' AND branch_id = 'branch-main'`);
  });

  it('6. nobody updates or deletes the entry; it is not reversed by the ordinary route', async () => {
    for (const sql of ['UPDATE acc_entry SET cut_off_at = now()', 'DELETE FROM acc_entry', 'DELETE FROM acc_entry_line', 'TRUNCATE acc_entry CASCADE']) {
      await expect(h.runtime.query(sql)).rejects.toThrow(/permission denied/);
      await expect(h.admin.query(sql)).rejects.toThrow();
    }
    expect((await get('Owner', `/entries/${live}`)).allowed).toEqual({ decide: false, reverse: false, add_file: true });
    for (const who of ['Owner', 'Accountant']) expect(await tried(who, 'POST', `/entries/${live}/reversal`, { reason: 'x' })).toMatchObject({ status: 409, error: 'ENTRY_IS_OPENING' });
    // Every other kind keeps the 200 lines of 10.1.
    const journal = randomUUID();
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, created_by, request_key, request_hash) VALUES ($1, 'branch-main', 'JOURNAL', $2::date, 'x', $3, 'sql-201', $4)`, [journal, today, h.users.Owner!.id, HASH]);
      await expect(client.query(`INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit) VALUES (gen_random_uuid(), 'branch-main', $1, 201, $2, 1, 0)`,
        [journal, await accountId('1020')])).rejects.toThrow(/at most 200 lines/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // The Accountant's reversal is refused by the database too.
    await expect(h.runtime.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, reverses_entry_id, created_by, request_key, request_hash)
      VALUES ($1, 'branch-main', 'REVERSAL', $2::date, 'x', $3, $4, 'sql-r', $5)`, [randomUUID(), today, live, h.users.Accountant!.id, HASH])).rejects.toThrow(/ACC_OWNER_ONLY/);
  });
});

describe('5. correction', () => {
  it('four corrections at once: one reversal and one new entry on the start day; every balance of every day is that of the new one', async () => {
    const from = await preview();
    expect(from).toMatchObject({ replaces_entry_id: live, blocked_by: [], start_date: start });
    // Old and new side by side: the saved figure of every account, the Owner's capital included.
    expect(from.saved_entry).toEqual((await get('Owner', OPEN)).entry);
    expect(from.saved_entry.rows.at(-1)).toMatchObject({ account: { code: '3010' }, credit: '2900000.00' });
    expect(from.typed_accounts.filter((a: Json) => a.saved).map((a: Json) => [a.code, a.saved.debit])).toEqual([['1020', '150000.00'], ['1110', '620000.00'], ['1120', '85000.00'], ['1510', '1800000.00']]);
    expect(from.cut_off_at > first.cut_off_at).toBe(true);
    const lines = await typed({ ...EXAMPLE, 1110: '600000', 2120: '10000' });
    expect(await save(bodyOf(from, lines, { accept_unvalued_stock: true }))).toMatchObject({ status: 409, error: 'OPENING_EXISTS' });
    const body = bodyOf(from, lines, { accept_unvalued_stock: true, replaces_entry_id: live, reason: 'Bank ki raqam ghalat thi' });
    const keys = Array.from({ length: 4 }, key);
    const answers = await Promise.all(keys.map(k => save(body, 'Owner', k)));
    expect(answers.map(a => a.error ?? a.status).sort()).toEqual([201, 'REVERSAL_EXISTS', 'REVERSAL_EXISTS', 'REVERSAL_EXISTS']);
    const won = answers.findIndex(a => a.status === 201);
    const entry = answers[won]!.body.entry;
    const reversed = await get('Owner', `/entries/${live}`);
    expect(reversed.state).toBe('REVERSED');
    expect(await get('Owner', `/entries/${reversed.reversal.id}`)).toMatchObject({ kind: 'REVERSAL', entry_date: start, narration: 'Bank ki raqam ghalat thi', state: 'POSTED' });
    expect(await openings()).toBe(2);
    expect(await h.count(`SELECT count(*) AS n FROM acc_entry WHERE reverses_entry_id = $1`, [live])).toBe(1);
    for (const date of [start, today]) {
      expect(await balances(date)).toEqual({ 1010: '45000.00', 1020: '150000.00', 1110: '600000.00', 1120: '85000.00', 1210: '130000.00', 1310: '540000.00', 1510: '1800000.00', 2010: '-470000.00', 2120: '-10000.00', 3010: '-2870000.00' });
    }
    expect((await save(body, 'Owner', keys[won]!)).body.entry.id).toBe(entry.id);
    expect(await get('Owner', OPEN)).toEqual({ start_date: start, entry });
    live = entry.id;
  });

  it('7. a month before the books begin is not reopened; the start month must be open for a correction', async () => {
    const before = await monthOf(unused);
    expect(before.allowed.reopen).toBe(false);
    expect(await tried('Owner', 'POST', `/months/${before.id}/reopen`, { reason: 'x' })).toMatchObject({ status: 409, error: 'MONTH_BEFORE_START' });
    const startMonth = await monthOf(start);
    // Slice 10.4b: a month of the books is locked with its food cost; the Owner names the places without a count.
    const { uncounted } = await get('Owner', `/months/${startMonth.id}/close-preview`);
    await post('Owner', `${API}/months/${startMonth.id}/lock`, { accept_uncounted: uncounted.map((x: Json) => x.location_id) }, 200);
    const from = await preview();
    expect(from).toMatchObject({ start_date: start, blocked_by: ['MONTH_LOCKED'], replaces_entry_id: live });
    const body = bodyOf(from, await typed(EXAMPLE), { accept_unvalued_stock: true, replaces_entry_id: live, reason: 'Stock' });
    expect(await save(body)).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    expect((await get('Owner', `/entries/${live}`)).state).toBe('POSTED');
    expect((await monthOf(start)).allowed.reopen).toBe(true);
    await post('Owner', `${API}/months/${startMonth.id}/reopen`, { reason: 'Durusti' }, 200);
    const saved = await save(body);
    expect(saved.status).toBe(201);
    live = saved.body.entry.id;
  });

  it('once an automatic entry exists the correction keeps day and cut-off; the old figures stay as they were', async () => {
    const cutOff = (await get('Owner', OPEN)).entry.cut_off_at;
    const auto = randomUUID();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, source_kind, source_id, source_step, rule_version) VALUES ($1, 'branch-main', 'AUTO', $2::date, 'Automatic', 'POS_DAY', $3, 'CLOSE', 1)`, [auto, today, randomUUID()]);
      for (const [no, code, debit, credit] of [[1, '1010', 5, 0], [2, '4010', 0, 5]]) {
        await client.query(`INSERT INTO acc_entry_line (id, branch_id, entry_id, line_no, account_id, debit, credit) VALUES (gen_random_uuid(), 'branch-main', $1, $2, $3, $4, $5)`, [auto, no, await accountId(String(code)), debit, credit]);
      }
      await client.query('COMMIT');
    } finally { client.release(); }
    const late = (await post('Owner', '/api/pos/customers', { name: 'Customer D', phone: '0300 1000004', credit_allowed: true, credit_limit: '0' })).id;
    await post('Owner', `/api/pos/customers/${late}/opening-balance`, { amount: '99', note: 'After the cut-off' });
    const from = await preview();
    expect(from.cut_off_at).toBe(cutOff);
    expect(software(from, '1210').debit).toBe('130000.00');
    const extra = { accept_unvalued_stock: true, replaces_entry_id: live, reason: 'Office cash' };
    expect(await save(bodyOf({ ...from, cut_off_at: new Date(Date.now() - 1000).toISOString() }, await typed(EXAMPLE), extra))).toMatchObject({ status: 409, error: 'OPENING_CUT_OFF_FIXED', body: { cut_off_at: cutOff } });
    const saved = await save(bodyOf(from, await typed(EXAMPLE), extra));
    expect(saved).toMatchObject({ status: 201, body: { entry: { cut_off_at: cutOff, entry_date: start } } });
    live = saved.body.entry.id;
  });
});

describe('the date of a reversal before and after the books begin (2, 5; PKQ-259)', () => {
  const journal = async (who: string, branch: string, date: string) => post(who, `${API}/entries`, { kind: 'EXPENSE', entry_date: date, narration: 'Practice',
    lines: [{ account_id: await accountId('6020', branch), debit: '5' }, { account_id: await accountId('1020', branch), credit: '5' }] });
  const monthId = async (who: string, date: string) => (await months(who)).find(m => m.start_date === date)!.id as string;

  it('practice entries of the unused month are reversed on their own day: nothing of them is left from the start day on', async () => {
    await post('Early', `${API}/setup`, { start_date: unused });
    const practice = await journal('Early', 'branch-early', unused);
    const month = await monthId('Early', unused);
    await post('Early', `${API}/months/${month}/lock`, {}, 200);
    const refused = { status: 409, error: 'ENTRIES_BEFORE_START' };
    const save5 = async () => save(bodyOf(await preview('Early'), await typed({ 1510: '5' }, 'branch-early')), 'Early');
    expect((await preview('Early'))).toMatchObject({ start_date: start, blocked_by: ['ENTRIES_BEFORE_START'] });
    expect(await save5()).toMatchObject(refused);
    // Its month must be open.
    expect(await tried('Early', 'POST', `/entries/${practice.id}/reversal`, { reason: 'Practice' })).toMatchObject({ status: 409, error: 'MONTH_LOCKED' });
    await post('Early', `${API}/months/${month}/reopen`, { reason: 'Practice entries' }, 200);
    // A reversal that waits for the Owner has its date already: its month is not locked and the books do not begin.
    const waiting = await post('EarlyClerk', `${API}/entries/${practice.id}/reversal`, { reason: 'Practice' });
    expect(waiting).toMatchObject({ kind: 'REVERSAL', state: 'WAITING', entry_date: unused });
    expect(await tried('Early', 'POST', `/months/${month}/lock`, {})).toMatchObject({ status: 409, error: 'MONTH_HAS_WAITING' });
    await raw(`UPDATE acc_month SET status = 'LOCKED' WHERE id = $1`, [month]);
    expect(await save5()).toMatchObject(refused);
    await expect(h.runtime.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, cut_off_at, created_by, request_key, request_hash)
      VALUES ($1, 'branch-early', 'OPENING', $2::date, 'x', now(), $3, 'sql-w', $4)`, [randomUUID(), start, h.users.Early!.id, HASH])).rejects.toThrow(/ENTRIES_BEFORE_START/);
    await raw(`UPDATE acc_month SET status = 'OPEN' WHERE id = $1`, [month]);
    await post('Early', `${API}/entries/${waiting.id}/decision`, { decision: 'APPROVE' }, 200);
    await post('Early', `${API}/months/${month}/lock`, {}, 200);
    for (const date of [unused, start, today]) expect(await balances(date, 'Early')).toEqual({});
    expect((await save5()).status).toBe(201);
    for (const date of [start, today]) expect(await balances(date, 'Early')).toEqual({ 1510: '5.00', 3010: '-5.00' });
    const moved = (await get('Early', `/trial-balance?date_from=${start}&date_to=${today}`)).rows.map((r: Json) => r.account.code);
    expect(moved).toEqual(['1510', '3010']);
  });

  it('the preview of a correction: a money account without a line was answered 0; one made or changed since is asked again', async () => {
    const saved = async () => Object.fromEntries((await preview('Early')).typed_accounts.map((a: Json) => [a.code, a.saved && `${a.saved.debit} ${a.saved.credit}`]));
    expect(await saved()).toEqual({ 1020: '0.00 0.00', 1110: '0.00 0.00', 1120: '0.00 0.00', 1130: null, 1230: null, 1320: null, 1510: '5.00 0.00', 2110: null, 2120: null });
    await post('Early', `${API}/accounts`, { code: '1111', name: 'Bank Do', account_group: 'ASSET', money_kind: 'BANK' });
    await h.ok('Early', 'PATCH', `${API}/accounts/${await accountId('1230', 'branch-early')}`, { money_kind: 'WALLET' });
    expect(await saved()).toMatchObject({ 1020: '0.00 0.00', 1110: '0.00 0.00', 1111: null, 1230: null });
  });

  it('once the books have begun a reversal is dated today', async () => {
    const entry = await journal('Early', 'branch-early', start);
    expect(await post('Early', `${API}/entries/${entry.id}/reversal`, { reason: 'Wrong' })).toMatchObject({ entry_date: today, state: 'POSTED' });
    // The database decides the date, whatever is sent.
    const direct = await journal('Early', 'branch-early', start);
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      const row = await client.query(`INSERT INTO acc_entry (id, branch_id, kind, entry_date, narration, reverses_entry_id, created_by, request_key, request_hash)
        VALUES ($1, 'branch-early', 'REVERSAL', $2::date, 'x', $3, $4, 'sql-d', $5) RETURNING to_char(entry_date, 'YYYY-MM-DD') AS d`, [randomUUID(), start, direct.id, h.users.Early!.id, HASH]);
      expect(row.rows[0].d).toBe(today);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('a reversal against the save of the opening: whichever is first decides, and neither blocks the other', async () => {
    for (const n of [0, 1, 2, 3]) {
      const [who, branch] = [`Race${n}`, `branch-race${n}`];
      await post(who, `${API}/setup`, { start_date: start });
      const entry = await journal(who, branch, start);
      const body = bodyOf(await preview(who), await typed({ 1510: '5' }, branch));
      const steps = [() => tried(who, 'POST', `/entries/${entry.id}/reversal`, { reason: 'Practice' }), () => save(body, who)];
      const reversalFirst = n % 2 === 0;
      let answers: Awaited<ReturnType<typeof tried>>[];
      if (n < 2) {
        // Both wait at the opening lock in a known order, then go.
        const holder = await h.admin.connect();
        try {
          await holder.query('BEGIN');
          await holder.query(`SELECT acc_lock($1)`, [`acc_opening:${branch}`]);
          const ordered = reversalFirst ? steps : [...steps].reverse();
          const running: ReturnType<typeof tried>[] = [];
          for (const [index, step] of ordered.entries()) {
            running.push(step());
            await expect.poll(() => h.count(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)).toBe(index + 1);
          }
          await holder.query('COMMIT');
          answers = await Promise.all(running);
          if (!reversalFirst) answers.reverse();
        } finally { holder.release(); }
      } else {
        answers = await Promise.all(steps.map(step => step()));
      }
      expect(answers.map(a => a.status)).toEqual([201, 201]);
      const [reversal, opening] = [answers[0]!.body, answers[1]!.body.entry];
      const wonByReversal = reversal.number < opening.number;
      if (n < 2) expect(wonByReversal).toBe(reversalFirst);
      expect(reversal.entry_date).toBe(wonByReversal ? start : today);
    }
  }, 60_000);
});

describe('another branch, 600 names and capital below zero (1, 6, 8)', () => {
  it('no figure of the main branch; 600 customers, an advance and a large debt are saved, shown and corrected', async () => {
    await post('Other', `${API}/setup`, { start_date: start });
    const bare = await preview('Other');
    expect(bare.software_rows.map((r: Json) => [r.debit, r.credit])).toEqual([['0.00', '0.00'], ['0.00', '0.00'], ['0.00', '0.00'], ['0.00', '0.00']]);
    expect(bare).toMatchObject({ unvalued_stock: [], replaces_entry_id: null });
    expect(await save(bodyOf(bare, await typed({}, 'branch-other')), 'Other')).toMatchObject({ status: 400, error: 'OPENING_EMPTY' });
    expect(await save(bodyOf(bare, await typed({}, 'branch-other'), { replaces_entry_id: live, reason: 'x' }), 'Other')).toMatchObject({ status: 404, error: 'ENTRY_NOT_FOUND' });
    expect(await get('Other', OPEN)).toEqual({ start_date: start, entry: null });

    await raw(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by) SELECT gen_random_uuid(), 'branch-other', 'Naam ' || n, '0311 ' || (1000000 + n), $1 FROM generate_series(1, 601) n`, [h.users.Other!.id]);
    await raw(`INSERT INTO pos_customer_ledger (id, branch_id, customer_id, entry_no, kind, amount, balance_after, note, created_by)
      SELECT gen_random_uuid(), branch_id, id, 1, 'OPENING', 10, 10, 'Old', created_by FROM pos_customer WHERE branch_id = 'branch-other' AND name <> 'Naam 601'`);
    // An advance: he paid more than he owed, on the last business day before the start day.
    await raw(`INSERT INTO pos_business_day (id, branch_id, business_date, status, opened_by, opened_at, closed_by, closed_at)
      SELECT gen_random_uuid(), 'branch-other', $2::date - 1, 'CLOSED', $1, now(), $1, now()`, [h.users.Other!.id, start]);
    await raw(`INSERT INTO pos_customer_ledger (id, branch_id, customer_id, entry_no, kind, amount, balance_after, collection_id, created_by, created_at)
      SELECT gen_random_uuid(), branch_id, id, 1, 'COLLECTION', -40, -40, gen_random_uuid(), created_by, now() - interval '1 minute' FROM pos_customer WHERE branch_id = 'branch-other' AND name = 'Naam 601'`);
    const from = await preview('Other');
    expect(software(from, '1210')).toMatchObject({ debit: '6000.00', credit: '40.00' });
    const lines = await typed({ 2120: '10000' }, 'branch-other');
    const saved = await save(bodyOf(from, lines), 'Other');
    expect(saved).toMatchObject({ status: 201, body: { entry: { totals: { debit: '10040.00', credit: '10040.00' } } } });
    // We owe more than we have: the Owner's capital stands on the debit side.
    expect(saved.body.entry.rows.at(-1)).toMatchObject({ account: { code: '3010' }, debit: '4040.00', credit: '0.00' });
    expect((await get('Other', `/entries/${saved.body.entry.id}`)).lines).toHaveLength(603);
    expect(await tried('Owner', 'GET', `/entries/${saved.body.entry.id}`)).toMatchObject({ status: 404 });
    const again = await save(bodyOf(await preview('Other'), await typed({ 1510: '10000' }, 'branch-other'), { replaces_entry_id: saved.body.entry.id, reason: 'Qarz nahi, machinery' }), 'Other');
    expect(again.status).toBe(201);
    expect(await balances(start, 'Other')).toEqual({ 1210: '5960.00', 1510: '10000.00', 3010: '-15960.00' });
  }, 60_000);
});
