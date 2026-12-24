import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key as recipeKey, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { countErrorReasons } from './helpers/count-reasons.js';

/**
 * Mahir slice 6.4 (docs/engineering/mahir-6.4-ingredient-usage-contract.md 7), on real PostgreSQL as the runtime role through
 * the real login, the real POS Ready / take-back and the real routes: Ingredient usage (columns, dish rows, cards, Rs, scope)
 * and Recipe mein kahan. Past days are made by moving stored times as the schema owner (disposable test schema only).
 */
const h = createHarness('mahir64');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const USAGE = '/api/inventory/reports/ingredient-usage';
const WHERE = '/api/inventory/reports/ingredient-where-used';
const TAKEAWAY_LIKE = ['CAR_SERVICE', 'DELIVERY', 'MARKET_DELIVERY', 'TAKEAWAY'];
let today = '';
let ch: Json; // cheese, kg, default price
let dg: Json; // dough, pcs, default price
let bx: Json; // box, pcs, no price
let calzone = '';
let sauce: Json; // WIP item with a batch recipe using cheese

const key = () => `k-${randomUUID()}`;
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status)).json();
const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number, time: string) => `${day(offset)}T${time}+05:00`;
const ITEM = (size: string, quantity: number, total: string, extra: Json = {}) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total, ...extra });
async function send(type: 'TAKEAWAY' | 'DINE_IN', lines: unknown[], total: string): Promise<Json> {
  const response = await h.call('Cashier', 'POST', '/api/pos/orders', {
    pos_counter_id: f.menu.counter, order_type: type, ...(type === 'DINE_IN' ? { pos_table_id: f.menu.table } : {}), menu_version: '1',
    expected_total: total, lines,
  }, { 'idempotency-key': key() });
  if (response.statusCode !== 201) throw new Error(`send: ${response.statusCode} ${response.body}`);
  return response.json();
}
const ticketOf = (order: Json, dept: string) => order.tickets.find((t: Json) => t.department_id === dept)!.id as string;
const ready = (ticket: string) => h.ok('Owner', 'POST', `/api/kds/tickets/${ticket}/ready`, {}, 200);
const recall = (ticket: string) => h.ok('Owner', 'POST', `/api/kds/tickets/${ticket}/recall`, {}, 200);
const line = (item_id: string, quantity: string, order_types?: string[]) => ({ item_id, pack_variant_id: null, quantity, ...(order_types ? { order_types } : {}) });
async function saveRecipe(target: string, lines: Json[]) {
  const current = (await get('Owner', `/api/inventory/recipes/${target}`)).active?.id ?? null;
  const response = await h.call('Owner', 'PUT', `/api/inventory/recipes/${target}`,
    { base_version_id: current, lines, ...(current ? { change_note: 'More cheese on the large one' } : {}) }, recipeKey());
  if (response.statusCode !== 200) throw new Error(`recipe: ${response.statusCode} ${response.body}`);
}
async function stockItem(name: string, unit: string, price?: string) {
  return post('Owner', '/api/inventory/items', { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: unit, brand: 'House',
    ...(price ? { default_price: price } : {}) });
}
const transfer = async (from: string, to: string, itemId: string, quantity: string) => {
  const sent = await post('Owner', '/api/inventory/transfers', { from_location_id: from, to_location_id: to, confirmNegative: true, lines: [{ item_id: itemId, quantity }] });
  await post('Owner', `/api/inventory/transfers/${sent.id}/receive`, { confirmNegative: true, lines: [{ line_id: sent.lines[0].id, received_quantity: quantity }] }, 200);
};
/** Runs one statement with the history triggers off (disposable test schema). */
async function raw(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(sql, params);
    await client.query('COMMIT');
  } finally { client.release(); }
}
const ledger = (itemId: string, location: string, type: string, delta: string) =>
  raw('INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason) VALUES ($1, $2, $3, $4, $5, $6)',
    [randomUUID(), itemId, location, type, delta, type === 'ADJUSTMENT' ? 'Ginti' : null]);
