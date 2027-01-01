import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { PgStockRepository } from '../../src/inventory/persistence/pg-stock-repository.js';
import { runInSharedTransaction } from '../../src/inventory/persistence/transaction.js';
import { readItemUnitCosts } from '../../src/inventory/application/item-cost-read-contract.js';
import { NotificationEventProcessor } from '../../src/notifications/persistence/notification-worker.js';

/**
 * Mahir parity slice 4.1 (docs/engineering/mahir-4.1-prices-levels-contract.md 9 "Costing" and "API"), on real
 * PostgreSQL through the real login and HTTP: weighted average cost from goods receipts only (D-2, D-3), levels and
 * status (D-6, D-7), last / min / max (D-5), value summary (D-13), cost history, reorder list, receipt cost, the
 * stock-low notification (D-11) and the permissions of D-8 / D-9.
 */
const h = createHarness('mahir41');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
let supplierId = '';
let store = '';
let store2 = '';
let storeFreezer = '';
let kitchen = '';
let today = '';

const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status)).json();
const patch = async (who: string, url: string, body: unknown, status = 200) => (await h.ok(who, 'PATCH', url, body, status)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();

/** An item (base KG) with a brand and a TIN pack of `factor` kg. */
async function product(factor = '10', extra: Json = {}) {
  const item = await post('Owner', '/api/inventory/items', { item_name: uniq('Ghee'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...extra });
  const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: factor });
  return { item, brand, pack, line: (pack_quantity: string, rate: string) => ({ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity, rate }) };
}
type Product = Awaited<ReturnType<typeof product>>;
const receive = (location: string, lines: Json[], who = 'Owner', headers: Record<string, string> = {}) =>
  h.ok(who, 'POST', '/api/inventory/receipts', { supplier_id: supplierId, location_id: location, receipt_date: today, lines }, 201, headers).then(r => r.json());
const avgOf = async (itemId: string) => (await h.admin.query('SELECT avg_cost::text AS a FROM item_cost WHERE item_id = $1', [itemId])).rows[0]?.a ?? null;
const history = async (itemId: string) => (await h.admin.query(
  `SELECT source, stock_before::text, avg_before::text, quantity::text, line_value::text, avg_after::text, actor_id
   FROM item_cost_history WHERE item_id = $1 ORDER BY created_at, id`, [itemId])).rows;
const sendTransfer = (from: string, to: string, itemId: string, quantity: string) =>
  post('Owner', '/api/inventory/transfers', { from_location_id: from, to_location_id: to, confirmNegative: true, lines: [{ item_id: itemId, quantity }] });
/** Receives the one line of a transfer: `received` with a reason when it differs from the sent quantity. */
const receiveTransfer = (transfer: Json, received: string, reason?: string) =>
  post('Owner', `/api/inventory/transfers/${transfer.id}/receive`, {
    confirmNegative: true, lines: [{ line_id: transfer.lines[0].id, received_quantity: received, ...(reason ? { variance_reason: reason } : {}) }],
  }, 200);
