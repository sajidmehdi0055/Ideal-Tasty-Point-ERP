import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAccountsRepository } from '../../src/accounts/persistence/pg-accounts-repository.js';
import { accountsDays } from './helpers/accounts-days.js';
import { createHarness } from './helpers/pos2-harness.js';
import { pos3 } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity slice 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 11 point 11): a day of 400 bills under 300 ms, a
 * first run over a month of 31 such days under 10 s, the checks of that month under 2 s. The records are inserted by the schema owner
 * past the guards (12,400 bills through the API would take many minutes) and must still agree with the day reports.
 */
const h = createHarness('mahir103speed');
const days: string[] = [];
const a = accountsDays(h, pos3(h), index => days[index]!);
const START = '2026-07-01';
const B = 'branch-main';

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Cashier', 'CASHIER');
  await a.post('Owner', '/api/accounts/setup', { start_date: START });
  const cashier = h.users.Cashier!.id;
  await a.asOwner(async q => {
    await q(`INSERT INTO pos_counter (id, branch_id, name, sort_order) SELECT gen_random_uuid(), 'branch-main', 'C' || i, i FROM generate_series(1, 2) i`);
    await q(`DELETE FROM pos_payment_method WHERE branch_id = 'branch-main'`);
    await q(`INSERT INTO pos_payment_method (id, branch_id, name, kind, sort_order, tax_group) SELECT gen_random_uuid(), 'branch-main', k, k, n, CASE WHEN k IN ('CASH', 'CREDIT') THEN 'CASH' ELSE 'DIGITAL' END FROM unnest(ARRAY['CASH', 'CARD', 'ONLINE', 'CREDIT']) WITH ORDINALITY t(k, n)`);
    await q(`INSERT INTO pos_customer (id, branch_id, name, phone, credit_allowed, credit_limit, created_by)
      SELECT gen_random_uuid(), 'branch-main', 'Customer ' || i, '0300' || lpad(i::text, 7, '0'), true, 1000000, $1 FROM generate_series(1, 600) i`, [cashier]);
    await q(`INSERT INTO pos_business_day (id, branch_id, business_date, status, opened_by, opened_at, closed_by, closed_at)
      SELECT gen_random_uuid(), 'branch-main', d::date, 'CLOSED', $1, (d + interval '9 hours') AT TIME ZONE 'Asia/Karachi', $1, (d + interval '24 hours') AT TIME ZONE 'Asia/Karachi'
      FROM generate_series('2026-06-30'::timestamp, '2026-07-31', '1 day') d`, [cashier]);
    await q(`INSERT INTO pos_shift (id, branch_id, business_day_id, pos_counter_id, cashier_id, status, opening_float, opened_at, expected_cash, counted_cash, cash_difference, closed_by, closed_at)
      SELECT gen_random_uuid(), 'branch-main', d.id, k.id, $1, 'CLOSED', 5000, d.opened_at + interval '1 minute', 5000, 5000, 0, $1, d.closed_at - interval '1 minute' FROM pos_business_day d, pos_counter k`, [cashier]);
    await q(`CREATE TEMP TABLE made ON COMMIT DROP AS SELECT gen_random_uuid() AS oid, gen_random_uuid() AS bid, gen_random_uuid() AS pid, row_number() OVER (ORDER BY s.opened_at, s.id, i) AS n, s.id AS sid,
        s.business_day_id AS did, s.pos_counter_id AS kid, s.opened_at + i * interval '3 minutes' AS at, i, (300 + i)::numeric AS amt FROM pos_shift s, generate_series(1, 200) i`);
    await q(`INSERT INTO pos_order (id, branch_id, order_number, business_day_id, token_no, order_type, pos_counter_id, taken_by, items_total, kitchen_status, last_batch_no, created_at, updated_at, paid_at, done_by, done_at, ready_at)
      SELECT oid, 'branch-main', n, did, (n % 400) + 1, 'TAKEAWAY', kid, $1, amt, 'DONE', 1, at, at, at, $1, at, at FROM made`, [cashier]);
    await q(`INSERT INTO pos_bill (id, branch_id, bill_number, order_id, business_day_id, shift_id, pos_counter_id, paid_by, subtotal, tax_amount, total, paid_at)
      SELECT bid, 'branch-main', n, oid, did, sid, kid, $1, amt, 0, amt, at FROM made`, [cashier]);
    await q(`INSERT INTO pos_payment (id, branch_id, bill_id, part_no, shift_id, method_id, method_kind, method_name, amount, tendered, change_due, customer_id, received_by, created_at)
      SELECT m.pid, 'branch-main', m.bid, 1, m.sid, p.id, p.kind, p.name, m.amt, CASE WHEN p.kind = 'CASH' THEN m.amt END, CASE WHEN p.kind = 'CASH' THEN 0 END, CASE WHEN p.kind = 'CREDIT' THEN c.id END, $1, m.at
      FROM made m JOIN pos_payment_method p ON p.kind = (ARRAY['CASH', 'CASH', 'CASH', 'CASH', 'CASH', 'CASH', 'CARD', 'ONLINE', 'ONLINE', 'CREDIT'])[m.i % 10 + 1]
      JOIN (SELECT id, row_number() OVER (ORDER BY phone) - 1 AS no FROM pos_customer) c ON c.no = m.n % 600`, [cashier]);
    await q(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, payment_id, created_by, created_at)
      SELECT gen_random_uuid(), 'branch-main', shift_id, 'SALE', amount, id, received_by, created_at FROM pos_payment WHERE method_kind = 'CASH'`);
    await q(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, reason, request_key, request_hash, created_by, created_at)
      SELECT gen_random_uuid(), 'branch-main', s.id, 'CASH_OUT', -50, 'Chai ' || i, replace(gen_random_uuid()::text, '-', ''), repeat('a', 64), $1, s.opened_at + i * interval '5 minutes' FROM pos_shift s, generate_series(1, 15) i`, [cashier]);
    await q(`UPDATE pos_shift s SET expected_cash = 5000 + x.n, counted_cash = 5000 + x.n FROM (SELECT shift_id, sum(amount) AS n FROM pos_cash_entry GROUP BY shift_id) x WHERE x.shift_id = s.id`);
    await q(`INSERT INTO pos_customer_ledger (id, branch_id, customer_id, entry_no, kind, amount, balance_after, payment_id, created_by, created_at)
      SELECT gen_random_uuid(), 'branch-main', customer_id, row_number() OVER w, 'CHARGE', amount, sum(amount) OVER w, id, received_by, created_at FROM pos_payment WHERE method_kind = 'CREDIT'
      WINDOW w AS (PARTITION BY customer_id ORDER BY created_at, id)`);
  });
  days.push(...(await a.rows('SELECT id FROM pos_business_day ORDER BY business_date')).map(x => x.id as string));
  await h.admin.query('ANALYZE');
  await a.saveOpening();
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('speed (11 point 11)', () => {
  it('a first run over 31 days of 400 bills, and the checks of that month', async () => {
    const repository = new PgAccountsRepository(h.runtime);
    // The first day alone: one that meets a cold cache; then the run with the other thirty.
    let started = performance.now();
    let took = 0;
    for (let answer = ''; answer !== 'POSTED';) {
      started = performance.now();
      answer = await repository.postDay(B, days[1]!, 0, () => false);
      took = performance.now() - started;
    }
    expect(took).toBeLessThan(300);
    started = performance.now();
    expect(await a.run()).toMatchObject({ posted: 30, pending: [] });
    const run = performance.now() - started;
    expect(run).toBeLessThan(10_000);
    await a.checks(START);
    started = performance.now();
    const checks = await a.checks(START);
    const read = performance.now() - started;
    expect(checks.days).toHaveLength(31);
    expect(checks).toMatchObject({ differences: 0, all_equal: true });
    expect(read).toBeLessThan(2000);
    const list = performance.now();
    expect((await a.get('Owner', '/api/accounts/to-sort')).lines).toHaveLength(100);
    console.log(`10.3 speed: one day ${took.toFixed(0)} ms, 30 days ${run.toFixed(0)} ms, checks ${read.toFixed(0)} ms, to sort ${(performance.now() - list).toFixed(0)} ms`);
  }, 60_000);
});
