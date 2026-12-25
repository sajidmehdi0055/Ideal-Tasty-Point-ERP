import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * POS-4 database part (docs/engineering/pos-4-contract.md 2.2, 2.3, 2.6, 15.1)
 * and the build notes 19 (MINOR-1, MINOR-2): the guards as the runtime role
 * with the shipped runtime-grants.sql, Down / Up.
 */
const h = createHarness('pos4db');
const f = pos3(h);
let m: Menu;
let area: { id: string };
let rider: string;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Runs `work` as the runtime role in one transaction and returns the COMMIT's error message (null when it committed). */
async function asRuntime(work: (client: PoolClient) => Promise<void>): Promise<string | null> {
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    try {
      await work(client);
      await client.query('COMMIT');
      return null;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return error instanceof Error ? error.message : String(error);
    }
  } finally {
    client.release();
  }
}

const deliveryOrder = async () => f.send('Cashier', { ...f.delivery(f.burger(), '850.00'), delivery_area_id: area.id, expected_delivery_charge: '150' });
const handOver = async (orderId: string, change = '0') => {
  const response = await h.call('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: [orderId], confirm_not_ready: true, change_amount: change },
    { 'idempotency-key': key() });
  if (response.statusCode !== 201) throw new Error(response.body);
  return response.json().slip as Json;
};
const openDay = async () => (await h.admin.query(`SELECT id FROM pos_business_day WHERE status = 'OPEN'`)).rows[0].id as string;
const outFigures = async () => (await h.admin.query(`
  SELECT (SELECT count(*)::int FROM pos_rider_handover WHERE status = 'OUT') AS handovers,
         (SELECT COALESCE(sum(amount_due), 0) FROM pos_rider_handover WHERE status = 'OUT')::text AS due,
         (SELECT count(*)::int FROM pos_rider_slip WHERE change_amount > 0 AND change_settlement_id IS NULL) AS changes,
         (SELECT COALESCE(sum(change_amount), 0) FROM pos_rider_slip WHERE change_amount > 0 AND change_settlement_id IS NULL)::text AS change,
         pos_riders_out_digest('branch-main') AS digest`)).rows[0] as { handovers: number; due: string; changes: number; change: string; digest: string };
const insertCarry = (client: PoolClient, dayId: string, by: string, x: Awaited<ReturnType<typeof outFigures>>) => client.query(
  `INSERT INTO pos_day_riders_carry (business_day_id, branch_id, confirmed_by, handover_count, orders_due, change_count, change_out, out_digest)
   VALUES ($1, 'branch-main', $2, $3, $4, $5, $6, $7)`, [dayId, by, x.handovers, x.due, x.changes, x.change, x.digest]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  area = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Gulberg'), delivery_charge: '150', return_minutes: 45 })).json();
  rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  await f.openShift('Cashier', m.counter, '5000');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('runtime role: grants and guards (2.2, 2.3)', () => {
  it('stamped columns, deletes and later changes are refused; a bill for an order OUT without the rider receipt is refused; the tax setting is locked', async () => {
    const order = await deliveryOrder();
    const slip = await handOver(order.id);
    const handover = slip.handovers[0];
    expect(await asRuntime(c => c.query(`UPDATE pos_rider_handover SET due_at = now() WHERE id = $1`, [handover.id]).then(() => undefined)))
      .toMatch(/permission denied/);
    expect(await asRuntime(c => c.query(`DELETE FROM pos_rider_slip WHERE id = $1`, [slip.id]).then(() => undefined))).toMatch(/permission denied/);
    // Mahir 1.11 (4.4): the runtime role may UPDATE the three delivery columns, but only with a correction row of the same
    // transaction; without one both order guards refuse.
    expect(await asRuntime(c => c.query(`UPDATE pos_order SET delivery_area_id = NULL WHERE id = $1`, [order.id]).then(() => undefined)))
      .toMatch(/keeps its delivery area/);
    expect(await asRuntime(c => c.query(`UPDATE pos_rider_handover SET status = 'SETTLED' WHERE id = $1`, [handover.id]).then(() => undefined)))
      .toMatch(/settled by a rider receipt of this transaction|settlement/);
    expect(await asRuntime(c => c.query(`UPDATE pos_setting SET tax_mode = 'EXCLUSIVE', tax_rate = 16, tax_label = 'GST' WHERE branch_id = 'branch-main'`)
      .then(() => undefined))).toMatch(/cannot change while unpaid bills are out with riders/);
    // An ordinary bill (no rider receipt) for the order OUT: the guard refuses.
    const shift = (await f.currentShift('Cashier')).id;
    const bill = await asRuntime(async c => {
      await c.query(`INSERT INTO pos_bill (id, branch_id, bill_number, order_id, business_day_id, shift_id, pos_counter_id, paid_by, subtotal, tax_amount, total,
                       delivery_charge) SELECT $1, 'branch-main', 99999, $2, s.business_day_id, s.id, s.pos_counter_id, s.cashier_id, 850, 0, 1000, 150
                     FROM pos_shift s WHERE s.id = $3`, [randomUUID(), order.id, shift]);
    });
    expect(bill).toMatch(/out with a rider: it is paid when his money is received/);
    // The order is later received through the API (cleans up for the day close below).
    await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover.id }], change_slip_ids: [], expected_total: '1000.00' },
      201, { 'idempotency-key': key() });
  });
});

