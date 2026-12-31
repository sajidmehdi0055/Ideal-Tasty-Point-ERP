import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { PgPurchaseBillRepository } from '../../src/inventory/persistence/pg-purchase-bill-repository.js';
import { karachiMonthStart } from '../../src/inventory/domain/calendar-date.js';

/**
 * Mahir parity slice 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 9 "Allocation" and "API"), on real
 * PostgreSQL through the real login and HTTP: the bill computed and written in the receipt transaction (D-1..D-5),
 * allocation and remainder (D-3), landed cost into the weighted average (D-4, PKQ-118: tax not in cost), idempotent
 * replay, the permission matrix (D-8), the bills list, its summary and the supplier balance (5.3), branch isolation
 * and the GR number counter under parallel receipts.
 */
const h = createHarness('mahir42');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
let supplierId = '';
let supplier2 = '';
let store = '';
let today = '';
let bank = '';

const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();

/** An item (base KG) with a brand and a TIN pack of `factor` kg. */
async function product(factor = '1', who = 'Owner') {
  const item = await post(who, '/api/inventory/items', { item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post(who, '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post(who, '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: factor });
  return { item, line: (pack_quantity: string, rate: string) => ({ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity, rate }) };
}
const body = (lines: Json[], bill?: Json, extra: Json = {}) => ({
  supplier_id: supplierId, location_id: store, receipt_date: today, lines, ...(bill ? { bill } : {}), ...extra,
});
const receive = (lines: Json[], bill?: Json, who = 'Owner', extra: Json = {}, headers: Record<string, string> = {}) =>
  h.ok(who, 'POST', '/api/inventory/receipts', body(lines, bill, extra), 201, headers).then(r => r.json());
const refused = async (lines: Json[], bill: Json, who = 'Owner') => {
  const response = await h.call(who, 'POST', '/api/inventory/receipts', body(lines, bill));
  return { status: response.statusCode, body: response.json() };
};
const zero = { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' };
/** Slice 10.4a: the money given at receiving, in one part. */
const given = (amount: string, method: string): Json => ({ amount_paid: amount, payments: [{ amount, method,
  ...(method === 'CASH' ? { cash_from: 'COUNTER' } : { account_id: bank, reference: uniq('REF') }) }] });
const shares = (receipt: Json) => receipt.lines.map((l: Json) => [l.bill_shares.discount_share, l.bill_shares.tax_share, l.bill_shares.charges_share]);
const avgOf = async (itemId: string) => (await h.admin.query('SELECT avg_cost::text AS a FROM item_cost WHERE item_id = $1', [itemId])).rows[0]?.a ?? null;
const lines3 = async (rates: string[]) => {
  const items = [];
  for (const rate of rates) items.push((await product()).line('1', rate));
  return items;
};

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  // D-8: a Store Keeper with receipt.create only (no purchase.view) and one with purchase.view.
  const keeper = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view', 'pack_variant.view', 'brand.view', 'uom.view'];
  await h.addUser('Keeper', 'STORE_KEEPER', { overrides: keeper.map(code => [code, 'GRANT'] as [string, 'GRANT']) });
  await h.addUser('Buyer', 'STORE_KEEPER', { overrides: [...keeper, 'purchase.view'].map(code => [code, 'GRANT'] as [string, 'GRANT']) });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  bank = (await post('Owner', '/api/pos/payment-methods', { name: uniq('Bank'), kind: 'BANK', reference_required: true, account_no: '0123-4567890-01', sort_order: 5 })).id;
  supplierId = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
  supplier2 = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Second Supplier'), type: 'CREDIT' })).id;
  store = (await post('Owner', '/api/inventory/locations', { name: uniq('Main Store'), location_type: 'STORE' })).id;
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('allocation (D-2, D-3): each component by line amount, remainder to the largest line (tie: lowest line no)', () => {
  it('3 lines 100 / 200 / 300, discount 10 -> 1.67 / 3.33 / 5.00; total 590', async () => {
    const receipt = await receive(await lines3(['100', '200', '300']), { ...zero, discount_value: '10' });
    expect(shares(receipt).map((s: string[]) => s[0])).toEqual(['1.67', '3.33', '5.00']);
    expect(receipt.lines.map((l: Json) => l.amount)).toEqual(['100.000000', '200.000000', '300.000000']);
    expect(receipt.lines.map((l: Json) => l.bill_shares.landed_amount)).toEqual(['98.330000', '196.670000', '295.000000']);
    expect(receipt.bill).toMatchObject({ items_amount: '600.000000', discount_amount: '10.00', bill_total: '590.00', payment_status: 'UNPAID',
      balance: '590.00', amount_paid: '0.00', payments: [], files: [] });
    expect(receipt.bill.gr_number).toMatch(/^GR-\d{6}$/);
  });

  it('lines 100 / 100 / 200, tax 1 -> 0.25 / 0.25 / 0.50; tax is not in the landed amount', async () => {
    const receipt = await receive(await lines3(['100', '100', '200']), { ...zero, tax_amount: '1' });
    expect(shares(receipt).map((s: string[]) => s[1])).toEqual(['0.25', '0.25', '0.50']);
    expect(receipt.lines.map((l: Json) => l.bill_shares.landed_amount)).toEqual(['100.000000', '100.000000', '200.000000']);
    expect(receipt.bill.bill_total).toBe('401.00');
  });

  it('3 equal lines, charges 1 -> 0.34 / 0.33 / 0.33 (tie: lowest line no)', async () => {
    const receipt = await receive(await lines3(['100', '100', '100']), { ...zero, other_charges: '1' });
    expect(shares(receipt).map((s: string[]) => s[2])).toEqual(['0.34', '0.33', '0.33']);
    expect(receipt.lines[0].bill_shares.landed_amount).toBe('100.340000');
  });

  it('2 lines 50 / 250, discount 1 -> 0.17 / 0.83 (the sum is the discount); discount % of the items amount', async () => {
    const receipt = await receive(await lines3(['50', '250']), { ...zero, discount_value: '1' });
    expect(shares(receipt).map((s: string[]) => s[0])).toEqual(['0.17', '0.83']);
    const percent = await receive(await lines3(['333.33', '666.67']), { ...zero, discount_type: 'PERCENT', discount_value: '12.5' });
    // round(1000 × 12.5 ÷ 100, 2) = 125.00; 41.67 / 83.33 (sum 125.00).
    expect(percent.bill).toMatchObject({ discount_type: 'PERCENT', discount_value: '12.50', discount_amount: '125.00', bill_total: '875.00' });
    expect(shares(percent).map((s: string[]) => s[0])).toEqual(['41.67', '83.33']);
  });

  it('refusals: 400 INVALID_BILL with the reason, nothing written', async () => {
    const before = await h.count('SELECT count(*) AS n FROM goods_receipt');
    const two = await lines3(['100', '200']);
    expect(await refused(two, { ...zero, discount_value: '300' })).toMatchObject({ status: 400, body: { error: 'INVALID_BILL', reason: 'DISCOUNT_NOT_BELOW_ITEMS' } });
    expect(await refused(two, { ...zero, discount_type: 'PERCENT', discount_value: '100' })).toMatchObject({ status: 400, body: { reason: 'DISCOUNT_NOT_BELOW_ITEMS' } });
    expect(await refused(two, { ...zero, discount_type: 'PERCENT', discount_value: '100.01' })).toMatchObject({ status: 400, body: { reason: 'PERCENT_OVER_100' } });
    expect(await refused(two, { ...zero, ...given('300.01', 'CASH') })).toMatchObject({ status: 400, body: { reason: 'PAID_OVER_TOTAL' } });
    expect(await refused(two, { ...zero, amount_paid: '10' })).toMatchObject({ status: 400, body: { reason: 'PARTS_NOT_EQUAL' } });
    expect(await refused(two, { ...zero, payments: given('5', 'BANK').payments })).toMatchObject({ status: 400, body: { reason: 'PARTS_NOT_EQUAL' } });
    // 0.01 and 1000, discount 1000 (below the items 1000.01): line 1's share round(0.0099…, 2) = 0.01 leaves it at 0.
    const small = await lines3(['0.01', '1000']);
    const notPositive = await refused(small, { ...zero, discount_value: '1000' });
    expect(notPositive).toMatchObject({ status: 400, body: { error: 'INVALID_BILL', reason: 'LINE_NOT_POSITIVE', line_no: 1 } });
    expect((await refused(two, { ...zero, discount_value: '1.234' })).body.error).toBe('VALIDATION_ERROR');
    expect((await refused(two, { ...zero, extra: '1' })).body.error).toBe('VALIDATION_ERROR');
    expect(await h.count('SELECT count(*) AS n FROM goods_receipt')).toBe(before);
  });

  it('payment at receiving (D-5): PARTLY and PAID with a method; balance = total − paid', async () => {
    const partly = await receive(await lines3(['500']), { ...zero, ...given('200', 'CHEQUE') });
    expect(partly.bill).toMatchObject({ bill_total: '500.00', amount_paid: '200.00', payments: [{ part_no: 1, amount: '200.00', method: 'CHEQUE', state: 'CHEQUE_TO_CLEAR' }], payment_status: 'PARTLY', balance: '300.00' });
    const paid = await receive(await lines3(['500']), { ...zero, tax_amount: '20', ...given('520', 'CARD') });
    expect(paid.bill).toMatchObject({ bill_total: '520.00', payment_status: 'PAID', balance: '0.00' });
  });
});

describe('landed cost into the weighted average (D-4, PKQ-118)', () => {
  it('stock 10 @ 50, receive 10 @ 70 with charges 100 -> landed 80 -> avg 65; rate history keeps 70', async () => {
    const p = await product('10');
    await receive([p.line('1', '500')]);
    expect(await avgOf(p.item.id)).toBe('50.000000');
    const second = await receive([p.line('1', '700')], { ...zero, other_charges: '100' });
    expect(second.lines[0].bill_shares).toEqual({ discount_share: '0.00', tax_share: '0.00', charges_share: '100.00', landed_amount: '800.000000' });
    expect(second.lines[0].cost).toEqual({ unit_rate: '80.000000', avg_before: '50.000000', avg_after: '65.000000' });
    expect(second.lines[0].rate).toBe('700.000000');
    expect(await avgOf(p.item.id)).toBe('65.000000');
    expect((await h.admin.query('SELECT rate::text AS r FROM purchase_record WHERE id = $1', [second.lines[0].purchase_record_id])).rows[0].r).toBe('700.000000');
    const rc = await get('Owner', `/api/inventory/purchases/rate-comparison?item_id=${p.item.id}&brand_id=${second.lines[0].brand_id}&pack_variant_id=${second.lines[0].pack_variant_id}`);
    expect(rc.current_rate).toBe('700.000000');
  });

  it('the same with tax 100 -> landed 70 -> avg 60 (tax not in cost)', async () => {
    const p = await product('10');
    await receive([p.line('1', '500')]);
    const second = await receive([p.line('1', '700')], { ...zero, tax_amount: '100' });
    expect(second.lines[0].bill_shares).toEqual({ discount_share: '0.00', tax_share: '100.00', charges_share: '0.00', landed_amount: '700.000000' });
    expect(second.lines[0].cost.avg_after).toBe('60.000000');
    expect(second.bill.bill_total).toBe('800.00');
  });

  it('a discount lowers the cost; a zero bill gives the 4.1 results unchanged', async () => {
    const p = await product('10');
    await receive([p.line('1', '500')]);
    // 700 − 100 = 600 landed -> (500 + 600) / 20 = 55.
    expect((await receive([p.line('1', '700')], { ...zero, discount_value: '100' })).lines[0].cost.avg_after).toBe('55.000000');
    const q = await product('10');
    await receive([q.line('1', '500')]);
    const plain = await receive([q.line('1', '700')]);
    expect(plain.lines[0].cost).toEqual({ unit_rate: '70.000000', avg_before: '50.000000', avg_after: '60.000000' });
    expect(plain.bill).toMatchObject({ discount_amount: '0.00', tax_amount: '0.00', other_charges: '0.00', bill_total: '700.00', payment_status: 'UNPAID' });
  });
});

describe('idempotent replay and the GR number counter', () => {
  it('a replay with the same Idempotency-Key returns the same bill and writes no second one', async () => {
    const lines = await lines3(['150']);
    const bill = { ...zero, other_charges: '5', ...given('155', 'CASH') };
    const first = await receive(lines, bill, 'Owner', {}, { 'idempotency-key': 'bill-replay-1' });
    const again = await receive(lines, bill, 'Owner', {}, { 'idempotency-key': 'bill-replay-1' });
    expect(again).toEqual(first);
    expect(await h.count('SELECT count(*) AS n FROM purchase_bill WHERE goods_receipt_id = $1', [first.id])).toBe(1);
    const changed = await h.call('Owner', 'POST', '/api/inventory/receipts', body(lines, { ...bill, other_charges: '6', ...given('156', 'CASH') }),
      { 'idempotency-key': 'bill-replay-1' });
    expect(changed.statusCode).toBe(409);
  });

  it('two parallel receipts get consecutive GR numbers, no gap, no duplicate', async () => {
    const [a, b] = [await lines3(['10']), await lines3(['20'])];
    const max = async () => Number((await h.admin.query(`SELECT COALESCE(max(bill_number), 0) AS n FROM purchase_bill WHERE branch_id = 'branch-main'`)).rows[0].n);
    const before = await max();
    const results = await Promise.all([receive(a, undefined, 'Owner'), receive(b, undefined, 'Manager'), receive(await lines3(['30']), undefined, 'Buyer')]);
    const numbers = results.map(r => Number(r.bill.gr_number.slice(3))).sort((x, y) => x - y);
    expect(numbers).toEqual([before + 1, before + 2, before + 3]);
    expect((await h.admin.query(`SELECT last_number::int AS n FROM inventory_doc_counter WHERE branch_id = 'branch-main'`)).rows[0].n).toBe(before + 3);
    const all = (await h.admin.query(`SELECT bill_number::int AS n FROM purchase_bill WHERE branch_id = 'branch-main' ORDER BY 1`)).rows.map(r => r.n);
    expect(all).toEqual(Array.from({ length: all.length }, (_, i) => i + 1));
  });

  it('a refused receipt uses no GR number', async () => {
    const before = (await h.admin.query(`SELECT last_number::int AS n FROM inventory_doc_counter WHERE branch_id = 'branch-main'`)).rows[0].n;
    await refused(await lines3(['10']), { ...zero, discount_value: '10' });
    const next = await receive(await lines3(['10']));
    expect(next.bill.gr_number).toBe(`GR-${String(before + 1).padStart(6, '0')}`);
  });
});

describe('permissions (D-8) and branch isolation', () => {
  it('Store Keeper with receipt.create only: saved with a zero bill, no bill keys; 403 with a bill block; 403 on the bills list', async () => {
    const lines = await lines3(['90']);
    const saved = await receive(lines, undefined, 'Keeper');
    expect('bill' in saved).toBe(false);
    expect('bill_shares' in saved.lines[0]).toBe(false);
    expect('cost' in saved.lines[0]).toBe(false);
    expect(saved.lines[0].amount).toBe('90.000000');
    expect((await h.admin.query('SELECT bill_total::text AS t, payment_status FROM purchase_bill WHERE goods_receipt_id = $1', [saved.id])).rows[0])
      .toEqual({ t: '90.00', payment_status: 'UNPAID' });
    const forbidden = await h.call('Keeper', 'POST', '/api/inventory/receipts', body(lines, zero));
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toBe('FORBIDDEN');
    expect('bill' in (await get('Keeper', `/api/inventory/receipts/${saved.id}`))).toBe(false);
    const list = await get('Keeper', '/api/inventory/receipts');
    expect(list.find((r: Json) => r.id === saved.id)).not.toHaveProperty('gr_number');
    expect((await h.call('Keeper', 'GET', '/api/inventory/purchase-bills')).statusCode).toBe(403);
    // The Owner sees the bill of the same receipt.
    expect((await get('Owner', `/api/inventory/receipts/${saved.id}`)).bill.bill_total).toBe('90.00');
    const ownerList = await get('Owner', '/api/inventory/receipts');
    expect(ownerList.find((r: Json) => r.id === saved.id)).toMatchObject({ bill_total: '90.00', payment_status: 'UNPAID', gr_number: expect.stringMatching(/^GR-/) });
  });

  it('Store Keeper with purchase.view types the bill and sees it, but no landed unit cost (item.cost.view)', async () => {
    const saved = await receive(await lines3(['100']), { ...zero, other_charges: '10' }, 'Buyer');
    expect(saved.bill.bill_total).toBe('110.00');
    // Mahir 4.4 (contract 5): the landed share too is item.cost.view only.
    expect(saved.lines[0].bill_shares).toEqual({ discount_share: '0.00', tax_share: '0.00', charges_share: '10.00' });
    expect('cost' in saved.lines[0]).toBe(false);
    expect((await h.ok('Buyer', 'GET', '/api/inventory/purchase-bills')).statusCode).toBe(200);
  });

  it('another branch: receipt and bills not visible (404 / empty), its GR numbers start at 1', async () => {
    const mine = await receive(await lines3(['70']));
    expect((await h.call('Other', 'GET', `/api/inventory/receipts/${mine.id}`)).statusCode).toBe(404);
    const otherList = await get('Other', '/api/inventory/purchase-bills');
    expect(otherList).toEqual([]);
    const otherSupplier = (await post('Other', '/api/inventory/suppliers', { name: uniq('Other Supplier'), type: 'CREDIT' })).id;
    const otherStore = (await post('Other', '/api/inventory/locations', { name: uniq('Other Store'), location_type: 'STORE' })).id;
    const p = await product('1', 'Other');
    const theirs = await post('Other', '/api/inventory/receipts', { supplier_id: otherSupplier, location_id: otherStore, receipt_date: today, lines: [p.line('1', '40')] });
    expect(theirs.bill.gr_number).toBe('GR-000001');
    expect((await get('Owner', '/api/inventory/purchase-bills')).some((r: Json) => r.bill_id === theirs.bill.id)).toBe(false);
    // A receipt into another branch's location is 404 (nothing leaked) even with a bill block.
    const cross = await h.call('Owner', 'POST', '/api/inventory/receipts', { ...body(await lines3(['5']), zero), location_id: otherStore });
    expect(cross.statusCode).toBe(404);
  });
});

describe('bills list (5.3): filters, paging, summary, supplier balance', () => {
  let s2Bills: Json[] = [];
  beforeAll(async () => {
    const a = await receive(await lines3(['1000']), { ...zero, ...given('400', 'BANK') }, 'Owner', { supplier_id: supplier2, supplier_bill_no: 'INV-77' });
    const b = await receive(await lines3(['300']), { ...zero, ...given('300', 'CASH') }, 'Owner', { supplier_id: supplier2 });
    const c = await receive(await lines3(['250']), undefined, 'Owner', { supplier_id: supplier2 });
    s2Bills = [a, b, c];
  });

  it('rows newest first with every column; status, supplier, search and has_files filters', async () => {
    const rows = await get('Owner', `/api/inventory/purchase-bills?supplier_id=${supplier2}`);
    expect(rows.map((r: Json) => r.receipt_id)).toEqual([s2Bills[2]!.id, s2Bills[1]!.id, s2Bills[0]!.id]);
    expect(rows[2]).toEqual({
      bill_id: s2Bills[0]!.bill.id, receipt_id: s2Bills[0]!.id, gr_number: s2Bills[0]!.bill.gr_number, receipt_date: today, supplier_id: supplier2,
      supplier_name: expect.stringContaining('Second Supplier'), supplier_bill_no: 'INV-77', location_name: expect.stringContaining('Main Store'),
      po_number: null, line_count: 1, items_amount: '1000.000000', discount_amount: '0.00', tax_amount: '0.00', other_charges: '0.00',
      bill_total: '1000.00', amount_paid: '400.00', balance: '600.00', payment_status: 'PARTLY', file_count: 0,
      returned_value: '0.00', net_balance: '600.00', cheque_state: null,
    });
    const statusOf = async (status: string) => (await get('Owner', `/api/inventory/purchase-bills?supplier_id=${supplier2}&status=${status}`)).map((r: Json) => r.payment_status);
    expect(await statusOf('OPEN')).toEqual(['UNPAID', 'PARTLY']);
    expect(await statusOf('PAID')).toEqual(['PAID']);
    expect(await statusOf('UNPAID')).toEqual(['UNPAID']);
    expect((await get('Owner', '/api/inventory/purchase-bills?search=inv-77')).map((r: Json) => r.receipt_id)).toEqual([s2Bills[0]!.id]);
    const gr = s2Bills[1]!.bill.gr_number as string;
    expect((await get('Owner', `/api/inventory/purchase-bills?search=${gr}`)).map((r: Json) => r.receipt_id)).toEqual([s2Bills[1]!.id]);
    expect((await get('Owner', `/api/inventory/purchase-bills?search=${Number(gr.slice(3))}`)).some((r: Json) => r.receipt_id === s2Bills[1]!.id)).toBe(true);
    expect((await get('Owner', `/api/inventory/purchase-bills?supplier_id=${supplier2}&has_files=true`))).toEqual([]);
    expect((await get('Owner', `/api/inventory/purchase-bills?supplier_id=${supplier2}&has_files=false`))).toHaveLength(3);
    expect((await get('Owner', `/api/inventory/purchase-bills?supplier_id=${supplier2}&date_to=2020-01-01`))).toEqual([]);
    expect((await h.call('Owner', 'GET', '/api/inventory/purchase-bills?status=OTHER')).statusCode).toBe(400);
  });

  it('paging with X-Next-Cursor walks every bill once', async () => {
    const all = await get('Owner', '/api/inventory/purchase-bills');
    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 100; i += 1) {
      const response = await h.ok('Owner', 'GET', `/api/inventory/purchase-bills?limit=4${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...response.json().map((r: Json) => r.bill_id));
      const next = response.headers['x-next-cursor'];
      if (!next) break;
      cursor = String(next);
    }
    expect(seen).toEqual(all.map((r: Json) => r.bill_id));
  });

  it('summary: month total, bills without files, what we owe all suppliers (Mahir 4.4: the balances tile, no filter)', async () => {
    const weOwe = (await get('Owner', '/api/inventory/supplier-balances')).totals.we_owe;
    const response = await h.ok('Owner', 'GET', `/api/inventory/purchase-bills?supplier_id=${supplier2}&limit=1&summary=true`);
    expect(JSON.parse(String(response.headers['x-purchase-bill-summary']))).toEqual({ month_total: '1550.00', we_owe: weOwe, without_files: 3 });
    expect((await get('Owner', `/api/inventory/supplier-balances/${supplier2}/total`)).balance).toBe('850.00');
    // Dates do not narrow what we owe; they narrow the month total and the count.
    const old = await h.ok('Owner', 'GET', `/api/inventory/purchase-bills?supplier_id=${supplier2}&date_to=2020-01-01&summary=true`);
    expect(JSON.parse(String(old.headers['x-purchase-bill-summary']))).toEqual({ month_total: '0.00', we_owe: weOwe, without_files: 0 });
  });

  it('Karachi month edge: a bill dated in the previous month is outside month_total', async () => {
    const repository = new PgPurchaseBillRepository(h.runtime);
    const owner = await h.contextOf(h.users.Owner!.id);
    // As if today were the first day of next month (Asia/Karachi): this month's bills fall out.
    const [y, m] = karachiMonthStart(new Date()).split('-').map(Number) as [number, number];
    const nextMonth = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1, 0, 30) - 5 * 3_600_000);
    expect((await repository.summary({ supplier_id: supplier2 }, owner, false, nextMonth)).month_total).toBe('0.00');
    // 23:30 UTC on the last day of the previous month is already this month in Karachi.
    const edge = new Date(Date.UTC(y, m - 1, 1, 0, 0) - 30 * 60_000);
    expect((await repository.summary({ supplier_id: supplier2 }, owner, false, edge)).month_total).toBe('1550.00');
  });
});
