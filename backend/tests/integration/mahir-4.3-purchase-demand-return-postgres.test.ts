import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 4.3 (docs/engineering/mahir-4.3-purchase-demand-return-contract.md 9), on real PostgreSQL through
 * the real login and HTTP: purchase demands (D-1..D-7: status matrix, spread with excess, remainder stays open,
 * cancelled PO frees coverage, PO edit keeps links, reject, cancel), PO from demand through the one PO endpoint
 * (5.2), purchase returns (D-8..D-14: partial returns up to received − returned, value and cost read from the bill
 * line with the last return taking the remainder, average recalculated with landed cost, supplier balance, below
 * zero refused, PO untouched), permissions (PKQ-140, PKQ-145, O-14), branch isolation, idempotent replay and
 * parallel returns of the same line.
 */
const h = createHarness('mahir43');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
let supplierId = '';
let store = '';
let store2 = '';
let kitchen = '';
let today = '';
let keyNo = 0;
const key = () => ({ 'idempotency-key': `k43-${keyNo += 1}` });

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = {}) =>
  (await h.ok(who, 'POST', url, body, status, headers)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const refused = async (who: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const response = await h.call(who, method, url, body, headers);
  return { status: response.statusCode, body: response.json() };
};

/** An item (base KG) with a brand and a TIN pack of `factor` kg. */
async function product(factor = '1', who = 'Owner') {
  const item = await post(who, '/api/inventory/items', { item_name: uniq('Atta'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post(who, '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post(who, '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: factor });
  return {
    item, brand, pack,
    line: (pack_quantity: string, rate: string) => ({ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity, rate }),
    poLine: (ordered_quantity: string, demand_line_ids?: string[]) => ({
      item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, ordered_quantity, ...(demand_line_ids ? { demand_line_ids } : {}),
    }),
  };
}
const zero = { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' };
const receive = (lines: Json[], bill: Json = zero, extra: Json = {}) =>
  post('Owner', '/api/inventory/receipts', { supplier_id: supplierId, location_id: store, receipt_date: today, lines, bill, ...extra });
const demand = (who: string, lines: Json[], extra: Json = {}) =>
  post(who, '/api/inventory/purchase-demands', { location_id: store, lines, ...extra }, 201, key());
const po = (who: string, lines: Json[], supplier = supplierId) =>
  post(who, '/api/inventory/purchase-orders', { supplier_id: supplier, order_date: today, lines });
const giveBack = (who: string, receiptId: string, lines: Json[], headers: Record<string, string> = key()) =>
  h.call(who, 'POST', '/api/inventory/purchase-returns', { receipt_id: receiptId, lines }, headers);
const returned = async (who: string, receiptId: string, lines: Json[]) => {
  const response = await giveBack(who, receiptId, lines);
  expect(response.statusCode, response.body).toBe(201);
  return response.json();
};
const avgOf = async (itemId: string) => (await h.admin.query('SELECT avg_cost::text AS a FROM item_cost WHERE item_id = $1', [itemId])).rows[0]?.a ?? null;
const demandOf = (who: string, id: string) => get(who, `/api/inventory/purchase-demands/${id}`);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('Keeper2', 'STORE_KEEPER');
  // A Store Keeper the Owner gave po.manage (with what it needs): may make a PO from a demand (D-3).
  await h.addUser('Buyer', 'STORE_KEEPER', { overrides: ['po.manage', 'po.view', 'supplier.view', 'pack_variant.view', 'brand.view', 'uom.view']
    .map(code => [code, 'GRANT'] as [string, 'GRANT']) });
  // A Manager without purchase.demand.view: may make POs, but not from demand lines.
  await h.addUser('NoDemand', 'MANAGER', { overrides: [['purchase.demand.view', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  supplierId = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
  store = (await post('Owner', '/api/inventory/locations', { name: uniq('Main Store'), location_type: 'STORE' })).id;
  store2 = (await post('Owner', '/api/inventory/locations', { name: uniq('Second Store'), location_type: 'STORE' })).id;
  kitchen = (await post('Owner', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).id;
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('purchase demand (D-1..D-3, 5.1)', () => {
  it('a Store Keeper writes a demand: DM number, pack and base lines, levels (O-1), no supplier or rate; idempotent replay', async () => {
    const a = await product('10');
    const b = await product('1');
    await receive([a.line('2', '500')]);
    const body = { location_id: store, needed_by: today, note: 'Weekly', lines: [
      { item_id: a.item.id, pack_variant_id: a.pack.id, quantity: '4', note: 'Urgent' }, { item_id: b.item.id, quantity: '5.5' }] };
    const headers = key();
    const saved = await post('Keeper', '/api/inventory/purchase-demands', body, 201, headers);
    expect(saved.demand_number).toMatch(/^DM-\d{6}$/);
    expect(saved).toMatchObject({ status: 'OPEN', needed_by: today, note: 'Weekly', created_role: 'STORE_KEEPER', cancel: null,
      location: { id: store } });
    expect(saved.lines[0]).toMatchObject({ line_no: 1, quantity: '4.000000', conversion_factor: '10.000000', quantity_base: '40.000000',
      unit_label: 'TIN', open_base: '40.000000', open_packs: '4.000000', ordered_base: '0.000000', rejected_base: '0.000000', note: 'Urgent',
      brand: { id: a.brand.id }, pack: { id: a.pack.id }, rejections: [], links: [] });
    expect(saved.lines[0].levels).toEqual({ store_stock: '20.000000', reorder_qty: null, suggested_qty: null });
    expect(saved.lines[1]).toMatchObject({ quantity_base: '5.500000', conversion_factor: '1.000000', unit_label: 'KG', pack: null, brand: null, open_packs: null });
    expect('last_supplier' in saved.lines[0]).toBe(false);
    expect('last_rate' in saved.lines[0]).toBe(false);
    const again = await post('Keeper', '/api/inventory/purchase-demands', body, 201, headers);
    expect(again.id).toBe(saved.id);
    expect(await h.count('SELECT count(*) AS n FROM purchase_demand WHERE id = $1', [saved.id])).toBe(1);
    expect((await refused('Keeper', 'POST', '/api/inventory/purchase-demands', { ...body, note: 'Other' }, headers)))
      .toMatchObject({ status: 409, body: { error: 'IDEMPOTENCY_CONFLICT' } });
    // The Owner sees the item's last supplier, pack and rate (D-4 prefill).
    const owner = await demandOf('Owner', saved.id);
    expect(owner.lines[0].last_supplier).toEqual({ id: supplierId, name: expect.stringContaining('Supplier') });
    expect(owner.lines[0].last_pack).toMatchObject({ pack_variant_id: a.pack.id, conversion_factor: '10.000000', active: true });
    expect(owner.lines[0].last_rate).toBe('500.000000');
    // O-1 levels of the form.
    const levels = await get('Keeper', `/api/inventory/purchase-demands/item-levels?item_ids=${a.item.id},${b.item.id}`);
    expect(levels).toEqual([{ item_id: a.item.id, base_uom: 'KG', store_stock: '20.000000', reorder_qty: null, suggested_qty: null },
      { item_id: b.item.id, base_uom: 'KG', store_stock: '0.000000', reorder_qty: null, suggested_qty: null }]);
    const audit = await h.admin.query(`SELECT action, actor_role FROM purchase_demand_audit WHERE purchase_demand_id = $1`, [saved.id]);
    expect(audit.rows).toEqual([{ action: 'CREATE', actor_role: 'STORE_KEEPER' }]);
  });

  it('refusals: duplicate item, inactive item, pack of another item, inactive pack, kitchen location, key, other branch', async () => {
    const a = await product();
    const b = await product();
    const before = await h.count('SELECT count(*) AS n FROM purchase_demand');
    const line = { item_id: a.item.id, quantity: '1' };
    const bad = (lines: Json[], extra: Json = {}) => refused('Keeper', 'POST', '/api/inventory/purchase-demands', { location_id: store, lines, ...extra }, key());
    expect(await bad([line, line])).toMatchObject({ status: 400, body: { error: 'INVALID_DEMAND', reason: 'DUPLICATE_ITEM' } });
    expect(await bad([{ ...line, pack_variant_id: b.pack.id }])).toMatchObject({ status: 400, body: { reason: 'PACK_NOT_OF_ITEM' } });
    expect(await bad([line], { location_id: kitchen })).toMatchObject({ status: 400, body: { reason: 'LOCATION_NOT_STORE' } });
    await h.ok('Owner', 'PATCH', `/api/inventory/pack-variants/${b.pack.id}`, { active: false });
    expect(await bad([{ item_id: b.item.id, pack_variant_id: b.pack.id, quantity: '1' }])).toMatchObject({ status: 400, body: { reason: 'PACK_INACTIVE' } });
    await h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [b.item.id]);
    expect(await bad([{ item_id: b.item.id, quantity: '1' }])).toMatchObject({ status: 400, body: { reason: 'ITEM_INACTIVE' } });
    expect((await bad([{ ...line, quantity: '0' }])).body.error).toBe('VALIDATION_ERROR');
    expect((await bad([{ ...line, rate: '5' }])).body.error).toBe('VALIDATION_ERROR');
    expect(await refused('Keeper', 'POST', '/api/inventory/purchase-demands', { location_id: store, lines: [line] }))
      .toMatchObject({ status: 400, body: { error: 'IDEMPOTENCY_KEY_REQUIRED' } });
    const otherStore = (await post('Other', '/api/inventory/locations', { name: uniq('Other Store'), location_type: 'STORE' })).id;
    expect((await bad([line], { location_id: otherStore })).status).toBe(404);
    expect(await h.count('SELECT count(*) AS n FROM purchase_demand')).toBe(before);
  });

  it('permissions (PKQ-140): the Store Keeper writes and sees, cannot reject or make a PO; without purchase.demand.view no PO from demand', async () => {
    const a = await product();
    const d = await demand('Keeper', [{ item_id: a.item.id, quantity: '3' }]);
    const lineId = d.lines[0].id;
    expect(await refused('Keeper', 'POST', `/api/inventory/purchase-demands/${d.id}/lines/${lineId}/reject`, { reason: 'No' }))
      .toMatchObject({ status: 403, body: { error: 'FORBIDDEN' } });
    expect((await refused('Keeper', 'POST', '/api/inventory/purchase-orders', { supplier_id: supplierId, order_date: today,
      lines: [a.poLine('3', [lineId])] })).status).toBe(403);
    expect((await refused('NoDemand', 'POST', '/api/inventory/purchase-orders', { supplier_id: supplierId, order_date: today,
      lines: [a.poLine('3', [lineId])] }))).toMatchObject({ status: 403, body: { error: 'FORBIDDEN', message: expect.stringContaining('purchase.demand.view') } });
    expect((await refused('NoDemand', 'GET', `/api/inventory/purchase-demands/${d.id}`)).status).toBe(403);
    // A Store Keeper with po.manage granted makes the PO (D-3: the permission, not the role).
    const order = await po('Buyer', [a.poLine('3', [lineId])]);
    expect(order.demand_links).toEqual([{ line_no: 1, demand_number: d.demand_number, demand_line_id: lineId, quantity_base: '3.000000' }]);
    expect((await demandOf('Keeper', d.id)).status).toBe('ORDERED');
  });
});

describe('demand to PO (D-4, D-5, 5.2) and the status matrix (D-7)', () => {
  it('a part on a PO leaves the remainder open; the rest makes it ORDERED; the PO view and audit name the links', async () => {
    const a = await product('10');
    const d = await demand('Keeper', [{ item_id: a.item.id, pack_variant_id: a.pack.id, quantity: '4' }]);
    const lineId = d.lines[0].id;
    const first = await po('Manager', [a.poLine('1.5', [lineId])]);
    expect(first.demand_links).toEqual([{ line_no: 1, demand_number: d.demand_number, demand_line_id: lineId, quantity_base: '15.000000' }]);
    let view = await demandOf('Manager', d.id);
    expect(view.status).toBe('PARTLY_ORDERED');
    expect(view.lines[0]).toMatchObject({ ordered_base: '15.000000', open_base: '25.000000', open_packs: '2.500000' });
    expect(view.lines[0].links).toEqual([{ po_id: first.id, po_number: first.po_number, po_status: 'ISSUED', quantity_base: '15.000000' }]);
    await po('Manager', [a.poLine('2.5', [lineId])]);
    view = await demandOf('Manager', d.id);
    expect(view.status).toBe('ORDERED');
    expect(view.lines[0].open_base).toBe('0.000000');
    const audit = (await h.admin.query(`SELECT after_data FROM purchase_order_audit WHERE purchase_order_id = $1 AND action = 'CREATE'`, [first.id])).rows[0];
    expect(audit.after_data.demand_links).toEqual(first.demand_links);
    // Nothing open: another link is refused and the whole PO rolls back.
    const before = await h.count('SELECT count(*) AS n FROM purchase_order');
    expect(await refused('Manager', 'POST', '/api/inventory/purchase-orders', { supplier_id: supplierId, order_date: today, lines: [a.poLine('1', [lineId])] }))
      .toMatchObject({ status: 409, body: { error: 'DEMAND_LINE_NOT_OPEN', demand_line_id: lineId } });
    expect(await h.count('SELECT count(*) AS n FROM purchase_order')).toBe(before);
  });

  it('one PO line over two demand lines in the given order, the last taking the excess; a PO edit keeps the links; a cancel frees them', async () => {
    const a = await product();
    const d1 = await demand('Keeper', [{ item_id: a.item.id, quantity: '10' }]);
    const d2 = await demand('Keeper2', [{ item_id: a.item.id, quantity: '10' }]);
    const order = await po('Manager', [a.poLine('25', [d1.lines[0].id, d2.lines[0].id])]);
    expect(order.demand_links.map((l: Json) => [l.demand_line_id, l.quantity_base]))
      .toEqual([[d1.lines[0].id, '10.000000'], [d2.lines[0].id, '15.000000']]);
    expect((await demandOf('Manager', d2.id)).lines[0]).toMatchObject({ ordered_base: '15.000000', open_base: '0.000000' });
    // Edit (new revision): links unchanged.
    const edited = (await h.ok('Manager', 'PATCH', `/api/inventory/purchase-orders/${order.id}`, { lines: [a.poLine('5')] })).json();
    expect(edited.revision).toBe(2);
    expect(edited.demand_links).toEqual(order.demand_links);
    expect((await demandOf('Manager', d1.id)).status).toBe('ORDERED');
    // Cancel: the coverage is open again (ADR-0019 Q-047 pattern).
    await h.ok('Manager', 'POST', `/api/inventory/purchase-orders/${order.id}/cancel`, { reason: 'Supplier closed' }, 200);
    const freed = await demandOf('Manager', d1.id);
    expect(freed.status).toBe('OPEN');
    expect(freed.lines[0]).toMatchObject({ ordered_base: '0.000000', open_base: '10.000000' });
    expect(freed.lines[0].links[0]).toMatchObject({ po_status: 'CANCELLED' });
    // A PO line too small to reach the second demand line is refused.
    expect(await refused('Manager', 'POST', '/api/inventory/purchase-orders', { supplier_id: supplierId, order_date: today,
      lines: [a.poLine('4', [d1.lines[0].id, d2.lines[0].id])] })).toMatchObject({ status: 400, body: { error: 'DEMAND_LINE_NOT_COVERED' } });
  });

  it('refusals of a link: another item, unknown line, the same line twice, a cancelled demand, another branch', async () => {
    const a = await product();
    const b = await product();
    const d = await demand('Keeper', [{ item_id: a.item.id, quantity: '2' }]);
    const lineId = d.lines[0].id;
    const body = (lines: Json[]) => ({ supplier_id: supplierId, order_date: today, lines });
    expect(await refused('Manager', 'POST', '/api/inventory/purchase-orders', body([b.poLine('2', [lineId])])))
      .toMatchObject({ status: 400, body: { error: 'DEMAND_LINE_ITEM_MISMATCH' } });
    expect(await refused('Manager', 'POST', '/api/inventory/purchase-orders', body([a.poLine('2', ['3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10'])])))
      .toMatchObject({ status: 404, body: { error: 'DEMAND_LINE_NOT_FOUND' } });
    expect((await refused('Manager', 'POST', '/api/inventory/purchase-orders', body([a.poLine('2', [lineId, lineId])]))).body.error).toBe('VALIDATION_ERROR');
    expect((await refused('Manager', 'PATCH', `/api/inventory/purchase-orders/${(await po('Manager', [a.poLine('1')])).id}`,
      { lines: [a.poLine('2', [lineId])] })).body.error).toBe('VALIDATION_ERROR');
    // Another branch cannot see or link this demand.
    expect((await refused('Other', 'GET', `/api/inventory/purchase-demands/${d.id}`)).status).toBe(404);
    const otherSupplier = (await post('Other', '/api/inventory/suppliers', { name: uniq('Other Supplier'), type: 'CREDIT' })).id;
    const theirs = await product('1', 'Other');
    expect(await refused('Other', 'POST', '/api/inventory/purchase-orders', { supplier_id: otherSupplier, order_date: today,
      lines: [{ ...theirs.poLine('2'), item_id: theirs.item.id, demand_line_ids: [lineId] }] })).toMatchObject({ status: 404, body: { error: 'DEMAND_LINE_NOT_FOUND' } });
    expect((await get('Other', '/api/inventory/purchase-demands')).some((r: Json) => r.id === d.id)).toBe(false);
    // Cancelled demand.
    await post('Keeper', `/api/inventory/purchase-demands/${d.id}/cancel`, { reason: 'Not needed' }, 200);
    expect(await refused('Manager', 'POST', '/api/inventory/purchase-orders', body([a.poLine('2', [lineId])])))
      .toMatchObject({ status: 409, body: { error: 'DEMAND_CANCELLED' } });
  });

  it('reject (D-6) and the status matrix: OPEN, PARTLY_ORDERED, ORDERED, REJECTED, CLOSED, CANCELLED', async () => {
    const a = await product();
    const b = await product();
    const lines = [{ item_id: a.item.id, quantity: '10' }, { item_id: b.item.id, quantity: '6' }];
    const statusOf = async (id: string) => (await demandOf('Manager', id)).status;
    // REJECTED: both lines rejected.
    const r = await demand('Keeper', lines);
    const rejected = await post('Manager', `/api/inventory/purchase-demands/${r.id}/lines/${r.lines[0].id}/reject`, { reason: 'Too much' }, 200);
    expect(rejected.status).toBe('PARTLY_ORDERED');
    expect(rejected.lines[0]).toMatchObject({ rejected_base: '10.000000', open_base: '0.000000' });
    expect(rejected.lines[0].rejections).toEqual([{ quantity_base: '10.000000', reason: 'Too much', by_name: 'Manager Person', at: expect.any(String) }]);
    expect(await refused('Manager', 'POST', `/api/inventory/purchase-demands/${r.id}/lines/${r.lines[0].id}/reject`, { reason: 'Again' }))
      .toMatchObject({ status: 409, body: { error: 'DEMAND_LINE_NOT_OPEN' } });
    await post('Manager', `/api/inventory/purchase-demands/${r.id}/lines/${r.lines[1].id}/reject`, { reason: 'No' }, 200);
    expect(await statusOf(r.id)).toBe('REJECTED');
    // CLOSED: one part ordered, the remainder rejected.
    const c = await demand('Keeper', lines);
    await po('Manager', [a.poLine('4', [c.lines[0].id]), b.poLine('6', [c.lines[1].id])]);
    expect(await statusOf(c.id)).toBe('PARTLY_ORDERED');
    const closed = await post('Manager', `/api/inventory/purchase-demands/${c.id}/lines/${c.lines[0].id}/reject`, { reason: 'Enough' }, 200);
    expect(closed.status).toBe('CLOSED');
    expect(closed.lines[0]).toMatchObject({ ordered_base: '4.000000', rejected_base: '6.000000', open_base: '0.000000' });
    // Cancel: only while nothing is ordered or rejected; only the writer or po.manage.
    expect(await refused('Keeper', 'POST', `/api/inventory/purchase-demands/${c.id}/cancel`, { reason: 'x' }))
      .toMatchObject({ status: 409, body: { error: 'DEMAND_NOT_CANCELLABLE' } });
    const o = await demand('Keeper', lines);
    expect(await statusOf(o.id)).toBe('OPEN');
    expect(await refused('Keeper2', 'POST', `/api/inventory/purchase-demands/${o.id}/cancel`, { reason: 'Mine?' }))
      .toMatchObject({ status: 403, body: { error: 'FORBIDDEN' } });
    expect((await refused('Keeper', 'POST', `/api/inventory/purchase-demands/${o.id}/cancel`, {})).body.error).toBe('VALIDATION_ERROR');
    const cancelled = await post('Manager', `/api/inventory/purchase-demands/${o.id}/cancel`, { reason: 'Duplicate' }, 200);
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancel: { reason: 'Duplicate', by_name: 'Manager Person' } });
    expect(await refused('Manager', 'POST', `/api/inventory/purchase-demands/${o.id}/lines/${o.lines[0].id}/reject`, { reason: 'x' }))
      .toMatchObject({ status: 409, body: { error: 'DEMAND_CANCELLED' } });
    expect(await refused('Manager', 'POST', `/api/inventory/purchase-demands/${o.id}/cancel`, { reason: 'Again' }))
      .toMatchObject({ status: 409, body: { error: 'DEMAND_NOT_CANCELLABLE' } });
    // List: status filters, search by DM number and item, summary header, paging.
    const listed = await h.ok('Manager', 'GET', `/api/inventory/purchase-demands?status=REJECTED,CLOSED`);
    const ids = listed.json().map((row: Json) => row.id);
    expect(ids).toEqual(expect.arrayContaining([r.id, c.id]));
    expect(ids).not.toContain(o.id);
    const summary = JSON.parse(String(listed.headers['x-purchase-demand-summary']));
    expect(summary).toEqual({ open: expect.any(Number), partly_ordered: expect.any(Number) });
    const row = (await get('Manager', `/api/inventory/purchase-demands?search=${c.demand_number}`))[0];
    expect(row).toMatchObject({ id: c.id, demand_number: c.demand_number, status: 'CLOSED', line_count: 2, ordered_lines: 2, rejected_lines: 1,
      open_lines: 0, created_by_name: 'Keeper Person', created_role: 'STORE_KEEPER', location_name: expect.stringContaining('Main Store') });
    expect(row.po_numbers).toHaveLength(1);
    expect((await get('Manager', `/api/inventory/purchase-demands?search=${encodeURIComponent(a.item.item_name)}&status=OPEN`))).toEqual([]);
    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 50; i += 1) {
      const page = await h.ok('Manager', 'GET', `/api/inventory/purchase-demands?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.json().map((x: Json) => x.id));
      const next = page.headers['x-next-cursor'];
      if (!next) break;
      cursor = String(next);
    }
    expect(seen).toEqual((await get('Manager', '/api/inventory/purchase-demands')).map((x: Json) => x.id));
  });
});

describe('purchase return: value, remainder, cost (D-10, D-11; PKQ-143, PKQ-144)', () => {
  it('board example: Atta 1 of 4 bags -> 6,200 − 124 + 310 = 6,386.00; the rest in two parts adds up to the bill line exactly', async () => {
    const atta = await product('50');
    const receipt = await receive([atta.line('4', '6200')], { ...zero, discount_value: '496', tax_amount: '1240', other_charges: '100' });
    const line = receipt.lines[0];
    expect(line.bill_shares).toEqual({ discount_share: '496.00', tax_share: '1240.00', charges_share: '100.00', landed_amount: '24404.000000' });
    const draft = await get('Owner', `/api/inventory/purchase-returns/draft?receipt_id=${receipt.id}`);
    expect(draft.receipt).toMatchObject({ gr_number: receipt.bill.gr_number, bill_total: '25644.00', amount_paid: '0.00', net_balance: '25644.00' });
    expect(draft.lines[0]).toMatchObject({ pack_quantity: '4.000000', returned_pack_quantity: '0.000000', returnable_pack_quantity: '4.000000',
      location_balance_base: '200.000000', landed_unit_cost: '122.020000',
      per_pack: { rate: '6200.000000', discount: '124.000000', tax: '310.000000', charges_not_refunded: '25.000000', return_value: '6386.000000' } });
    const first = await returned('Owner', receipt.id, [{ goods_receipt_line_id: line.id, pack_quantity: '1', reason: 'Damaged' }]);
    expect(first.return_number).toMatch(/^RT-\d{6}$/);
    expect(first).toMatchObject({ return_date: today, goods_amount: '6200.00', discount_amount: '124.00', tax_amount: '310.00', return_value: '6386.00',
      bill_net_balance_after: '19258.00', receipt: { id: receipt.id, gr_number: receipt.bill.gr_number }, supplier: { id: supplierId },
      location: { id: store }, created_role: 'OWNER' });
    expect(first.lines[0]).toMatchObject({ pack_quantity: '1.000000', base_quantity: '50.000000', reason: 'Damaged',
      cost: { cost_value: '6101.000000' } });
    await returned('Owner', receipt.id, [{ goods_receipt_line_id: line.id, pack_quantity: '1.5', reason: 'Quality' }]);
    const last = await returned('Owner', receipt.id, [{ goods_receipt_line_id: line.id, pack_quantity: '1.5', reason: 'Quality' }]);
    expect(last.bill_net_balance_after).toBe('100.00');
    const sums = (await h.admin.query(`SELECT sum(goods_amount)::text AS g, sum(discount_amount)::text AS d, sum(tax_amount)::text AS t,
      sum(cost_value)::text AS c, sum(base_quantity)::text AS b FROM purchase_return_line WHERE goods_receipt_line_id = $1`, [line.id])).rows[0];
    expect(sums).toEqual({ g: '24800.00', d: '496.00', t: '1240.00', c: '24404.000000', b: '200.000000' });
    // Fully returned: nothing more.
    expect((await giveBack('Owner', receipt.id, [{ goods_receipt_line_id: line.id, pack_quantity: '0.1', reason: 'x' }])).json())
      .toMatchObject({ error: 'INVALID_RETURN', reason: 'QUANTITY_OVER_RETURNABLE', returnable: '0.000000' });
    // The receipt shows what was returned; its bill the returned value and the net balance (charges stay owed).
    const detail = await get('Owner', `/api/inventory/receipts/${receipt.id}`);
    expect(detail.lines[0].returned_pack_quantity).toBe('4.000000');
    expect(detail.bill).toMatchObject({ balance: '25644.00', returned_value: '25544.00', net_balance: '100.00' });
  });

  it('remainder rule over 3 lines with discount, tax and charges: a third, then the rest -> every component equals the bill line; charges never in value', async () => {
    const items = [await product('3'), await product('3'), await product('3')];
    const receipt = await receive([items[0]!.line('1', '100'), items[1]!.line('1', '200.01'), items[2]!.line('1', '333.33')],
      { ...zero, discount_value: '10.01', tax_amount: '7.77', other_charges: '5.55' });
    const first = await returned('Manager', receipt.id, receipt.lines.map((l: Json) => ({ goods_receipt_line_id: l.id, pack_quantity: '0.333333', reason: 'Wrong item' })));
    expect(first.lines).toHaveLength(3);
    const rest = await returned('Manager', receipt.id, receipt.lines.map((l: Json) => ({ goods_receipt_line_id: l.id, pack_quantity: '0.666667', reason: 'Wrong item' })));
    expect(rest.created_role).toBe('MANAGER');
    for (const l of receipt.lines) {
      const s = (await h.admin.query(`SELECT sum(goods_amount)::text AS g, sum(discount_amount)::text AS d, sum(tax_amount)::text AS t, sum(cost_value)::text AS c
        FROM purchase_return_line WHERE goods_receipt_line_id = $1`, [l.id])).rows[0];
      expect(s).toEqual({ g: Number(l.amount).toFixed(2), d: l.bill_shares.discount_share, t: l.bill_shares.tax_share, c: l.bill_shares.landed_amount });
    }
    const bill = (await get('Owner', `/api/inventory/receipts/${receipt.id}`)).bill;
    // Σ values = items − discount + tax (= bill total − charges).
    expect(bill.returned_value).toBe((Number(bill.bill_total) - 5.55).toFixed(2));
    expect(bill.net_balance).toBe('5.55');
  });

  it('remainder rule when a per-pack share rounds down: 3 packs for 1.00, returned one pack at a time -> the last takes the rest (1.00 / 0.10 / 0.20)', async () => {
    const tin = await product('1');
    const receipt = await receive([tin.line('3', '0.333334')], { ...zero, discount_value: '0.10', tax_amount: '0.20' });
    const line = receipt.lines[0];
    expect(line.bill_shares).toMatchObject({ discount_share: '0.10', tax_share: '0.20' });
    const parts = [];
    for (let i = 0; i < 3; i += 1) parts.push(await returned('Owner', receipt.id, [{ goods_receipt_line_id: line.id, pack_quantity: '1', reason: 'Damaged' }]));
    // A third rounds to 0.33 / 0.03 / 0.07: the first two take the rounded share, the last the rest of the bill line.
    expect(parts.map(p => [p.goods_amount, p.discount_amount, p.tax_amount])).toEqual([['0.33', '0.03', '0.07'], ['0.33', '0.03', '0.07'], ['0.34', '0.04', '0.06']]);
    const s = (await h.admin.query(`SELECT sum(goods_amount)::text AS g, sum(discount_amount)::text AS d, sum(tax_amount)::text AS t, sum(cost_value)::text AS c
      FROM purchase_return_line WHERE goods_receipt_line_id = $1`, [line.id])).rows[0];
    expect(s).toEqual({ g: '1.00', d: '0.10', t: '0.20', c: line.bill_shares.landed_amount });
    expect((await get('Owner', `/api/inventory/receipts/${receipt.id}`)).bill).toMatchObject({ returned_value: '1.10', net_balance: '0.00' });
  });

  it('a receipt saved before 4.2 (no purchase bill) -> 409 RECEIPT_HAS_NO_BILL on the draft and on a return (O-3, PKQ-148 pending, default Nahi)', async () => {
    const tin = await product('1');
    // As saved before 4.2: the bill-required check (added by 4.2 for new receipts) is skipped for this one test insert only.
    const c = await h.admin.connect();
    let receipt = '';
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      receipt = (await c.query(`INSERT INTO goods_receipt (id, supplier_id, location_id, receipt_date) VALUES (gen_random_uuid(), $1, $2, $3::date - 1)
        RETURNING id`, [supplierId, store, today])).rows[0].id as string;
      await c.query('COMMIT');
    } finally { c.release(); }
    expect(await refused('Owner', 'GET', `/api/inventory/purchase-returns/draft?receipt_id=${receipt}`)).toMatchObject({ status: 409, body: { error: 'RECEIPT_HAS_NO_BILL' } });
    const response = await giveBack('Owner', receipt, [{ goods_receipt_line_id: tin.pack.id, pack_quantity: '1', reason: 'Damaged' }]);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json()).toMatchObject({ error: 'RECEIPT_HAS_NO_BILL' });
    expect(Number((await h.admin.query('SELECT count(*) AS n FROM purchase_return WHERE goods_receipt_id = $1', [receipt])).rows[0].n)).toBe(0);
  });

  it('cost board example: 150 kg @ 126.40, return 50 kg at landed 123.28 -> 127.96; rate history unchanged; tax not in cost', async () => {
    const p = await product('1');
    await receive([p.line('100', '127.96')]);
    const second = await receive([p.line('50', '123.28')], { ...zero, tax_amount: '500' });
    expect(await avgOf(p.item.id)).toBe('126.400000');
    const records = await h.count('SELECT count(*) AS n FROM purchase_record WHERE item_id = $1', [p.item.id]);
    const back = await returned('Owner', second.id, [{ goods_receipt_line_id: second.lines[0].id, pack_quantity: '50', reason: 'Expired' }]);
    expect(back.lines[0].cost).toEqual({ cost_value: '6164.000000', avg_before: '126.400000', avg_after: '127.960000' });
    expect(back.tax_amount).toBe('500.00');
    expect(await avgOf(p.item.id)).toBe('127.960000');
    expect(await h.count('SELECT count(*) AS n FROM purchase_record WHERE item_id = $1', [p.item.id])).toBe(records);
    expect((await h.admin.query('SELECT rate::text AS r FROM purchase_record WHERE id = $1', [second.lines[0].purchase_record_id])).rows[0].r).toBe('123.280000');
    const history = (await h.admin.query(`SELECT source, stock_before::text AS s, quantity::text AS q, line_value::text AS v FROM item_cost_history
      WHERE item_id = $1 ORDER BY created_at DESC LIMIT 1`, [p.item.id])).rows[0];
    expect(history).toEqual({ source: 'PURCHASE_RETURN', s: '150.000000', q: '-50.000000', v: '-6164.000000' });
    // The ledger row and its return number.
    const ledger = await get('Owner', `/api/inventory/stock/movements?item_id=${p.item.id}&movement_type=PURCHASE_RETURN`);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ movement_type: 'PURCHASE_RETURN', quantity_delta: '-50.000000', return_number: back.return_number, reason: null });
  });

  it('average edge cases (O-8): the whole stock returned -> unchanged; a result ≤ 0 -> unchanged', async () => {
    const p = await product('1');
    const only = await receive([p.line('10', '50')]);
    const all = await returned('Owner', only.id, [{ goods_receipt_line_id: only.lines[0].id, pack_quantity: '10', reason: 'All bad' }]);
    expect(all.lines[0].cost).toEqual({ cost_value: '500.000000', avg_before: '50.000000', avg_after: '50.000000' });
    const q = await product('1');
    await receive([q.line('10', '1')]);
    const dear = await receive([q.line('10', '100')], zero, { location_id: store2 });
    await post('Owner', '/api/inventory/stock/adjustments', { item_id: q.item.id, location_id: store, quantity_delta: '-9', reason: 'Spilt' });
    // Branch stock 11 @ 50.5: (11 × 50.5 − 1000) ÷ 1 < 0 -> the average stays.
    const back = await returned('Owner', dear.id, [{ goods_receipt_line_id: dear.lines[0].id, pack_quantity: '10', reason: 'Quality' }]);
    expect(back.lines[0].cost).toEqual({ cost_value: '1000.000000', avg_before: '50.500000', avg_after: '50.500000' });
  });
});

describe('purchase return: limits, money, permissions, isolation, idempotency, races (D-8, D-9, D-12..D-14)', () => {
  it('refusals: over returnable after a part, another receipt\'s line, the same line twice, too small, below zero, no key', async () => {
    const p = await product('0.4');
    const receipt = await receive([p.line('10', '10')]);
    const other = await receive([p.line('1', '10')]);
    const lineId = receipt.lines[0].id;
    await returned('Owner', receipt.id, [{ goods_receipt_line_id: lineId, pack_quantity: '3', reason: 'Damaged' }]);
    const bad = async (lines: Json[]) => (await giveBack('Owner', receipt.id, lines)).json();
    expect(await bad([{ goods_receipt_line_id: lineId, pack_quantity: '7.000001', reason: 'x' }]))
      .toMatchObject({ error: 'INVALID_RETURN', reason: 'QUANTITY_OVER_RETURNABLE', returnable: '7.000000' });
    expect(await bad([{ goods_receipt_line_id: other.lines[0].id, pack_quantity: '1', reason: 'x' }])).toMatchObject({ reason: 'LINE_NOT_OF_RECEIPT' });
    expect(await bad([{ goods_receipt_line_id: lineId, pack_quantity: '1', reason: 'x' }, { goods_receipt_line_id: lineId, pack_quantity: '1', reason: 'y' }]))
      .toMatchObject({ reason: 'DUPLICATE_LINE' });
    expect(await bad([{ goods_receipt_line_id: lineId, pack_quantity: '0.000001', reason: 'x' }])).toMatchObject({ reason: 'QUANTITY_TOO_SMALL' });
    expect((await bad([{ goods_receipt_line_id: lineId, pack_quantity: '1', reason: '' }])).error).toBe('VALIDATION_ERROR');
    expect((await giveBack('Owner', receipt.id, [{ goods_receipt_line_id: lineId, pack_quantity: '1', reason: 'x' }], {})).json().error)
      .toBe('IDEMPOTENCY_KEY_REQUIRED');
    // Stock at the store: 4.4 kg − 1.2 returned = 3.2; after an adjustment of −3 only 0.2 is left: 2 packs (0.8 kg) are refused.
    await post('Owner', '/api/inventory/stock/adjustments', { item_id: p.item.id, location_id: store, quantity_delta: '-3', reason: 'Used' });
    const short = await giveBack('Owner', receipt.id, [{ goods_receipt_line_id: lineId, pack_quantity: '2', reason: 'Damaged' }]);
    expect(short.statusCode).toBe(409);
    expect(short.json()).toMatchObject({ error: 'PURCHASE_RETURN_STOCK_SHORT', item_id: p.item.id, balance: '0.2', quantity_base: '0.8' });
    expect(await h.count(`SELECT count(*) AS n FROM purchase_return WHERE goods_receipt_id = $1`, [receipt.id])).toBe(1);
    expect((await refused('Owner', 'GET', '/api/inventory/purchase-returns/draft?receipt_id=3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10')))
      .toMatchObject({ status: 404, body: { error: 'GOODS_RECEIPT_NOT_FOUND' } });
  });

  it('money (D-12): the supplier balance and the bills list go down; a return after full payment -> a negative net balance', async () => {
    const supplier = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Return Supplier'), type: 'CREDIT' })).id;
    const p = await product('1');
    const paid = await receive([p.line('10', '100')], { ...zero, amount_paid: '1000', payments: [{ amount: '1000', method: 'CASH', cash_from: 'COUNTER' }] }, { supplier_id: supplier });
    const open = await receive([p.line('5', '100')], zero, { supplier_id: supplier });
    // Mahir 4.4: the supplier's balance is the ledger's (the bill summary's balance_total is gone).
    const balance = async () => (await get('Owner', `/api/inventory/supplier-balances/${supplier}/total`)).balance;
    expect(await balance()).toBe('500.00');
    const back = await returned('Manager', paid.id, [{ goods_receipt_line_id: paid.lines[0].id, pack_quantity: '3', reason: 'Expired' }]);
    expect(back.bill_net_balance_after).toBe('-300.00');
    expect(await balance()).toBe('200.00');
    const rows = await get('Owner', `/api/inventory/purchase-bills?supplier_id=${supplier}`);
    expect(rows.find((r: Json) => r.receipt_id === paid.id)).toMatchObject({ balance: '0.00', returned_value: '300.00', net_balance: '-300.00', payment_status: 'PAID' });
    expect(rows.find((r: Json) => r.receipt_id === open.id)).toMatchObject({ balance: '500.00', returned_value: '0.00', net_balance: '500.00' });
    // No cash moved: the return writes no POS cash entry.
    expect(await h.count(`SELECT count(*) AS n FROM pos_cash_entry`)).toBe(0);
    // Returns list and its month total.
    const list = await h.ok('Owner', 'GET', `/api/inventory/purchase-returns?supplier_id=${supplier}&summary=true`);
    expect(list.json()).toEqual([{ id: back.id, return_number: back.return_number, return_date: today, supplier_id: supplier,
      supplier_name: expect.stringContaining('Return Supplier'), receipt_id: paid.id, gr_number: paid.bill.gr_number, items_text: p.item.item_name,
      return_value: '300.00', reasons_text: 'Expired', created_by_name: 'Manager Person', created_role: 'MANAGER' }]);
    expect(JSON.parse(String(list.headers['x-purchase-return-summary']))).toEqual({ month_total: '300.00' });
    expect((await get('Owner', `/api/inventory/purchase-returns?search=${back.return_number}`)).map((r: Json) => r.id)).toEqual([back.id]);
    expect((await get('Owner', `/api/inventory/purchase-returns?search=${paid.bill.gr_number}`)).map((r: Json) => r.id)).toEqual([back.id]);
    expect((await get('Owner', `/api/inventory/purchase-returns/${back.id}`)).id).toBe(back.id);
  });

  it('a return against a PO receipt leaves the PO and its received quantity unchanged (D-14)', async () => {
    const p = await product('1');
    const order = await po('Owner', [p.poLine('5')]);
    const receipt = await receive([{ ...p.line('5', '10'), purchase_order_line_id: order.lines[0].id }], zero, { purchase_order_id: order.id });
    const before = await get('Owner', `/api/inventory/purchase-orders/${order.id}`);
    expect(before.status).toBe('RECEIVED');
    await returned('Owner', receipt.id, [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '2', reason: 'Damaged' }]);
    const after = await get('Owner', `/api/inventory/purchase-orders/${order.id}`);
    expect({ status: after.status, lines: after.lines, updated_at: after.updated_at }).toEqual({ status: before.status, lines: before.lines, updated_at: before.updated_at });
  });

  it('permissions (PKQ-145, O-14): Owner and Manager only; never effective for a Store Keeper; the matrix refuses it; cost only with item.cost.view', async () => {
    const p = await product('1');
    const receipt = await receive([p.line('4', '10')]);
    const lines = [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '1', reason: 'x' }];
    expect((await giveBack('Keeper', receipt.id, lines)).statusCode).toBe(403);
    expect((await refused('Keeper', 'GET', `/api/inventory/purchase-returns/draft?receipt_id=${receipt.id}`)).status).toBe(403);
    expect((await refused('Keeper', 'GET', '/api/inventory/purchase-returns')).status).toBe(403);
    // Stored for a Store Keeper (as if by hand), it is still not effective.
    await h.admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'purchase.return', 'GRANT', $1),
      ($1, 'receipt.view', 'GRANT', $1), ($1, 'purchase.view', 'GRANT', $1), ($1, 'supplier.view', 'GRANT', $1), ($1, 'pack_variant.view', 'GRANT', $1),
      ($1, 'brand.view', 'GRANT', $1), ($1, 'uom.view', 'GRANT', $1)`, [h.users.Keeper2!.id]);
    expect((await giveBack('Keeper2', receipt.id, lines)).statusCode).toBe(403);
    expect((await h.ok('Keeper2', 'GET', '/api/inventory/purchase-returns')).statusCode).toBe(200);
    // The matrix and the overrides refuse it for anyone but a Manager.
    const matrix = await get('Owner', '/api/permissions');
    const keeperCodes: string[] = matrix.roles.STORE_KEEPER;
    expect(await refused('Owner', 'PUT', '/api/permissions/roles/STORE_KEEPER', { permissions: [...keeperCodes, 'receipt.view', 'purchase.view',
      'supplier.view', 'pack_variant.view', 'brand.view', 'uom.view', 'purchase.return'] }))
      .toMatchObject({ status: 400, body: { error: 'MANAGER_ONLY_PERMISSION', codes: ['purchase.return'] } });
    expect(await refused('Owner', 'PUT', `/api/users/${h.users.Keeper!.id}/permissions`, { overrides: [{ code: 'purchase.return', effect: 'GRANT' }] }))
      .toMatchObject({ status: 400, body: { error: 'MANAGER_ONLY_PERMISSION' } });
    expect(matrix.roles.MANAGER).toContain('purchase.return');
    // A Manager without item.cost.view sees no cost.
    await h.addUser('Manager2', 'MANAGER', { overrides: [['item.cost.view', 'DENY']] });
    const saved = await returned('Manager2', receipt.id, lines);
    expect('cost' in saved.lines[0]).toBe(false);
    expect('landed_unit_cost' in (await get('Manager2', `/api/inventory/purchase-returns/draft?receipt_id=${receipt.id}`)).lines[0]).toBe(false);
    expect(saved.lines[0].return_value).toBe('10.00');
  });

  it('branch isolation: another branch cannot see, draft or return this receipt', async () => {
    const p = await product('1');
    const receipt = await receive([p.line('2', '10')]);
    const back = await returned('Owner', receipt.id, [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '1', reason: 'x' }]);
    expect((await refused('Other', 'GET', `/api/inventory/purchase-returns/draft?receipt_id=${receipt.id}`)).status).toBe(404);
    expect((await giveBack('Other', receipt.id, [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '1', reason: 'x' }])).statusCode).toBe(404);
    expect((await refused('Other', 'GET', `/api/inventory/purchase-returns/${back.id}`)).status).toBe(404);
    expect((await get('Other', '/api/inventory/purchase-returns')).some((r: Json) => r.id === back.id)).toBe(false);
  });

  it('idempotent replay returns the same return; another body under the key is 409', async () => {
    const p = await product('1');
    const receipt = await receive([p.line('6', '10')]);
    const lines = [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '2', reason: 'Excess' }];
    const headers = key();
    const first = await giveBack('Owner', receipt.id, lines, headers);
    const again = await giveBack('Owner', receipt.id, lines, headers);
    expect(first.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(await h.count('SELECT count(*) AS n FROM purchase_return WHERE goods_receipt_id = $1', [receipt.id])).toBe(1);
    const changed = await giveBack('Owner', receipt.id, [{ ...lines[0]!, pack_quantity: '3' }], headers);
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('parallel returns of the same line serialise: 6 + 6 of 10 -> one is refused; 4 + 4 -> both, with the exact sums', async () => {
    const p = await product('1');
    const receipt = await receive([p.line('10', '33.33')], { ...zero, discount_value: '1', tax_amount: '2' });
    const lineId = receipt.lines[0].id;
    const six = { goods_receipt_line_id: lineId, pack_quantity: '6', reason: 'Race' };
    const results = await Promise.all([giveBack('Owner', receipt.id, [six]), giveBack('Manager', receipt.id, [six])]);
    expect(results.map(r => r.statusCode).sort()).toEqual([201, 400]);
    expect(results.find(r => r.statusCode === 400)!.json()).toMatchObject({ reason: 'QUANTITY_OVER_RETURNABLE', returnable: '4.000000' });
    const two = { goods_receipt_line_id: lineId, pack_quantity: '2', reason: 'Race' };
    const both = await Promise.all([giveBack('Owner', receipt.id, [two]), giveBack('Manager', receipt.id, [two])]);
    expect(both.map(r => r.statusCode)).toEqual([201, 201]);
    const s = (await h.admin.query(`SELECT sum(goods_amount)::text AS g, sum(discount_amount)::text AS d, sum(tax_amount)::text AS t, sum(base_quantity)::text AS b
      FROM purchase_return_line WHERE goods_receipt_line_id = $1`, [lineId])).rows[0];
    expect(s).toEqual({ g: '333.30', d: '1.00', t: '2.00', b: '10.000000' });
    // A parallel receipt and return of the same item serialise on the item cost lock: the average follows the ledger.
    const q = await product('1');
    const base = await receive([q.line('10', '10')]);
    await Promise.all([receive([q.line('10', '20')]),
      returned('Owner', base.id, [{ goods_receipt_line_id: base.lines[0].id, pack_quantity: '5', reason: 'Race' }])]);
    const rows = (await h.admin.query(`SELECT stock_before::text AS s, quantity::text AS q FROM item_cost_history WHERE item_id = $1 ORDER BY created_at`,
      [q.item.id])).rows;
    // Each row's stock_before is the previous stock_before + quantity (no lost update).
    for (let i = 1; i < rows.length; i += 1) expect(Number(rows[i].s)).toBeCloseTo(Number(rows[i - 1].s) + Number(rows[i - 1].q), 6);
  });
});

describe('frontend contract end to end (the shapes the 4.3 screens read and send)', () => {
  it('Store Keeper demand without a pack -> PO prefilled from last_pack -> receipt with bill -> partial return; every field the UI reads', async () => {
    const a = await product('10');
    const first = await receive([a.line('1', '500')]);
    expect(first.bill).toBeTruthy();

    // New demand form (PKQ-146): the Store Keeper has no stock.view and still reads the levels of the items on the form.
    expect((await get('Keeper', `/api/inventory/purchase-demands/item-levels?item_ids=${a.item.id}`))[0])
      .toEqual({ item_id: a.item.id, base_uom: 'KG', store_stock: '10.000000', reorder_qty: null, suggested_qty: null });
    const saved = await demand('Keeper', [{ item_id: a.item.id, quantity: '25' }]);
    expect(saved.lines[0].item).toEqual({ id: a.item.id, item_code: a.item.item_code, item_name: a.item.item_name, base_uom: 'KG' });
    expect(saved.lines[0]).toMatchObject({ brand: null, pack: null, unit_label: 'KG', open_base: '25.000000', open_packs: null });
    expect(saved.lines[0].levels).toEqual({ store_stock: '10.000000', reorder_qty: null, suggested_qty: null });
    expect(saved.created_by).toBeTruthy();

    // Detail for the Manager (po.view, purchase.view): last supplier, last pack and its rate for the PO prefill (D-4).
    const detail = await demandOf('Manager', saved.id);
    expect(detail.lines[0].last_supplier).toEqual({ id: supplierId, name: expect.any(String) });
    expect(detail.lines[0].last_pack).toEqual({ brand_id: a.brand.id, brand_name: a.brand.name, pack_variant_id: a.pack.id,
      pack_uom_name: 'TIN', conversion_factor: '10.000000', active: true });
    expect(detail.lines[0].last_rate).toBe('500.000000');

    // The PO dialog sends the prefilled line: last pack, whole packs covering 25 kg (3 tins), last rate, the demand line id.
    const order = await post('Manager', '/api/inventory/purchase-orders', { supplier_id: supplierId, order_date: today, lines: [
      { item_id: a.item.id, brand_id: a.brand.id, pack_variant_id: a.pack.id, ordered_quantity: '3', rate: '500', demand_line_ids: [saved.lines[0].id] }] });
    expect(order.demand_links).toEqual([{ line_no: 1, demand_number: saved.demand_number, demand_line_id: saved.lines[0].id, quantity_base: '30.000000' }]);
    const ordered = await demandOf('Keeper', saved.id);
    expect(ordered.status).toBe('ORDERED');
    expect(ordered.lines[0].links).toEqual([{ po_id: order.id, po_number: order.po_number, po_status: 'ISSUED', quantity_base: '30.000000' }]);

    // List: the comma status list of the "Rejected / Closed" tab and the summary header.
    const other = await demand('Keeper', [{ item_id: a.item.id, quantity: '1' }]);
    await post('Manager', `/api/inventory/purchase-demands/${other.id}/lines/${other.lines[0].id}/reject`, { reason: 'Kaafi hai' }, 200);
    const tab = await h.ok('Manager', 'GET', '/api/inventory/purchase-demands?status=REJECTED,CLOSED');
    expect(tab.json().map((row: Json) => row.id)).toContain(other.id);
    expect(tab.json().every((row: Json) => ['REJECTED', 'CLOSED'].includes(row.status))).toBe(true);
    expect(JSON.parse(String(tab.headers['x-purchase-demand-summary']))).toEqual({ open: expect.any(Number), partly_ordered: expect.any(Number) });
    const rejected = await demandOf('Manager', other.id);
    expect(rejected.lines[0].rejections).toEqual([{ quantity_base: '1.000000', reason: 'Kaafi hai', by_name: expect.any(String), at: expect.any(String) }]);

    // Receive the PO with a bill (tax 150), then return 1 of the 3 tins.
    const receipt = await receive([{ ...a.line('3', '500'), purchase_order_line_id: order.lines[0].id }],
      { ...zero, tax_amount: '150' }, { purchase_order_id: order.id });
    const draft = await get('Manager', `/api/inventory/purchase-returns/draft?receipt_id=${receipt.id}`);
    expect(draft.receipt).toMatchObject({ id: receipt.id, gr_number: receipt.bill.gr_number, supplier: { id: supplierId }, location: { id: store },
      bill_total: '1650.00', amount_paid: '0.00', net_balance: '1650.00' });
    expect(draft.lines[0]).toMatchObject({ goods_receipt_line_id: receipt.lines[0].id, line_no: 1,
      item: { id: a.item.id, item_code: a.item.item_code, item_name: a.item.item_name, base_uom: 'KG' },
      brand: { id: a.brand.id, name: a.brand.name }, pack: { id: a.pack.id, pack_uom_name: 'TIN', conversion_factor: '10.000000' },
      pack_quantity: '3.000000', returned_pack_quantity: '0.000000', returnable_pack_quantity: '3.000000', location_balance_base: '40.000000' });
    expect(Number(draft.lines[0].per_pack.return_value)).toBe(550);

    const back = await returned('Manager', receipt.id, [{ goods_receipt_line_id: receipt.lines[0].id, pack_quantity: '1', reason: 'Damaged' }]);
    expect(back.return_number).toMatch(/^RT-\d{6}$/);
    expect(back).toMatchObject({ receipt: { id: receipt.id, gr_number: receipt.bill.gr_number }, supplier: { id: supplierId }, location: { id: store },
      goods_amount: '500.00', tax_amount: '50.00', return_value: '550.00', bill_net_balance_after: '1100.00' });
    expect(back.lines[0]).toMatchObject({ item: { item_code: a.item.item_code, item_name: a.item.item_name }, pack: { pack_uom_name: 'TIN' },
      pack_quantity: '1.000000', base_quantity: '10.000000', return_value: '550.00', reason: 'Damaged' });

    // Receipt detail, bills list and the ledger show the return.
    const after = await get('Manager', `/api/inventory/receipts/${receipt.id}`);
    expect(after.lines[0].returned_pack_quantity).toBe('1.000000');
    expect(after.bill).toMatchObject({ returned_value: '550.00', net_balance: '1100.00' });
    const bills = await get('Manager', `/api/inventory/purchase-bills?supplier_id=${supplierId}`);
    expect(bills.find((row: Json) => row.goods_receipt_id === receipt.id || row.gr_number === receipt.bill.gr_number))
      .toMatchObject({ returned_value: '550.00', net_balance: '1100.00' });
    const ledger = await get('Manager', `/api/inventory/stock/movements?item_id=${a.item.id}&movement_type=PURCHASE_RETURN`);
    expect(ledger).toEqual([expect.objectContaining({ movement_type: 'PURCHASE_RETURN', quantity_delta: '-10.000000', return_number: back.return_number })]);
  });
});
