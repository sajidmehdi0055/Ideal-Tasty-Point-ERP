import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { raiseMenuVersion } from '../../src/pos/persistence/menu-version.js';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

const LAST_36A = '202612310250_menu_bulk_edit';

/**
 * Mahir parity slice 3.6a on real PostgreSQL (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md B-1 – B-5,
 * C-1 – C-3, 4, 5): the grid (filters, permission, branch isolation); one save of many cells through the menu writers
 * in one transaction with one version raise, one BULK_EDIT audit row and the price history rows; the "Menu changes"
 * list shows the BULK row (not undoable) and undoable price rows; the optimistic 409 with the changed rows; writer
 * errors roll the whole save back; permissions; the menu check and the tidy-spaces fix; the Down. Real login, the
 * shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir36a');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Menu = Awaited<ReturnType<typeof h.menuFixtures>>;
let m: Menu;
const OTHER_BRANCH = 'branch-other';

const errorOf = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
const grid = async (query = '', who = 'Manager') => (await h.ok(who, 'GET', `/api/pos/menu/bulk${query}`)).json() as Json;
const save = (cells: Json[], who = 'Manager', tool?: string) => h.call(who, 'POST', '/api/pos/menu/bulk', { ...(tool ? { tool } : {}), cells });
const saveOk = async (cells: Json[], who = 'Manager', tool?: string) => {
  const response = await save(cells, who, tool);
  if (response.statusCode !== 200) throw new Error(`bulk save: ${response.statusCode} ${response.body}`);
  return response;
};
const item = async (id: string) => (await h.ok('Manager', 'GET', `/api/pos/menu/items/${id}`)).json() as Json;
const rowOf = async (id: string) => (await grid()).rows.find((row: Json) => row.id === id) as Json;
const changes = async (query = '?limit=500', who = 'Manager') => (await h.ok(who, 'GET', `/api/pos/menu/changes${query}`)).json() as Json[];
const newItem = async (name: string, price = '500') => (await h.ok('Manager', 'POST', '/api/pos/menu/items', {
  kind: 'ITEM', name: uniq(name), category_id: (await item(m.pepsi.id)).category_id, department_id: m.drinksDept, price })).json() as Json;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoPrice', 'MANAGER', { overrides: [['menu.price', 'DENY']] });
  await h.addUser('PriceOnly', 'MANAGER', { overrides: [['menu.manage', 'DENY']] });
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  m = await h.menuFixtures();
}, 60_000);
afterAll(async () => { await h.tearDown(); });

describe('the grid (B-1)', () => {
  it('items and deals with every size; filters by category, department and kind; menu.manage only; another branch sees none of ours', async () => {
    const response = await h.ok('Manager', 'GET', '/api/pos/menu/bulk');
    expect(response.headers['x-menu-version']).toBe(await h.menuVersion());
    const body = response.json();
    expect(body.truncated).toBe(false);
    const pizza = body.rows.find((row: Json) => row.id === m.pizza.id);
    expect(pizza).toMatchObject({ kind: 'ITEM', code: null, name_ur: 'پیزا', department_id: m.pizzaDept, active: true,
      sizes: [{ id: m.pizza.medium, name: 'Medium', name_ur: null, price: '1200.00', active: true }, { id: m.pizza.large, name: 'Large', price: '1600.00', active: true }] });
    expect(pizza.category_name).toMatch(/^Cat /);
    expect(pizza.department_name).toMatch(/^Pizza /);
    expect(body.rows.find((row: Json) => row.id === m.deal.id)).toMatchObject({ kind: 'DEAL', department_id: null, sizes: [{ id: m.deal.size }] });
    expect((await grid(`?department_id=${m.pizzaDept}`)).rows.map((row: Json) => row.id)).toEqual([m.pizza.id]);
    expect((await grid('?kind=DEAL')).rows.map((row: Json) => row.id)).toEqual([m.deal.id]);
    const otherCategory = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Empty') })).json().id as string;
    expect((await grid(`?category_id=${otherCategory}`)).rows).toEqual([]);
    expect((await grid(`?category_id=${pizza.category_id}`)).rows.length).toBe(body.rows.length);
    for (const bad of ['?kind=X', '?category_id=x', '?extra=1']) {
      expect({ bad, r: errorOf(await h.call('Manager', 'GET', `/api/pos/menu/bulk${bad}`)) }).toEqual({ bad, r: [400, 'VALIDATION_ERROR'] });
    }
    expect(errorOf(await h.call('Cashier', 'GET', '/api/pos/menu/bulk'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await h.call('PriceOnly', 'GET', '/api/pos/menu/bulk'))).toEqual([403, 'FORBIDDEN']);
    expect((await grid('', 'OtherOwner')).rows).toEqual([]);
  });
});

describe('one save (B-2 – B-5)', () => {
  it('names, Urdu, code, department, on / off and prices in ONE menu write: version +1, one BULK_EDIT row, price history, no per-record rows', async () => {
    const burger = await newItem('Burger', '500');
    const before = await h.menuVersion();
    const name = uniq('Zinger');
    const response = await saveOk([
      { target: 'ITEM', id: burger.id, field: 'name', expected: burger.name, value: name },
      { target: 'ITEM', id: burger.id, field: 'name_ur', expected: null, value: 'زنگر' },
      { target: 'ITEM', id: burger.id, field: 'code', expected: null, value: 'ZNG' },
      { target: 'ITEM', id: burger.id, field: 'department_id', expected: m.drinksDept, value: m.pizzaDept },
      { target: 'SIZE', id: m.pizza.medium, field: 'price', expected: '1200', value: '1250' },
      { target: 'SIZE', id: m.pizza.large, field: 'price', expected: '1600.00', value: '1650' },
      { target: 'SIZE', id: m.pizza.large, field: 'active', expected: true, value: false },
      // Already equal: left out.
      { target: 'ITEM', id: m.mango.id, field: 'active', expected: true, value: true },
    ]);
    const version = await h.menuVersion();
    expect(BigInt(version)).toBe(BigInt(before) + 1n);
    expect(response.headers['x-menu-version']).toBe(version);
    expect(response.json()).toEqual({ menu_version: version, changed: 7,
      summary: { prices: 2, names: 1, urdu_names: 1, codes: 1, categories: 0, departments: 1, on_off: 1, prep_times: 0 } });
    expect(await item(burger.id)).toMatchObject({ name, name_ur: 'زنگر', code: 'ZNG', department_id: m.pizzaDept });
    const pizza = await item(m.pizza.id);
    expect(pizza.sizes.map((s: Json) => [s.id, s.price, s.active])).toEqual(expect.arrayContaining([
      [m.pizza.medium, '1250.00', true], [m.pizza.large, '1650.00', false]]));
    const audits = (await h.admin.query(`SELECT entity_type, entity_id, before_data, after_data FROM menu_audit WHERE menu_version = $1 AND branch_id = 'branch-main'`, [version])).rows;
    expect(audits.map(a => a.entity_type).sort()).toEqual(['BULK_EDIT', 'PRICES']);
    const bulk = audits.find(a => a.entity_type === 'BULK_EDIT')!;
    expect(bulk.entity_id).toBeNull();
    expect(bulk.after_data).toMatchObject({ tool: 'GRID', summary: { prices: 2 } });
    expect(bulk.after_data.cells).toHaveLength(7);
    expect(bulk.before_data.cells).toContainEqual({ target: 'ITEM', id: burger.id, field: 'name', value: burger.name });
    expect(bulk.after_data.cells).toContainEqual({ target: 'SIZE', id: m.pizza.medium, field: 'price', value: '1250.00' });
    const history = (await h.admin.query(`SELECT menu_item_size_id, old_price::text AS o, new_price::text AS n, source FROM menu_price_history
      WHERE menu_item_size_id = ANY($1::uuid[]) AND old_price IS NOT NULL ORDER BY new_price`, [[m.pizza.medium, m.pizza.large]])).rows;
    expect(history).toEqual([{ menu_item_size_id: m.pizza.medium, o: '1200.00', n: '1250.00', source: 'SCREEN' },
      { menu_item_size_id: m.pizza.large, o: '1600.00', n: '1650.00', source: 'SCREEN' }]);
    // The selling menu follows (one version).
    const selling = await h.ok('Cashier', 'GET', '/api/pos/menu');
    expect(selling.headers['x-menu-version']).toBe(version);

    // Menu changes (3.5): one BULK row, not undoable; each price its own undoable row.
    const listed = await changes();
    const bulkRow = listed.find(row => row.entity_type === 'BULK_EDIT')!;
    expect(bulkRow).toMatchObject({ source: 'AUDIT', action: 'UPDATE', entity_id: null, count: 7, changes: [], undo_state: 'NOT_UNDOABLE' });
    expect((await changes('?type=BULK')).some(row => row.id === bulkRow.id)).toBe(true);
    const priceRow = listed.find(row => row.source === 'PRICE' && row.entity_id === m.pizza.medium)!;
    expect(priceRow).toMatchObject({ undo_state: 'AVAILABLE', changes: [{ field: 'price', old: '1200.00', new: '1250.00' }] });
    expect(listed.some(row => row.entity_type === 'ITEM' && row.entity_id === burger.id && row.action === 'UPDATE')).toBe(false);
    const undoBulk = await h.call('Manager', 'POST', `/api/pos/menu/changes/audit/${bulkRow.id}/undo`, {});
    expect([undoBulk.statusCode, undoBulk.json().error, undoBulk.json().reason ?? undoBulk.json().details?.reason]).toEqual([409, 'MENU_CHANGE_NOT_UNDOABLE', 'BULK']);
    await h.ok('Manager', 'POST', `/api/pos/menu/changes/price/${priceRow.id}/undo`, {}, 200);
    expect((await item(m.pizza.id)).sizes.find((s: Json) => s.id === m.pizza.medium).price).toBe('1200.00');
  });

  it('nothing different: no write, the version is not raised', async () => {
    const before = await h.menuVersion();
    const response = await saveOk([{ target: 'SIZE', id: m.pepsi.size, field: 'price', expected: '100', value: '100.00' }]);
    expect(response.json()).toEqual({ menu_version: before, changed: 0, summary: { prices: 0, names: 0, urdu_names: 0, codes: 0, categories: 0, departments: 0, on_off: 0, prep_times: 0 } });
    expect(await h.menuVersion()).toBe(before);
  });

  it('an item and all its sizes switched off together, then on again (the writers\' size rules hold in one save)', async () => {
    const pizza = await rowOf(m.pizza.id);
    const sizeCells = (value: boolean) => pizza.sizes.map((s: Json) => ({ target: 'SIZE', id: s.id, field: 'active', expected: s.active, value }));
    await saveOk([{ target: 'ITEM', id: m.pizza.id, field: 'active', expected: true, value: false }, ...sizeCells(false)]);
    expect(await rowOf(m.pizza.id)).toMatchObject({ active: false, sizes: [{ active: false }, { active: false }] });
    const off = await rowOf(m.pizza.id);
    await saveOk([{ target: 'ITEM', id: m.pizza.id, field: 'active', expected: false, value: true },
      { target: 'SIZE', id: m.pizza.medium, field: 'active', expected: false, value: true }]);
    expect(off.sizes.length).toBe(2);
    expect((await rowOf(m.pizza.id)).active).toBe(true);
    // The last active size of an active item cannot be switched off (LAST_ACTIVE_SIZE); nothing is saved.
    const refused = await save([{ target: 'SIZE', id: m.pizza.medium, field: 'active', expected: true, value: false },
      { target: 'SIZE', id: m.pizza.medium, field: 'price', expected: '1200', value: '999' }]);
    expect(errorOf(refused)).toEqual([409, 'LAST_ACTIVE_SIZE']);
    expect((await item(m.pizza.id)).sizes.find((s: Json) => s.id === m.pizza.medium)).toMatchObject({ active: true, price: '1200.00' });
  });
});

describe('refusals (B-2, B-3)', () => {
  it('a stale expected value: 409 MENU_BULK_CHANGED with the changed rows; nothing saved, version not raised', async () => {
    const wrap = await newItem('Wrap', '400');
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${wrap.id}`, { name_ur: 'ریپ' });
    const before = await h.menuVersion();
    const response = await save([
      { target: 'ITEM', id: wrap.id, field: 'name_ur', expected: null, value: 'رول' },
      { target: 'SIZE', id: wrap.sizes[0].id, field: 'price', expected: '300', value: '450' },
      { target: 'ITEM', id: wrap.id, field: 'code', expected: null, value: 'WRP' },
    ]);
    expect(errorOf(response)).toEqual([409, 'MENU_BULK_CHANGED']);
    const rows = (response.json().rows ?? response.json().details?.rows) as Json[];
    expect(rows).toEqual([
      { target: 'ITEM', id: wrap.id, field: 'name_ur', expected: null, current: 'ریپ', item_id: wrap.id, item_name: wrap.name, size_name: null },
      { target: 'SIZE', id: wrap.sizes[0].id, field: 'price', expected: '300', current: '400.00', item_id: wrap.id, item_name: wrap.name, size_name: 'Regular' },
    ]);
    expect(await h.menuVersion()).toBe(before);
    expect(await item(wrap.id)).toMatchObject({ code: null, name_ur: 'ریپ', sizes: [{ price: '400.00' }] });
  });

  it('a writer error rolls the whole save back (duplicate name); unknown / other-branch ids answer 404', async () => {
    const a = await newItem('Roll A');
    const b = await newItem('Roll B');
    const before = await h.menuVersion();
    const response = await save([
      { target: 'SIZE', id: a.sizes[0].id, field: 'price', expected: '500', value: '520' },
      { target: 'ITEM', id: b.id, field: 'name', expected: b.name, value: a.name.toUpperCase() },
    ]);
    expect(errorOf(response)).toEqual([409, 'DUPLICATE_MENU_ITEM_NAME']);
    expect(await h.menuVersion()).toBe(before);
    expect((await item(a.id)).sizes[0].price).toBe('500.00');
    const otherCategory = (await h.ok('OtherOwner', 'POST', '/api/pos/menu/categories', { name: uniq('Theirs') })).json().id as string;
    const missing = await save([{ target: 'ITEM', id: a.id, field: 'category_id', expected: a.category_id, value: otherCategory }]);
    expect(missing.statusCode).toBe(404);
    const unknown = randomUUID();
    const notFound = await save([{ target: 'SIZE', id: unknown, field: 'price', expected: '1', value: '2' }]);
    expect(errorOf(notFound)).toEqual([404, 'MENU_BULK_TARGET_NOT_FOUND']);
    const theirs = await save([{ target: 'ITEM', id: a.id, field: 'name', expected: a.name, value: 'Mine' }], 'OtherOwner');
    expect(errorOf(theirs)).toEqual([404, 'MENU_BULK_TARGET_NOT_FOUND']);
    expect((await item(a.id)).name).toBe(a.name);
  });

  it('permissions: menu.manage; menu.price for price cells; checked before the body', async () => {
    const c = await newItem('Kebab', '250');
    const priceCell = { target: 'SIZE', id: c.sizes[0].id, field: 'price', expected: '250', value: '260' };
    expect(errorOf(await save([priceCell], 'NoPrice'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await save([priceCell], 'PriceOnly'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await save([priceCell], 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await h.call('Cashier', 'POST', '/api/pos/menu/bulk', { cells: 'x' }))).toEqual([403, 'FORBIDDEN']);
    await saveOk([{ target: 'ITEM', id: c.id, field: 'name_ur', expected: null, value: 'کباب' }], 'NoPrice');
    expect((await item(c.id)).name_ur).toBe('کباب');
    for (const bad of [[], [{ ...priceCell, value: '-1' }], [{ ...priceCell, field: 'sort_order' }], [priceCell, priceCell],
      [{ ...priceCell, expected: 'abc' }], [{ target: 'ITEM', id: c.id, field: 'code', expected: null, value: 'bad code!' }]]) {
      expect({ bad, r: errorOf(await save(bad)) }).toEqual({ bad, r: [400, 'VALIDATION_ERROR'] });
    }
  });

  it('3.5 "changed since" sees a later bulk save of the same field (A → B → A through the grid)', async () => {
    const d = await newItem('Shawarma');
    const renamed = uniq('Shawarma B');
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${d.id}`, { name: renamed });
    const first = (await h.admin.query(`SELECT id FROM menu_audit WHERE entity_type = 'ITEM' AND entity_id = $1 AND action = 'UPDATE'`, [d.id])).rows[0].id;
    const other = uniq('Shawarma C');
    await saveOk([{ target: 'ITEM', id: d.id, field: 'name', expected: renamed, value: other }]);
    await saveOk([{ target: 'ITEM', id: d.id, field: 'name', expected: other, value: renamed }]);
    expect((await changes()).find(row => row.id === first)!.undo_state).toBe('CHANGED_SINCE');
    const refused = await h.call('Manager', 'POST', `/api/pos/menu/changes/audit/${first}/undo`, {});
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'MENU_CHANGED_SINCE']);
  });
});

describe('menu check (C-1 – C-3)', () => {
  it('lists missing codes and Urdu names, the same Urdu name twice and extra spaces; "Tidy spaces" fixes them through the save', async () => {
    const e = await newItem('Fries');
    // Old or imported names can hold runs of spaces or non-plain spaces (the database refuses only plain edge spaces).
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await raiseMenuVersion(client, BRANCH);
      await client.query(`UPDATE menu_item SET name = $2, name_ur = $3 WHERE id = $1`, [e.id, `Loaded  ${e.name}`, 'فرائز\u00a0 بڑے']);
      await client.query(`UPDATE menu_item_size SET name = 'Big  one' WHERE id = $1`, [e.sizes[0].id]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const response = await h.ok('Manager', 'GET', '/api/pos/menu/check');
    expect(response.headers['x-menu-version']).toBe(await h.menuVersion());
    const check = response.json();
    expect(check.missing_code.some((row: Json) => row.id === m.mango.id)).toBe(true);
    expect(check.missing_code_total).toBe(check.missing_code.length);
    expect(check.missing_urdu.some((row: Json) => row.id === m.deal.id)).toBe(true);
    expect(check.missing_urdu.some((row: Json) => row.id === m.pepsi.id)).toBe(false);
    // The fixtures give every item the Urdu name پیزا.
    const same = check.same_urdu_name.find((group: Json) => group.name_ur === 'پیزا');
    expect(same.items.map((row: Json) => row.id)).toEqual(expect.arrayContaining([m.pepsi.id, m.mango.id]));
    const mine = check.extra_spaces.filter((row: Json) => row.item_id === e.id);
    expect(mine).toEqual([
      { target: 'ITEM', id: e.id, item_id: e.id, item_name: `Loaded  ${e.name}`, field: 'name', value: `Loaded  ${e.name}`, tidy: `Loaded ${e.name}` },
      { target: 'ITEM', id: e.id, item_id: e.id, item_name: `Loaded  ${e.name}`, field: 'name_ur', value: 'فرائز\u00a0 بڑے', tidy: 'فرائز بڑے' },
      { target: 'SIZE', id: e.sizes[0].id, item_id: e.id, item_name: `Loaded  ${e.name}`, field: 'name', value: 'Big  one', tidy: 'Big one' },
    ]);
    expect(errorOf(await h.call('Cashier', 'GET', '/api/pos/menu/check'))).toEqual([403, 'FORBIDDEN']);
    expect((await h.ok('OtherOwner', 'GET', '/api/pos/menu/check')).json().extra_spaces).toEqual([]);

    const fix = await saveOk(mine.map((row: Json) => ({ target: row.target, id: row.id, field: row.field, expected: row.value, value: row.tidy })), 'Manager', 'TIDY_SPACES');
    expect(fix.json().summary).toMatchObject({ names: 2, urdu_names: 1 });
    expect(await item(e.id)).toMatchObject({ name: `Loaded ${e.name}`, name_ur: 'فرائز بڑے', sizes: [{ name: 'Big one' }] });
    expect((await h.ok('Manager', 'GET', '/api/pos/menu/check')).json().extra_spaces.filter((row: Json) => row.item_id === e.id)).toEqual([]);
    const audit = (await h.admin.query(`SELECT after_data FROM menu_audit WHERE entity_type = 'BULK_EDIT' ORDER BY menu_version DESC LIMIT 1`)).rows[0];
    expect(audit.after_data.tool).toBe('TIDY_SPACES');
  });
});

describe('fill missing codes (C-4, PKQ-134 "Category + number")', () => {
  it('preview numbers after the branch\'s highest <prefix>-NN; apply through the bulk save: one BULK_EDIT row, version +1, existing codes kept, branch isolated', async () => {
    const category = async (name: string, who = 'Manager') => (await h.ok(who, 'POST', '/api/pos/menu/categories', { name: uniq(name) })).json().id as string;
    const pizzaCat = await category('Pizza');
    const drinksCat = await category('Drinks');
    const add = async (name: string, categoryId: string, extra: Json = {}, who = 'Manager', department = m.drinksDept) =>
      (await h.ok(who, 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq(name), category_id: categoryId, department_id: department, price: '100', ...extra })).json() as Json;
    const a = await add('A pizza', pizzaCat);
    const b = await add('B pizza', pizzaCat);
    const kept = await add('C pizza', pizzaCat, { code: 'PZ-07' });
    const d = await add('D drink', drinksCat);
    await add('E drink', drinksCat, { code: 'dr-12' });
    const off = await add('F drink', drinksCat);
    await saveOk([{ target: 'ITEM', id: off.id, field: 'active', expected: true, value: false }]);
    // Another branch: its own PZ-50 does not move our numbers; it never sees our items.
    const otherDept = (await h.ok('OtherOwner', 'POST', '/api/pos/departments', { name: uniq('Other') })).json().id as string;
    const otherCat = await category('Pizza', 'OtherOwner');
    await add('Other coded', otherCat, { code: 'PZ-50' }, 'OtherOwner', otherDept);
    const otherItem = await add('Other plain', otherCat, {}, 'OtherOwner', otherDept);

    const response = await h.ok('Manager', 'GET', '/api/pos/menu/check/codes');
    expect(response.headers['x-menu-version']).toBe(await h.menuVersion());
    const preview = response.json() as Json;
    const codeOf = (id: string) => preview.rows.find((row: Json) => row.id === id)?.code;
    expect([codeOf(a.id), codeOf(b.id), codeOf(d.id)]).toEqual(['PZ-08', 'PZ-09', 'DR-13']);
    expect(preview.rows.find((row: Json) => row.id === a.id)).toMatchObject({ kind: 'ITEM', name: a.name, category_id: pizzaCat });
    expect(codeOf(kept.id)).toBeUndefined();
    expect(codeOf(off.id)).toBeUndefined();
    expect(codeOf(otherItem.id)).toBeUndefined();
    expect(preview.truncated).toBe(false);
    expect(preview.total).toBe(preview.rows.length);
    expect(preview.total).toBe((await h.ok('Manager', 'GET', '/api/pos/menu/check')).json().missing_code_total);
    expect(new Set(preview.rows.map((row: Json) => row.code.toLowerCase())).size).toBe(preview.rows.length);
    const other = (await h.ok('OtherOwner', 'GET', '/api/pos/menu/check/codes')).json() as Json;
    expect(other.rows.map((row: Json) => [row.id, row.code])).toEqual([[otherItem.id, 'PZ-51']]);
    expect(errorOf(await h.call('Cashier', 'GET', '/api/pos/menu/check/codes'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await h.call('PriceOnly', 'GET', '/api/pos/menu/check/codes'))).toEqual([403, 'FORBIDDEN']);

    // FILL_CODES carries only empty item codes.
    expect(errorOf(await save([{ target: 'ITEM', id: kept.id, field: 'code', expected: 'PZ-07', value: 'PZ-99' }], 'Manager', 'FILL_CODES'))).toEqual([400, 'VALIDATION_ERROR']);

    const cells = preview.rows.map((row: Json) => ({ target: 'ITEM', id: row.id, field: 'code', expected: null, value: row.code }));
    const before = await h.menuVersion();
    const applied = await saveOk(cells, 'Manager', 'FILL_CODES');
    const version = await h.menuVersion();
    expect(BigInt(version)).toBe(BigInt(before) + 1n);
    expect(applied.json()).toEqual({ menu_version: version, changed: cells.length,
      summary: { prices: 0, names: 0, urdu_names: 0, codes: cells.length, categories: 0, departments: 0, on_off: 0, prep_times: 0 } });
    expect([(await item(a.id)).code, (await item(b.id)).code, (await item(d.id)).code, (await item(kept.id)).code, (await item(off.id)).code])
      .toEqual(['PZ-08', 'PZ-09', 'DR-13', 'PZ-07', null]);
    const audits = (await h.admin.query(`SELECT entity_type, entity_id, before_data, after_data FROM menu_audit WHERE menu_version = $1 AND branch_id = $2`, [version, BRANCH])).rows;
    expect(audits.map(row => row.entity_type)).toEqual(['BULK_EDIT']);
    expect(audits[0].entity_id).toBeNull();
    expect(audits[0].after_data).toMatchObject({ tool: 'FILL_CODES', summary: { codes: cells.length } });
    expect(audits[0].before_data.cells).toContainEqual({ target: 'ITEM', id: a.id, field: 'code', value: null });
    expect(audits[0].after_data.cells).toContainEqual({ target: 'ITEM', id: a.id, field: 'code', value: 'PZ-08' });
    expect((await h.ok('Manager', 'GET', '/api/pos/menu/check')).json().missing_code_total).toBe(0);
    expect((await h.ok('Manager', 'GET', '/api/pos/menu/check/codes')).json()).toEqual({ rows: [], total: 0, truncated: false });
    // The other branch is untouched.
    expect((await h.ok('OtherOwner', 'GET', '/api/pos/menu/check/codes')).json().rows.map((row: Json) => row.code)).toEqual(['PZ-51']);

    // The same preview again: every code is no longer empty -> 409, nothing saved, version not raised.
    const stale = await save(cells.slice(0, 2), 'Manager', 'FILL_CODES');
    expect([stale.statusCode, stale.json().error]).toEqual([409, 'MENU_BULK_CHANGED']);
    expect(await h.menuVersion()).toBe(version);
  });
});

describe('grants', () => {
  it('the runtime role inserts a BULK_EDIT row and cannot change or delete it', async () => {
    const id = (await h.admin.query(`SELECT id FROM menu_audit WHERE entity_type = 'BULK_EDIT' LIMIT 1`)).rows[0].id;
    expect(id).toBeTruthy();
    await expect(h.runtime.query(`UPDATE menu_audit SET after_data = '{}' WHERE id = $1`, [id])).rejects.toThrow();
    await expect(h.runtime.query(`DELETE FROM menu_audit WHERE id = $1`, [id])).rejects.toThrow();
    await expect(h.admin.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, before_data, after_data)
      VALUES ($1, 'branch-main', 'BULK_EDIT', $2, 'UPDATE', 'x', 'OWNER', 1, '{}', '{}')`, [randomUUID(), randomUUID()])).rejects.toMatchObject({ code: '23514' });
    await expect(h.admin.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, before_data, after_data)
      VALUES ($1, 'branch-main', 'BULK_EDIT', NULL, 'CREATE', 'x', 'OWNER', 1, '{}', '{}')`, [randomUUID()])).rejects.toMatchObject({ code: '23514' });
  });
});

describe('migration 202612310250 Down', () => {
  it('up → down → up on a fresh schema restores 3.5 exactly; refuses while a BULK_EDIT row exists', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir36adown_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'A ' || table_name || '.' || column_name || ' ' || data_type || ' ' || COALESCE(column_default, '') || ' ' || is_nullable
        FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir36a-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310250')) copyFileSync(join('migrations', file), join(mainDir, file));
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
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_36A);
      const full = await shape();
      expect(full.some(d => d.includes("menu_audit_entity_type_check") && d.includes('BULK_EDIT'))).toBe(true);
      const a = randomUUID();
      await raw(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, before_data, after_data)
        VALUES ($1, 'b1', 'BULK_EDIT', NULL, 'UPDATE', 'x', 'OWNER', 1, '{}', '{}')`, [a]);
      const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
      expect(/Rollback of slice 3\.6a refused/.test(error ?? '')).toBe(true);
      expect(await shape()).toEqual(full);
      await raw('DELETE FROM menu_audit WHERE id = $1', [a]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema);
      // The Up also applies later slices (e.g. 3.7); step them back to compare 3.6a's own shape.
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_36A);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 120_000);
});