const levelsOf = async (itemId: string) => (await get('Owner', `/api/inventory/items/${itemId}?levels=true`)).levels;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  // Store Keeper (D-8 / D-9): receives goods and sees stock and rates, never average cost or value.
  await h.addUser('Keeper', 'STORE_KEEPER', { overrides: ['stock.view', 'receipt.view', 'receipt.create', 'po.view', 'supplier.view', 'pack_variant.view',
    'brand.view', 'uom.view', 'purchase.view', 'item.edit'].map(code => [code, 'GRANT'] as [string, 'GRANT']) });
  // Without purchase.view and without po.view.
  await h.addUser('Viewer', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT']] });
  supplierId = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
  store = (await post('Owner', '/api/inventory/locations', { name: uniq('Main Store'), location_type: 'STORE' })).id;
  store2 = (await post('Owner', '/api/inventory/locations', { name: uniq('Dry Store'), location_type: 'STORE' })).id;
  storeFreezer = (await post('Owner', '/api/inventory/locations', { name: uniq('Store Freezer'), location_type: 'FREEZER', parent_id: store })).id;
  kitchen = (await post('Owner', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).id;
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('costing (D-2, D-3): only goods receipt lines change the average', () => {
  let a: Product;
  it('first receipt -> the unit rate; 10 @ 50 + 10 @ 70 -> 60; the answer carries the cost for cost viewers', async () => {
    a = await product('10');
    const first = await receive(store, [a.line('1', '500')]);
    expect(first.lines[0].cost).toEqual({ unit_rate: '50.000000', avg_before: null, avg_after: '50.000000' });
    const second = await receive(store, [a.line('1', '700')], 'Manager');
    expect(second.lines[0].cost).toEqual({ unit_rate: '70.000000', avg_before: '50.000000', avg_after: '60.000000' });
    expect(await avgOf(a.item.id)).toBe('60.000000');
    const rows = await history(a.item.id);
    expect(rows.map(r => [r.source, r.stock_before, r.avg_before, r.quantity, r.line_value, r.avg_after])).toEqual([
      ['RECEIPT', '0.000000', null, '10.000000', '500.000000', '50.000000'],
      ['RECEIPT', '10.000000', '50.000000', '10.000000', '700.000000', '60.000000'],
    ]);
    expect(rows[1]!.actor_id).toBe(h.users.Manager!.id);
    // GET /receipts/:id gives the same cost; a Store Keeper gets no cost key at all (5.5, 7.2).
    expect((await get('Owner', `/api/inventory/receipts/${second.id}`)).lines[0].cost).toEqual(second.lines[0].cost);
    const keeperView = await get('Keeper', `/api/inventory/receipts/${second.id}`);
    expect('cost' in keeperView.lines[0]).toBe(false);
    const keeperReceipt = await receive(store, [a.line('1', '600')], 'Keeper');
    expect('cost' in keeperReceipt.lines[0]).toBe(false);
    // (20 × 60 + 600) / 30 = 60: the Store Keeper's receipt still costs.
    expect(await avgOf(a.item.id)).toBe('60.000000');
  });

  it('a standalone purchase record, an adjustment and a transfer leave the average unchanged', async () => {
    await post('Owner', '/api/inventory/purchases', {
      supplier_id: supplierId, item_id: a.item.id, brand_id: a.brand.id, pack_variant_id: a.pack.id, quantity: '1', rate: '9000', purchase_date: today,
    });
    await post('Owner', '/api/inventory/stock/opening', { item_id: a.item.id, location_id: store2, quantity: '5' });
    await post('Owner', '/api/inventory/stock/adjustments', { item_id: a.item.id, location_id: store2, quantity_delta: '-2', reason: 'Spilt' });
    await sendTransfer(store, kitchen, a.item.id, '3');
    expect(await avgOf(a.item.id)).toBe('60.000000');
    expect((await history(a.item.id)).length).toBe(3);
  });

  it('old stock 0 or below zero -> the line unit rate (not the formula)', async () => {
    const c = await product('10');
    await receive(store, [c.line('1', '500')]);
    // 15 sent, none received (15 short, lost): branch stock -5.
    await receiveTransfer(await sendTransfer(store, kitchen, c.item.id, '15'), '0', 'Lost on the way');
    expect(await avgOf(c.item.id)).toBe('50.000000');
    const after = await receive(store, [c.line('1', '800')]);
    expect(after.lines[0].cost).toEqual({ unit_rate: '80.000000', avg_before: '50.000000', avg_after: '80.000000' });
    expect((await history(c.item.id))[1]!.stock_before).toBe('-5.000000');
    const z = await product('10');
    await post('Owner', '/api/inventory/stock/opening', { item_id: z.item.id, location_id: store, quantity: '4' });
    await post('Owner', '/api/inventory/stock/adjustments', { item_id: z.item.id, location_id: store, quantity_delta: '-4', reason: 'Used up' });
    expect((await receive(store, [z.line('2', '300')])).lines[0].cost.avg_after).toBe('30.000000');
  });

  it('opening stock without a cost: the default price stands for the old average (D-3); without one the unit rate', async () => {
    const d = await product('10');
    await post('Owner', '/api/inventory/stock/opening', { item_id: d.item.id, location_id: store, quantity: '10' });
    await patch('Owner', `/api/inventory/items/${d.item.id}`, { default_price: '40' });
    const line = (await receive(store, [d.line('1', '600')])).lines[0];
    expect(line.cost).toEqual({ unit_rate: '60.000000', avg_before: null, avg_after: '50.000000' });
    const e = await product('10');
    await post('Owner', '/api/inventory/stock/opening', { item_id: e.item.id, location_id: store, quantity: '10' });
    expect((await receive(store, [e.line('1', '600')])).lines[0].cost.avg_after).toBe('60.000000');
  });

  it('two lines of one item in one receipt apply in line order; receipts at a store and a kitchen both count', async () => {
    const t = await product('10');
    const receipt = await receive(store, [t.line('1', '500'), t.line('1', '700')]);
    expect(receipt.lines.map((l: Json) => l.cost)).toEqual([
      { unit_rate: '50.000000', avg_before: null, avg_after: '50.000000' },
      { unit_rate: '70.000000', avg_before: '50.000000', avg_after: '60.000000' },
    ]);
    const k = await product('10');
    await receive(store, [k.line('1', '500')]);
    expect((await receive(kitchen, [k.line('1', '700')])).lines[0].cost.avg_after).toBe('60.000000');
  });

  it('concurrent receipts of the same item at two locations give the serial result', async () => {
    const g = await product('10');
    await Promise.all([receive(store, [g.line('1', '500')]), receive(store2, [g.line('1', '700')])]);
    expect(await avgOf(g.item.id)).toBe('60.000000');
    expect((await history(g.item.id)).map(r => r.stock_before).sort()).toEqual(['0.000000', '10.000000']);
  });

  it('an idempotent replay writes no second history row', async () => {
    const r = await product('10');
    const key = { 'idempotency-key': `k-${randomUUID()}` };
    const one = await receive(store, [r.line('1', '500')], 'Owner', key);
    const two = await receive(store, [r.line('1', '500')], 'Owner', key);
    expect(two.id).toBe(one.id);
    expect(two.lines[0].cost).toEqual(one.lines[0].cost);
    expect(await history(r.item.id)).toHaveLength(1);
  });
});

describe('goods in transit belong to the branch (D-1, D-13): old stock and stock value include them', () => {
  it('10 kg @ 50, 15 kg in transit, then 10 kg @ 70 -> 60; the store shows only what is in it', async () => {
    const p = await product('10');
    await receive(store, [p.line('1', '500')]);
    await sendTransfer(store, kitchen, p.item.id, '15');
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '-5.000000', branch_stock: '10.000000', stock_value: '500.00' });
    const line = (await receive(store, [p.line('1', '700')])).lines[0];
    expect(line.cost).toEqual({ unit_rate: '70.000000', avg_before: '50.000000', avg_after: '60.000000' });
    expect((await history(p.item.id))[1]!.stock_before).toBe('10.000000');
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '5.000000', branch_stock: '20.000000', stock_value: '1200.00' });
  });

  it('10 kg @ 50, 8 kg in transit, then 10 kg @ 70 -> 60', async () => {
    const p = await product('10');
    await receive(store, [p.line('1', '500')]);
    await sendTransfer(store, kitchen, p.item.id, '8');
    expect((await receive(store, [p.line('1', '700')])).lines[0].cost.avg_after).toBe('60.000000');
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '12.000000', branch_stock: '20.000000', stock_value: '1200.00' });
  });

  it('settled transfers leave transit: short receipt (variance lost), excess receipt, cancel; open ones still count', async () => {
    const p = await product('10');
    await receive(store, [p.line('1', '500')]); // store 10
    // Partial receipt: 8 sent, 5 received, 3 short (lost): store 2, kitchen 5, branch 7, nothing in transit.
    await receiveTransfer(await sendTransfer(store, kitchen, p.item.id, '8'), '5', 'Bag torn');
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '2.000000', branch_stock: '7.000000' });
    // Excess: 2 sent, 4 received (2 more taken from the store at receipt): store -2, kitchen 9, branch 7.
    await receiveTransfer(await sendTransfer(store, kitchen, p.item.id, '2'), '4', 'Counted more');
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '-2.000000', branch_stock: '7.000000' });
    // Cancel: 3 sent and returned: unchanged.
    const cancelled = await sendTransfer(kitchen, store2, p.item.id, '3');
    await post('Owner', `/api/inventory/transfers/${cancelled.id}/cancel`, { reason: 'Not needed' }, 200);
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '-2.000000', branch_stock: '7.000000' });
    // Open: 4 from the kitchen to the dry store, not yet received: kitchen 5, in transit 4, branch still 7 (store total unchanged).
    await sendTransfer(kitchen, store2, p.item.id, '4');
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '-2.000000', branch_stock: '7.000000', stock_value: '350.00' });
    // (7 × 50 + 700) / 17
    expect((await receive(store, [p.line('1', '700')])).lines[0].cost.avg_after).toBe('61.764706');
    expect((await history(p.item.id))[1]!.stock_before).toBe('7.000000');
    expect(await levelsOf(p.item.id)).toMatchObject({ store_stock: '8.000000', branch_stock: '17.000000' });
  });
});

