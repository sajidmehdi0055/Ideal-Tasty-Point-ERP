import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 3.6c on real PostgreSQL (docs/engineering/mahir-3.6b-price-groups-contract.md 10; owner PKQ-135,
 * "Haan, add-ons bhi alag"): a price group's price of an add-on — saved by the Owner only (a Manager with menu.price
 * gets 403 and nothing changes), with its history and audit rows; shown on the grid and the selling menu; charged on
 * a Delivery order (new order and Add items) while Takeaway keeps the normal price; a cart at the wrong add-on price is
 * MENU_CHANGED and the database refuses an add-on row at the wrong price; and migration 202612310360 (Down refused
 * with data, exact shape back without). Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const MIGRATION = '202612310360_menu_price_group_addons';
const h = createHarness('mahir36c');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
const errorOf = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
const savePrices = (changes: Json[], who = 'Owner') => h.call(who, 'PUT', '/api/pos/menu/price-groups/prices', { changes });
const addonRow = async (groupId: string, addonId: string) => (await h.admin.query(
  'SELECT id, price::text AS price FROM menu_price_group_price WHERE price_group_id = $1 AND menu_addon_id = $2', [groupId, addonId])).rows[0] as Json | undefined;
const CHEESE_PIZZA = (total: string, quantity = 1) => ({ ...ITEM(m.pizza.medium, quantity, total), addon_ids: [m.cheese] });

let delivery: Json;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  delivery = (await h.ok('Owner', 'POST', '/api/pos/menu/price-groups', { name: 'Delivery', order_types: ['DELIVERY'] }, 201)).json();
}, 60_000);
afterAll(async () => { await h.tearDown(); });

