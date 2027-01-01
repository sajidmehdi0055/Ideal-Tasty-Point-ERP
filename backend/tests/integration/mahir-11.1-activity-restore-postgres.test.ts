import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3 } from './helpers/pos3-fixtures.js';

/**
 * Mahir 11.1 (contract 13 point 9): a backup of a database with the activity log and real rows restores into an empty
 * database, as scripts/backup does it (pg_dump -Fc, pg_restore --no-owner), and the functions answer the same there.
 */
const run = promisify(execFile);
const url = process.env.TEST_DATABASE_URL!;
const h = createHarness('mahir111restore');
const f = pos3(h);
const database = `itp_restore_${uniq('x').replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
let folder = '';
let maintenance: Client;
const at = (name: string) => { const target = new URL(url); target.pathname = `/${name}`; return target.toString(); };

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  const { m } = await f.setUpMenu();
  await f.openShift('Cashier', m.counter, '5000');
  const order = await f.send('Cashier', f.dineIn([ITEM(m.burger, 2, '1700.00')], '1700.00'));
  await h.ok('Manager', 'POST', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Dost', expected_amount: '170' }, 201, { 'idempotency-key': key() });
  await h.ok('Manager', 'POST', '/api/pos/customers', { name: 'Nasreen', phone: '0321 4440001', credit_allowed: false, credit_limit: '0', birthday: '02-29', special_days: [{ name: 'Shaadi Raaz', day: '07-19' }] }, 201);
  folder = await mkdtemp(join(tmpdir(), 'itp-restore-'));
  maintenance = new Client({ connectionString: url });
  await maintenance.connect();
  await maintenance.query(`CREATE DATABASE ${database}`);
}, 240_000);
afterAll(async () => {
  await maintenance?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await maintenance?.end();
  if (folder) await rm(folder, { recursive: true, force: true });
  await h.tearDown();
});

it('dump, restore without an error, and the same page, counts, trail events and valid indexes', async () => {
  const file = join(folder, 'backup.dump');
  await run('pg_dump', ['-Fc', '-n', h.schema, '-d', url, '-f', file]);
  await run('pg_restore', ['--no-owner', '--no-privileges', '--exit-on-error', '-d', at(database), file], { maxBuffer: 16 * 1024 * 1024 });
  const copy = new Client({ connectionString: at(database) });
  await copy.connect();
  try {
    // One moment for both sides; no search_path is set, so the functions must find everything by their own.
    const [from, to] = [new Date(Date.now() - 86_400_000), new Date(Date.now() + 60_000)];
    const sections = ['ORDERS', 'SHIFTS', 'MENU', 'STOCK', 'PURCHASES', 'CUSTOMERS', 'ACCOUNTING', 'USERS'];
    const read = async (db: { query: Client['query'] }) => [
      (await db.query(`SELECT * FROM ${h.schema}.activity_log_page('branch-main', $1, $2, $3, NULL, NULL, false, NULL, NULL, NULL, NULL, 501)`, [from, to, sections])).rows,
      (await db.query(`SELECT * FROM ${h.schema}.activity_log_counts('branch-main', $1, $2, $3, NULL, NULL, NULL) ORDER BY section`, [from, to, sections])).rows,
      (await db.query(`SELECT e.* FROM ${h.schema}.pos_order o, ${h.schema}.activity_order_events('branch-main', o.id) e ORDER BY e.id`)).rows,
    ];
    const [here, there] = [await read(h.admin as never), await read(copy)];
    expect(here[0]!.length).toBeGreaterThan(10);
    expect(here[0]!.some((row: { entity_type: string }) => row.entity_type === 'DISCOUNT')).toBe(true);
    expect(there).toEqual(here);
    // Migration 0870: the days of a customer are hidden in the restored copy too.
    const made = there[0]!.find((row: { entity_type: string }) => row.entity_type === 'CUSTOMER') as { after_data: Record<string, unknown> };
    expect(made.after_data).toMatchObject({ name: 'Nasreen', birthday: '(hidden)', special_days: '(hidden)' });
    const indexes = async (db: { query: Client['query'] }) => (await db.query(`SELECT c.relname AS name, i.indisvalid AS valid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relnamespace = $1::regnamespace AND c.relname LIKE '%\\_activity\\_idx' ORDER BY 1`, [h.schema])).rows;
    expect(await indexes(copy)).toEqual(await indexes(h.admin as never));
    expect((await indexes(copy)).filter(row => row.valid)).toHaveLength(12);
  } finally { await copy.end(); }
}, 120_000);
