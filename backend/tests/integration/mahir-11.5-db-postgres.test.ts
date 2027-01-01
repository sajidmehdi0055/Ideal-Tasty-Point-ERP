import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import { pushDeviceSql } from '../../src/notifications/persistence/push-device-sql.js';
import { PgIdentityTransaction } from '../../src/identity/persistence/pg-identity-repository.js';
import { runInSharedTransaction } from '../../src/inventory/persistence/transaction.js';
import { PgPosRepository } from '../../src/pos/persistence/pg-pos-repository.js';
import { PgPosRiderRepository } from '../../src/pos/persistence/pg-pos-rider-repository.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { createHarness } from './helpers/pos2-harness.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';
import { ITEM, key, pos3 } from './helpers/pos3-fixtures.js';

/**
 * Mahir 11.5 (docs/engineering/mahir-11.5-staff-contract.md 2, 3, 5): what the database itself holds, as the runtime role and
 * without the service: who may write, links, dates, audit, leaving in one transaction with POS and Identity, Up over real rows,
 * Down, and a backup that restores.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const MIGRATION = '202612310900_staff_record';
const url = process.env.TEST_DATABASE_URL!;
const h = createHarness('mahir115');
const f = pos3(h);
const rows = async (sql: string, params: unknown[] = []) => (await h.admin.query(sql, params)).rows as Json[];
const run = (sql: string, params: unknown[] = []) => h.runtime.query(sql, params);
const DAY = "(clock_timestamp() AT TIME ZONE 'Asia/Karachi')::date";
const activity = () => rows(`SELECT * FROM activity_log ORDER BY source, id`);
const id = (who: string) => h.users[who]!.id;
let ctx: Record<string, AuthContext>;
let position = '';
const ids: Record<string, string> = {};
let activityBefore: Json[] = [];

async function addStaff(actor: string, values: Json = {}): Promise<string> {
  const row: Json = { id: randomUUID(), branch_id: 'branch-main', name: 'Ali Raza', phone: '0300-0000101', position_id: position, joined_on: '2025-03-01',
    request_key: key(), request_hash: 'a'.repeat(64), created_by: id(actor), ...values };
  const names = Object.keys(row);
  await run(`INSERT INTO staff_member (${names.join(', ')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(', ')})`, names.map(n => row[n]));
  return row.id as string;
}
const change = (staff: string, actor: string, set: string) => run(`UPDATE staff_member SET ${set}, updated_by = $2 WHERE id = $1`, [staff, id(actor)]);
const refused = (work: Promise<unknown>, message: RegExp) => expect(work).rejects.toThrow(message);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Gone', 'CASHIER');
  await h.addUser('Owner2', 'OWNER');
  await h.addUser('Other', 'MANAGER', { branch: 'branch-two' });
  const { m } = await f.setUpMenu();
  await h.addUser('Screen', 'STATION', { department: (await rows('SELECT id FROM pos_department LIMIT 1'))[0]!.id });
  await f.openShift('Cashier', m.counter, '5000');
  await f.send('Cashier', f.dineIn([ITEM(m.burger, 2, '1700.00')], '1700.00'));
  for (const name of ['Babar', 'Bilal']) ids[name] = (await h.ok('Manager', 'POST', '/api/pos/riders', { name, phone: '0300-0000102' })).json().id;
  for (const name of ['Kashif', 'Waseem']) ids[name] = (await h.ok('Manager', 'POST', '/api/pos/waiters', { name })).json().id;
  // UI Counter 7: an order that was out with Babar and was put in Due; his hand-over ended as DUE, the customer owes it.
  const order = (await f.send('Cashier', f.delivery([ITEM(m.burger, 1, '850.00')], '850.00'))).id as string;
  await h.ok('Cashier', 'POST', `/api/pos/riders/${ids.Babar}/handovers`, { order_ids: [order], change_amount: '0', confirm_not_ready: true }, 201, { 'idempotency-key': key() });
  await h.ok('Cashier', 'POST', `/api/pos/orders/${order}/due`, {}, 200);
  // "main before this slice": the program of today writes the real rows (it needs the newest schema: UI Counter 8 reads 0950's columns),
  // then the schema goes back to 0870 and the migration runs over them (no further back: the Downs of 0850 and 0860 refuse once a chart
  // of accounts or an approved wastage exists).
  await runAuthoritativeMigrateDownTo(url, h.schema, MIGRATION);
  await runAuthoritativeMigrateDown(url, h.schema);
  activityBefore = await activity();
  expect((await rows('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1'))[0]!.name).toBe('202612310870_activity_hide_customer_days');
  await runAuthoritativeMigrate(url, h.schema);
  await applyRuntimeGrants(h.admin, h.role, h.schema);
  position = (await rows(`SELECT id FROM staff_position WHERE branch_id = 'branch-main' AND name = 'Rider'`))[0]!.id;
  ctx = Object.fromEntries(await Promise.all(['Owner', 'Manager'].map(async who => [who, await h.contextOf(id(who))])));
}, 300_000);
afterAll(() => h.tearDown());

describe('Up over real rows', () => {
  it('eleven names per branch, both codes for the Manager only, and every activity row as before', async () => {
    expect((await rows('SELECT branch_id, count(*)::int AS n FROM staff_position GROUP BY 1 ORDER BY 1'))).toEqual([{ branch_id: 'branch-main', n: 11 }, { branch_id: 'branch-two', n: 11 }]);
    expect(await rows(`SELECT role, permission_code AS code FROM role_permission WHERE permission_code LIKE 'staff.%' ORDER BY 2`))
      .toEqual([{ role: 'MANAGER', code: 'staff.manage' }, { role: 'MANAGER', code: 'staff.view' }]);
    expect(activityBefore.length).toBeGreaterThan(10);
    expect(await activity()).toEqual(activityBefore);
    await run(`SELECT staff_seed_positions('branch-main')`);
    expect(await h.count('SELECT count(*) AS n FROM staff_position')).toBe(22);
  });
});

describe('what the runtime role cannot write', () => {
  it('only an active Owner or Manager of the branch writes', async () => {
    await refused(addStaff('Cashier'), /STAFF_ACTOR/);
    await refused(addStaff('Other'), /STAFF_ACTOR/);
    await refused(run('INSERT INTO staff_position (id, branch_id, name, created_by) VALUES ($1, $2, $3, $4)', [randomUUID(), 'branch-main', 'Driver', id('Cashier')]), /STAFF_ACTOR/);
    // Without a creator a position is a starting one: only the seed function writes it.
    await refused(run('UPDATE staff_position SET name = $2, updated_by = NULL WHERE id = $1', [position, 'X']), /STAFF_ACTOR/);
  });

  it('dates, position, phone', async () => {
    await refused(addStaff('Manager', { joined_on: '2999-01-01' }), /STAFF_DATE_FUTURE/);
    await refused(addStaff('Manager', { phone: '12' }), /staff_member_phone_check/);
    const other = (await rows(`SELECT id FROM staff_position WHERE branch_id = 'branch-two' LIMIT 1`))[0]!.id;
    await refused(addStaff('Manager', { position_id: other }), /STAFF_POSITION_CLOSED/);
    const staff = await addStaff('Manager', { name: 'Dates' });
    await refused(change(staff, 'Manager', `left_on = '2025-02-28'`), /staff_member_dates/);
    await refused(change(staff, 'Manager', `left_on = ${DAY} + 1`), /STAFF_DATE_FUTURE/);
    const guard = (await rows(`SELECT id FROM staff_position WHERE branch_id = 'branch-main' AND name = 'Guard'`))[0]!.id;
    await run('UPDATE staff_position SET active = false, updated_by = $2 WHERE id = $1', [guard, id('Manager')]);
    await refused(change(staff, 'Manager', `position_id = '${guard}'`), /STAFF_POSITION_CLOSED/);
    await refused(run('UPDATE staff_position SET name = $2, updated_by = $3 WHERE id = $1', [guard, 'rider', id('Manager')]), /staff_position_name_unique/);
  });

  it('a position without a creator comes from the seeding function only; a change that does not name who made it is refused, not put on the one before; no control character in a note', async () => {
    await refused(run('INSERT INTO staff_position (id, branch_id, name) VALUES ($1, $2, $3)', [randomUUID(), 'branch-main', 'Nobody']), /STAFF_ACTOR/);
    const staff = await addStaff('Owner', { name: 'Unnamed change' });
    const audits = () => h.count('SELECT count(*) AS n FROM staff_audit');
    const before = await audits();
    await refused(run(`UPDATE staff_member SET note = 'x' WHERE id = $1`, [staff]), /STAFF_ACTOR/);
    await run(`UPDATE staff_position SET name = 'Rider', updated_by = $2 WHERE id = $1`, [position, id('Owner')]);
    await refused(run(`UPDATE staff_position SET name = 'Raider' WHERE id = $1`, [position]), /STAFF_ACTOR/);
    expect(await audits()).toBe(before);
    // The same person again is named, so it is a change of his.
    await change(staff, 'Owner', `note = 'ok'`);
    await refused(run('UPDATE staff_member SET note = $2, updated_by = $3 WHERE id = $1', [staff, 'a\nb', id('Owner')]), /staff_member_note_check/);
    await run(`SELECT staff_seed_positions('branch-new')`);
    expect(await h.count(`SELECT count(*) AS n FROM staff_position WHERE branch_id = 'branch-new'`)).toBe(11);
  });

  it('phone and joining date may be unknown; leaving works without a joining date', async () => {
    const staff = await addStaff('Manager', { name: 'Safai Wala', phone: null, joined_on: null });
    await refused(change(staff, 'Manager', `left_on = '1949-12-31'`), /staff_member_left_on_check/);
    await refused(change(staff, 'Manager', `left_on = ${DAY} + 1`), /STAFF_DATE_FUTURE/);
    await change(staff, 'Manager', `left_on = '2025-02-28'`);
    await refused(change(staff, 'Manager', `joined_on = '2025-03-01'`), /staff_member_dates/);
    expect(await rows('SELECT phone, joined_on, left_on::text AS left_on FROM staff_member WHERE id = $1', [staff])).toEqual([{ phone: null, joined_on: null, left_on: '2025-02-28' }]);
  });

  it('a login is linked by an Owner only, never a department screen, never of another branch; every entry has one staff member', async () => {
    await refused(addStaff('Manager', { user_id: id('Cashier') }), /STAFF_LOGIN_OWNER_ONLY/);
    await refused(addStaff('Owner', { user_id: id('Screen') }), /STAFF_LOGIN_INVALID/);
    await refused(addStaff('Owner', { user_id: id('Other') }), /STAFF_LOGIN_INVALID/);
    ids.cashier = await addStaff('Owner', { name: 'Cashier Person', user_id: id('Cashier'), waiter_id: ids.Waseem });
    await refused(change(ids.cashier, 'Manager', 'user_id = NULL'), /STAFF_LOGIN_OWNER_ONLY/);
    await refused(addStaff('Owner', { user_id: id('Cashier') }), /staff_member_user_unique/);
    await refused(addStaff('Manager', { waiter_id: ids.Waseem }), /staff_member_waiter_unique/);
    await refused(addStaff('Manager', { rider_id: randomUUID() }), /staff_member_rider/);
  });

  it('two people linking the same rider at once: one of them', async () => {
    const answers = await Promise.allSettled([addStaff('Manager', { rider_id: ids.Bilal }), addStaff('Owner', { rider_id: ids.Bilal })]);
    expect(answers.map(a => a.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('no delete, no truncate, no audit row of its own, no stamped column', async () => {
    for (const table of ['staff_member', 'staff_position', 'staff_audit']) {
      await refused(run(`DELETE FROM ${table}`), /permission denied/);
      await refused(run(`TRUNCATE ${table}`), /permission denied/);
      await refused(h.admin.query(`DELETE FROM ${table}`), /is refused/);
      await refused(h.admin.query(`TRUNCATE ${table} CASCADE`), /is refused/);
    }
    await refused(h.admin.query(`UPDATE staff_audit SET action = 'UPDATE'`), /is refused/);
    await refused(run('SELECT * FROM staff_audit'), /permission denied/);
    await refused(run(`INSERT INTO staff_audit (branch_id) VALUES ('branch-main')`), /permission denied/);
    await refused(run('UPDATE staff_member SET version = 9'), /permission denied/);
    await refused(run(`UPDATE staff_member SET branch_id = 'branch-two'`), /permission denied/);
  });
});

describe('leaving and coming back (PKQ-387)', () => {
  it('nobody marks himself; a Manager does not mark an Owner', async () => {
    const own = await addStaff('Owner', { name: 'Manager Person', user_id: id('Manager') });
    const owner = await addStaff('Owner', { name: 'Owner Person', user_id: id('Owner') });
    await refused(change(own, 'Manager', `left_on = ${DAY}`), /STAFF_SELF/);
    await refused(change(owner, 'Owner', `left_on = ${DAY}`), /STAFF_SELF/);
    await refused(change(owner, 'Manager', `left_on = ${DAY}`), /STAFF_OWNER_RECORD/);
    // The date of an Owner who left is the same rule.
    const gone = await addStaff('Owner', { name: 'Owner Two Person', user_id: id('Owner2') });
    await change(gone, 'Owner', `left_on = ${DAY}`);
    await refused(change(gone, 'Manager', `left_on = ${DAY} - 1`), /STAFF_OWNER_RECORD/);
    await change(gone, 'Manager', `note = 'Chabi wapas ki'`);
  });

  it('"left" without switching off his rider or waiter is refused at COMMIT', async () => {
    ids.babar = await addStaff('Manager', { name: 'Babar Hussain', rider_id: ids.Babar, waiter_id: ids.Kashif });
    await refused(change(ids.babar, 'Manager', `left_on = ${DAY}`), /STAFF_LEFT_STILL_ON/);
  });

  /** The order of contract 3, with the modules' own code: staff row, login, waiter, rider. */
  const leave = (staff: string, who: 'Owner' | 'Manager', login: string | null, after?: () => Promise<void>) =>
    runInSharedTransaction(h.runtime, async client => {
      await client.query(`UPDATE staff_member SET left_on = ${DAY}, updated_by = $2 WHERE id = $1`, [staff, id(who)]);
      if (login) {
        const tx = new PgIdentityTransaction(client, pushDeviceSql);
        await tx.lockUser(login);
        await tx.updateUser(login, { active: false }, new Date());
        await tx.revokeUserSessions(login, 'USER_DEACTIVATED', new Date());
      }
      const links = (await client.query('SELECT rider_id, waiter_id FROM staff_member WHERE id = $1', [staff])).rows[0] as Json;
      if (links.waiter_id) await new PgPosRepository(h.runtime).updateSetup('WAITER', links.waiter_id, { active: false }, ctx[who]!);
      if (links.rider_id) await new PgPosRiderRepository(h.runtime).patchRider(links.rider_id, { active: false }, ctx[who]!, { settledOnly: true });
      await after?.();
    }, { liveDataBulk: false });
  const state = async () => ({
    staff: (await rows('SELECT left_on IS NOT NULL AS gone FROM staff_member WHERE id = ANY($1) ORDER BY name', [[ids.babar, ids.gone]])).map(r => r.gone),
    rider: (await rows('SELECT active FROM pos_rider WHERE id = $1', [ids.Babar]))[0]!.active,
    waiter: (await rows('SELECT active FROM pos_waiter WHERE id = $1', [ids.Kashif]))[0]!.active,
    login: (await rows('SELECT active FROM app_user WHERE id = $1', [id('Gone')]))[0]!.active,
    sessions: await h.count('SELECT count(*) AS n FROM user_session WHERE user_id = $1 AND revoked_at IS NULL', [id('Gone')]),
    audits: await h.count('SELECT count(*) AS n FROM pos_money_audit') + await h.count('SELECT count(*) AS n FROM staff_audit') + await h.count('SELECT count(*) AS n FROM menu_audit'),
  });

  it('one transaction over Staff, Identity and POS: all or nothing', async () => {
    ids.gone = await addStaff('Owner', { name: 'Gone Person', user_id: id('Gone') });
    const before = await state();
    expect(before).toMatchObject({ staff: [false, false], rider: true, waiter: true, login: true, sessions: 1 });
    // A refusal at the very end (as a rider who still has orders out) undoes the record, the login, the sessions and the waiter.
    await refused(leave(ids.babar!, 'Owner', id('Gone'), () => Promise.reject(new Error('RIDER_NOT_SETTLED'))), /RIDER_NOT_SETTLED/);
    expect(await state()).toEqual(before);
    // His one hand-over is DUE: settled for POS, and the check at COMMIT agrees.
    expect(await rows('SELECT status FROM pos_rider_handover WHERE rider_id = $1', [ids.Babar])).toEqual([{ status: 'DUE' }]);
    await leave(ids.babar!, 'Manager', null);
    await leave(ids.gone, 'Owner', id('Gone'));
    expect(await state()).toMatchObject({ staff: [true, true], rider: false, waiter: false, login: false, sessions: 0 });
    expect((await h.call('Gone', 'GET', '/api/pos/start')).statusCode).toBe(401);
  });

  it('the links of someone who left stay; back and left again; the rider switched on elsewhere does not touch the record', async () => {
    await refused(change(ids.babar!, 'Manager', 'rider_id = NULL'), /STAFF_LEFT_LINKS/);
    await refused(change(ids.babar!, 'Manager', 'left_on = NULL, rider_id = NULL'), /STAFF_LEFT_LINKS/);
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${ids.Babar}`, { active: true });
    await change(ids.babar!, 'Manager', `note = 'Chabi wapas ki'`);
    await change(ids.babar!, 'Manager', 'left_on = NULL');
    expect((await rows('SELECT left_on, version FROM staff_member WHERE id = $1', [ids.babar]))[0]).toEqual({ left_on: null, version: 4 });
  });

  it('the activity shows it in Users, with names, without the phone; an unchanged save writes nothing', async () => {
    await change(ids.babar!, 'Manager', `phone = '0300-9999999'`);
    await change(ids.babar!, 'Manager', `phone = '0300-9999999'`);
    const page = (await run(`SELECT * FROM activity_log_page('branch-main', now() - interval '1 hour', now() + interval '1 minute', ARRAY['USERS'], NULL, NULL, false, NULL, ARRAY[$1]::uuid[], NULL, NULL, 50)`, [ids.babar])).rows as Json[];
    expect(page.map(r => [r.entity_type, r.action, r.kind, r.actor_role])).toEqual([['STAFF', 'UPDATE', 'CHANGE', 'MANAGER'], ['STAFF', 'BACK', 'CHANGE', 'MANAGER'],
      ['STAFF', 'UPDATE', 'CHANGE', 'MANAGER'], ['STAFF', 'LEFT', 'CHANGE', 'MANAGER'], ['STAFF', 'CREATE', 'CREATE', 'MANAGER']]);
    expect(page[0]!.after_data).toMatchObject({ name: 'Babar Hussain', phone: '(hidden)', phone_changed: true, position_name: 'Rider', rider_name: 'Babar', waiter_name: 'Kashif', login_name: null });
    expect(page.filter(r => r.after_data.phone_changed)).toHaveLength(1);
    expect(JSON.stringify(page)).not.toMatch(/0300-/);
    expect(await h.count(`SELECT count(*) AS n FROM activity_log WHERE source = 'staff_audit' AND entity_type = 'STAFF_POSITION'`)).toBe(1);
  });
});

describe('backup, Down', () => {
  it('a backup with staff rows restores into an empty database with the same rows', async () => {
    const database = `itp_restore115_${randomUUID().slice(0, 8)}`;
    const folder = await mkdtemp(join(tmpdir(), 'itp-115-'));
    const maintenance = new Client({ connectionString: url });
    await maintenance.connect();
    const target = new URL(url);
    target.pathname = `/${database}`;
    const copy = new Client({ connectionString: target.toString() });
    try {
      await maintenance.query(`CREATE DATABASE ${database}`);
      const file = join(folder, 'b.dump');
      await promisify(execFile)('pg_dump', ['-Fc', '-n', h.schema, '-d', url, '-f', file]);
      await promisify(execFile)('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '-d', target.toString(), file], { maxBuffer: 16 * 1024 * 1024 });
      await copy.connect();
      for (const table of ['staff_member', 'staff_position', 'staff_audit', 'activity_log']) {
        const sql = `SELECT to_jsonb(t) AS r FROM ${h.schema}.${table} t ORDER BY id::text, 1::text`;
        const here = await rows(sql);
        expect(here.length).toBeGreaterThan(0);
        expect([table, (await copy.query(sql)).rows]).toEqual([table, here]);
      }
    } finally {
      await copy.end();
      await maintenance.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await maintenance.end();
      await rm(folder, { recursive: true, force: true });
    }
  }, 120_000);

  it('the Down refuses while staff rows exist and changes nothing', async () => {
    await runAuthoritativeMigrateDownTo(url, h.schema, MIGRATION);
    const before = await rows('SELECT to_jsonb(s) AS r FROM staff_member s ORDER BY id');
    await refused(runAuthoritativeMigrateDown(url, h.schema), /Rollback of slice 11\.5 refused/);
    expect(await rows('SELECT to_jsonb(s) AS r FROM staff_member s ORDER BY id')).toEqual(before);
    expect(await h.count(`SELECT count(*) AS n FROM role_permission WHERE permission_code LIKE 'staff.%'`)).toBe(2);
  });

  it('unused, the Down leaves the schema of before; a held permission or a changed position refuses it; Up again works', async () => {
    const empty = createHarness('mahir115down');
    await empty.setUp();
    await runAuthoritativeMigrateDownTo(url, empty.schema, MIGRATION);
    try {
      const view = async () => (await empty.admin.query(`SELECT pg_get_viewdef('activity_log'::regclass) AS v`)).rows[0].v as string;
      const leftovers = async () => (await empty.admin.query(`SELECT (SELECT count(*)::int FROM pg_class WHERE relnamespace = $1::regnamespace AND relname LIKE 'staff\\_%')
        + (SELECT count(*)::int FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname LIKE 'staff\\_%') AS n`, [empty.schema])).rows[0].n as number;
      const withStaff = await view();
      const owner = (await empty.admin.query(`SELECT id FROM app_user WHERE role = 'OWNER' LIMIT 1`)).rows[0].id as string;
      await empty.admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'staff.view', 'DENY', $1)`, [owner]);
      await refused(runAuthoritativeMigrateDown(url, empty.schema), /Rollback of slice 11\.5 refused/);
      await empty.admin.query(`DELETE FROM user_permission_override WHERE permission_code = 'staff.view'`);
      await runAuthoritativeMigrateDown(url, empty.schema);
      expect(await leftovers()).toBe(0);
      const without = await view();
      expect(without).not.toContain('staff_audit');
      expect(withStaff.startsWith(without.replace(/;\s*$/, ''))).toBe(true);
      await runAuthoritativeMigrate(url, empty.schema);
      await runAuthoritativeMigrateDownTo(url, empty.schema, MIGRATION);
      expect(await view()).toBe(withStaff);
      await empty.admin.query(`UPDATE staff_position SET active = false, updated_by = $1 WHERE name = 'Guard'`, [owner]);
      await refused(runAuthoritativeMigrateDown(url, empty.schema), /Rollback of slice 11\.5 refused/);
    } finally { await empty.tearDown(); }
  }, 240_000);
});
