import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertOnlyDemoData, DemoLoadRefused, loadDemoData } from '../../src/data-import/demo-load.js';
import { DEMO_STAFF, seedDemoStaffPos } from '../../src/data-import/demo-staff-pos.js';
import { hashPassword, verifyPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

const execFileAsync = promisify(execFile);
const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');

/** Test-only value, generated per run; never a real password. */
const STAFF_PASSWORD = `demo-${randomUUID().slice(0, 12)}`;

describe('npm run demo:staff (fresh _test database, real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const demoName = `itp_staff_${suffix}_test`;
  const guardName = `itp_staffguard_${suffix}`;
  const urlFor = (database: string) => { const url = new URL(connectionString); url.pathname = `/${database}`; return url.toString(); };
  const server = new Pool({ connectionString, max: 1 });
  let demo: Pool;
  let ownerId = '';
  const runCli = (database: string, env: Record<string, string | undefined>, args = ['--owner', 'demo.owner']) =>
    execFileAsync(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'scripts/demo-staff-pos.ts', ...args], {
      cwd: resolve('.'), env: { ...process.env, DOTENV_CONFIG_PATH: '/nonexistent', DATABASE_URL: urlFor(database), AUTH_PASSWORD_MIN_LENGTH: '8', ...env },
    });
  const count = async (sql: string, values: unknown[] = []) => Number((await demo.query(sql, values)).rows[0].count);

  beforeAll(async () => {
    await server.query(`CREATE DATABASE ${demoName}`);
    await server.query(`CREATE DATABASE ${guardName}`);
    await runAuthoritativeMigrate(urlFor(demoName), 'public');
    demo = new Pool({ connectionString: urlFor(demoName), max: 4 });
    ownerId = randomUUID();
    await demo.query(
      `INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
       VALUES ($1, 'demo.owner', 'Demo Owner', 'OWNER', 'branch-main', $2, false),
              ($3, 'demo.manager', 'Demo Manager', 'MANAGER', 'branch-main', $2, false)`,
      [ownerId, await hashPassword('owner-password-1'), randomUUID()],
    );
  }, 60_000);
  afterAll(async () => {
    await demo?.end();
    // Only the two databases this test created a moment ago (random names) are removed.
    for (const name of [demoName, guardName]) {
      if (name.includes(suffix)) await server.query(`DROP DATABASE IF EXISTS ${name}`);
    }
    await server.end();
  });

  it('the command refuses a database whose name does not end in _demo or _test, and changes nothing', async () => {
    const run = runCli(guardName, { DEMO_STAFF_PASSWORD: STAFF_PASSWORD });
    await expect(run).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining(`Refused: the database "${guardName}" does not end in _demo or _test`) });
    const guard = new Pool({ connectionString: urlFor(guardName), max: 1 });
    try {
      expect(Number((await guard.query(`SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`)).rows[0].count)).toBe(0);
    } finally {
      await guard.end();
    }
  });

  it('the command refuses a missing or short DEMO_STAFF_PASSWORD without printing it', async () => {
    await expect(runCli(demoName, { DEMO_STAFF_PASSWORD: undefined })).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('DEMO_STAFF_PASSWORD is not set') });
    const short = runCli(demoName, { DEMO_STAFF_PASSWORD: 'short7x' });
    await expect(short).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('shorter than 8 characters') });
    await expect(short).rejects.not.toMatchObject({ stderr: expect.stringContaining('short7x') });
    await expect(runCli(demoName, { DEMO_STAFF_PASSWORD: STAFF_PASSWORD }, ['--owner'])).rejects.toMatchObject({ code: 1 });
    expect(await count('SELECT count(*) FROM app_user')).toBe(2);
  });

  it('refuses a user who is not an active Owner, and a database without the demo kitchens (demo:load not run)', async () => {
    const options = { pool: demo, password: STAFF_PASSWORD, passwordMinLength: 8 };
    await expect(seedDemoStaffPos({ ...options, ownerUsername: 'demo.manager' })).rejects.toThrow(DemoLoadRefused);
    await expect(seedDemoStaffPos({ ...options, ownerUsername: 'nobody' })).rejects.toThrow(DemoLoadRefused);
    await expect(seedDemoStaffPos({ ...options, ownerUsername: 'demo.owner' })).rejects.toThrow(/Run npm run demo:load -- --owner demo.owner first/);
    expect(await count('SELECT count(*) FROM app_user')).toBe(2);
    expect(await count('SELECT count(*) FROM pos_department')).toBe(0);
  });

  it('after demo:load: seeds 30 staff with their roles and links, and the POS data, all audited as the Owner', async () => {
    await loadDemoData({ pool: demo, ownerUsername: 'demo.owner', dataDir: resolve('demo-data') });
    const lines: string[] = [];
    const result = await seedDemoStaffPos({ pool: demo, ownerUsername: 'demo.owner', password: STAFF_PASSWORD, passwordMinLength: 8, log: line => lines.push(line) });
    expect(result.users).toHaveLength(30);
    expect(result.users.every(user => user.created)).toBe(true);
    expect(lines[0]).toMatch(/as Owner "demo.owner"/);

    const roles = Object.fromEntries((await demo.query<{ role: string; n: number }>(
      `SELECT role, count(*)::int AS n FROM app_user WHERE username <> ALL($1) GROUP BY role`, [['demo.owner', 'demo.manager']],
    )).rows.map(row => [row.role, row.n]));
    expect(roles).toEqual({ MANAGER: 3, CASHIER: 8, STORE_KEEPER: 4, KITCHEN: 6, PURCHASER: 3, STATION: 6 });
    expect(await count(`SELECT count(*) FROM app_user WHERE role = 'OWNER'`)).toBe(1);

    const staff = (await demo.query<{ username: string; role: string; password_hash: string; must_change_password: boolean; active: boolean; branch_id: string;
      kitchen_type: string | null; department: string | null }>(
      `SELECT u.username, u.role, u.password_hash, u.must_change_password, u.active, u.branch_id, l.location_type AS kitchen_type, d.name AS department
       FROM app_user u LEFT JOIN stock_location l ON l.id = u.kitchen_location_id LEFT JOIN pos_department d ON d.id = u.pos_department_id
       WHERE u.username = ANY($1) ORDER BY u.username`, [DEMO_STAFF.map(person => person.username)],
    )).rows;
    expect(staff).toHaveLength(30);
    for (const user of staff) {
      expect(user).toMatchObject({ must_change_password: true, active: true, branch_id: 'branch-main' });
      expect(user.kitchen_type).toBe(user.role === 'KITCHEN' ? 'KITCHEN' : null);
      expect(user.department !== null).toBe(user.role === 'STATION');
    }
    expect(new Set(staff.filter(user => user.role === 'STATION').map(user => user.department)).size).toBe(6);
    expect(await verifyPassword(STAFF_PASSWORD, staff[0]!.password_hash)).toBe(true);
    expect(staff.some(user => user.password_hash.includes(STAFF_PASSWORD))).toBe(false);
    expect(await count(`SELECT count(*) FROM identity_audit WHERE event_type = 'USER_CREATED' AND actor_user_id = $1`, [ownerId])).toBe(30);

    const pos = (await demo.query(`SELECT
      (SELECT count(*) FROM pos_department)::int AS departments, (SELECT count(*) FROM pos_counter)::int AS counters,
      (SELECT count(*) FROM pos_table)::int AS tables, (SELECT count(*) FROM menu_category)::int AS categories,
      (SELECT count(*) FROM menu_item WHERE kind = 'ITEM')::int AS items, (SELECT count(*) FROM menu_item_size)::int AS sizes,
      (SELECT count(*) FROM menu_addon_group)::int AS addon_groups, (SELECT count(*) FROM menu_addon)::int AS addons,
      (SELECT count(*) FROM menu_item_addon_group)::int AS addon_links,
      (SELECT count(*) FROM pos_delivery_area)::int AS areas, (SELECT count(*) FROM pos_rider)::int AS riders,
      (SELECT count(*) FROM pos_customer WHERE credit_allowed AND credit_limit > 0)::int AS credit_customers,
      (SELECT count(*) FROM pos_customer WHERE NOT credit_allowed AND note LIKE 'Address: %, Karachi')::int AS address_customers,
      (SELECT string_agg(name, ',' ORDER BY sort_order, name) FROM pos_payment_method)::text AS methods`)).rows[0];
    expect(pos).toMatchObject({
      departments: 6, counters: 3, tables: 10, categories: 7, items: 30, addon_groups: 2, addons: 6, areas: 5, riders: 6, credit_customers: 5, address_customers: 200,
      methods: 'Cash,Card,JazzCash,Easypaisa,Credit (udhaar)',
    });
    expect(pos.sizes).toBeGreaterThan(30);
    expect(pos.addon_links).toBeGreaterThan(0);
    expect(await count('SELECT count(*) FROM menu_audit WHERE actor_id = $1', [ownerId])).toBeGreaterThan(0);
  }, 120_000);

  it('a second run (the npm command) creates nothing new, prints the staff table, and never prints the password', async () => {
    const snapshot = async () => (await demo.query(`SELECT (SELECT count(*) FROM app_user)::int AS users, (SELECT count(*) FROM pos_department)::int AS d,
      (SELECT count(*) FROM pos_counter)::int AS c, (SELECT count(*) FROM pos_table)::int AS t, (SELECT count(*) FROM menu_category)::int AS mc,
      (SELECT count(*) FROM menu_item)::int AS mi, (SELECT count(*) FROM menu_item_size)::int AS ms, (SELECT count(*) FROM menu_addon)::int AS ma,
      (SELECT count(*) FROM pos_delivery_area)::int AS a, (SELECT count(*) FROM pos_rider)::int AS r, (SELECT count(*) FROM pos_customer)::int AS cu,
      (SELECT count(*) FROM pos_payment_method)::int AS pm, (SELECT count(*) FROM identity_audit)::int AS ia,
      (SELECT count(*) FROM menu_audit)::int AS mau, (SELECT count(*) FROM pos_money_audit)::int AS pma`)).rows[0];
    const before = await snapshot();
    const { stdout, stderr } = await runCli(demoName, { DEMO_STAFF_PASSWORD: STAFF_PASSWORD });
    expect(await snapshot()).toEqual(before);
    expect(stdout).toContain('user: 0 new, 30 already existed');
    expect(stdout).toContain('item: 0 new, 30 already existed');
    expect(stdout).toMatch(/ali\.raza\s+Ali Raza\s+MANAGER\s+already existed/);
    expect(stdout).toMatch(/screen\.bbq\s+BBQ Screen\s+STATION/);
    expect(`${stdout}${stderr}`).not.toContain(STAFF_PASSWORD);
  }, 60_000);

  it('demo:load still accepts the database afterwards (the seed adds no item, location, supplier, unit or brand)', async () => {
    await expect(assertOnlyDemoData(demo, demoName, resolve('demo-data'))).resolves.toBeUndefined();
  });
});