describe('levels, rates, value and permissions (5.2, 5.3; D-5, D-6, D-9, D-13)', () => {
  it('status and suggested quantity on the store total (STORE + store freezer; kitchen excluded)', async () => {
    const l = await product('10');
    await patch('Owner', `/api/inventory/items/${l.item.id}`, { alert_qty: '20', reorder_qty: '30', max_qty: '50' });
    const levels = async () => (await get('Owner', `/api/inventory/items/${l.item.id}?levels=true`)).levels;
    expect(await levels()).toMatchObject({ store_stock: '0.000000', branch_stock: '0.000000', status: 'OUT', suggested_qty: '50.000000' });
    await receive(store, [l.line('1', '500')]);
    await receive(kitchen, [l.line('1', '500')]);
    expect(await levels()).toMatchObject({ store_stock: '10.000000', branch_stock: '20.000000', status: 'LOW', suggested_qty: '40.000000' });
    await post('Owner', '/api/inventory/stock/opening', { item_id: l.item.id, location_id: storeFreezer, quantity: '15' });
    expect(await levels()).toMatchObject({ store_stock: '25.000000', status: 'REORDER', suggested_qty: '25.000000' });
    await receive(store2, [l.line('2', '500')]);
    expect(await levels()).toMatchObject({ store_stock: '45.000000', status: 'OK', suggested_qty: null });
    const plain = await product('10');
    expect((await get('Owner', `/api/inventory/items/${plain.item.id}?levels=true`)).levels).toMatchObject({ status: 'NO_LEVELS', suggested_qty: null });
  });

  it('a store total exactly at the alert qty is not LOW: REORDER when at or below reorder, else OK', async () => {
    const withReorder = await product('10');
    await patch('Owner', `/api/inventory/items/${withReorder.item.id}`, { alert_qty: '10', reorder_qty: '20' });
    await receive(store, [withReorder.line('1', '500')]); // 10 = alert
    expect(await levelsOf(withReorder.item.id)).toMatchObject({ store_stock: '10.000000', status: 'REORDER', suggested_qty: '10.000000' });
    const alertOnly = await product('10');
    await patch('Owner', `/api/inventory/items/${alertOnly.item.id}`, { alert_qty: '10' });
    await receive(store, [alertOnly.line('1', '500')]);
    expect(await levelsOf(alertOnly.item.id)).toMatchObject({ store_stock: '10.000000', status: 'OK', suggested_qty: null });
    const reorderBelow = await product('10');
    await patch('Owner', `/api/inventory/items/${reorderBelow.item.id}`, { alert_qty: '10', reorder_qty: '5' });
    await receive(store, [reorderBelow.line('1', '500')]);
    expect(await levelsOf(reorderBelow.item.id)).toMatchObject({ status: 'OK' });
  });

  it('level rules: max below reorder or alert -> 400 INVALID_ITEM_LEVELS; negative -> 400; null removes', async () => {
    const l = await product('10');
    const bad = await h.call('Owner', 'PATCH', `/api/inventory/items/${l.item.id}`, { reorder_qty: '30', max_qty: '20' });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'INVALID_ITEM_LEVELS']);
    await patch('Owner', `/api/inventory/items/${l.item.id}`, { max_qty: '40', alert_qty: '10' });
    const later = await h.call('Owner', 'PATCH', `/api/inventory/items/${l.item.id}`, { alert_qty: '41' });
    expect([later.statusCode, later.json().error]).toEqual([400, 'INVALID_ITEM_LEVELS']);
    expect((await h.call('Owner', 'PATCH', `/api/inventory/items/${l.item.id}`, { alert_qty: '-1' })).statusCode).toBe(400);
    const cleared = await patch('Owner', `/api/inventory/items/${l.item.id}`, { max_qty: null, alert_qty: '41' });
    expect([cleared.alert_qty, cleared.max_qty]).toEqual(['41.000000', null]);
    const created = await h.call('Owner', 'POST', '/api/inventory/items', { item_name: uniq('X'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG',
      brand: 'Generic / No Brand', alert_qty: '5', max_qty: '1' });
    expect([created.statusCode, created.json().error]).toEqual([400, 'INVALID_ITEM_LEVELS']);
  });

  it('last / min / max per base unit: receipt lines keep their factor, a standalone record uses today\'s pack factor', async () => {
    const p = await product('10');
    await receive(store, [p.line('1', '500'), p.line('1', '700')]);
    await post('Owner', '/api/inventory/purchases', {
      supplier_id: supplierId, item_id: p.item.id, brand_id: p.brand.id, pack_variant_id: p.pack.id, quantity: '1', rate: '600', purchase_date: today,
    });
    let levels = (await get('Owner', `/api/inventory/items/${p.item.id}?levels=true`)).levels;
    expect(levels).toMatchObject({ last_rate: '60.000000', min_rate: '50.000000', max_rate: '70.000000', last_purchase_date: today });
    await patch('Owner', `/api/inventory/pack-variants/${p.pack.id}`, { conversion_factor: '20' });
    levels = (await get('Owner', `/api/inventory/items/${p.item.id}?levels=true`)).levels;
    expect(levels).toMatchObject({ last_rate: '30.000000', min_rate: '30.000000', max_rate: '70.000000' });
  });

  it('cost keys only for item.cost.view, rate keys only for purchase.view; default price 403 without item.cost.view', async () => {
    const v = await product('10');
    await receive(store, [v.line('1', '500')]);
    const owner = await get('Owner', `/api/inventory/items/${v.item.id}?levels=true`);
    expect(owner.default_price).toBeNull();
    expect(owner.levels).toMatchObject({ avg_cost: '50.000000', cost_source: 'AVERAGE', stock_value: '500.00', last_rate: '50.000000' });
    const keeper = await get('Keeper', `/api/inventory/items/${v.item.id}?levels=true`);
    expect('default_price' in keeper).toBe(false);
    for (const key of ['avg_cost', 'unit_cost', 'cost_source', 'stock_value']) expect(key in keeper.levels).toBe(false);
    expect(keeper.levels.last_rate).toBe('50.000000');
    const viewer = await get('Viewer', `/api/inventory/items/${v.item.id}?levels=true`);
    for (const key of ['last_rate', 'min_rate', 'max_rate', 'last_purchase_date', 'avg_cost']) expect(key in viewer.levels).toBe(false);
    const listed = await h.ok('Keeper', 'GET', '/api/inventory/items?levels=true');
    expect(listed.headers['x-item-value-summary']).toBeUndefined();
    expect(listed.json().every((item: Json) => !('default_price' in item) && !('avg_cost' in item.levels))).toBe(true);
    const price = await h.call('Keeper', 'PATCH', `/api/inventory/items/${v.item.id}`, { default_price: '45' });
    expect([price.statusCode, price.json().error]).toEqual([403, 'FORBIDDEN']);
    expect((await patch('Keeper', `/api/inventory/items/${v.item.id}`, { alert_qty: '3' })).alert_qty).toBe('3.000000');
    expect((await h.call('Keeper', 'GET', `/api/inventory/items/${v.item.id}/cost-history`)).statusCode).toBe(403);
    // levels=true needs stock.view: the Manager has it; an item.view-only Store Keeper (role defaults) does not.
    await h.addUser('Plain', 'STORE_KEEPER');
    expect((await h.call('Plain', 'GET', '/api/inventory/items?levels=true')).statusCode).toBe(403);
    expect((await h.call('Plain', 'GET', '/api/inventory/items')).statusCode).toBe(200);
  });

  it('value summary (D-13): negative stock and items without a price left out; a default price is labelled DEFAULT', async () => {
    const cat = await post('Owner', '/api/inventory/item-categories', { name: uniq('Value') });
    const priced = await product('10', { category_id: cat.id });
    await receive(store, [priced.line('2', '500')]); // 20 kg @ 50 = 1000
    const negative = await product('10', { category_id: cat.id });
    await receive(store, [negative.line('1', '500')]);
    await receiveTransfer(await sendTransfer(store, kitchen, negative.item.id, '15'), '0', 'Lost on the way'); // -5 in the branch
    const byDefault = await product('10', { category_id: cat.id, default_price: '7.5' });
    await post('Owner', '/api/inventory/stock/opening', { item_id: byDefault.item.id, location_id: store, quantity: '4' }); // 30
    const unpriced = await product('10', { category_id: cat.id });
    await post('Owner', '/api/inventory/stock/opening', { item_id: unpriced.item.id, location_id: store, quantity: '4' });
    const response = await h.ok('Owner', 'GET', `/api/inventory/items?levels=true&category_id=${cat.id}`);
    expect(JSON.parse(String(response.headers['x-item-value-summary']))).toEqual({ total_stock_value: '1030.00', items_without_price: 1 });
    const rows = new Map(response.json().map((item: Json) => [item.id, item.levels]));
    expect(rows.get(negative.item.id)).toMatchObject({ branch_stock: '-5.000000', stock_value: null, cost_source: 'AVERAGE' });
    expect(rows.get(byDefault.item.id)).toMatchObject({ avg_cost: null, cost_source: 'DEFAULT', stock_value: '30.00' });
    expect(rows.get(unpriced.item.id)).toMatchObject({ avg_cost: null, cost_source: null, stock_value: null });
    expect(response.json().every((item: Json) => item.category_id === cat.id && item.category_name === cat.name)).toBe(true);
  });

  it('cost history: newest first, paged, labelled; other branch -> 404', async () => {
    const c = await product('10');
    await receive(store, [c.line('1', '500')]);
    await receive(store, [c.line('1', '700')], 'Manager');
    await receive(store, [c.line('1', '900')]);
    const first = await h.ok('Owner', 'GET', `/api/inventory/items/${c.item.id}/cost-history?limit=2`);
    expect(first.json().map((r: Json) => r.avg_after)).toEqual(['70.000000', '60.000000']);
    expect(first.json()[1]).toMatchObject({ source: 'RECEIPT', receipt_date: today, stock_before: '10.000000', avg_before: '50.000000',
      quantity: '10.000000', line_value: '700.000000', actor_name: 'Manager Person' });
    expect(first.json()[1].supplier_name).toMatch(/^Supplier /);
    const cursor = String(first.headers['x-next-cursor']);
    const rest = (await get('Owner', `/api/inventory/items/${c.item.id}/cost-history?limit=2&cursor=${cursor}`));
    expect(rest.map((r: Json) => r.avg_after)).toEqual(['50.000000']);
    await h.addUser('Other', 'MANAGER', { branch: 'branch-other' });
    expect((await h.call('Other', 'GET', `/api/inventory/items/${c.item.id}/cost-history`)).statusCode).toBe(404);
    expect((await h.call('Other', 'GET', `/api/inventory/items/${c.item.id}?levels=true`)).statusCode).toBe(404);
  });
});

