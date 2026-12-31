import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.9, migration 202612310150 (docs/engineering/mahir-1.9-pay-in-bank-contract.md 5 "Proof"), on a
 * disposable per-run schema: POS-3 / POS-5 money made before (cash, card, online and credit payments, a card
 * collection, a card part refunded in cash); 1.9 stepped back (no bank: every CHECK and the column list restored,
 * BANK refused) and applied again over them (a re-run is a no-op, the shipped grants applied again); the new CHECKs
 * (account number rules, last 4, a BANK part never carries tendered / customer, refund payouts); Down refuses (and
 * changes nothing) once a bank exists.
 */
const h = createHarness('mahir19up');
const f = pos3(h);
let m: Menu;
const MIGRATION = '202612310150_pos_bank_methods';
const url = () => process.env.TEST_DATABASE_URL!;
const CHECKS: [string, string][] = [
  ['pos_payment_method', 'pos_payment_method_kind_check'], ['pos_payment_method', 'pos_payment_method_reference'],
  ['pos_payment_method', 'pos_payment_method_account'], ['pos_payment', 'pos_payment_method_kind_check1'],
  ['pos_credit_collection', 'pos_credit_collection_method_kind_check'], ['pos_refund_part', 'pos_refund_part_method_kind_check'],
  ['pos_refund_part', 'pos_refund_part_payout_kind_check'], ['pos_refund_part', 'pos_refund_part_by_kind'],
];
const def = async (table: string, constraint: string) => (await h.admin.query<{ d: string }>(
  'SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.conname = $2', [table, constraint])).rows[0]?.d ?? '';
const columns = async () => (await h.admin.query(`SELECT column_name, is_generated FROM information_schema.columns WHERE table_schema = $1
  AND table_name = 'pos_payment_method' AND column_name <> 'tax_group' /* 11.3 */ ORDER BY ordinal_position`, [h.schema])).rows.map(r => `${r.column_name}${r.is_generated === 'ALWAYS' ? ' (generated)' : ''}`);
const shapes = async () => ({ checks: Object.fromEntries(await Promise.all(CHECKS.map(async ([t, c]) => [c, await def(t, c)]))), columns: await columns() });
const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
const money = async () => (await h.admin.query(`SELECT (SELECT count(*) FROM pos_payment) AS payments, (SELECT count(*) FROM pos_refund_part) AS refund_parts,
  (SELECT count(*) FROM pos_credit_collection) AS collections, (SELECT count(*) FROM pos_payment_method) AS methods,
  (SELECT count(*) FROM pos_cash_entry) AS cash_entries`)).rows[0];

