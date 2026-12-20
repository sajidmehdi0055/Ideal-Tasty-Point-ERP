import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir slice 6.1 (docs/engineering/mahir-6.1-stock-value-contract.md 5), on real PostgreSQL through the real login and
 * HTTP: Stock value (D-1..D-8) and Average cost history. Past days are made by moving the stored times as the schema
 * owner (disposable test schema only).
 */
const h = createHarness('mahir61');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
const VALUE = '/api/inventory/reports/stock-value';
const HISTORY = '/api/inventory/reports/cost-history';
let supplierId = '';
let store = '';
let kitchen = '';
let freezer = '';
let today = '';
let keyNo = 0;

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
const report = (query = '', who = 'Owner'): Promise<Json> => get(who, `${VALUE}${query}`);
const of = (item: Json) => `?search=${encodeURIComponent(item.item_code)}`;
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

describe('Stock value: lines, rate and value (D-1..D-4)', () => {
  it('one line per location at the average, in transit apart; the total is the sum of the lines and equals the Item Master', async () => {
    const { item, line } = await product();
    await receive([line('22', '905')]);
    await receive([line('30', '931')]); // (22 × 905 + 30 × 931) / 52 = 920
    await take(await send(store, kitchen, item.id, '8.2'), '8.2');
    await send(store, kitchen, item.id, '6');
    const result = await report(of(item));
    expect(result.as_of).toBeNull();
    expect(result.lines.map((l: Json) => [l.location_name, l.from_location_name, l.to_location_name, l.status, l.quantity, l.unit_cost, l.cost_source, l.value])).toEqual([
      ['Main Store', null, null, 'IN_STOCK', '37.800000', '920.000000', 'AVERAGE', '34776.00'],
      ['Pizza', null, null, 'IN_STOCK', '8.200000', '920.000000', 'AVERAGE', '7544.00'],
      [null, 'Main Store', 'Pizza', 'IN_TRANSIT', '6.000000', '920.000000', 'AVERAGE', '5520.00'],
    ]);
    expect(result.lines[2]).toMatchObject({ location_id: null, sold: null, transferred: null, adjusted: null, wasted: null });
    expect(result.summary).toEqual({
      total_value: '47840.00', lines: 3, valued_lines: 3, out_lines: 0, minus_lines: 0, minus_value: '0.00', no_rate_lines: 0,
      by_location: [{ location_id: store, location_name: 'Main Store', value: '34776.00' }, { location_id: kitchen, location_name: 'Pizza', value: '7544.00' },
        { location_id: null, location_name: null, value: '5520.00' }],
    });
    expect((await get('Owner', `/api/inventory/items/${item.id}?levels=true`)).levels.stock_value).toBe('47840.00');
  });

  it('default price, no rate, out of stock and minus; a minus has no value and is named apart', async () => {
    const byDefault = await product({ default_price: '42.505' });
    await opening(byDefault.item.id, store, '3');
    const first = (await report(of(byDefault.item))).lines[0];
    expect([first.unit_cost, first.cost_source, first.value]).toEqual(['42.505000', 'DEFAULT', '127.52']); // 127.515 rounded half up
    const none = await product();
    await opening(none.item.id, store, '0.3');
    const noRate = await report(of(none.item));
    expect(noRate.lines[0]).toMatchObject({ status: 'IN_STOCK', unit_cost: null, cost_source: null, value: null });
    expect(noRate.summary).toMatchObject({ total_value: '0.00', valued_lines: 0, no_rate_lines: 1 });

    const p = await product();
    await receive([p.line('10', '100')]);
    await take(await send(store, kitchen, p.item.id, '10'), '10');
    await send(kitchen, freezer, p.item.id, '12.5');
    const result = await report(of(p.item));
    expect(result.lines.map((l: Json) => [l.location_name, l.status, l.quantity, l.value])).toEqual([
      ['Main Store', 'OUT', '0.000000', '0.00'], ['Pizza', 'MINUS', '-2.500000', null], [null, 'IN_TRANSIT', '12.500000', '1250.00'],
    ]);
    // D-3: the Item Master takes the minus off (1000.00); here it is shown apart.
    expect(result.summary).toMatchObject({ total_value: '1250.00', out_lines: 1, minus_lines: 1, minus_value: '-250.00', valued_lines: 1 });
    expect((await get('Owner', `/api/inventory/items/${p.item.id}?levels=true`)).levels.stock_value).toBe('1000.00');
  });

  it('all-time columns: net sold, net sent, adjustments signed, wasted (D-6)', async () => {
    const { item, line } = await product();
    await receive([line('50', '10')], kitchen);
    await adjust(item.id, kitchen, '-3');
    await adjust(item.id, kitchen, '1');
    const cancelled = await send(kitchen, store, item.id, '5');
    await post('Owner', `/api/inventory/transfers/${cancelled.id}/cancel`, { reason: 'Galti' }, 200);
    await take(await send(kitchen, store, item.id, '7'), '7');
    for (const [type, delta] of [['SALE', '-4'], ['SALE_REVERSAL', '1'], ['WASTAGE', '-2']]) {
      await raw('INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, $4, $5)', [randomUUID(), item.id, kitchen, type, delta]);
    }
    const lines = (await report(of(item))).lines;
    expect(lines.find((l: Json) => l.location_id === kitchen)).toMatchObject({ quantity: '36.000000', sold: '3.000000', transferred: '7.000000', adjusted: '-2.000000', wasted: '2.000000' });
    expect(lines.find((l: Json) => l.location_id === store)).toMatchObject({ quantity: '7.000000', sold: '0.000000', transferred: '0.000000' });
  });
});

