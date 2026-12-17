import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.3, upgrade from 202612230010 (docs/engineering/mahir-1.3-order-types-contract.md 9 "Done
 * when"): a day with Dine-in, Takeaway and Delivery orders (paid, unpaid, with a rider, with a pending credit request)
 * made before the migration; 1.3 is stepped back (no 1.3 data) and applied again over them (the re-added constraints
 * validate every row), the shipped grants applied again; then the same orders are paid, approved, handed over,
 * received, Done and the day is closed.
 */
const h = createHarness('mahir13up');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const send = (body: Json) => f.send('Cashier', body);
const handover = async (rider: string, orderIds: string[]) =>
  (await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: orderIds, confirm_not_ready: true }, 201, { 'idempotency-key': key() })).json();

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('upgrade over existing orders', () => {
  it('old orders stay valid through Down / Up and can still be paid, handed over, received, Done and day-closed', async () => {
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Rider'), phone: '0300 2223334' })).json().id as string;
    const mango = [ITEM(m.mango.size, 1, '300.00')];
    const dine = await send(f.dineIn(mango, '300.00'));
    const take = await f.paid('Cashier', f.takeaway(mango, '300.00'), f.payment('300.00', [f.cash('300.00')]));
    const delOut = await send(f.delivery(f.burger(1), '850.00'));
    const delPaid = await f.paid('Cashier', f.delivery(f.burger(1), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    const shop = await f.customer({ credit_limit: '100' });
    const delPending = await f.paid('Cashier', { ...f.delivery(f.burger(1), '850.00'), customer_id: shop.id },
      f.payment('850.00', [f.credit('850.00', shop.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(delPending.order.payment_state).toBe('APPROVAL_PENDING');
    const firstSlip = await handover(rider, [delOut.id]);

    // Step 1.3 back (nothing of 1.3 exists) and apply it again over these rows; grants as a deployment applies them.
    // Later slices (no data of their own here) step back first.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, '202612240010_pos_order_types_reference');
    await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'order_reference'`, [h.schema])).toBe(0);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    const rows = (await h.admin.query(`SELECT order_type, order_reference FROM pos_order ORDER BY order_number`)).rows;
    expect(rows).toEqual([
      { order_type: 'DINE_IN', order_reference: null }, { order_type: 'TAKEAWAY', order_reference: null }, { order_type: 'DELIVERY', order_reference: null },
      { order_type: 'DELIVERY', order_reference: null }, { order_type: 'DELIVERY', order_reference: null },
    ]);
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${take.order.id}`)).json()).toMatchObject({ payment_state: 'PAID', order_reference: null });

    // Paid, approved, handed over, received, Done; the day closes.
    expect((await f.payLater('Cashier', dine.id, f.payment('300.00', [f.cash('300.00')]))).statusCode).toBe(201);
    expect((await h.call('Manager', 'POST', `/api/pos/credit-requests/${delPending.credit_request.id}/decision`, { decision: 'APPROVE' })).statusCode).toBe(200);
    const secondSlip = await handover(rider, [delPaid.order.id, delPending.order.id]);
    expect(secondSlip.slip.handovers.map((x: Json) => x.paid_before)).toEqual([true, true]);
    const handovers = [...firstSlip.slip.handovers, ...secondSlip.slip.handovers].map((x: Json) => ({ handover_id: x.id }));
    await h.ok('Cashier', 'POST', `/api/pos/riders/${rider}/receipts`, { handovers, change_slip_ids: [], expected_total: '850.00' }, 201, { 'idempotency-key': key() });
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${delOut.id}`)).json().payment_state).toBe('PAID');
    for (const id of [dine.id, take.order.id]) await h.ok('Cashier', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    await f.closeOwnShift('Cashier');
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const closed = await h.call('Owner', 'POST', `/api/pos/days/${day}/close`, {});
    expect(closed.statusCode).toBe(200);
    expect((await h.admin.query('SELECT status FROM pos_business_day WHERE id = $1', [day])).rows[0].status).toBe('CLOSED');
  }, 120_000);
});
