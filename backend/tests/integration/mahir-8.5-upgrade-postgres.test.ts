import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir 8.5 (contract AC-7), migration 202612310690_pos_delivery_time_limit: a fresh run, a second run that changes
 * nothing, Down / Up over a setting row made before it (it gets the start value 40, PKQ-229), the shipped grants
 * applied twice; the Down drops the column also after a limit was changed, and the next Up starts at 40 again.
 */
const h = createHarness('mahir85up');
const MIGRATION = '202612310690_pos_delivery_time_limit';
const URL = process.env.TEST_DATABASE_URL!;
const column = () => h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'pos_setting' AND column_name = 'delivery_limit_minutes'`, [h.schema]);
const applied = () => h.count('SELECT count(*) AS n FROM pgmigrations');
const settings = async () => (await h.ok('Manager', 'GET', '/api/pos/settings')).json();

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('Up, again, Down / Up', () => {
  it('fresh: the column is there, 40 for every branch and never empty; a second run is a no-op', async () => {
    expect(await column()).toBe(1);
    const shape = (await h.admin.query(`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'pos_setting' AND column_name = 'delivery_limit_minutes'`, [h.schema])).rows[0];
    expect(shape).toEqual({ is_nullable: 'NO', column_default: '40' });
    const before = await applied();
    await runAuthoritativeMigrate(URL, h.schema);
    expect(await applied()).toBe(before);
    expect(await settings()).toEqual({ late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 });
  });

  it('a setting row from before the migration gets 40 on the way up; the grants apply twice; then the limit is changed', async () => {
    expect((await h.ok('Manager', 'PATCH', '/api/pos/settings', { late_after_minutes: 22 }, 200)).json()).toEqual({ late_after_minutes: 22, car_service_enabled: false, delivery_limit_minutes: 40 });
    await runAuthoritativeMigrateDownTo(URL, h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(URL, h.schema);
    expect(await column()).toBe(0);
    expect((await h.admin.query(`SELECT late_after_minutes FROM pos_setting WHERE branch_id = 'branch-main'`)).rows).toEqual([{ late_after_minutes: 22 }]);
    await runAuthoritativeMigrate(URL, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await column()).toBe(1);
    expect((await h.admin.query(`SELECT late_after_minutes, delivery_limit_minutes FROM pos_setting WHERE branch_id = 'branch-main'`)).rows).toEqual([{ late_after_minutes: 22, delivery_limit_minutes: 40 }]);
    expect(await settings()).toEqual({ late_after_minutes: 22, car_service_enabled: false, delivery_limit_minutes: 40 });
    expect((await h.ok('Manager', 'PATCH', '/api/pos/settings', { delivery_limit_minutes: 45 }, 200)).json().delivery_limit_minutes).toBe(45);
  });

  it('the Down drops the column also with a changed limit; the next Up starts at 40 again; the audit rows stay', async () => {
    const audits = () => h.count(`SELECT count(*) AS n FROM pos_order_audit WHERE entity_type = 'SETTING'`);
    const before = await audits();
    await runAuthoritativeMigrateDownTo(URL, h.schema, MIGRATION);
    await runAuthoritativeMigrateDown(URL, h.schema);
    expect(await column()).toBe(0);
    await runAuthoritativeMigrate(URL, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await settings()).toEqual({ late_after_minutes: 22, car_service_enabled: false, delivery_limit_minutes: 40 });
    expect(await audits()).toBe(before);
    expect((await h.ok('Manager', 'PATCH', '/api/pos/settings', { delivery_limit_minutes: 30 }, 200)).json().delivery_limit_minutes).toBe(30);
  });
});
