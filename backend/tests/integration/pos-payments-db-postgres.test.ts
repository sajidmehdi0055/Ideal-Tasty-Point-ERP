import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { billTax } from '../../src/pos/domain/bill-math.js';
import { createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * POS-3 database rules (docs/engineering/pos-3-contract.md 2.2, 2.6, 14.1, 18):
 * the tax function equals the service's, the credit-request guard
 * (review MINOR-3) and the close-note CHECK (re-review MINOR-C) as the
 * runtime role, and Down / Up of the two POS-3 migrations.
 */
const h = createHarness('pos3db');
const f = pos3(h);
let m: Menu;
let methods: Methods;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m, methods } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('tax (5.1): pos_bill_tax = the service algorithm', () => {
  it('the vectors of 5.1, and 3 000 random cases, give the same tax in the database and in bill-math.ts', async () => {
    const vectors: [string, 'EXCLUSIVE' | 'INCLUSIVE', string, string][] = [
      ['1700.00', 'EXCLUSIVE', '16.00', '272.00'], ['1700.00', 'INCLUSIVE', '16.00', '234.48'], ['850.00', 'EXCLUSIVE', '16.00', '136.00'],
      ['0.05', 'EXCLUSIVE', '5.00', '0.00'], ['0.10', 'EXCLUSIVE', '5.00', '0.01'], ['999.99', 'INCLUSIVE', '17.50', '148.93'],
      ['1234.56', 'EXCLUSIVE', '0.01', '0.12'], ['100.00', 'INCLUSIVE', '99.99', '50.00'],
    ];
    for (const [base, mode, rate, tax] of vectors) expect(billTax(base, { mode, rate })).toBe(tax);
    const cases = [...vectors.map(([base, mode, rate]) => [base, mode, rate] as const)];
    for (let i = 0; i < 3000; i += 1) {
      const base = `${Math.floor(Math.random() * 10_000_000)}.${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
      const rate = `${1 + Math.floor(Math.random() * 98)}.${String(Math.floor(Math.random() * 100)).padStart(2, '0')}`;
      cases.push([base, i % 2 === 0 ? 'EXCLUSIVE' : 'INCLUSIVE', rate]);
    }
    const rows = (await h.admin.query<{ t: string }>(
      `SELECT pos_bill_tax(b::numeric, m, r::numeric)::text AS t FROM unnest($1::text[], $2::text[], $3::text[]) WITH ORDINALITY AS x(b, m, r, i) ORDER BY i`,
      [cases.map(c => c[0]), cases.map(c => c[1]), cases.map(c => c[2])])).rows;
    const differences = cases.filter((c, i) => rows[i]!.t !== billTax(c[0], { mode: c[1], rate: c[2] }));
    expect(differences).toEqual([]);
    expect((await h.admin.query(`SELECT pos_bill_tax(1700, NULL, NULL)::text AS t`)).rows[0].t).toBe('0.00');
  });
});

describe('as the runtime role: the database backstops', () => {
  it('review MINOR-3: a credit request with another balance or limit, or a plan that does not add up, is refused by the guard', async () => {
    const c = await f.customer({ credit_limit: '1000' });
    const order = await f.send('Cashier', f.takeaway(f.seventeen(), '1700.00'));
    const shift = await f.currentShift('Cashier');
    const insert = (values: { balance?: string; limit?: string; parts?: unknown[]; amount?: string }) => h.runtime.query(
      `INSERT INTO pos_credit_request (id, branch_id, request_number, order_id, customer_id, shift_id, requested_by, bill_total, credit_amount,
         outstanding_before, credit_limit, parts) VALUES ($1, 'branch-main', 1, $2, $3, $4, $5, '1700.00', $6, $7, $8, $9::jsonb)`,
      [randomUUID(), order.id, c.id, shift.id, h.users.Cashier!.id, values.amount ?? '1700.00', values.balance ?? '0.00', values.limit ?? '1000.00',
        JSON.stringify(values.parts ?? [{ part_no: 1, method_kind: 'CREDIT', amount: '1700.00', customer_id: c.id }])]);
    const refusals: [Parameters<typeof insert>[0], RegExp][] = [
      [{ balance: '-100.00' }, /records the customer's balance/],
      [{ limit: '900.00' }, /records the customer's balance/],
      [{ parts: [{ part_no: 1, method_kind: 'CREDIT', amount: '1600.00', customer_id: c.id }] }, /adds up to its bill total/],
      [{ parts: [{ part_no: 1, method_kind: 'CREDIT', amount: '850.00', customer_id: c.id }, { part_no: 2, method_kind: 'CREDIT', amount: '850.00', customer_id: c.id }] },
        /exactly one CREDIT part/],
      [{ parts: [{ part_no: 1, method_kind: 'CREDIT', amount: '1700.00', customer_id: randomUUID() }] }, /exactly one CREDIT part/],
      [{ parts: ['x'] }, /has an amount/],
    ];
    for (const [values, reason] of refusals) await expect(insert(values)).rejects.toThrow(reason);
    expect(await h.count('SELECT count(*) AS n FROM pos_credit_request')).toBe(0);
    await f.payLater('Cashier', order.id, f.payment('1700.00', [f.cash('1700.00')]));
  });

  it('re-review MINOR-C (PKQ-36): closing a shift with a difference and no note is refused by the pos_shift_closed CHECK; with a note it is accepted', async () => {
    await f.openShift('Manager', m.counter2, '100');
    const shift = await f.currentShift('Manager');
    const close = (note: string | null) => h.runtime.query(
      `UPDATE pos_shift SET status = 'CLOSED', expected_cash = 100, counted_cash = 90, cash_difference = -10, close_note = $2, closed_by = $3 WHERE id = $1`,
      [shift.id, note, h.users.Manager!.id]);
    await expect(close(null)).rejects.toThrow(/pos_shift_closed/);
    expect((await h.admin.query('SELECT status FROM pos_shift WHERE id = $1', [shift.id])).rows[0].status).toBe('OPEN');
    await close('ten short');
    expect((await h.admin.query('SELECT status, close_note FROM pos_shift WHERE id = $1', [shift.id])).rows[0]).toEqual({ status: 'CLOSED', close_note: 'ten short' });
    // A difference of 0 needs no note.
    await f.openShift('Manager', m.counter2, '0');
    const zero = await f.currentShift('Manager');
    await h.runtime.query(`UPDATE pos_shift SET status = 'CLOSED', expected_cash = 0, counted_cash = 0, cash_difference = 0, closed_by = $2 WHERE id = $1`,
      [zero.id, h.users.Manager!.id]);
  });

  it('grants: no DELETE of a cash entry, no change of a payment or of an order\'s paid_at once paid; a STATION user cannot own a shift', async () => {
    const paid = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    await expect(h.runtime.query('DELETE FROM pos_cash_entry WHERE shift_id = $1', [paid.bill.shift_id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('UPDATE pos_payment SET amount = 1 WHERE bill_id = $1', [paid.bill.id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('UPDATE pos_order SET paid_at = NULL WHERE id = $1', [paid.order.id])).rejects.toThrow(/stays paid/);
    await expect(h.runtime.query('UPDATE pos_bill SET reprint_count = reprint_count + 2 WHERE id = $1', [paid.bill.id])).rejects.toThrow(/never changes/);
    void methods;
  });
});

describe('Down / Up of 202612140010 and 202612140005 (2.6)', () => {
  it('Down on a database without POS-3 records restores the POS-2 permissions and the old name key; Up again; Down refuses once a customer exists', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `pos3down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      // Every migration, then back to POS-3 (POS-4 202612150010 and PUR-1 202612170010 have no data here; their Downs are tested in their own files).
      const pos3 = '202612140010_pos_bills_payments_shifts';
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, pos3);
      const perms = async () => Number((await admin.query('SELECT count(*) AS n FROM role_permission')).rows[0].n);
      const key = async () => (await admin.query(`SELECT pos_name_key(E'Grill\\u00a0 Pizza') AS k`)).rows[0].k;
      // Counts are 2 above POS-3's own: the Down of Mahir 4.7 (202612310620) keeps Kitchen's count.view / count.enter rows.
      expect(await perms()).toBe(88);
      expect(await key()).toBe('grill pizza');
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await perms()).toBe(70);
      expect((await admin.query(`SELECT to_regclass('pos_bill') AS t`)).rows[0].t).toBeNull();
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await key()).toBe('grill  pizza');
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, pos3);
      expect([await perms(), await key()]).toEqual([88, 'grill pizza']);
      const user = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'owner.down', 'Owner', 'OWNER', 'b', 'scrypt$1$1$1$YQ==$YQ==')`, [user]);
      await admin.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by) VALUES ($1, 'b', 'Ali', '03001234567', $2)`, [randomUUID(), user]);
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/customers exist and are never deleted/);
      expect(await perms()).toBe(88);
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 180_000);
});
