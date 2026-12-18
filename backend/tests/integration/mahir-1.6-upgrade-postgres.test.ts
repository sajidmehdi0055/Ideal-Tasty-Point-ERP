import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.6, upgrade from 202612260010 (docs/engineering/mahir-1.6-hold-drafts-contract.md 8 "Done
 * when"): a closed day and an open day with orders of every kind (paid, unpaid, Done, with remarks) and their live rows
 * made before the migration; 1.6 is stepped back (no 1.6 data) and applied again over them (the widened data_change
 * type check validates every live row), the shipped grants applied again; then the same orders still get items, are
 * paid, bumped and Done, a draft is held and resumed, and the day is closed with a draft still open.
 */
const h = createHarness('mahir16up');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const send = (body: Json) => f.send('Cashier', body);
const cash = (total: string) => f.payment(total, [f.cash(total)]);
const draftBody = () => ({
  pos_counter_id: m.counter, order_type: 'TAKEAWAY', lines: [{ line_kind: 'ITEM', menu_item_id: m.mango.id, menu_item_size_id: m.mango.size,
    deal_part_id: null, item_name: 'Mango', size_name: null, quantity: 1, unit_price: '300', addons: [], instruction: null }],
});

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('upgrade over closed and open days, orders and live rows', () => {
  it('old rows stay valid through Down / Up; orders still get items, are paid, bumped, Done; drafts work; the day closes with a draft open', async () => {
    // Day 1: an order paid and Done, then the day closed.
    await f.openShift('Cashier', m.counter, '0');
    const old = await f.paid('Cashier', f.takeaway(mango(), '300.00'), cash('300.00'));
    await h.ok('Cashier', 'POST', `/api/pos/orders/${old.order.id}/done`, { confirm_not_ready: true }, 200);
    await f.closeOwnShift('Cashier');
    const day1 = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    await h.ok('Manager', 'POST', `/api/pos/days/${day1}/close`, {}, 200);
    // Day 2 (open): orders of several kinds.
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    await f.openShift('Cashier', m.counter, '0');
    const dine = await send(f.dineIn(mango(), '300.00'));
    const take = await send(f.takeaway(mango(), '300.00', m.counter, { kitchen_remark: 'Kam mirch', bill_remark: 'Party' }));
    const del = await send(f.delivery(mango(), '300.00'));
    const paid = await f.paid('Cashier', f.takeaway(mango(), '300.00'), cash('300.00'));
    const liveRows = await h.count(`SELECT count(*) AS n FROM data_change`);
    expect(liveRows).toBeGreaterThan(0);

    // Step 1.6 back (nothing of 1.6 exists) and apply it again over these rows; grants as a deployment applies them.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, '202612270010_pos_order_drafts');
    await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'pos_order_draft'`, [h.schema]))
      .toBe(0);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    expect(await h.count(`SELECT count(*) AS n FROM data_change`)).toBe(liveRows);
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${take.id}`)).json()).toMatchObject({ kitchen_remark: 'Kam mirch', bill_remark: 'Party' });

    // Items, payment, bump (Ready), Done.
    for (const id of [dine.id, take.id, del.id]) {
      const added = await h.call('Cashier', 'POST', `/api/pos/orders/${id}/lines`, { menu_version: '1', expected_batch_total: '300.00', lines: mango() },
        { 'idempotency-key': key() });
      expect(added.statusCode).toBe(201);
    }
    for (const id of [dine.id, take.id, del.id]) expect((await f.payLater('Cashier', id, cash('600.00'))).statusCode).toBe(201);
    const card = (await h.ok('Owner', 'GET', '/api/kds/board')).json().open.find((c: Json) => c.order_id === dine.id);
    expect((await h.call('Owner', 'POST', `/api/kds/tickets/${card.id}/ready`, {})).statusCode).toBe(200);

    // Drafts: hold two, resume one; the other stays open through the day close.
    const one = (await h.ok('Cashier', 'POST', '/api/pos/drafts', draftBody(), 201, { 'idempotency-key': key() })).json();
    const two = (await h.ok('Cashier', 'POST', '/api/pos/drafts', draftBody(), 201, { 'idempotency-key': key() })).json();
    expect((await h.ok('Cashier', 'POST', `/api/pos/drafts/${one.id}/resume`, { pos_counter_id: m.counter }, 200)).json().status).toBe('RESUMED');
    for (const id of [dine.id, take.id, del.id, paid.order.id]) {
      await h.ok('Cashier', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    }
    await f.closeOwnShift('Cashier');
    const day2 = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const closed = await h.call('Owner', 'POST', `/api/pos/days/${day2}/close`, {});
    expect([closed.statusCode, closed.statusCode === 200 ? null : closed.body]).toEqual([200, null]);
    expect((await h.ok('Cashier', 'GET', `/api/pos/drafts?pos_counter_id=${m.counter}`)).json().items).toEqual([]);
    const ended = await h.call('Cashier', 'POST', `/api/pos/drafts/${two.id}/discard`, { pos_counter_id: m.counter });
    expect([ended.statusCode, ended.json().status]).toEqual([409, 'EXPIRED']);
  }, 180_000);
});
