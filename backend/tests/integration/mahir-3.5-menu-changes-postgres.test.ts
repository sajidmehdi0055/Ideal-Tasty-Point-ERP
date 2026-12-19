import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

const LAST_35 = '202612310160_menu_change_undo';

/**
 * Mahir parity slice 3.5 on real PostgreSQL (docs/engineering/mahir-3.5-menu-changes-undo-contract.md D-1 – D-11, 3,
 * 4): the "Menu changes" list (rows, shape, price rows only with menu.price, filters, paging, branch isolation) and
 * Undo of every undoable kind through the existing write paths (new audit / price row with undo_of, menu version
 * raised, price history row added), refused when changed since (later change, A→B→A, bulk write), not undoable kinds,
 * permissions, another branch (404), the retry (already_undone, nothing written), undo of an undo, grants, the
 * database backstops and the Down. Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir35');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Menu = Awaited<ReturnType<typeof h.menuFixtures>>;
let m: Menu;
const OTHER_BRANCH = 'branch-other';

const version = () => h.menuVersion();
const errorOf = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
const lastAudit = async (type: string, id: string) => (await h.admin.query(
  `SELECT a.id, a.undo_of, a.menu_version::text AS version, a.before_data, a.after_data FROM menu_audit a
   WHERE a.entity_type = $1 AND a.entity_id = $2 ORDER BY a.menu_version DESC, a.occurred_at DESC LIMIT 1`, [type, id])).rows[0] as Json;
const lastPrice = async (column: string, id: string) => (await h.admin.query(
  `SELECT id, undo_of, old_price::text AS old_price, new_price::text AS new_price, source FROM menu_price_history
   WHERE ${column} = $1 ORDER BY changed_at DESC, id DESC LIMIT 1`, [id])).rows[0] as Json;
const undo = (source: 'audit' | 'price', id: string, who = 'Manager') => h.call(who, 'POST', `/api/pos/menu/changes/${source}/${id}/undo`, {});
const undoOk = async (source: 'audit' | 'price', id: string, who = 'Manager') => {
  const response = await undo(source, id, who);
  if (response.statusCode !== 200) throw new Error(`undo ${source} ${id}: ${response.statusCode} ${response.body}`);
  return response;
};
const changes = async (query = '', who = 'Manager') => (await h.ok(who, 'GET', `/api/pos/menu/changes${query}`)).json() as Json[];
const rowOf = async (id: string, who = 'Manager') => (await changes('?limit=500', who)).find(row => row.id === id);
const price = (target: string, id: string, newPrice: string, expected: string, who = 'Manager') =>
  h.ok(who, 'PUT', '/api/pos/menu/prices', { changes: [{ target, id, price: newPrice, expected_price: expected }] }, 200);
const item = async (id: string) => (await h.ok('Manager', 'GET', `/api/pos/menu/items/${id}`)).json() as Json;
const newItem = async (name = 'Burger', price_ = '500') => (await h.ok('Manager', 'POST', '/api/pos/menu/items', {
  kind: 'ITEM', name: uniq(name), category_id: (await item(m.pepsi.id)).category_id, department_id: m.drinksDept, price: price_ })).json() as Json;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoPrice', 'MANAGER', { overrides: [['menu.price', 'DENY']] });
  await h.addUser('PriceOnly', 'MANAGER', { overrides: [['menu.manage', 'DENY']] });
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  await h.addUser('NoSetup', 'MANAGER', { overrides: [['pos.setup', 'DENY']] });
  // menu.manage + pos.setup without location.view (a MANAGER keeps location.view through stock.view and others).
  await h.addUser('NoLocation', 'CASHIER', { overrides: [['menu.manage', 'GRANT'], ['pos.setup', 'GRANT']] });
  m = await h.menuFixtures();
}, 60_000);
afterAll(async () => { await h.tearDown(); });

describe('the list (D-1 – D-4)', () => {
  it('lists audit rows and price rows newest first, with who, what and old → new; creations and first prices are not undoable / not listed', async () => {
    await price('SIZE', m.pizza.medium, '1250', '1200');
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.mango.id}`, { name: uniq('Mango Shake') });
    const rows = await changes();
    const [first, second] = rows;
    expect(first).toMatchObject({ source: 'AUDIT', entity_type: 'ITEM', entity_id: m.mango.id, action: 'UPDATE', undo_state: 'AVAILABLE',
      changed_by: h.users.Manager!.id, changed_by_name: 'Manager Person', changed_by_role: 'MANAGER', undo_of: null, undone_by: null, count: null });
    expect(first!.changes).toEqual([expect.objectContaining({ field: 'name', old_label: null, new_label: null })]);
    expect(first!.name).toBe(first!.changes[0].new);
    expect(second).toMatchObject({ source: 'PRICE', entity_type: 'PRICE', price_target: 'SIZE', entity_id: m.pizza.medium, action: 'UPDATE',
      name: 'Medium', undo_state: 'AVAILABLE', changes: [{ field: 'price', old: '1200.00', new: '1250.00', old_label: null, new_label: null }] });
    expect(second!.parent_name).toMatch(/^Pizza /);
    expect(Date.parse(first!.changed_at)).toBeGreaterThanOrEqual(Date.parse(second!.changed_at));
    // Creations are listed (not undoable); the first prices of new sizes and the PRICES audit rows are not; counters / tables are not menu changes.
    const create = rows.find(row => row.entity_id === m.pizza.id && row.action === 'CREATE')!;
    expect(create).toMatchObject({ entity_type: 'ITEM', undo_state: 'NOT_UNDOABLE', changes: [] });
    expect(rows.some(row => row.entity_type === 'PRICES' || row.entity_type === 'COUNTER' || row.entity_type === 'TABLE')).toBe(false);
    expect(rows.filter(row => row.source === 'PRICE').every(row => row.changes[0].old !== null)).toBe(true);
    expect(rows.find(row => row.entity_type === 'DEPARTMENT' && row.entity_id === m.pizzaDept)).toMatchObject({ action: 'CREATE' });
  });

  it('who may read: menu.manage or menu.price; price rows only with menu.price; a Cashier (menu.view) is refused', async () => {
    expect(errorOf(await h.call('Cashier', 'GET', '/api/pos/menu/changes'))).toEqual([403, 'FORBIDDEN']);
    const noPrice = await changes('?limit=500', 'NoPrice');
    expect(noPrice.length).toBeGreaterThan(0);
    expect(noPrice.some(row => row.source === 'PRICE')).toBe(false);
    expect(errorOf(await h.call('NoPrice', 'GET', '/api/pos/menu/changes?type=PRICE'))).toEqual([403, 'FORBIDDEN']);
    const priceOnly = await changes('?limit=500', 'PriceOnly');
    expect(priceOnly.some(row => row.source === 'PRICE')).toBe(true);
    // Rights decide undo_state: a price-only user may undo prices, not names.
    expect(priceOnly.find(row => row.source === 'PRICE' && row.undo_state !== 'NOT_UNDOABLE')!.undo_state).toBe('AVAILABLE');
    expect(priceOnly.find(row => row.entity_id === m.mango.id && row.action === 'UPDATE')!.undo_state).toBe('FORBIDDEN');
  });

  it('filters: type, who, search, from / to (at most 31 days), paging; another branch sees nothing of ours', async () => {
    expect((await changes('?type=PRICE')).every(row => row.source === 'PRICE')).toBe(true);
    expect((await changes('?type=ITEM')).every(row => row.entity_type === 'ITEM')).toBe(true);
    expect((await changes('?type=BULK')).every(row => ['SIZE_LINK', 'CATEGORY_ORDER', 'IMPORT'].includes(row.entity_type))).toBe(true);
    const owners = await changes(`?actor_id=${h.users.Owner!.id}`);
    expect(owners.length).toBeGreaterThan(0);
    expect(owners.every(row => row.changed_by === h.users.Owner!.id)).toBe(true);
    const pizzaName = (await item(m.pizza.id)).name as string;
    const found = await changes(`?search=${encodeURIComponent(pizzaName)}`);
    expect(found.some(row => row.entity_id === m.pizza.id)).toBe(true);
    expect(found.some(row => row.entity_id === m.pizza.medium && row.source === 'PRICE')).toBe(true);
    expect(found.every(row => [row.name, row.parent_name].some(name => name === pizzaName))).toBe(true);
    const now = Date.now();
    const range = (from: number, to: number) => `?from=${encodeURIComponent(new Date(from).toISOString())}&to=${encodeURIComponent(new Date(to).toISOString())}`;
    expect((await changes(range(now - 3600_000, now + 3600_000))).length).toBeGreaterThan(0);
    expect(await changes(range(now + 3600_000, now + 7200_000))).toEqual([]);
    for (const bad of [range(now - 32 * 86400_000, now), range(now, now - 1000), `?from=${encodeURIComponent(new Date(now).toISOString())}`, '?type=COUNTER',
      '?limit=0', '?limit=501', '?cursor=abc', '?extra=1']) {
      expect({ bad, r: errorOf(await h.call('Manager', 'GET', `/api/pos/menu/changes${bad}`)) }).toEqual({ bad, r: [400, 'VALIDATION_ERROR'] });
    }
    const all = await changes('?limit=500');
    const pageOne = await h.ok('Manager', 'GET', '/api/pos/menu/changes?limit=3');
    const cursor = pageOne.headers['x-next-cursor'] as string;
    expect(cursor).toBeTruthy();
    expect(pageOne.headers['x-menu-version']).toBe(await version());
    const pageTwo = (await h.ok('Manager', 'GET', `/api/pos/menu/changes?limit=3&cursor=${cursor}`)).json() as Json[];
    expect([...pageOne.json(), ...pageTwo].map((row: Json) => row.id)).toEqual(all.slice(0, 6).map(row => row.id));
    const other = await changes('?limit=500', 'OtherOwner');
    expect(other.some(row => all.some(ours => ours.id === row.id))).toBe(false);
  });
});

describe('undo of each kind (D-5, D-6, D-10, D-11)', () => {
  it('a size price: the old price back as a new SCREEN change with undo_of, menu version raised, the old row shows undone_by', async () => {
    const before = await version();
    await price('SIZE', m.pizza.large, '1700', '1600');
    const changed = await lastPrice('menu_item_size_id', m.pizza.large);
    const response = await undoOk('price', changed.id);
    expect(response.headers['x-menu-version']).toBe(await version());
    expect(BigInt(await version())).toBe(BigInt(before) + 2n);
    const body = response.json();
    expect(body).toMatchObject({ already_undone: false, menu_version: await version(),
      undone: { id: changed.id, undone_by: body.undo.id, undo_state: 'UNDONE' },
      undo: { source: 'PRICE', undo_of: changed.id, undo_state: 'AVAILABLE', changes: [{ field: 'price', old: '1700.00', new: '1600.00' }] } });
    const written = await lastPrice('menu_item_size_id', m.pizza.large);
    expect(written).toMatchObject({ id: body.undo.id, undo_of: changed.id, old_price: '1700.00', new_price: '1600.00', source: 'SCREEN' });
    expect((await item(m.pizza.id)).sizes.find((s: Json) => s.id === m.pizza.large).price).toBe('1600.00');
    expect(await h.count(`SELECT count(*) AS n FROM menu_audit WHERE entity_type = 'PRICES' AND menu_version = $1`, [await version()])).toBe(1);
    // The selling menu follows.
    const selling = (await h.ok('Cashier', 'GET', '/api/pos/menu')).json();
    const large = (selling.categories as Json[]).flatMap(c => c.items as Json[]).find(i => i.id === m.pizza.id)!.sizes.find((s: Json) => s.id === m.pizza.large);
    expect(large.price).toBe('1600.00');
  });

  it('an add-on price and a deal choice extra', async () => {
    await price('ADDON', m.cheese, '175', '150');
    const addon = await lastPrice('menu_addon_id', m.cheese);
    await undoOk('price', addon.id);
    expect(await lastPrice('menu_addon_id', m.cheese)).toMatchObject({ undo_of: addon.id, new_price: '150.00' });
    const deal = await item(m.deal.id);
    const option = deal.deal_parts.find((p: Json) => p.kind === 'CHOICE').options[0];
    await price('DEAL_OPTION', option.id, '50', '0.00');
    const extra = await lastPrice('menu_deal_part_option_id', option.id);
    const body = (await undoOk('price', extra.id)).json();
    expect(body.undo).toMatchObject({ price_target: 'DEAL_OPTION', changes: [{ field: 'price', old: '50.00', new: '0.00' }] });
    expect((await item(m.deal.id)).deal_parts.find((p: Json) => p.kind === 'CHOICE').options[0].extra_price).toBe('0.00');
  });

  it('an item name, on / off and category; the audit row of the undo names the undone row', async () => {
    const burger = await newItem();
    const category = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Fast food') })).json().id as string;
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${burger.id}`, { name: uniq('Zinger'), category_id: category });
    const rename = await lastAudit('ITEM', burger.id);
    const listed = await rowOf(rename.id);
    expect(listed!.changes.map((c: Json) => c.field).sort()).toEqual(['category_id', 'name']);
    expect(listed!.changes.find((c: Json) => c.field === 'category_id')).toMatchObject({ old: burger.category_id, new: category,
      old_label: (await item(m.pepsi.id)).category_name, new_label: expect.stringMatching(/^Fast food /) });
    const body = (await undoOk('audit', rename.id)).json();
    const after = await item(burger.id);
    expect([after.name, after.category_id]).toEqual([burger.name, burger.category_id]);
    const undoRow = await lastAudit('ITEM', burger.id);
    expect(undoRow).toMatchObject({ id: body.undo.id, undo_of: rename.id });
    expect(undoRow.before_data.name).not.toBe(burger.name);
    expect(undoRow.after_data.name).toBe(burger.name);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${burger.id}`, { active: false });
    await undoOk('audit', (await lastAudit('ITEM', burger.id)).id);
    expect((await item(burger.id)).active).toBe(true);
  });

  it("an item's add-on group links, a size's variant link, a size name", async () => {
    const group = (await h.ok('Manager', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Sauces') })).json().id as string;
    const pizza = await item(m.pizza.id);
    const groupsBefore = pizza.addon_groups.map((g: Json) => g.addon_group_id);
    await h.ok('Manager', 'PUT', `/api/pos/menu/items/${m.pizza.id}/addon-groups`, { addon_group_ids: [...groupsBefore, group] }, 200);
    const link = await lastAudit('ITEM', m.pizza.id);
    const listed = await rowOf(link.id);
    expect(listed!.changes).toEqual([expect.objectContaining({ field: 'addon_group_ids', new: [...groupsBefore, group] })]);
    expect(listed!.changes[0].new_label).toMatch(/Sauces /);
    await undoOk('audit', link.id);
    expect((await item(m.pizza.id)).addon_groups.map((g: Json) => g.addon_group_id)).toEqual(groupsBefore);
    const variant = (await h.ok('Manager', 'POST', '/api/pos/variants', { name: uniq('Medium') })).json().id as string;
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.pizza.id}/sizes/${m.pizza.medium}`, { variant_id: variant }, 200);
    await undoOk('audit', (await lastAudit('SIZE', m.pizza.medium)).id);
    expect((await item(m.pizza.id)).sizes.find((s: Json) => s.id === m.pizza.medium).variant_id).toBeNull();
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.pizza.id}/sizes/${m.pizza.medium}`, { name: 'Med' }, 200);
    await undoOk('audit', (await lastAudit('SIZE', m.pizza.medium)).id);
    expect((await item(m.pizza.id)).sizes.find((s: Json) => s.id === m.pizza.medium).name).toBe('Medium');
  });

  it('a category, an add-on group rule, an add-on name, a variant and a department name', async () => {
    const category = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Drinks') })).json();
    await h.ok('Manager', 'PATCH', `/api/pos/menu/categories/${category.id}`, { name: uniq('Beverages'), color: 'blue' }, 200);
    await undoOk('audit', (await lastAudit('CATEGORY', category.id)).id);
    const categories = (await h.ok('Manager', 'GET', '/api/pos/menu/categories?limit=500')).json() as Json[];
    expect(categories.find(c => c.id === category.id)).toMatchObject({ name: category.name, color: null });
    const group = (await h.ok('Manager', 'GET', '/api/pos/menu/addon-groups?limit=500')).json().find((g: Json) => g.addons.some((a: Json) => a.id === m.cheese));
    await h.ok('Manager', 'PATCH', `/api/pos/menu/addon-groups/${group.id}`, { max_select: 2 }, 200);
    await undoOk('audit', (await lastAudit('ADDON_GROUP', group.id)).id);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/addon-groups/${group.id}/addons/${m.cheese}`, { name: 'Double cheese' }, 200);
    await undoOk('audit', (await lastAudit('ADDON', m.cheese)).id);
    const after = (await h.ok('Manager', 'GET', '/api/pos/menu/addon-groups?limit=500')).json().find((g: Json) => g.id === group.id);
    expect([after.max_select, after.addons[0].name]).toEqual([null, 'Extra cheese']);
    const variant = (await h.ok('Manager', 'POST', '/api/pos/variants', { name: uniq('Half') })).json();
    await h.ok('Manager', 'PATCH', `/api/pos/variants/${variant.id}`, { active: false, letter: 'H' }, 200);
    await undoOk('audit', (await lastAudit('VARIANT', variant.id)).id);
    expect((await h.ok('Manager', 'GET', '/api/pos/variants?limit=500')).json().find((v: Json) => v.id === variant.id)).toMatchObject({ active: true, letter: null });
    const deptName = (await h.ok('Manager', 'GET', '/api/pos/departments?limit=500')).json().find((d: Json) => d.id === m.juiceDept).name;
    await h.ok('Manager', 'PATCH', `/api/pos/departments/${m.juiceDept}`, { name: uniq('Juices') }, 200);
    await undoOk('audit', (await lastAudit('DEPARTMENT', m.juiceDept)).id);
    expect((await h.ok('Manager', 'GET', '/api/pos/departments?limit=500')).json().find((d: Json) => d.id === m.juiceDept).name).toBe(deptName);
  });
});

describe('refusals (D-6 – D-9)', () => {
  it('changed since: a later change of the same field, A → B → A, and a bulk write without a per-record row', async () => {
    const burger = await newItem('Wrap');
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${burger.id}`, { name: uniq('Wrap B') });
    const first = await lastAudit('ITEM', burger.id);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${burger.id}`, { name: burger.name });
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${burger.id}`, { name: first.after_data.name });
    // Current name = the first change's new name again (A → B → A), but a later change touched it.
    const before = await version();
    const refused = await undo('audit', first.id);
    expect([refused.statusCode, refused.json().error, refused.json().fields]).toEqual([409, 'MENU_CHANGED_SINCE', ['name']]);
    expect(await version()).toBe(before);
    expect((await rowOf(first.id))!.undo_state).toBe('CHANGED_SINCE');
    // Another field changed later does not block: the newest name change is still undoable after a sort order edit.
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${burger.id}`, { sort_order: 3 });
    expect((await rowOf((await h.admin.query(`SELECT id FROM menu_audit WHERE entity_id = $1 AND after_data->>'sort_order' = '0'
      ORDER BY menu_version DESC LIMIT 1`, [burger.id])).rows[0].id))!.undo_state).toBe('AVAILABLE');
    // A price undo is refused after a newer price change of the same size; a name change of the size does not block it.
    await price('SIZE', m.pepsi.size, '110', '100');
    const p1 = await lastPrice('menu_item_size_id', m.pepsi.size);
    await price('SIZE', m.pepsi.size, '120', '110');
    expect(errorOf(await undo('price', p1.id))).toEqual([409, 'MENU_CHANGED_SINCE']);
    const p2 = await lastPrice('menu_item_size_id', m.pepsi.size);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.pepsi.id}/sizes/${m.pepsi.size}`, { name: 'Can' }, 200);
    await undoOk('price', p2.id);
    // A bulk write (category drag order) changed the sort order the category edit set: refused by the current value.
    const category = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Sorted') })).json().id as string;
    await h.ok('Manager', 'PATCH', `/api/pos/menu/categories/${category}`, { sort_order: 5 }, 200);
    const sort = await lastAudit('CATEGORY', category);
    await h.ok('Manager', 'PUT', '/api/pos/menu/categories/order', { categories: [{ id: category, sort_order: 7 }] }, 200);
    expect((await undo('audit', sort.id)).json()).toMatchObject({ error: 'MENU_CHANGED_SINCE', fields: ['sort_order'] });
  });

  it('not undoable: creation, availability, deal parts, bulk rows; 404 for unknown, a counter row, a PRICES row, a first price', async () => {
    const reason = async (source: 'audit' | 'price', id: string) => {
      const r = await undo(source, id);
      return [r.statusCode, r.json().error, r.json().reason];
    };
    expect(await reason('audit', (await h.admin.query(`SELECT id FROM menu_audit WHERE entity_id = $1 AND action = 'CREATE'`, [m.mango.id])).rows[0].id))
      .toEqual([409, 'MENU_CHANGE_NOT_UNDOABLE', 'CREATE']);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.sevenUp.id}/availability`, { available: false }, 200);
    const availability = await lastAudit('ITEM', m.sevenUp.id);
    expect(await reason('audit', availability.id)).toEqual([409, 'MENU_CHANGE_NOT_UNDOABLE', 'AVAILABILITY']);
    expect((await rowOf(availability.id))).toMatchObject({ undo_state: 'NOT_UNDOABLE', changes: [{ field: 'available', old: true, new: false }] });
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.sevenUp.id}/availability`, { available: true }, 200);
    const deal = await item(m.deal.id);
    await h.ok('Manager', 'PUT', `/api/pos/menu/items/${m.deal.id}/deal-parts`, { parts: deal.deal_parts.map((p: Json) => ({
      id: p.id, label: p.label, quantity: p.quantity + 1, kind: p.kind, option_size_ids: p.options.map((o: Json) => o.size_id) })) }, 200);
    expect(await reason('audit', (await lastAudit('ITEM', m.deal.id)).id)).toEqual([409, 'MENU_CHANGE_NOT_UNDOABLE', 'DEAL_PARTS']);
    await h.ok('Manager', 'PUT', '/api/pos/menu/categories/order', { categories: [{ id: deal.category_id, sort_order: 9 }] }, 200);
    const bulk = (await h.admin.query(`SELECT id FROM menu_audit WHERE entity_type = 'CATEGORY_ORDER' ORDER BY menu_version DESC LIMIT 1`)).rows[0].id;
    expect(await reason('audit', bulk)).toEqual([409, 'MENU_CHANGE_NOT_UNDOABLE', 'BULK']);
    expect((await rowOf(bulk))).toMatchObject({ entity_type: 'CATEGORY_ORDER', count: 1, name: null });
    const notListed = [
      ['audit', randomUUID()],
      ['audit', (await h.admin.query(`SELECT id FROM menu_audit WHERE entity_type = 'COUNTER' LIMIT 1`)).rows[0].id],
      ['audit', (await h.admin.query(`SELECT id FROM menu_audit WHERE entity_type = 'PRICES' LIMIT 1`)).rows[0].id],
      ['price', (await h.admin.query(`SELECT id FROM menu_price_history WHERE old_price IS NULL LIMIT 1`)).rows[0].id],
      ['price', (await h.admin.query(`SELECT id FROM menu_audit WHERE action = 'UPDATE' AND entity_type = 'ITEM' LIMIT 1`)).rows[0].id],
    ] as const;
    for (const [source, id] of notListed) expect({ source, id, r: errorOf(await undo(source, id)) }).toEqual({ source, id, r: [404, 'MENU_CHANGE_NOT_FOUND'] });
    for (const bad of ['/api/pos/menu/changes/other/x/undo', `/api/pos/menu/changes/audit/not-a-uuid/undo`]) {
      expect(errorOf(await h.call('Manager', 'POST', bad, {}))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(errorOf(await h.call('Manager', 'POST', `/api/pos/menu/changes/audit/${randomUUID()}/undo`, { force: true }))).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('permissions: price undo needs menu.price, other undo menu.manage; a Cashier none; another branch gets 404', async () => {
    await price('SIZE', m.mango.size, '320', '300');
    const p = await lastPrice('menu_item_size_id', m.mango.size);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.mango.id}`, { sort_order: 4 });
    const a = await lastAudit('ITEM', m.mango.id);
    expect(errorOf(await undo('price', p.id, 'NoPrice'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await undo('audit', a.id, 'PriceOnly'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await undo('audit', a.id, 'Cashier'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await undo('price', p.id, 'OtherOwner'))).toEqual([404, 'MENU_CHANGE_NOT_FOUND']);
    expect(errorOf(await undo('audit', a.id, 'OtherOwner'))).toEqual([404, 'MENU_CHANGE_NOT_FOUND']);
    expect((await h.call('Manager', 'POST', `/api/pos/menu/changes/audit/${a.id}/undo`, undefined, { authorization: '' })).statusCode).toBe(401);
    await undoOk('price', p.id, 'PriceOnly');
    await undoOk('audit', a.id, 'NoPrice');
  });

  it("a department undo needs the department edit route's rights too: pos.setup, and location.view for stock_location_id", async () => {
    await h.ok('Manager', 'PATCH', `/api/pos/departments/${m.juiceDept}`, { sort_order: 7 }, 200);
    const sort = await lastAudit('DEPARTMENT', m.juiceDept);
    expect((await rowOf(sort.id, 'NoSetup'))!.undo_state).toBe('FORBIDDEN');
    expect(errorOf(await undo('audit', sort.id, 'NoSetup'))).toEqual([403, 'FORBIDDEN']);
    expect((await rowOf(sort.id, 'NoLocation'))!.undo_state).toBe('AVAILABLE');
    const location = randomUUID();
    await h.admin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, $2, $3, 'KITCHEN')`, [location, BRANCH, uniq('Juice bar')]);
    await h.ok('Manager', 'PATCH', `/api/pos/departments/${m.juiceDept}`, { stock_location_id: location }, 200);
    const linked = await lastAudit('DEPARTMENT', m.juiceDept);
    const before = await version();
    expect((await rowOf(linked.id, 'NoLocation'))!.undo_state).toBe('FORBIDDEN');
    expect(errorOf(await undo('audit', linked.id, 'NoLocation'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await undo('audit', linked.id, 'NoSetup'))).toEqual([403, 'FORBIDDEN']);
    expect(await version()).toBe(before);
    expect((await rowOf(linked.id))!.undo_state).toBe('AVAILABLE');
    await undoOk('audit', linked.id);
    expect((await h.ok('Manager', 'GET', '/api/pos/departments?limit=500')).json().find((d: Json) => d.id === m.juiceDept).stock_location_id).toBeNull();
    // Other record types keep menu.manage alone (their edit routes): NoSetup undoes an item change.
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.mango.id}`, { sort_order: 9 });
    await undoOk('audit', (await lastAudit('ITEM', m.mango.id)).id, 'NoSetup');
  });

  it("the source's right comes before the lookup: an unknown id and a real one both answer 403", async () => {
    const real = await lastAudit('ITEM', m.mango.id);
    expect(errorOf(await undo('audit', real.id, 'PriceOnly'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await undo('audit', randomUUID(), 'PriceOnly'))).toEqual([403, 'FORBIDDEN']);
    const p = await lastPrice('menu_item_size_id', m.mango.size);
    expect(errorOf(await undo('price', p.id, 'NoPrice'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await undo('price', randomUUID(), 'NoPrice'))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await undo('price', randomUUID()))).toEqual([404, 'MENU_CHANGE_NOT_FOUND']);
  });

  it("a price undo passes today's price rules: an old price above the limit is OLD_VALUE_INVALID, nothing written", async () => {
    const wrap = await newItem('Wrap', '500');
    const size = wrap.sizes[0].id as string;
    const forced = randomUUID();
    // Admin SQL: a history row whose old price is above 9999999.99 (the column allows it, the price input rule does not).
    await h.admin.query(`INSERT INTO menu_price_history (id, branch_id, menu_item_size_id, old_price, new_price, source, actor_id, actor_role)
      VALUES ($1, $2, $3, 12345678.00, 500.00, 'SCREEN', $4, 'MANAGER')`, [forced, BRANCH, size, h.users.Manager!.id]);
    const before = await version();
    const r = await undo('price', forced);
    expect([r.statusCode, r.json().error, r.json().reason]).toEqual([409, 'MENU_CHANGE_NOT_UNDOABLE', 'OLD_VALUE_INVALID']);
    expect(await version()).toBe(before);
    expect((await lastPrice('menu_item_size_id', size)).id).toBe(forced);
    expect((await item(wrap.id)).sizes[0].price).toBe('500.00');
  });

  it('the write path keeps its own rules (a name taken since → DUPLICATE_MENU_ITEM_NAME, nothing written)', async () => {
    const one = await newItem('Roll');
    const oldName = one.name as string;
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${one.id}`, { name: uniq('Roll 2') });
    const rename = await lastAudit('ITEM', one.id);
    await newItem('x').then(other => h.ok('Manager', 'PATCH', `/api/pos/menu/items/${other.id}`, { name: oldName }));
    const before = await version();
    expect(errorOf(await undo('audit', rename.id))).toEqual([409, 'DUPLICATE_MENU_ITEM_NAME']);
    expect(await version()).toBe(before);
  });
});

describe('retry, undo of an undo, concurrency (D-8, D-10)', () => {
  it('a repeat answers already_undone with the same undo row and writes nothing; an undo can itself be undone', async () => {
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.pepsi.id}`, { name_ur: 'پیپسی' });
    const change = await lastAudit('ITEM', m.pepsi.id);
    const first = (await undoOk('audit', change.id)).json();
    const v = await version();
    const rows = await h.count('SELECT count(*) AS n FROM menu_audit');
    const again = await undoOk('audit', change.id, 'Owner');
    expect(again.json()).toMatchObject({ already_undone: true, menu_version: v, undo: { id: first.undo.id }, undone: { id: change.id, undone_by: first.undo.id } });
    expect(again.headers['x-menu-version']).toBe(v);
    expect([await version(), await h.count('SELECT count(*) AS n FROM menu_audit')]).toEqual([v, rows]);
    const redo = (await undoOk('audit', first.undo.id)).json();
    expect(redo.undo.undo_of).toBe(first.undo.id);
    expect((await item(m.pepsi.id)).name_ur).toBe('پیپسی');
    // The original change stays UNDONE (its undo exists), the redo is the newest change.
    expect((await rowOf(change.id))!.undo_state).toBe('UNDONE');
  });

  it('two undos of the same change at once: one writes, the other answers already_undone', async () => {
    await price('SIZE', m.sevenUp.size, '130', '100');
    const p = await lastPrice('menu_item_size_id', m.sevenUp.size);
    const [a, b] = await Promise.all([undo('price', p.id), undo('price', p.id, 'Owner')]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect([a.json().already_undone, b.json().already_undone].sort()).toEqual([false, true]);
    expect(await h.count('SELECT count(*) AS n FROM menu_price_history WHERE undo_of = $1', [p.id])).toBe(1);
  });
});

describe('database (3)', () => {
  it('grants: the runtime role reads the audit and inserts undo_of, never updates / deletes; backstops: one undo per change, an undo is an UPDATE / SCREEN', async () => {
    const priv = async (table: string, column: string, kind: string) =>
      (await h.admin.query(`SELECT has_column_privilege($1, $2, $3, $4) AS ok`, [h.role, `${h.schema}.${table}`, column, kind])).rows[0].ok;
    expect(await priv('menu_audit', 'undo_of', 'INSERT')).toBe(true);
    expect(await priv('menu_price_history', 'undo_of', 'INSERT')).toBe(true);
    expect(await priv('menu_audit', 'undo_of', 'UPDATE')).toBe(false);
    expect(await priv('menu_price_history', 'undo_of', 'UPDATE')).toBe(false);
    expect((await h.admin.query(`SELECT has_table_privilege($1, $2, 'SELECT') AS s, has_table_privilege($1, $2, 'DELETE') AS d`,
      [h.role, `${h.schema}.menu_audit`])).rows[0]).toEqual({ s: true, d: false });
    const undone = (await h.admin.query('SELECT undo_of FROM menu_audit WHERE undo_of IS NOT NULL LIMIT 1')).rows[0].undo_of;
    const insert = (undoOf: string, action = 'UPDATE') => h.admin.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role,
      menu_version, before_data, after_data, undo_of) VALUES ($1, $2, 'ITEM', $3, $4, 'x', 'OWNER', 1, $5, '{}', $6)`,
      [randomUUID(), BRANCH, m.pepsi.id, action, action === 'CREATE' ? null : '{}', undoOf]);
    await expect(insert(undone)).rejects.toMatchObject({ code: '23505' });
    const free = (await h.admin.query(`SELECT a.id FROM menu_audit a WHERE NOT EXISTS (SELECT 1 FROM menu_audit u WHERE u.undo_of = a.id) LIMIT 1`)).rows[0].id;
    await expect(insert(free, 'CREATE')).rejects.toMatchObject({ code: '23514' });
    await expect(h.admin.query('UPDATE menu_audit SET undo_of = NULL WHERE undo_of IS NOT NULL')).rejects.toThrow();
  });
});

describe('migration 202612310160 Down', () => {
  it('up → down → up on a fresh schema restores 3.4 exactly; refuses while an undo row exists', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir35down_${randomUUID().replaceAll('-', '')}`;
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
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir35-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612310160')) copyFileSync(join('migrations', file), join(mainDir, file));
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
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_35);
      const full = await shape();
      expect(full.some(d => d.startsWith('A menu_audit.undo_of uuid  YES'))).toBe(true);
      expect(full.some(d => d.startsWith('I menu_price_history_branch_idx'))).toBe(true);
      const a = randomUUID();
      await raw(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, before_data, after_data, undo_of)
        VALUES ($1, 'b1', 'ITEM', $2, 'UPDATE', 'x', 'OWNER', 1, '{}', '{}', $3)`, [a, randomUUID(), randomUUID()]);
      const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
      expect(/Rollback of slice 3\.5 refused/.test(error ?? '')).toBe(true);
      expect(await shape()).toEqual(full);
      await raw('DELETE FROM menu_audit WHERE id = $1', [a]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema);
      // The Up also applies later slices (e.g. 5.6, 1.10); step them back to compare 3.5's own shape.
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_35);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 120_000);
});
