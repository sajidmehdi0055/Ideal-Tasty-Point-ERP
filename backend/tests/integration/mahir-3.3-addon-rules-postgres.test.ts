import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 3.3 on real PostgreSQL (docs/engineering/mahir-3.3-addons-studio-contract.md D-1 – D-3, 3, 4):
 * an add-on group's min / max rule on create / edit (limits, min above the active add-ons refused, switching an add-on
 * off below the rule refused, audit, menu version, permission), the studio Save (rule + item links in one write, the
 * item form's links, branch isolation, deals / inactive items / switched-off group refused, nothing written on a
 * refusal), the selling menu, the cart (create, add items, pay and send, deal part choice, held draft: under min, over
 * max, within; a group switched off or without a rule is not checked), the database checks and grants, and the Down.
 * Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir33');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OTHER_BRANCH = 'branch-other';
let burgerItem: string;
/** "Sauce": A 10, B 20, C 30; rule 1 … 2 after the studio test; offered by the burger and Pepsi. */
let sauce: Json;
const sauceAddon = (name: string) => sauce.addons.find((a: Json) => a.name === name).id as string;

const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
const version = async () => (await h.admin.query(`SELECT version::text AS v FROM pos_menu_version WHERE branch_id = $1`, [BRANCH])).rows[0].v as string;
const audits = async (type: string, id: string) => (await h.admin.query(`SELECT action, menu_version::text AS menu_version, before_data, after_data
  FROM menu_audit WHERE entity_type = $1 AND entity_id = $2 ORDER BY occurred_at, id`, [type, id])).rows;
