import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 3.1 on real PostgreSQL (docs/engineering/mahir-3.1-variants-categories-contract.md D-1 … D-7, 3, 4):
 * the Variants list (generic setup routes, menu.view / menu.manage, letter, audit VARIANT with menu version), sizes made
 * from a variant (copy, link, inactive / unknown / other-branch variant refused, renaming a variant keeps the size name,
 * items using), "Link sizes by name" (count, apply, one audit row, names unchanged), category colour (CHECK, selling
 * menu) and drag order (one version raise, one audit row), the database guards and grants, and the Down. Real login, the
 * shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir31');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const LAST_31 = '202612280010_menu_variants';
const OTHER_BRANCH = 'branch-other';
let dept: string;
let category: string;

const addVariant = async (extra: Json = {}) => (await h.ok('Manager', 'POST', '/api/pos/variants', { name: uniq('Size'), ...extra })).json();
const addItem = async (sizes: Json[]) => (await h.ok('Manager', 'POST', '/api/pos/menu/items', {
  kind: 'ITEM', name: uniq('Pizza'), category_id: category, department_id: dept, sizes,
})).json();
const audits = async (type: string, id: string | null = null) => (await h.admin.query(`SELECT action, entity_id, menu_version::text AS menu_version,
  before_data, after_data FROM menu_audit WHERE entity_type = $1 AND ($2::uuid IS NULL OR entity_id = $2) ORDER BY occurred_at, id`, [type, id])).rows;
const variantRow = async (id: string) => ((await h.ok('Manager', 'GET', '/api/pos/variants?limit=200')).json() as Json[]).find(v => v.id === id)!;