describe('build notes 19: MINOR-1 (a carry row only with its close) and MINOR-2 (the digest of what is out)', () => {
  it('MINOR-1: a pos_day_riders_carry row committed without closing its day is refused at COMMIT; with the close by another user too; by the closer it commits', async () => {
    const order = await deliveryOrder();
    await handOver(order.id, '500');
    const day = await openDay();
    const manager = h.users.Manager!.id;
    const figures = await outFigures();
    expect(figures).toMatchObject({ handovers: 1, due: '1000.00', changes: 1, change: '500.00' });
    const alone = await asRuntime(c => insertCarry(c, day, manager, figures).then(() => undefined));
    expect(alone).toMatch(/written only with the close of its day, by its closer/);
    expect(await h.count('SELECT count(*) AS n FROM pos_day_riders_carry')).toBe(0);
    // The close itself (all orders Done and paid, shifts closed): by the Cashier, while the Manager confirmed -> refused (riders guard).
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    await f.closeOwnShift('Cashier');
    const otherCloser = await asRuntime(async c => {
      await insertCarry(c, day, manager, figures);
      await c.query(`UPDATE pos_business_day SET status = 'CLOSED', closed_by = $2 WHERE id = $1`, [day, h.users.Cashier!.id]);
    });
    expect(otherCloser).toMatch(/closed only with a Manager's confirmation of what carries over/);
    // MINOR-2: the same counts and sums but another digest -> refused by the carry guard.
    const forged = await asRuntime(async c => {
      await insertCarry(c, day, manager, { ...figures, digest: '0'.repeat(32) });
      await c.query(`UPDATE pos_business_day SET status = 'CLOSED', closed_by = $2 WHERE id = $1`, [day, manager]);
    });
    expect(forged).toMatch(/names exactly the orders and change out with riders now/);
    const closed = await asRuntime(async c => {
      await insertCarry(c, day, manager, figures);
      await c.query(`UPDATE pos_business_day SET status = 'CLOSED', closed_by = $2 WHERE id = $1`, [day, manager]);
    });
    expect(closed).toBeNull();
    expect(await h.count('SELECT count(*) AS n FROM pos_day_riders_carry')).toBe(1);
    expect(await asRuntime(c => c.query('DELETE FROM pos_day_riders_carry').then(() => undefined))).toMatch(/permission denied/);
  });

  it('MINOR-2: one OUT order swapped for another of the same amount: counts and sums equal, the digest differs; the old confirmation is refused by the guard', async () => {
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    await f.openShift('Cashier', m.counter, '5000');
    const first = await deliveryOrder();
    const firstSlip = await handOver(first.id);
    const before = await outFigures();
    // Receive the carried order and the new one's twin goes out instead.
    await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/receipts`, {
      handovers: [{ handover_id: firstSlip.handovers[0].id }], change_slip_ids: [], expected_total: '1000.00',
    }, 201, { 'idempotency-key': key() });
    const twin = await deliveryOrder();
    await handOver(twin.id);
    const after = await outFigures();
    expect({ ...after, digest: null }).toEqual({ ...before, digest: null });
    expect(after.digest).not.toBe(before.digest);
    expect((await h.admin.query('SELECT pos_riders_out_matches($1, $2, $3, $4, $5, $6) AS ok',
      ['branch-main', before.handovers, before.due, before.changes, before.change, before.digest])).rows[0].ok).toBe(false);
    expect((await h.admin.query('SELECT pos_riders_out_matches($1, $2, $3, $4, $5, $6) AS ok',
      ['branch-main', after.handovers, after.due, after.changes, after.change, after.digest])).rows[0].ok).toBe(true);
    const day = await openDay();
    const stale = await asRuntime(c => insertCarry(c, day, h.users.Manager!.id, before).then(() => undefined));
    expect(stale).toMatch(/names exactly the orders and change out with riders now/);
  });
});

describe('Down / Up of 202612150010 (2.6)', () => {
  /** The schema's objects, as SQL definitions (functions, constraints, triggers, indexes, columns). */
  async function fingerprint(admin: Pool, schema: string): Promise<string[]> {
    const rows = (await admin.query(`
      SELECT 'F ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || pg_get_functiondef(p.oid) AS d
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1
      UNION ALL SELECT 'C ' || r.relname || ' ' || c.conname || ' ' || pg_get_constraintdef(c.oid)
        FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = $1
      UNION ALL SELECT 'T ' || pg_get_triggerdef(t.oid)
        FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid JOIN pg_namespace n ON n.oid = r.relnamespace WHERE n.nspname = $1 AND NOT t.tgisinternal
      UNION ALL SELECT 'I ' || indexdef FROM pg_indexes WHERE schemaname = $1
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '')
        FROM information_schema.columns WHERE table_schema = $1
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    return rows;
  }

  it('Down on a database without POS-4 records restores the schema exactly (functions, constraints, triggers, indexes, columns) and the permissions; Up again; Down refuses with data', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `pos4down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const POS4 = '202612150010_pos_riders_delivery';
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      // Every migration, then back to POS-4 (later slices, PUR-1 202612170010 …, have no data here); `up 1` re-applies POS-4 only.
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, '202612150010_pos_riders_delivery');
      const perms = async () => Number((await admin.query('SELECT count(*) AS n FROM role_permission')).rows[0].n);
      // Later slices (RCP-1 202612160030 …) are rolled back first: this Down test is of POS-4 itself.
      await runAuthoritativeMigrateDownTo(connectionString, schema, POS4);
      // Counts are 2 above POS-4's own: the Down of Mahir 4.7 (202612310620) keeps Kitchen's count.view / count.enter rows.
      expect(await perms()).toBe(99);
      await runAuthoritativeMigrateDown(connectionString, schema);
      const before = await fingerprint(admin, schema);
      expect(await perms()).toBe(88);
      expect((await admin.query(`SELECT to_regclass('pos_rider') AS t`)).rows[0].t).toBeNull();
      await runAuthoritativeMigrate(connectionString, schema, '1');
      expect(await perms()).toBe(99);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await fingerprint(admin, schema)).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, '1');
      const user = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'owner.down', 'Owner', 'OWNER', 'b', 'scrypt$1$1$1$YQ==$YQ==')`, [user]);
      await admin.query(`INSERT INTO pos_rider (id, branch_id, name, phone, created_by) VALUES ($1, 'b', 'Imran', '03001234567', $2)`, [randomUUID(), user]);
      await runAuthoritativeMigrateDownTo(connectionString, schema, POS4);
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/delivery areas or riders exist and are never deleted/);
      expect(await perms()).toBe(99);
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 180_000);
});