const newGroup = (body: Json, who = 'Manager') => h.call(who, 'POST', '/api/pos/menu/addon-groups', { name: uniq('G'), ...body });
const studio = (id: string, body: Json, who = 'Manager') => h.call(who, 'PUT', `/api/pos/menu/addon-groups/${id}/studio`, body);
const errorOf = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
const three = [{ name: 'A', price: '10' }, { name: 'B', price: '20' }, { name: 'C', price: '30' }];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  ({ m } = await f.setUpMenu());
  burgerItem = (await h.admin.query('SELECT menu_item_id FROM menu_item_size WHERE id = $1', [m.burger])).rows[0].menu_item_id;
  sauce = (await h.ok('Manager', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Sauce'), addons: three })).json();
  await f.openShift('Cashier', m.counter, '5000');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('the rule on create / edit (D-1)', () => {
  it('existing and new groups default to 0 / no limit; the list gives min_select, max_select and item_ids', async () => {
    expect(sauce).toMatchObject({ min_select: 0, max_select: null, item_ids: [] });
    const list = (await h.ok('Cashier', 'GET', '/api/pos/menu/addon-groups?limit=100')).json() as Json[];
    const toppings = list.find(g => g.addons.some((a: Json) => a.id === m.cheese))!;
    expect(toppings).toMatchObject({ min_select: 0, max_select: null, item_ids: [m.pizza.id] });
  });

  it('create with a rule: stored, in the create audit, one version raise; refusals change nothing', async () => {
    const before = await version();
    const created = await newGroup({ addons: three.slice(0, 2), min_select: 1, max_select: 2 });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ min_select: 1, max_select: 2 });
    expect(BigInt(await version())).toBe(BigInt(before) + 1n);
    expect((await audits('ADDON_GROUP', created.json().id))[0].after_data).toMatchObject({ min_select: 1, max_select: 2 });

    const v = await version();
    const tooHigh = await newGroup({ addons: three.slice(0, 1), min_select: 2 });
    expect(errorOf(tooHigh)).toEqual([409, 'ADDON_GROUP_MIN_TOO_HIGH']);
    expect(tooHigh.json()).toMatchObject({ min_select: 2, active_addon_count: 1 });
    expect(errorOf(await newGroup({ min_select: 1 }))).toEqual([409, 'ADDON_GROUP_MIN_TOO_HIGH']);
    for (const rule of [{ min_select: 2, max_select: 1 }, { min_select: 10 }, { min_select: -1 }, { max_select: 0 }, { max_select: 21 },
      { min_select: 1.5 }, { max_select: '2' }]) {
      expect({ rule, answer: errorOf(await newGroup({ addons: three, ...rule })) }).toEqual({ rule, answer: [400, 'VALIDATION_ERROR'] });
    }
    expect(await version()).toBe(v);
  });

  it('edit: limits against the stored rule and add-ons; audit before / after; menu.manage needed', async () => {
    const group = (await newGroup({ addons: three.slice(0, 2) })).json();
    const patch = (body: Json, who = 'Manager') => h.call(who, 'PATCH', `/api/pos/menu/addon-groups/${group.id}`, body);
    expect(errorOf(await patch({ min_select: 3 }))).toEqual([409, 'ADDON_GROUP_MIN_TOO_HIGH']);
    expect(errorOf(await patch({ min_select: 1 }, 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    const v = await version();
    expect((await patch({ min_select: 2 })).json()).toMatchObject({ min_select: 2, max_select: null });
    expect(BigInt(await version())).toBe(BigInt(v) + 1n);
    expect(errorOf(await patch({ max_select: 1 }))).toEqual([400, 'VALIDATION_ERROR']);   // below the stored min 2
    expect((await patch({ max_select: 2 })).json()).toMatchObject({ min_select: 2, max_select: 2 });
    const v2 = await version();
    expect((await patch({ max_select: 2 })).statusCode).toBe(200);   // unchanged: no version raise
    expect(await version()).toBe(v2);
    expect((await patch({ min_select: 0, max_select: null })).json()).toMatchObject({ min_select: 0, max_select: null });
    const rows = await audits('ADDON_GROUP', group.id);
    expect(rows.map(r => [r.action, r.before_data?.min_select, r.before_data?.max_select, r.after_data.min_select, r.after_data.max_select]))
      .toEqual([['CREATE', undefined, undefined, 0, null], ['UPDATE', 0, null, 2, null], ['UPDATE', 2, null, 2, 2], ['UPDATE', 2, 2, 0, null]]);
  });

  it('switching an add-on off is refused when the group would have fewer active add-ons than its min; on again is fine', async () => {
    const group = (await newGroup({ addons: three.slice(0, 2), min_select: 1 })).json();
    const [a, b] = group.addons.map((x: Json) => x.id as string);
    const off = (addonId: string, active = false) => h.call('Manager', 'PATCH', `/api/pos/menu/addon-groups/${group.id}/addons/${addonId}`, { active });
    expect((await off(a)).statusCode).toBe(200);
    const refused = await off(b);
    expect(errorOf(refused)).toEqual([409, 'ADDON_GROUP_MIN_TOO_HIGH']);
    expect(refused.json()).toMatchObject({ addon_group_id: group.id, min_select: 1, active_addon_count: 0 });
    expect((await off(a, true)).statusCode).toBe(200);
    expect((await off(b)).statusCode).toBe(200);
  });
});

describe('the studio Save (D-2)', () => {
  it('rule + links in one write: one version raise, one ADDON_GROUP audit, one ITEM audit per changed item; the item form shows the links', async () => {
    const v = await version();
    const saved = await studio(sauce.id, { min_select: 1, max_select: 2, item_ids: [burgerItem, m.pepsi.id] });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ min_select: 1, max_select: 2, item_count: 2, item_ids: [burgerItem, m.pepsi.id].sort() });
    expect(saved.headers['x-menu-version']).toBe(String(BigInt(v) + 1n));
    expect(await version()).toBe(String(BigInt(v) + 1n));
    const groupAudit = await audits('ADDON_GROUP', sauce.id);
    expect(groupAudit.at(-1)).toMatchObject({ action: 'UPDATE', menu_version: String(BigInt(v) + 1n),
      before_data: { min_select: 0, max_select: null }, after_data: { min_select: 1, max_select: 2 } });
    const burgerAudit = (await audits('ITEM', burgerItem)).at(-1);
    expect(burgerAudit).toMatchObject({ action: 'UPDATE', before_data: { addon_group_ids: [] }, after_data: { addon_group_ids: [sauce.id] } });
    const item = (await h.ok('Manager', 'GET', `/api/pos/menu/items/${burgerItem}`)).json();
    expect(item.addon_groups.map((g: Json) => g.addon_group_id)).toEqual([sauce.id]);
    // The pizza keeps its own group and gets none; a second Save with the same body changes nothing.
    expect((await h.ok('Manager', 'GET', `/api/pos/menu/items/${m.pizza.id}`)).json().addon_groups).toHaveLength(1);
    const again = await studio(sauce.id, { min_select: 1, max_select: 2, item_ids: [m.pepsi.id, burgerItem] });
    expect(again.statusCode).toBe(200);
    expect(await version()).toBe(String(BigInt(v) + 1n));
  });

  it('unticking switches the link off (kept, never deleted); a new link goes last on an item with other groups', async () => {
    const extra = (await newGroup({ addons: three })).json();
    expect((await studio(extra.id, { min_select: 0, max_select: null, item_ids: [m.pizza.id, burgerItem] })).statusCode).toBe(200);
    const pizza = (await h.ok('Manager', 'GET', `/api/pos/menu/items/${m.pizza.id}`)).json();
    expect(pizza.addon_groups.map((g: Json) => g.addon_group_id).at(-1)).toBe(extra.id);
    const v = await version();
    const off = await studio(extra.id, { min_select: 0, max_select: null, item_ids: [] });
    expect(off.json()).toMatchObject({ item_count: 0, item_ids: [] });
    expect(BigInt(await version())).toBe(BigInt(v) + 1n);
    expect(await h.count('SELECT count(*) AS n FROM menu_item_addon_group WHERE addon_group_id = $1 AND NOT active', [extra.id])).toBe(2);
    expect((await audits('ADDON_GROUP', extra.id)).filter(r => r.action === 'UPDATE')).toHaveLength(0);   // the rule did not change
    expect((await audits('ITEM', m.pizza.id)).at(-1)!.after_data.addon_group_ids).not.toContain(extra.id);
  });

  it('refusals change nothing: deal 400, unknown / other branch 404, inactive item 409, switched-off group 409, min too high 409, 403', async () => {
    const group = (await newGroup({ addons: three.slice(0, 1) })).json();
    const body = (extra: Json) => ({ min_select: 0, max_select: null, item_ids: [burgerItem], ...extra });
    const otherCategory = (await h.ok('OtherOwner', 'POST', '/api/pos/menu/categories', { name: uniq('C') })).json().id;
    const otherDept = (await h.ok('OtherOwner', 'POST', '/api/pos/departments', { name: uniq('D') })).json().id;
    const otherItem = (await h.ok('OtherOwner', 'POST', '/api/pos/menu/items', {
      kind: 'ITEM', name: uniq('X'), category_id: otherCategory, department_id: otherDept, price: '100' })).json().id;
    const offItem = (await h.ok('Manager', 'POST', '/api/pos/menu/items', {
      kind: 'ITEM', name: uniq('Off'), category_id: (await h.ok('Manager', 'GET', `/api/pos/menu/items/${burgerItem}`)).json().category_id,
      department_id: m.pizzaDept, price: '100' })).json().id;
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${offItem}`, { active: false });
    const v = await version();
    expect(errorOf(await studio(group.id, body({ item_ids: [burgerItem, m.deal.id] })))).toEqual([400, 'VALIDATION_ERROR']);
    const missing = await studio(group.id, body({ item_ids: [burgerItem, otherItem] }));
    expect([...errorOf(missing), missing.json().ids]).toEqual([404, 'MENU_ITEM_NOT_FOUND', [otherItem]]);
    const inactive = await studio(group.id, body({ item_ids: [offItem] }));
    expect([...errorOf(inactive), inactive.json().ids]).toEqual([409, 'MENU_ITEM_INACTIVE', [offItem]]);
    expect(errorOf(await studio(group.id, body({ min_select: 2 })))).toEqual([409, 'ADDON_GROUP_MIN_TOO_HIGH']);
    expect(errorOf(await studio(group.id, body({ min_select: 2, max_select: 1 })))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await studio(group.id, { min_select: 0, item_ids: [] }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await studio(group.id, body({ item_ids: [burgerItem, burgerItem] })))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await studio(randomUUID(), body({})))).toEqual([404, 'ADDON_GROUP_NOT_FOUND']);
    expect(errorOf(await studio(group.id, body({}), 'OtherOwner'))).toEqual([404, 'ADDON_GROUP_NOT_FOUND']);
    expect(errorOf(await studio(group.id, body({}), 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/addon-groups/${group.id}`, { active: false });
    const v2 = await version();
    expect(errorOf(await studio(group.id, body({})))).toEqual([409, 'ADDON_GROUP_INACTIVE']);
    expect(await version()).toBe(v2);
    expect(BigInt(v2)).toBe(BigInt(v) + 1n);   // only the switch-off
    expect(await h.count('SELECT count(*) AS n FROM menu_item_addon_group WHERE addon_group_id = $1', [group.id])).toBe(0);
    // A switched-off group may still have its rule changed and links removed (never newly linked).
    expect((await studio(group.id, body({ item_ids: [], min_select: 1 }))).json()).toMatchObject({ min_select: 1, item_ids: [] });
  });
});

