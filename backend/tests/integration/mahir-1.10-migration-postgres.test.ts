import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { withCustomRoleColumns } from './helpers/custom-role-schema.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.10, migration 202612310230 (docs/engineering/mahir-1.10-top-bar-contract.md 5.5 "Proof"), on a
 * disposable per-run schema: POS-3 / 4 / 5 money made before (float, cash sales, plain cash in / out, rider change, a
 * cash refund); 1.10 stepped back (CHECK, column list, table, trigger and audit list restored) and applied again over
 * them (re-run no-op, grants applied again) with every figure unchanged; the CHECKs and the trigger refuse every bad
 * row; the expense head is never deleted and keeps its identity; Down refuses (and changes nothing) with 1.10 data.
 */
const h = createHarness('mahir110m');
const f = pos3(h);
let m: Menu;
const MIGRATION = '202612310230_pos_expenses_handover';
const url = () => process.env.TEST_DATABASE_URL!;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
const def = async (table: string, constraint: string) => (await h.admin.query<{ d: string }>(
  'SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.conname = $2', [table, constraint])).rows[0]?.d ?? '';
const columns = async () => (await h.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'pos_cash_entry'
  ORDER BY ordinal_position`, [h.schema])).rows.map(r => r.column_name as string);
const shapes = async () => ({
  by_kind: await def('pos_cash_entry', 'pos_cash_entry_by_kind'), purpose: await def('pos_cash_entry', 'pos_cash_entry_purpose'),
  audit: await def('pos_money_audit', 'pos_money_audit_entity_type_check'), columns: await columns(),
  table: (await h.admin.query(`SELECT to_regclass('pos_expense_head')::text AS t`)).rows[0].t as string | null,
  trigger: await h.count(`SELECT count(*) AS n FROM pg_trigger WHERE tgname = 'pos_cash_entry_top_bar_guard' AND tgrelid = 'pos_cash_entry'::regclass`),
});
const rows = async () => (await h.admin.query(`SELECT kind, count(*)::int AS n, sum(amount)::text AS amount FROM pos_cash_entry GROUP BY kind ORDER BY kind`)).rows;
/** The POS-3 / 5 figures of a shift, without the 1.10 fields (they did not exist before). */
const oldFigures = async (who: string, shift: string) => {
  const { cash_out_expense: _a, cash_out_handover: _b, cash_out_other: other, expense_corrections: _c, expenses_by_head: _d, ...figures } =
    (await h.ok(who, 'GET', `/api/pos/shifts/${shift}`)).json().figures as Json;
  void _a; void _b; void _c; void _d;
  return { figures, other };
};

/** One statement, rolled back: `replica` = guard / FK triggers off (CHECK constraints and unique indexes still apply). */
async function attempt(sql: string, params: unknown[], replica = false): Promise<string | null> {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    if (replica) await client.query('SET LOCAL session_replication_role = replica');
    try {
      await client.query(sql, params);
    } catch (error) {
      return (error as { constraint?: string }).constraint ?? (error as Error).message;
    }
    return null;
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}
let shift = '';
let otherShift = '';
const cashier = () => h.users.Cashier!.id;
/** A CASH_OUT / CASH_IN of the Cashier's open shift with the 1.10 columns (the guards run unless `replica`). */
const insert = (cols: Json, replica = false) => {
  const all: Json = { id: randomUUID(), branch_id: 'branch-main', shift_id: shift, kind: 'CASH_OUT', amount: '-10', reason: 'Fixture', request_key: key(),
    request_hash: 'a'.repeat(64), created_by: cashier(), ...cols };
  const names = Object.keys(all);
  return attempt(`INSERT INTO pos_cash_entry (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map(n => all[n]), replica);
};

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  shift = (await f.openShift('Cashier', m.counter, '5000')).id;
  otherShift = (await f.openShift('Cashier2', m.counter2, '1000')).id;
  await f.openShift('Manager', m.counter3, '1000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe(`migration ${MIGRATION}`, () => {
  it('upgrade over POS-3 / 4 / 5 money: Down / Up without 1.10 rows restores and re-widens; figures unchanged; re-run no-op', async () => {
    // POS-3 / 4 / 5 money before the step back: cash sales, plain cash in / out, a rider's change, a cash refund.
    // The sales and the delivery order go through the current selling path (Mahir 3.6b price group functions, slice 1.11
    // planned rider), so all money below is taken on the latest schema and the step back to this migration comes after it.
    const sale = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00', '1000.00')]));
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    const order = await f.send('Cashier', f.delivery(f.burger(), '850.00'));
    expect((await h.call('Cashier', 'POST', `/api/pos/shifts/${shift}/cash-entries`, { kind: 'CASH_IN', amount: '100', reason: 'Change from bank' },
      { 'idempotency-key': key() })).statusCode).toBe(201);
    expect((await h.call('Cashier', 'POST', `/api/pos/shifts/${shift}/cash-entries`, { kind: 'CASH_OUT', amount: '300', reason: 'Purchaser cash' },
      { 'idempotency-key': key() })).statusCode).toBe(201);
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
    const handed = await h.call('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], change_amount: '500', confirm_not_ready: true },
      { 'idempotency-key': key() });
    expect([handed.statusCode, handed.body]).toEqual([201, expect.any(String)]);
    const refund = await h.call('Manager', 'POST', `/api/pos/bills/${sale.bill.id}/refunds`,
      { parts: [{ payment_id: sale.bill.payments[0].id, amount: '100', payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: '850' },
      { 'idempotency-key': key() });
    expect(refund.statusCode).toBe(201);
    const before = await rows();
    expect(before.map((r: Json) => r.kind)).toEqual(['CASH_IN', 'CASH_OUT', 'FLOAT', 'REFUND', 'RIDER_CHANGE', 'SALE']);
    const figures = await oldFigures('Cashier', shift);
    expect(figures.other).toBe('300.00');
    // Stepped back to this migration only now: the money above goes through the current order code, which needs the later
    // migrations (slice 1.11 reads the planned rider of an order).
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    const widened = await shapes();
    expect(widened.columns.slice(-4)).toEqual(['expense_head_id', 'expense_head_name', 'handover_to', 'corrects_entry_id']);
    expect(widened.by_kind).toContain(`WHEN 'CASH_OUT'::text THEN ((amount < (0)::numeric) AND ((reason IS NOT NULL) OR (handover_to IS NOT NULL)) AND (request_key IS NOT NULL))`);
    expect(widened.audit).toContain(`'EXPENSE_HEAD'::text`);

    // Down without 1.10 rows: the 202612200010 CHECK, the column list, no table, no trigger, the audit list without EXPENSE_HEAD.
    await runAuthoritativeMigrateDown(url(), h.schema);
    const restored = await shapes();
    expect(restored.columns).toEqual(widened.columns.slice(0, -4));
    expect(restored.by_kind).toContain(`WHEN 'CASH_OUT'::text THEN ((amount < (0)::numeric) AND (reason IS NOT NULL) AND (request_key IS NOT NULL))`);
    expect(restored.by_kind).not.toContain('handover_to');
    expect(restored.by_kind.replace(`(reason IS NOT NULL) AND (request_key IS NOT NULL))\n    WHEN 'RIDER_CHANGE'`, 'X'))
      .toBe(widened.by_kind.replace(`((reason IS NOT NULL) OR (handover_to IS NOT NULL)) AND (request_key IS NOT NULL))\n    WHEN 'RIDER_CHANGE'`, 'X'));
    expect([restored.purpose, restored.table, restored.trigger]).toEqual(['', null, 0]);
    expect(restored.audit).toBe(widened.audit.replace(", 'EXPENSE_HEAD'::text", ''));
    expect(await rows()).toEqual(before);

    // Up again over the old rows (a re-run is a no-op), the shipped grants applied again: same rows, same figures.
    await runAuthoritativeMigrate(url(), h.schema);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect([await latest(), await shapes()]).toEqual([MIGRATION, widened]);
    expect(await rows()).toEqual(before);
    expect(await withCustomRoleColumns(h.admin, () => oldFigures('Cashier', shift))).toEqual(figures);
  }, 240_000);

  it('Down refuses (and changes nothing) with only a cash handover row', async () => {
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    const widened = await shapes();
    const id = randomUUID();
    await h.admin.query(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, request_key, request_hash, created_by, handover_to)
      VALUES ($1, 'branch-main', $2, 'CASH_OUT', -10, $3, $4, $5, $6)`, [id, shift, key(), 'a'.repeat(64), cashier(), h.users.Manager!.id]);
    const entriesBefore = await rows();
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({ stderr: expect.stringContaining('Rollback of slice 1.10 refused') });
    expect([await latest(), await shapes(), await rows()]).toEqual([MIGRATION, widened, entriesBefore]);
    // The fixture row is taken out again (triggers off) so the next tests start from POS-3 / 5 rows only.
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query('DELETE FROM pos_cash_entry WHERE id = $1', [id]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  }, 120_000);

  it('the CHECKs: head / receiver only on CASH_OUT, never both, never the writer; corrections only on CASH_IN; reason except on a handover', async () => {
    const head = randomUUID();
    const manager = h.users.Manager!.id;
    expect(await insert({ kind: 'CASH_IN', amount: '10', expense_head_id: head, expense_head_name: 'X' }, true)).toBe('pos_cash_entry_purpose');
    expect(await insert({ kind: 'CASH_IN', amount: '10', handover_to: manager }, true)).toBe('pos_cash_entry_purpose');
    expect(await insert({ expense_head_id: head, expense_head_name: 'X', handover_to: manager }, true)).toBe('pos_cash_entry_purpose');
    expect(await insert({ expense_head_id: head }, true)).toBe('pos_cash_entry_purpose');
    expect(await insert({ handover_to: cashier(), reason: null }, true)).toBe('pos_cash_entry_purpose');
    expect(await insert({ corrects_entry_id: randomUUID() }, true)).toBe('pos_cash_entry_purpose');
    expect(await insert({ reason: null }, true)).toBe('pos_cash_entry_by_kind');
    expect(await insert({ kind: 'CASH_IN', amount: '10', reason: null, corrects_entry_id: randomUUID() }, true)).toBe('pos_cash_entry_by_kind');
    expect(await insert({ handover_to: manager, reason: null }, true)).toBeNull();
    expect(await insert({ handover_to: manager, reason: null })).toBeNull();
  });

  it('the trigger: active head of the branch with its name; an active receiver of the branch, not a screen; a full, single correction of the same shift', async () => {
    const heads = {
      live: randomUUID(), off: randomUUID(), other: randomUUID(),
    };
    await h.admin.query(`INSERT INTO pos_expense_head (id, branch_id, name, active, created_by) VALUES ($1, 'branch-main', 'Sabzi', true, $4),
      ($2, 'branch-main', 'Purana', false, $4), ($3, 'branch-other', 'Gas', true, $4)`, [heads.live, heads.off, heads.other, h.users.Owner!.id]);
    const expense = { expense_head_id: heads.live, expense_head_name: 'Sabzi' };
    expect(await insert(expense)).toBeNull();
    expect(await insert({ ...expense, expense_head_name: 'sabzi' })).toMatch(/active head of its branch/);
    expect(await insert({ expense_head_id: heads.off, expense_head_name: 'Purana' })).toMatch(/active head of its branch/);
    expect(await insert({ expense_head_id: heads.other, expense_head_name: 'Gas' })).toMatch(/active head of its branch|pos_cash_entry_expense_head/);
    expect(await insert({ ...expense, amount: '-999999' })).toMatch(/Cash out cannot be more than the cash in the drawer/);
    expect(await insert({ handover_to: h.users.Manager!.id, reason: null, amount: '-999999' })).toMatch(/Cash out cannot be more than the cash in the drawer/);
    expect(await insert({ handover_to: h.users.Screen!.id })).toMatch(/department screen/);
    await h.admin.query('UPDATE app_user SET active = false WHERE id = $1', [h.users.Cashier2!.id]);
    expect(await insert({ handover_to: h.users.Cashier2!.id })).toMatch(/active user of the branch/);
    await h.admin.query('UPDATE app_user SET active = true WHERE id = $1', [h.users.Cashier2!.id]);

    // Committed rows to correct: an expense and a plain cash out of this shift, an expense of another shift.
    const keep = async (who: string, s: string, cols: Json) => {
      const id = randomUUID();
      await h.admin.query(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, reason, request_key, request_hash, created_by, expense_head_id, expense_head_name)
        VALUES ($1, 'branch-main', $2, 'CASH_OUT', $3, 'Fixture', $4, $5, $6, $7, $8)`,
      [id, s, cols.amount, key(), 'a'.repeat(64), h.users[who]!.id, cols.head ?? null, cols.head ? 'Sabzi' : null]);
      return id;
    };
    const mine = await keep('Cashier', shift, { amount: '-40', head: heads.live });
    const plain = await keep('Cashier', shift, { amount: '-40' });
    const theirs = await keep('Cashier2', otherShift, { amount: '-40', head: heads.live });
    const correction = (target: string, amount = '40') => insert({ kind: 'CASH_IN', amount, corrects_entry_id: target });
    expect(await correction(mine)).toBeNull();
    for (const [target, amount] of [[plain, '40'], [theirs, '40'], [mine, '39']] as const) {
      expect(await correction(target, amount)).toMatch(/full amount of an expense of the same shift/);
    }
    await h.admin.query(`INSERT INTO pos_cash_entry (id, branch_id, shift_id, kind, amount, reason, request_key, request_hash, created_by, corrects_entry_id)
      VALUES ($1, 'branch-main', $2, 'CASH_IN', 40, 'Fixture', $3, $4, $5, $6)`, [randomUUID(), shift, key(), 'a'.repeat(64), cashier(), mine]);
    expect(await correction(mine)).toBe('pos_cash_entry_one_correction');
  });

  it('an expense head is never deleted and keeps its id, branch and creator; the runtime role has no DELETE', async () => {
    const id = (await h.admin.query(`SELECT id FROM pos_expense_head WHERE branch_id = 'branch-main' LIMIT 1`)).rows[0].id as string;
    expect(await attempt('DELETE FROM pos_expense_head WHERE id = $1', [id])).toMatch(/./);
    expect(await attempt('TRUNCATE pos_expense_head CASCADE', [])).toMatch(/./);
    for (const change of [`id = gen_random_uuid()`, `branch_id = 'branch-other'`, `created_by = '${h.users.Manager!.id}'`]) {
      expect([change, await attempt(`UPDATE pos_expense_head SET ${change} WHERE id = $1`, [id])]).toEqual([change, expect.stringMatching(/keeps its id, branch, creator/)]);
    }
    expect(await attempt(`UPDATE pos_expense_head SET name = 'Sabzi 2' WHERE id = $1`, [id])).toBeNull();
    const client = await h.runtime.connect();
    try {
      await expect(client.query('DELETE FROM pos_expense_head WHERE id = $1', [id])).rejects.toThrow(/permission denied/);
    } finally {
      client.release();
    }
  });

  it('Down refuses (and changes nothing) with a head, an expense or a handover', async () => {
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    const widened = await shapes();
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({
      stderr: expect.stringMatching(/^error: Rollback of slice 1\.10 refused: expense heads, expenses, cash handovers or corrections exist$/m) });
    expect([await latest(), await shapes()]).toEqual([MIGRATION, widened]);
  }, 120_000);
});