describe('add-on prices of a price group (PKQ-135)', () => {
  it('a Manager holding menu.price gets 403 for an add-on price and nothing changes', async () => {
    const version = await h.menuVersion();
    expect(errorOf(await savePrices([{ group_id: delivery.id, addon_id: m.cheese, price: '180', expected_price: null }], 'Manager')))
      .toEqual([403, 'FORBIDDEN']);
    expect(await h.menuVersion()).toBe(version);
    expect(await addonRow(delivery.id, m.cheese)).toBeUndefined();
  });

  it('the Owner saves it: one menu version, a history row (old empty), the PRICES audit row; the grid and the selling menu show it', async () => {
    const before = Number(await h.menuVersion());
    const saved = await savePrices([
      { group_id: delivery.id, addon_id: m.cheese, price: '180', expected_price: null },
      { group_id: delivery.id, size_id: m.pizza.large, price: null, expected_price: null },
    ]);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      menu_version: String(before + 1),
      changed: [{ group_id: delivery.id, addon_id: m.cheese, old_price: null, new_price: '180.00' }],
      unchanged: [{ group_id: delivery.id, size_id: m.pizza.large }],
    });
    const row = (await addonRow(delivery.id, m.cheese))!;
    expect(row.price).toBe('180.00');
    expect((await h.admin.query(`SELECT old_price::text AS old_price, new_price::text AS new_price, source FROM menu_price_history
      WHERE menu_price_group_price_id = $1`, [row.id])).rows).toEqual([{ old_price: null, new_price: '180.00', source: 'SCREEN' }]);
    const audit = (await h.admin.query(`SELECT after_data FROM menu_audit WHERE entity_type = 'PRICES' AND menu_version = $1`, [before + 1])).rows;
    expect(audit[0].after_data).toEqual([{ target: 'GROUP_PRICE', id: row.id, group_id: delivery.id, addon_id: m.cheese, price: '180.00' }]);

    const grid = (await h.ok('Cashier', 'GET', '/api/pos/menu/price-groups/grid')).json();
    expect(grid.groups[0].price_count).toBe(1);
    const cheese = grid.addon_groups.flatMap((g: Json) => g.addons).find((a: Json) => a.id === m.cheese);
    expect(cheese).toEqual({ id: m.cheese, name: 'Extra cheese', name_ur: 'اضافی پنیر', price: '150.00', active: true, group_prices: { [delivery.id]: '180.00' } });

    const menu = JSON.parse((await h.ok('Cashier', 'GET', '/api/pos/menu')).body) as Json;
    const sold = menu.addon_groups.flatMap((g: Json) => g.addons).find((a: Json) => a.id === m.cheese);
    expect(sold).toEqual({ id: m.cheese, name: 'Extra cheese', name_ur: 'اضافی پنیر', price: '150.00', group_prices: { DELIVERY: '180.00' } });

    // Stale shown value: 409 PRICE_CHANGED with the add-on target, nothing saved.
    const stale = await savePrices([{ group_id: delivery.id, addon_id: m.cheese, price: '190', expected_price: null }]);
    expect(errorOf(stale)).toEqual([409, 'PRICE_CHANGED']);
    expect(stale.json().targets).toEqual([{ group_id: delivery.id, addon_id: m.cheese, current_price: '180.00' }]);
    expect(errorOf(await savePrices([{ group_id: delivery.id, addon_id: randomUUID(), price: '1', expected_price: null }])))
      .toEqual([404, 'PRICE_GROUP_TARGET_NOT_FOUND']);
    expect(await h.menuVersion()).toBe(String(before + 1));
  });

  it('orders: Delivery charges the group add-on price (new order and Add items), Takeaway the normal one; the normal price on Delivery is MENU_CHANGED', async () => {
    const order = await f.send('Cashier', f.delivery([CHEESE_PIZZA('2760.00', 2)], '2760.00'));
    expect([order.lines[0].unit_price, order.lines[0].addons_unit_total, order.lines[0].line_total]).toEqual(['1200.00', '180.00', '2760.00']);
    expect(order.items_total).toBe('2760.00');
    const takeaway = await f.send('Cashier', f.takeaway([CHEESE_PIZZA('1350.00')], '1350.00'));
    expect([takeaway.lines[0].addons_unit_total, takeaway.lines[0].line_total]).toEqual(['150.00', '1350.00']);
    const wrong = await post('Cashier', '/api/pos/orders', f.delivery([CHEESE_PIZZA('1350.00')], '1350.00'));
    expect(errorOf(wrong)).toEqual([409, 'MENU_CHANGED']);
    expect(wrong.json()).toMatchObject({ total: '1380.00', lines: [{ line_index: 0, expected_line_total: '1350.00', line_total: '1380.00' }] });
    const added = await post('Cashier', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '1380.00', lines: [CHEESE_PIZZA('1380.00')] });
    expect(added.statusCode, added.body).toBe(201);
    expect(added.json().items_total).toBe('4140.00');
    const takeawayAdd = await post('Cashier', `/api/pos/orders/${takeaway.id}/lines`, { menu_version: '1', expected_batch_total: '1350.00', lines: [CHEESE_PIZZA('1350.00')] });
    expect(takeawayAdd.statusCode, takeawayAdd.body).toBe(201);
  });

  it('database: an add-on of a Delivery line at the normal price is refused; at the group price it passes', async () => {
    const order = await f.send('Cashier', f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    const line = order.lines[0];
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE pos_order DISABLE TRIGGER USER');
      await client.query('UPDATE pos_order SET last_batch_tx = pg_current_xact_id() WHERE id = $1', [order.id]);
      await client.query('ALTER TABLE pos_order ENABLE TRIGGER USER');
      const addon = (price: string) => client.query(`INSERT INTO pos_order_line_addon (id, branch_id, line_id, addon_id, name, unit_price)
        SELECT $1, branch_id, id, $3, 'Extra cheese', $4::numeric FROM pos_order_line WHERE id = $2`, [randomUUID(), line.id, m.cheese, price]);
      await client.query('SAVEPOINT s');
      await expect(addon('150')).rejects.toThrow(/An add-on is one the item offers now, at its menu price/);
      await client.query('ROLLBACK TO SAVEPOINT s');
      await addon('180');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('emptied: the add-on is at its normal price again on Delivery (history old -> empty)', async () => {
    const row = (await addonRow(delivery.id, m.cheese))!;
    expect((await savePrices([{ group_id: delivery.id, addon_id: m.cheese, price: null, expected_price: '180' }])).statusCode).toBe(200);
    expect((await h.admin.query(`SELECT old_price::text AS o, new_price::text AS n FROM menu_price_history WHERE menu_price_group_price_id = $1
      ORDER BY changed_at, id`, [row.id])).rows).toEqual([{ o: null, n: '180.00' }, { o: '180.00', n: null }]);
    const order = await f.send('Cashier', f.delivery([CHEESE_PIZZA('1350.00')], '1350.00'));
    expect(order.lines[0].addons_unit_total).toBe('150.00');
    // "Menu changes" lists it with the add-on's name.
    const changes = (await h.ok('Manager', 'GET', '/api/pos/menu/changes?type=PRICE&limit=500')).json() as Json[];
    const mine = changes.filter(c => c.price_target === 'GROUP_PRICE');
    expect(mine.map(c => [c.parent_name, c.name, c.undo_state])).toEqual([['Delivery', 'Extra cheese', 'NOT_UNDOABLE'], ['Delivery', 'Extra cheese', 'NOT_UNDOABLE']]);
  });
});

describe(`migration ${MIGRATION} Down`, () => {
  it('up -> down -> up on a fresh schema restores 3.6b exactly; refuses while a group add-on price exists', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir36cdown_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type || ' ' || COALESCE(column_default, '') || ' ' || is_nullable
        FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(p.prosrc) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgrelid::regclass::text || ' ' || t.tgname || ' ' || pg_get_triggerdef(t.oid) FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir36c-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310360')) copyFileSync(join('migrations', file), join(mainDir, file));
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
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
      const full = await shape();
      expect(full.some(d => d.startsWith('A menu_price_group_price.menu_addon_id'))).toBe(true);
      const [g, groupAddon, addonGroup, p] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      await raw(`INSERT INTO menu_price_group (id, branch_id, name, order_types) VALUES ($1, 'b1', 'Delivery', '{DELIVERY}')`, [g]);
      await raw(`INSERT INTO menu_addon_group (id, branch_id, name) VALUES ($1, 'b1', 'Toppings')`, [addonGroup]);
      await raw(`INSERT INTO menu_addon (id, branch_id, addon_group_id, name, price) VALUES ($1, 'b1', $2, 'Cheese', 150)`, [groupAddon, addonGroup]);
      await raw(`INSERT INTO menu_price_group_price (id, branch_id, price_group_id, menu_addon_id, price) VALUES ($1, 'b1', $2, $3, 180)`, [p, g, groupAddon]);
      const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
      expect(/Rollback of slice 3\.6c refused/.test(error ?? '')).toBe(true);
      expect(await shape()).toEqual(full);
      await raw('DELETE FROM menu_price_group_price WHERE id = $1', [p]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 120_000);
});
