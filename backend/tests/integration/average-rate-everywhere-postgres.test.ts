import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * PKQ-313 and PKQ-314 (docs/engineering/fix-average-cost-and-item-list-contract.md 8) through the real login and routes on real
 * PostgreSQL: one average rate for wastage, production, recipes and batch recipes, equal to the Food cost and Stock value reports;
 * stored amounts stay; the item list shows store, kitchen and goods on the way apart, and "No price" has one meaning.
 */
const h = createHarness('avgrate');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let supplier = '';
let packUom = '';
let today = '';

const get = async (url: string, who = 'Owner') => (await h.ok(who, 'GET', url)).json();
const post = async (url: string, body: unknown, who = 'Owner', status = 201, headers: Record<string, string> = {}) => (await h.ok(who, 'POST', url, body, status, headers)).json() as Json;
const item = (name: string, price?: string, type = 'RAW_MATERIAL', extra: Json = {}) => post('/api/inventory/items',
  { item_name: uniq(name), primary_item_type: type, base_uom: f.kg.name, brand: 'House', ...(price ? { default_price: price } : {}), ...extra });
const pack = async (itemId: string, factor = '10') => (await post('/api/inventory/pack-variants',
  { item_id: itemId, brand_id: f.brand.id, pack_uom_id: packUom, conversion_factor: factor })).id as string;
/** Receives one pack at `rate` into the store. */
const receive = (itemId: string, packId: string, rate: string) => post('/api/inventory/receipts', { supplier_id: supplier, location_id: f.store.id, receipt_date: today,
  lines: [{ item_id: itemId, brand_id: f.brand.id, pack_variant_id: packId, pack_quantity: '1', rate }] });
const opening = (itemId: string, locationId: string, quantity: string) => post('/api/inventory/stock/opening', { item_id: itemId, location_id: locationId, quantity });
const waste = (itemId: string, quantity: string, who = 'Owner', locationId = f.store.id, kind = 'RAW') =>
  post('/api/inventory/wastage', { kind, location_id: locationId, item_id: itemId, quantity, reason: 'SPOILED' }, who, 201, key());
const approve = (id: string) => post(`/api/inventory/wastage/${id}/decision`, { decision: 'APPROVE' }, 'Manager', 200, key());
const preview = (itemId: string, quantity: string, locationId = f.store.id, kind = 'RAW') =>
  get(`/api/inventory/wastage/preview?kind=${kind}&location_id=${locationId}&item_id=${itemId}&quantity=${quantity}`);
const line = (itemId: string, quantity: string, extra: Json = {}) => ({ item_id: itemId, pack_variant_id: null, quantity, ...extra });
async function save(url: string, body: Json): Promise<Json> {
  const base = (await get(url)).active?.id ?? null;
  const response = await h.call('Owner', 'PUT', url, { base_version_id: base, ...(base ? { change_note: 'Test' } : {}), ...body }, key());
  if (response.statusCode !== 200) throw new Error(`${url}: ${response.statusCode} ${response.body}`);
  return response.json();
}
const batch = (itemId: string, output_quantity: string, lines: Json[], extra_cost = '0') => save(`/api/inventory/batch-recipes/${itemId}`, { output_quantity, extra_cost, lines });
const levels = async (itemId: string, who = 'Owner') => (await get(`/api/inventory/items/${itemId}?levels=true`, who)).levels as Json;
const storedLines = async (table: string, column: string, id: string) => (await h.admin.query(
  `SELECT rate::text AS rate, rate_source, cost::text AS cost FROM ${table} WHERE ${column} = $1 ORDER BY line_no`, [id])).rows;
/** As the schema owner without triggers: a line as the program before PKQ-313 stored it. */
async function raw(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(sql, params);
    await client.query('COMMIT');
  } finally { client.release(); }
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  supplier = (await h.admin.query('SELECT id FROM supplier_master LIMIT 1')).rows[0].id;
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
  packUom = (await post('/api/inventory/uoms', { name: uniq('BAG'), unit_type: 'PACKAGING' })).id;
}, 180_000);
afterAll(() => h.tearDown());

