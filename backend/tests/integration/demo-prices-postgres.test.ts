import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DemoLoadRefused, loadDemoData } from '../../src/data-import/demo-load.js';
import { loadDemoPrices } from '../../src/data-import/demo-prices.js';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { runAuthoritativeMigrate } from './helpers/migrate-cli.js';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real PostgreSQL integration tests');
const dataDir = resolve('demo-data');

/** PKQ-326: guessed prices only on a demo database, only where there is none, through the item service. */
describe('npm run demo:prices (real PostgreSQL)', () => {
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const [demoName, realName] = [`itp_prices_${suffix}_demo`, `itp_prices_${suffix}`];
  const urlFor = (database: string) => { const url = new URL(connectionString); url.pathname = `/${database}`; return url.toString(); };
  const server = new Pool({ connectionString, max: 1 });
  let demo: Pool;

  beforeAll(async () => {
    await server.query(`CREATE DATABASE ${demoName}`);
    await runAuthoritativeMigrate(urlFor(demoName), 'public');
    demo = new Pool({ connectionString: urlFor(demoName), max: 4 });
    await demo.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash, must_change_password)
      VALUES ($1, 'demo.owner', 'Demo Owner', 'OWNER', 'branch-main', $3, false), ($2, 'demo.manager', 'Demo Manager', 'MANAGER', 'branch-main', $3, false)`,
    [randomUUID(), randomUUID(), await hashPassword('owner-password-1')]);
  }, 60_000);
  afterAll(async () => {
    await demo?.end();
    for (const name of [demoName, realName]) if (name.includes(suffix)) await server.query(`DROP DATABASE IF EXISTS ${name}`);
    await server.end();
  });
  const load = (ownerUsername = 'demo.owner') => loadDemoPrices({ pool: demo, ownerUsername, dataDir });
  const priced = async () => Number((await demo.query('SELECT count(*) FROM item_master WHERE default_price IS NOT NULL')).rows[0].count);

  it('needs the demo items and an Owner', async () => {
    await expect(load()).rejects.toThrow(DemoLoadRefused);
    await loadDemoData({ pool: demo, ownerUsername: 'demo.owner', dataDir });
    await expect(load('demo.manager')).rejects.toThrow('not an active Owner');
    expect(await priced()).toBe(0);
  }, 60_000);

  it('stops before the first price when an item has another unit', async () => {
    const unit = `(SELECT id FROM uom_master WHERE name = 'GRAM')`;
    const old = (await demo.query(`SELECT base_uom_id FROM item_master WHERE item_name = 'Garbage Bags'`)).rows[0].base_uom_id;
    await demo.query(`UPDATE item_master SET base_uom_id = ${unit} WHERE item_name = 'Garbage Bags'`);
    await expect(load()).rejects.toThrow('Garbage Bags, PCS');
    expect(await priced()).toBe(0);
    await demo.query(`UPDATE item_master SET base_uom_id = $1 WHERE item_name = 'Garbage Bags'`, [old]);
  });

  it('stops when two items have one name', async () => {
    await demo.query(`INSERT INTO item_master SELECT (jsonb_populate_record(i, jsonb_build_object('id', gen_random_uuid(), 'item_code', 'ITM-999999'))).* FROM item_master i WHERE item_name = 'Salt'`);
    await expect(load()).rejects.toThrow('more than one item is called Salt');
    expect(await priced()).toBe(0);
    await demo.query(`DELETE FROM item_master WHERE item_code = 'ITM-999999'`);
  });

  it('prices every demo item once, keeps a price that is there, audits it, and gives the opening stock a value', async () => {
    await demo.query(`UPDATE item_master SET default_price = 999 WHERE item_name = 'Sugar'`);
    const first = await load();
    expect([first.length, first.filter(row => row.result === 'KEPT').map(row => [row.item_name, Number(row.price)])]).toEqual([65, [['Sugar', 999]]]);
    expect(await priced()).toBe(65);
    const audits = async () => (await demo.query(`SELECT count(*)::int AS n FROM inventory_audit WHERE after_data ? 'default_price' AND action = 'UPDATE' AND actor_role = 'OWNER'`)).rows[0].n;
    expect(await audits()).toBe(64);
    expect((await load()).every(row => row.result === 'KEPT')).toBe(true);
    expect(await audits()).toBe(64);
    // No made-up purchase or average behind it.
    expect((await demo.query('SELECT (SELECT count(*) FROM purchase_record)::int AS p, (SELECT count(*) FROM item_cost)::int AS c')).rows).toEqual([{ p: 0, c: 0 }]);
  }, 60_000);

  it('the command refuses any other database', async () => {
    await server.query(`CREATE DATABASE ${realName}`);
    await expect(promisify(execFile)(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'scripts/demo-prices.ts', '--owner', 'demo.owner'], {
      env: { ...process.env, DOTENV_CONFIG_PATH: '/nonexistent', DATABASE_URL: urlFor(realName) },
    })).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining('does not end in _demo or _test') });
  }, 30_000);
});
