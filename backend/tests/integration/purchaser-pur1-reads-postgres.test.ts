import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pur1-harness.js';

/**
 * PUR-1 read routes 8.3 – 8.5 and 8.14 (docs/engineering/pur-1-contract.md
 * 14.2 items 1, 2, 15a): My orders, the order with stock and prices by
 * permission, shops, the purchaser picker.
 */
describe('PUR-1 purchaser reads (real PostgreSQL)', () => {
  const h = createHarness('pur1_reads');
  beforeAll(async () => {
    await h.setUp();
    await h.addUser('Manager', 'MANAGER');
    await h.addUser('Aslam', 'PURCHASER');
    await h.addUser('Bilal', 'PURCHASER');
    await h.addUser('Blocked', 'PURCHASER', { overrides: [['purchaser.price.view', 'DENY'], ['purchaser.stock.view', 'DENY']] });
    await h.addUser('Keeper', 'STORE_KEEPER');
  });
  afterAll(async () => { await h.tearDown(); });

  async function assignedPo(who: string, lines: unknown[]) {
    const sup = await h.supplier();
    const po = (await h.ok('Manager', 'POST', '/api/inventory/purchase-orders', {
      supplier_id: sup.id, order_date: await h.businessDate(0), lines,
    })).json();
    await h.admin.query('UPDATE purchase_order SET assigned_purchaser_id = $2, assigned_by = $3 WHERE id = $1',
      [po.id, h.users[who]!.id, h.users.Manager!.id]);
    return { po, sup };
  }

  it('lists only his open assigned POs; another purchaser and an unassigned PO answer 404 (14.2 item 1)', async () => {
    const rice = await h.product('20');
    const { po } = await assignedPo('Aslam', [h.poLine(rice, '10', '4500')]);
    const mine = (await h.ok('Aslam', 'GET', '/api/purchaser/orders')).json();
    expect(mine).toEqual([expect.objectContaining({
      purchase_order_id: po.id, po_number: po.po_number, status: 'ISSUED', line_count: 1, open_line_count: 1, my_draft_count: 0,
    })]);
    expect(typeof mine[0].assigned_at).toBe('string');
    expect((await h.ok('Bilal', 'GET', '/api/purchaser/orders')).json()).toEqual([]);
    expect((await h.call('Bilal', 'GET', `/api/purchaser/orders/${po.id}`)).statusCode).toBe(404);
    expect((await h.call('Bilal', 'GET', '/api/purchaser/orders/not-a-uuid')).json().error).toBe('PURCHASE_ORDER_NOT_FOUND');
    expect((await h.call('Keeper', 'GET', '/api/purchaser/orders')).statusCode).toBe(403);
  });

  it('shows store stock (STORE + its freezers, never a kitchen) and the last two rates only with the permissions (14.2 item 2, 15a)', async () => {
    const rice = await h.product('20');
    await h.admin.query(`UPDATE item_master SET name_ur = 'چاول' WHERE id = $1`, [rice.item.id]);
    const store = await h.location('STORE');
    const freezer = await h.location('FREEZER', store.id);
    const kitchen = await h.location('KITCHEN');
    const sup = await h.supplier();
    for (const [loc, qty] of [[store.id, '2'], [freezer.id, '1'], [kitchen.id, '5']] as const) {
      await h.ok('Owner', 'POST', '/api/inventory/receipts', {
        supplier_id: sup.id, location_id: loc, receipt_date: await h.businessDate(-1),
        lines: [{ item_id: rice.item.id, brand_id: rice.brand.id, pack_variant_id: rice.pack.id, pack_quantity: qty, rate: qty === '1' ? '4400' : '4600' }],
      });
    }
    const { po } = await assignedPo('Aslam', [h.poLine(rice, '10', '4500')]);
    const order = (await h.ok('Aslam', 'GET', `/api/purchaser/orders/${po.id}`)).json();
    expect(order).toMatchObject({ purchase_order_id: po.id, revision: 1, my_purchases: [] });
    const line = order.lines[0];
    expect(line).toMatchObject({
      item_name_ur: 'چاول', ordered_quantity: '10', received_quantity: '0', bought_quantity: '0', to_buy_quantity: '10', over_bought: false,
      conversion_factor: '20',
    });
    expect(line.prices.po_rate).toBe('4500.00');
    expect(line.prices.last).toHaveLength(2);
    expect(line.stock.total).toBe('60');
    expect(line.stock.stores).toEqual([{ location_id: store.id, name: store.name, quantity: '60' }]);

    const { po: blockedPo } = await assignedPo('Blocked', [h.poLine(rice, '10', '4500')]);
    const blocked = (await h.ok('Blocked', 'GET', `/api/purchaser/orders/${blockedPo.id}`)).json();
    expect('prices' in blocked.lines[0]).toBe(false);
    expect('stock' in blocked.lines[0]).toBe(false);
  });

  it('shops: active suppliers by name; refused characters in search are 400 (8.5, 14.2 item 4b)', async () => {
    const sup = await h.supplier();
    const found = (await h.ok('Aslam', 'GET', `/api/purchaser/shops?search=${encodeURIComponent(sup.name.slice(0, 12))}`)).json();
    expect(found).toContainEqual({ id: sup.id, name: sup.name });
    expect((await h.call('Aslam', 'GET', `/api/purchaser/shops?search=${encodeURIComponent('a‮b')}`)).statusCode).toBe(400);
    expect((await h.call('Aslam', 'GET', '/api/purchaser/shops?limit=51')).statusCode).toBe(400);
  });

  it('purchasers picker: active PURCHASER users of the branch with their open PO count (8.14)', async () => {
    const list = (await h.ok('Manager', 'GET', '/api/purchaser/purchasers')).json();
    expect(list.map((p: { display_name: string }) => p.display_name)).toEqual(['Aslam Person', 'Bilal Person', 'Blocked Person']);
    expect((await h.call('Aslam', 'GET', '/api/purchaser/purchasers')).statusCode).toBe(403);
  });
});
