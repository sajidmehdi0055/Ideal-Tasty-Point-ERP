import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.4, upgrade from 202612240010 (docs/engineering/mahir-1.4-waiter-covers-contract.md 8 "Done
 * when"): Dine-in (with a table), Takeaway, Delivery, Market Delivery and Car Service orders (paid, unpaid, Done) made
 * before the migration; 1.4 is stepped back (no 1.4 data) and applied again over them (the re-added checks validate
 * every row), the shipped grants applied again; then the same orders still get items (the dine-in one a waiter and
 * covers), are paid, Done, and the day is closed.
 */
const h = createHarness('mahir14up');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const send = (body: Json) => f.send('Cashier', body);
const addItems = (orderId: string, extra: Json = {}) => h.call('Cashier', 'POST', `/api/pos/orders/${orderId}/lines`,
  { menu_version: '1', expected_batch_total: '300.00', lines: mango(), ...extra }, { 'idempotency-key': key() });
const cash = (total: string) => f.payment(total, [f.cash(total)]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('upgrade over existing orders', () => {
  it('old orders stay valid through Down / Up and can still get items, be paid, Done and day-closed', async () => {
    await h.ok('Manager', 'PATCH', '/api/pos/settings', { car_service_enabled: true }, 200);
    const area = (await h.deliveryAreaFixture('50')).fields;
    const shop = await f.customer({ credit_limit: '5000' });
    const dineOpen = await send(f.dineIn(mango(), '300.00'));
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

    // Step 1.4 back (nothing of 1.4 exists) and apply it again over these rows; grants as a deployment applies them.
    // Later slices (no data of their own here) step back first.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, '202612250010_pos_waiter_covers');
    await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'waiter_id'`, [h.schema])).toBe(0);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    const rows = (await h.admin.query(`SELECT order_type, waiter_id, covers, token_no IS NULL AS no_token FROM pos_order ORDER BY order_number`)).rows;
    expect(rows).toEqual([
      { order_type: 'DINE_IN', waiter_id: null, covers: null, no_token: true }, { order_type: 'DINE_IN', waiter_id: null, covers: null, no_token: true },
      { order_type: 'DINE_IN', waiter_id: null, covers: null, no_token: true }, { order_type: 'TAKEAWAY', waiter_id: null, covers: null, no_token: false },
      { order_type: 'DELIVERY', waiter_id: null, covers: null, no_token: false }, { order_type: 'MARKET_DELIVERY', waiter_id: null, covers: null, no_token: false },
      { order_type: 'CAR_SERVICE', waiter_id: null, covers: null, no_token: false },
    ]);
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${dinePaid.order.id}`)).json()).toMatchObject({ payment_state: 'PAID', waiter_id: null, covers: null });

    // Items (the old dine-in order gets a waiter and covers), payment, Done; the day closes.
    const waiter = (await h.ok('Manager', 'POST', '/api/pos/waiters', { name: 'Ali' })).json();
    const added = await addItems(dineOpen.id, { waiter_id: waiter.id, covers: 3 });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ waiter_name: 'Ali', covers: 3, table_name: dineOpen.table_name });
    for (const id of [take.id, del.id, car.id]) expect((await addItems(id)).statusCode).toBe(201);
    expect((await addItems(take.id, { covers: 2 })).json().error).toBe('NOT_A_DINE_IN_ORDER');
    for (const [id, total] of [[dineOpen.id, '600.00'], [dineDone.id, '300.00'], [take.id, '600.00'], [del.id, '600.00'], [car.id, '600.00']] as const) {
      expect((await f.payLater('Cashier', id, cash(total))).statusCode).toBe(201);
    }
    for (const id of [dineOpen.id, dinePaid.order.id, take.id, del.id, market.order.id, car.id]) {
      await h.ok('Cashier', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    }
    await f.closeOwnShift('Cashier');
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const closed = await h.call('Owner', 'POST', `/api/pos/days/${day}/close`, {});
    expect(closed.statusCode).toBe(200);
    expect((await h.admin.query('SELECT status FROM pos_business_day WHERE id = $1', [day])).rows[0].status).toBe('CLOSED');
  }, 120_000);
});