/** As the runtime role in one transaction that raises the branch's menu version first (as every menu write does). */
async function asRuntime(work: (client: PoolClient) => Promise<unknown>, branch = BRANCH): Promise<string | null> {
  const client = await h.runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO pos_menu_version (branch_id, version) VALUES ($1, 1)
      ON CONFLICT (branch_id) DO UPDATE SET version = pos_menu_version.version + 1`, [branch]);
    await work(client);
    await client.query('COMMIT');
    return null;
  } catch (error) {
    await client.query('ROLLBACK');
    return `${(error as { constraint?: string }).constraint ?? ''} ${(error as Error).message}`.trim();
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  dept = (await h.ok('Manager', 'POST', '/api/pos/departments', { name: uniq('Pizza') })).json().id;
  category = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Pizzas') })).json().id;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('Variants list (D-1, D-2, D-5): generic setup routes, menu.view / menu.manage, audit VARIANT, menu version', () => {
  it('Manager adds with Urdu name and letter (201, version raised, audit CREATE with version), edits, switches off; same values write nothing', async () => {
    const name = uniq('Large');
    const before = await h.menuVersion();
    const created = await h.call('Manager', 'POST', '/api/pos/variants', { name: ` ${name} `, name_ur: ' بڑا ', letter: 'L', sort_order: 2 });
    expect(created.statusCode).toBe(201);
    const variant = created.json();
    expect(Object.keys(variant)).toEqual(['id', 'name', 'name_ur', 'letter', 'sort_order', 'active', 'items_using', 'created_at', 'updated_at']);
    expect(variant).toMatchObject({ name, name_ur: 'بڑا', letter: 'L', sort_order: 2, active: true, items_using: 0 });
    expect(created.headers['x-menu-version']).toBe(String(Number(before) + 1));
    expect(await h.menuVersion()).toBe(String(Number(before) + 1));
    expect(await audits('VARIANT', variant.id)).toEqual([
      { action: 'CREATE', entity_id: variant.id, menu_version: created.headers['x-menu-version'], before_data: null, after_data: variant }]);

    const edited = await h.ok('Manager', 'PATCH', `/api/pos/variants/${variant.id}`, { letter: 'XL', name_ur: '' });
    expect(edited.json()).toMatchObject({ letter: 'XL', name_ur: null });
    const version = await h.menuVersion();
    const same = await h.ok('Manager', 'PATCH', `/api/pos/variants/${variant.id}`, { letter: 'XL', name_ur: null, active: true });
    expect([same.json(), same.headers['x-menu-version'], await h.menuVersion()]).toEqual([edited.json(), version, version]);
    const off = (await h.ok('Manager', 'PATCH', `/api/pos/variants/${variant.id}`, { active: false })).json();
    expect(off.active).toBe(false);
    expect((await audits('VARIANT', variant.id)).map(a => a.action)).toEqual(['CREATE', 'UPDATE', 'UPDATE']);
    expect((await h.call('Manager', 'DELETE', `/api/pos/variants/${variant.id}`)).statusCode).toBe(404);

    const list = await h.ok('Cashier', 'GET', `/api/pos/variants?search=${encodeURIComponent(name)}`);
    expect([list.json().map((v: Json) => v.id), list.headers['x-menu-version']]).toEqual([[variant.id], await h.menuVersion()]);
    for (const [method, url, body] of [['POST', '/api/pos/variants', { name: uniq('X') }], ['PATCH', `/api/pos/variants/${variant.id}`, { active: true }],
      ['GET', '/api/pos/variants/link-by-name', undefined], ['POST', '/api/pos/variants/link-by-name', {}]] as const) {
      const response = await h.call('Cashier', method, url, body);
      expect([method, url, response.statusCode, response.json().error]).toEqual([method, url, 403, 'FORBIDDEN']);
    }
  });

  it('look-alike name 409 DUPLICATE_VARIANT_NAME; letter unique per branch ignoring case 409 DUPLICATE_VARIANT_LETTER (create, edit); unknown / other branch 404', async () => {
    const name = uniq('Medium');
    const first = await addVariant({ name, letter: 'M' });
    for (const clash of [name.toUpperCase(), name.replace('M', 'M\u200c')]) {
      const response = await h.call('Manager', 'POST', '/api/pos/variants', { name: clash });
      expect([response.statusCode, response.json().error, response.json().existing_id]).toEqual([409, 'DUPLICATE_VARIANT_NAME', first.id]);
    }
    const letter = await h.call('Manager', 'POST', '/api/pos/variants', { name: uniq('Mini'), letter: 'm' });
    expect([letter.statusCode, letter.json().error, letter.json().existing_id]).toEqual([409, 'DUPLICATE_VARIANT_LETTER', first.id]);
    const second = await addVariant();
    const rename = await h.call('Manager', 'PATCH', `/api/pos/variants/${second.id}`, { name: name.toLowerCase() });
    expect([rename.statusCode, rename.json().error, rename.json().existing_id]).toEqual([409, 'DUPLICATE_VARIANT_NAME', first.id]);
    const reletter = await h.call('Manager', 'PATCH', `/api/pos/variants/${second.id}`, { letter: 'M' });
    expect([reletter.statusCode, reletter.json().error, reletter.json().existing_id]).toEqual([409, 'DUPLICATE_VARIANT_LETTER', first.id]);
    // Its own letter in another case is not a clash; no letter is never a clash.
    expect((await h.ok('Manager', 'PATCH', `/api/pos/variants/${first.id}`, { letter: 'm' })).json().letter).toBe('m');
    await addVariant();
    const other = randomUUID();
    expect(await asRuntime(c => c.query('INSERT INTO menu_variant (id, branch_id, name, letter) VALUES ($1, $2, $3, $4)', [other, OTHER_BRANCH, name, 'M']),
      OTHER_BRANCH)).toBeNull();
    for (const id of [randomUUID(), other]) {
      const response = await h.call('Manager', 'PATCH', `/api/pos/variants/${id}`, { active: false });
      expect([response.statusCode, response.json().error]).toEqual([404, 'MENU_VARIANT_NOT_FOUND']);
    }
    expect(((await h.ok('Manager', 'GET', '/api/pos/variants?limit=200')).json() as Json[]).map(v => v.id)).not.toContain(other);
  });
});

describe('sizes from variants (D-3, D-5)', () => {
  it('item create and "add size" link a variant (copied name kept); items using counts active items with an active size linked', async () => {
    const large = await addVariant({ name_ur: 'بڑا' });
    const small = await addVariant();
    const item = await addItem([{ name: large.name, name_ur: large.name_ur, price: '900', variant_id: large.id }, { name: 'Free name', price: '500' }]);
    expect(item.sizes.map((s: Json) => [s.name, s.name_ur, s.variant_id])).toEqual([[large.name, 'بڑا', large.id], ['Free name', null, null]]);
    expect(Object.keys(item.sizes[0]).sort()).toEqual(['active', 'id', 'name', 'name_ur', 'price', 'sort_order', 'used_in_deals', 'variant_id']);
    const added = (await h.ok('Manager', 'POST', `/api/pos/menu/items/${item.id}/sizes`, { name: small.name, price: '400', variant_id: small.id })).json();
    const smallSize = added.sizes.find((s: Json) => s.name === small.name);
    expect(smallSize.variant_id).toBe(small.id);
    const sizeAudit = (await audits('SIZE', smallSize.id))[0];
    expect(sizeAudit.after_data).toMatchObject({ variant_id: small.id });
    const second = await addItem([{ name: large.name, price: '950', variant_id: large.id }]);
    expect((await variantRow(large.id)).items_using).toBe(2);
    expect((await variantRow(small.id)).items_using).toBe(1);

    // Renaming the variant never renames sizes.
    await h.ok('Manager', 'PATCH', `/api/pos/variants/${large.id}`, { name: uniq('Big'), name_ur: 'بہت بڑا' });
    const detail = (await h.ok('Manager', 'GET', `/api/pos/menu/items/${item.id}`)).json();
    expect(detail.sizes.find((s: Json) => s.variant_id === large.id)).toMatchObject({ name: large.name, name_ur: 'بڑا' });

    // Items using: a switched-off item or size is not counted.
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${second.id}`, { active: false });
    expect((await variantRow(large.id)).items_using).toBe(1);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${item.id}/sizes/${smallSize.id}`, { active: false });
    expect((await variantRow(small.id)).items_using).toBe(0);
  });

  it('a switched-off, unknown or other-branch variant is refused on create, add and link; unlink with null; an existing link survives the variant going off', async () => {
    const offVariant = await addVariant();
    await h.ok('Manager', 'PATCH', `/api/pos/variants/${offVariant.id}`, { active: false });
    const other = randomUUID();
    expect(await asRuntime(c => c.query('INSERT INTO menu_variant (id, branch_id, name) VALUES ($1, $2, $3)', [other, OTHER_BRANCH, uniq('Other')]),
      OTHER_BRANCH)).toBeNull();
    const item = await addItem([{ name: 'Regular', price: '300' }]);
    const size = item.sizes[0];
    const version = await h.menuVersion();
    for (const [id, status, error] of [[offVariant.id, 409, 'MENU_VARIANT_INACTIVE'], [randomUUID(), 404, 'MENU_VARIANT_NOT_FOUND'],
      [other, 404, 'MENU_VARIANT_NOT_FOUND']] as const) {
      const create = await h.call('Manager', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Pizza'), category_id: category, department_id: dept,
        sizes: [{ name: 'Half', price: '1', variant_id: id }] });
      const add = await h.call('Manager', 'POST', `/api/pos/menu/items/${item.id}/sizes`, { name: uniq('Half'), price: '1', variant_id: id });
      const link = await h.call('Manager', 'PATCH', `/api/pos/menu/items/${item.id}/sizes/${size.id}`, { variant_id: id });
      for (const response of [create, add, link]) expect([response.statusCode, response.json().error, response.json().ids]).toEqual([status, error, [id]]);
    }
    expect(await h.menuVersion()).toBe(version);

    const on = await addVariant();
    expect((await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${item.id}/sizes/${size.id}`, { variant_id: on.id })).json().sizes[0].variant_id).toBe(on.id);
    await h.ok('Manager', 'PATCH', `/api/pos/variants/${on.id}`, { active: false });
    // The link stays; other edits of the size are not refused; relinking the same variant is no change.
    const renamed = (await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${item.id}/sizes/${size.id}`, { name: 'Regular 1', variant_id: on.id })).json();
    expect(renamed.sizes[0]).toMatchObject({ name: 'Regular 1', variant_id: on.id });
    const unlinked = (await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${item.id}/sizes/${size.id}`, { variant_id: null })).json();
    expect(unlinked.sizes[0].variant_id).toBeNull();
    const relink = await h.call('Manager', 'PATCH', `/api/pos/menu/items/${item.id}/sizes/${size.id}`, { variant_id: on.id });
    expect([relink.statusCode, relink.json().error]).toEqual([409, 'MENU_VARIANT_INACTIVE']);
    expect((await audits('SIZE', size.id)).map(a => [a.before_data?.variant_id, a.after_data.variant_id])).toEqual([[null, on.id], [on.id, on.id], [on.id, null]]);
  });
});

