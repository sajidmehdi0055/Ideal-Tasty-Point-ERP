import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.5, upgrade from 202612250010 (docs/engineering/mahir-1.5-remarks-contract.md 8 "Done when"):
 * orders of every type (paid, unpaid, Done, one with a waiter) and setup audit rows (table, waiter) made before the
 * migration; 1.5 is stepped back (no 1.5 data) and applied again over them (the widened menu_audit checks validate
 * every row), the shipped grants applied again; then the same orders still get items, are paid, Done, and the day is
 * closed, and a new order carries remarks.
 */
const h = createHarness('mahir15up');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const send = (body: Json) => f.send('Cashier', body);
const addItems = (orderId: string) => h.call('Cashier', 'POST', `/api/pos/orders/${orderId}/lines`,
  { menu_version: '1', expected_batch_total: '300.00', lines: mango() }, { 'idempotency-key': key() });
const cash = (total: string) => f.payment(total, [f.cash(total)]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('upgrade over existing orders and setup audit rows', () => {
  it('old orders and audit rows stay valid through Down / Up; the orders still get items, are paid, Done and day-closed', async () => {
    await h.ok('Manager', 'PATCH', '/api/pos/settings', { car_service_enabled: true }, 200);
    const area = (await h.deliveryAreaFixture('50')).fields;
    const shop = await f.customer({ credit_limit: '5000' });
    const waiter = (await h.ok('Manager', 'POST', '/api/pos/waiters', { name: 'Ali' })).json();
    const dineOpen = await send({ ...f.dineIn(mango(), '300.00'), waiter_id: waiter.id, covers: 2 });
    const dinePaid = await f.paid('Cashier', f.dineIn(mango(), '300.00'), cash('300.00'));
    const dineDone = await send(f.dineIn(mango(), '300.00'));
    await h.ok('Cashier', 'POST', `/api/pos/orders/${dineDone.id}/done`, { confirm_not_ready: true }, 200);
    const take = await send(f.takeaway(mango(), '300.00'));
    const del = await send(f.delivery(mango(), '300.00'));
    const market = await f.paid('Cashier', {
      pos_counter_id: m.counter, order_type: 'MARKET_DELIVERY', menu_version: '1', expected_total: '300.00', lines: mango(),
      delivery_address: 'Shop 4', customer_id: shop.id, ...area,
    }, f.payment('350.00', [f.credit('350.00', shop.id)]));
    const car = await send(f.takeaway(mango(), '300.00', m.counter, { order_type: 'CAR_SERVICE', order_reference: 'LEA-1' }));
    const audits = await h.count(`SELECT count(*) AS n FROM menu_audit WHERE entity_type IN ('TABLE', 'WAITER', 'COUNTER', 'DEPARTMENT')`);
    expect(audits).toBeGreaterThan(0);

    // Step 1.5 back (nothing of 1.5 exists) and apply it again over these rows; grants as a deployment applies them.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, '202612260010_pos_remarks');
    await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'kitchen_remark'`, [h.schema])).toBe(0);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await h.count(`SELECT count(*) AS n FROM menu_audit WHERE entity_type IN ('TABLE', 'WAITER', 'COUNTER', 'DEPARTMENT')`)).toBe(audits);
    expect(await h.count('SELECT count(*) AS n FROM pos_order WHERE kitchen_remark IS NOT NULL OR bill_remark IS NOT NULL')).toBe(0);
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${dinePaid.order.id}`)).json())
      .toMatchObject({ payment_state: 'PAID', kitchen_remark: null, bill_remark: null });
    expect((await h.ok('Cashier', 'GET', `/api/pos/bills/${dinePaid.bill.id}`)).json().receipt).toMatchObject({ bill_remark: null });

    // Items, payment, Done; a new order with remarks; the day closes.
    const added = await addItems(dineOpen.id);
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ waiter_name: 'Ali', covers: 2, kitchen_remark: null, bill_remark: null });
    for (const id of [take.id, del.id, car.id]) expect((await addItems(id)).statusCode).toBe(201);
    const fresh = await send(f.takeaway(mango(), '300.00', m.counter, { kitchen_remark: 'Kam mirch', bill_remark: 'Party' }));
    expect(fresh).toMatchObject({ kitchen_remark: 'Kam mirch', bill_remark: 'Party' });
    expect((await h.ok('Manager', 'POST', '/api/pos/ready-notes', { name: 'No onion' })).json().name).toBe('No onion');
    for (const [id, total] of [[dineOpen.id, '600.00'], [dineDone.id, '300.00'], [take.id, '600.00'], [del.id, '600.00'], [car.id, '600.00'],
      [fresh.id, '300.00']] as const) {
      expect((await f.payLater('Cashier', id, cash(total))).statusCode).toBe(201);
    }
    for (const id of [dineOpen.id, dinePaid.order.id, take.id, del.id, market.order.id, car.id, fresh.id]) {
      await h.ok('Cashier', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    }
    await f.closeOwnShift('Cashier');
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const closed = await h.call('Owner', 'POST', `/api/pos/days/${day}/close`, {});
    expect(closed.statusCode).toBe(200);
    expect((await h.admin.query('SELECT status FROM pos_business_day WHERE id = $1', [day])).rows[0].status).toBe('CLOSED');
  }, 120_000);
});
