import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir slice 6.9 (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 2, 5, 7, 8.2 - 8.7) through the real
 * routes on real PostgreSQL: levels per kitchen on the item, the Low stock report and the Purchase demand sheet.
 */
const h = createHarness('mahir69');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const BAG = 'a0000000-0000-4000-8000-000000000009';
let supplierA: Json; let supplierB: Json;
let store = ''; let store2 = ''; let storeFreezer = '';
let pizza: Json; let live: Json; let pizzaFreezer = '';
let today = '';

const LOW = '/api/inventory/reports/low-stock';
const SHEET = '/api/inventory/reports/purchase-demand-sheet';
const post = async (url: string, body: unknown, status = 201, who = 'Owner'): Promise<Json> => (await h.ok(who, 'POST', url, body, status)).json();
const get = async (url: string, who = 'Owner'): Promise<Json> => (await h.ok(who, 'GET', url)).json();
const patch = async (id: string, body: unknown, who = 'Owner'): Promise<Json> => (await h.ok(who, 'PATCH', `/api/inventory/items/${id}`, body)).json();
const refusal = async (id: string, body: unknown, who = 'Owner') => {
  const answer = await h.call(who, 'PATCH', `/api/inventory/items/${id}`, body);
  return [answer.statusCode, answer.json()] as const;
};
const item = (extra: Json = {}, who = 'Owner') => post('/api/inventory/items',
  { item_name: uniq('Item'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...extra }, 201, who);
const opening = (id: string, location: string, quantity: string, who = 'Owner') =>
  post('/api/inventory/stock/opening', { item_id: id, location_id: location, quantity }, 201, who);
const adjust = (id: string, location: string, delta: string) =>
  post('/api/inventory/stock/adjustments', { item_id: id, location_id: location, quantity_delta: delta, reason: 'Test change' });
const level = (location: string, alert: string | null, reorder: string | null, max: string | null) =>
  ({ location_id: location, alert_qty: alert, reorder_qty: reorder, max_qty: max });
const kitchens = async (id: string, who = 'Owner'): Promise<Json[]> => (await get(`/api/inventory/items/${id}?kitchen_levels=true`, who)).kitchen_levels;
const at = async (id: string, kitchen: string) => (await kitchens(id)).find(row => row.location_id === kitchen)!;
const category = async () => (await post('/api/inventory/item-categories', { name: uniq('Cat') })).id as string;
const sendGoods = (from: string, to: string, id: string, quantity: string) =>
  post('/api/inventory/transfers', { from_location_id: from, to_location_id: to, confirmNegative: true, lines: [{ item_id: id, quantity }] });
/** A pack of an item under its own new brand. */
async function pack(id: string, factor: string): Promise<{ id: string; brand: string }> {
  const brand = (await post('/api/inventory/brands', { name: uniq('Brand') })).id;
  return { id: (await post('/api/inventory/pack-variants', { item_id: id, brand_id: brand, pack_uom_id: BAG, conversion_factor: factor })).id, brand };
}
const line = (id: string, of: { id: string; brand: string }, quantity: string) => ({ item_id: id, brand_id: of.brand, pack_variant_id: of.id, quantity });
const buy = (id: string, of: { id: string; brand: string }, supplier = supplierA.id) => post('/api/inventory/purchases',
  { supplier_id: supplier, item_id: id, brand_id: of.brand, pack_variant_id: of.id, quantity: '1', rate: '977.77', purchase_date: today });
const order = (lines: ReturnType<typeof line>[]) => post('/api/inventory/purchase-orders', { supplier_id: supplierA.id, order_date: today,
  lines: lines.map(({ quantity, ...rest }) => ({ ...rest, ordered_quantity: quantity })) });
const receive = (po: Json, lines: (ReturnType<typeof line> & { line: Json })[]) => post('/api/inventory/receipts', {
  supplier_id: supplierA.id, location_id: store, receipt_date: today, purchase_order_id: po.id,
  lines: lines.map(({ quantity, line: poLine, ...rest }) => ({ ...rest, pack_quantity: quantity, rate: '100', purchase_order_line_id: poLine.id })),
  bill: { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' } });
/** A CSV file as rows of plain cells (no cell of these tests has a comma, a quote or a line break, unless said). */
const csv = async (url: string, who = 'Owner') => {
  const answer = await h.ok(who, 'GET', url);
  expect(answer.headers['content-type']).toBe('text/csv; charset=utf-8');
  const [head, ...rows] = answer.body.replace(/^\ufeff/, '').trimEnd().split('\r\n').map(row => row.split(','));
  return rows.map(row => Object.fromEntries(head!.map((name, i) => [name, row[i]!])));
};
const MONEY = /rate|cost|price|amount|value|_rs\b|avg/i;
const keysOf = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(keysOf)
  : value && typeof value === 'object' ? Object.entries(value).flatMap(([name, inner]) => [name, ...keysOf(inner)]) : [];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  const place = async (name: string, location_type: string, parent_id?: string) =>
    post('/api/inventory/locations', { name: uniq(name), location_type, ...(parent_id ? { parent_id } : {}) });
  store = (await place('Main Store', 'STORE')).id;
  store2 = (await place('Dry Store', 'STORE')).id;
  storeFreezer = (await place('Store Freezer', 'FREEZER', store)).id;
  pizza = await place('A Pizza', 'KITCHEN');
  live = await place('B Live', 'KITCHEN');
  pizzaFreezer = (await place('Pizza Freezer', 'FREEZER', pizza.id)).id;
  supplierA = await post('/api/inventory/suppliers', { name: uniq('A Traders'), type: 'CREDIT' });
  supplierB = await post('/api/inventory/suppliers', { name: uniq('B Traders'), type: 'CREDIT' });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
  await h.addUser('PizzaHead', 'KITCHEN', { kitchen: pizza.id, overrides: [['stock.view', 'GRANT'], ['item.edit', 'GRANT'], ['po.view', 'GRANT'], ['supplier.view', 'GRANT'],
    ['pack_variant.view', 'GRANT'], ['brand.view', 'GRANT'], ['uom.view', 'GRANT']] });
  await h.addUser('Viewer', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT']] });
  await h.addUser('Editor', 'STORE_KEEPER', { overrides: [['item.edit', 'GRANT']] });
  await h.addUser('Plain', 'STORE_KEEPER');
  await h.addUser('Far', 'MANAGER', { branch: 'branch-two' });
}, 180_000);
afterAll(() => h.tearDown());

describe('one status and one figure for a store and a kitchen (D-1 - D-3, 8.2)', () => {
  it('equal stock and levels give equal results at every border, minus stock included', async () => {
    const one = await item({ alert_qty: '5', reorder_qty: '10', max_qty: '25' });
    await patch(one.id, { kitchen_levels: [level(pizza.id, '5', '10', '25')] });
    await opening(one.id, store, '30');
    await opening(one.id, pizza.id, '30');
    let stock = 30;
    const borders: [number, string, string | null][] = [[30, 'OK', null], [10.000001, 'OK', null], [10, 'REORDER', '15.000000'], [5, 'REORDER', '20.000000'],
      [4.999999, 'LOW', '20.000001'], [0.000001, 'LOW', '24.999999'], [0, 'OUT', '25.000000']];
    for (const [quantity, status, needed] of borders) {
      if (quantity !== stock) for (const place of [store, pizza.id]) await adjust(one.id, place, (quantity - stock).toFixed(6));
      stock = quantity;
      const answer = await get(`/api/inventory/items/${one.id}?levels=true&kitchen_levels=true`);
      const here = answer.kitchen_levels.find((row: Json) => row.location_id === pizza.id);
      expect([quantity, answer.levels.status, answer.levels.suggested_qty]).toEqual([quantity, status, needed]);
      expect([here.stock, here.status, here.suggested_qty]).toEqual([answer.levels.store_stock, status, needed]);
    }
    await sendGoods(store, live.id, one.id, '3');
    await sendGoods(pizza.id, live.id, one.id, '3');
    const { rows } = await get(`${LOW}?search=${one.item_code}`);
    expect(rows.map((row: Json) => [row.place.name, row.stock, row.status, row.suggested_qty])).toEqual(
      [['Stores', '-3.000000', 'OUT', '28.000000'], [pizza.name, '-3.000000', 'OUT', '28.000000']]);
    // An alert level alone: low, but no figure.
    const alone = await item({ alert_qty: '5' });
    await patch(alone.id, { kitchen_levels: [level(pizza.id, '5', null, null)] });
    expect((await get(`${LOW}?search=${alone.item_code}`)).rows.map((row: Json) => [row.status, row.suggested_qty])).toEqual([['OUT', null], ['OUT', null]]);
  });

  it('a kitchen = its own place, its freezers and goods between them; a store freezer and other goods on the way are not', async () => {
    const one = await item();
    await opening(one.id, pizza.id, '10');
    await opening(one.id, pizzaFreezer, '4');
    await opening(one.id, storeFreezer, '100');
    expect((await at(one.id, pizza.id)).stock).toBe('14.000000');
    expect((await at(one.id, live.id)).stock).toBeNull();
    await sendGoods(pizzaFreezer, pizza.id, one.id, '4');
    await sendGoods(pizza.id, pizzaFreezer, one.id, '1');
    expect((await at(one.id, pizza.id)).stock).toBe('14.000000');
    await sendGoods(storeFreezer, pizza.id, one.id, '50'); // not yet received: in no place
    await sendGoods(pizza.id, live.id, one.id, '2');
    expect([(await at(one.id, pizza.id)).stock, (await at(one.id, live.id)).stock]).toEqual(['12.000000', null]);
    expect((await get(`/api/inventory/items/${one.id}?levels=true`)).levels.store_stock).toBe('50.000000');
  });
});

describe('levels per kitchen on the item (3, 5, 8.4)', () => {
  it('sets one kitchen, keeps the others, clears; the audit has every level before and after; without the flag nothing new', async () => {
    const one = await item({ alert_qty: '7' });
    const first = await patch(one.id, { kitchen_levels: [level(pizza.id, '2', '3', '8'), level(live.id, null, '1', null)] });
    expect(first.kitchen_levels.filter((row: Json) => [pizza.id, live.id].includes(row.location_id))).toEqual([
      { location_id: pizza.id, location_name: pizza.name, stock: null, alert_qty: '2.000000', reorder_qty: '3.000000', max_qty: '8.000000', status: 'OUT', suggested_qty: '8.000000' },
      { location_id: live.id, location_name: live.name, stock: null, alert_qty: null, reorder_qty: '1.000000', max_qty: null, status: 'OUT', suggested_qty: '1.000000' }]);
    await patch(one.id, { kitchen_levels: [level(pizza.id, '2.5', null, null)] });
    expect(await at(one.id, live.id)).toMatchObject({ reorder_qty: '1.000000' });
    await patch(one.id, { kitchen_levels: [level(pizza.id.toUpperCase(), null, null, null)] });
    expect(await at(one.id, pizza.id)).toMatchObject({ alert_qty: null, status: 'NO_LEVELS' });
    await patch(one.id, { alert_qty: '6' });
    const audits = (await h.admin.query(`SELECT before_data, after_data FROM inventory_audit WHERE item_id = $1 AND action = 'UPDATE' ORDER BY occurred_at`, [one.id])).rows;
    const kept = (place: Json, alert: string | null, reorder: string | null, max: string | null) => ({ location_name: place.name, ...level(place.id, alert, reorder, max) });
    expect(audits.map(row => [row.before_data.kitchen_levels, row.after_data.kitchen_levels])).toEqual([
      [[], [kept(pizza, '2.000000', '3.000000', '8.000000'), kept(live, null, '1.000000', null)]],
      [[kept(pizza, '2.000000', '3.000000', '8.000000'), kept(live, null, '1.000000', null)], [kept(pizza, '2.500000', null, null), kept(live, null, '1.000000', null)]],
      [[kept(pizza, '2.500000', null, null), kept(live, null, '1.000000', null)], [kept(live, null, '1.000000', null)]],
      [undefined, undefined]]);
    expect(await get(`/api/inventory/items/${one.id}`)).not.toHaveProperty('kitchen_levels');
    expect(await get(`/api/inventory/items/${one.id}?levels=true`)).not.toHaveProperty('kitchen_levels');
    expect(await patch(one.id, { alert_qty: '7' })).not.toHaveProperty('kitchen_levels');
  });

  it('a refused level saves nothing, the store level of the same PATCH included', async () => {
    const one = await item({ alert_qty: '7' });
    const closed = await post('/api/inventory/locations', { name: uniq('Closed'), location_type: 'KITCHEN' });
    await h.ok('Owner', 'PATCH', `/api/inventory/locations/${closed.id}`, { active: false });
    const far = await post('/api/inventory/locations', { name: uniq('Far'), location_type: 'KITCHEN' }, 201, 'Far');
    const cases: [Json[], number, Json][] = [
      [[level(live.id, '1', null, null), level(pizza.id, '9', null, '8')], 400, { error: 'INVALID_ITEM_LEVELS', location_id: pizza.id, location_name: pizza.name }],
      [[level(store, '1', null, null)], 400, { error: 'INVALID_LEVEL_LOCATION' }],
      [[level(pizzaFreezer, '1', null, null)], 400, { error: 'INVALID_LEVEL_LOCATION' }],
      [[level(closed.id, '1', null, null)], 409, { error: 'LOCATION_INACTIVE' }],
      [[level(far.id, '1', null, null)], 404, { error: 'LOCATION_NOT_FOUND' }],
      [[level(randomUUID(), '1', null, null), level(store, '1', null, null)], 404, { error: 'LOCATION_NOT_FOUND' }],
      [[level(pizza.id, '1', null, null), level(pizza.id.toUpperCase(), '2', null, null)], 400, { error: 'VALIDATION_ERROR' }],
      [[], 400, { error: 'VALIDATION_ERROR' }],
      [[{ location_id: pizza.id, alert_qty: '1' }], 400, { error: 'VALIDATION_ERROR' }],
      [[level(pizza.id, '-1', null, null)], 400, { error: 'VALIDATION_ERROR' }],
      // Closer than a float can tell: the database refuses it, as the same error.
      [[level(pizza.id, '999999999999.000001', null, '999999999999.000000')], 400, { error: 'INVALID_ITEM_LEVELS' }],
    ];
    for (const [levels, status, body] of cases) {
      const [code, answer] = await refusal(one.id, { alert_qty: '1', kitchen_levels: levels });
      expect([code, answer]).toEqual([status, expect.objectContaining(body)]);
    }
    expect((await get(`/api/inventory/items/${one.id}`)).alert_qty).toBe('7.000000');
    expect(await h.count('SELECT count(*) AS n FROM item_kitchen_level WHERE item_id = $1', [one.id])).toBe(0);
    const onCreate = await h.call('Owner', 'POST', '/api/inventory/items', { item_name: uniq('X'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'G',
      kitchen_levels: [level(pizza.id, '1', null, null)] });
    expect([onCreate.statusCode, onCreate.json().error]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('two edits at once: different kitchens both stay; an edit against switching the kitchen off never leaves a level written after it', async () => {
    for (let round = 0; round < 5; round += 1) {
      const one = await item();
      await Promise.all([patch(one.id, { kitchen_levels: [level(pizza.id, '2', null, null)] }), patch(one.id, { kitchen_levels: [level(live.id, '3', null, null)] })]);
      expect([(await at(one.id, pizza.id)).alert_qty, (await at(one.id, live.id)).alert_qty]).toEqual(['2.000000', '3.000000']);
      const kitchen = await post('/api/inventory/locations', { name: uniq('Closing'), location_type: 'KITCHEN' });
      const [edit, off] = await Promise.all([
        h.call('Owner', 'PATCH', `/api/inventory/items/${one.id}`, { kitchen_levels: [level(kitchen.id, '4', null, null)] }),
        h.call('Owner', 'PATCH', `/api/inventory/locations/${kitchen.id}`, { active: false })]);
      expect(off.statusCode).toBe(200);
      const saved = await h.count('SELECT count(*) AS n FROM item_kitchen_level WHERE location_id = $1', [kitchen.id]);
      if (edit.statusCode === 200) expect(saved).toBe(1);
      else expect([edit.statusCode, edit.json().error, saved]).toEqual([409, 'LOCATION_INACTIVE', 0]);
      // Its level stays stored, but it is no place while it is off (D-6).
      expect((await kitchens(one.id)).map(row => row.location_id)).not.toContain(kitchen.id);
      await h.ok('Owner', 'PATCH', `/api/inventory/locations/${kitchen.id}`, { active: true });
      expect((await at(one.id, kitchen.id)).alert_qty).toBe(saved ? '4.000000' : null);
      await h.ok('Owner', 'PATCH', `/api/inventory/locations/${kitchen.id}`, { active: false });
    }
  });

  it('who may: stock.view to see, item.edit and stock.view to set; a Kitchen login only its own kitchen; another branch 404', async () => {
    const one = await item();
    await patch(one.id, { kitchen_levels: [level(pizza.id, '2', null, null), level(live.id, '3', null, null)] });
    for (const who of ['Plain', 'Editor']) expect((await h.call(who, 'GET', `/api/inventory/items/${one.id}?kitchen_levels=true`)).statusCode).toBe(403);
    expect((await refusal(one.id, { kitchen_levels: [level(pizza.id, '1', null, null)] }, 'Editor'))[0]).toBe(403);
    expect((await refusal(one.id, { kitchen_levels: [level(pizza.id, '1', null, null)] }, 'Viewer'))[0]).toBe(403);
    expect((await patch(one.id, { alert_qty: '1' }, 'Editor')).alert_qty).toBe('1.000000');
    expect((await kitchens(one.id, 'PizzaHead')).map(row => row.location_id)).toEqual([pizza.id]);
    const mine = await patch(one.id, { kitchen_levels: [level(pizza.id, '4', null, null)] }, 'PizzaHead');
    expect(mine.kitchen_levels.map((row: Json) => [row.location_id, row.alert_qty])).toEqual([[pizza.id, '4.000000']]);
    const [code, body] = await refusal(one.id, { kitchen_levels: [level(live.id, '4', null, null)] }, 'PizzaHead');
    expect([code, body.error, JSON.stringify(body).includes(live.name)]).toEqual([404, 'LOCATION_NOT_FOUND', false]);
    expect((await refusal(one.id, { kitchen_levels: [level(pizza.id, '4', null, null)] }, 'Far'))[1].error).toBe('ITEM_NOT_FOUND');
    expect((await h.call('Far', 'GET', `/api/inventory/items/${one.id}?kitchen_levels=true`)).statusCode).toBe(404);
  });
});

describe('Order mein (D-4, D-5, 8.3)', () => {
  it('part received, over-received line, two packs, old revision, closed, cancelled, purchase return, other branch', async () => {
    const one = await item({ reorder_qty: '100', max_qty: '300' });
    const five = await pack(one.id, '5');
    const two = await pack(one.id, '2');
    const onOrder = async () => (await get(`${LOW}?search=${one.item_code}&place=STORES`)).rows[0].on_order as string;
    expect(await onOrder()).toBe('0.000000');
    const po = await order([line(one.id, five, '10'), line(one.id, two, '3')]);
    expect(await onOrder()).toBe('56.000000');
    // 4 of 10 bags; 5 of 3 small ones: the extra 2 never lower the other line.
    const receipt = await receive(po, [{ ...line(one.id, five, '4'), line: po.lines[0] }, { ...line(one.id, two, '5'), line: po.lines[1] }]);
    expect(await onOrder()).toBe('30.000000');
    const detail = await get(`/api/inventory/purchase-orders/${po.id}`);
    expect(detail.lines.map((l: Json) => l.pending_quantity)).toEqual(['6.000000', '0.000000']);
    await h.ok('Owner', 'POST', '/api/inventory/purchase-returns', { receipt_id: receipt.id,
      lines: [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '4', reason: 'Damaged' }] }, 201, { 'idempotency-key': `k-${randomUUID()}` });
    expect(await onOrder()).toBe('30.000000');
    await h.ok('Owner', 'POST', `/api/inventory/purchase-orders/${po.id}/close`, { reason: 'Rest not coming' }, 200);
    expect(await onOrder()).toBe('0.000000');
    const second = await order([line(one.id, five, '10')]);
    const revised = await h.ok('Owner', 'PATCH', `/api/inventory/purchase-orders/${second.id}`, { lines: [{ item_id: one.id, brand_id: five.brand, pack_variant_id: five.id, ordered_quantity: '1' }] });
    expect(revised.json().revision).toBe(2);
    expect(await onOrder()).toBe('5.000000');
    await h.ok('Owner', 'POST', `/api/inventory/purchase-orders/${second.id}/cancel`, { reason: 'Not needed' }, 200);
    expect(await onOrder()).toBe('0.000000');
    // Never taken off the figure (PKQ-215); a kitchen has none (D-5); without po.view the key is absent.
    const third = await order([line(one.id, five, '20')]);
    expect(third.status).toBe('ISSUED');
    await patch(one.id, { kitchen_levels: [level(pizza.id, null, '1', '2')] });
    const { rows } = await get(`${LOW}?search=${one.item_code}`);
    expect(rows.map((row: Json) => [row.place.id, row.on_order, row.suggested_qty])).toEqual([[pizza.id, null, '2.000000'], ['STORES', '100.000000', '290.000000']]);
    expect(rows[1].stock).toBe('10.000000');
    const plain = await get(`${LOW}?search=${one.item_code}`, 'Viewer');
    expect(plain.rows).toHaveLength(2);
    expect(keysOf(plain)).not.toContain('on_order');
    expect(Object.keys((await csv(`${LOW}/export.csv?search=${one.item_code}`, 'Viewer'))[0]!)).not.toContain('on_order');
    // The other branch: neither the item nor the order.
    expect((await get(`${LOW}?search=${one.item_code}`, 'Far')).rows).toEqual([]);
  });
});

describe('Low stock (5, 8.5, 8.6)', () => {
  it('counts against rows, D-7, order, filters, inactive item and kitchen, CSV = JSON', async () => {
    const cat = await category();
    const make = async (name: string, extra: Json, kitchen: ReturnType<typeof level>[], stock: [string, string][]) => {
      const made = await item({ item_name: `${name} ${randomUUID().slice(0, 6)}`, category_id: cat, ...extra });
      if (kitchen.length > 0) await patch(made.id, { kitchen_levels: kitchen });
      for (const [place, quantity] of stock) await opening(made.id, place, quantity);
      return made;
    };
    const maida = await make('Maida', { alert_qty: '60', reorder_qty: '100', max_qty: '300' }, [level(live.id, '5', null, null)], [[store, '50'], [store2, '30'], [live.id, '4']]);
    const cheese = await make('Cheese', { alert_qty: '5' }, [level(pizza.id, '2', '3', '8')], [[store, '3'], [pizza.id, '1.2']]);
    await make('Box', { max_qty: '10' }, [], [[pizza.id, '3']]); // OUT in the stores; no level at Pizza, seen there; Live never had it
    await make('Bare', {}, [level(pizza.id, null, '1', null)], [[pizza.id, '9']]); // no store level; OK at Pizza
    const gone = await make('Gone', { alert_qty: '5' }, [level(pizza.id, '5', null, null)], []);
    await h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [gone.id]);
    const list = async (query = '') => get(`${LOW}?category_id=${cat}${query}`);
    const short = (report: Json) => report.rows.map((row: Json) => [row.item_name.split(' ')[0], row.place.name, row.status]);
    const all = await list();
    expect(short(all)).toEqual([['Box', 'Stores', 'OUT'], ['Cheese', 'Stores', 'LOW'], ['Cheese', pizza.name, 'LOW'], ['Maida', live.name, 'LOW'], ['Maida', 'Stores', 'REORDER']]);
    expect(all.counts).toEqual({ out: 1, low: 3, reorder: 1, no_levels: 2 });
    expect(all.rows.at(-1)).toEqual({ item_id: maida.id, item_code: maida.item_code, item_name: maida.item_name, base_uom: 'KG', category_name: expect.any(String),
      place: { id: 'STORES', name: 'Stores' }, stock: '80.000000', alert_qty: '60.000000', reorder_qty: '100.000000', max_qty: '300.000000', on_order: '0.000000',
      suggested_qty: '220.000000', status: 'REORDER' });
    expect(all.places.slice(0, 1)).toEqual([{ id: 'STORES', name: 'Stores' }]);
    expect(all.places).toEqual(expect.arrayContaining([{ id: pizza.id, name: pizza.name }, { id: live.id, name: live.name }]));
    expect(Date.parse(all.as_at)).toBeGreaterThan(Date.now() - 60_000);
    expect(short(await list('&show=OUT'))).toEqual([['Box', 'Stores', 'OUT']]);
    expect(short(await list('&show=LOW'))).toHaveLength(3);
    const none = await list('&show=NO_LEVELS');
    expect([short(none), none.counts]).toEqual([[['Bare', 'Stores', 'NO_LEVELS'], ['Box', pizza.name, 'NO_LEVELS']], all.counts]);
    const atPizza = await list(`&place=${pizza.id}`);
    expect([short(atPizza), atPizza.counts, atPizza.places]).toEqual([[['Cheese', pizza.name, 'LOW']], { out: 0, low: 1, reorder: 0, no_levels: 1 }, all.places]);
    expect(short(await list('&place=STORES'))).toHaveLength(3);
    expect(short(await get(`${LOW}?search=${cheese.item_code}`))).toHaveLength(2);
    expect((await get(`${LOW}?search=%25`)).rows).toEqual([]);

    const cells = (row: Json): Json => ({ item_code: row.item_code, item_name: row.item_name, category: row.category_name, place: row.place.name, unit: row.base_uom,
      stock: row.stock, alert: row.alert_qty ?? '', reorder: row.reorder_qty ?? '', max: row.max_qty ?? '', on_order: row.on_order ?? '', needed: row.suggested_qty ?? '',
      status: row.status });
    expect(await csv(`${LOW}/export.csv?category_id=${cat}`)).toEqual(all.rows.map(cells));
    expect(await csv(`${LOW}/export.csv?category_id=${cat}&show=NO_LEVELS`)).toEqual(none.rows.map(cells));
  });

  it('a Kitchen login: only its own kitchen in rows, counts and places; the stores and other kitchens are 404; no stock.view: 403', async () => {
    const one = await item({ alert_qty: '5' });
    await patch(one.id, { kitchen_levels: [level(pizza.id, '5', null, null), level(live.id, '5', null, null)] });
    const mine = await get(`${LOW}?search=${one.item_code}`, 'PizzaHead');
    expect(mine.places).toEqual([{ id: pizza.id, name: pizza.name }]);
    expect(mine.rows.map((row: Json) => row.place.id)).toEqual([pizza.id]);
    expect(mine.counts).toEqual({ out: 1, low: 0, reorder: 0, no_levels: 0 });
    expect(await csv(`${LOW}/export.csv?search=${one.item_code}`, 'PizzaHead')).toHaveLength(1);
    const status = async (who: string, query: string) => {
      const answer = await h.call(who, 'GET', `${LOW}${query}`);
      return [answer.statusCode, answer.json().error];
    };
    for (const place of ['STORES', live.id, pizzaFreezer]) expect(await status('PizzaHead', `?place=${place}`)).toEqual([404, 'LOCATION_NOT_FOUND']);
    for (const place of [store, pizzaFreezer, randomUUID()]) expect(await status('Owner', `?place=${place}`)).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(await status('Far', `?place=${pizza.id}`)).toEqual([404, 'LOCATION_NOT_FOUND']);
    for (const query of ['?place=x', '?show=ALL', '?category_id=1', '?day=1']) expect(await status('Owner', query)).toEqual([400, 'VALIDATION_ERROR']);
    expect((await status('Plain', ''))[0]).toBe(403);
    expect((await h.call('Plain', 'GET', `${LOW}/export.csv`)).statusCode).toBe(403);
  });

  it('a name that starts a formula is guarded in both files', async () => {
    const one = await item({ item_name: `=1+1 ${uniq('x')}`, alert_qty: '5' });
    for (const url of [LOW, SHEET]) {
      expect((await get(`${url}?search=${one.item_code}`)).rows[0].item_name).toBe(one.item_name);
      expect((await csv(`${url}/export.csv?search=${one.item_code}`))[0]!.item_name).toBe(`'${one.item_name}`);
    }
  });
});

describe('Purchase demand sheet (D-8 - D-11, 8.7)', () => {
  it('Maida 220 -> 5 bags of 50 = 250; no pack, inactive pack, alert only; the same items as the Reorder list; CSV = JSON', async () => {
    const cat = await category();
    const maida = await item({ item_name: uniq('Maida'), category_id: cat, alert_qty: '60', reorder_qty: '100', max_qty: '300' });
    const bag = await pack(maida.id, '50');
    await buy(maida.id, bag);
    await opening(maida.id, store, '80');
    await order([line(maida.id, bag, '2')]);
    const fresh = await item({ item_name: uniq('Fresh'), category_id: cat, reorder_qty: '7.5' });
    const old = await item({ item_name: uniq('Old'), category_id: cat, max_qty: '9' });
    const tin = await pack(old.id, '4');
    await buy(old.id, tin, supplierB.id);
    await h.ok('Owner', 'PATCH', `/api/inventory/pack-variants/${tin.id}`, { active: false });
    const hand = await item({ item_name: uniq('Hand'), category_id: cat, alert_qty: '3' });
    const thirds = await item({ item_name: uniq('Thirds'), category_id: cat, max_qty: '1' });
    await buy(thirds.id, await pack(thirds.id, '0.333333'));
    const exact = await item({ item_name: uniq('Exact'), category_id: cat, max_qty: '100' });
    await buy(exact.id, await pack(exact.id, '25'));
    await item({ item_name: uniq('Fine'), category_id: cat });
    const { rows } = await get(`${SHEET}?category_id=${cat}`);
    const row = (of: Json) => rows.find((entry: Json) => entry.item_id === of.id);
    expect(row(maida)).toEqual({ item_id: maida.id, item_code: maida.item_code, item_name: maida.item_name, base_uom: 'KG', category_name: expect.any(String),
      store_stock: '80.000000', reorder_qty: '100.000000', max_qty: '300.000000', on_order: '100.000000', status: 'REORDER', suggested_qty: '220.000000',
      buy_quantity: '250.000000', packs: '5', supplier: { id: supplierA.id, name: supplierA.name, active: true },
      pack: { id: bag.id, brand_name: expect.any(String), uom_name: expect.any(String), conversion_factor: '50.000000', active: true } });
    expect(row(fresh)).toMatchObject({ supplier: null, pack: null, suggested_qty: '7.500000', buy_quantity: '7.500000', packs: null });
    expect(row(old)).toMatchObject({ supplier: { id: supplierB.id }, pack: { active: false }, buy_quantity: '9.000000', packs: null });
    expect(row(hand)).toMatchObject({ suggested_qty: null, buy_quantity: null, packs: null });
    expect(row(thirds)).toMatchObject({ packs: '4', buy_quantity: '1.333332' });
    expect(row(exact)).toMatchObject({ packs: '4', buy_quantity: '100.000000' });
    // By status, then name; the same items and figures as the Reorder list.
    expect(rows.map((entry: Json) => entry.item_name.split(' ')[0])).toEqual(['Exact', 'Fresh', 'Hand', 'Old', 'Thirds', 'Maida']);
    const reorder = (await get(`/api/inventory/reorder-list?category_id=${cat}`)).rows as Json[];
    expect(reorder.map(entry => [entry.item_id, entry.suggested_qty]).sort()).toEqual(rows.map((entry: Json) => [entry.item_id, entry.suggested_qty]).sort());
    expect(Object.keys(reorder[0]!).sort()).toEqual(['alert_qty', 'base_uom', 'category_name', 'item_code', 'item_id', 'item_name', 'last_purchase', 'max_qty', 'reorder_qty',
      'status', 'store_stock', 'suggested_qty']);
    const of = async (supplier: string) => (await get(`${SHEET}?category_id=${cat}&supplier_id=${supplier}`)).rows.map((entry: Json) => entry.item_name.split(' ')[0]);
    expect([await of(supplierB.id), await of('NONE'), await of(randomUUID())]).toEqual([['Old'], ['Fresh', 'Hand'], []]);
    const yesNo = (value: boolean | undefined) => (value === undefined ? '' : value ? 'yes' : 'no');
    expect(await csv(`${SHEET}/export.csv?category_id=${cat}`)).toEqual(rows.map((entry: Json) => ({ item_code: entry.item_code, item_name: entry.item_name,
      category: entry.category_name, supplier: entry.supplier?.name ?? '', supplier_active: yesNo(entry.supplier?.active), unit: entry.base_uom, in_store: entry.store_stock,
      reorder: entry.reorder_qty ?? '', max: entry.max_qty ?? '', on_order: entry.on_order, status: entry.status, needed: entry.suggested_qty ?? '',
      to_buy: entry.buy_quantity ?? '', packs: entry.packs ?? '', brand: entry.pack?.brand_name ?? '', pack: entry.pack?.uom_name ?? '',
      pack_size: entry.pack?.conversion_factor ?? '', pack_active: yesNo(entry.pack?.active) })));
  });

  it('no rate and no Rs for anyone: no key, no column, no figure of a purchase; also for an Owner', async () => {
    const one = await item({ max_qty: '10' });
    await buy(one.id, await pack(one.id, '3'));
    for (const who of ['Owner', 'Manager']) {
      const answer = await h.ok(who, 'GET', `${SHEET}?search=${one.item_code}`);
      expect(answer.json().rows).toHaveLength(1);
      expect(keysOf(answer.json()).filter(name => MONEY.test(name))).toEqual([]);
      const file = await h.ok(who, 'GET', `${SHEET}/export.csv?search=${one.item_code}`);
      expect(file.body.split('\r\n')[0]).not.toMatch(MONEY);
      for (const body of [answer.body, file.body]) expect(body).not.toMatch(/977\.77|325\.92/);
    }
  });

  it('stock.view and po.view; never a Kitchen login, whatever its rights; another branch sees its own', async () => {
    const one = await item({ alert_qty: '5' });
    for (const who of ['Plain', 'Viewer', 'PizzaHead']) {
      for (const url of [SHEET, `${SHEET}/export.csv`]) expect((await h.call(who, 'GET', url)).statusCode).toBe(403);
    }
    expect((await get(`${SHEET}?search=${one.item_code}`, 'Far')).rows).toEqual([]);
    for (const query of ['?supplier_id=x', '?place=STORES']) expect((await h.call('Owner', 'GET', `${SHEET}${query}`)).statusCode).toBe(400);
  });

  it('more than 5 000 rows: refused, never cut', async () => {
    const unit = (await h.admin.query(`SELECT base_uom_id FROM item_master LIMIT 1`)).rows[0].base_uom_id;
    const cat = await category();
    await h.admin.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand, category_id, alert_qty)
      SELECT gen_random_uuid(), 'branch-main', 'Many ' || g, 'RAW_MATERIAL', $1, 'G', $2, 5 FROM generate_series(1, 5001) g`, [unit, cat]);
    for (const url of [LOW, `${LOW}/export.csv`, SHEET, `${SHEET}/export.csv`]) {
      const answer = await h.call('Owner', 'GET', `${url}?category_id=${cat}`);
      expect([answer.statusCode, answer.json().error]).toEqual([400, 'STOCK_REPORT_TOO_LARGE']);
    }
    await h.admin.query(`UPDATE item_master SET active = false WHERE item_name = 'Many 1'`);
    expect((await get(`${LOW}?category_id=${cat}`)).rows).toHaveLength(5000);
  });
});
