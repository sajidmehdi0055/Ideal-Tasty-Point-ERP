import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CounterPosting, CounterPostingWorker } from '../../src/accounts/application/counter-posting.js';
import { PgAccountsRepository } from '../../src/accounts/persistence/pg-accounts-repository.js';
import { B, cash, purchaseBooks, type Json } from './helpers/purchase-books.js';

/**
 * Mahir parity slice 10.4b (docs/engineering/mahir-10.4-purchase-stock-entries-contract.md 3, 4, 7 points 1, 2, 4, 6, 8) on real
 * PostgreSQL: nothing counts twice with the opening, the money account of a part, reversals, wastage without a rate, the tax setting
 * by the time of the bill, the cut-off defect of 10.2, what the runtime role cannot do, a failing event, two processes and races.
 */
const k = purchaseBooks('mahir104br');
const { h, w, on, run, flat, lines, balance, rows, rt, post, partsOf } = k;
const cheque = (amount: string, reference = 'C'): Json => ({ method: 'CHEQUE', account_id: w.bank, reference, amount });
const clear = (id: string, outcome = 'CLEARED') => post(`/api/inventory/supplier-payments/${id}/cheque`, { outcome, ...(outcome === 'BOUNCED' ? { reason: 'Nahi hua' } : {}) }, 200);
const reverse = (id: string) => post(`/api/inventory/supplier-payments/${id}/reversal`, { reason: 'Ghalat' });
let covered: Json;
let inOpening: Json;
let oldCheque: Json;