describe('Stock value: filters, as of a day, limits, permissions', () => {
  it('filters by category, unit, status and location; the summary follows; no transit line with a location', async () => {
    const category = await post('Owner', '/api/inventory/item-categories', { name: uniq('Meat') });
    const a = await product({ category_id: category.id }, uniq('AAA'));
    const b = await product({ category_id: category.id, base_uom: 'PCS' }, uniq('BBB'));
    await receive([a.line('10', '5'), b.line('4', '2')]);
    await send(store, kitchen, a.item.id, '10');
    const q = `?category_id=${category.id}`;
    const names = (r: Json) => r.lines.map((l: Json) => [l.item_name, l.status]);
    expect(names(await report(q))).toEqual([[a.item.item_name, 'OUT'], [a.item.item_name, 'IN_TRANSIT'], [b.item.item_name, 'IN_STOCK']]);
    expect((await report(q)).lines[0].category_name).toBe(category.name);
    expect(names(await report(`${q}&unit=pcs`))).toEqual([[b.item.item_name, 'IN_STOCK']]);
    expect(names(await report(`${q}&status=OUT`))).toEqual([[a.item.item_name, 'OUT']]);
    expect(names(await report(`${q}&status=NO_RATE`))).toEqual([]);
    const transit = await report(`${q}&status=IN_TRANSIT`);
    expect(transit.summary).toMatchObject({ total_value: '50.00', lines: 1 });
    const atStore = await report(`${q}&location_id=${store}`);
    expect(names(atStore)).toEqual([[a.item.item_name, 'OUT'], [b.item.item_name, 'IN_STOCK']]);
    expect(atStore.summary).toMatchObject({ total_value: '8.00', lines: 2 });
    // % and _ are plain characters.
    expect((await report('?search=%25')).lines).toEqual([]);
  });

  it('as of a past day: the stock, the average and the transfers of that day; midnight belongs to the next day (D-5)', async () => {
    const { item, line } = await product({ default_price: '77' });
    const first = await receive([line('10', '100')]);
    const transfer = await send(store, kitchen, item.id, '4');
    await take(transfer, '4');
    await receive([line('10', '200')]);
    const at = (offset: number, time: string) => `${day(offset)}T${time}+05:00`;
    const moveOf = `SELECT stock_movement_id FROM goods_receipt_line WHERE goods_receipt_id = $1`;
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE id IN (${moveOf})`, [first.id, at(-3, '23:59:59')]);
    await raw(`UPDATE item_cost_history SET created_at = $2 WHERE goods_receipt_line_id IN (SELECT id FROM goods_receipt_line WHERE goods_receipt_id = $1)`, [first.id, at(-3, '23:59:59')]);
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE item_id = $1 AND movement_type = 'TRANSFER_OUT'`, [item.id, at(-2, '00:00:00')]);
    await raw('UPDATE stock_transfer SET created_at = $2, updated_at = $3 WHERE id = $1', [transfer.id, at(-2, '00:00:00'), at(-1, '00:00:00')]);
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE item_id = $1 AND movement_type = 'TRANSFER_IN'`, [item.id, at(-1, '00:00:00')]);
    const on = async (offset: number) => {
      const result = await report(`${of(item)}&as_of=${day(offset)}`);
      return [result.summary.total_value, ...result.lines.map((l: Json) => [l.location_name ?? 'transit', l.quantity, l.unit_cost, l.cost_source])];
    };
    expect(await on(-4)).toEqual(['0.00']);
    expect(await on(-3)).toEqual(['1000.00', ['Main Store', '10.000000', '100.000000', 'AVERAGE']]);
    expect(await on(-2)).toEqual(['1000.00', ['Main Store', '6.000000', '100.000000', 'AVERAGE'], ['transit', '4.000000', '100.000000', 'AVERAGE']]);
    expect(await on(-1)).toEqual(['1000.00', ['Main Store', '6.000000', '100.000000', 'AVERAGE'], ['Pizza', '4.000000', '100.000000', 'AVERAGE']]);
    expect(await on(0)).toEqual(['3000.00', ['Main Store', '16.000000', '150.000000', 'AVERAGE'], ['Pizza', '4.000000', '150.000000', 'AVERAGE']]);
    // Stock before any average: today's default price, marked.
    await opening(item.id, freezer, '1');
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE item_id = $1 AND movement_type = 'OPENING'`, [item.id, at(-9, '10:00:00')]);
    expect(await on(-8)).toEqual(['77.00', ['Pizza Freezer', '1.000000', '77.000000', 'DEFAULT']]);
  });

  it('refuses a future or impossible day, unknown parameters and an unknown location', async () => {
    for (const query of [`?as_of=${day(1)}`, '?as_of=2026-02-30', '?status=LOW', '?page=2', '?location_id=x', '?unit=']) {
      const response = await h.call('Owner', 'GET', `${VALUE}${query}`);
      expect([query, response.statusCode, response.json().error]).toEqual([query, 400, 'VALIDATION_ERROR']);
    }
    const unknown = await h.call('Owner', 'GET', `${VALUE}?location_id=${randomUUID()}`);
    expect([unknown.statusCode, unknown.json().error]).toEqual([404, 'LOCATION_NOT_FOUND']);
  });

  it('needs both permissions; another branch sees nothing; a Kitchen login sees only its kitchen set', async () => {
    for (const who of ['StockOnly', 'CostOnly']) {
      for (const url of [VALUE, `${VALUE}/export.csv`]) expect((await h.call(who, 'GET', url)).statusCode).toBe(403);
    }
    expect((await h.app.inject({ method: 'GET', url: VALUE })).statusCode).toBe(401);
    expect((await h.call('Manager', 'GET', VALUE)).statusCode).toBe(200);
    expect(await report('', 'Elsewhere')).toMatchObject({ lines: [], summary: { total_value: '0.00', lines: 0, by_location: [] } });
    expect((await h.call('Elsewhere', 'GET', `${VALUE}?location_id=${store}`)).statusCode).toBe(404);
    const cook = await report('', 'Cook');
    expect(cook.lines.length).toBeGreaterThan(0);
    expect(cook.lines.every((l: Json) => [kitchen, freezer].includes(l.location_id))).toBe(true);
    expect((await h.call('Cook', 'GET', `${VALUE}?location_id=${store}`)).statusCode).toBe(404);
  });

  it('the CSV has the same lines, and no text runs as a formula', async () => {
    const { item, line } = await product({}, `=1+1 ${randomUUID().slice(0, 8)}`);
    await receive([line('2', '50')]);
    await send(store, kitchen, item.id, '1');
    const response = await h.ok('Owner', 'GET', `${VALUE}/export.csv${of(item)}`);
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="stock-value.csv"');
    expect(response.body.split('\r\n')).toEqual([
      '\ufeffitem_code,item_name,category,location,status,quantity,unit,rate,rate_source,value,sold,transferred,adjusted,wasted',
      `${item.item_code},'${item.item_name},,Main Store,IN_STOCK,1.000000,KG,50.000000,AVERAGE,50.00,0.000000,1.000000,0.000000,0.000000`,
      `${item.item_code},'${item.item_name},,Main Store -> Pizza,IN_TRANSIT,1.000000,KG,50.000000,AVERAGE,50.00,,,,`,
      '',
    ]);
  });
});

