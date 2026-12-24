import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir slice 6.7 (docs/engineering/mahir-6.7-purchase-reports-contract.md 4), on real PostgreSQL through the real login and HTTP:
 * the Purchase reports, Item wise, Supplier wise and Date wise. A receipt "from before 4.2" (no bill) is made by taking the bill away
 * as the schema owner (disposable test schema only).
 */
const h = createHarness('mahir67');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
const REPORT = '/api/inventory/reports/purchases';
let store = '';
let kitchen = '';
let today = '';
let keyNo = 0;

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = {}) => (await h.ok(who, 'POST', url, body, status, headers)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const zero = { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' };

async function product(name: string, factor = '1', extra: Json = {}) {
  const item = await post('Owner', '/api/inventory/items', { item_name: name, primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...extra });
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: factor });
  return { item, line: (pack_quantity: string, rate: string) => ({ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity, rate }) };
}
const receive = (supplier: string, location: string, date: string, lines: Json[], bill: Json = zero) =>
  post('Owner', '/api/inventory/receipts', { supplier_id: supplier, location_id: location, receipt_date: date, lines, bill });
const giveBack = (receipt: Json, index: number, packs: string) => post('Owner', '/api/inventory/purchase-returns', {
  receipt_id: receipt.id, lines: [{ goods_receipt_line_id: receipt.lines[index].id, pack_quantity: packs, reason: 'Kharab' }],
}, 201, { 'idempotency-key': `k67-${keyNo += 1}` });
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
  store = (await post('Owner', '/api/inventory/locations', { name: 'Main Store', location_type: 'STORE' })).id;
  kitchen = (await post('Owner', '/api/inventory/locations', { name: 'Pizza', location_type: 'KITCHEN' })).id;
  await h.addUser('NoReceipt', 'MANAGER', { overrides: [['receipt.view', 'DENY']] });
  await h.addUser('NoPurchase', 'MANAGER', { overrides: [['purchase.view', 'DENY']] });
  // receipt.view and purchase.view need what they show (permissions.ts): supplier, item, location, pack, brand and unit views.
  await h.addUser('Cook', 'KITCHEN', { kitchen, overrides: ['receipt.view', 'purchase.view', 'supplier.view', 'item.view', 'location.view', 'pack_variant.view', 'brand.view', 'uom.view']
    .map(code => [code, 'GRANT'] as [string, 'GRANT']) });
  await h.addUser('Elsewhere', 'OWNER', { branch: 'branch-two' });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

/**
 * The known set: two suppliers, item X (pack = 1 kg) and item Y (pack = 5 kg, rates per pack).
 *   day −2  R1 Alpha, store:   X 1 @ 10.005, Y 2 @ 500 (base 10 kg at 100); bill discount 5, tax 10, charges 3
 *   day −1  R2 Alpha, kitchen: X 1 @ 10.005
 *           R3 Bravo, store:   X 4 @ 12
 *           R4 Bravo, store:   Y 1 @ 600 (base 5 kg at 120), its bill taken away (a receipt from before 4.2)
 *   today   returns: R3 X 1 pack, R1 Y 1 pack (with its discount and tax share)
 */
let word = '';
let alpha = '';
let bravo = '';
let category = '';
let X: Json;
let Y: Json;
let R1: Json;
let R2: Json;
let backX: Json;
let backY: Json;
let lineX: (packs: string, rate: string) => Json;
const query = (extra = '', from = day(-2), to = today) => `?date_from=${from}&date_to=${to}&search=${word}${extra}`;

