import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 3.6b on real PostgreSQL (docs/engineering/mahir-3.6b-price-groups-contract.md 2 – 5, 7): price
 * groups (create, change, on / off, the one-active-group-per-order-type rule in the API and in the database), group
 * prices (history, audit, optimistic 409, empty = normal), the selling menu, the server's pricing per order type
 * (new order, add items, Pay & Send, deal), MENU_CHANGED after a group price change, the order-line backstop,
 * permissions, branch isolation, the "Menu changes" list, and migration 202612310320 (Down refused with data, exact
 * shape back without). Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const MIGRATION = '202612310320_menu_price_groups';
const h = createHarness('mahir36b');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const OTHER_BRANCH = 'branch-other';

const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
const errorOf = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
const groups = async (who = 'Manager') => (await h.ok(who, 'GET', '/api/pos/menu/price-groups')).json().rows as Json[];
const createGroup = (body: Json, who = 'Owner') => h.call(who, 'POST', '/api/pos/menu/price-groups', body);
const patchGroup = (id: string, body: Json, who = 'Owner') => h.call(who, 'PATCH', `/api/pos/menu/price-groups/${id}`, body);
const savePrices = (changes: Json[], who = 'Owner') => h.call(who, 'PUT', '/api/pos/menu/price-groups/prices', { changes });
const sellingMenu = async () => JSON.parse((await h.ok('Cashier', 'GET', '/api/pos/menu')).body) as Json;
const sizeOf = (menu: Json, sizeId: string) =>
  menu.categories.flatMap((c: Json) => c.items).flatMap((i: Json) => i.sizes).find((s: Json) => s.id === sizeId) as Json;
const history = async (groupPriceId: string) => (await h.admin.query(`SELECT old_price::text AS old_price, new_price::text AS new_price, source
  FROM menu_price_history WHERE menu_price_group_price_id = $1 ORDER BY changed_at, id`, [groupPriceId])).rows;
const groupPriceId = async (groupId: string, sizeId: string) => (await h.admin.query(
  'SELECT id FROM menu_price_group_price WHERE price_group_id = $1 AND menu_item_size_id = $2', [groupId, sizeId])).rows[0]?.id as string;
const DEAL = (total: string) => ({
  kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: total,
  parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }],
});

let delivery: Json;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoPrice', 'MANAGER', { overrides: [['menu.price', 'DENY']] });
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  ({ m } = await f.setUpMenu());
}, 60_000);
afterAll(async () => { await h.tearDown(); });

