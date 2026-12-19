import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 5.2 recipe tools on real PostgreSQL (docs/engineering/mahir-5.2-recipe-tools-contract.md 2, 3, 6):
 * the migration (fresh, re-run, upgrade from main's head with RCP-1 / 5.1 / 5.3 data, Down), the runtime grants,
 * recipe groups (shared named-list code) with their audit, the insert-only group of a recipe head on sizes, add-ons
 * and batch recipes, the list filter, and the recipe import through the data-import module and RecipeService.save.
 */
const MIGRATION = '202612310090_inventory_recipe_tools';
const MAIN_HEAD = '202612310070_inventory_wastage';
/** The newest migration file: later slices (e.g. Mahir 1.8) follow 5.2 and are rolled back first so a Down targets 5.2 itself. */
const NEWEST = readdirSync('migrations').filter(name => name.endsWith('.sql')).sort().at(-1)!.replace(/\.sql$/, '');
const h = createHarness('rcp52');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const connectionString = () => process.env.TEST_DATABASE_URL!;
const latest = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name as string;
const user = (name: string) => h.users[name]!.id;

const putGroup = (who: string, path: string, groupId: string | null) => h.call(who, 'PUT', `${path}/group`, { group_id: groupId });
const newGroup = async (name = uniq('Biryani')) => (await h.ok('Owner', 'POST', '/api/inventory/recipe-groups', { name })).json() as Json;
const assignments = (recipeTarget: string) => h.count(
  `SELECT count(*) AS n FROM menu_recipe_group_assignment a JOIN menu_recipe r ON r.id = a.recipe_id WHERE COALESCE(r.target_id, r.wip_item_id) = $1`, [recipeTarget]);
const versionsOf = (recipeTarget: string) => h.count(
  `SELECT count(*) AS n FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id WHERE COALESCE(r.target_id, r.wip_item_id) = $1`, [recipeTarget]);
const menuSave = (who: string, target: string, lines: Json[], base: string | null = null, note?: string) =>
  h.call(who, 'PUT', `/api/inventory/recipes/${target}`, { base_version_id: base, lines, ...(note ? { change_note: note } : {}) }, key());
const line = (itemId: string, quantity: string) => ({ item_id: itemId, pack_variant_id: null, quantity });

async function previewAs(who: string, kind: string, csv: string) {
  return h.call(who, 'POST', '/api/admin/imports/preview', { kind, file_name: `${kind}.csv`, csv });
}
async function commitAs(who: string, kind: string, csv: string, checksum: string) {
  return h.call(who, 'POST', '/api/admin/imports/commit', { kind, file_name: `${kind}.csv`, csv, checksum });
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  // RCP-1 / 5.1 / 5.3 data present for the upgrade: a menu recipe with order types and a batch recipe.
  const menu = await menuSave('Owner', f.menu.pizza.large, [line(f.cheese.id, '0.18'), { ...line(f.oil.id, '0.01'), order_types: ['TAKEAWAY'] }]);
  if (menu.statusCode !== 200) throw new Error(`menu recipe: ${menu.body}`);
  const batch = await h.call('Owner', 'PUT', `/api/inventory/batch-recipes/${f.dough.id}`,
    { base_version_id: null, output_quantity: '10', lines: [{ ...line(f.oil.id, '0.5'), waste_pct: '2' }] }, key());
  if (batch.statusCode !== 200) throw new Error(`batch recipe: ${batch.body}`);
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
}, 240_000);
afterAll(() => h.tearDown());

