import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { BRANCH, createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key as recipeKey, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * Mahir slice 6.5 (docs/engineering/mahir-6.5-food-cost-contract.md 8), on real PostgreSQL as the runtime role with the shipped grants
 * through the real login and routes: Food cost report, its CSV, and the target food cost % per department.
 */
const h = createHarness('mahir65');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const REPORT = '/api/inventory/reports/food-cost';
const TARGETS = '/api/inventory/food-cost/targets';
const MIGRATION = '202612310630_inventory_food_cost_target';

const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status)).json();
const outcome = async (who: string, method: 'GET' | 'PUT', url: string, body?: unknown) => {
  const response = await h.call(who, method, url, body);
  return [response.statusCode, response.json().error];
};
const report = (query: string, who = 'Owner'): Promise<Json> => get(who, `${REPORT}?${query}`);
const rowOf = (answer: Json, size: string) => answer.rows.find((row: Json) => row.menu_item_size_id === size) as Json;
const line = (item: Json, quantity: string, extra: Json = {}) => ({ item_id: item.id, pack_variant_id: null, quantity, ...extra });
async function raw(sql: string, params: unknown[] = []) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(sql, params);
    await client.query('COMMIT');
  } finally { client.release(); }
}
const stock = (name: string, unit: string, price?: string, type = 'RAW_MATERIAL') => post('Owner', '/api/inventory/items',
  { item_name: uniq(name), primary_item_type: type, base_uom: unit, brand: 'House', ...(price ? { default_price: price } : {}) });
async function recipe(target: string, lines: Json[], who = 'Owner') {
  const base = (await get('Owner', `/api/inventory/recipes/${target}`)).active?.id ?? null;
  const response = await h.call(who, 'PUT', `/api/inventory/recipes/${target}`,
    { base_version_id: base, lines, ...(lines.length === 0 ? { uses_no_stock: true } : {}), ...(base ? { change_note: 'Changed for the test' } : {}) }, recipeKey());
  if (response.statusCode !== 200) throw new Error(`recipe: ${response.statusCode} ${response.body}`);
  return response.json() as Json;
}
async function batch(item: Json, output_quantity: string, lines: Json[], extra: Json = {}) {
  const response = await h.call('Owner', 'PUT', `/api/inventory/batch-recipes/${item.id}`,
    { base_version_id: null, output_quantity, lines, ...extra }, recipeKey());
  if (response.statusCode !== 200) throw new Error(`batch: ${response.statusCode} ${response.body}`);
}
async function food(name: string, sizes: Record<string, string>, extra: Json = {}): Promise<Json> {
  const item = await post('Owner', '/api/pos/menu/items', { kind: 'ITEM', name, category_id: cat, department_id: dept,
    sizes: Object.entries(sizes).map(([size, price]) => ({ name: size, price })), ...extra });
  return { id: item.id, ...Object.fromEntries(item.sizes.map((s: Json) => [s.name, s.id])) };
}
const department = async (name: string, who = 'Owner') => (await post(who, '/api/pos/departments', { name: uniq(name) })).id as string;
const put = (changes: Json[], who = 'Owner') => h.call(who, 'PUT', TARGETS, { changes });
const setTo = async (id: string, target_pct: string | null, who = 'Owner') => {
  const current = (await get('Owner', TARGETS)).rows.find((row: Json) => row.department_id === id).target_pct;
  const response = await put([{ department_id: id, target_pct, expected_pct: current }], who);
  if (response.statusCode !== 200) throw new Error(`target: ${response.statusCode} ${response.body}`);
};
const history = async (id: string) => (await h.admin.query(
  'SELECT target_pct::text AS pct, actor_role AS role, actor_id AS actor FROM food_cost_target WHERE department_id = $1 ORDER BY id', [id])).rows as Json[];