describe('categories (5.1, D-12)', () => {
  it('create, list with item_count, rename, switch off; duplicate name (any case) -> 409 with existing_id; inactive cannot be newly set', async () => {
    const name = uniq('Dairy');
    const dairy = await post('Owner', '/api/inventory/item-categories', { name });
    expect(dairy).toMatchObject({ name, active: true, item_count: 0 });
    const dup = await h.call('Manager', 'POST', '/api/inventory/item-categories', { name: name.toUpperCase() });
    expect([dup.statusCode, dup.json()]).toEqual([409, expect.objectContaining({ error: 'DUPLICATE_ITEM_CATEGORY_NAME', existing_id: dairy.id })]);
    const item = await product('10', { category_id: dairy.id });
    expect(item.item.category_name).toBe(name);
    const listed = (await get('Keeper', `/api/inventory/item-categories?search=${encodeURIComponent(name.slice(0, 8))}`)).find((c: Json) => c.id === dairy.id);
    expect(listed.item_count).toBe(1);
    const same = await patch('Owner', `/api/inventory/item-categories/${dairy.id}`, { name, active: true });
    expect(same.updated_at).toBe(dairy.updated_at);
    const off = await patch('Owner', `/api/inventory/item-categories/${dairy.id}`, { active: false });
    expect(off.active).toBe(false);
    expect((await get('Owner', `/api/inventory/items/${item.item.id}`)).category_id).toBe(dairy.id);
    const other = await product('10');
    const refused = await h.call('Owner', 'PATCH', `/api/inventory/items/${other.item.id}`, { category_id: dairy.id });
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'ITEM_CATEGORY_INACTIVE']);
    // The item keeps its (switched-off) category on another edit.
    expect((await patch('Owner', `/api/inventory/items/${item.item.id}`, { alert_qty: '1' })).category_id).toBe(dairy.id);
    const missing = await h.call('Owner', 'PATCH', `/api/inventory/items/${other.item.id}`, { category_id: randomUUID() });
    expect([missing.statusCode, missing.json().error]).toEqual([404, 'ITEM_CATEGORY_NOT_FOUND']);
    expect((await h.call('Keeper', 'POST', '/api/inventory/item-categories', { name: uniq('Keeper') })).statusCode).toBe(201);
    expect((await h.call('Viewer', 'POST', '/api/inventory/item-categories', { name: uniq('No') })).statusCode).toBe(403);
    expect((await h.call('Owner', 'POST', '/api/inventory/item-categories', { name: 'x'.repeat(61) })).statusCode).toBe(400);
    expect((await h.call('Owner', 'PATCH', `/api/inventory/item-categories/${randomUUID()}`, { active: true })).statusCode).toBe(404);
    // Another branch: its own list; this branch's category is not found there and cannot be set.
    await h.addUser('Other2', 'MANAGER', { branch: 'branch-two' });
    expect((await get('Other2', '/api/inventory/item-categories')).some((c: Json) => c.id === dairy.id)).toBe(false);
    expect((await post('Other2', '/api/inventory/item-categories', { name })).name).toBe(name);
    expect((await h.call('Other2', 'PATCH', `/api/inventory/item-categories/${dairy.id}`, { active: true })).statusCode).toBe(404);
    const otherItem = await post('Other2', '/api/inventory/items', { item_name: uniq('B2'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    const cross = await h.call('Other2', 'PATCH', `/api/inventory/items/${otherItem.id}`, { category_id: dairy.id });
    expect([cross.statusCode, cross.json().error]).toEqual([404, 'ITEM_CATEGORY_NOT_FOUND']);
  });
});

describe('reorder list (5.4, D-7)', () => {
  it('OUT / LOW / REORDER items with the last purchase; null without one; rate only with purchase.view; stock.view + po.view', async () => {
    const cat = await post('Owner', '/api/inventory/item-categories', { name: uniq('Reorder') });
    const low = await product('10', { category_id: cat.id, alert_qty: '20', max_qty: '60' });
    await receive(store, [low.line('1', '500')]);
    const never = await product('10', { category_id: cat.id, reorder_qty: '5' });
    const fine = await product('10', { category_id: cat.id, alert_qty: '1' });
    await receive(store, [fine.line('1', '500')]);
    const none = await product('10', { category_id: cat.id });
    const { rows } = await get('Owner', `/api/inventory/reorder-list?category_id=${cat.id}`);
    expect(rows.map((r: Json) => r.item_id).sort()).toEqual([low.item.id, never.item.id].sort());
    const lowRow = rows.find((r: Json) => r.item_id === low.item.id);
    expect(lowRow).toMatchObject({ status: 'LOW', store_stock: '10.000000', suggested_qty: '50.000000', category_name: cat.name, base_uom: 'KG',
      last_purchase: { supplier_id: supplierId, supplier_active: true, brand_id: low.brand.id, pack_variant_id: low.pack.id, pack_uom_name: 'TIN',
        conversion_factor: '10.000000', pack_active: true, rate: '500.000000' } });
    expect(rows.find((r: Json) => r.item_id === never.item.id)).toMatchObject({ status: 'OUT', suggested_qty: '5.000000', last_purchase: null });
    expect(rows.some((r: Json) => r.item_id === fine.item.id || r.item_id === none.item.id)).toBe(false);
    const keeper = await get('Keeper', `/api/inventory/reorder-list?category_id=${cat.id}&search=${encodeURIComponent(low.item.item_name)}`);
    expect(keeper.rows).toHaveLength(1);
    expect(keeper.rows[0].last_purchase.rate).toBe('500.000000');
    await h.addUser('NoRates', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT'], ['po.view', 'GRANT'], ['supplier.view', 'GRANT'],
      ['pack_variant.view', 'GRANT'], ['brand.view', 'GRANT'], ['uom.view', 'GRANT']] });
    const noRates = await get('NoRates', `/api/inventory/reorder-list?category_id=${cat.id}`);
    expect(noRates.rows.every((r: Json) => r.last_purchase === null || !('rate' in r.last_purchase))).toBe(true);
    expect((await h.call('Viewer', 'GET', '/api/inventory/reorder-list')).statusCode).toBe(403);
    // A switched-off item is not on the list.
    await h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [never.item.id]);
    expect((await get('Owner', `/api/inventory/reorder-list?category_id=${cat.id}`)).rows.map((r: Json) => r.item_id)).toEqual([low.item.id]);
  });
});

