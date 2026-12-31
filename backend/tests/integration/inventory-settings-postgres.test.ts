import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { withCustomRoleColumns } from './helpers/custom-role-schema.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 5.6, expiry labels: the Inventory settings store and the migration
 * (docs/engineering/mahir-5.6-expiry-label-contract.md 2, 3, 4, 7) on a disposable per-run schema — migration fresh,
 * re-run no-op, upgrade from 202612310160, Down refused with a shelf life / a setting row and clean without; the
 * shipped grants; GET / PATCH /api/inventory/settings by role, the audit, and a concurrent first change.
 */
const MIGRATION = '202612310200_inventory_expiry_label';
const BEFORE = '202612310160_menu_change_undo';
const h = createHarness('lbl56');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
const url = () => process.env.TEST_DATABASE_URL!;
const S = '/api/inventory/settings';
const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
const user = (name: string) => h.users[name]!.id;
const err = (response: { statusCode: number; json: () => Record<string, unknown> }) => [response.statusCode, response.json().error];
/** The schema's shape that 5.6 touches: item_master's columns and constraints, the two tables, the two functions. */
const shape = async () => (await h.admin.query(`SELECT
    (SELECT string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position) FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = 'item_master') AS columns,
    (SELECT string_agg(conname || '=' || pg_get_constraintdef(oid), ',' ORDER BY conname) FROM pg_constraint WHERE conrelid = 'item_master'::regclass) AS checks,
    to_regclass('inventory_setting')::text AS setting, to_regclass('inventory_setting_audit')::text AS audit,
    (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1
      AND p.proname IN ('inventory_stamp_setting', 'inventory_stamp_setting_audit')) AS functions`, [h.schema])).rows[0];

/** One transaction as the runtime role; the error message, or null when it committed. */
async function asRuntime(work: (c: PoolClient) => Promise<unknown>): Promise<string | null> {
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    await work(client);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK');
    return String((error as Error).message);
  } finally {
    client.release();
  }
}
/** As the schema owner in a transaction always rolled back; the error message, or null. */
async function asOwner(sql: string, params: unknown[] = []): Promise<string | null> {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql, params);
    return null;
  } catch (error) {
    return String((error as Error).message);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Store', 'STORE_KEEPER');
}, 180_000);
afterAll(() => h.tearDown());

describe(`migration ${MIGRATION}`, () => {
  it('fresh and re-run no-op; Down clean without data back to 202612310160 and Up again identical; Down refused while a shelf life exists', async () => {
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    const up = await shape();
    expect(up).toMatchObject({ setting: 'inventory_setting', audit: 'inventory_setting_audit', functions: 2 });
    expect(up.columns).toContain('shelf_life_value:smallint,shelf_life_unit:text');
    expect(up.checks).toContain('item_master_shelf_life=CHECK');
    await runAuthoritativeMigrate(url(), h.schema);
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toBe(1);
    // The Up also applies later slices (e.g. 1.10); step them back so the Down below is 5.6's own.
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);

    // Down without 5.6 data: back to main's head exactly (items of the branch kept).
    const items = await h.count('SELECT count(*) AS n FROM item_master');
    await runAuthoritativeMigrateDown(url(), h.schema);
    expect(await latest()).toBe(BEFORE);
    const down = await shape();
    expect(down).toMatchObject({ setting: null, audit: null, functions: 0 });
    expect(down.columns).not.toContain('shelf_life');
    expect(down.checks).not.toContain('item_master_shelf_life');
    // Upgrade from 202612310160 with items present; a re-run and the shipped grants twice are no-ops.
    await runAuthoritativeMigrate(url(), h.schema);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect([await latest(), await shape(), await h.count('SELECT count(*) AS n FROM item_master')]).toEqual([MIGRATION, up, items]);
    expect(await h.count('SELECT count(*) AS n FROM item_master WHERE shelf_life_value IS NOT NULL OR shelf_life_unit IS NOT NULL')).toBe(0);

    // A shelf life set through the API: Down refuses and changes nothing; removed again, Down is clean.
    expect((await withCustomRoleColumns(h.admin, () => h.ok('Owner', 'PATCH', `/api/inventory/items/${f.cheese.id}`, { shelf_life_value: 2, shelf_life_unit: 'DAYS' }))).json())
      .toMatchObject({ shelf_life_value: 2, shelf_life_unit: 'DAYS' });
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({
      stderr: expect.stringMatching(/^error: Rollback of slice 5\.6 refused: inventory settings or item shelf life values exist$/m) });
    expect([await latest(), await shape()]).toEqual([MIGRATION, up]);
    await withCustomRoleColumns(h.admin, async () => {
      expect((await h.ok('Owner', 'GET', `/api/inventory/items/${f.cheese.id}`)).json()).toMatchObject({ shelf_life_value: 2, shelf_life_unit: 'DAYS' });
      await h.ok('Owner', 'PATCH', `/api/inventory/items/${f.cheese.id}`, { shelf_life_value: null, shelf_life_unit: null });
    });
    await runAuthoritativeMigrateDown(url(), h.schema);
    expect(await latest()).toBe(BEFORE);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    expect([await latest(), await shape()]).toEqual([MIGRATION, up]);
    // Leave the schema at the newest migration with the shipped grants for the tests that follow.
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 180_000);
});

