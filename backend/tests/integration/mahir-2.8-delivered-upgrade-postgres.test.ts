import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3 } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity 2.8, migration 202612300010_pos_rider_delivered: Up / Down / Up over a hand-over already OUT (made
 * before the migration), the shipped grants applied again; that old hand-over is then marked Delivered and received
 * as before; once a Delivered exists the Down refuses and changes nothing.
 */
const h = createHarness('mahir28up');
const f = pos3(h);
const MIGRATION = '202612300010_pos_rider_delivered';
const columns = () => h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'pos_rider_handover'
  AND column_name LIKE 'delivered%'`, [h.schema]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Cashier', 'CASHIER');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('Up / Down / Up and the refused Down', () => {
  it('an OUT hand-over survives Down / Up, is then marked Delivered and received; the Down refuses afterwards', async () => {
    const { m } = await f.setUpMenu();
    await f.openShift('Cashier', m.counter, '0');
    const rider = (await h.ok('Owner', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
    const order = await f.send('Cashier', f.delivery(f.burger(1), '850.00'));
    const slip = (await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], confirm_not_ready: true }, 201,
      { 'idempotency-key': key() })).json();
    const handoverId = slip.slip.handovers[0].id as string;
    expect(await columns()).toBe(4);

    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await columns()).toBe(0);
    const auditCheck = async () => (await h.admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'pos_money_audit_action_check'
      AND connamespace = $1::regnamespace`, [h.schema])).rows[0].d as string;
    expect(await auditCheck()).not.toContain('DELIVERED');
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await columns()).toBe(4);
    expect(await auditCheck()).toContain('DELIVERED');

    const marked = await h.call('Cashier', 'POST', `/api/pos/rider-handovers/${handoverId}/delivered`, {}, { 'idempotency-key': key() });
    expect([marked.statusCode, marked.json().handover.status, marked.json().handover.amount_due]).toEqual([200, 'OUT', '850.00']);
    const received = await h.call('Cashier', 'POST', `/api/pos/riders/${rider}/receipts`,
      { handovers: [{ handover_id: handoverId }], change_slip_ids: [], expected_total: '850' }, { 'idempotency-key': key() });
    expect(received.statusCode).toBe(201);

    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 2.8 Delivered refused/);
    expect(await columns()).toBe(4);
    expect(await h.count(`SELECT count(*) AS n FROM pos_rider_handover WHERE id = $1 AND delivered_at IS NOT NULL AND status = 'SETTLED'`, [handoverId])).toBe(1);
  }, 120_000);
});
