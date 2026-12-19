import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.8, migration 202612310100 (docs/engineering/mahir-1.8-discount-popup-contract.md 5 "Proof"),
 * on a disposable per-run schema: POS-5 discounts (direct and request-approved) made before; 1.8 stepped back (no 1.8
 * data: both CHECKs restored, a counter row refused) and applied again over them, the shipped grants applied again;
 * the widened CHECK accepts a counter row and still refuses a self-approval and a request without an approver; Down
 * refuses (and changes nothing) while a counter discount or an APPROVER_VERIFIED row exists.
 */
const h = createHarness('mahir18up');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MIGRATION = '202612310100_pos_counter_discount_approval';
const url = () => process.env.TEST_DATABASE_URL!;
const def = async (table: string, constraint: string) => (await h.admin.query<{ d: string }>(
  'SELECT pg_get_constraintdef(c.oid) AS d FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.conname = $2', [table, constraint])).rows[0]?.d ?? '';
const shapes = async () => ({ approval: await def('pos_discount', 'pos_discount_approval'), events: await def('identity_audit', 'identity_audit_event_type_check') });
const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
const password = randomBytes(18).toString('base64url');

/** One statement on a discount row as a fixture (the schema owner, guard triggers off; CHECK constraints still apply), rolled back unless `keep`. */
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

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Manager2', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.admin.query('UPDATE app_user SET password_hash = $2 WHERE id = $1', [h.users.Manager2!.id, await hashPassword(password)]);
  await f.openShift('Cashier', m.counter, '0');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe(`migration ${MIGRATION}`, () => {
  it('upgrade over POS-5 discounts; Down / Up without 1.8 data; the widened CHECK; Down refuses while 1.8 data exists', async () => {
    // Later slices (e.g. Mahir 3.4, 5.4) are rolled back just before each Down so it targets 1.8 itself, and brought back
    // (with the grants) before the API is used again.
    const downTo18 = () => runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    const upAgain = async () => { await runAuthoritativeMigrate(url(), h.schema); await applyRuntimeGrants(h.admin, h.role, h.schema); };
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toBe(1);
    const widened = await shapes();
    expect(widened.approval).toBe('CHECK ((((approval_request_id IS NULL) OR (approved_by IS NOT NULL)) AND ((approved_by IS NULL) OR (approved_by <> requested_by))))');
    expect(widened.events).toContain(`'APPROVER_VERIFIED'::text`);
    expect(widened.events).toContain(`'STATION_ACCESS_REFUSED'::text`);

    // POS-5 discounts before the step back: a direct one and a request approved.
    const order = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
    const post = (who: string, path: string, body: Json) => h.call(who, 'POST', path, body, { 'idempotency-key': key() });
    const direct = await post('Manager', `/api/pos/orders/${order.id}/discounts`,
      { line_id: order.lines[0].id, kind: 'AMOUNT', value: '100', reason: 'Cold pizza', expected_amount: '100' });
    expect(direct.statusCode).toBe(201);
    const asked = await post('Cashier', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular', expected_amount: '230' });
    expect(asked.statusCode).toBe(202);
    expect((await h.call('Manager', 'POST', `/api/pos/approval-requests/${asked.json().approval_request.id}/decision`, { decision: 'APPROVE' })).statusCode).toBe(200);
    const discounts = await h.count('SELECT count(*) AS n FROM pos_discount');

    // Down without 1.8 data restores both CHECKs: a counter row is refused again, the event list loses APPROVER_VERIFIED only.
    await downTo18();
    await runAuthoritativeMigrateDown(url(), h.schema);
    const restored = await shapes();
    expect(restored.approval).toBe('CHECK ((((approved_by IS NULL) = (approval_request_id IS NULL)) AND ((approved_by IS NULL) OR (approved_by <> requested_by))))');
    expect(restored.events).toBe(widened.events.replace(`, 'APPROVER_VERIFIED'::text`, ''));
    expect(await asFixture('UPDATE pos_discount SET approved_by = $2 WHERE id = $1', [direct.json().discount.id, h.users.Manager2!.id])).toBe('pos_discount_approval');

    // Up again over the POS-5 rows, the shipped grants applied again (a re-run is a no-op).
    await runAuthoritativeMigrate(url(), h.schema);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await shapes()).toEqual(widened);
    expect(await h.count('SELECT count(*) AS n FROM pos_discount')).toBe(discounts);
    const comment = (await h.admin.query(`SELECT obj_description(c.oid, 'pg_constraint') AS d FROM pg_constraint c WHERE c.conname = 'pos_discount_approval'
      AND c.conrelid = 'pos_discount'::regclass`)).rows[0].d as string;
    expect(comment).toContain('approved at the counter');

    // The widened CHECK: a counter row is accepted; a self-approval and a request without an approver are not.
    const id = direct.json().discount.id as string;
    expect(await asFixture('UPDATE pos_discount SET approved_by = $2 WHERE id = $1', [id, h.users.Manager2!.id])).toBeNull();
    expect(await asFixture('UPDATE pos_discount SET approved_by = requested_by WHERE id = $1', [id])).toBe('pos_discount_approval');
    expect(await asFixture('UPDATE pos_discount SET approved_by = NULL WHERE approval_request_id IS NOT NULL', [])).toBe('pos_discount_approval');

    // Down refuses with a counter discount (a fixture row, no audit row yet) and changes nothing.
    expect(await asFixture('UPDATE pos_discount SET approved_by = $2 WHERE id = $1', [id, h.users.Manager2!.id], true)).toBeNull();
    await downTo18();
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({ stderr: expect.stringContaining('Rollback of slice 1.8 refused') });
    expect([await latest(), await shapes()]).toEqual([MIGRATION, widened]);
    expect(await asFixture('UPDATE pos_discount SET approved_by = NULL WHERE id = $1', [id], true)).toBeNull();
    await upAgain();

    // Down refuses with only an APPROVER_VERIFIED row: an approver accepted, then the discount refused (the order is paid).
    const paid = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    const late = await post('Cashier', `/api/pos/orders/${paid.order.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Late one',
      expected_amount: '50', approver: { username: h.users.Manager2!.username, password } });
    expect([late.statusCode, late.json().error]).toEqual([409, 'ORDER_ALREADY_PAID']);
    expect(await h.count(`SELECT count(*) AS n FROM pos_discount WHERE approved_by IS NOT NULL AND approval_request_id IS NULL`)).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM identity_audit WHERE event_type = 'APPROVER_VERIFIED'`)).toBe(1);
    await downTo18();
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({ stderr: expect.stringContaining('Rollback of slice 1.8 refused') });
    expect([await latest(), await shapes()]).toEqual([MIGRATION, widened]);

    await upAgain();
    // The software still works after all this: a counter discount through the API.
    const next = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    const counter = await post('Cashier', `/api/pos/orders/${next.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Old friend',
      expected_amount: '50', approver: { username: h.users.Manager2!.username, password } });
    expect([counter.statusCode, counter.json().discount?.approved_by_name]).toEqual([201, 'Manager2 Person']);
  }, 240_000);
});