describe('GET / PATCH /api/inventory/settings (contract 2, 4; D-1)', () => {
  it('no row -> the defaults (OFF); seen with production.batch.view (Kitchen) or item.edit; Cashier / Store Keeper without them 403', async () => {
    const defaults = { expiry_label_enabled: false, updated_at: null, updated_by: null };
    for (const who of ['Owner', 'Manager', 'Upper', 'Keeper']) expect([who, (await h.ok(who, 'GET', S)).json()]).toEqual([who, defaults]);
    expect(err(await h.call('Cashier', 'GET', S))).toEqual([403, 'FORBIDDEN']);
    expect(err(await h.call('Store', 'GET', S))).toEqual([403, 'FORBIDDEN']);
    expect(await h.count('SELECT count(*) AS n FROM inventory_setting')).toBe(0);
  });

  it('PATCH OFF while there is no row writes nothing; Kitchen / Store Keeper / Cashier 403; a bad body 400', async () => {
    expect((await h.ok('Manager', 'PATCH', S, { expiry_label_enabled: false })).json()).toEqual({ expiry_label_enabled: false, updated_at: null, updated_by: null });
    for (const who of ['Upper', 'Keeper', 'Store', 'Cashier']) expect([who, ...err(await h.call(who, 'PATCH', S, { expiry_label_enabled: true }))]).toEqual([who, 403, 'FORBIDDEN']);
    for (const body of [{}, { expiry_label_enabled: 'on' }, { expiry_label_enabled: true, other: 1 }]) {
      expect(err(await h.call('Owner', 'PATCH', S, body))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect([await h.count('SELECT count(*) AS n FROM inventory_setting'), await h.count('SELECT count(*) AS n FROM inventory_setting_audit')]).toEqual([0, 0]);
  });

  it('a concurrent first change (two requests): one row, one audit row, both answers ON', async () => {
    const answers = await Promise.all(['Owner', 'Manager'].map(who => h.call(who, 'PATCH', S, { expiry_label_enabled: true })));
    expect(answers.map(a => [a.statusCode, a.json().expiry_label_enabled])).toEqual([[200, true], [200, true]]);
    expect(await h.count('SELECT count(*) AS n FROM inventory_setting')).toBe(1);
    const audit = (await h.admin.query('SELECT actor_id, actor_role, before_data, after_data FROM inventory_setting_audit')).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ before_data: { expiry_label_enabled: false }, after_data: { expiry_label_enabled: true } });
    const row = (await h.admin.query('SELECT updated_by FROM inventory_setting')).rows[0];
    expect(audit[0].actor_id).toBe(row.updated_by);
  });

  it('ON / OFF by Owner and Manager: audited before / after with the stamped role and session; the same value writes nothing', async () => {
    const off = (await h.ok('Manager', 'PATCH', S, { expiry_label_enabled: false })).json();
    expect(off).toMatchObject({ expiry_label_enabled: false, updated_by: { id: user('Manager'), name: 'Manager Person' }, updated_at: expect.any(String) });
    const same = (await h.ok('Owner', 'PATCH', S, { expiry_label_enabled: false })).json();
    expect(same).toEqual(off);
    const on = (await h.ok('Owner', 'PATCH', S, { expiry_label_enabled: true })).json();
    expect(on).toMatchObject({ expiry_label_enabled: true, updated_by: { id: user('Owner') } });
    expect((await h.ok('Upper', 'GET', S)).json()).toEqual(on);
    const audit = (await h.admin.query(`SELECT actor_id, actor_role, session_id, before_data, after_data FROM inventory_setting_audit
      ORDER BY occurred_at, id`)).rows;
    expect(audit.slice(1).map(r => [r.actor_id, r.actor_role, r.before_data, r.after_data])).toEqual([
      [user('Manager'), 'MANAGER', { expiry_label_enabled: true }, { expiry_label_enabled: false }],
      [user('Owner'), 'OWNER', { expiry_label_enabled: false }, { expiry_label_enabled: true }],
    ]);
    expect(audit.every(r => typeof r.session_id === 'string')).toBe(true);
  });

  it('grants and triggers: stamped columns refused, no DELETE / TRUNCATE, the audit insert-only and naming the user of the change', async () => {
    const refused: [string, unknown[], RegExp][] = [
      ['UPDATE inventory_setting SET updated_at = now()', [], /permission denied/],
      ['UPDATE inventory_setting SET branch_id = $1', ['branch-x'], /permission denied/],
      ['DELETE FROM inventory_setting', [], /permission denied/],
      ['TRUNCATE inventory_setting_audit', [], /permission denied/],
      ['UPDATE inventory_setting_audit SET after_data = $1::jsonb', ['{}'], /permission denied/],
      ['DELETE FROM inventory_setting_audit', [], /permission denied/],
      [`INSERT INTO inventory_setting_audit (id, branch_id, actor_id, actor_role, before_data, after_data) VALUES ($1, 'branch-main', $2, 'OWNER', '{}', '{}')`,
        [randomUUID(), user('Owner')], /permission denied/],
      [`INSERT INTO inventory_setting_audit (id, branch_id, actor_id, before_data, after_data) VALUES ($1, 'branch-main', $2, '{}', '{}')`,
        [randomUUID(), user('Manager')], /names the user of the change/],
      [`INSERT INTO inventory_setting_audit (id, branch_id, actor_id, before_data, after_data) VALUES ($1, 'branch-main', $2, '[]', '{}')`,
        [randomUUID(), user('Owner')], /check constraint/],
      [`INSERT INTO inventory_setting (branch_id, expiry_label_enabled, updated_by) VALUES ('branch-other', true, $1)`, [user('Owner')], /ACTOR_INVALID/],
    ];
    for (const [sql, params, pattern] of refused) expect(await asRuntime(c => c.query(sql, params)), sql).toMatch(pattern);
    expect(await asRuntime(c => c.query(`INSERT INTO inventory_setting_audit (id, branch_id, actor_id, before_data, after_data)
      VALUES ($1, 'branch-main', $2, '{}', '{}')`, [randomUUID(), user('Owner')]))).toBeNull();
    // The schema owner too: the row keeps its branch and is never deleted; the audit never changes.
    expect(await asOwner(`UPDATE inventory_setting SET branch_id = 'branch-x'`)).toMatch(/belongs to one branch/);
    expect(await asOwner('DELETE FROM inventory_setting')).toMatch(/immutable/);
    expect(await asOwner('TRUNCATE inventory_setting CASCADE')).toMatch(/immutable/);
    expect(await asOwner(`UPDATE inventory_setting_audit SET after_data = '{}'`)).toMatch(/immutable/);
    expect(await asOwner('DELETE FROM inventory_setting_audit')).toMatch(/immutable/);
    expect(await asOwner('TRUNCATE inventory_setting_audit')).toMatch(/immutable/);
  });

  it('Down refuses (and changes nothing) while a setting row exists', async () => {
    // Later slices also touch item_master (10.4b: its amounts are numbers): the shape is that of 5.6, after they are stepped back.
    await runAuthoritativeMigrateDownTo(url(), h.schema, MIGRATION);
    const before = await shape();
    await expect(runAuthoritativeMigrateDown(url(), h.schema)).rejects.toMatchObject({
      stderr: expect.stringMatching(/^error: Rollback of slice 5\.6 refused: inventory settings or item shelf life values exist$/m) });
    expect([await latest(), await shape(), await h.count('SELECT count(*) AS n FROM inventory_setting')]).toEqual([MIGRATION, before, 1]);
    await runAuthoritativeMigrate(url(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 120_000);
});