describe('migration (contract 2)', () => {
  it('later slices rolled back first; Down without 5.2 data keeps every recipe; Up again (upgrade from main\'s head with data); re-run is a no-op', async () => {
    expect(await latest()).toBe(NEWEST);
    await runAuthoritativeMigrateDownTo(connectionString(), h.schema, MIGRATION);
    expect(await latest()).toBe(MIGRATION);
    const data = async () => ({
      heads: await h.count('SELECT count(*) AS n FROM menu_recipe'),
      versions: await h.count('SELECT count(*) AS n FROM menu_recipe_version'),
      limited: await h.count('SELECT count(*) AS n FROM menu_recipe_line WHERE order_types IS NOT NULL'),
      waste: await h.count('SELECT count(*) AS n FROM menu_recipe_line WHERE waste_pct IS NOT NULL'),
      kinds: (await h.admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'import_batch_kind_check' AND conrelid = 'import_batch'::regclass`)).rows[0].d as string,
    });
    const before = await data();
    expect(before.kinds).toContain(`'menu_recipes'::text, 'batch_recipes'::text`);
    await runAuthoritativeMigrateDown(connectionString(), h.schema);
    expect(await latest()).toBe(MAIN_HEAD);
    expect((await h.admin.query(`SELECT to_regclass('recipe_group') AS a, to_regclass('menu_recipe_group_assignment') AS b,
      to_regclass('recipe_group_audit') AS c`)).rows[0]).toEqual({ a: null, b: null, c: null });
    expect(await data()).toEqual({ ...before, kinds: before.kinds.replace(`, 'menu_recipes'::text, 'batch_recipes'::text`, '') });
    await runAuthoritativeMigrate(connectionString(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await latest()).toBe(NEWEST);
    expect(await h.count('SELECT count(*) AS n FROM pgmigrations WHERE name = $1', [MIGRATION])).toBe(1);
    // Later slices may add import kinds after 5.2's (3.7: menu_sizes, menu_prices): 5.2's list is kept as the start.
    expect(await data()).toEqual({ ...before, kinds: expect.stringContaining(before.kinds.replace(/\]\)\)\)$/, '')) });
    const names = async () => (await h.admin.query('SELECT name FROM pgmigrations ORDER BY name')).rows.map((r: Json) => r.name);
    const applied = await names();
    await runAuthoritativeMigrate(connectionString(), h.schema);
    expect(await names()).toEqual(applied);
  }, 180_000);

  it('fresh schema: main\'s head -> Up -> Down leaves the schema exactly as before', async () => {
    const schema = `rcp52fresh_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: connectionString(), options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE connamespace = $1::text::regnamespace
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname || ' ' || md5(pg_get_triggerdef(t.oid)) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'R ' || relname || ' ' || relkind::text FROM pg_class WHERE relnamespace = $1::text::regnamespace
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const mainDir = mkdtempSync(join(tmpdir(), 'rcp52-main-'));
    for (const file of readdirSync('migrations').filter(name => name <= `${MAIN_HEAD}.sql`)) copyFileSync(join('migrations', file), join(mainDir, file));
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString(), schema, undefined, mainDir);
      const before = await shape();
      // Up to 5.2 only (later slices follow it), so the single Down below is 5.2's own.
      await runAuthoritativeMigrate(connectionString(), schema, MIGRATION);
      expect(await shape()).not.toEqual(before);
      await runAuthoritativeMigrateDown(connectionString(), schema);
      expect(await shape()).toEqual(before);
      // A changed kind list (someone else's edit) refuses the Up instead of overwriting it.
      await admin.query(`ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check, ADD CONSTRAINT import_batch_kind_check CHECK (kind IN ('units'))`);
      await expect(runAuthoritativeMigrate(connectionString(), schema, MIGRATION)).rejects.toThrow(/not the expected definition/);
    } finally {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 180_000);
});

describe('grants (contract 2.2)', () => {
  it('the runtime inserts groups, audit and assignments; stamped columns, UPDATE / DELETE of assignments and branch changes are denied', async () => {
    const may = async (table: string, column: string, privilege: string) => (await h.admin.query(
      'SELECT has_column_privilege($1, $2, $3, $4) AS ok', [h.role, `${h.schema}.${table}`, column, privilege])).rows[0].ok as boolean;
    for (const column of ['id', 'actor_role', 'assigned_at']) expect(await may('menu_recipe_group_assignment', column, 'INSERT'), column).toBe(false);
    for (const column of ['branch_id', 'recipe_id', 'group_id', 'actor_id']) {
      expect(await may('menu_recipe_group_assignment', column, 'INSERT'), column).toBe(true);
      expect(await may('menu_recipe_group_assignment', column, 'UPDATE'), column).toBe(false);
    }
    for (const column of ['id', 'branch_id', 'created_at']) expect(await may('recipe_group', column, 'UPDATE'), column).toBe(false);
    for (const column of ['name', 'active', 'updated_at']) expect(await may('recipe_group', column, 'UPDATE'), column).toBe(true);
    for (const table of ['recipe_group', 'recipe_group_audit', 'menu_recipe_group_assignment']) {
      for (const privilege of ['DELETE', 'TRUNCATE']) {
        expect((await h.admin.query('SELECT has_table_privilege($1, $2, $3) AS ok', [h.role, `${h.schema}.${table}`, privilege])).rows[0].ok, `${table} ${privilege}`).toBe(false);
      }
    }
    const group = await newGroup();
    const head = (await h.admin.query('SELECT id FROM menu_recipe WHERE target_id = $1', [f.menu.pizza.large])).rows[0].id as string;
    await expect(h.runtime.query(`INSERT INTO menu_recipe_group_assignment (branch_id, recipe_id, group_id, actor_id, actor_role)
      VALUES ('branch-main', $1, $2, $3, 'OWNER')`, [head, group.id, user('Owner')])).rejects.toThrow(/permission denied/);
    // The role is not sent: the database stamps it from the user row.
    await h.runtime.query(`INSERT INTO menu_recipe_group_assignment (branch_id, recipe_id, group_id, actor_id) VALUES ('branch-main', $1, $2, $3)`,
      [head, group.id, user('Manager')]);
    expect((await h.admin.query('SELECT actor_role FROM menu_recipe_group_assignment WHERE recipe_id = $1 ORDER BY id DESC LIMIT 1', [head])).rows[0].actor_role)
      .toBe('MANAGER');
    await expect(h.runtime.query('UPDATE menu_recipe_group_assignment SET group_id = NULL WHERE recipe_id = $1', [head])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query(`UPDATE recipe_group SET branch_id = 'x' WHERE id = $1`, [group.id])).rejects.toThrow(/permission denied/);
    // The schema owner too: history is never changed or deleted.
    await expect(h.admin.query('DELETE FROM menu_recipe_group_assignment WHERE recipe_id = $1', [head])).rejects.toThrow();
    await expect(h.admin.query('DELETE FROM recipe_group WHERE id = $1', [group.id])).rejects.toThrow();
    await expect(h.admin.query(`UPDATE recipe_group SET branch_id = 'x' WHERE id = $1`, [group.id])).rejects.toThrow(/immutable/);
    // An actor of another branch, the same group again, a switched-off group: refused by the database.
    await expect(h.runtime.query(`INSERT INTO menu_recipe_group_assignment (branch_id, recipe_id, group_id, actor_id) VALUES ('branch-main', $1, NULL, $2)`,
      [head, user('Other')])).rejects.toThrow(/ACTOR_INVALID/);
    await expect(h.runtime.query(`INSERT INTO menu_recipe_group_assignment (branch_id, recipe_id, group_id, actor_id) VALUES ('branch-main', $1, $2, $3)`,
      [head, group.id, user('Owner')])).rejects.toThrow(/RECIPE_GROUP_UNCHANGED/);
    expect((await putGroup('Owner', `/api/inventory/recipes/${f.menu.pizza.large}`, null)).statusCode).toBe(200);
  });
});

describe('recipe groups (contract 1.1, 3.1)', () => {
  it('create, rename, switch off / on with audit rows; duplicate any case; permissions; another branch is separate', async () => {
    const name = uniq('Pizza');
    const created = await h.call('Manager', 'POST', '/api/inventory/recipe-groups', { name: `  ${name} ` });
    expect(created.statusCode).toBe(201);
    const group = created.json();
    expect(group).toMatchObject({ name, active: true, recipe_count: 0 });
    const dup = await h.call('Head', 'POST', '/api/inventory/recipe-groups', { name: name.toUpperCase() });
    expect([dup.statusCode, dup.json().error, dup.json().existing_id]).toEqual([409, 'DUPLICATE_RECIPE_GROUP_NAME', group.id]);
    expect((await h.call('Pizza', 'GET', '/api/inventory/recipe-groups')).statusCode).toBe(403);
    expect((await h.call('Keeper', 'POST', '/api/inventory/recipe-groups', { name: uniq('K') })).statusCode).toBe(403);
    const audits = () => h.count('SELECT count(*) AS n FROM recipe_group_audit WHERE group_id = $1', [group.id]);
    expect(await audits()).toBe(1);
    expect((await h.ok('Owner', 'PATCH', `/api/inventory/recipe-groups/${group.id}`, { name, active: true })).json().updated_at).toBe(group.updated_at);
    expect(await audits()).toBe(1);
    const off = (await h.ok('Owner', 'PATCH', `/api/inventory/recipe-groups/${group.id}`, { active: false })).json();
    expect(off.active).toBe(false);
    expect((await h.admin.query(`SELECT action, actor_role, before_data->>'active' AS b, after_data->>'active' AS a FROM recipe_group_audit
      WHERE group_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [group.id])).rows[0]).toEqual({ action: 'UPDATE', actor_role: 'OWNER', b: 'true', a: 'false' });
    expect((await h.ok('Head', 'GET', `/api/inventory/recipe-groups?active=false&search=${encodeURIComponent(name.slice(0, 9))}`)).json()
      .map((g: Json) => g.id)).toEqual([group.id]);
    expect((await h.ok('Owner', 'PATCH', `/api/inventory/recipe-groups/${group.id}`, { active: true })).json().active).toBe(true);
    expect((await h.call('Owner', 'PATCH', `/api/inventory/recipe-groups/${randomUUID()}`, { active: true })).json().error).toBe('RECIPE_GROUP_NOT_FOUND');
    expect((await h.ok('Other', 'GET', '/api/inventory/recipe-groups')).json().some((g: Json) => g.id === group.id)).toBe(false);
    expect((await h.call('Other', 'PATCH', `/api/inventory/recipe-groups/${group.id}`, { active: false })).statusCode).toBe(404);
    expect((await h.call('Other', 'POST', '/api/inventory/recipe-groups', { name })).statusCode).toBe(201);
  });
});

describe('the group of a recipe (contract 1.2, 3.1, 3.2)', () => {
  it('size without a head: head created, no version, still MISSING; same value writes nothing; change and clear are kept', async () => {
    const a = await newGroup();
    const b = await newGroup();
    const target = f.menu.pizza.medium;
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe WHERE target_id = $1', [target])).toBe(0);
    const set = await putGroup('Head', `/api/inventory/recipes/${target}`, a.id);
    expect([set.statusCode, set.json()]).toEqual([200, { group: { id: a.id, name: a.name, active: true } }]);
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe WHERE target_id = $1', [target])).toBe(1);
    expect(await versionsOf(target)).toBe(0);
    const detail = (await h.ok('Owner', 'GET', `/api/inventory/recipes/${target}`)).json();
    expect([detail.group, detail.active, detail.waiting]).toEqual([{ id: a.id, name: a.name, active: true }, null, null]);
    const missing = (await h.ok('Owner', 'GET', `/api/inventory/recipes?kind=SIZE&state=MISSING&group_id=${a.id}`)).json();
    expect(missing.map((r: Json) => [r.target.id, r.group?.id])).toEqual([[target, a.id]]);
    expect((await h.admin.query('SELECT actor_role FROM menu_recipe_group_assignment ORDER BY id DESC LIMIT 1')).rows[0].actor_role).toBe('KITCHEN');
    expect((await putGroup('Owner', `/api/inventory/recipes/${target}`, a.id)).json().group.id).toBe(a.id);
    expect(await assignments(target)).toBe(1);
    expect((await putGroup('Owner', `/api/inventory/recipes/${target}`, b.id)).json().group.id).toBe(b.id);
    expect((await putGroup('Owner', `/api/inventory/recipes/${target}`, null)).json()).toEqual({ group: null });
    expect((await putGroup('Owner', `/api/inventory/recipes/${target}`, null)).json()).toEqual({ group: null });
    expect(await assignments(target)).toBe(3);
    // Clearing a target that has no head writes nothing (no head is created).
    const empty = f.menu.mango.size;
    expect((await putGroup('Owner', `/api/inventory/recipes/${empty}`, null)).json()).toEqual({ group: null });
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe WHERE target_id = $1', [empty])).toBe(0);
  });

  it('add-on and batch recipes; non-WIP 409, unknown target 404, other-branch group 404; recipe_count', async () => {
    const g = await newGroup();
    expect((await putGroup('Owner', `/api/inventory/recipes/${f.menu.cheese}`, g.id)).statusCode).toBe(200);
    expect((await putGroup('Owner', `/api/inventory/batch-recipes/${f.dough.id}`, g.id)).json().group.id).toBe(g.id);
    expect((await h.ok('Owner', 'GET', `/api/inventory/batch-recipes/${f.dough.id}`)).json().group.id).toBe(g.id);
    expect((await putGroup('Owner', `/api/inventory/batch-recipes/${f.cheese.id}`, g.id)).json().error).toBe('BATCH_ITEM_NOT_WIP');
    expect((await putGroup('Owner', `/api/inventory/recipes/${randomUUID()}`, g.id)).json().error).toBe('RECIPE_TARGET_NOT_FOUND');
    expect((await putGroup('Owner', `/api/inventory/batch-recipes/${f.dough.id}`, randomUUID())).json().error).toBe('RECIPE_GROUP_NOT_FOUND');
    const other = (await h.ok('Other', 'POST', '/api/inventory/recipe-groups', { name: uniq('Theirs') })).json();
    const cross = await putGroup('Owner', `/api/inventory/recipes/${f.menu.cheese}`, other.id);
    expect([cross.statusCode, cross.json().error]).toEqual([404, 'RECIPE_GROUP_NOT_FOUND']);
    expect((await putGroup('Other', `/api/inventory/recipes/${f.menu.cheese}`, other.id)).json().error).toBe('RECIPE_TARGET_NOT_FOUND');
    expect((await putGroup('Pizza', `/api/inventory/recipes/${f.menu.cheese}`, null)).statusCode).toBe(403);
    expect((await h.ok('Owner', 'GET', '/api/inventory/recipe-groups')).json().find((x: Json) => x.id === g.id).recipe_count).toBe(2);
    // Filters: BATCH and ADDON by group; "none" leaves them out.
    expect((await h.ok('Owner', 'GET', `/api/inventory/recipes?kind=BATCH&group_id=${g.id}`)).json().map((r: Json) => r.target.id)).toEqual([f.dough.id]);
    expect((await h.ok('Owner', 'GET', `/api/inventory/recipes?kind=ADDON&group_id=${g.id}`)).json().map((r: Json) => r.target.id)).toEqual([f.menu.cheese]);
    const none = (await h.ok('Owner', 'GET', '/api/inventory/recipes?kind=BATCH&group_id=none&limit=200')).json();
    expect(none.some((r: Json) => r.target.id === f.dough.id)).toBe(false);
    expect(none.some((r: Json) => r.target.id === f.sauce.id && r.group === null)).toBe(true);
    expect((await h.call('Owner', 'GET', '/api/inventory/recipes?group_id=all')).statusCode).toBe(400);
  });

  it('works while a change waits (no version written); a switched-off group is kept but not given; clearing it is allowed', async () => {
    const target = f.menu.pepsi.size;
    const first = await menuSave('Owner', target, [line(f.cheese.id, '1')]);
    expect(first.json().outcome).toBe('ACTIVE');
    const waiting = await menuSave('Head', target, [line(f.cheese.id, '2')], first.json().version.id, 'More cheese');
    expect(waiting.json().outcome).toBe('PENDING');
    const g = await newGroup();
    const versions = await versionsOf(target);
    expect((await putGroup('Head', `/api/inventory/recipes/${target}`, g.id)).statusCode).toBe(200);
    expect(await versionsOf(target)).toBe(versions);
    await h.ok('Owner', 'PATCH', `/api/inventory/recipe-groups/${g.id}`, { active: false });
    expect((await h.ok('Owner', 'GET', `/api/inventory/recipes/${target}`)).json().group).toEqual({ id: g.id, name: g.name, active: false });
    const refused = await putGroup('Owner', `/api/inventory/recipes/${f.menu.sevenUp.size}`, g.id);
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'RECIPE_GROUP_INACTIVE']);
    expect((await putGroup('Owner', `/api/inventory/recipes/${target}`, g.id)).json().group.active).toBe(false);
    expect((await putGroup('Owner', `/api/inventory/recipes/${target}`, null)).json()).toEqual({ group: null });
  });

  it('a head created by a group set changes no sale: POS-6 still NO_RECIPE', async () => {
    const g = await newGroup();
    await h.addUser('Cashier', 'CASHIER');
    await h.addUser('PizzaScreen', 'STATION', { department: f.menu.pizzaDept });
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
    const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Cat52') })).json().id;
    const size = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Grouped'), category_id: category,
      department_id: f.menu.pizzaDept, sizes: [{ name: 'Regular', price: '500' }] })).json().sizes[0].id;
    expect((await putGroup('Owner', `/api/inventory/recipes/${size}`, g.id)).statusCode).toBe(200);
    await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
    await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: f.menu.counter, opening_float: '0' }, 201);
    const order = await h.call('Cashier', 'POST', '/api/pos/orders', { pos_counter_id: f.menu.counter, order_type: 'TAKEAWAY', menu_version: await h.menuVersion(),
      expected_total: '500.00', lines: [{ kind: 'ITEM', size_id: size, quantity: 1, expected_line_total: '500.00' }] }, { 'idempotency-key': `k-${randomUUID()}` });
    expect(order.statusCode, order.body).toBe(201);
    const o = order.json();
    const ticket = o.tickets.find((t: Json) => t.department_id === f.menu.pizzaDept).id;
    expect((await h.call('PizzaScreen', 'POST', `/api/kds/tickets/${ticket}/ready`, {})).statusCode).toBe(200);
    expect((await h.admin.query('SELECT kind FROM sale_consumption WHERE order_line_id = $1', [o.lines[0].id])).rows).toEqual([{ kind: 'NO_RECIPE' }]);
  }, 60_000);
});

describe('recipe import (contract 3.3)', () => {
  const names = async () => {
    const q = async (sql: string, id: string) => (await h.admin.query(sql, [id])).rows[0].name as string;
    return {
      sevenUp: await q('SELECT i.name FROM menu_item i JOIN menu_item_size s ON s.menu_item_id = i.id WHERE s.id = $1', f.menu.sevenUp.size),
      toppings: await q('SELECT g.name FROM menu_addon_group g JOIN menu_addon a ON a.addon_group_id = g.id WHERE a.id = $1', f.menu.cheese),
      block: await q('SELECT u.name FROM pack_variant pv JOIN uom_master u ON u.id = pv.pack_uom_id WHERE pv.id = $1', f.cheeseBlock),
    };
  };

  it('Owner imports a menu and a batch file through the save path (ACTIVE, audit, one import_batch row each); a re-import skips all', async () => {
    const n = await names();
    const group = await newGroup();
    // The add-on already has a group (earlier test) but no version: NEW.
    const menuCsv = 'menu_item,size,addon_group,addon,group,stock_item,quantity,unit,order_types\n'
      + `"${n.sevenUp}",Regular,,,"${group.name}",${f.cheese.item_code},1,"${n.block}",dine_in;takeaway\n`
      + `,,"${n.toppings}",Extra cheese,,${f.oil.item_code},0.05,,\n`
      + `"${n.sevenUp}",regular,,,,${f.oil.item_code},0.2,,\n`;
    const preview = await previewAs('Owner', 'menu_recipes', menuCsv);
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().rows.map((r: Json) => r.status)).toEqual(['NEW', 'NEW', 'NEW']);
    const audits = () => h.count(`SELECT count(*) AS n FROM menu_recipe_audit WHERE action = 'ACTIVATE'`);
    const auditsBefore = await audits();
    const committed = await commitAs('Owner', 'menu_recipes', menuCsv, preview.json().checksum);
    expect(committed.statusCode, committed.body).toBe(201);
    expect(committed.json()).toMatchObject({ kind: 'menu_recipes', rows_total: 3, rows_new: 3, rows_skipped: 0 });
    const detail = (await h.ok('Owner', 'GET', `/api/inventory/recipes/${f.menu.sevenUp.size}`)).json();
    expect(detail.active.lines.map((l: Json) => [l.item_id, l.quantity, l.pack_variant_id, l.order_types]))
      .toEqual([[f.cheese.id, '1', f.cheeseBlock, ['DINE_IN', 'TAKEAWAY']], [f.oil.id, '0.2', null, null]]);
    expect(detail.active.proposed_by.role).toBe('OWNER');
    expect(detail.group.id).toBe(group.id);
    expect((await h.ok('Owner', 'GET', `/api/inventory/recipes/${f.menu.cheese}`)).json().active.lines.length).toBe(1);
    expect(await audits()).toBe(auditsBefore + 2);
    expect((await h.admin.query(`SELECT request_key FROM menu_recipe_version v JOIN menu_recipe r ON r.id = v.recipe_id WHERE r.target_id = $1`,
      [f.menu.sevenUp.size])).rows[0].request_key).toMatch(/^import-/);

    const batchCsv = 'wip_item,output_quantity,extra_cost,instructions,group,stock_item,quantity,unit,waste_pct\n'
      + `${f.chicken.item_code},5,100,"Marinate, then rest",,${f.oil.item_code},1,,2\n${f.chicken.item_code},,,,,${f.cheese.item_code},0.5,,\n`;
    const batchPreview = await previewAs('Owner', 'batch_recipes', batchCsv);
    expect(batchPreview.json().rows.map((r: Json) => r.status)).toEqual(['NEW', 'NEW']);
    expect((await commitAs('Owner', 'batch_recipes', batchCsv, batchPreview.json().checksum)).statusCode).toBe(201);
    const batch = (await h.ok('Owner', 'GET', `/api/inventory/batch-recipes/${f.chicken.id}`)).json().active;
    expect([batch.status, batch.batch.output_quantity, batch.batch.extra_cost, batch.batch.instructions, batch.lines.map((l: Json) => l.waste_pct)])
      .toEqual(['ACTIVE', '5', '100.00', 'Marinate, then rest', ['2', '0']]);
    expect(await h.count(`SELECT count(*) AS n FROM import_batch WHERE kind IN ('menu_recipes', 'batch_recipes')`)).toBe(2);

    const again = await previewAs('Owner', 'menu_recipes', menuCsv);
    expect(again.json().rows.map((r: Json) => r.status)).toEqual(['ALREADY_EXISTS', 'ALREADY_EXISTS', 'ALREADY_EXISTS']);
    expect(again.json().rows[0].issues[0].message).toBe('Recipe already exists (v1); change it on the recipe screen');
    const versions = await h.count('SELECT count(*) AS n FROM menu_recipe_version');
    const skipped = await commitAs('Owner', 'menu_recipes', menuCsv, again.json().checksum);
    expect(skipped.json()).toMatchObject({ rows_new: 0, rows_skipped: 3 });
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe_version')).toBe(versions);
  }, 60_000);

  it('a file with an error, a cycle between two batch recipes of the file, or a stale preview writes nothing; non-Owner 403', async () => {
    const versions = () => h.count('SELECT count(*) AS n FROM menu_recipe_version');
    const batches = () => h.count('SELECT count(*) AS n FROM import_batch');
    const before = { versions: await versions(), batches: await batches() };
    const bad = 'wip_item,output_quantity,stock_item,quantity\n'
      + `${f.sauce.item_code},10,${f.oil.item_code},1\n${f.sauce.item_code},,${f.retired.item_code},1\n`;
    const badPreview = (await previewAs('Owner', 'batch_recipes', bad)).json();
    expect(badPreview.rows.map((r: Json) => r.status)).toEqual(['ERROR', 'ERROR']);
    const refused = await commitAs('Owner', 'batch_recipes', bad, badPreview.checksum);
    expect([refused.statusCode, refused.json().error]).toEqual([422, 'IMPORT_HAS_ERRORS']);

    const wip = async (name: string) => (await h.ok('Owner', 'POST', '/api/inventory/items',
      { item_name: uniq(name), primary_item_type: 'WIP_SEMI_FINISHED', base_uom: f.kg.name, brand: 'House' })).json() as Json;
    const x = await wip('Gravy');
    const y = await wip('Base');
    const cycle = `wip_item,output_quantity,stock_item,quantity\n${x.item_code},1,${y.item_code},1\n${y.item_code},1,${x.item_code},1\n`;
    const cyclePreview = (await previewAs('Owner', 'batch_recipes', cycle)).json();
    expect(cyclePreview.rows.map((r: Json) => r.status)).toEqual(['NEW', 'NEW']);
    const failed = await commitAs('Owner', 'batch_recipes', cycle, cyclePreview.checksum);
    expect([failed.statusCode, failed.json().error, failed.json().row, failed.json().reason]).toEqual([422, 'IMPORT_ROW_FAILED', 3, 'RECIPE_CYCLE']);
    expect(await versionsOf(x.id)).toBe(0);

    const target = f.menu.mango.size;
    const mangoName = (await h.admin.query('SELECT i.name FROM menu_item i JOIN menu_item_size s ON s.menu_item_id = i.id WHERE s.id = $1', [target])).rows[0].name;
    const menuCsv = `menu_item,size,stock_item,quantity\n"${mangoName}",Regular,${f.oil.item_code},1\n`;
    const stale = (await previewAs('Owner', 'menu_recipes', menuCsv)).json();
    expect(stale.rows.map((r: Json) => r.status)).toEqual(['NEW']);
    expect((await menuSave('Owner', target, [line(f.cheese.id, '1')])).statusCode).toBe(200);
    const late = await commitAs('Owner', 'menu_recipes', menuCsv, stale.checksum);
    expect([late.statusCode, late.json().error]).toEqual([409, 'IMPORT_PREVIEW_STALE']);
    expect((await previewAs('Manager', 'menu_recipes', menuCsv)).statusCode).toBe(403);
    expect({ versions: await versions(), batches: await batches() }).toEqual({ versions: before.versions + 1, batches: before.batches });
  }, 60_000);
});

describe('Down with data (contract 2.2)', () => {
  it('is refused while recipe groups or recipe imports exist; nothing is dropped', async () => {
    await runAuthoritativeMigrateDownTo(connectionString(), h.schema, MIGRATION);
    await expect(runAuthoritativeMigrateDown(connectionString(), h.schema)).rejects.toThrow(/Rollback of slice 5\.2 refused/);
    expect(await latest()).toBe(MIGRATION);
    expect(await h.count('SELECT count(*) AS n FROM recipe_group')).toBeGreaterThan(0);
    // Later slices back up (none of the tests follow, but the schema stays at the head).
    await runAuthoritativeMigrate(connectionString(), h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
  }, 120_000);
});