describe('"Link sizes by name" (D-4)', () => {
  it('count first; apply links unlinked item sizes matching an active variant by name key (one SIZE_LINK audit row, one version raise); names unchanged; again: 0, nothing written', async () => {
    const jumbo = await addVariant({ name: uniq('Jumbo') });
    const quarter = await addVariant({ name: uniq('Quarter') });
    const offName = uniq('Off');
    const off = await addVariant({ name: offName });
    await h.ok('Manager', 'PATCH', `/api/pos/variants/${off.id}`, { active: false });
    const a = await addItem([{ name: jumbo.name.toUpperCase(), price: '1000' }, { name: quarter.name, price: '200', variant_id: quarter.id }, { name: offName, price: '1' }]);
    const b = await addItem([{ name: jumbo.name.replace(' ', '\u200c '), price: '1100' }, { name: 'Nothing like it', price: '5' }]);
    // A deal's size is never linked.
    await h.ok('Manager', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Deal'), category_id: category, price: '2000',
      parts: [{ label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [a.sizes[1].id] }] });
    const preview = (await h.ok('Manager', 'GET', '/api/pos/variants/link-by-name')).json();
    expect(preview).toEqual({ count: 2 });
    const version = await h.menuVersion();
    const applied = await h.ok('Manager', 'POST', '/api/pos/variants/link-by-name', {}, 200);
    expect([applied.json(), applied.headers['x-menu-version']]).toEqual([{ count: 2 }, String(Number(version) + 1)]);
    const rows = await audits('SIZE_LINK');
    expect(rows).toHaveLength(1);
    const jumboSizes = [a.sizes[0].id, b.sizes[0].id].sort();
    expect(rows[0]).toMatchObject({ action: 'UPDATE', entity_id: null, menu_version: applied.headers['x-menu-version'] });
    expect(rows[0].after_data.map((l: Json) => l.size_id).sort()).toEqual(jumboSizes);
    expect(rows[0].after_data.every((l: Json) => l.variant_id === jumbo.id)).toBe(true);
    const sizes = (await h.admin.query('SELECT id, name, variant_id FROM menu_item_size WHERE menu_item_id = ANY($1::uuid[]) ORDER BY id', [[a.id, b.id]])).rows;
    expect(sizes.filter(s => s.variant_id === jumbo.id).map(s => s.id).sort()).toEqual(jumboSizes);
    expect(sizes.find(s => s.id === a.sizes[0].id).name).toBe(jumbo.name.toUpperCase());
    expect(sizes.find(s => s.name === offName).variant_id).toBeNull();
    expect((await variantRow(jumbo.id)).items_using).toBe(2);

    const again = await h.ok('Manager', 'POST', '/api/pos/variants/link-by-name', undefined, 200);
    expect([again.json(), again.headers['x-menu-version'], await h.menuVersion()]).toEqual([{ count: 0 }, applied.headers['x-menu-version'],
      applied.headers['x-menu-version']]);
    expect(await audits('SIZE_LINK')).toHaveLength(1);
  });
});