describe('the selling menu and the cart (D-3)', () => {
  const burgerWith = (names: string[], total: string) => ({ ...ITEM(m.burger, 1, total), addon_ids: names.map(sauceAddon) });
  const send = (lines: unknown[], total: string) => post('Cashier', '/api/pos/orders', f.takeaway(lines, total));

  it('the selling menu gives each group its min_select / max_select', async () => {
    const menu = (await h.ok('Cashier', 'GET', '/api/pos/menu')).json();
    const group = menu.addon_groups.find((g: Json) => g.id === sauce.id);
    expect(group).toMatchObject({ min_select: 1, max_select: 2 });
    expect(menu.addon_groups.find((g: Json) => g.addons.some((a: Json) => a.id === m.cheese))).toMatchObject({ min_select: 0, max_select: null });
    const burger = menu.categories.flatMap((c: Json) => c.items).find((i: Json) => i.id === burgerItem);
    expect(burger.addon_group_ids).toEqual([sauce.id]);
  });

  it('create order: under min and over max -> 409 ADDON_RULE_BROKEN (line, group, rule, chosen), nothing written; within -> 201', async () => {
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    const under = await send([ITEM(m.pizza.medium, 1, '1200.00'), burgerWith([], '850.00')], '2050.00');
    expect(errorOf(under)).toEqual([409, 'ADDON_RULE_BROKEN']);
    expect(under.json().lines).toEqual([{ line_index: 1, addon_group_id: sauce.id, min_select: 1, max_select: 2, chosen: 0 }]);
    const over = await send([burgerWith(['A', 'B', 'C'], '910.00')], '910.00');
    expect(over.json().lines).toEqual([{ line_index: 0, addon_group_id: sauce.id, min_select: 1, max_select: 2, chosen: 3 }]);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
    expect((await send([burgerWith(['A'], '860.00')], '860.00')).statusCode).toBe(201);
    const two = await send([burgerWith(['A', 'C'], '890.00'), { ...ITEM(m.pizza.medium, 1, '1350.00'), addon_ids: [m.cheese] }], '2240.00');
    expect(two.statusCode).toBe(201);
  });

  it('a deal part choice is checked per choice (part_index); within -> its add-ons are charged as today', async () => {
    const deal = (drinks: { size: string; n: number; addons?: string[] }[], total: string) => ({
      kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: total,
      parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 },
        ...drinks.map(d => ({ part_id: m.deal.drinkPart, size_id: d.size, quantity: d.n, ...(d.addons ? { addon_ids: d.addons.map(sauceAddon) } : {}) }))],
    });
    const broken = await send([deal([{ size: m.sevenUp.size, n: 1 }, { size: m.pepsi.size, n: 1 }], '2000.00')], '2000.00');
    expect(errorOf(broken)).toEqual([409, 'ADDON_RULE_BROKEN']);
    expect(broken.json().lines).toEqual([{ line_index: 0, part_index: 2, addon_group_id: sauce.id, min_select: 1, max_select: 2, chosen: 0 }]);
    const ok = await send([deal([{ size: m.pepsi.size, n: 2, addons: ['B'] }], '2040.00')], '2040.00');
    expect(ok.statusCode).toBe(201);
    expect(ok.json().items_total).toBe('2040.00');
  });

  it('add items and pay and send are checked the same way', async () => {
    const order = (await send([burgerWith(['A'], '860.00')], '860.00')).json();
    const add = (lines: unknown[], total: string) => post('Cashier', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: total, lines });
    const refused = await add([burgerWith(['A', 'B', 'C'], '910.00')], '910.00');
    expect(errorOf(refused)).toEqual([409, 'ADDON_RULE_BROKEN']);
    expect((await add([burgerWith(['B'], '870.00')], '870.00')).statusCode).toBe(201);
    const pay = await f.payAndSend('Cashier', f.takeaway([burgerWith([], '850.00')], '850.00'), f.payment('850.00', [f.cash('850.00')]));
    expect(errorOf(pay)).toEqual([409, 'ADDON_RULE_BROKEN']);
  });

  it('a held draft is kept as it was; sending it now must follow the rule', async () => {
    const draft = await post('Cashier', '/api/pos/drafts', { pos_counter_id: m.counter, order_type: 'TAKEAWAY', lines: [
      { line_kind: 'ITEM', menu_item_id: burgerItem, menu_item_size_id: m.burger, deal_part_id: null, item_name: 'Burger', size_name: 'Regular',
        quantity: 1, unit_price: '850', addons: [], instruction: null },
    ] });
    expect(draft.statusCode).toBe(201);
    expect(errorOf(await send([burgerWith([], '850.00')], '850.00'))).toEqual([409, 'ADDON_RULE_BROKEN']);
  });

  it('a switched-off group is not offered, so not checked; switched on again it is', async () => {
    await h.ok('Manager', 'PATCH', `/api/pos/menu/addon-groups/${sauce.id}`, { active: false });
    expect((await send([ITEM(m.burger, 1, '850.00')], '850.00')).statusCode).toBe(201);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/addon-groups/${sauce.id}`, { active: true });
    expect(errorOf(await send([ITEM(m.burger, 1, '850.00')], '850.00'))).toEqual([409, 'ADDON_RULE_BROKEN']);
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
    }
    finally {
      client.release();
    }
  }

  it('the runtime role sets the rule; the checks refuse min 10, max 0 / 21 and max below min', async () => {
    const group = (await newGroup({ addons: three })).json();
    const set = (min: number, max: number | null) => asRuntime(c => c.query('UPDATE menu_addon_group SET min_select = $2, max_select = $3 WHERE id = $1', [group.id, min, max]));
    expect(await set(3, 3)).toBeNull();
    expect(await set(10, null)).toMatch(/menu_addon_group_min_select/);
    expect(await set(0, 0)).toMatch(/menu_addon_group_max_select/);
    expect(await set(0, 21)).toMatch(/menu_addon_group_max_select/);
    expect(await set(3, 2)).toMatch(/menu_addon_group_select_range/);
    expect(await asRuntime(c => c.query(`INSERT INTO menu_addon_group (id, branch_id, name, min_select, max_select) VALUES ($1, $2, $3, 0, 5)`,
      [randomUUID(), BRANCH, uniq('R')]))).toBeNull();
  });
});

const MIGRATION_33 = '202612310050_addon_group_rules';

describe('migration 202612310050 Down', () => {
  it('up → down → up on a fresh schema restores 3.2 exactly; refuses while a group has a min or a max', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir33down_${randomUUID().replaceAll('-', '')}`;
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
    const refused = /Rollback of slice 3\.3 refused/;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir33-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310050')) copyFileSync(join('migrations', file), join(mainDir, file));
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
      // Later slices (e.g. Mahir 5.5) are rolled back first so each Down targets 3.3 itself.
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION_33);
      const full = await shape();
      expect(full.some(d => d.startsWith('A menu_addon_group.min_select smallint 0 NO'))).toBe(true);
      expect(full.some(d => d.startsWith('A menu_addon_group.max_select smallint  YES'))).toBe(true);
      for (const [label, min, max] of [['a min', 1, null], ['a max', 0, 3]] as const) {
        await raw(`INSERT INTO menu_addon_group (id, branch_id, name, min_select, max_select) VALUES ($1, 'b1', 'g', $2, $3)`, [randomUUID(), min, max]);
        const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
        expect({ label, refused: refused.test(error ?? '') }).toEqual({ label, refused: true });
        expect(await shape()).toEqual(full);
        await raw('DELETE FROM menu_addon_group');
      }
      // A group with today's defaults does not block it.
      await raw(`INSERT INTO menu_addon_group (id, branch_id, name) VALUES ($1, 'b1', 'g')`, [randomUUID()]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION_33);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);

  it('refuses while the harness schema holds group rules', async () => {
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION_33);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 3\.3 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'min_select'`, [h.schema])).toBe(1);
  }, 60_000);
});