describe('wastage (criteria 1 to 4, 6)', () => {
  it('1. tomato never bought, default price 130: 2 kg approved = Rs 260.00, source DEFAULT, stock down by 2', async () => {
    const tomato = await item('Tomato', '130');
    await opening(tomato.id, f.store.id, '5');
    const entry = await waste(tomato.id, '2', 'Keeper');
    expect(entry.status).toBe('PENDING');
    const done = await approve(entry.id);
    expect(done).toMatchObject({ status: 'APPROVED', value: '260.00', value_is_estimate: false, unpriced_lines: 0,
      lines: [{ rate: '130.00', rate_source: 'DEFAULT', cost: '260.00' }] });
    expect(await storedLines('wastage_line', 'wastage_id', entry.id)).toEqual([{ rate: '130.000000', rate_source: 'DEFAULT', cost: '260.00' }]);
    expect((await levels(tomato.id)).store_stock).toBe('3.000000');
    // A changed price does not touch the stored amount.
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${tomato.id}`, { default_price: '200' }, 200);
    expect((await get(`/api/inventory/wastage/${entry.id}`)).value).toBe('260.00');
  });

  it('2, 4. 10 @ 100 then 10 @ 150: the average 125 in preview, waiting entry and approval; a later receipt moves only what waits', async () => {
    const oil = await item('Oil', '999');
    const bag = await pack(oil.id);
    await receive(oil.id, bag, '1000');
    await receive(oil.id, bag, '1500');
    // The average comes before the default price (999), also in the item list and its value.
    expect(await levels(oil.id)).toMatchObject({ avg_cost: '125.000000', unit_cost: '125.000000', cost_source: 'AVERAGE', stock_value: '2500.00' });
    expect(await preview(oil.id, '1')).toMatchObject({ total: '125.00', lines: [{ rate: '125.00', cost: '125.00' }] });
    const [first, second] = [await waste(oil.id, '1', 'Keeper'), await waste(oil.id, '1', 'Keeper')];
    expect(await get(`/api/inventory/wastage/${first.id}`)).toMatchObject({ value: '125.00', value_is_estimate: true, lines: [{ rate_source: 'AVERAGE' }] });
    expect(await approve(first.id)).toMatchObject({ value: '125.00', lines: [{ rate: '125.00', rate_source: 'AVERAGE', cost: '125.00' }] });
    await receive(oil.id, bag, '3000'); // (19 × 125 + 3000) ÷ 29 = 185.344828
    expect((await levels(oil.id)).avg_cost).toBe('185.344828');
    expect((await get(`/api/inventory/wastage/${first.id}`)).value).toBe('125.00');
    expect((await get(`/api/inventory/wastage/${second.id}`)).value).toBe('185.34');
    const listed = await get('/api/inventory/wastage?limit=100') as Json[];
    expect([first, second].map(entry => listed.find(row => row.id === entry.id)!.value)).toEqual(['125.00', '185.34']);
  });

  it('3. neither average nor default price, also with a purchase record alone (Q-2): no rate, no total, never 0', async () => {
    const plain = await item('Plain');
    const bag = await pack(plain.id);
    await post('/api/inventory/purchases', { supplier_id: supplier, item_id: plain.id, brand_id: f.brand.id, pack_variant_id: bag, quantity: '1', rate: '500', purchase_date: today });
    expect(await preview(plain.id, '1')).toMatchObject({ total: null, unpriced_lines: 1, lines: [{ rate: null, cost: null }] });
    const entry = await waste(plain.id, '1');
    expect(entry).toMatchObject({ status: 'APPROVED', value: null, unpriced_lines: 1, lines: [{ rate: null, rate_source: null, cost: null }] });
    expect((await levels(plain.id))).toMatchObject({ unit_cost: null, last_rate: '50.000000' });
  });

  it('6. the preview of an item\'s whole stock shows the rupees of its Stock value (a rate with 6 decimals)', async () => {
    const ghee = await item('Ghee');
    await receive(ghee.id, await pack(ghee.id, '3'), '391');
    await opening(ghee.id, f.upper.id, '4.7');
    const shown = await levels(ghee.id);
    expect(shown).toMatchObject({ avg_cost: '130.333333', branch_stock: '7.700000', stock_value: '1003.57' });
    expect((await preview(ghee.id, '7.7')).total).toBe('1003.57');
    const report = await get(`/api/inventory/reports/stock-value?as_of=${today}&search=${encodeURIComponent(ghee.item_name)}`);
    expect(JSON.stringify(report)).toContain('"1003.57"');
  });

  it('a wastage line stored before PKQ-313 stays as it is', async () => {
    const old = await item('Old onion', '80');
    const entry = await waste(old.id, '2');
    await raw(`UPDATE wastage_line SET rate = 60, rate_source = 'PURCHASE', cost = 120 WHERE wastage_id = $1`, [entry.id]);
    await raw('UPDATE wastage_entry SET total_cost = 120 WHERE id = $1', [entry.id]);
    expect(await get(`/api/inventory/wastage/${entry.id}`)).toMatchObject({ value: '120.00', lines: [{ rate: '60.00', rate_source: 'PURCHASE', cost: '120.00' }] });
  });
});

describe('recipes, batch recipes and production equal the Food cost report (criterion 5)', () => {
  let dish: Json; let butter: Json; let salt: Json; let masala: Json; let gravy: Json; let paste: Json;
  const report = async (type = 'DINE_IN') => (await get(`/api/inventory/reports/food-cost?price_type=${type}&with_ingredients=true&search=${encodeURIComponent(dish.name)}`)).rows[0] as Json;

  beforeAll(async () => {
    butter = await item('Butter');
    await receive(butter.id, await pack(butter.id, '3'), '391'); // 130.333333
    salt = await item('Salt', '42.5');
    masala = await item('Masala', undefined, 'WIP_SEMI_FINISHED');
    gravy = await item('Gravy', '999', 'WIP_SEMI_FINISHED'); // its batch recipe comes before the typed price
    paste = await item('Paste', '60', 'WIP_SEMI_FINISHED'); // a batch recipe with an unpriced line: its own price
    const unknown = await item('Unknown');
    await batch(masala.id, '3', [line(butter.id, '0.7', { waste_pct: '7' }), line(salt.id, '0.333')], '11.11');
    await batch(gravy.id, '7', [line(masala.id, '1.3', { waste_pct: '2.5' }), line(salt.id, '1')], '5');
    await batch(paste.id, '1', [line(unknown.id, '1')]);
    const name = uniq('Karahi');
    const category = (await post('/api/pos/menu/categories', { name: uniq('Cat') })).id;
    const made = await post('/api/pos/menu/items', { kind: 'ITEM', name, category_id: category, department_id: f.menu.pizzaDept, sizes: [{ name: 'Regular', price: '900' }] });
    dish = { name, size: made.sizes[0].id };
    await save(`/api/inventory/recipes/${dish.size}`, { lines: [line(butter.id, '3'), line(salt.id, '0.015'), line(masala.id, '0.123456'),
      line(gravy.id, '0.777'), line(paste.id, '0.1'), line(f.cheese.id, '0.2', { order_types: ['DELIVERY'] })] });
  }, 120_000);

  it('average, default, batch, nested batch with waste and extra cost, batch without a usable recipe: line by line and in total', async () => {
    const active = (await get(`/api/inventory/recipes/${dish.size}`)).active as Json;
    const dineIn = await report();
    expect(dineIn.recipe_cost).not.toBeNull();
    const shown = new Map(active.lines.map((l: Json) => [l.item_id, l.cost]));
    for (const ingredient of dineIn.ingredients as Json[]) {
      expect(shown.get(ingredient.item_id)).toMatchObject({ rate: ingredient.rate, rate_source: ingredient.rate_source, line_cost: ingredient.line_cost });
    }
    expect((dineIn.ingredients as Json[]).map(i => i.rate_source)).toEqual(['AVERAGE', 'DEFAULT', 'BATCH_RECIPE', 'BATCH_RECIPE', 'DEFAULT']);
    expect(active.cost_total).toEqual({ known: dineIn.recipe_cost, lines_without_price: 1 }); // the cheese, for delivery only, has no rate
    // By hand: 3 × 130.333333 = 391.00; with the shown 130.33 it would be 390.99.
    expect(shown.get(butter.id)).toMatchObject({ rate: '130.333333', rate_per_base: '130.33', line_cost: '391.00' });
    // Every line with a rate: the total for the order type that takes the cheese too.
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${f.cheese.id}`, { default_price: '1450' }, 200);
    const now = (await get(`/api/inventory/recipes/${dish.size}`)).active;
    expect(now.cost_total).toEqual({ known: (await report('DELIVERY')).recipe_cost, lines_without_price: 0 });
    // The rates for the live cost of the editor are the saved ones.
    const ids = now.lines.map((l: Json) => l.item_id).join(',');
    const rates = await get(`/api/inventory/recipe-rates?item_ids=${ids}`) as Json[];
    for (const l of now.lines as Json[]) {
      expect(rates.find(r => r.item_id === l.item_id)).toEqual({ item_id: l.item_id, rate: l.cost.rate, rate_per_base: l.cost.rate_per_base, rate_source: l.cost.rate_source });
    }
  });

  it('wastage and production of these ingredients at the rate of the report, to the paisa', async () => {
    const byItem = new Map((await report()).ingredients.map((i: Json) => [i.item_id, i])) as Map<string, Json>;
    const [m, g] = [byItem.get(masala.id)!, byItem.get(gravy.id)!];
    expect((await preview(masala.id, m.quantity, f.upper.id, 'WIP')).total).toBe(m.line_cost);
    const wasted = await waste(gravy.id, g.quantity, 'Owner', f.upper.id, 'WIP');
    expect(await storedLines('wastage_line', 'wastage_id', wasted.id)).toEqual([{ rate: g.rate, rate_source: 'BATCH_RECIPE', cost: g.line_cost }]);

    const inputs = [butter, salt, masala, gravy, paste].map(i => ({ item_id: i.id as string, quantity: byItem.get(i.id)!.quantity as string }));
    const out = await item('Cooked', undefined, 'WIP_SEMI_FINISHED');
    const draft = await post('/api/inventory/productions', { mode: 'MANUAL', outputs: [{ item_id: out.id, quantity: '1' }], lines: inputs, location_id: f.upper.id }, 'Owner', 201, key());
    expect(draft.lines.map((l: Json) => l.cost)).toEqual(inputs.map(i => byItem.get(i.item_id)!.line_cost));
    const done = await post(`/api/inventory/productions/${draft.id}/finalize`, { revision: 0 }, 'Owner', 200, key());
    expect(done.total_cost).toBe((await report()).recipe_cost);
    expect(await storedLines('production_batch_line', 'batch_id', draft.id)).toEqual(inputs.map(i => {
      const { rate, rate_source, line_cost } = byItem.get(i.item_id)!;
      return { rate, rate_source, cost: line_cost };
    }));
    // The plan of a batch at its own size = the batch screen.
    const screen = (await get(`/api/inventory/batch-recipes/${gravy.id}`)).active;
    const plan = await get(`/api/inventory/production-plan?item_id=${gravy.id}&make_quantity=7`);
    expect(plan.lines.map((l: Json) => l.line_cost)).toEqual(screen.lines.map((l: Json) => l.cost.line_cost));
  });

  it('no cost key without purchase.view: recipe, rates, production, wastage', async () => {
    const keys = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(keys) : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
    const COST = ['cost', 'cost_total', 'batch_cost', 'rate', 'rate_per_base', 'rate_source', 'line_cost', 'value', 'total', 'unit_cost', 'total_cost'];
    for (const [who, url] of [['Head', `/api/inventory/recipes/${dish.size}`], ['Head', `/api/inventory/batch-recipes/${gravy.id}`],
      ['Keeper', `/api/inventory/production-plan?item_id=${gravy.id}&make_quantity=7`], ['Keeper', '/api/inventory/wastage?limit=100'],
      ['Keeper', `/api/inventory/wastage/preview?kind=RAW&location_id=${f.store.id}&item_id=${butter.id}&quantity=1`]] as const) {
      expect([url, keys(await get(url, who)).filter(k => COST.includes(k))]).toEqual([url, []]);
    }
    expect((await h.call('Head', 'GET', `/api/inventory/recipe-rates?item_ids=${butter.id}`)).statusCode).toBe(403);
  });
});