describe('stock-low notification (5.6, D-11)', () => {
  const events = async (itemId: string) => (await h.admin.query(
    `SELECT event_type, entity_type, location_id, dedupe_key, actor_id, facts FROM outbox_event WHERE event_type = 'stock.below_alert' AND entity_id = $1
     ORDER BY created_at`, [itemId])).rows;

  it('once per crossing, again after recovery, none on a level edit; only stock.level.alert holders get it', async () => {
    await h.addUser('Alerted', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT'], ['stock.level.alert', 'GRANT']] });
    const n = await product('10');
    await patch('Owner', `/api/inventory/items/${n.item.id}`, { alert_qty: '20' });
    await receive(store, [n.line('3', '500')]); // 30: recovers silently (it starts below at 0)
    expect(await events(n.item.id)).toEqual([]);
    await sendTransfer(store, kitchen, n.item.id, '15'); // 15 < 20: crossing
    await sendTransfer(store, kitchen, n.item.id, '2'); // still below: nothing new
    let rows = await events(n.item.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entity_type: 'STOCK_POSITION', location_id: store, actor_id: null,
      facts: { item_id: n.item.id, item_code: n.item.item_code, item_name: n.item.item_name } });
    expect(rows[0].dedupe_key).toMatch(new RegExp(`^low:${n.item.id}:\\d+$`));
    await receive(store, [n.line('2', '500')]); // 33
    await sendTransfer(store, kitchen, n.item.id, '20'); // 13: second crossing
    rows = await events(n.item.id);
    expect(rows).toHaveLength(2);
    await patch('Owner', `/api/inventory/items/${n.item.id}`, { alert_qty: '10' }); // 13 >= 10: silent
    await patch('Owner', `/api/inventory/items/${n.item.id}`, { alert_qty: '50' }); // 13 < 50: silent
    expect(await events(n.item.id)).toHaveLength(2);
    // A kitchen movement is not a store movement.
    await receive(kitchen, [n.line('1', '500')]);
    expect(await events(n.item.id)).toHaveLength(2);

    const processor = new NotificationEventProcessor(h.runtime, h.identityRepository, 'main', { warn: () => {}, error: () => {} });
    while (await processor.processOne()) { /* drain */ }
    const recipients = (await h.admin.query(
      `SELECT u.display_name FROM notification n JOIN app_user u ON u.id = n.recipient_user_id
       WHERE n.event_type = 'stock.below_alert' AND n.entity_id = $1 ORDER BY 1`, [n.item.id])).rows.map(r => r.display_name);
    // The Owner (every code) and the Manager (seeded) get it; a Store Keeper only with the grant.
    expect([...new Set(recipients)].sort()).toEqual(['Alerted Person', 'Manager Person', 'Owner Person']);
    expect(recipients).toHaveLength(6);
    const shown = (await h.admin.query(`SELECT title, body, link FROM notification WHERE event_type = 'stock.below_alert' AND entity_id = $1 LIMIT 1`,
      [n.item.id])).rows[0];
    expect(shown).toEqual({ title: `Stock low: ${n.item.item_name}`, body: `${n.item.item_code} · below its alert level`, link: '/stock/reorder' });
  });

  it('an import (bulk mode) writes the state only, no notification', async () => {
    const m = await product('10');
    await patch('Owner', `/api/inventory/items/${m.item.id}`, { alert_qty: '10' });
    await post('Owner', '/api/inventory/stock/opening', { item_id: m.item.id, location_id: store, quantity: '20' });
    const stock = new PgStockRepository(h.runtime);
    const owner = await h.contextOf(h.users.Owner!.id);
    await runInSharedTransaction(h.runtime, () => stock.createAdjustment({ item_id: m.item.id, location_id: store, quantity_delta: '-15', reason: 'Import fix' }, owner));
    expect(await events(m.item.id)).toEqual([]);
    expect((await h.admin.query('SELECT below_alert FROM item_stock_alert WHERE item_id = $1', [m.item.id])).rows[0].below_alert).toBe(true);
  });
});

describe('Phase 5 read contract (5.7)', () => {
  it('per base unit, AVERAGE or DEFAULT; other-branch and unknown ids absent', async () => {
    const avg = await product('10');
    await receive(store, [avg.line('1', '500')]);
    const def = await product('10', { default_price: '12.5' });
    const none = await product('10');
    const other = await post('Other2', '/api/inventory/items', { item_name: uniq('B2'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
    const map = await readItemUnitCosts(h.runtime, [avg.item.id, def.item.id, none.item.id, other.id, randomUUID()], 'branch-main');
    expect([...map.keys()].sort()).toEqual([avg.item.id, def.item.id, none.item.id].sort());
    expect(map.get(avg.item.id)).toEqual({ item_id: avg.item.id, avg_cost: '50.000000', default_price: null, unit_cost: '50.000000', source: 'AVERAGE' });
    expect(map.get(def.item.id)).toEqual({ item_id: def.item.id, avg_cost: null, default_price: '12.500000', unit_cost: '12.500000', source: 'DEFAULT' });
    expect(map.get(none.item.id)).toMatchObject({ unit_cost: null, source: null });
  });
});
