import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir slice 6.2 (docs/engineering/mahir-6.2-stock-report-contract.md 4), on real PostgreSQL through the real login and
 * HTTP: the Stock report. Past days are made by moving the stored times as the schema
 * owner (disposable test schema only).
 */
const h = createHarness('mahir62');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
const REPORT = '/api/inventory/reports/stock-report';
let supplierId = '';
let store = '';
let kitchen = '';
let freezer = '';
let today = '';

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = {}) => (await h.ok(who, 'POST', url, body, status, headers)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

async function product(extra: Json = {}, name = uniq('Ghee')) {
  const item = await post('Owner', '/api/inventory/items', { item_name: name, primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...extra });
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
  return { item, line: (pack_quantity: string, rate: string) => ({ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity, rate }) };
}
const receive = (lines: Json[], location = store, who = 'Owner') =>
  post(who, '/api/inventory/receipts', { supplier_id: supplierId, location_id: location, receipt_date: today, lines });
const opening = (itemId: string, location: string, quantity: string) => post('Owner', '/api/inventory/stock/opening', { item_id: itemId, location_id: location, quantity });
const adjust = (itemId: string, location: string, delta: string) =>
  post('Owner', '/api/inventory/stock/adjustments', { item_id: itemId, location_id: location, quantity_delta: delta, reason: 'Ginti' });
const send = (from: string, to: string, itemId: string, quantity: string) =>
  post('Owner', '/api/inventory/transfers', { from_location_id: from, to_location_id: to, confirmNegative: true, lines: [{ item_id: itemId, quantity }] });
const take = (transfer: Json, received: string) => post('Owner', `/api/inventory/transfers/${transfer.id}/receive`, {
  confirmNegative: true, lines: [{ line_id: transfer.lines[0].id, received_quantity: received }],
}, 200);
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

beforeAll(async () => {
  await h.setUp();
  supplierId = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
  store = (await post('Owner', '/api/inventory/locations', { name: 'Main Store', location_type: 'STORE' })).id;
  kitchen = (await post('Owner', '/api/inventory/locations', { name: 'Pizza', location_type: 'KITCHEN' })).id;
  freezer = (await post('Owner', '/api/inventory/locations', { name: 'Pizza Freezer', location_type: 'FREEZER', parent_id: kitchen })).id;
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('StockOnly', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('CostOnly', 'STORE_KEEPER', { overrides: [['item.cost.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('Cook', 'KITCHEN', { kitchen, overrides: [['stock.view', 'GRANT'], ['item.cost.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('Elsewhere', 'OWNER', { branch: 'branch-two' });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });


const stock = (query: string, who = 'Owner'): Promise<Json> => get(who, `${REPORT}?date_from=${day(-5)}&date_to=${today}&${query}`);
const COLUMNS = ['opening', 'purchase', 'production', 'transfer_in', 'adjust_in', 'purchase_return', 'transfer_out', 'production_used', 'sold', 'wasted', 'adjust_out', 'closing'];
const qtys = (row: Json) => COLUMNS.map(c => Number(row.quantity[c]));
const at = (offset: number, time: string) => `${day(offset)}T${time}+05:00`;

describe('Stock report (D-1..D-6)', () => {
  it('opening before the range, each column in it, closing at its end; the columns add up; Rs at the end rate', async () => {
    const { item, line } = await product({ default_price: '10' });
    await opening(item.id, store, '30');                                     // before the range
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE item_id = $1`, [item.id, at(-6, '23:59:59')]);
    await receive([line('55', '20')]);                                       // purchase; average 30 x 10 + 55 x 20 -> 16.470588
    await adjust(item.id, store, '2');
    await adjust(item.id, store, '-1.5');
    await take(await send(store, kitchen, item.id, '8'), '8');
    await send(store, kitchen, item.id, '6');                                // still on the way
    for (const [type, delta] of [['SALE', '-3'], ['SALE_REVERSAL', '1'], ['WASTAGE', '-2'], ['PRODUCTION_INPUT', '-4'], ['PRODUCTION_INPUT_REVERSAL', '1']]) {
      await raw('INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, $4, $5)', [randomUUID(), item.id, store, type, delta]);
    }
    const r = await stock(`location_id=${store}&search=${item.item_code}`);
    expect(r).toMatchObject({ date_from: day(-5), date_to: today, view: 'ITEM' });
    const row = r.rows[0];
    expect(qtys(row)).toEqual([30, 55, 0, 0, 2, 0, 14, 3, 2, 2, 1.5, 64.5]);
    expect(row).toMatchObject({ location_id: null, in_transit: '6.000000', cost_source: 'AVERAGE' });
    const rate = Number(row.unit_cost);
    for (const c of COLUMNS) expect(row.value[c]).toBe((Math.round(Number(row.quantity[c]) * rate * 100) / 100).toFixed(2));
    expect(r.totals.value.closing).toBe(row.value.closing);
    // Whole branch: the store's transfer out and the kitchen's transfer in both show (rows are per item, all locations summed).
    const all = (await stock(`search=${item.item_code}`)).rows[0];
    expect(qtys(all)).toEqual([30, 55, 0, 8, 2, 0, 14, 3, 2, 2, 1.5, 72.5]);
    expect(all.in_transit).toBe('6.000000');
    // By location.
    const places = (await stock(`view=LOCATION&search=${item.item_code}`)).rows.map((x: Json) => [x.location_name, x.quantity.closing, x.in_transit]);
    expect(places).toEqual([['Main Store', '64.500000', '6.000000'], ['Pizza', '8.000000', '0.000000']]);
  });

  it('days are calendar days in Karachi; idle items only on request; filters; strict query; permissions and scope', async () => {
    const { item, line } = await product();
    await receive([line('4', '5')]);
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE item_id = $1`, [item.id, at(-3, '00:00:00')]);
    const one = (d: number, extra = '') => get('Owner', `${REPORT}?date_from=${day(d)}&date_to=${day(d)}&search=${item.item_code}${extra}`);
    expect((await one(-3)).rows.map((x: Json) => [x.quantity.opening, x.quantity.purchase])).toEqual([['0.000000', '4.000000']]);
    expect((await one(-4)).rows).toEqual([]);
    expect((await one(-2)).rows).toEqual([]);
    expect((await one(-2, '&include_idle=true')).rows.map((x: Json) => [x.quantity.opening, x.quantity.closing])).toEqual([['4.000000', '4.000000']]);
    const cat = await post('Owner', '/api/inventory/item-categories', { name: uniq('Cat') });
    expect((await one(-3, `&category_id=${cat.id}`)).rows).toEqual([]);
    expect((await one(-3, '&item_type=WIP_SEMI_FINISHED')).rows).toEqual([]);
    expect((await one(-3, '&item_type=RAW_MATERIAL')).rows).toHaveLength(1);
    for (const q of [`date_from=${day(0)}&date_to=${day(1)}`, `date_from=${day(-1)}&date_to=${day(-2)}`, `date_from=${day(-400)}&date_to=${day(0)}`, `date_from=${day(0)}`, `date_from=${day(0)}&date_to=${day(0)}&x=1`]) {
      expect([q, (await h.call('Owner', 'GET', `${REPORT}?${q}`)).statusCode]).toEqual([q, 400]);
    }
    const q = `?date_from=${day(-3)}&date_to=${today}`;
    for (const who of ['StockOnly', 'CostOnly']) for (const u of [REPORT, `${REPORT}/export.csv`]) expect((await h.call(who, 'GET', `${u}${q}`)).statusCode).toBe(403);
    expect((await get('Elsewhere', `${REPORT}${q}`)).rows).toEqual([]);
    expect((await h.call('Cook', 'GET', `${REPORT}${q}&location_id=${store}`)).statusCode).toBe(404);
    const cook = await get('Cook', `${REPORT}${q}&view=LOCATION`);
    expect(cook.rows.every((x: Json) => [kitchen, freezer].includes(x.location_id))).toBe(true);
  });

  it('CSV holds the same rows', async () => {
    const { item, line } = await product({}, `=x ${randomUUID().slice(0, 8)}`);
    await receive([line('2', '50')]);
    const csv = (await h.ok('Owner', 'GET', `${REPORT}/export.csv?date_from=${today}&date_to=${today}&search=${encodeURIComponent(item.item_code)}`)).body.split('\r\n');
    expect(csv[0]).toContain('item_code,item_name,category,location,unit,opening,purchase,');
    expect(csv[1]).toMatch(new RegExp(`^${item.item_code},'=x`));
    expect(csv[1]).toContain(',0.000000,2.000000,');
    expect(csv).toHaveLength(3);
  });
});