describe('Stock value: more lines than one report holds', () => {
  it('answers 400 STOCK_REPORT_TOO_LARGE, never a cut total; a filter brings it back', async () => {
    const { item } = await product();
    const word = `Bulk${randomUUID().slice(0, 8)}`;
    await raw(`INSERT INTO item_master (id, item_code, item_name, primary_item_type, base_uom_id, brand, branch_id)
      SELECT gen_random_uuid(), $2 || n, $2 || ' ' || n, primary_item_type, base_uom_id, brand, branch_id FROM item_master, generate_series(1, 2501) n WHERE id = $1`, [item.id, word]);
    await raw(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta)
      SELECT gen_random_uuid(), im.id, l.id, 'OPENING', 1 FROM item_master im, unnest($2::uuid[]) AS l(id) WHERE im.item_name LIKE $1 || ' %'`, [word, [store, kitchen]]);
    for (const url of [VALUE, `${VALUE}/export.csv`]) {
      const response = await h.call('Owner', 'GET', `${url}?search=${word}`);
      expect([response.statusCode, response.json().error]).toEqual([400, 'STOCK_REPORT_TOO_LARGE']);
    }
    expect((await report(`?search=${word}&location_id=${store}`)).lines).toHaveLength(2501);
  });
});

describe('Average cost history', () => {
  it('receipts and a return, newest first, with document, rate, location and user; the item page names the return', async () => {
    const { item, line } = await product();
    const bill = { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' };
    const first = await post('Manager', '/api/inventory/receipts', { supplier_id: supplierId, location_id: store, receipt_date: today, lines: [line('10', '100')], bill });
    const second = await post('Owner', '/api/inventory/receipts', { supplier_id: supplierId, location_id: kitchen, receipt_date: today, lines: [line('10', '200')], bill });
    const giveBack = await post('Owner', '/api/inventory/purchase-returns', {
      receipt_id: second.id, lines: [{ goods_receipt_line_id: second.lines[0].id, pack_quantity: '5', reason: 'Damaged' }],
    }, 201, { 'idempotency-key': `k61-${keyNo += 1}` });
    const rows: Json[] = await get('Owner', `${HISTORY}${of(item)}`);
    expect(rows.map(r => [r.source, r.receipt_id, r.gr_number, r.return_number, r.location_name, r.stock_before, r.avg_before, r.quantity, r.unit_rate, r.avg_after])).toEqual([
      ['PURCHASE_RETURN', second.id, second.bill.gr_number, giveBack.return_number, 'Pizza', '20.000000', '150.000000', '-5.000000', '200.000000', '133.333333'],
      ['RECEIPT', second.id, second.bill.gr_number, null, 'Pizza', '10.000000', '100.000000', '10.000000', '200.000000', '150.000000'],
      ['RECEIPT', first.id, first.bill.gr_number, null, 'Main Store', '0.000000', null, '10.000000', '100.000000', '100.000000'],
    ]);
    expect(rows[2]).toMatchObject({ item_code: item.item_code, item_name: item.item_name, base_uom: 'KG', receipt_date: today, actor_id: h.users.Manager!.id, actor_name: 'Manager Person' });
    // Filters.
    const ids = async (query: string) => (await get('Owner', `${HISTORY}${of(item)}${query}`)).map((r: Json) => r.id);
    expect(await ids(`&location_id=${store}`)).toEqual([rows[2]!.id]);
    expect(await ids('&source=PURCHASE_RETURN')).toEqual([rows[0]!.id]);
    expect(await ids(`&user_id=${h.users.Manager!.id}`)).toEqual([rows[2]!.id]);
    expect(await ids(`&user_id=${h.users.Manager!.id.toUpperCase()}`)).toEqual([rows[2]!.id]);
    expect(await ids(`&date_from=${today}&date_to=${today}`)).toHaveLength(3);
    expect(await ids(`&date_from=${day(1)}`)).toEqual([]);
    expect(await ids(`&date_to=${day(-1)}`)).toEqual([]);
    expect((await get('Owner', `${HISTORY}/users`)).map((u: Json) => u.name)).toEqual(expect.arrayContaining(['Manager Person']));
    // Paging.
    const page = await h.ok('Owner', 'GET', `${HISTORY}${of(item)}&limit=2`);
    expect(page.json().map((r: Json) => r.id)).toEqual([rows[0]!.id, rows[1]!.id]);
    const rest = await h.ok('Owner', 'GET', `${HISTORY}${of(item)}&limit=2&cursor=${page.headers['x-next-cursor']}`);
    expect(rest.json().map((r: Json) => r.id)).toEqual([rows[2]!.id]);
    expect(rest.headers['x-next-cursor']).toBeUndefined();
    // CSV = the same rows.
    const csv = (await h.ok('Owner', 'GET', `${HISTORY}/export.csv${of(item)}`)).body.split('\r\n');
    expect(csv).toHaveLength(5);
    expect(csv[1]).toContain(`,${giveBack.return_number},`);
    expect(csv[1]).toContain('Pizza,20.000000,150.000000,-5.000000,200.000000,133.333333,');
    // The Item page's history (4.1 5.3) reads the same rows.
    const perItem = await get('Owner', `/api/inventory/items/${item.id}/cost-history`);
    expect(perItem.map((r: Json) => [r.id, r.source, r.return_number, r.receipt_date])).toEqual([
      [rows[0]!.id, 'PURCHASE_RETURN', giveBack.return_number, null], [rows[1]!.id, 'RECEIPT', null, today], [rows[2]!.id, 'RECEIPT', null, today],
    ]);
    expect(perItem[0].supplier_name).toBe(rows[0]!.supplier_name);
  });

  it('a day runs from 12 to 12 in Karachi (PKQ-164)', async () => {
    const { item, line } = await product();
    await receive([line('1', '10')]);
    const shift = (time: string) => raw('UPDATE item_cost_history SET created_at = $2 WHERE item_id = $1', [item.id, time]);
    const on = async (d: string) => (await get('Owner', `${HISTORY}${of(item)}&date_from=${d}&date_to=${d}`)).length;
    await shift(`${day(-2)}T23:59:59.999999+05:00`);
    expect([await on(day(-2)), await on(day(-1))]).toEqual([1, 0]);
    await shift(`${day(-1)}T00:00:00+05:00`);
    // The file shows the same day as the report, not the UTC day before.
    expect((await h.ok('Owner', 'GET', `${HISTORY}/export.csv${of(item)}`)).body.split('\r\n')[1]).toMatch(new RegExp(`^${day(-1)} 00:00:00,RECEIPT,`));
    expect([await on(day(-2)), await on(day(-1))]).toEqual([0, 1]);
  });

  it('needs item.cost.view; GR number only with purchase.view; branch and Kitchen scope; strict query', async () => {
    for (const url of [HISTORY, `${HISTORY}/export.csv`, `${HISTORY}/users`]) expect((await h.call('StockOnly', 'GET', url)).statusCode).toBe(403);
    const rows: Json[] = await get('CostOnly', HISTORY);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(r => !('gr_number' in r))).toBe(true);
    const csv = (await h.ok('CostOnly', 'GET', `${HISTORY}/export.csv`)).body;
    expect(csv).not.toMatch(/GR-\d{6}/);
    expect(await get('Elsewhere', HISTORY)).toEqual([]);
    expect(await get('Elsewhere', `${HISTORY}/users`)).toEqual([]);
    const cook: Json[] = await get('Cook', HISTORY);
    expect(cook.length).toBeGreaterThan(0);
    expect(cook.every(r => [kitchen, freezer].includes(r.location_id))).toBe(true);
    expect((await h.call('Cook', 'GET', `${HISTORY}?location_id=${store}`)).statusCode).toBe(404);
    expect((await h.call('Owner', 'GET', `${HISTORY}/users?x=1`)).statusCode).toBe(400);
    for (const query of [`?date_from=${today}&date_to=${day(-1)}`, '?source=SALE', '?cursor=abc', '?x=1', '?user_id=1']) {
      expect([query, (await h.call('Owner', 'GET', `${HISTORY}${query}`)).statusCode]).toEqual([query, 400]);
    }
  });
});