describe('category colour (D-6) and drag order (D-7)', () => {
  it('colour on create and edit (10 keys, null clears), in the list and the selling menu; other values 400', async () => {
    const created = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Drinks'), color: 'teal' })).json();
    expect(created.color).toBe('teal');
    const bad = await h.call('Manager', 'PATCH', `/api/pos/menu/categories/${created.id}`, { color: 'black' });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    await addItem([{ name: 'Regular', price: '100' }]);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/categories/${category}`, { color: 'red' });
    const menu = (await h.ok('Cashier', 'GET', '/api/pos/menu')).json();
    expect(menu.categories.find((c: Json) => c.id === category)).toMatchObject({ color: 'red' });
    expect(Object.keys(menu.categories[0]).sort()).toEqual(['color', 'id', 'items', 'name', 'name_ur']);
    const cleared = (await h.ok('Manager', 'PATCH', `/api/pos/menu/categories/${created.id}`, { color: null })).json();
    expect(cleared.color).toBeNull();
    const list = (await h.ok('Manager', 'GET', '/api/pos/menu/categories?limit=200')).json() as Json[];
    expect(list.find(c => c.id === category)!.color).toBe('red');
    expect((await audits('CATEGORY', created.id)).map(r => r.after_data.color)).toEqual(['teal', null]);
  });

  it('order: changed rows in one write (one version raise, one CATEGORY_ORDER audit row); unknown id 404 with ids; same order writes nothing; menu.manage only', async () => {
    const one = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('One'), sort_order: 1 })).json();
    const two = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Two'), sort_order: 2 })).json();
    const three = (await h.ok('Manager', 'POST', '/api/pos/menu/categories', { name: uniq('Three'), sort_order: 3 })).json();
    const version = await h.menuVersion();
    const body = { categories: [{ id: two.id, sort_order: 1 }, { id: one.id, sort_order: 2 }, { id: three.id, sort_order: 3 }] };
    const moved = await h.ok('Manager', 'PUT', '/api/pos/menu/categories/order', body);
    expect(moved.headers['x-menu-version']).toBe(String(Number(version) + 1));
    expect(moved.json().rows.map((r: Json) => [r.id, r.sort_order])).toEqual([[two.id, 1], [one.id, 2], [three.id, 3]]);
    const rows = await audits('CATEGORY_ORDER');
    expect(rows).toEqual([{ action: 'UPDATE', entity_id: null, menu_version: moved.headers['x-menu-version'],
      before_data: [{ id: two.id, sort_order: 2 }, { id: one.id, sort_order: 1 }], after_data: [{ id: two.id, sort_order: 1 }, { id: one.id, sort_order: 2 }] }]);
    const same = await h.ok('Manager', 'PUT', '/api/pos/menu/categories/order', body);
    expect([same.headers['x-menu-version'], await h.menuVersion(), (await audits('CATEGORY_ORDER')).length]).toEqual([moved.headers['x-menu-version'],
      moved.headers['x-menu-version'], 1]);
    const unknown = randomUUID();
    const missing = await h.call('Manager', 'PUT', '/api/pos/menu/categories/order', { categories: [{ id: one.id, sort_order: 9 }, { id: unknown, sort_order: 1 }] });
    expect([missing.statusCode, missing.json().error, missing.json().ids]).toEqual([404, 'MENU_CATEGORY_NOT_FOUND', [unknown]]);
    expect((await h.admin.query('SELECT sort_order FROM menu_category WHERE id = $1', [one.id])).rows[0].sort_order).toBe(2);
    const cashier = await h.call('Cashier', 'PUT', '/api/pos/menu/categories/order', body);
    expect([cashier.statusCode, cashier.json().error]).toEqual([403, 'FORBIDDEN']);
  });
});

describe('deals and other branches (review MINOR 1-3)', () => {
  it('a deal size is never linked: PATCH variant_id 400, skipped by link-by-name, not counted in items using even if linked in the database', async () => {
    const regular = await addVariant({ name: 'Regular' });
    const item = await addItem([{ name: uniq('Plain'), price: '100' }]);
    const deal = (await h.ok('Manager', 'POST', '/api/pos/menu/items', { kind: 'DEAL', name: uniq('Deal'), category_id: category, price: '500',
      parts: [{ label: 'Item', quantity: 1, kind: 'FIXED', option_size_ids: [item.sizes[0].id] }] })).json();
    const dealSize = deal.sizes[0];
    expect(dealSize.name).toBe('Regular');
    const refused = await h.call('Manager', 'PATCH', `/api/pos/menu/items/${deal.id}/sizes/${dealSize.id}`, { variant_id: regular.id });
    expect([refused.statusCode, refused.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const itemRegular = (await h.admin.query(`SELECT count(*)::int AS n FROM menu_item_size WHERE branch_id = $1 AND item_kind = 'ITEM'
      AND variant_id IS NULL AND pos_name_key(name) = pos_name_key('Regular')`, [BRANCH])).rows[0].n;
    expect((await h.ok('Manager', 'GET', '/api/pos/variants/link-by-name')).json()).toEqual({ count: itemRegular });
    await h.ok('Manager', 'POST', '/api/pos/variants/link-by-name', {}, 200);
    expect((await h.admin.query('SELECT variant_id FROM menu_item_size WHERE id = $1', [dealSize.id])).rows[0].variant_id).toBeNull();
    const before = (await variantRow(regular.id)).items_using;
    expect(await asRuntime(c => c.query('UPDATE menu_item_size SET variant_id = $2 WHERE id = $1', [dealSize.id, regular.id]))).toBeNull();
    expect((await variantRow(regular.id)).items_using).toBe(before);
  });

  it('link-by-name ignores another branch\'s variants; reorder with another branch\'s category is 404 and changes nothing', async () => {
    const name = uniq('Elsewhere');
    await addItem([{ name, price: '10' }]);
    expect(await asRuntime(c => c.query('INSERT INTO menu_variant (id, branch_id, name) VALUES ($1, $2, $3)', [randomUUID(), OTHER_BRANCH, name]),
      OTHER_BRANCH)).toBeNull();
    expect(await h.admin.query(`SELECT 1 FROM menu_item_size s JOIN menu_variant v ON v.branch_id = $1 AND v.active
      AND pos_name_key(v.name) = pos_name_key(s.name) WHERE s.branch_id = $1 AND s.variant_id IS NULL AND s.item_kind = 'ITEM'`, [BRANCH])
      .then(r => r.rowCount)).toBe(0);
    expect((await h.ok('Manager', 'GET', '/api/pos/variants/link-by-name')).json()).toEqual({ count: 0 });
    const otherCategory = randomUUID();
    expect(await asRuntime(c => c.query('INSERT INTO menu_category (id, branch_id, name, sort_order) VALUES ($1, $2, $3, 7)',
      [otherCategory, OTHER_BRANCH, uniq('OtherCat')]), OTHER_BRANCH)).toBeNull();
    const res = await h.call('Manager', 'PUT', '/api/pos/menu/categories/order', { categories: [{ id: otherCategory, sort_order: 1 }] });
    expect([res.statusCode, res.json().error, res.json().ids]).toEqual([404, 'MENU_CATEGORY_NOT_FOUND', [otherCategory]]);
    expect((await h.admin.query('SELECT sort_order FROM menu_category WHERE id = $1', [otherCategory])).rows[0].sort_order).toBe(7);
  });
});

describe('database guards and grants (3)', () => {
  it('runtime role: no DELETE / TRUNCATE; id, branch, created_at fixed; letter / colour CHECK; letter unique; same-branch FK; inactive variant refused; version backstop; audit VARIANT needs a version', async () => {
    const variant = await addVariant({ letter: 'Q1' });
    const off = await addVariant();
    await h.ok('Manager', 'PATCH', `/api/pos/variants/${off.id}`, { active: false });
    const item = await addItem([{ name: 'Regular', price: '100' }]);
    const size = item.sizes[0].id;
    expect(await asRuntime(c => c.query('DELETE FROM menu_variant WHERE id = $1', [variant.id]))).toMatch(/permission denied/);
    expect(await asRuntime(c => c.query('TRUNCATE menu_variant'))).toMatch(/permission denied/);
    expect(await asRuntime(c => c.query('UPDATE menu_variant SET branch_id = $2 WHERE id = $1', [variant.id, OTHER_BRANCH]))).toMatch(/permission denied/);
    // The owner role is refused by the triggers.
    for (const sql of ['DELETE FROM menu_variant WHERE id = $1', 'UPDATE menu_variant SET created_at = now() - interval \'1 day\' WHERE id = $1']) {
      await expect(h.admin.query(sql, [variant.id])).rejects.toThrow(/never deleted|fixed after creation/);
    }
    expect(await asRuntime(c => c.query('UPDATE menu_variant SET letter = $2 WHERE id = $1', [variant.id, 'ABCD']))).toMatch(/menu_variant_letter_check/);
    expect(await asRuntime(c => c.query('UPDATE menu_variant SET letter = $2 WHERE id = $1', [off.id, 'q1']))).toMatch(/^menu_variant_branch_letter_unique/);
    expect(await asRuntime(c => c.query('UPDATE menu_category SET color = $2 WHERE id = $1', [category, 'black']))).toMatch(/^menu_category_color_key/);
    const other = randomUUID();
    expect(await asRuntime(c => c.query('INSERT INTO menu_variant (id, branch_id, name) VALUES ($1, $2, $3)', [other, OTHER_BRANCH, uniq('O')]), OTHER_BRANCH)).toBeNull();
    expect(await asRuntime(c => c.query('UPDATE menu_item_size SET variant_id = $2 WHERE id = $1', [size, other]))).toMatch(/^menu_item_size_variant_same_branch/);
    expect(await asRuntime(c => c.query('UPDATE menu_item_size SET variant_id = $2 WHERE id = $1', [size, off.id]))).toMatch(/only be linked to an active variant/);
    expect(await asRuntime(c => c.query('UPDATE menu_item_size SET variant_id = $2 WHERE id = $1', [size, variant.id]))).toBeNull();
    // Without the menu version raise (deferred backstop).
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE menu_variant SET sort_order = 5 WHERE id = $1', [variant.id]);
      await expect(client.query('COMMIT')).rejects.toThrow(/must raise the menu version/);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    const audit = (type: string, entity: string | null, version: string | null) => asRuntime(c => c.query(`INSERT INTO menu_audit (id, branch_id, entity_type,
      entity_id, action, actor_id, actor_role, menu_version, before_data, after_data) VALUES ($1, $2, $3, $4, 'UPDATE', 'u', 'OWNER', $5, '{}', '{}')`,
    [randomUUID(), BRANCH, type, entity, version]));
    expect(await audit('VARIANT', variant.id, null)).toMatch(/^menu_audit_version/);
    expect(await audit('VARIANT', variant.id, '1')).toBeNull();
    expect(await audit('SIZE_LINK', variant.id, '1')).toMatch(/^menu_audit_entity/);
    expect(await audit('CATEGORY_ORDER', null, '1')).toBeNull();
  });
});

describe('migration 202612280010 Down', () => {
  it('up → down → up on a fresh schema restores 3.0 exactly; refuses with a variant, a colour or a 3.1 audit row', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir31down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'A ' || table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const refused = /Rollback of slice 3\.1 refused/;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir31-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612280010')) copyFileSync(join('migrations', file), join(mainDir, file));
    /** As the owner in one transaction with a version raise; the named triggers set aside for the fixture only. */
    const asOwner = async (sql: string, params: unknown[], triggers: [string, string][] = []) => {
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO pos_menu_version (branch_id, version) VALUES ('b1', 1)
          ON CONFLICT (branch_id) DO UPDATE SET version = pos_menu_version.version + 1`);
        for (const [table, trigger] of triggers) await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
        await client.query(sql, params);
        for (const [table, trigger] of triggers) await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      await runAuthoritativeMigrate(connectionString, schema);
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_31);
      const full = await shape();
      expect(full).toContain('A menu_variant.letter');
      expect(full).toContain('A menu_item_size.variant_id');
      expect(full).toContain('A menu_category.color');
      await runAuthoritativeMigrate(connectionString, schema, LAST_31);
      expect(await shape()).toEqual(full);

      const categoryId = randomUUID();
      const audit = (type: string) => asOwner(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version,
        before_data, after_data) VALUES ($1, 'b1', $2, $3, 'UPDATE', 'u', 'OWNER', 1, '{}', '{}')`, [randomUUID(), type, type === 'VARIANT' ? randomUUID() : null]);
      const removeAudit = () => asOwner('DELETE FROM menu_audit', [], [['menu_audit', 'menu_audit_immutable']]);
      const kinds: { label: string; add: () => Promise<void>; remove: () => Promise<void> }[] = [
        {
          label: 'variant',
          add: () => asOwner(`INSERT INTO menu_variant (id, branch_id, name) VALUES ($1, 'b1', 'Large')`, [randomUUID()]),
          remove: () => asOwner('DELETE FROM menu_variant', [], [['menu_variant', 'menu_variant_no_delete']]),
        },
        {
          label: 'category colour',
          add: () => asOwner(`INSERT INTO menu_category (id, branch_id, name, color) VALUES ($1, 'b1', 'Pizza', 'red')`, [categoryId]),
          remove: () => asOwner('DELETE FROM menu_category', [], [['menu_category', 'menu_category_no_delete']]),
        },
        { label: 'VARIANT audit row', add: () => audit('VARIANT'), remove: removeAudit },
        { label: 'SIZE_LINK audit row', add: () => audit('SIZE_LINK'), remove: removeAudit },
        { label: 'CATEGORY_ORDER audit row', add: () => audit('CATEGORY_ORDER'), remove: removeAudit },
      ];
      for (const kind of kinds) {
        await kind.add();
        const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
        expect({ kind: kind.label, refused: refused.test(error ?? '') }).toEqual({ kind: kind.label, refused: true });
        expect(await shape()).toEqual(full);
        await kind.remove();
      }
      // A category without colour and a CATEGORY audit row (of before 3.1) do not block it.
      await asOwner(`INSERT INTO menu_category (id, branch_id, name) VALUES ($1, 'b1', 'Pizza')`, [randomUUID()]);
      await asOwner(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, menu_version, after_data)
        VALUES ($1, 'b1', 'CATEGORY', $1, 'CREATE', 'u', 'OWNER', 1, '{}')`, [randomUUID()]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST_31);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);

  it('refuses while the harness schema holds variants', async () => {
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST_31);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 3\.1 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'variant_id'`, [h.schema])).toBe(1);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
  }, 120_000);
});