describe('before any group (G-2)', () => {
  it('no group: the selling menu has no price_groups and no size has group_prices; a delivery order is at the normal price', async () => {
    expect(await groups()).toEqual([]);
    const menu = await sellingMenu();
    expect('price_groups' in menu).toBe(false);
    expect(sizeOf(menu, m.pizza.medium)).toEqual({ id: m.pizza.medium, name: 'Medium', name_ur: null, price: '1200.00' });
    const order = await f.send('Cashier', f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    expect(order.lines[0]).toMatchObject({ unit_price: '1200.00', line_total: '1200.00' });
  });
});

describe('groups (P-1 – P-3, G-3)', () => {
  it('create: one menu version, PRICE_GROUP audit row; order types sorted; duplicate name 409', async () => {
    const before = Number(await h.menuVersion());
    const response = await createGroup({ name: 'Delivery', name_ur: 'ڈیلیوری', order_types: ['MARKET_DELIVERY', 'DELIVERY'] });
    expect(response.statusCode).toBe(201);
    delivery = response.json();
    expect(delivery).toMatchObject({ name: 'Delivery', name_ur: 'ڈیلیوری', order_types: ['DELIVERY', 'MARKET_DELIVERY'], active: true, price_count: 0 });
    expect(response.headers['x-menu-version']).toBe(String(before + 1));
    expect(Number(await h.menuVersion())).toBe(before + 1);
    const audit = (await h.admin.query(`SELECT action, entity_id, menu_version::text AS v, after_data FROM menu_audit WHERE entity_type = 'PRICE_GROUP'`)).rows;
    expect(audit).toEqual([{ action: 'CREATE', entity_id: delivery.id, v: String(before + 1),
      after_data: { name: 'Delivery', name_ur: 'ڈیلیوری', order_types: ['DELIVERY', 'MARKET_DELIVERY'], sort_order: 0, active: true } }]);
    expect(errorOf(await createGroup({ name: ' delivery ', order_types: [] }))).toEqual([409, 'DUPLICATE_PRICE_GROUP_NAME']);
  });

  it('an order type in at most one active group: 409 PRICE_GROUP_TYPE_TAKEN on create and on switching on; a group with no type; off frees its types', async () => {
    const taken = await createGroup({ name: uniq('App'), order_types: ['DELIVERY', 'TAKEAWAY'] });
    expect(errorOf(taken)).toEqual([409, 'PRICE_GROUP_TYPE_TAKEN']);
    expect(taken.json()).toMatchObject({ order_types: ['DELIVERY'], group: { id: delivery.id, name: 'Delivery' } });
    const app = (await h.ok('Owner', 'POST', '/api/pos/menu/price-groups', { name: 'Food app', order_types: [], active: false })).json();
    expect(app).toMatchObject({ order_types: [], active: false });
    // Off groups may share types; switching one on is checked.
    expect((await patchGroup(app.id, { order_types: ['DELIVERY'] })).statusCode).toBe(200);
    expect(errorOf(await patchGroup(app.id, { active: true }))).toEqual([409, 'PRICE_GROUP_TYPE_TAKEN']);
    expect((await patchGroup(delivery.id, { active: false })).statusCode).toBe(200);
    expect((await patchGroup(app.id, { active: true })).statusCode).toBe(200);
    expect(errorOf(await patchGroup(delivery.id, { active: true }))).toEqual([409, 'PRICE_GROUP_TYPE_TAKEN']);
    // Back: the app group off and without types, Delivery on.
    expect((await patchGroup(app.id, { active: false, order_types: [] })).statusCode).toBe(200);
    expect((await patchGroup(delivery.id, { active: true })).statusCode).toBe(200);
    const version = await h.menuVersion();
    const same = await patchGroup(delivery.id, { active: true, name: 'Delivery' });
    expect(same.statusCode).toBe(200);
    expect(await h.menuVersion()).toBe(version);
    expect((await groups()).map(g => [g.name, g.active, g.order_types])).toEqual([['Delivery', true, ['DELIVERY', 'MARKET_DELIVERY']], ['Food app', false, []]]);
    const updates = (await h.admin.query(`SELECT before_data, after_data FROM menu_audit WHERE entity_type = 'PRICE_GROUP' AND entity_id = $1 AND action = 'UPDATE'
      ORDER BY occurred_at`, [delivery.id])).rows;
    expect(updates.map(row => [row.before_data.active, row.after_data.active])).toEqual([[true, false], [false, true]]);
  });

  it('the database refuses two active groups with the same order type (deferred backstop)', async () => {
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE pos_menu_version SET version = version + 1 WHERE branch_id = $1`, [BRANCH]);
      await client.query(`INSERT INTO menu_price_group (id, branch_id, name, order_types) VALUES ($1, $2, 'Raw', '{DELIVERY}')`, [randomUUID(), BRANCH]);
      await expect(client.query('COMMIT')).rejects.toThrow(/PRICE_GROUP_TYPE_TAKEN: order type DELIVERY/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    await expect(h.admin.query(`INSERT INTO menu_price_group (id, branch_id, name, order_types) VALUES ($1, $2, 'Bad', '{TAKEAWAY,DELIVERY}')`,
      [randomUUID(), BRANCH])).rejects.toMatchObject({ code: '23514' });
  });

  it('permissions: reads with menu.view, writes Owner only (403 before the body); body checked (400)', async () => {
    expect((await h.call('Cashier', 'GET', '/api/pos/menu/price-groups')).statusCode).toBe(200);
    expect((await h.call('Manager', 'GET', '/api/pos/menu/price-groups/grid')).statusCode).toBe(200);
    // PKQ-109 design: "Price group sirf Owner banayega" — a Manager holding menu.price may not create, switch or price a group.
    const version = await h.menuVersion();
    expect(errorOf(await createGroup({ name: uniq('Mgr'), order_types: [] }, 'Manager'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await patchGroup(delivery.id, { active: false }, 'Manager'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await patchGroup(delivery.id, { order_types: ['TAKEAWAY'] }, 'Manager'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await savePrices([{ group_id: delivery.id, size_id: m.pizza.medium, price: '1', expected_price: null }], 'Manager')))
      .toEqual([403, 'FORBIDDEN']);
    expect(await h.menuVersion()).toBe(version);
    expect((await groups()).map(g => [g.name, g.active, g.order_types])).toEqual([['Delivery', true, ['DELIVERY', 'MARKET_DELIVERY']], ['Food app', false, []]]);
    expect(errorOf(await createGroup({ x: 1 }, 'NoPrice'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await patchGroup(delivery.id, { active: false }, 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await savePrices([], 'NoPrice'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await createGroup({ name: 'X', order_types: ['DELIVERY', 'DELIVERY'] }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await createGroup({ name: 'X', order_types: ['PICKUP'] }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await patchGroup(delivery.id, {}))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await patchGroup(randomUUID(), { active: false }))).toEqual([404, 'PRICE_GROUP_NOT_FOUND']);
  });
});

describe('group prices (P-4, P-5) and selling (S-1 – S-5)', () => {
  it('save: one version, history (first set: old empty), PRICES audit row; the grid shows them; 409 PRICE_CHANGED saves nothing', async () => {
    const before = Number(await h.menuVersion());
    const saved = await savePrices([
      { group_id: delivery.id, size_id: m.pizza.medium, price: '1300', expected_price: null },
      { group_id: delivery.id, size_id: m.deal.size, price: '2200', expected_price: null },
      { group_id: delivery.id, size_id: m.pizza.large, price: null, expected_price: null },
    ]);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({
      menu_version: String(before + 1),
      changed: [
        { group_id: delivery.id, size_id: m.pizza.medium, old_price: null, new_price: '1300.00' },
        { group_id: delivery.id, size_id: m.deal.size, old_price: null, new_price: '2200.00' },
      ],
      unchanged: [{ group_id: delivery.id, size_id: m.pizza.large }],
    });
    expect(await history(await groupPriceId(delivery.id, m.pizza.medium))).toEqual([{ old_price: null, new_price: '1300.00', source: 'SCREEN' }]);
    const audit = (await h.admin.query(`SELECT after_data FROM menu_audit WHERE entity_type = 'PRICES' AND menu_version = $1`, [before + 1])).rows;
    expect(audit[0].after_data).toEqual(expect.arrayContaining([expect.objectContaining({ target: 'GROUP_PRICE', group_id: delivery.id, size_id: m.pizza.medium, price: '1300.00' })]));
    const grid = (await h.ok('Cashier', 'GET', '/api/pos/menu/price-groups/grid')).json();
    expect(grid.groups.map((g: Json) => g.name)).toEqual(['Delivery', 'Food app']);
    expect(grid.groups[0].price_count).toBe(2);
    const pizza = grid.rows.find((row: Json) => row.id === m.pizza.id);
    expect(pizza.sizes.map((s: Json) => [s.name, s.price, s.group_prices])).toEqual([['Medium', '1200.00', { [delivery.id]: '1300.00' }], ['Large', '1600.00', {}]]);
    const stale = await savePrices([{ group_id: delivery.id, size_id: m.pizza.medium, price: '1400', expected_price: '1250' }]);
    expect(errorOf(stale)).toEqual([409, 'PRICE_CHANGED']);
    expect(stale.json().targets).toEqual([{ group_id: delivery.id, size_id: m.pizza.medium, current_price: '1300.00' }]);
    expect(errorOf(await savePrices([{ group_id: randomUUID(), size_id: m.pizza.medium, price: '1', expected_price: null }]))).toEqual([404, 'PRICE_GROUP_TARGET_NOT_FOUND']);
    expect(await h.menuVersion()).toBe(String(before + 1));
  });

  it('the selling menu: price_groups (active ones) and group_prices by order type on the sizes that have one', async () => {
    const menu = await sellingMenu();
    expect(menu.price_groups).toEqual([{ id: delivery.id, name: 'Delivery', name_ur: 'ڈیلیوری', order_types: ['DELIVERY', 'MARKET_DELIVERY'] }]);
    expect(sizeOf(menu, m.pizza.medium).group_prices).toEqual({ DELIVERY: '1300.00', MARKET_DELIVERY: '1300.00' });
    expect('group_prices' in sizeOf(menu, m.pizza.large)).toBe(false);
    expect(sizeOf(menu, m.deal.size).group_prices).toEqual({ DELIVERY: '2200.00', MARKET_DELIVERY: '2200.00' });
  });

  it('orders: delivery at the group price, takeaway at the normal price, an empty group price falls back; add-ons and extras stay normal', async () => {
    const lines = [{ ...ITEM(m.pizza.medium, 2, '2900.00'), addon_ids: [m.cheese] }, ITEM(m.pizza.large, 1, '1600.00'), DEAL('2200.00')];
    const order = await f.send('Cashier', f.delivery(lines, '6700.00'));
    expect(order.lines.filter((l: Json) => l.kind !== 'DEAL_PART').map((l: Json) => [l.unit_price, l.addons_unit_total, l.line_total]))
      .toEqual([['1300.00', '150.00', '2900.00'], ['1600.00', '0.00', '1600.00'], ['2200.00', '0.00', '2200.00']]);
    expect(order.items_total).toBe('6700.00');
    const takeaway = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00'), DEAL('2000.00')], '3200.00'));
    expect(takeaway.lines[0].unit_price).toBe('1200.00');
    // The delivery cart at the normal price is MENU_CHANGED (the server prices with the group).
    const wrong = await post('Cashier', '/api/pos/orders', f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    expect(errorOf(wrong)).toEqual([409, 'MENU_CHANGED']);
    expect(wrong.json()).toMatchObject({ total: '1300.00', lines: [{ line_index: 0, expected_line_total: '1200.00', line_total: '1300.00' }] });
    // Add items: the order's own type prices the batch.
    const added = await post('Cashier', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '1300.00', lines: [ITEM(m.pizza.medium, 1, '1300.00')] });
    expect(added.statusCode).toBe(201);
    expect(added.json().items_total).toBe('8000.00');
    const takeawayAdd = await post('Cashier', `/api/pos/orders/${takeaway.id}/lines`, { menu_version: '1', expected_batch_total: '1200.00', lines: [ITEM(m.pizza.medium, 1, '1200.00')] });
    expect(takeawayAdd.statusCode).toBe(201);
  });

  it('Pay & Send of a delivery order takes the group price; the bill is on it', async () => {
    await f.openShift('Cashier', m.counter);
    const paid = await f.paid('Cashier', f.delivery([ITEM(m.pizza.medium, 1, '1300.00')], '1300.00'), f.payment('1300.00', [f.cash('1300.00')]));
    expect(paid.order.lines[0].unit_price).toBe('1300.00');
    expect(paid.bill.total).toBe('1300.00');
  });

  it('a group price change raises the menu version; the old screen gets MENU_CHANGED; emptied = normal price again (history old -> empty)', async () => {
    const before = Number(await h.menuVersion());
    expect((await savePrices([{ group_id: delivery.id, size_id: m.pizza.medium, price: '1350', expected_price: '1300' }])).statusCode).toBe(200);
    expect(Number(await h.menuVersion())).toBe(before + 1);
    const stale = await post('Cashier', '/api/pos/orders', f.delivery([ITEM(m.pizza.medium, 1, '1300.00')], '1300.00'));
    expect(errorOf(stale)).toEqual([409, 'MENU_CHANGED']);
    expect((await savePrices([{ group_id: delivery.id, size_id: m.pizza.medium, price: null, expected_price: '1350.00' }])).statusCode).toBe(200);
    expect(await history(await groupPriceId(delivery.id, m.pizza.medium))).toEqual([
      { old_price: null, new_price: '1300.00', source: 'SCREEN' }, { old_price: '1300.00', new_price: '1350.00', source: 'SCREEN' },
      { old_price: '1350.00', new_price: null, source: 'SCREEN' },
    ]);
    const order = await f.send('Cashier', f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    expect(order.lines[0].unit_price).toBe('1200.00');
    // A switched-off group prices nothing.
    expect((await savePrices([{ group_id: delivery.id, size_id: m.pizza.medium, price: '1300', expected_price: null }])).statusCode).toBe(200);
    expect((await patchGroup(delivery.id, { active: false })).statusCode).toBe(200);
    expect('price_groups' in (await sellingMenu())).toBe(false);
    expect((await f.send('Cashier', f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'))).lines[0].unit_price).toBe('1200.00');
    expect((await patchGroup(delivery.id, { active: true })).statusCode).toBe(200);
  });

  it('database: an ITEM line of a delivery order at the normal price is refused; at the group price it passes', async () => {
    const order = await f.send('Cashier', f.delivery([ITEM(m.pizza.medium, 1, '1300.00')], '1300.00'));
    const line = order.lines[0];
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE pos_order DISABLE TRIGGER USER');
      await client.query('UPDATE pos_order SET last_batch_tx = pg_current_xact_id() WHERE id = $1', [order.id]);
      await client.query('ALTER TABLE pos_order ENABLE TRIGGER USER');
      const copy = (price: string) => client.query(`INSERT INTO pos_order_line (id, branch_id, order_id, batch_no, line_no, line_kind, menu_item_id,
          menu_item_size_id, department_id, ticket_id, item_name, size_name, quantity, unit_price, line_total, status)
        SELECT $2, branch_id, order_id, batch_no, 900, line_kind, menu_item_id, menu_item_size_id, department_id, ticket_id,
          item_name, size_name, 1, $3::numeric, $3::numeric, 'NEW' FROM pos_order_line WHERE id = $1`, [line.id, randomUUID(), price]);
      await client.query('SAVEPOINT s');
      await expect(copy('1200')).rejects.toThrow(/sold at its size's menu price/);
      await client.query('ROLLBACK TO SAVEPOINT s');
      await copy('1300');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('the price history and the backstop: a group price written without its history row is refused at COMMIT', async () => {
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE pos_menu_version SET version = version + 1 WHERE branch_id = $1`, [BRANCH]);
      await client.query('UPDATE menu_price_group_price SET price = 999 WHERE price_group_id = $1 AND menu_item_size_id = $2', [delivery.id, m.pizza.medium]);
      await expect(client.query('COMMIT')).rejects.toThrow(/must be recorded in menu_price_history/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    await expect(h.runtime.query('DELETE FROM menu_price_group_price')).rejects.toThrow();
    await expect(h.runtime.query('DELETE FROM menu_price_group')).rejects.toThrow();
  });

  it('"Menu changes": group prices as price rows (old / new may be empty), groups as PRICE_GROUP rows; both not undoable', async () => {
    const prices = (await h.ok('Manager', 'GET', '/api/pos/menu/changes?type=PRICE&limit=500')).json() as Json[];
    const mine = prices.filter(row => row.price_target === 'GROUP_PRICE');
    expect(mine.length).toBeGreaterThanOrEqual(5);
    expect(mine.every(row => row.undo_state === 'NOT_UNDOABLE' && row.parent_name === 'Delivery')).toBe(true);
    expect(mine.some(row => row.changes[0].old === '1350.00' && row.changes[0].new === null)).toBe(true);
    const group = (await h.ok('Manager', 'GET', '/api/pos/menu/changes?type=PRICE_GROUP&limit=500')).json() as Json[];
    expect(group.length).toBeGreaterThan(0);
    const update = group.find(row => row.action === 'UPDATE' && row.entity_id === delivery.id)!;
    expect(update).toMatchObject({ name: 'Delivery', undo_state: 'NOT_UNDOABLE', changes: [expect.objectContaining({ field: 'active' })] });
    const refused = await h.call('Manager', 'POST', `/api/pos/menu/changes/price/${mine[0]!.id}/undo`, {});
    expect(errorOf(refused)).toEqual([409, 'MENU_CHANGE_NOT_UNDOABLE']);
    expect(refused.json().reason).toBe('PRICE_GROUP');
    // The Prices page history lists size / add-on / option prices only.
    const priceHistory = (await h.ok('Manager', 'GET', `/api/pos/menu/price-history?item_id=${m.pizza.id}&limit=500`)).json() as Json[];
    expect(priceHistory.map(row => [row.target, row.new_price])).toEqual([['SIZE', '1600.00'], ['SIZE', '1200.00']]);
  });
});

describe('branch isolation (ADR-0026)', () => {
  it('another branch sees none of ours and cannot change them; its orders keep their own prices', async () => {
    expect(await groups('OtherOwner')).toEqual([]);
    expect(errorOf(await patchGroup(delivery.id, { active: false }, 'OtherOwner'))).toEqual([404, 'PRICE_GROUP_NOT_FOUND']);
    expect(errorOf(await savePrices([{ group_id: delivery.id, size_id: m.pizza.medium, price: '1', expected_price: '1300' }], 'OtherOwner')))
      .toEqual([404, 'PRICE_GROUP_TARGET_NOT_FOUND']);
    // Same name and same order types in the other branch: allowed (per branch).
    expect((await createGroup({ name: 'Delivery', order_types: ['DELIVERY'] }, 'OtherOwner')).statusCode).toBe(201);
    const grid = (await h.ok('OtherOwner', 'GET', '/api/pos/menu/price-groups/grid')).json();
    expect(grid.rows).toEqual([]);
    expect(grid.groups.map((g: Json) => g.name)).toEqual(['Delivery']);
  });
});

describe(`migration ${MIGRATION} Down`, () => {
  it('up -> down -> up on a fresh schema restores 3.7 exactly; refuses while a price group exists', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir36bdown_${randomUUID().replaceAll('-', '')}`;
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
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir36b-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310320')) copyFileSync(join('migrations', file), join(mainDir, file));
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
      expect(full.some(d => d.startsWith('A menu_price_history.menu_price_group_price_id'))).toBe(true);
      const g = randomUUID();
      await raw(`INSERT INTO menu_price_group (id, branch_id, name, order_types) VALUES ($1, 'b1', 'Delivery', '{DELIVERY}')`, [g]);
      const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
      expect(/Rollback of slice 3\.6b refused/.test(error ?? '')).toBe(true);
      expect(await shape()).toEqual(full);
      await raw('DELETE FROM menu_price_group WHERE id = $1', [g]);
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