describe('Purchase reports (D-1..D-7)', () => {
  beforeAll(async () => {
    word = `Buy${randomUUID().slice(0, 8)}`;
    alpha = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Alpha'), type: 'CREDIT' })).id;
    bravo = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Bravo'), type: 'CREDIT' })).id;
    category = (await post('Owner', '/api/inventory/item-categories', { name: uniq('Cat') })).id;
    const x = await product(`${word} Xmaida`, '1', { category_id: category });
    const y = await product(`${word} Yoil`, '5');
    X = x.item;
    lineX = x.line;
    Y = y.item;
    R1 = await receive(alpha, store, day(-2), [x.line('1', '10.005'), y.line('2', '500')], { ...zero, discount_value: '5', tax_amount: '10', other_charges: '3' });
    R2 = await receive(alpha, kitchen, day(-1), [x.line('1', '10.005')]);
    const R3 = await receive(bravo, store, day(-1), [x.line('4', '12')]);
    const R4 = await receive(bravo, store, day(-1), [y.line('1', '600')]);
    await raw('DELETE FROM purchase_bill_line WHERE purchase_bill_id IN (SELECT id FROM purchase_bill WHERE goods_receipt_id = $1)', [R4.id]);
    await raw('DELETE FROM purchase_bill WHERE goods_receipt_id = $1', [R4.id]);
    backX = await giveBack(R3, 0, '1');
    backY = await giveBack(R1, 1, '1');
  }, 120_000);

  it('Item wise: bought, returned, Rs summed exactly and rounded at the end, average, lowest and highest rate, receipts, suppliers; cards', async () => {
    const r = await get('Owner', `${REPORT}${query()}`);
    expect(r).toMatchObject({ date_from: day(-2), date_to: today, view: 'ITEM' });
    expect(backX.goods_amount).toBe('12.00');
    const returnedY = backY.goods_amount as string;
    expect(r.rows).toEqual([
      { item_id: X.id, item_code: X.item_code, item_name: X.item_name, category_name: expect.any(String), base_uom: 'KG',
        bought_quantity: '6.000000', returned_quantity: '1.000000', bought_value: '68.01', returned_value: '12.00', net_value: '56.01',
        average_rate: '11.335000', lowest_rate: '10.005000', highest_rate: '12.000000', receipts: 3, suppliers: 2 },
      { item_id: Y.id, item_code: Y.item_code, item_name: Y.item_name, category_name: null, base_uom: 'KG',
        bought_quantity: '15.000000', returned_quantity: '5.000000', bought_value: '1600.00', returned_value: returnedY,
        net_value: (1600 - Number(returnedY)).toFixed(2), average_rate: '106.666667', lowest_rate: '100.000000', highest_rate: '120.000000', receipts: 2, suppliers: 2 },
    ]);
    // 10.005 + 10.005 + 48 + 1000 + 600 = 1668.01 exactly (each line rounded first would give 1668.02).
    expect(r.totals).toEqual({ bought_value: '1668.01', returned_value: (12 + Number(returnedY)).toFixed(2),
      net_value: (1668.01 - 12 - Number(returnedY)).toFixed(2), receipts: 4, suppliers: 2, returns: 2 });
  });

  it('Supplier wise: each supplier and its items', async () => {
    const r = await get('Owner', `${REPORT}${query('&view=SUPPLIER')}`);
    const returnedY = backY.goods_amount as string;
    expect(r.view).toBe('SUPPLIER');
    expect(r.rows.map((s: Json) => [s.supplier_id, s.bought_value, s.returned_value, s.net_value])).toEqual([
      [alpha, '1020.01', returnedY, (1020.01 - Number(returnedY)).toFixed(2)],
      [bravo, '648.00', '12.00', '636.00'],
    ]);
    expect(r.rows.map((s: Json) => s.items.map((i: Json) => [i.item_id, i.bought_quantity, i.average_rate, i.bought_value, i.returned_value]))).toEqual([
      [[X.id, '2.000000', '10.005000', '20.01', '0.00'], [Y.id, '10.000000', '100.000000', '1000.00', returnedY]],
      [[X.id, '4.000000', '12.000000', '48.00', '12.00'], [Y.id, '5.000000', '120.000000', '600.00', '0.00']],
    ]);
    expect(r.totals).toMatchObject({ bought_value: '1668.01', receipts: 4, suppliers: 2, returns: 2 });
  });

  it('Date wise: per day the receipts, items Rs and their bills; a receipt without a bill; returns on their own day after discount and tax', async () => {
    const r = await get('Owner', `${REPORT}${query('&view=DATE')}`);
    const back = (Number(backX.return_value) + Number(backY.return_value)).toFixed(2);
    expect(R1.bill.bill_total).toBe('1018.01');
    expect(r.rows).toEqual([
      { day: day(-2), receipts: 1, unbilled_receipts: 0, items_value: '1010.01', discount: '5.00', tax: '10.00', charges: '3.00', bill_total: '1018.01',
        returned_value: '0.00', net_value: '1018.01' },
      { day: day(-1), receipts: 3, unbilled_receipts: 1, items_value: '658.01', discount: '0.00', tax: '0.00', charges: '0.00',
        bill_total: (Number(R2.bill.bill_total) + 48).toFixed(2), returned_value: '0.00', net_value: (Number(R2.bill.bill_total) + 48).toFixed(2) },
      { day: today, receipts: 0, unbilled_receipts: 0, items_value: '0.00', discount: '0.00', tax: '0.00', charges: '0.00', bill_total: '0.00',
        returned_value: back, net_value: (-Number(back)).toFixed(2) },
    ]);
    const billed = 1018.01 + Number(R2.bill.bill_total) + 48;
    expect(r.totals).toEqual({ receipts: 4, unbilled_receipts: 1, items_value: '1668.01', discount: '5.00', tax: '10.00', charges: '3.00',
      bill_total: billed.toFixed(2), returned_value: back, net_value: (billed - Number(back)).toFixed(2), returns: 2 });
    expect(Number(backY.return_value)).not.toBe(Number(backY.goods_amount));
  });

  it('a return counts on its own day: a range before it shows none; a receipt counts on its receipt date, not its entry time', async () => {
    const before = await get('Owner', `${REPORT}${query('', day(-2), day(-1))}`);
    expect(before.rows.map((x: Json) => [x.returned_quantity, x.returned_value])).toEqual([['0.000000', '0.00'], ['0.000000', '0.00']]);
    expect(before.totals).toMatchObject({ returned_value: '0.00', returns: 0 });
    const first = await get('Owner', `${REPORT}${query('&view=DATE', day(-2), day(-2))}`);
    expect(first.rows.map((x: Json) => [x.day, x.receipts])).toEqual([[day(-2), 1]]);
    const now = await get('Owner', `${REPORT}${query('', today, today)}`);
    expect(now.rows.map((x: Json) => [x.bought_value, x.returned_value, x.receipts])).toEqual([['0.00', '12.00', 0], ['0.00', backY.goods_amount, 0]]);
  });

  it('filters: supplier, location (a return follows its own), category (a bill only partly in it counts with its lines\' shares), search', async () => {
    const ofBravo = await get('Owner', `${REPORT}${query(`&supplier_id=${bravo}`)}`);
    expect(ofBravo.rows.map((x: Json) => [x.item_id, x.bought_value, x.returned_value])).toEqual([[X.id, '48.00', '12.00'], [Y.id, '600.00', '0.00']]);
    const inKitchen = await get('Owner', `${REPORT}${query(`&location_id=${kitchen}`)}`);
    expect(inKitchen.rows.map((x: Json) => [x.item_id, x.bought_value, x.returned_value])).toEqual([[X.id, '10.01', '0.00']]);
    const ofCategory = await get('Owner', `${REPORT}${query(`&category_id=${category}`)}`);
    expect(ofCategory.rows.map((x: Json) => x.item_id)).toEqual([X.id]);
    const share = (await h.admin.query(`SELECT discount_share::text AS d, tax_share::text AS t, charges_share::text AS c FROM purchase_bill_line
      WHERE goods_receipt_line_id = $1`, [R1.lines[0].id])).rows[0];
    const part = (await h.admin.query('SELECT round(10.005 - $1::numeric + $2::numeric + $3::numeric, 2)::text AS t', [share.d, share.t, share.c])).rows[0].t;
    const days = await get('Owner', `${REPORT}${query(`&category_id=${category}&view=DATE`, day(-2), day(-2))}`);
    expect(days.rows[0]).toMatchObject({ items_value: '10.01', discount: share.d, tax: share.t, charges: share.c, bill_total: part });
    expect(Number(part)).toBeLessThan(Number(R1.bill.bill_total));
    expect((await get('Owner', `${REPORT}${query()}`.replace(word, Y.item_code))).rows.map((x: Json) => x.item_id)).toEqual([Y.id]);
    expect((await get('Owner', `${REPORT}${query(`&supplier_id=${randomUUID()}`)}`)).rows).toEqual([]);
  });

  it('CSV holds the same rows as the JSON, per view', async () => {
    const item = await get('Owner', `${REPORT}${query()}`);
    const lines = async (extra: string) => (await h.ok('Owner', 'GET', `${REPORT}/export.csv${query(extra)}`)).body.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean);
    const csv = await lines('');
    expect(csv[0]).toBe('item_code,item_name,category,unit,bought,returned,bought_rs,returned_rs,net_rs,average_rate,lowest_rate,highest_rate,receipts,suppliers');
    expect(csv.slice(1).map(line => line.split(',').slice(4))).toEqual(item.rows.map((x: Json) => [x.bought_quantity, x.returned_quantity, x.bought_value,
      x.returned_value, x.net_value, x.average_rate, x.lowest_rate, x.highest_rate, String(x.receipts), String(x.suppliers)]));
    const bySupplier = await lines('&view=SUPPLIER');
    expect(bySupplier[0]).toBe('supplier,item_code,item_name,unit,bought,average_rate,bought_rs,returned_rs');
    expect(bySupplier).toHaveLength(5);
    const byDay = await get('Owner', `${REPORT}${query('&view=DATE')}`);
    const dayCsv = await lines('&view=DATE');
    expect(dayCsv[0]).toBe('day,receipts,unbilled_receipts,items_rs,discount,tax,charges,bill_total,returns_rs,net_rs');
    expect(dayCsv.slice(1)).toEqual(byDay.rows.map((x: Json) => [x.day, x.receipts, x.unbilled_receipts, x.items_value, x.discount, x.tax, x.charges,
      x.bill_total, x.returned_value, x.net_value].join(',')));
  });

  it('strict query and range limits; each of the two permissions; other branch; Kitchen scope', async () => {
    for (const q of [`date_from=${day(0)}&date_to=${day(1)}`, `date_from=${day(-1)}&date_to=${day(-2)}`, `date_from=${day(-400)}&date_to=${day(0)}`,
      `date_from=${day(0)}`, `date_from=${day(0)}&date_to=${day(0)}&x=1`, `date_from=${day(0)}&date_to=${day(0)}&view=LOCATION`,
      `date_from=${day(0)}&date_to=${day(0)}&supplier_id=nope`]) {
      expect([q, (await h.call('Owner', 'GET', `${REPORT}?${q}`)).statusCode]).toEqual([q, 400]);
    }
    expect((await h.call('Owner', 'GET', `${REPORT}?date_from=${day(-365)}&date_to=${today}`)).statusCode).toBe(200);
    for (const who of ['NoReceipt', 'NoPurchase']) for (const url of [REPORT, `${REPORT}/export.csv`]) {
      expect([who, url, (await h.call(who, 'GET', `${url}${query()}`)).statusCode]).toEqual([who, url, 403]);
    }
    for (const view of ['ITEM', 'SUPPLIER', 'DATE']) {
      const other = await get('Elsewhere', `${REPORT}${query(`&view=${view}`)}`);
      expect(other.rows).toEqual([]);
    }
    expect((await get('Elsewhere', `${REPORT}?date_from=${day(-2)}&date_to=${today}&view=DATE`)).rows).toEqual([]);
    expect((await h.call('Elsewhere', 'GET', `${REPORT}${query(`&location_id=${store}`)}`)).statusCode).toBe(404);
    expect((await h.call('Cook', 'GET', `${REPORT}${query(`&location_id=${store}`)}`)).statusCode).toBe(404);
    const cook = await get('Cook', `${REPORT}${query()}`);
    expect(cook.rows.map((x: Json) => [x.item_id, x.bought_value, x.returned_value])).toEqual([[X.id, '10.01', '0.00']]);
    expect(cook.totals).toMatchObject({ receipts: 1, returns: 0 });
  });

  it('a receipt and a return of another branch never count, even for an item the filters would let through', async () => {
    const before = await Promise.all(['ITEM', 'SUPPLIER', 'DATE'].map(view => get('Owner', `${REPORT}${query(`&view=${view}`)}`)));
    // Written as the schema owner with the guards off: another branch's location, our item X and supplier Alpha (disposable schema only).
    const place = (await post('Elsewhere', '/api/inventory/locations', { name: uniq('Far Store'), location_type: 'STORE' })).id;
    const receipt = randomUUID();
    const line = randomUUID();
    const pack = lineX('3', '50');
    await raw('INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date) VALUES ($1, $2, $3, $4)', [receipt, alpha, place, day(-1)]);
    await raw(`INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor, base_quantity,
      rate, purchase_record_id, stock_movement_id) VALUES ($1, $2, 1, $3, $4, $5, 3, 1, 3, 50, $6, $7)`,
    [line, receipt, X.id, pack.brand_id, pack.pack_variant_id, randomUUID(), randomUUID()]);
    const back = randomUUID();
    await raw(`INSERT INTO purchase_return (id, branch_id, return_number, goods_receipt_id, purchase_bill_id, supplier_id, location_id, return_date,
      goods_amount, discount_amount, tax_amount, return_value, created_by, created_role, request_key, request_hash)
      VALUES ($1, 'branch-two', 999999, $2, $3, $4, $5, $6, 50, 0, 0, 50, $7, 'OWNER', 'k67-far', $8)`,
    [back, receipt, randomUUID(), alpha, place, today, h.users.Elsewhere!.id, '0'.repeat(64)]);
    await raw(`INSERT INTO purchase_return_line (id, purchase_return_id, branch_id, line_no, goods_receipt_line_id, item_id, pack_quantity, base_quantity,
      goods_amount, discount_amount, tax_amount, return_value, cost_value, reason, stock_movement_id)
      VALUES ($1, $2, 'branch-two', 1, $3, $4, 1, 1, 50, 0, 0, 50, 50, 'Kharab', $5)`, [randomUUID(), back, line, X.id, randomUUID()]);
    // The same filters would take both in (item X by its name, supplier Alpha, days in range): only the branch keeps them out.
    const after = await Promise.all(['ITEM', 'SUPPLIER', 'DATE'].map(view => get('Owner', `${REPORT}${query(`&view=${view}`)}`)));
    expect(after).toEqual(before);
    expect((await get('Owner', `${REPORT}${query(`&supplier_id=${alpha}&view=DATE`, day(-1), today)}`)).totals).toMatchObject({ receipts: 1, returns: 1 });
  });
});