beforeAll(async () => {
  await k.world('2026-11-01');
  inOpening = await on('2026-10-20', () => k.bill('2026-10-20', '100', '100'));
  covered = await on('2026-10-22', () => k.pay('500', [cash('OFFICE', '500')]));
  oldCheque = await on('2026-10-23', () => k.pay('700', [cheque('700')]));
  await on('2026-10-24', () => post(`/api/inventory/supplier-balances/${w.s2}/opening`, { side: 'WE_OWE', amount: '900', as_of_date: '2026-08-01', expected_version: 0 }));
  await on('2026-11-01', () => k.opening({ 1020: '50000', 1110: '100000' }), '10:00');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

it('nothing twice with the opening: a covered payment and its reversal, an old cheque that clears later, an old balance corrected', async () => {
  expect([await run(), await balance('2010', undefined, w.s1), await balance('2010', undefined, w.s2)]).toEqual([[], -9500, -900]);
  // Asked for one by one too, whoever asks: a bill, a payment and an old balance the opening holds.
  const oldBalance = (await rows('SELECT id FROM supplier_opening_balance WHERE supplier_id = $1', [w.s2]))[0]!.id;
  for (const [kind, id, step] of [['PURCHASE_BILL', inOpening.bill.id, 'SAVED'], ['SUPPLIER_PART', (await partsOf(covered.id))[0]!, 'COUNTED'], ['SUPPLIER_OPENING', oldBalance, 'SAVED']] as const) {
    expect([kind, await k.postOne(kind, id, step)]).toEqual([kind, 'EVENT_NOT_FOUND']);
    expect((await rt('SELECT acc_post_event($1, $2, $3, $4) AS a', [B, kind, id, step]))[0]!.a).toBe('EVENT_NOT_FOUND');
  }
  await on('2026-11-03', () => clear(oldCheque.id));
  await on('2026-11-04', () => reverse(covered.id));
  await on('2026-11-05', () => post(`/api/inventory/supplier-balances/${w.s2}/opening`, { side: 'WE_OWE', amount: '650', as_of_date: '2026-08-01', expected_version: 1, reason: 'Ghalat likha' }));
  expect((await run()).sort()).toEqual(['SUPPLIER_OPENING SAVED POSTED', 'SUPPLIER_PART COUNTED POSTED', 'SUPPLIER_PART REVERSED POSTED']);
  expect(flat(await lines((await partsOf(oldCheque.id))[0]!))).toEqual([['P6', '2010', 700], ['P6', '1110', -700]]);
  expect(flat(await lines((await partsOf(covered.id))[0]!))).toEqual([['P8', '1020', 500], ['P8', '2010', -500]]);
  expect([await balance('2010', undefined, w.s1), await balance('2010', undefined, w.s2)]).toEqual([-9300, -650]);
});

it('the money account: a wallet without a link, with one, the link changed before the reversal; money back; a bounced cheque', async () => {
  const mixed = await on('2026-11-06', () => k.pay('1000', [{ method: 'BANK', account_id: w.wallet, reference: 'W1', amount: '400' }, cash('COUNTER', '100'), cheque('500')]));
  await run();
  const [wallet, counter, waiting] = await partsOf(mixed.id);
  expect((await lines(wallet!)).map(l => [l.rule, l.code, l.amount, l.remark])).toEqual([['P4', '2010', 400, null], ['P4', '1920', -400, `${mixed.number}, Supplier One, W1`]]);
  await h.ok('Owner', 'PUT', `/api/accounts/links/methods/${w.wallet}`, { account_id: await k.accountId('1120') });
  const linked = await on('2026-11-07', () => k.pay('50', [{ method: 'BANK', account_id: w.wallet, reference: 'W2', amount: '50' }]));
  await run();
  expect(flat(await lines((await partsOf(linked.id))[0]!))).toEqual([['P4', '2010', 50], ['P4', '1120', -50]]);
  await on('2026-11-08', () => clear(mixed.id));
  await on('2026-11-09', () => reverse(mixed.id));
  // The cheque is given back before its own entry exists: first things first.
  expect(await k.postOne('SUPPLIER_PART', waiting!, 'REVERSED')).toBe('COUNTED_FIRST');
  await run();
  expect(flat(await lines(wallet!, 'REVERSED'))).toEqual([['P8', '1920', 400], ['P8', '2010', -400]]);
  expect(flat(await lines(counter!, 'REVERSED'))).toEqual([['P8', '1910', 100], ['P8', '2010', -100]]);
  expect(flat(await lines(waiting!, 'REVERSED'))).toEqual([['P8', '1110', 500], ['P8', '2010', -500]]);
  const back = await on('2026-11-10', () => k.pay('80', [cash('OFFICE', '80')], 'Owner', 'FROM_SUPPLIER'));
  const bounced = await on('2026-11-10', () => k.pay('60', [cheque('60', 'X')]));
  await on('2026-11-11', () => clear(bounced.id, 'BOUNCED'));
  expect(await run()).toEqual(['SUPPLIER_PART COUNTED POSTED']);
  expect(flat(await lines((await partsOf(back.id))[0]!))).toEqual([['P5', '1020', 80], ['P5', '2010', -80]]);
  expect(await lines((await partsOf(bounced.id))[0]!)).toEqual([]);
  expect(await balance('2010', undefined, w.s1)).toBe(-9300 + 50 - 80);
}, 60_000);

it('wastage without a rate: no entry but a named skip, shown in the checks and in the preview of the month', async () => {
  const herb = await post('/api/inventory/items', { item_name: 'Herb', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  await on('2026-11-11', () => h.admin.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'OPENING', 5)`, [randomUUID(), herb.id, w.store]));
  const entry = await on('2026-11-12', () => k.waste('1', herb.id));
  expect(await run()).toEqual(['WASTAGE APPROVED NOTHING_TO_POST']);
  expect((await rows('SELECT reason FROM acc_source_skip WHERE source_id = $1', [entry.id]))[0]!.reason).toMatch(/^No rate: WST-\d{6}: Herb$/);
  const checks = await k.get('/api/accounts/checks?month=2026-11');
  expect(checks.unrated_wastage).toEqual([{ number: expect.stringMatching(/^WST-/), date: '2026-11-12', items: [{ name: 'Herb', quantity: '1.000000', unit: 'KG' }], partly: false }]);
  expect(checks).toMatchObject({ differences: 0, pending_events: [] });
  const csv = (await h.ok('Owner', 'GET', '/api/accounts/checks/export.csv?month=2026-11')).body;
  expect(csv).toMatch(/Wastage without a rate,Number,Items,Written\r\n2026-11-12,WST-\d+,Herb 1 KG,No\r\n$/);
  const preview = await k.get(`/api/accounts/months/${await k.monthId('2026-11-01')}/close-preview`);
  expect(preview.unvalued).toEqual([{ item_id: herb.id, item_name: 'Herb', location_id: w.store, location_name: 'Main Store', quantity: '4.000000', unit: 'KG', reason: 'NO_RATE' }]);
  // A stored close holds no unit: it is read from the item; an item that is not of the branch has none.
  const unknown = randomUUID();
  const month = await k.monthId('2026-11-01');
  const { unit: _unit, ...stored } = preview.unvalued[0];
  void _unit;
  await k.asOwner(async q => {
    await q(`UPDATE acc_month SET status = 'LOCKED', changed_by = $2, changed_at = now() WHERE id = $1`, [month, h.users.Owner!.id]);
    await q(`INSERT INTO acc_month_close (id, branch_id, month_id, close_no, known_at, opening_stock, purchases, returned, returned_lost, wasted, adjusted, count_difference, closing_stock, food_used, uncounted, unvalued, closed_by)
      SELECT gen_random_uuid(), branch_id, id, 1, now(), 0, 0, 0, 0, 0, 0, 0, 0, 0, '[]', $2::jsonb, $3 FROM acc_month WHERE id = $1`, [month, JSON.stringify([stored, { ...stored, item_id: unknown }]), h.users.Owner!.id]);
  });
  expect((await k.monthOf('2026-11-01')).close.unvalued).toEqual([{ ...stored, unit: 'KG' }, { ...stored, item_id: unknown, unit: null }]);
  await k.asOwner(async q => {
    await q('DELETE FROM acc_month_close WHERE month_id = $1', [month]);
    await q(`UPDATE acc_month SET status = 'OPEN', changed_by = NULL, changed_at = NULL WHERE id = $1`, [month]);
  });
});

it('wastage with a rate for some items only: the priced ones are posted, the others named, and S-9 agrees', async () => {
  const herb = (await rows(`SELECT id FROM item_master WHERE item_name = 'Herb'`))[0]!.id;
  const entry = await on('2026-11-12', () => k.waste('1'));
  // As a dish of two items, one of them without a rate.
  await k.asOwner(async q => {
    await q(`INSERT INTO wastage_line SELECT (jsonb_populate_record(l, jsonb_build_object('id', gen_random_uuid(), 'line_no', 2, 'item_id', $2::uuid, 'stock_movement_id', gen_random_uuid(), 'rate', NULL, 'rate_source', NULL, 'cost', NULL))).* FROM wastage_line l WHERE l.wastage_id = $1`, [entry.id, herb]);
    await q('UPDATE wastage_entry SET total_cost = NULL, unpriced_lines = 1 WHERE id = $1', [entry.id]);
  });
  expect(await run()).toEqual(['WASTAGE APPROVED POSTED']);
  expect(flat(await lines(entry.id))).toEqual([['P10', '5020', 100], ['P10', '1310', -100]]);
  expect((await rows('SELECT narration FROM acc_entry WHERE source_id = $1', [entry.id]))[0]!.narration).toMatch(/^Zaya maal, WST-\d+, baghair rate: Herb$/);
  const checks = await k.get('/api/accounts/checks?month=2026-11');
  expect(checks.unrated_wastage).toMatchObject([{ items: [{ name: 'Herb' }], partly: false }, { items: [{ name: 'Herb', quantity: '1.000000', unit: 'KG' }], partly: true }]);
  expect(checks.stock.find((x: Json) => x.date === '2026-11-12').wasted).toEqual({ ledger: '100.00', source: '100.00', difference: '0.00' });
});

it('the tax setting goes by the time of the bill, not of the posting; by SQL Owner only, not twice the same, never dated or changed', async () => {
  const set = (value: boolean, who = 'Owner') => rt('INSERT INTO acc_purchase_tax_setting (id, branch_id, claimed_back, created_by) VALUES ($1, $2, $3, $4)', [randomUUID(), B, value, h.users[who]!.id]);
  await expect(set(false, 'Manager')).rejects.toThrow(/ACC_OWNER_ONLY/);
  await expect(set(true)).rejects.toThrow(/PURCHASE_TAX_UNCHANGED/);
  await expect(rt('INSERT INTO acc_purchase_tax_setting (id, branch_id, claimed_back, created_by, created_at) VALUES (gen_random_uuid(), $1, false, $2, now())', [B, h.users.Owner!.id])).rejects.toThrow(/permission denied/);
  const yes = await on('2026-11-13', () => k.bill('2026-11-13', '1', '100', { tax_amount: '10' }));
  await on('2026-11-14', () => k.setTax(false));
  const no = await on('2026-11-15', () => k.bill('2026-11-13', '1', '100', { tax_amount: '10' }));
  await on('2026-11-16', () => k.setTax(true));
  await run();
  expect([(await lines(yes.bill.id))[1]!.code, (await lines(no.bill.id))[1]!.code]).toEqual(['1320', '6100']);
  await expect(h.admin.query('UPDATE acc_purchase_tax_setting SET claimed_back = true')).rejects.toThrow(/insert-only/);
});

it('the cut-off defect of 10.2: goods and bill of one receipt, and of one return, are in the opening together or neither', async () => {
  const yesterday = (await rows(`SELECT to_char(acc_today() - 1, 'YYYY-MM-DD') AS d, to_char(acc_today(), 'YYYY-MM-DD') AS t`))[0]!;
  const receipt = await k.bill(yesterday.d, '10', '100');
  const back = await k.giveBack(receipt, '2');
  await k.asOwner(q => q('UPDATE purchase_return SET return_date = $2 WHERE id = $1', [back.id, yesterday.d]));
  const middle = async (sql: string, id: string) => (await rows(sql, [id]))[0]!.t as string;
  const inBill = await middle(`SELECT (m.created_at + (b.created_at - m.created_at) / 2)::text AS t FROM purchase_bill b JOIN goods_receipt_line l ON l.goods_receipt_id = b.goods_receipt_id
    JOIN stock_movement m ON m.id = l.stock_movement_id WHERE b.id = $1`, receipt.bill.id);
  const inReturn = await middle(`SELECT (m.created_at + (r.created_at - m.created_at) / 2)::text AS t FROM purchase_return r JOIN purchase_return_line l ON l.purchase_return_id = r.id
    JOIN stock_movement m ON m.id = l.stock_movement_id WHERE r.id = $1`, back.id);
  // The stock at the start of today with this cut-off, less that without the receipt; and which event is left to post.
  const at = async (known: string) => (await rows(`SELECT (SELECT sum(quantity)::float FROM inventory_accounts_stock_read($1, $6::date, $2::timestamptz) WHERE item_id = $3)
      - (SELECT sum(quantity)::float FROM inventory_accounts_stock_read($1, $6::date, $7::timestamptz - interval '1 minute') WHERE item_id = $3) AS goods,
    (SELECT count(*)::int FROM inventory_accounts_events_read($1, $6::date, $2::timestamptz) WHERE source_id = $4) AS bill_left,
    (SELECT count(*)::int FROM inventory_accounts_events_read($1, $6::date, $2::timestamptz) WHERE source_id = $5) AS return_left`, [B, known, w.item, receipt.bill.id, back.id, yesterday.t, inBill]))[0];
  expect(await at(inBill)).toEqual({ goods: 0, bill_left: 1, return_left: 1 });
  expect([{ goods: 8, bill_left: 0, return_left: 0 }, { goods: 10, bill_left: 0, return_left: 1 }]).toContainEqual(await at(inReturn));
  expect(await at('infinity')).toEqual({ goods: 8, bill_left: 0, return_left: 0 });
});

it('the runtime role: no figures, lines, close rows or automatic entries by hand; TEMP tables stand in for nothing; another branch', async () => {
  const no = (sql: string) => expect(h.runtime.query(sql)).rejects.toThrow(/permission denied/);
  await no(`SELECT * FROM inventory_accounts_event_read('${B}', 'PURCHASE_BILL', gen_random_uuid(), 'SAVED')`);
  await no(`SELECT * FROM acc_event_lines('${B}', 'PURCHASE_BILL', gen_random_uuid(), 'SAVED')`);
  await no('INSERT INTO acc_month_close (id) VALUES (gen_random_uuid())');
  await no('DELETE FROM acc_month_close');
  await no(`INSERT INTO acc_source_skip (branch_id) VALUES ('x')`);
  await no(`INSERT INTO acc_entry (id, source_kind) VALUES (gen_random_uuid(), 'WASTAGE')`);
  const bill = await k.bill('2026-12-01', '1', '100', { tax_amount: '10' });
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query(`CREATE TEMP TABLE acc_purchase_tax_setting AS SELECT '${B}'::text AS branch_id, false AS claimed_back, '-infinity'::timestamptz AS created_at`);
    await client.query(`CREATE TEMP TABLE purchase_bill AS SELECT id, branch_id, supplier_id, bill_number, 999999::numeric AS bill_total, 0::numeric AS tax_amount, receipt_date, created_at FROM ${h.schema}.purchase_bill`);
    const answer = await k.settled(async () => (await client.query(`SELECT acc_post_event('${B}', 'PURCHASE_BILL', $1, 'SAVED') AS a`, [bill.bill.id])).rows[0].a, x => x === 'NOT_SETTLED');
    expect(answer).toBe('POSTED');
    await client.query('COMMIT');
  } finally { client.release(true); }
  expect(flat(await lines(bill.bill.id))).toEqual([['P1', '1310', 100], ['P1', '1320', 10], ['P1', '2010', -110]]);
  expect(await k.postOne('PURCHASE_BILL', bill.bill.id, 'SAVED', 'branch-other')).toBe('NO_OPENING');
  expect(await k.postOne('PURCHASE_BILL', randomUUID(), 'SAVED')).toBe('EVENT_NOT_FOUND');
  expect(await k.postOne('PURCHASE_BILL', bill.bill.id, 'SAVED_2')).toBe('EVENT_NOT_FOUND');
});

it('the worker: a failing event is logged by its id and code and the next ones are posted; stopped in the middle nothing is half; two at once post once', async () => {
  const [bad, good] = [await k.bill('2026-12-02', '1', '100'), await k.bill('2026-12-02', '2', '100')];
  const plant = (work: string) => h.admin.query(`CREATE FUNCTION test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${work}; RETURN NEW; END $$; GRANT EXECUTE ON FUNCTION test_fault() TO PUBLIC;
    CREATE TRIGGER test_fault AFTER INSERT ON acc_entry FOR EACH ROW WHEN (NEW.source_id = '${bad.bill.id}') EXECUTE FUNCTION test_fault()`);
  const unplant = () => h.admin.query('DROP TRIGGER test_fault ON acc_entry; DROP FUNCTION test_fault()');
  await plant(`RAISE EXCEPTION 'secret figure 4711'`);
  const log = { error: vi.fn<(details: Record<string, unknown>, message: string) => void>() };
  const worker = new CounterPostingWorker(new CounterPosting(k.repository, log), 200);
  worker.start();
  await vi.waitFor(async () => expect(await lines(good.bill.id)).toHaveLength(2), { timeout: 20_000 });
  await worker.stop();
  expect(await lines(bad.bill.id)).toEqual([]);
  expect(log.error).toHaveBeenCalledWith({ branchId: B, kind: 'PURCHASE_BILL', sourceId: bad.bill.id, step: 'SAVED', errorCode: 'P0001' }, 'ACCOUNTS_EVENT_NOT_POSTED');
  await unplant();

  // A connection that is cut in the middle of the entry: nothing of it is there, the process lives.
  await plant('PERFORM pg_sleep(20)');
  const dying = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${h.schema} -c role=${h.role}`, max: 1 });
  const event = (await k.repository.pendingEvents(B))[0]!;
  const broken = k.settled(() => new PgAccountsRepository(dying).postEvent(B, event, 5000, () => false).then(x => x as string, () => 'broken'), x => x === 'NOT_SETTLED');
  const sleeping = `FROM pg_stat_activity WHERE wait_event = 'PgSleep' AND query LIKE '%acc_post_event%' AND pid <> pg_backend_pid() AND datname = current_database()`;
  await vi.waitFor(async () => expect(await h.count(`SELECT count(*) AS n ${sleeping}`)).toBe(1), { timeout: 10_000 });
  expect(await k.post('/api/accounts/posting/run', {}, 200)).toMatchObject({ busy: true, posted_events: 0 });
  await h.admin.query(`SELECT pg_terminate_backend(pid) ${sleeping}`);
  expect(await broken).toBe('broken');
  await dying.end();
  await unplant();
  expect(await lines(bad.bill.id)).toEqual([]);

  const answers = await Promise.all(Array.from({ length: 10 }, () => k.postOne('PURCHASE_BILL', bad.bill.id, 'SAVED')));
  expect(answers.filter(x => x === 'POSTED')).toHaveLength(1);
  expect(await h.count('SELECT count(*) AS n FROM acc_entry WHERE source_id = $1', [bad.bill.id])).toBe(1);
}, 60_000);

it('a lock while a record is being saved: TRY_AGAIN after three seconds, nothing locked; two closers: one', async () => {
  await run();
  const id = await k.monthId('2026-11-01');
  const lock = () => k.tried('Owner', 'POST', `/api/accounts/months/${id}/lock`, { accept_uncounted: [w.store] });
  const open = await h.admin.connect();
  try {
    await open.query('BEGIN');
    await open.query('SELECT pg_current_xact_id()');
    const from = performance.now();
    expect(await lock()).toMatchObject({ status: 409, error: 'TRY_AGAIN' });
    expect(performance.now() - from).toBeGreaterThan(2900);
    expect((await k.monthOf('2026-11-01')).status).toBe('OPEN');
    // Saved meanwhile: the same request goes on by itself.
    const waiting = lock();
    await new Promise(done => setTimeout(done, 500));
    await open.query('ROLLBACK');
    expect([200, 409]).toContain((await waiting).status);
  } finally { open.release(); }
  if ((await k.monthOf('2026-11-01')).status === 'OPEN') await k.close('2026-11-01', 'Owner', [w.store]);
  await post(`/api/accounts/months/${id}/reopen`, { reason: 'x' }, 200);
  const before = await h.count('SELECT count(*) AS n FROM acc_month_close');
  const both = await Promise.all([k.close('2026-11-01', 'Owner', [w.store]), k.close('2026-11-01', 'Owner', [w.store]), run()]);
  expect(both.slice(0, 2).map(x => (x as Json).error ?? 'locked').sort()).toEqual(['MONTH_STATE_CHANGED', 'locked']);
  expect(await h.count('SELECT count(*) AS n FROM acc_month_close')).toBe(before + 1);
  await expect(h.admin.query('DELETE FROM acc_month_close')).rejects.toThrow(/insert-only/);
}, 60_000);

it('in the database: only an Owner locks with a place not counted; a paper written and posted since the lock began is not guessed at', async () => {
  const id = await k.monthId('2026-11-01');
  if ((await k.monthOf('2026-11-01')).status === 'LOCKED') await post(`/api/accounts/months/${id}/reopen`, { reason: 'x' }, 200);
  await run();
  const closeAs = 'SELECT acc_writers_settled() AS settled, acc_close_month($1, $2, $3, $4::uuid[]) AS a';
  const accepted = [w.store, w.store2];
  for (const who of ['Closer', 'Manager']) {
    const message = await k.settled(() => rt(closeAs, [B, id, h.users[who]!.id, accepted]).then(x => x[0]!.a as string, (error: Error) => error.message), x => x === 'NOT_SETTLED');
    expect(message).toMatch(/^ACC_OWNER_ONLY/);
  }
  let seen = false;
  for (let n = 0; n < 60 && !seen; n += 1) {
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT now()');
      await k.bill('2026-11-20', '1', '100');
      await run();
      const { settled, a } = (await client.query(closeAs, [B, id, h.users.Owner!.id, accepted])).rows[0];
      expect(a).toBe('NOT_SETTLED');
      seen = settled; // false: another database of the server was writing, which gives the same answer
    } finally { await client.query('ROLLBACK'); client.release(); }
  }
  expect(seen).toBe(true);
  expect((await k.monthOf('2026-11-01')).status).toBe('OPEN');
  await k.close('2026-11-01', 'Owner', accepted);
}, 60_000);

it('bills written while the month is locked again and again: every one lands on one side, ledger stock = closing stock', async () => {
  const id = await k.monthId('2026-11-01');
  let stop = false;
  const writer = (async () => {
    while (!stop) {
      await k.bill('2026-11-21', '1', '100');
      await run().catch(() => undefined);
      await new Promise(done => setTimeout(done, 60));
    }
  })();
  const lockedOnce = async () => {
    for (;;) {
      const answer = await k.close('2026-11-01', 'Owner', [w.store]);
      if (answer.status === 200) return;
      expect(answer.error).toBe('MONTH_HAS_UNPOSTED');
      await run();
    }
  };
  for (let n = 0; n < 15; n += 1) {
    await post(`/api/accounts/months/${id}/reopen`, { reason: 'x' }, 200);
    await lockedOnce();
  }
  stop = true;
  await writer;
  await run();
  await post(`/api/accounts/months/${id}/reopen`, { reason: 'x' }, 200);
  await lockedOnce();
  expect(await balance('1310', '2026-11-30')).toBe(Number((await k.monthOf('2026-11-01')).close.figures.closing_stock));
  expect((await rows('SELECT sum(debit - credit)::float AS d FROM acc_ledger_line'))[0]!.d).toBe(0);
  expect((await k.get('/api/accounts/checks?month=2026-11'))).toMatchObject({ differences: 0, closing_stock: { difference: '0.00' } });
}, 240_000);