const usage = (query: string, who = 'Owner'): Promise<Json> => get(who, `${USAGE}?date_from=${today}&date_to=${today}&${query}`);
const rowOf = (report: Json, item: Json) => report.rows.find((r: Json) => r.item_id === item.id);
const dishes = (row: Json) => row.dishes.map((d: Json) => [d.target_kind, d.item_name === null ? null : `${d.item_name} · ${d.size_name}`.replace(/ [0-9a-f]{8}/g, ''),
  d.order_types, d.sold, Number(d.per_unit ?? NaN), Number(d.used)]);
const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 1e6) / 1e6;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('StockOnly', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('CostOnly', 'STORE_KEEPER', { overrides: [['item.cost.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('Cook', 'KITCHEN', { kitchen: f.pizzaLoc.id, overrides: [['stock.view', 'GRANT'], ['item.cost.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('Elsewhere', 'OWNER', { branch: 'branch-two' });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
  await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
  ch = await stockItem('Mozzarella', f.kg.name, '1480');
  dg = await stockItem('Dough', f.pcs.name, '42');
  bx = await stockItem('Box', f.pcs.name);
  // Large: dough, cheese, a box for all but Dine-in; Medium (also the deal's pizza): dough, cheese; add-on Extra cheese: cheese.
  await saveRecipe(f.menu.pizza.large, [line(dg.id, '1'), line(ch.id, '0.15'), line(bx.id, '1', TAKEAWAY_LIKE)]);
  await saveRecipe(f.menu.pizza.medium, [line(dg.id, '1'), line(ch.id, '0.1')]);
  await saveRecipe(f.menu.cheese, [line(ch.id, '0.05')]);
  const category = (await post('Owner', '/api/pos/menu/categories', { name: uniq('Cat64') })).id;
  calzone = (await post('Owner', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Calzone'), category_id: category, department_id: f.menu.pizzaDept,
    sizes: [{ name: 'Regular', price: '900' }] })).sizes[0].id;
  sauce = await post('Owner', '/api/inventory/items', { item_name: uniq('Cheese sauce'), primary_item_type: 'WIP_SEMI_FINISHED', base_uom: f.kg.name, brand: 'House' });
  const batch = await h.call('Owner', 'PUT', `/api/inventory/batch-recipes/${sauce.id}`,
    { base_version_id: null, output_quantity: '2', lines: [{ ...line(ch.id, '0.6'), waste_pct: '10' }] }, recipeKey());
  if (batch.statusCode !== 200) throw new Error(`batch recipe: ${batch.statusCode} ${batch.body}`);
  await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
  await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: f.menu.counter, opening_float: '0' }, 201);
}, 240_000);
afterAll(() => h.tearDown());