/** One statement as a fixture (the schema owner, guard and FK triggers off; CHECK constraints still apply), rolled back unless `keep`. */
async function asFixture(sql: string, params: unknown[], keep = false): Promise<string | null> {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    try {
      await client.query(sql, params);
    } catch (error) {
      await client.query('ROLLBACK');
      return (error as { constraint?: string }).constraint ?? String(error);
    }
    await client.query(keep ? 'COMMIT' : 'ROLLBACK');
    return null;
  } finally {
    client.release();
  }
}
const insertMethod = (kind: string, accountNo: string | null, keep = false) => asFixture(
  `INSERT INTO pos_payment_method (id, branch_id, name, kind, account_no, created_by, tax_group) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'DIGITAL')`,
  ['branch-main', uniq('Fixture'), kind, accountNo, h.users.Owner!.id], keep);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
  await f.openShift('Manager', m.counter2, '1000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe(`migration ${MIGRATION}`, () => {
  it('upgrade over POS-3 / 5 money; Down / Up without a bank; the new CHECKs; Down refuses once a bank exists', async () => {
    // Later slices (5.6, 3.5) are stepped back only around each Down below and applied again by the Up after it.
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toBe(1);
    const widened = await shapes();
    expect(widened.columns.slice(-2)).toEqual(['account_no', 'account_last4 (generated)']);
    expect(widened.checks.pos_payment_method_kind_check1).toContain(`'BANK'::text`);

    // POS-3 / POS-5 money before the step back.
    const jazz = (await h.ok('Owner', 'POST', '/api/pos/payment-methods', { name: 'JazzCash', kind: 'ONLINE', reference_required: true })).json().id as string;
    const c = await f.customer({ credit_limit: '5000' });
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00', '1000.00')]));
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [{ method_id: jazz, amount: '850.00', reference: 'J-1' }]));
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', c.id)]));
    const card = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.card('850.00', 'C-1')]));
    const cardPart = card.bill.payments[0].id as string;
    expect((await h.call('Cashier', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: f.methods().card, amount: '100' },
      { 'idempotency-key': key() })).statusCode).toBe(201);
    const refund = await h.call('Manager', 'POST', `/api/pos/bills/${card.bill.id}/refunds`,
      { parts: [{ payment_id: cardPart, amount: '100', payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: '850' }, { 'idempotency-key': key() });
    expect(refund.statusCode).toBe(201);
    const refundPart = (await h.admin.query('SELECT id FROM pos_refund_part WHERE payment_id = $1', [cardPart])).rows[0].id as string;
    const collection = (await h.admin.query('SELECT id FROM pos_credit_collection WHERE customer_id = $1', [c.id])).rows[0].id as string;
    const rows = await money();

    // Down without a bank restores every CHECK and the column list; BANK is refused again.
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(url(), h.schema);
    const restored = await shapes();
    expect(restored.columns).toEqual(widened.columns.slice(0, -2));
    expect(restored.checks).toEqual({
      pos_payment_method_kind_check: `CHECK ((kind = ANY (ARRAY['CASH'::text, 'CARD'::text, 'ONLINE'::text, 'CREDIT'::text])))`,
      pos_payment_method_reference: `CHECK (((kind = ANY (ARRAY['CARD'::text, 'ONLINE'::text])) OR (NOT reference_required)))`,
      pos_payment_method_account: '',
      pos_payment_method_kind_check1: `CHECK ((method_kind = ANY (ARRAY['CASH'::text, 'CARD'::text, 'ONLINE'::text, 'CREDIT'::text])))`,
      pos_credit_collection_method_kind_check: `CHECK ((method_kind = ANY (ARRAY['CASH'::text, 'CARD'::text, 'ONLINE'::text])))`,
      pos_refund_part_method_kind_check: `CHECK ((method_kind = ANY (ARRAY['CASH'::text, 'CARD'::text, 'ONLINE'::text, 'CREDIT'::text])))`,
      pos_refund_part_payout_kind_check: `CHECK ((payout_kind = ANY (ARRAY['CASH'::text, 'CARD'::text, 'ONLINE'::text, 'CREDIT'::text])))`,
      pos_refund_part_by_kind: `CHECK ((((method_kind = 'CREDIT'::text) = (customer_id IS NOT NULL)) AND ((payout_kind = method_kind) OR ((payout_kind = 'CASH'::text) AND (method_kind = ANY (ARRAY['CARD'::text, 'ONLINE'::text])))) AND ((reference IS NULL) OR (payout_kind = ANY (ARRAY['CARD'::text, 'ONLINE'::text])))))`,
    });
    expect(await asFixture(`INSERT INTO pos_payment_method (id, branch_id, name, kind, created_by) VALUES (gen_random_uuid(), 'branch-main', 'X Bank', 'BANK', $1)`,
      [h.users.Owner!.id])).toBe('pos_payment_method_kind_check');
    expect(await asFixture(`UPDATE pos_payment SET method_kind = 'BANK' WHERE id = $1`, [cardPart])).toBe('pos_payment_method_kind_check1');
    expect(await money()).toEqual(rows);

    // Up again over the old rows (a re-run is a no-op), the shipped grants applied again.
    await runAuthoritativeMigrate(url(), h.schema);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect([await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION]), await shapes()]).toEqual([1, widened]);
    expect(await money()).toEqual(rows);
    expect(await h.count(`SELECT count(*) AS n FROM pos_payment_method WHERE account_no IS NOT NULL OR account_last4 IS NOT NULL`)).toBe(0);

    // The account CHECK.
    expect(await insertMethod('BANK', null)).toBe('pos_payment_method_account');
    expect(await insertMethod('CARD', '1234 5678')).toBe('pos_payment_method_account');
    for (const bad of ['123', 'A'.repeat(35), ' 1234', '1234 ', '12/34', '-1234', '1 - - 2']) {
      expect([bad, await insertMethod('BANK', bad)]).toEqual([bad, 'pos_payment_method_account']);
    }
    expect(await insertMethod('BANK', 'A'.repeat(34))).toBeNull();
    expect(await asFixture(`INSERT INTO pos_payment_method (id, branch_id, name, kind, reference_required, created_by, tax_group)
      VALUES (gen_random_uuid(), 'branch-main', 'Ref Cash', 'CASH', true, $1, 'CASH')`, [h.users.Owner!.id])).toBe('pos_payment_method_reference');
    expect(await asFixture(`UPDATE pos_payment_method SET account_last4 = '1' WHERE kind = 'CASH'`, [])).toMatch(/account_last4/);

    // A BANK payment part: never tendered / change / customer; a reference is fine. Refund parts: payout BANK or CASH, never CARD.
    expect(await asFixture(`UPDATE pos_payment SET method_kind = 'BANK', tendered = amount, change_due = 0 WHERE id = $1`, [cardPart])).toBe('pos_payment_by_kind');
    expect(await asFixture(`UPDATE pos_payment SET method_kind = 'BANK', customer_id = $2 WHERE id = $1`, [cardPart, c.id])).toBe('pos_payment_by_kind');
    expect(await asFixture(`UPDATE pos_payment SET method_kind = 'BANK', reference = 'TX-1' WHERE id = $1`, [cardPart])).toBeNull();
    expect(await asFixture(`UPDATE pos_credit_collection SET method_kind = 'BANK', reference = 'TX-1' WHERE id = $1`, [collection])).toBeNull();
    expect(await asFixture(`UPDATE pos_refund_part SET method_kind = 'BANK' WHERE id = $1`, [refundPart])).toBeNull();
    expect(await asFixture(`UPDATE pos_refund_part SET method_kind = 'BANK', payout_kind = 'BANK', reference = 'RF-1' WHERE id = $1`, [refundPart])).toBeNull();
    expect(await asFixture(`UPDATE pos_refund_part SET method_kind = 'BANK', payout_kind = 'CARD' WHERE id = $1`, [refundPart])).toBe('pos_refund_part_by_kind');
    expect(await asFixture(`UPDATE pos_refund_part SET method_kind = 'BANK', reference = 'RF-1' WHERE id = $1`, [refundPart])).toBe('pos_refund_part_by_kind');

    // A bank through the API (the shipped grants), its derived last 4; then Down refuses and changes nothing.
    const bank = await h.call('Manager', 'POST', '/api/pos/payment-methods', { name: 'Meezan Bank', kind: 'BANK', reference_required: true, account_no: '0123-4567890-01' });
    expect([bank.statusCode, bank.json().account_last4]).toEqual([201, '9001']);
    expect((await h.call('Manager', 'PATCH', `/api/pos/payment-methods/${bank.json().id}`, { account_no: '0123-4567890-02' })).json().account_last4).toBe('9002');
    const withBank = await money();
    // Later slices (e.g. Mahir 3.5, 5.6) are rolled back first so the refused Down is 1.9's own.
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({
      // The guard's own raised message line, not the echoed SQL (which also contains the text).
      stderr: expect.stringMatching(/^error: Rollback of slice 1\.9 refused: bank payment methods exist$/m) });
    expect([await latest(), await shapes(), await money()]).toEqual([MIGRATION, widened, withBank]);
  }, 240_000);
});