let dept = '';
let cat = '';
let cat2 = '';
let mozz: Json; let dough: Json; let box: Json; let nothing: Json; let flat: Json;
let sauce: Json; let topping: Json; let fallback: Json; let unpriced: Json; let outer: Json;
let pizza: Json; let edge: Json; let bare: Json; let water: Json; let odd: Json; let dear: Json; let made: Json;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  // Manager comes with the fixtures (every grantable code). The others see only what is ticked.
  const tick = (...codes: string[]) => ['item.cost.view', 'item.view', ...codes].map((code): [string, 'GRANT'] => [code, 'GRANT']);
  const PURCHASE = ['purchase.view', 'supplier.view', 'pack_variant.view', 'brand.view', 'uom.view'];
  await h.addUser('KeeperCost', 'STORE_KEEPER', { overrides: tick() });
  await h.addUser('CostRecipe', 'STORE_KEEPER', { overrides: tick('recipe.view') });
  await h.addUser('CostPurchase', 'STORE_KEEPER', { overrides: tick(...PURCHASE) });
  await h.addUser('NoCost', 'MANAGER', { overrides: [['item.cost.view', 'DENY']] });
  await h.addUser('Cook', 'KITCHEN', { kitchen: f.pizzaLoc.id, overrides: tick('recipe.view', ...PURCHASE) });
  await h.addUser('Screen', 'STATION', { department: f.menu.pizzaDept });
  await h.addUser('Elsewhere', 'OWNER', { branch: 'branch-two' });

  dept = await department('Food65');
  cat = (await post('Owner', '/api/pos/menu/categories', { name: uniq('Cat65') })).id;
  cat2 = (await post('Owner', '/api/pos/menu/categories', { name: uniq('Other65') })).id;
  mozz = await stock('Mozzarella', f.kg.name, '1111'); // the average comes before this default price (PKQ-185)
  dough = await stock('Dough', f.pcs.name, '42');
  box = await stock('Box', f.pcs.name, '32');
  nothing = await stock('Secret spice', f.kg.name);
  flat = await stock('Flat', f.pcs.name, '1');
  // Mozzarella: 1 block of 2 kg at 2 900, then one at 3 100 -> average 1 500, newest 1 550 per kg.
  const supplier = (await h.admin.query('SELECT id FROM supplier_master LIMIT 1')).rows[0].id;
  const today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
  const brandId = f.brand.id;
  const uom = (await h.admin.query('SELECT pack_uom_id AS id FROM pack_variant WHERE id = $1', [f.cheeseBlock])).rows[0].id;
  const pack = (await post('Owner', '/api/inventory/pack-variants', { item_id: mozz.id, brand_id: brandId, pack_uom_id: uom, conversion_factor: '2' })).id;
  for (const rate of ['2900', '3100']) {
    await post('Owner', '/api/inventory/receipts', { supplier_id: supplier, location_id: f.store.id, receipt_date: today,
      lines: [{ item_id: mozz.id, brand_id: brandId, pack_variant_id: pack, pack_quantity: '1', rate }] });
  }
  // The pack's factor changes later: the receipt lines keep theirs (F-6).
  await raw('UPDATE pack_variant SET conversion_factor = 4 WHERE id = $1', [pack]);

  const wip = (name: string, price?: string) => stock(name, f.kg.name, price, 'WIP_SEMI_FINISHED');
  sauce = await wip('Cheese sauce');
  topping = await wip('Topping', '999'); // its batch recipe comes before the typed rate
  fallback = await wip('Spice mix', '60');
  unpriced = await wip('Spice paste');
  outer = await wip('Outer mix');
  await batch(sauce, '2', [line(mozz, '0.5', { waste_pct: '10' })], { extra_cost: '10' }); // (0.55 × 1500 + 10) ÷ 2 = 417.5 | 431.25
  await batch(topping, '4', [line(sauce, '1'), line(dough, '2')]); // (417.5 + 84) ÷ 4 = 125.375 | 128.8125
  await batch(fallback, '1', [line(nothing, '1')]);
  await batch(unpriced, '1', [line(nothing, '1')]);
  await batch(outer, '2', [line(fallback, '1')]); // 60 ÷ 2 = 30

  pizza = await food(uniq('Pizza65'), { Medium: '1250' }, { code: 'P65' });
  edge = await food(uniq('Edge65'), { Equal: '1000', Hair: '1000', Over: '1000' });
  bare = await food(uniq('Bare65'), { Regular: '500' });
  water = await food(uniq('Water65'), { Regular: '80' });
  odd = await food('=1+1', { Regular: '300' }, { category_id: cat2 });
  dear = await food(uniq('Dear65'), { Regular: '100' });
  made = await food(uniq('Made65'), { Fallback: '200', Outer: '200', Unpriced: '200' });
  await recipe(pizza.Medium, [line(dough, '1'), line(mozz, '0.12'), line(topping, '0.1'), line(box, '1', { order_types: ['DELIVERY', 'TAKEAWAY'] })]);
  await recipe(edge.Equal, [line(flat, '300')]);
  await recipe(edge.Hair, [line(flat, '300.4')]);
  await recipe(edge.Over, [line(flat, '300.5')]);
  await recipe(water.Regular, []);
  await recipe(odd.Regular, [line(dough, '1'), line(nothing, '0.1')]);
  await recipe(dear.Regular, [line(flat, '150')]);
  await recipe(made.Fallback, [line(fallback, '1')]);
  await recipe(made.Outer, [line(outer, '1')]);
  await recipe(made.Unpriced, [line(unpriced, '1')]);
}, 240_000);
afterAll(() => h.tearDown());