describe('Ingredient usage of the Pizza kitchen (U-2..U-7)', () => {
  let countDelta = 0;

  beforeAll(async () => {
    for (const item of [ch, dg, bx]) await post('Owner', '/api/inventory/stock/opening', { item_id: item.id, location_id: f.store.id, quantity: '100' });
    await transfer(f.store.id, f.pizzaLoc.id, ch.id, '10');
    await transfer(f.store.id, f.pizzaLoc.id, dg.id, '20');
    await transfer(f.store.id, f.pizzaLoc.id, bx.id, '20');
    // S0: a Large sold yesterday, taken back today (its take-back counts minus on its own day).
    const s0 = await send('TAKEAWAY', [ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    await ready(ticketOf(s0, f.menu.pizzaDept));
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE id IN (SELECT sm.movement_id FROM sale_movement sm JOIN sale_consumption c ON c.id = sm.consumption_id
      WHERE c.order_line_id = $1)`, [s0.lines[0].id, at(-1, '20:00:00')]);
    await raw('UPDATE sale_consumption SET created_at = $2 WHERE order_line_id = $1', [s0.lines[0].id, at(-1, '20:00:00')]);
    await recall(ticketOf(s0, f.menu.pizzaDept));
    // S1: Takeaway Large x2 with Extra cheese (size and add-on share the cheese); S2: Dine-in Large (no box).
    await ready(ticketOf(await send('TAKEAWAY', [ITEM(f.menu.pizza.large, 2, '3500.00', { addon_ids: [f.menu.cheese] })], '3500.00'), f.menu.pizzaDept));
    await ready(ticketOf(await send('DINE_IN', [ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00'), f.menu.pizzaDept));
    // S3: a deal; its pizza part is a Medium at Pizza, its drinks are at no location (NO_LOCATION).
    const deal = await send('TAKEAWAY', [{ kind: 'DEAL', item_id: f.menu.deal.id, quantity: 1, expected_line_total: '2000.00',
      parts: [{ part_id: f.menu.deal.pizzaPart, size_id: f.menu.pizza.medium, quantity: 1 }, { part_id: f.menu.deal.drinkPart, size_id: f.menu.pepsi.size, quantity: 1 },
        { part_id: f.menu.deal.drinkPart, size_id: f.menu.sevenUp.size, quantity: 1 }] }], '2000.00');
    await ready(ticketOf(deal, f.menu.pizzaDept));
    await ready(ticketOf(deal, f.menu.drinksDept));
    // S4: Calzone x3 without recipe; S5: Calzone x2 taken back.
    await ready(ticketOf(await send('TAKEAWAY', [ITEM(calzone, 3, '2700.00')], '2700.00'), f.menu.pizzaDept));
    const s5 = await send('TAKEAWAY', [ITEM(calzone, 2, '1800.00')], '1800.00');
    await ready(ticketOf(s5, f.menu.pizzaDept));
    await recall(ticketOf(s5, f.menu.pizzaDept));
    // The Large recipe changes (0.2 kg cheese); S6: one more Large.
    await saveRecipe(f.menu.pizza.large, [line(dg.id, '1'), line(ch.id, '0.2'), line(bx.id, '1', TAKEAWAY_LIKE)]);
    await sleep(50);
    await ready(ticketOf(await send('TAKEAWAY', [ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00'), f.menu.pizzaDept));
    // Cheese at Pizza: wasted 0.5, a batch made there used 1 and gave 0.25 back, 1 sent back to the store, 0.3 put in by hand, then a count of 5.
    await ledger(ch.id, f.pizzaLoc.id, 'WASTAGE', '-0.5');
    await ledger(ch.id, f.pizzaLoc.id, 'PRODUCTION_INPUT', '-1');
    await ledger(ch.id, f.pizzaLoc.id, 'PRODUCTION_INPUT_REVERSAL', '0.25');
    await transfer(f.pizzaLoc.id, f.store.id, ch.id, '1');
    await post('Owner', '/api/inventory/stock/adjustments', { item_id: ch.id, location_id: f.pizzaLoc.id, quantity_delta: '0.3', reason: 'Found' });
    const count = await post('Owner', '/api/inventory/counts', { location_id: f.pizzaLoc.id, item_ids: [ch.id] });
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: count.lines[0].id, counted_quantity: '5' }] }, 200);
    await post('Owner', `/api/inventory/counts/${count.id}/submit`, {}, 200);
    await post('Owner', `/api/inventory/counts/${count.id}/finalise`, { round: 1, ...(await countErrorReasons(h.admin, count.id)) }, 200);
    countDelta = Number((await h.admin.query(`SELECT m.quantity_delta::text AS d FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id
      JOIN stock_movement m ON m.id = r.adjustment_movement_id WHERE l.stock_count_id = $1`, [count.id])).rows[0].d);
    // Dough: 2 sent on to the Upper kitchen (cancels under "Sab kitchens").
    await transfer(f.pizzaLoc.id, f.upper.id, dg.id, '2');
  }, 240_000);

  it('each column from its ledger types; Bacha / kami = closing − opening, as the 6.2 report', async () => {
    const report = await usage(`location_id=${f.pizzaLoc.id}`);
    expect(report).toMatchObject({ date_from: today, date_to: today, location_id: f.pizzaLoc.id });
    const cheese = rowOf(report, ch);
    const n = (field: string) => Number(cheese[field]);
    expect([n('came_in'), n('used'), n('used_production'), n('wasted'), n('count_part')]).toEqual([9, 1.45, 0.75, 0.5, countDelta]);
    expect(n('count_diff')).toBeCloseTo(countDelta + 0.3, 6);
    expect(n('balance')).toBeCloseTo(n('came_in') - n('used') - n('wasted') + n('count_diff'), 6);
    expect(cheese.dishes).toBeUndefined();
    const stock = (await get('Owner', `/api/inventory/reports/stock-report?date_from=${today}&date_to=${today}&location_id=${f.pizzaLoc.id}&search=${encodeURIComponent(ch.item_code)}`)).rows[0];
    expect(n('balance')).toBeCloseTo(Number(stock.quantity.closing) - Number(stock.quantity.opening), 6);
    const dough = rowOf(report, dg);
    expect([dough.came_in, dough.used, dough.balance]).toEqual(['18.000000', '4.000000', '14.000000']);
    expect(rowOf(report, bx).used).toBe('2.000000');
  });

  it('dish rows: split, order-type limit, two recipe versions, take-back, deal part, batch row; they add up to the sales part', async () => {
    const report = await usage(`location_id=${f.pizzaLoc.id}&with_dishes=true`);
    const cheese = rowOf(report, ch);
    const pizzaName = (await get('Owner', `/api/inventory/recipes/${f.menu.pizza.large}`)).target.item_name as string;
    const pizza = (size: string) => `${pizzaName} · ${size}`.replace(/ [0-9a-f]{8}/g, '');
    const topping = `${(await get('Owner', `/api/inventory/recipes/${f.menu.cheese}`)).target.item_name} · Extra cheese`.replace(/ [0-9a-f]{8}/g, '');
    expect(dishes(cheese)).toEqual([
      ['SIZE', pizza('Large'), null, '2', 0.15, 0.3],
      ['SIZE', pizza('Large'), null, '1', 0.2, 0.2],
      ['SIZE', pizza('Medium'), null, '1', 0.1, 0.1],
      ['ADDON', topping, null, '2', 0.05, 0.1],
      ['PRODUCTION', null, null, null, NaN, 0.75],
    ].sort((a, b) => Number(a[0] === 'PRODUCTION') - Number(b[0] === 'PRODUCTION') || String(a[1]).toLowerCase().localeCompare(String(b[1]).toLowerCase()) || Number(a[4]) - Number(b[4])));
    const sales = cheese.dishes.filter((d: Json) => d.target_kind !== 'PRODUCTION').map((d: Json) => Number(d.used));
    expect(sum(sales)).toBe(Number(cheese.used) - Number(cheese.used_production));
    for (const dish of cheese.dishes) expect(dish.used_value).toBe((Math.round(Number(dish.used) * Number(cheese.unit_cost) * 100) / 100).toFixed(2));
    // The box only for the takeaway sales (S1 2, S6 1, the take-back of S0 −1); one row across both versions.
    expect(dishes(rowOf(report, bx))).toEqual([['SIZE', pizza('Large'), TAKEAWAY_LIKE, '2', 1, 2]]);
    expect(dishes(rowOf(report, dg)).map((d: unknown[]) => [d[1], d[3], d[5]])).toEqual([[pizza('Large'), '3', 3], [pizza('Medium'), '1', 1]]);
    // U-7: Calzone x3 (not the 2 taken back; not the deal drinks at no location).
    expect(report.no_recipe_dishes).toBe(3);
  });

  it('Rs per cell at the rate of the range end; cards over the rows with a rate; no-rate rows counted', async () => {
    const report = await usage(`location_id=${f.pizzaLoc.id}`);
    const priced = report.rows.filter((r: Json) => r.unit_cost !== null);
    for (const row of priced) {
      expect(row.used_value).toBe((Math.round(Number(row.used) * Number(row.unit_cost) * 100) / 100).toFixed(2));
      expect(row.balance_value).toBe((Math.round(Number(row.balance) * Number(row.unit_cost) * 100) / 100).toFixed(2));
    }
    expect(rowOf(report, ch)).toMatchObject({ unit_cost: expect.any(String), cost_source: expect.stringMatching(/AVERAGE|DEFAULT/) });
    expect(rowOf(report, bx)).toMatchObject({ unit_cost: null, cost_source: null, used_value: null, balance_value: null });
    expect(report.totals).toEqual({
      used_value: sum(priced.map((r: Json) => Number(r.used_value))).toFixed(2), balance_value: sum(priced.map((r: Json) => Number(r.balance_value))).toFixed(2),
      rows: report.rows.length, no_rate_rows: report.rows.length - priced.length,
    });
  });

  it('"Sab kitchens": transfers between kitchens cancel out; filters and "Sirf kami wale"', async () => {
    const all = await usage('');
    expect(all.location_id).toBeNull();
    expect(rowOf(all, dg).came_in).toBe('20.000000');
    expect(rowOf(all, ch).came_in).toBe('9.000000');
    expect((await usage(`search=${encodeURIComponent(dg.item_code)}`)).rows.map((r: Json) => r.item_id)).toEqual([dg.id]);
    const cat = await post('Owner', '/api/inventory/item-categories', { name: uniq('Cat') });
    expect((await usage(`category_id=${cat.id}`)).rows).toEqual([]);
    const short = await usage('only_short=true');
    expect(short.rows.every((r: Json) => Number(r.balance) < 0)).toBe(true);
    expect(short.rows.length).toBeLessThan(all.rows.length);
  });

  it('CSV holds the same rows and dish rows', async () => {
    const q = `date_from=${today}&date_to=${today}&location_id=${f.pizzaLoc.id}&with_dishes=true&search=${encodeURIComponent(ch.item_code)}`;
    const json = await get('Owner', `${USAGE}?${q}`);
    const csv = (await h.ok('Owner', 'GET', `${USAGE}/export.csv?${q}`)).body.replace(/^\uFEFF/, '').split('\r\n');
    expect(csv[0]).toBe('item_code,item_name,category,unit,dish,order_types,sold,per_unit,came_in,used,used_production,wasted,count_diff,count_part,balance,rate,rate_source,used_rs,balance_rs');
    const cheese = json.rows[0];
    expect(csv).toHaveLength(1 + 1 + cheese.dishes.length + 1);
    expect(csv[1]!.split(',').slice(8)).toEqual([cheese.came_in, cheese.used, cheese.used_production, cheese.wasted, cheese.count_diff, cheese.count_part,
      cheese.balance, cheese.unit_cost, cheese.cost_source, cheese.used_value, cheese.balance_value]);
    expect(csv.slice(2, -1).map(l => l.split(',')[9])).toEqual(cheese.dishes.map((d: Json) => d.used));
    expect(csv.at(-2)).toContain(',Batch banane mein,');
  });

  it('who: each permission missing → 403; Kitchen login sees its kitchen only; freezer, store, other kitchen, other branch → 404', async () => {
    const q = `?date_from=${today}&date_to=${today}`;
    for (const who of ['StockOnly', 'CostOnly']) for (const u of [USAGE, `${USAGE}/export.csv`]) expect((await h.call(who, 'GET', `${u}${q}`)).statusCode).toBe(403);
    for (const location of [f.freezer.id, f.store.id, randomUUID()]) {
      expect((await h.call('Owner', 'GET', `${USAGE}${q}&location_id=${location}`)).json().error).toBe('LOCATION_NOT_FOUND');
    }
    expect((await h.call('Cook', 'GET', `${USAGE}${q}&location_id=${f.upper.id}`)).statusCode).toBe(404);
    const cook = await get('Cook', `${USAGE}${q}&with_dishes=true`);
    expect(rowOf(cook, dg).came_in).toBe('18.000000');
    expect(cook.no_recipe_dishes).toBe(3);
    const elsewhere = await get('Elsewhere', `${USAGE}${q}`);
    expect([elsewhere.rows, elsewhere.no_recipe_dishes]).toEqual([[], 0]);
    expect((await h.call('Elsewhere', 'GET', `${USAGE}${q}&location_id=${f.pizzaLoc.id}`)).statusCode).toBe(404);
  });
});

describe('Ingredient usage: days, limits, strict queries (U-1, U-4)', () => {
  it('a calendar day in Karachi: 23:59:59 the day before is out, 00:00 is in', async () => {
    const oil = await stockItem('Oil', f.kg.name);
    await ledger(oil.id, f.lower.id, 'ADJUSTMENT', '2');
    await ledger(oil.id, f.lower.id, 'ADJUSTMENT', '3');
    const ids = (await h.admin.query('SELECT id FROM stock_movement WHERE item_id = $1 ORDER BY quantity_delta', [oil.id])).rows.map(r => r.id);
    await raw('UPDATE stock_movement SET created_at = $2 WHERE id = $1', [ids[0], at(-2, '23:59:59')]);
    await raw('UPDATE stock_movement SET created_at = $2 WHERE id = $1', [ids[1], at(-1, '00:00:00')]);
    const one = async (d: number) => (await get('Owner', `${USAGE}?date_from=${day(d)}&date_to=${day(d)}&location_id=${f.lower.id}&search=${oil.item_code}`)).rows
      .map((r: Json) => r.count_diff);
    expect(await one(-2)).toEqual(['2.000000']);
    expect(await one(-1)).toEqual(['3.000000']);
    expect(await one(0)).toEqual([]);
  });

  it('strict queries and range limits → 400; more than 5 000 rows → 400 STOCK_REPORT_TOO_LARGE', async () => {
    for (const q of [`date_from=${day(0)}&date_to=${day(1)}`, `date_from=${day(-1)}&date_to=${day(-2)}`, `date_from=${day(-400)}&date_to=${day(0)}`,
      `date_from=${day(0)}`, `date_from=${day(0)}&date_to=${day(0)}&x=1`, `date_from=${day(0)}&date_to=${day(0)}&with_dishes=1`,
      `date_from=${day(-31)}&date_to=${day(0)}&with_dishes=true`]) {
      expect([q, (await h.call('Owner', 'GET', `${USAGE}?${q}`)).statusCode]).toEqual([q, 400]);
    }
    expect((await h.call('Owner', 'GET', `${USAGE}?date_from=${day(-30)}&date_to=${day(0)}&with_dishes=true`)).statusCode).toBe(200);
    const seed = await stockItem('Bulk', f.kg.name);
    const word = `Bulk${randomUUID().slice(0, 8)}`;
    await raw(`INSERT INTO item_master (id, item_code, item_name, primary_item_type, base_uom_id, brand, branch_id)
      SELECT gen_random_uuid(), $2 || n, $2 || ' ' || n, primary_item_type, base_uom_id, brand, branch_id FROM item_master, generate_series(1, 5001) n WHERE id = $1`, [seed.id, word]);
    await raw(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta)
      SELECT gen_random_uuid(), im.id, $2, 'OPENING', 1 FROM item_master im WHERE im.item_name LIKE $1 || ' %'`, [word, f.biryaniLoc.id]);
    for (const url of [USAGE, `${USAGE}/export.csv`]) {
      const response = await h.call('Owner', 'GET', `${url}?date_from=${today}&date_to=${today}&search=${word}`);
      expect([response.statusCode, response.json().error]).toEqual([400, 'STOCK_REPORT_TOO_LARGE']);
    }
    expect((await get('Owner', `${USAGE}?date_from=${today}&date_to=${today}&search=${word}1000`)).rows).toHaveLength(1);
  });
});

describe('Recipe mein kahan (U-8, U-9)', () => {
  const where = (query: string, who = 'Owner') => get(who, `${WHERE}?item_id=${ch.id}&date_from=${today}&date_to=${today}${query}`);

  it('the recipes in force with the item: sizes, add-on, batch; quantity, order types, version; sold counts per stored version', async () => {
    const answer = await where('');
    expect(answer.item).toEqual({ id: ch.id, code: ch.item_code, name: ch.item_name, base_uom: f.kg.name });
    expect(answer.rows.map((r: Json) => [r.kind, r.size_name, r.per_unit, r.order_types, r.version_no, r.sold, r.output_quantity])).toEqual([
      ['SIZE', 'Medium', '0.1', null, 1, 1, null],
      ['SIZE', 'Large', '0.2', null, 2, 4, null],
      ['ADDON', 'Extra cheese', '0.05', null, 1, 2, null],
      ['BATCH', null, '0.66', null, 1, null, '2'],
    ]);
    expect(answer.rows[3]).toMatchObject({ item_name: sauce.item_name, output_uom: f.kg.name, active: true });
    const box = await get('Owner', `${WHERE}?item_id=${bx.id}&date_from=${today}&date_to=${today}`);
    expect(box.rows.map((r: Json) => [r.size_name, r.order_types])).toEqual([['Large', TAKEAWAY_LIKE]]);
    // Department: the Pizza department's sizes only (no add-on, no batch).
    expect((await where(`&department_id=${f.menu.pizzaDept}`)).rows.map((r: Json) => r.size_name)).toEqual(['Medium', 'Large']);
    expect((await where(`&department_id=${f.menu.drinksDept}`)).rows).toEqual([]);
    // CSV equals JSON.
    const csv = (await h.ok('Owner', 'GET', `${WHERE}/export.csv?item_id=${ch.id}&date_from=${today}&date_to=${today}`)).body.replace(/^\uFEFF/, '').split('\r\n');
    expect(csv[0]).toBe('kind,item_name,size_name,department,active,version_no,per_unit,unit,order_types,batch_output,sold');
    expect(csv.slice(1, -1).map(l => l.split(',').slice(-5))).toEqual(answer.rows.map((r: Json) =>
      [r.per_unit, f.kg.name, '', r.output_quantity === null ? '' : `${r.output_quantity} ${f.kg.name}`, r.sold === null ? '' : String(r.sold)]));
  });

  it('recipe.view only; sold counts within the caller\'s locations; another branch or unknown item → 404; strict query', async () => {
    expect((await h.call('StockOnly', 'GET', `${WHERE}?item_id=${ch.id}&date_from=${today}&date_to=${today}`)).statusCode).toBe(403);
    expect((await h.call('Cook', 'GET', `${WHERE}?item_id=${ch.id}&date_from=${today}&date_to=${today}`)).statusCode).toBe(403);
    expect((await where('', 'Manager')).rows).toHaveLength(4);
    // Head: a Kitchen user of the Lower kitchen with recipe.view: no sales there.
    expect((await where('', 'Head')).rows.map((r: Json) => r.sold)).toEqual([0, 0, 0, null]);
    for (const who of ['Elsewhere', 'Owner']) {
      const response = await h.call(who, 'GET', `${WHERE}?item_id=${who === 'Owner' ? randomUUID() : ch.id}&date_from=${today}&date_to=${today}`);
      expect([response.statusCode, response.json().error]).toEqual([404, 'ITEM_NOT_FOUND']);
    }
    for (const q of [`item_id=${ch.id}&date_from=${today}`, `item_id=${ch.id}&date_from=${today}&date_to=${today}&location_id=${f.pizzaLoc.id}`, `item_id=x&date_from=${today}&date_to=${today}`]) {
      expect([q, (await h.call('Owner', 'GET', `${WHERE}?${q}`)).statusCode]).toEqual([q, 400]);
    }
  });

  it('sold counts only the sales whose stored version has the item: an item added in v2 counts v2 sales only', async () => {
    const olive = await stockItem('Olive', f.kg.name);
    // Medium so far: the deal's pizza part (v1). One more Medium under v1, then v2 adds olives, then two Mediums under v2.
    await ready(ticketOf(await send('TAKEAWAY', [ITEM(f.menu.pizza.medium, 1, '1200.00')], '1200.00'), f.menu.pizzaDept));
    await saveRecipe(f.menu.pizza.medium, [line(dg.id, '1'), line(ch.id, '0.1'), line(olive.id, '0.02')]);
    await ready(ticketOf(await send('TAKEAWAY', [ITEM(f.menu.pizza.medium, 2, '2400.00')], '2400.00'), f.menu.pizzaDept));
    const olives = await get('Owner', `${WHERE}?item_id=${olive.id}&date_from=${today}&date_to=${today}`);
    expect(olives.rows.map((r: Json) => [r.size_name, r.version_no, r.per_unit, r.sold])).toEqual([['Medium', 2, '0.02', 2]]);
    // Cheese is in both versions: every Medium sale counts.
    expect((await where(`&department_id=${f.menu.pizzaDept}`)).rows.map((r: Json) => [r.size_name, r.version_no, r.sold])).toEqual([['Medium', 2, 4], ['Large', 2, 4]]);
  });
});
