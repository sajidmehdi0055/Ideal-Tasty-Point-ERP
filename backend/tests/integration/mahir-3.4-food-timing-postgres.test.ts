import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

const LAST_34 = '202612310110_menu_food_timing';

/**
 * Mahir parity slice 3.4 on real PostgreSQL (docs/engineering/mahir-3.4-food-timing-contract.md D-1 – D-8, 3, 4):
 * category and item / deal timing on create / edit (audit, menu version, unchanged = no raise, permission, branch
 * isolation), the item's own timing wins over its category's, the selling menu's `timing`, the cart on create / add
 * items / Pay & Send (outside -> 409 ITEM_OUTSIDE_TIME, within, override by a Manager audited, refused for a Cashier),
 * a deal follows its own timing and not its parts', the database checks and grants, and the Down. Windows are computed
 * from the Asia/Karachi clock in Node, so a database reading UTC (5 hours off) would fail them. Real login, the shipped
 * runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir34');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OTHER_BRANCH = 'branch-other';
const ALL = [1, 2, 3, 4, 5, 6, 7];

/** The Asia/Karachi clock now (ISO day, minute of the day), from Node. */
function karachiNow(): { isoDay: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date());
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  return { isoDay: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(part('weekday')) + 1, minute: Number(part('hour')) * 60 + Number(part('minute')) };
}
const hhmm = (minute: number) => {
  const m = ((minute % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
/** A window that holds now (Karachi): an hour either side, every day. */
const inside = () => ({ days: ALL, from: hhmm(karachiNow().minute - 60), to: hhmm(karachiNow().minute + 60) });
/** A window that does not: two to three hours from now, every day. */
const outside = () => ({ days: ALL, from: hhmm(karachiNow().minute + 120), to: hhmm(karachiNow().minute + 180) });

let nashta: string;
/** Halwa Puri (300) in the Nashta category; Chai (100) in the Nashta category; both no own timing at first. */
let puri: Json;
let chai: Json;
/** A deal (500) = 1 Halwa Puri + 1 Chai, in the fixture category (no timing). */
let deal: Json;

const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
const version = async () => (await h.admin.query(`SELECT version::text AS v FROM pos_menu_version WHERE branch_id = $1`, [BRANCH])).rows[0].v as string;
const audits = async (type: string, id: string) => (await h.admin.query(`SELECT action, menu_version::text AS menu_version, before_data, after_data
  FROM menu_audit WHERE entity_type = $1 AND entity_id = $2 ORDER BY occurred_at, id`, [type, id])).rows;
const errorOf = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
const patchItem = (id: string, body: Json, who = 'Manager') => h.call(who, 'PATCH', `/api/pos/menu/items/${id}`, body);
const patchCategory = (id: string, body: Json, who = 'Manager') => h.call(who, 'PATCH', `/api/pos/menu/categories/${id}`, body);
const puriLine = (extra: Json = {}) => ({ ...ITEM(puri.sizes[0].id, 1, '300.00'), ...extra });
const chaiLine = (extra: Json = {}) => ({ ...ITEM(chai.sizes[0].id, 1, '100.00'), ...extra });
const dealLine = (extra: Json = {}) => ({ kind: 'DEAL', item_id: deal.id, quantity: 1, expected_line_total: '500.00',
  parts: [{ part_id: deal.deal_parts[0].id, size_id: puri.sizes[0].id, quantity: 1 }, { part_id: deal.deal_parts[1].id, size_id: chai.sizes[0].id, quantity: 1 }],
  ...extra });
const send = (lines: Json[], who = 'Cashier') => post(who, '/api/pos/orders', f.takeaway(lines,
  `${lines.reduce((n, l) => n + Number(l.expected_line_total), 0)}.00`));
const sellingItem = async (id: string) => ((await h.ok('Cashier', 'GET', '/api/pos/menu')).json().categories as Json[])
  .flatMap(c => c.items as Json[]).find(i => i.id === id)!;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  ({ m } = await f.setUpMenu());
  nashta = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Nashta') })).json().id;
  const item = async (name: string, price: string) => (await h.ok('Manager', 'POST', '/api/pos/menu/items', {
    kind: 'ITEM', name: uniq(name), category_id: nashta, department_id: m.pizzaDept, price })).json();
  puri = await item('Halwa Puri', '300');
  chai = await item('Chai', '100');
  const fixtureCategory = (await h.ok('Manager', 'GET', `/api/pos/menu/items/${m.pizza.id}`)).json().category_id;
  deal = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Nashta deal'), category_id: fixtureCategory, price: '500',
    parts: [{ label: 'Puri', quantity: 1, kind: 'FIXED', option_size_ids: [puri.sizes[0].id] },
      { label: 'Chai', quantity: 1, kind: 'FIXED', option_size_ids: [chai.sizes[0].id] }] })).json();
  await f.openShift('Cashier', m.counter, '5000');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('setup (D-1, D-4)', () => {
  it('existing categories and items have no timing; a category takes one on edit (audit, one version raise); unchanged = no raise', async () => {
    expect(puri.timing).toBeNull();
    const list = (await h.ok('Manager', 'GET', '/api/pos/menu/categories?limit=200')).json();
    expect((list.items ?? list).find((c: Json) => c.id === nashta).timing).toBeNull();
    const v = await version();
    const timing = { days: [7, 1, 2, 3, 4, 5, 6], from: '07:00', to: '11:30' };
    const saved = await patchCategory(nashta, { timing });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().timing).toEqual({ days: ALL, from: '07:00', to: '11:30' });
    expect(BigInt(await version())).toBe(BigInt(v) + 1n);
    expect((await audits('CATEGORY', nashta)).at(-1)).toMatchObject({ action: 'UPDATE', menu_version: String(BigInt(v) + 1n),
      before_data: { timing: null }, after_data: { timing: { days: ALL, from: '07:00', to: '11:30' } } });
    expect((await patchCategory(nashta, { timing: { days: ALL, from: '07:00', to: '11:30' } })).statusCode).toBe(200);
    expect(await version()).toBe(String(BigInt(v) + 1n));
    expect((await patchCategory(nashta, { timing: null })).json().timing).toBeNull();
  });

  it('a category created with a timing; refusals change nothing: Cashier 403, other branch 404, bad timing 400', async () => {
    const created = await h.call('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Raat'), timing: { days: [5, 6], from: '22:00', to: '02:00' } });
    expect(created.statusCode).toBe(201);
    expect(created.json().timing).toEqual({ days: [5, 6], from: '22:00', to: '02:00' });
    expect((await audits('CATEGORY', created.json().id))[0].after_data.timing).toEqual({ days: [5, 6], from: '22:00', to: '02:00' });
    const v = await version();
    expect(errorOf(await patchCategory(nashta, { timing: inside() }, 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await patchCategory(nashta, { timing: inside() }, 'OtherOwner'))).toEqual([404, 'MENU_CATEGORY_NOT_FOUND']);
    expect(errorOf(await patchCategory(nashta, { timing: { days: [1], from: '25:00', to: '01:00' } }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await patchItem(puri.id, { timing: inside() }, 'OtherOwner'))).toEqual([404, 'MENU_ITEM_NOT_FOUND']);
    expect(errorOf(await patchItem(puri.id, { timing: inside() }, 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    expect(await version()).toBe(v);
  });

  it('an item and a deal take their own timing (audit before / after, version); null removes it', async () => {
    const v = await version();
    const timing = { days: [1, 3], from: '18:00', to: '23:00' };
    expect((await patchItem(puri.id, { timing })).json().timing).toEqual(timing);
    expect(BigInt(await version())).toBe(BigInt(v) + 1n);
    expect((await audits('ITEM', puri.id)).at(-1)).toMatchObject({ action: 'UPDATE', before_data: { timing: null }, after_data: { timing } });
    expect((await h.ok('Manager', 'GET', `/api/pos/menu/items/${puri.id}`)).json().timing).toEqual(timing);
    expect((await patchItem(deal.id, { timing })).json().timing).toEqual(timing);
    expect((await patchItem(puri.id, { timing: null })).json().timing).toBeNull();
    expect((await patchItem(deal.id, { timing: null })).json().timing).toBeNull();
    const created = await h.call('Manager', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Paratha'), category_id: nashta,
      department_id: m.pizzaDept, price: '80', timing });
    expect(created.statusCode).toBe(201);
    expect(created.json().timing).toEqual(timing);
    expect((await audits('ITEM', created.json().id))[0].after_data.timing).toEqual(timing);
  });
});

describe('the selling menu (D-2, D-5)', () => {
  it('each item and deal carries the timing that applies: own, else its category\'s, else null', async () => {
    const category = { days: ALL, from: '07:00', to: '11:30' };
    const own = { days: [6, 7], from: '09:00', to: '13:00' };
    await patchCategory(nashta, { timing: category });
    await patchItem(chai.id, { timing: own });
    expect((await sellingItem(puri.id)).timing).toEqual(category);
    expect((await sellingItem(chai.id)).timing).toEqual(own);
    expect((await sellingItem(deal.id)).timing).toBeNull();
    expect((await sellingItem(m.pizza.id)).timing).toBeNull();
    await patchCategory(nashta, { timing: null });
    await patchItem(chai.id, { timing: null });
    expect((await sellingItem(puri.id)).timing).toBeNull();
  });
});

describe('the cart (D-3, D-6, D-7)', () => {
  it('create: outside the category timing -> 409 ITEM_OUTSIDE_TIME (line, item, timing), nothing written; inside -> 201', async () => {
    const away = outside();
    await patchCategory(nashta, { timing: away });
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    const refused = await send([ITEM(m.pepsi.size, 1, '100.00'), puriLine()]);
    expect(errorOf(refused)).toEqual([409, 'ITEM_OUTSIDE_TIME']);
    expect(refused.json().lines).toEqual([{ line_index: 1, menu_item_id: puri.id, timing: away }]);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
    // The item's own window (Karachi now ± 1 hour) wins over the category's.
    await patchItem(puri.id, { timing: inside() });
    expect((await send([puriLine()])).statusCode).toBe(201);
    expect(errorOf(await send([chaiLine()]))).toEqual([409, 'ITEM_OUTSIDE_TIME']);
    await patchItem(puri.id, { timing: null });
  });

  it('days: a whole-day window on today sells; on any other day it does not (Asia/Karachi day)', async () => {
    const today = karachiNow().isoDay;
    await patchCategory(nashta, { timing: { days: [today], from: '00:00', to: '00:00' } });
    expect((await send([puriLine()])).statusCode).toBe(201);
    await patchCategory(nashta, { timing: { days: ALL.filter(d => d !== today), from: '00:00', to: '00:00' } });
    expect(errorOf(await send([puriLine()]))).toEqual([409, 'ITEM_OUTSIDE_TIME']);
  });

  it('override: a Manager sells it with sell_outside_time (marked in the order audit); a Cashier gets 403, nothing written', async () => {
    await patchCategory(nashta, { timing: outside() });
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    expect(errorOf(await send([puriLine({ sell_outside_time: true })]))).toEqual([403, 'FORBIDDEN']);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
    const sold = await send([puriLine({ sell_outside_time: true }), ITEM(m.pepsi.size, 1, '100.00')], 'Manager');
    expect(sold.statusCode).toBe(201);
    const audit = (await h.admin.query(`SELECT after_data FROM pos_order_audit WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = 'CREATE'`,
      [sold.json().id])).rows[0].after_data;
    expect(audit.lines.map((l: Json) => l.sold_outside_time ?? false)).toEqual([true, false]);
    // Add items and Pay & Send are checked the same way.
    const add = (lines: Json[], who: string) => post(who, `/api/pos/orders/${sold.json().id}/lines`, { menu_version: '1', expected_batch_total: '300.00', lines });
    expect(errorOf(await add([puriLine()], 'Manager'))).toEqual([409, 'ITEM_OUTSIDE_TIME']);
    expect(errorOf(await add([puriLine({ sell_outside_time: true })], 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    const added = await add([puriLine({ sell_outside_time: true })], 'Manager');
    expect(added.statusCode).toBe(201);
    const addAudit = (await h.admin.query(`SELECT after_data FROM pos_order_audit WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = 'ADD_LINES'`,
      [sold.json().id])).rows[0].after_data;
    expect(addAudit.lines.map((l: Json) => l.sold_outside_time ?? false)).toEqual([true]);
    const pay = await f.payAndSend('Cashier', f.takeaway([puriLine()], '300.00'), f.payment('300.00', [f.cash('300.00')]));
    expect(errorOf(pay)).toEqual([409, 'ITEM_OUTSIDE_TIME']);
    await patchCategory(nashta, { timing: null });
  });

  it('a deal follows its own timing; its parts\' items outside their time do not stop it', async () => {
    await patchCategory(nashta, { timing: outside() });
    expect((await send([dealLine()])).statusCode).toBe(201);
    await patchCategory(nashta, { timing: null });
    const away = outside();
    await patchItem(deal.id, { timing: away });
    const refused = await send([dealLine()]);
    expect(errorOf(refused)).toEqual([409, 'ITEM_OUTSIDE_TIME']);
    expect(refused.json().lines).toEqual([{ line_index: 0, menu_item_id: deal.id, timing: away }]);
    const sold = await send([dealLine({ sell_outside_time: true })], 'Manager');
    expect(sold.statusCode).toBe(201);
    const audit = (await h.admin.query(`SELECT after_data FROM pos_order_audit WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = 'CREATE'`,
      [sold.json().id])).rows[0].after_data;
    expect(audit.lines.map((l: Json) => [l.kind, l.sold_outside_time ?? false])).toEqual([['DEAL', true], ['DEAL_PART', false], ['DEAL_PART', false]]);
    await patchItem(deal.id, { timing: inside() });
    expect((await send([dealLine()])).statusCode).toBe(201);
    await patchItem(deal.id, { timing: null });
  });
});

describe('database checks and grants', () => {
  /** As the runtime role in one transaction that raises the menu version first; the error text or null. */
  async function asRuntime(work: (client: PoolClient) => Promise<unknown>): Promise<string | null> {
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO pos_menu_version (branch_id, version) VALUES ($1, 1)
        ON CONFLICT (branch_id) DO UPDATE SET version = pos_menu_version.version + 1`, [BRANCH]);
      await work(client);
      await client.query('COMMIT');
      return null;
    } catch (error) {
      await client.query('ROLLBACK');
      return (error as Error).message;
    } finally {
      client.release();
    }
  }

  it('the runtime role sets the columns; the checks refuse a partial timing, days 0 / 128 and seconds', async () => {
    for (const table of ['menu_item', 'menu_category']) {
      const id = table === 'menu_item' ? puri.id : nashta;
      const set = (days: number | null, from: string | null, to: string | null) =>
        asRuntime(c => c.query(`UPDATE ${table} SET sell_days = $2, sell_from = $3, sell_to = $4 WHERE id = $1`, [id, days, from, to]));
      expect(await set(127, '07:00', '11:30')).toBeNull();
      expect(await set(null, null, null)).toBeNull();
      expect(await set(1, '07:00', null)).toMatch(new RegExp(`${table}_sell_timing`));
      expect(await set(null, '07:00', '08:00')).toMatch(new RegExp(`${table}_sell_timing`));
      expect(await set(0, '07:00', '08:00')).toMatch(new RegExp(`${table}_sell_days`));
      expect(await set(128, '07:00', '08:00')).toMatch(new RegExp(`${table}_sell_days`));
      expect(await set(1, '07:00:30', '08:00')).toMatch(new RegExp(`${table}_sell_minutes`));
    }
  });
});

describe('migration 202612310110 Down', () => {
  it('up → down → up on a fresh schema restores 3.3a exactly; refuses while a category or item has a timing', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir34down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname || ' ' || md5(pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type || ' ' || COALESCE(column_default, '') || ' ' || is_nullable
        FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const refused = /Rollback of slice 3\.4 refused/;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir34-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310110')) copyFileSync(join('migrations', file), join(mainDir, file));
    /** As the owner with every trigger and foreign key off (a fixture row only). */
    const raw = async (sql: string, params: unknown[] = []) => {
      const client = await admin.connect();
      try {
        await client.query('SET session_replication_role = replica');
        await client.query(sql, params);
      } finally {
        await client.query('SET session_replication_role = origin');
        client.release();
      }
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_34);
      const full = await shape();
      expect(full.some(d => d.startsWith('A menu_item.sell_days smallint  YES'))).toBe(true);
      expect(full.some(d => d.startsWith('A menu_category.sell_from time without time zone  YES'))).toBe(true);
      const category = randomUUID();
      await raw(`INSERT INTO menu_category (id, branch_id, name, sell_days, sell_from, sell_to) VALUES ($1, 'b1', 'c', 1, '07:00', '08:00')`, [category]);
      const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
      expect(refused.test(error ?? '')).toBe(true);
      expect(await shape()).toEqual(full);
      await raw('UPDATE menu_category SET sell_days = NULL, sell_from = NULL, sell_to = NULL');
      await raw(`INSERT INTO menu_item (id, branch_id, category_id, name, kind, sell_days, sell_from, sell_to)
        VALUES ($1, 'b1', $2, 'i', 'DEAL', 2, '07:00', '08:00')`, [randomUUID(), category]);
      const itemError = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
      expect(refused.test(itemError ?? '')).toBe(true);
      expect(await shape()).toEqual(full);
      // Rows without a timing do not block it.
      await raw('UPDATE menu_item SET sell_days = NULL, sell_from = NULL, sell_to = NULL');
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST_34);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);

  it('refuses while the harness schema holds a timing', async () => {
    await patchCategory(nashta, { timing: inside() });
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST_34);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 3\.4 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'sell_days'`, [h.schema])).toBe(2);
  }, 120_000);
});