describe('the report (F-1 to F-11)', () => {
  it('a dish by hand: average, default, nested batch with waste and extra cost; the newest purchase with the receipt line\'s factor', async () => {
    const answer = await report(`department_id=${dept}&with_ingredients=true`);
    expect(answer.price_type).toBe('DINE_IN');
    const row = rowOf(answer, pizza.Medium);
    // 42.00 + 180.00 + 12.54 = 234.54; ÷ 1250 = 18.76 %. Newest: 42.00 + 186.00 + 12.88.
    expect(row).toMatchObject({ item_code: 'P65', size_name: 'Medium', department_id: dept, price: '1250.00', recipe_cost: '234.54', food_cost_pct: '18.8',
      target_pct: null, margin: '1015.46', state: 'NO_TARGET', lines_without_rate: 0, last_cost: '240.88' });
    expect(row.ingredients.map((i: Json) => [i.item_id, i.is_batch, Number(i.quantity), i.rate, i.rate_source, i.line_cost, i.last_rate, i.last_line_cost, i.last_is_fallback])).toEqual([
      [dough.id, false, 1, '42.000000', 'DEFAULT', '42.00', '42.000000', '42.00', true],
      [mozz.id, false, 0.12, '1500.000000', 'AVERAGE', '180.00', '1550.000000', '186.00', false],
      [topping.id, true, 0.1, '125.375000', 'BATCH_RECIPE', '12.54', '128.812500', '12.88', false],
    ]);
    // The newest rate is "Last price" of the Item page.
    expect((await get('Owner', `/api/inventory/items/${mozz.id}?levels=true`)).levels.last_rate).toBe('1550.000000');
  });

  it('Mahir 11.3 (PKQ-213): a tax inside the price is not income: % and margin are of the price without it, at the cash rate; added tax changes nothing', async () => {
    const saveTax = (tax: Json | null) => h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax, receipt_header: null, receipt_footer: null }, 200);
    const shown = async () => rowOf(await report(`department_id=${dept}&search=P65`), pizza.Medium);
    const plain = await shown();
    expect(plain).toMatchObject({ price: '1250.00', price_before_tax: '1250.00', margin: '1015.46' });
    await saveTax({ mode: 'EXCLUSIVE', rate: '16', digital_rate: '5', label: 'GST' });
    expect(await shown()).toEqual(plain);
    // 1,250 / 1.16 = 1,077.59; 234.54 of it = 21.8 %.
    await saveTax({ mode: 'INCLUSIVE', rate: '16', digital_rate: '5', label: 'GST' });
    expect(await shown()).toEqual({ ...plain, price_before_tax: '1077.59', food_cost_pct: '21.8', margin: '843.05' });
    const [head, ...lines] = (await h.ok('Owner', 'GET', `${REPORT}/export.csv?department_id=${dept}&search=P65`)).body.trim().split('\r\n').map(x => x.split(','));
    expect(lines[0]![head!.indexOf('price_before_tax')]).toBe('1077.59');
    await saveTax(null);
  });

  it('the recipe screen shows the rates of the report, not the last purchase (PKQ-313)', async () => {
    const shown = (await get('Owner', `/api/inventory/recipes/${pizza.Medium}`)).active.lines;
    expect(shown.find((l: Json) => l.item_id === mozz.id).cost).toMatchObject({ rate_per_base: '1500.00', rate_source: 'AVERAGE', line_cost: '180.00' });
    expect(shown.find((l: Json) => l.item_id === dough.id).cost).toMatchObject({ rate_per_base: '42.00', rate_source: 'DEFAULT' });
    expect(shown.find((l: Json) => l.item_id === topping.id).cost).toMatchObject({ rate: '125.375000', rate_source: 'BATCH_RECIPE', line_cost: '12.54' });
  });

  it('a batch without a figure: the typed rate, marked, also nested; without one no rate (PKQ-212)', async () => {
    const answer = await report(`department_id=${dept}&with_ingredients=true&search=Made65`);
    expect(rowOf(answer, made.Fallback)).toMatchObject({ recipe_cost: '60.00', last_cost: '60.00' });
    expect(rowOf(answer, made.Fallback).ingredients[0]).toMatchObject({ is_batch: true, rate: '60.000000', rate_source: 'DEFAULT', last_is_fallback: true });
    expect(rowOf(answer, made.Outer)).toMatchObject({ recipe_cost: '30.00' });
    // With an average as well, the average comes first (65, not the typed 60), here and nested.
    await raw('INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id) VALUES ($1, $2, 65, $3)', [fallback.id, BRANCH, randomUUID()]);
    const averaged = await report(`department_id=${dept}&with_ingredients=true&search=Made65`);
    await raw('DELETE FROM item_cost WHERE item_id = $1', [fallback.id]);
    expect(rowOf(averaged, made.Fallback).ingredients[0]).toMatchObject({ rate: '65.000000', rate_source: 'AVERAGE', last_rate: '65.000000', last_is_fallback: true });
    expect(rowOf(averaged, made.Outer).recipe_cost).toBe('32.50');
    expect(rowOf(answer, made.Outer).ingredients[0]).toMatchObject({ rate: '30.000000', rate_source: 'BATCH_RECIPE' });
    expect(rowOf(answer, made.Unpriced)).toMatchObject({ state: 'NO_RATE', recipe_cost: null, food_cost_pct: null, margin: null, last_cost: null, lines_without_rate: 1 });
    expect(rowOf(answer, made.Unpriced).ingredients[0]).toMatchObject({ rate: null, rate_source: null, line_cost: null, last_rate: null, last_line_cost: null, last_is_fallback: false });
  });

  it('no recipe, no stock, one line without a rate, cost above the price', async () => {
    const answer = await report(`department_id=${dept}`);
    expect(rowOf(answer, bare.Regular)).toMatchObject({ state: 'NO_RECIPE', recipe_cost: null, last_cost: null, margin: null });
    expect(rowOf(answer, water.Regular)).toMatchObject({ recipe_cost: '0.00', food_cost_pct: '0.0', margin: '80.00' });
    expect(rowOf(answer, odd.Regular)).toMatchObject({ state: 'NO_RATE', recipe_cost: null, lines_without_rate: 1 });
    expect(rowOf(answer, dear.Regular)).toMatchObject({ food_cost_pct: '150.0', margin: '-50.00' });
    expect('ingredients' in rowOf(answer, dear.Regular)).toBe(false);
  });

  it('a waiting recipe change does not count', async () => {
    const saved = await recipe(pizza.Medium, [line(flat, '1')], 'Manager');
    expect(saved.outcome).toBe('PENDING');
    expect(rowOf(await report(`department_id=${dept}`), pizza.Medium).recipe_cost).toBe('234.54');
  });

  it('prices per type: normal, group price, group price 0, group switched off; the delivery box only where it is used', async () => {
    const group = await post('Owner', '/api/pos/menu/price-groups', { name: uniq('App'), order_types: ['DELIVERY'] });
    const zero = await post('Owner', '/api/pos/menu/price-groups', { name: uniq('Free'), order_types: ['TAKEAWAY'] });
    await h.ok('Owner', 'PUT', '/api/pos/menu/price-groups/prices', { changes: [
      { group_id: group.id, size_id: pizza.Medium, price: '1350', expected_price: null }, { group_id: zero.id, size_id: pizza.Medium, price: '0', expected_price: null }] });
    const at = async (type: string) => rowOf(await report(`department_id=${dept}&price_type=${type}`), pizza.Medium);
    expect(await at('DINE_IN')).toMatchObject({ price: '1250.00', recipe_cost: '234.54' });
    expect(await at('DELIVERY')).toMatchObject({ price: '1350.00', recipe_cost: '266.54', food_cost_pct: '19.7', margin: '1083.46' });
    expect(await at('TAKEAWAY')).toMatchObject({ price: '0.00', recipe_cost: '266.54', food_cost_pct: null, margin: '-266.54', state: 'NO_PRICE' });
    await h.ok('Owner', 'PATCH', `/api/pos/menu/price-groups/${group.id}`, { active: false }, 200);
    await h.ok('Owner', 'PATCH', `/api/pos/menu/price-groups/${zero.id}`, { active: false }, 200);
    expect(await at('DELIVERY')).toMatchObject({ price: '1250.00', recipe_cost: '266.54' });
    expect(await at('TAKEAWAY')).toMatchObject({ price: '1250.00' });
  });

  it('target: equal as shown is not above; the cards follow the filters but not "show"', async () => {
    await setTo(dept, '30');
    const all = await report(`department_id=${dept}`);
    expect([edge.Equal, edge.Hair, edge.Over].map(size => [rowOf(all, size).food_cost_pct, rowOf(all, size).state])).toEqual([['30.0', 'OK'], ['30.0', 'OK'], ['30.1', 'ABOVE']]);
    // Rows: pizza 18.8, edge 30.0 30.0 30.1, water 0.0, dear 150.0, made 30.0 15.0; above: Over, dear; no recipe: bare; no rate: odd, Unpriced.
    const pcts = all.rows.filter((r: Json) => r.food_cost_pct !== null).map((r: Json) => Number(r.food_cost_pct));
    expect(pcts.sort((a: number, b: number) => a - b)).toEqual([0, 15, 18.8, 30, 30, 30, 30.1, 150]);
    expect(all.summary).toEqual({ items: 11, average_pct: '38.0', averaged: 8, above: 2, no_recipe: 1, no_rate: 2 }); // 303.9 ÷ 8 = 37.99
    const above = await report(`department_id=${dept}&show=ABOVE`);
    expect(above.rows.map((r: Json) => r.menu_item_size_id).sort()).toEqual([edge.Over, dear.Regular].sort());
    expect(above.summary).toEqual(all.summary);
    const missing = await report(`department_id=${dept}&show=NO_RECIPE`);
    expect([missing.rows.map((r: Json) => r.menu_item_size_id), missing.summary]).toEqual([[bare.Regular], all.summary]);
    // Order inside a department: item name, then size order.
    expect(all.rows.map((r: Json) => r.size_name).slice(0, 6)).toEqual(['Regular', 'Regular', 'Regular', 'Equal', 'Hair', 'Over']);
  });

  it('only_size comes from the menu, not from the rows a filter leaves; a size switched off does not count', async () => {
    const other = await department('Sizes65');
    const [two, one] = [await food(uniq('Two65'), { Regular: '100', Large: '1000' }, { department_id: other }), await food(uniq('One65'), { Regular: '100' }, { department_id: other })];
    for (const size of [two.Regular, two.Large, one.Regular]) await recipe(size, [line(flat, '50')]);
    await setTo(other, '30');
    const flags = async (query: string) => Object.fromEntries((await report(`department_id=${other}${query}`)).rows.map((r: Json) => [r.menu_item_size_id, r.only_size]));
    expect(await flags('')).toEqual({ [two.Regular]: false, [two.Large]: false, [one.Regular]: true });
    // Large (5.0 %) is not above the target, so it is not sent; Regular still is not the only size.
    expect(await flags('&show=ABOVE')).toEqual({ [two.Regular]: false, [one.Regular]: true });
    await raw('UPDATE menu_item_size SET active = false WHERE id = $1', [two.Large]);
    expect(await flags('&show=ABOVE')).toEqual({ [two.Regular]: true, [one.Regular]: true });
  });

  it('category, search by name and code; searched text is literal; an unknown department 404, bad queries 400', async () => {
    expect((await report(`category_id=${cat2}`)).rows.map((r: Json) => r.menu_item_size_id)).toEqual([odd.Regular]);
    expect((await report('search=p65')).rows.map((r: Json) => r.menu_item_size_id)).toEqual([pizza.Medium]);
    expect((await report('search=water65')).rows.map((r: Json) => r.menu_item_size_id)).toEqual([water.Regular]);
    expect((await report('search=%25')).rows).toEqual([]);
    expect(await outcome('Owner', 'GET', `${REPORT}?department_id=${randomUUID()}`)).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
    for (const bad of ['price_type=MARKET_DELIVERY', 'show=X', 'department_id=1', 'with_ingredients=1', 'x=1']) {
      expect(await outcome('Owner', 'GET', `${REPORT}?${bad}`)).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('only what is on the menu: no deal, no add-on; item, size, category or department off; "not available today" stays', async () => {
    const all = await report('');
    const ids = new Set(all.rows.map((r: Json) => r.menu_item_size_id));
    expect([f.menu.pizza.medium, f.menu.pepsi.size, f.menu.deal.size, f.menu.cheese].map(id => ids.has(id))).toEqual([true, true, false, false]);
    const other = await department('Off65');
    const third = (await post('Owner', '/api/pos/menu/categories', { name: uniq('Off65') })).id;
    const a = await food(uniq('OffA'), { S: '1', L: '2' });
    const b = await food(uniq('OffB'), { Regular: '1' }, { category_id: third });
    const c = await food(uniq('OffC'), { Regular: '1' }, { department_id: other });
    const shown = async () => { const now = new Set((await report('search=Off')).rows.map((r: Json) => r.menu_item_size_id)); return [a.S, a.L, b.Regular, c.Regular].map(id => now.has(id)); };
    expect(await shown()).toEqual([true, true, true, true]);
    await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${c.id}/availability`, { available: false }, 200);
    expect(await shown()).toEqual([true, true, true, true]);
    // Switched off as the schema owner: which menu screen switches it is not the point here.
    await raw('UPDATE menu_item_size SET active = false WHERE id = $1', [a.L]);
    expect(await shown()).toEqual([true, false, true, true]);
    await raw('UPDATE menu_category SET active = false WHERE id = $1', [third]);
    await raw('UPDATE pos_department SET active = false WHERE id = $1', [other]);
    expect(await shown()).toEqual([true, false, false, false]);
    await raw('UPDATE menu_item SET active = false WHERE id = $1', [a.id]);
    expect(await shown()).toEqual([false, false, false, false]);
    // A department switched off: not among the targets, and its target cannot be changed.
    expect((await get('Owner', TARGETS)).rows.some((r: Json) => r.department_id === other)).toBe(false);
    const refused = await put([{ department_id: other, target_pct: '20', expected_pct: null }]);
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'DEPARTMENT_INACTIVE']);
  });
});

describe('CSV', () => {
  const parse = (body: string) => body.replace(/^\uFEFF/, '').trimEnd().split('\r\n').map(row => row.split(','));

  it('the same figures as the JSON answer, ingredients under their item; a formula is text', async () => {
    const query = `department_id=${dept}&with_ingredients=true`;
    const json = await report(query);
    const response = await h.ok('Owner', 'GET', `${REPORT}/export.csv?${query}`);
    expect(response.headers['content-disposition']).toContain('food-cost.csv');
    const [head, ...lines] = parse(response.body);
    const asObject = (cells: string[]) => Object.fromEntries(head!.map((name, index) => [name, cells[index]]));
    const expected = json.rows.flatMap((row: Json) => [
      { ingredient: '', price: row.price, recipe_cost: row.recipe_cost ?? '', food_cost_pct: row.food_cost_pct ?? '', target_pct: row.target_pct ?? '', margin: row.margin ?? '',
        state: row.state, lines_without_rate: String(row.lines_without_rate), last_cost: row.last_cost ?? '', size: row.size_name },
      ...row.ingredients.map((i: Json) => ({ ingredient: i.item_name, quantity: i.quantity, rate: i.rate ?? '', rate_source: i.rate_source ?? '', recipe_cost: i.line_cost ?? '',
        last_rate: i.last_rate ?? '', last_cost: i.last_line_cost ?? '', last_is_fallback: i.last_is_fallback ? 'yes' : 'no', price: '', state: '' })),
    ]);
    expect(lines.length).toBe(expected.length);
    lines.forEach((cells, index) => expect(asObject(cells)).toMatchObject(expected[index]));
    expect(lines.filter(cells => cells[1] === "'=1+1").length).toBe(3);
    expect(lines.some(cells => cells.some(cell => cell.startsWith('=')))).toBe(false);
  });

  it('without purchase.view no newest-purchase column; ingredients need recipe.view', async () => {
    const [head] = parse((await h.ok('CostRecipe', 'GET', `${REPORT}/export.csv?with_ingredients=true`)).body);
    expect(head!.filter(name => name.startsWith('last'))).toEqual([]);
    expect(await outcome('CostPurchase', 'GET', `${REPORT}/export.csv?with_ingredients=true`)).toEqual([403, 'FORBIDDEN']);
  });
});

describe('who may do what (contract 4)', () => {
  const change = (value: string) => [{ department_id: dept, target_pct: value, expected_pct: '30.0' }];
  const every = async (who: string) => [
    await outcome(who, 'GET', REPORT), await outcome(who, 'GET', `${REPORT}/export.csv`), await outcome(who, 'GET', TARGETS), await outcome(who, 'PUT', TARGETS, { changes: change('31') }),
  ];
  const DENIED = Array(4).fill([403, 'FORBIDDEN']);

  it('absent keys (not null) without purchase.view / recipe.view', async () => {
    const plain = await report(`department_id=${dept}`, 'KeeperCost');
    expect(plain.rows.some((r: Json) => 'last_cost' in r || 'ingredients' in r)).toBe(false);
    const withLines = await report(`department_id=${dept}&with_ingredients=true`, 'CostRecipe');
    const ingredient = rowOf(withLines, pizza.Medium).ingredients[0];
    expect(['last_rate', 'last_line_cost', 'last_is_fallback'].some(name => name in ingredient) || 'last_cost' in rowOf(withLines, pizza.Medium)).toBe(false);
    expect(await outcome('KeeperCost', 'GET', `${REPORT}?with_ingredients=true`)).toEqual([403, 'FORBIDDEN']);
    expect(rowOf(await report(`department_id=${dept}`, 'CostPurchase'), pizza.Medium).last_cost).toBe('240.88');
  });

  it('nobody without item.cost.view; never a kitchen login or a department screen, also with it ticked', async () => {
    for (const who of ['NoCost', 'Keeper', 'Cook']) expect([who, await every(who)]).toEqual([who, DENIED]);
    // A department screen never reaches the route: the station guard answers first.
    expect(await every('Screen')).toEqual(Array(4).fill([403, 'STATION_NOT_ALLOWED']));
  });

  it('a Store Keeper with item.cost.view sees the targets and cannot change them; the role is refused before the body is read', async () => {
    expect((await get('KeeperCost', TARGETS)).can_edit).toBe(false);
    expect(await outcome('KeeperCost', 'PUT', TARGETS, { changes: change('31') })).toEqual([403, 'FORBIDDEN']);
    expect(await outcome('KeeperCost', 'PUT', TARGETS, { nonsense: true })).toEqual([403, 'FORBIDDEN']);
  });

  it('custom roles (7.1) go by their base: a Manager base with the code changes; without it nothing; another base only sees', async () => {
    const give = async (name: string, base: string, permissions: string[], extra: Json = {}) => {
      const label = uniq(name);
      const list = (await post('Owner', '/api/permissions/roles', { name: label, base_role: base, permissions })).role_list as Json[];
      await h.addUser(name, base, extra);
      await h.ok('Owner', 'PATCH', `/api/users/${h.users[name]!.id}`, { custom_role_id: list.find(r => r.name === label)!.key }, 200);
    };
    await give('CustomManager', 'MANAGER', ['item.cost.view', 'item.view']);
    await give('CustomBlind', 'MANAGER', ['item.view']);
    await give('CustomKeeper', 'STORE_KEEPER', ['item.cost.view', 'item.view']);
    await give('CustomAccounts', 'ACCOUNTANT', ['item.cost.view', 'item.view']);
    expect((await get('CustomManager', TARGETS)).can_edit).toBe(true);
    expect((await put(change('31'), 'CustomManager')).statusCode).toBe(200);
    expect((await history(dept)).at(-1)).toEqual({ pct: '31.0', role: 'MANAGER', actor: h.users.CustomManager!.id });
    await setTo(dept, '30');
    expect(await every('CustomBlind')).toEqual(DENIED);
    for (const who of ['CustomKeeper', 'CustomAccounts']) {
      expect((await get(who, TARGETS)).can_edit).toBe(false);
      expect(await outcome(who, 'PUT', TARGETS, { changes: change('32') })).toEqual([403, 'FORBIDDEN']);
    }
  });

  it('the other branch: its own empty report and targets; a department of ours is 404 everywhere', async () => {
    expect(await get('Elsewhere', REPORT)).toMatchObject({ rows: [], summary: { items: 0, average_pct: null } });
    expect((await get('Elsewhere', TARGETS)).rows).toEqual([]);
    expect(await outcome('Elsewhere', 'GET', `${REPORT}?department_id=${dept}`)).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
    expect(await outcome('Elsewhere', 'PUT', TARGETS, { changes: change('31') })).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
    const theirs = await department('Two65', 'Elsewhere');
    expect((await get('Elsewhere', TARGETS)).rows.map((r: Json) => r.department_id)).toEqual([theirs]);
    expect((await get('Owner', TARGETS)).rows.some((r: Json) => r.department_id === theirs)).toBe(false);
    // All or nothing: ours beside theirs saves neither.
    const mixed = await put([{ department_id: dept, target_pct: '33', expected_pct: '30.0' }, { department_id: theirs, target_pct: '33', expected_pct: null }]);
    expect([mixed.statusCode, mixed.json()]).toEqual([404, expect.objectContaining({ error: 'POS_DEPARTMENT_NOT_FOUND', ids: [theirs] })]);
    expect((await history(dept)).at(-1)!.pct).toBe('30.0');
  });
});

describe('targets', () => {
  it('list: departments in their order with the sizes on the menu; set, change, empty, repeat; every change is a row', async () => {
    const id = await department('T65');
    const list = await get('Manager', TARGETS);
    expect(list.can_edit).toBe(true);
    expect(list.rows.find((r: Json) => r.department_id === id)).toMatchObject({ target_pct: null, items: 0 });
    expect(list.rows.find((r: Json) => r.department_id === dept)).toMatchObject({ target_pct: '30.0', items: 11 });
    const first = await put([{ department_id: id, target_pct: '30.5', expected_pct: null }], 'Manager');
    expect(first.json().rows.find((r: Json) => r.department_id === id).target_pct).toBe('30.5');
    // A repeated save (the answer was lost) is safe: nothing written, no error, though its expected value is old now.
    expect((await put([{ department_id: id, target_pct: '30.5', expected_pct: null }], 'Manager')).statusCode).toBe(200);
    expect((await put([{ department_id: id.toUpperCase(), target_pct: '100', expected_pct: '30.5' }])).statusCode).toBe(200);
    expect((await put([{ department_id: id, target_pct: null, expected_pct: '100' }])).statusCode).toBe(200);
    expect((await put([{ department_id: id, target_pct: null, expected_pct: null }])).statusCode).toBe(200);
    expect((await history(id)).map(r => [r.pct, r.role])).toEqual([['30.5', 'MANAGER'], ['100.0', 'OWNER'], [null, 'OWNER']]);
  });

  it('a stale expected value: 409 with what is stored, nothing of the save is kept; bad values 400', async () => {
    const [a, b] = [await department('A65'), await department('B65')];
    await setTo(a, '20');
    const stale = await put([{ department_id: a, target_pct: '25', expected_pct: '21' }, { department_id: b, target_pct: '25', expected_pct: null }]);
    expect([stale.statusCode, stale.json()]).toEqual([409, expect.objectContaining({ error: 'FOOD_COST_TARGET_CHANGED', departments: [{ department_id: a, current_pct: '20.0' }] })]);
    expect([(await history(a)).length, (await history(b)).length]).toEqual([1, 0]);
    for (const target_pct of ['0', '100.1', '30.55', 'x', 30]) {
      expect(await outcome('Owner', 'PUT', TARGETS, { changes: [{ department_id: b, target_pct, expected_pct: null }] })).toEqual([400, 'VALIDATION_ERROR']);
    }
    const twice = { department_id: b, target_pct: '5', expected_pct: null };
    expect(await outcome('Owner', 'PUT', TARGETS, { changes: [twice, twice] })).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('two saves at the same moment: one wins, the other is told; crossed departments do not deadlock', async () => {
    const [a, b] = [await department('X65'), await department('Y65')];
    // Hold the department's lock so both saves really wait on it together.
    const holder = await h.admin.connect();
    await holder.query('BEGIN');
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('food_cost_target:' || $1::text, 0))", [a]);
    const saves = [
      put([{ department_id: a, target_pct: '20', expected_pct: null }, { department_id: b, target_pct: '20', expected_pct: null }], 'Owner'),
      put([{ department_id: b, target_pct: '25', expected_pct: null }, { department_id: a, target_pct: '25', expected_pct: null }], 'Manager'),
    ];
    const started = Date.now();
    const waiting = () => h.count(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event = 'advisory' AND query LIKE '%food_cost_target%'`);
    while (await waiting() < 2) {
      if (Date.now() - started > 10_000) throw new Error('the two saves never waited together');
      await sleep(20);
    }
    await holder.query('COMMIT');
    holder.release();
    const answers = await Promise.all(saves);
    expect(answers.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const won = answers.findIndex(r => r.statusCode === 200) === 0 ? '20.0' : '25.0';
    expect(answers.find(r => r.statusCode === 409)!.json().departments).toEqual([a, b].sort().map(department_id => ({ department_id, current_pct: won })));
    expect([await history(a), await history(b)].map(rows => rows.map(r => r.pct))).toEqual([[won], [won]]);
  });
});

describe('the database (contract 3)', () => {
  const insert = (pool: typeof h.admin, actor: string, department_id: string, pct: string | null, branch = BRANCH) =>
    pool.query('INSERT INTO food_cost_target (branch_id, department_id, target_pct, actor_id) VALUES ($1, $2, $3, $4)', [branch, department_id, pct, actor]);

  it('history cannot be changed; the trigger stamps the role and refuses others; constraints; grants only what is needed', async () => {
    const id = await department('Db65');
    const [owner, keeper, there] = [h.users.Owner!.id, h.users.KeeperCost!.id, h.users.Elsewhere!.id];
    await insert(h.runtime, owner, id, '40');
    await expect(insert(h.runtime, keeper, id, '41')).rejects.toThrow(/FOOD_COST_TARGET_OWNER_MANAGER_ONLY/);
    await expect(insert(h.runtime, owner, id, '40.0')).rejects.toThrow(/FOOD_COST_TARGET_UNCHANGED/);
    await expect(insert(h.runtime, there, id, '41')).rejects.toThrow(/ACTOR_INVALID/);
    await expect(insert(h.runtime, there, id, '41', 'branch-two')).rejects.toThrow(/food_cost_target_department/);
    for (const pct of ['0', '100.1']) await expect(insert(h.runtime, owner, id, pct)).rejects.toThrow(/food_cost_target_range/);
    for (const sql of ['UPDATE food_cost_target SET target_pct = 1', 'DELETE FROM food_cost_target', 'TRUNCATE food_cost_target']) {
      await expect(h.runtime.query(sql)).rejects.toThrow(/permission denied/);
      await expect(h.admin.query(sql)).rejects.toThrow(/immutable/);
    }
    await expect(h.runtime.query(`INSERT INTO food_cost_target (branch_id, department_id, target_pct, actor_id, actor_role) VALUES ($1, $2, 9, $3, 'OWNER')`,
      [BRANCH, id, owner])).rejects.toThrow(/permission denied/);
    const grants = (await h.admin.query(`SELECT table_name AS t, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p FROM information_schema.role_table_grants
      WHERE grantee = $1 AND table_name IN ('food_cost_target', 'pos_menu_price_read', 'pos_department_read') GROUP BY 1 ORDER BY 1`, [h.role])).rows;
    expect(grants).toEqual(['food_cost_target', 'pos_department_read', 'pos_menu_price_read'].map(t => ({ t, p: 'SELECT' })));
  });

  it('Down is refused while a target exists and changes nothing', async () => {
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, MIGRATION);
    const before = await h.count('SELECT count(*)::int AS n FROM food_cost_target');
    expect(before).toBeGreaterThan(0);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 6.5 refused/);
    expect(await h.count('SELECT count(*)::int AS n FROM food_cost_target')).toBe(before);
    expect(await h.count('SELECT count(*)::int AS n FROM pos_department_read')).toBeGreaterThan(0);
  }, 60_000);

  it('Down without a target, Up again, a repeated Up: the same schema', async () => {
    const schema = `mahir65up_${randomUUID().replaceAll('-', '')}`;
    const definition = async () => (await h.admin.query(`
      SELECT 'c ' || c.relname || ' ' || c.relkind::text || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull AS line
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'v')
      UNION ALL SELECT 'f ' || proname FROM pg_proc WHERE pronamespace = $1::regnamespace
      UNION ALL SELECT 'k ' || conname || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
      UNION ALL SELECT 't ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
      ORDER BY 1`, [schema])).rows.map(r => r.line as string);
    const url = process.env.TEST_DATABASE_URL!;
    await h.admin.query(`CREATE SCHEMA ${schema}`);
    try {
      await runAuthoritativeMigrate(url, schema);
      await runAuthoritativeMigrateDownTo(url, schema, MIGRATION);
      const with65 = await definition();
      await runAuthoritativeMigrateDown(url, schema);
      const without = await definition();
      expect(without.some(l => /food_cost_target|pos_menu_price_read|pos_department_read/.test(l))).toBe(false);
      await runAuthoritativeMigrate(url, schema);
      expect((await runAuthoritativeMigrate(url, schema)).stdout).toContain('No migrations to run!');
      await runAuthoritativeMigrateDownTo(url, schema, MIGRATION); // later slices add objects of their own
      expect(await definition()).toEqual(with65);
      expect(with65.filter(l => !without.includes(l)).every(l => /food_cost_target|pos_menu_price_read|pos_department_read/.test(l))).toBe(true);
    } finally {
      await h.admin.query(`DROP SCHEMA ${schema} CASCADE`);
    }
  }, 120_000);
});