describe('production taken back (criterion 7)', () => {
  it('an old line repeats PURCHASE with its rate and cost, a new one AVERAGE / DEFAULT, whatever the rate is now', async () => {
    const flour = await item('Flour', '90');
    const milk = await item('Milk');
    const can = await pack(milk.id);
    await receive(milk.id, can, '2000');
    const make = async () => {
      const out = await item('Mix', undefined, 'WIP_SEMI_FINISHED');
      return post('/api/inventory/productions', { mode: 'MANUAL', outputs: [{ item_id: out.id, quantity: '1' }], location_id: f.upper.id, finalize: true,
        lines: [{ item_id: flour.id, quantity: '2' }, { item_id: milk.id, quantity: '1.5' }] }, 'Owner', 201, key());
    };
    const [old, fresh] = [await make(), await make()];
    await raw(`UPDATE production_batch_line SET rate = 77.123456, rate_source = 'PURCHASE', cost = 154.25 WHERE batch_id = $1 AND line_no = 1`, [old.id]);
    await receive(milk.id, can, '4000');
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${flour.id}`, { default_price: '500' }, 200);
    const back = async (id: string) => post(`/api/inventory/productions/${id}/reverse`, { reason: 'Wrong count entered' }, 'Owner', 201, key());
    const expected = [
      [old, [{ rate: '77.123456', rate_source: 'PURCHASE', cost: '154.25' }, { rate: '200.000000', rate_source: 'AVERAGE', cost: '300.00' }]],
      [fresh, [{ rate: '90.000000', rate_source: 'DEFAULT', cost: '180.00' }, { rate: '200.000000', rate_source: 'AVERAGE', cost: '300.00' }]],
    ] as const;
    for (const [production, lines] of expected) {
      const reversal = await back(production.id);
      expect(await storedLines('production_batch_line', 'batch_id', reversal.id)).toEqual(lines);
      expect(await storedLines('production_batch_line', 'batch_id', production.id)).toEqual(lines);
    }
  });
});

describe('finalize against a receipt of the same item and place', () => {
  it('waits for an open receipt and stores the average after it', async () => {
    const sugar = await item('Sugar');
    const bag = await pack(sugar.id);
    await receive(sugar.id, bag, '1000');
    const out = await item('Syrup', undefined, 'WIP_SEMI_FINISHED');
    const draft = await post('/api/inventory/productions', { mode: 'MANUAL', outputs: [{ item_id: out.id, quantity: '1' }], lines: [{ item_id: sugar.id, quantity: '2' }],
      location_id: f.store.id }, 'Owner', 201, key());
    const waiting = async (count: number) => {
      const read = () => h.count(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
        AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      for (let i = 0; i < 100 && await read() < count; i += 1) await sleep(50);
      expect(await read()).toBe(count);
    };
    // The receipt already holds the item + place lock and stops at the item's cost lock, held here: open, not committed.
    const gate = await h.admin.connect();
    try {
      await gate.query('BEGIN');
      await gate.query("SELECT pg_advisory_xact_lock(hashtextextended('item_cost:' || $1::text, 0))", [sugar.id]);
      const receipt = receive(sugar.id, bag, '2000');
      await waiting(1);
      const finalized = post(`/api/inventory/productions/${draft.id}/finalize`, { revision: 0 }, 'Owner', 200, key());
      await waiting(2);
      await gate.query('COMMIT');
      await receipt;
      expect((await finalized).total_cost).toBe('300.00');
    } finally {
      await gate.query('ROLLBACK');
      gate.release();
    }
    expect(await storedLines('production_batch_line', 'batch_id', draft.id)).toEqual([{ rate: '150.000000', rate_source: 'AVERAGE', cost: '300.00' }]);
  });
});

describe('item list (criteria 9, 10, 12)', () => {
  it('9. store 10 + store freezer 2, kitchen 3 + kitchen freezer 1, 4 on the way, average 130: the parts explain the value', async () => {
    const rice = await item('Rice', undefined, 'RAW_MATERIAL', { alert_qty: '13' });
    const storeFreezer = (await post('/api/inventory/locations', { name: uniq('Store freezer'), location_type: 'FREEZER', parent_id: f.store.id })).id;
    await receive(rice.id, await pack(rice.id, '14'), '1820');
    await opening(rice.id, storeFreezer, '2');
    await opening(rice.id, f.upper.id, '3');
    await opening(rice.id, f.freezer.id, '1');
    await post('/api/inventory/transfers', { from_location_id: f.store.id, to_location_id: f.lower.id, confirmNegative: true, lines: [{ item_id: rice.id, quantity: '4' }] });
    const parts = { store_stock: '12.000000', kitchen_stock: '4.000000', in_transit: '4.000000', branch_stock: '20.000000', unit_cost: '130.000000',
      avg_cost: '130.000000', stock_value: '2600.00', status: 'LOW' };
    expect(await levels(rice.id)).toMatchObject(parts);
    const listed = (await get(`/api/inventory/items?levels=true&search=${encodeURIComponent(rice.item_name)}`))[0].levels;
    expect(listed).toEqual(await levels(rice.id));
    // 12. The Keeper sees the three stocks if he may see stock, and never a cost key.
    await h.addUser('StockOnly', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT']] });
    const seen = await levels(rice.id, 'StockOnly');
    expect(Object.keys(seen).sort()).toEqual(['branch_stock', 'in_transit', 'kitchen_stock', 'status', 'store_stock', 'suggested_qty']);
    const list = await h.ok('StockOnly', 'GET', '/api/inventory/items?levels=true');
    expect(list.body).not.toMatch(/unit_cost|avg_cost|stock_value|default_price/);
    // Another branch: not found, not in its list.
    await h.addUser('Elsewhere', 'OWNER', { branch: 'branch-two' });
    expect((await h.call('Elsewhere', 'GET', `/api/inventory/items/${rice.id}?levels=true`)).statusCode).toBe(404);
  });

  it('every item of the branch: store + kitchen + on the way = branch stock, and × unit cost = stock value', async () => {
    const rows = (await get('/api/inventory/items?levels=true')) as Json[];
    expect(rows.length).toBeGreaterThan(15);
    const micro = (text: string) => BigInt(text.replace('.', ''));
    for (const { levels: l } of rows) {
      expect(micro(l.store_stock) + micro(l.kitchen_stock) + micro(l.in_transit)).toBe(micro(l.branch_stock));
      const product = l.unit_cost === null || l.branch_stock.startsWith('-') ? null : micro(l.branch_stock) * micro(l.unit_cost);
      expect(l.stock_value).toBe(product === null ? null : (Number((product + 5_000_000_000n) / 10_000_000_000n) / 100).toFixed(2));
    }
  });

  it('10. "No price": the header counts the active rows without a unit cost; a default price is a price; inactive ones only when asked for', async () => {
    const category = (await post('/api/inventory/item-categories', { name: uniq('NoPrice') })).id;
    const inIt = { category_id: category };
    await item('Priced', '10', 'RAW_MATERIAL', inIt);
    await item('Unpriced A', undefined, 'RAW_MATERIAL', inIt);
    await item('Unpriced B', undefined, 'RAW_MATERIAL', inIt);
    const off = await item('Unpriced off', undefined, 'RAW_MATERIAL', inIt);
    await raw('UPDATE item_master SET active = false WHERE id = $1', [off.id]);
    const read = async (query: string) => {
      const response = await h.ok('Owner', 'GET', `/api/inventory/items?levels=true&category_id=${category}${query}`);
      return { count: JSON.parse(String(response.headers['x-item-value-summary'])).items_without_price as number, rows: response.json() as Json[] };
    };
    const all = await read('');
    expect([all.rows.length, all.count]).toEqual([4, 2]);
    expect(all.rows.filter(row => row.active && row.levels.unit_cost === null)).toHaveLength(2);
    expect((await read('&active=true')).count).toBe(2);
    expect((await read('&active=false')).count).toBe(1);
  });
});
