import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kdsTicketFields, posOrderFields } from '../../src/pos/domain/order-live.js';
import { appendPosChanges } from '../../src/platform/outbox/data-change-writer.js';
import { markRecordLocked } from '../../src/platform/outbox/record-locks.js';
import { withTransaction } from '../../src/inventory/persistence/transaction.js';
import { createOrderInTransaction, claimRetryIdentity } from '../../src/pos/persistence/order-write.js';
import { mapMenuRace } from '../../src/pos/persistence/pg-pos-order-repository.js';
import { createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import { requestHash } from '../../src/platform/idempotency/idempotency.js';
import { BRANCH, createHarness, expectNoCustomerOrMoney, sleep, uniq } from './helpers/pos2-harness.js';

/**
 * POS-2 (docs/engineering/pos-2-contract.md 13.2): orders, department
 * tickets, Ready / take back / Done, the business day, availability, prices,
 * idempotency, audit and live data, against a real PostgreSQL schema as the
 * runtime role, through the real login and the real stream over HTTP.
 */
const h = createHarness('pos2');
type Menu = Awaited<ReturnType<typeof h.menuFixtures>>;
let m: Menu;
const key = () => `k-${randomUUID()}`;
const ITEM = (size: string, quantity: number, total: string, extra: Record<string, unknown> = {}) =>
  ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total, ...extra });
const DEAL = (quantity: number, parts: Record<string, unknown>[], total: string) =>
  ({ kind: 'DEAL', item_id: m.deal.id, quantity, parts, expected_line_total: total });
const takeaway = (lines: unknown[], total: string, extra: Record<string, unknown> = {}) =>
  ({ pos_counter_id: m.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: total, lines, ...extra });
/** The 8.3 example: 2 x Pizza Medium + cheese "No onion", Deal 1 (Pepsi + 7up), Mango = 2700 + 2000 + 300. */
const standardLines = () => [
  ITEM(m.pizza.medium, 2, '2700.00', { addon_ids: [m.cheese], instruction: '  No onion ' }),
  DEAL(1, [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 1 },
    { part_id: m.deal.drinkPart, size_id: m.sevenUp.size, quantity: 1 }], '2000.00'),
  ITEM(m.mango.size, 1, '300.00'),
];
const create = (who: string, body: unknown, k = key()) => h.call(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': k });
async function created(who: string, body: unknown, k = key()) {
  const response = await create(who, body, k);
  if (response.statusCode !== 201) throw new Error(`create: ${response.statusCode} ${response.body}`);
  return response.json();
}
const ticketOf = (order: { tickets: { id: string; department_id: string; batch_no: number }[] }, dept: string, batch = 1) =>
  order.tickets.find(t => t.department_id === dept && t.batch_no === batch)!;
const ready = (who: string, ticketId: string, lineIds?: string[]) =>
  h.call(who, 'POST', `/api/kds/tickets/${ticketId}/ready`, lineIds ? { line_ids: lineIds } : {});
const recall = (who: string, ticketId: string, lineIds?: string[]) =>
  h.call(who, 'POST', `/api/kds/tickets/${ticketId}/recall`, lineIds ? { line_ids: lineIds } : {});
const getOrder = async (id: string) => (await h.ok('Owner', 'GET', `/api/pos/orders/${id}`)).json();
/** The PosOrderRow fields (6.2) of the order detail. */
const ROW_KEYS = ['id', 'order_number', 'business_day_id', 'token_no', 'order_type', 'table_name', 'customer_name', 'counter_name', 'kitchen_status',
  'tickets_total', 'tickets_ready', 'items_total', 'grand_total', 'created_at', 'ready_at', 'done_at', 'payment_state', 'rider_id', 'pending_approval',
  'order_reference', 'customer_id', 'waiter_id', 'waiter_name', 'covers', 'planned_rider_id', 'in_due_since', 'live_version'];
const boardRow = async (orderId: string) => {
  const order = await getOrder(orderId);
  return Object.fromEntries(ROW_KEYS.map(k => [k, order[k]]));
};
const card = async (ticketId: string) => (await h.ok('Owner', 'GET', `/api/kds/tickets/${ticketId}`)).json();
const dataRow = async (type: string, id: string) =>
  (await h.admin.query('SELECT fields, department_id, live_version::text AS v FROM data_change WHERE entity_type = $1 AND entity_key = $2', [type, id])).rows[0];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  m = await h.menuFixtures();
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  await h.addUser('DrinksScreen', 'STATION', { department: m.drinksDept });
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('business day (6.4, 7.1; plan point 8)', () => {
  it('no day -> 409 NO_OPEN_DAY, nothing written', async () => {
    const response = await create('Cashier', takeaway(standardLines(), '5000.00'));
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('NO_OPEN_DAY');
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(0);
    expect(await h.count('SELECT count(*) AS n FROM pos_order_request')).toBe(0);
  });

  it('a Cashier (default seed) starts the day; a second start is 409 DAY_ALREADY_OPEN with the day; audited with the session', async () => {
    const day = (await h.ok('Cashier', 'POST', '/api/pos/days/start', {})).json();
    expect(day).toMatchObject({ status: 'OPEN', last_token: 0, order_count: 0, open_order_count: 0, opened_by_name: 'Cashier Person', closed_at: null });
    expect(day.business_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const again = await h.call('Manager', 'POST', '/api/pos/days/start', {});
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'DAY_ALREADY_OPEN', day: { id: day.id } });
    const audit = (await h.admin.query(`SELECT actor_role, session_id, after_data FROM pos_order_audit WHERE entity_type = 'DAY' AND action = 'DAY_START'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_role).toBe('CASHIER');
    expect(audit[0].session_id).not.toBeNull();
    expect((await h.call('PizzaScreen', 'POST', '/api/pos/days/start', {})).statusCode).toBe(403);
  });
});

describe('orders, department split and line content (plan points 1 – 3)', () => {
  it('one order with lines of three departments -> one ticket each, deal parts on their item\'s department, one deal price; answer = GET', async () => {
    const response = await create('Cashier', takeaway(standardLines(), '5000.00', { customer_name: ' Ali ', customer_phone: '0300-1234567' }));
    expect(response.statusCode).toBe(201);
    expect(response.headers['x-menu-version']).toBe(await h.menuVersion());
    const order = response.json();
    expect(order).toMatchObject({
      order_number: 1, token_no: 1, order_type: 'TAKEAWAY', kitchen_status: 'IN_KITCHEN', tickets_total: 3, tickets_ready: 0,
      items_total: '5000.00', customer_name: 'Ali', customer_phone: '0300-1234567', last_batch_no: 1, taken_by_name: 'Cashier Person',
    });
    expect(order.lines.map((l: { kind: string }) => l.kind)).toEqual(['ITEM', 'DEAL', 'DEAL_PART', 'DEAL_PART', 'DEAL_PART', 'ITEM']);
    const [pizzas, dealLine, dealPizza, pepsi, sevenUp, mango] = order.lines;
    expect(pizzas).toMatchObject({ unit_price: '1200.00', addons_unit_total: '150.00', line_total: '2700.00', instruction: 'No onion', department_id: m.pizzaDept,
      addons: [{ addon_id: m.cheese, name: 'Extra cheese', name_ur: 'اضافی پنیر', unit_price: '150.00' }], status: 'NEW' });
    expect(dealLine).toMatchObject({ unit_price: '2000.00', line_total: '2000.00', department_id: null, ticket_id: null, status: null });
    for (const part of [dealPizza, pepsi, sevenUp]) expect(part).toMatchObject({ unit_price: '0.00', line_total: '0.00', parent_line_id: dealLine.id });
    expect(dealPizza.ticket_id).toBe(ticketOf(order, m.pizzaDept).id);
    expect(pepsi.ticket_id).toBe(ticketOf(order, m.drinksDept).id);
    expect(sevenUp.ticket_id).toBe(ticketOf(order, m.drinksDept).id);
    expect(mango.ticket_id).toBe(ticketOf(order, m.juiceDept).id);
    expect(order).toEqual(await getOrder(order.id));
    // The audit: no phone / address in the body.
    const audit = (await h.admin.query(`SELECT after_data, session_id FROM pos_order_audit WHERE entity_id = $1 AND action = 'CREATE'`, [order.id])).rows[0];
    expect(audit.session_id).not.toBeNull();
    expect(audit.after_data).toMatchObject({ order_number: 1, token_no: 1, items_total: '5000.00' });
    expect(JSON.stringify(audit.after_data)).not.toMatch(/0300|customer/);
  });

  it('a ticket card shows size, add-ons and instruction exactly; deal part with its deal name and part label; never a price or customer data', async () => {
    const order = await created('Cashier', takeaway(standardLines(), '5000.00', { customer_name: 'Bilal', customer_phone: '03001234567' }));
    const pizza = await card(ticketOf(order, m.pizzaDept).id);
    expect(pizza).toMatchObject({ token_no: order.token_no, order_type: 'TAKEAWAY', table_name: null, department_id: m.pizzaDept, batch_no: 1, status: 'NEW', order_done: false });
    expect(pizza.lines).toEqual([
      expect.objectContaining({ kind: 'ITEM', size_name: 'Medium', quantity: 2, addons: [{ name: 'Extra cheese', name_ur: 'اضافی پنیر' }], instruction: 'No onion',
        deal_name: null, part_label: null, status: 'NEW' }),
      expect.objectContaining({ kind: 'DEAL_PART', size_name: 'Medium', quantity: 1, deal_name: expect.stringMatching(/^Deal 1/), part_label: 'Pizza', addons: [] }),
    ]);
    expectNoCustomerOrMoney(pizza, 'GET ticket');
    expectNoCustomerOrMoney((await h.ok('Owner', 'GET', '/api/kds/board')).json(), 'GET board');
    expectNoCustomerOrMoney((await dataRow('KDS_TICKET', pizza.id)).fields, 'KDS_TICKET event');
  });

  it('deal rules: missing part, unknown part, not an option, wrong sums -> 409 DEAL_CHOICE_INVALID, nothing saved; a 3 + 1 split of 2 deals is accepted; a part add-on adds its price', async () => {
    const before = await h.count('SELECT count(*) AS n FROM pos_order');
    const tokens = (await h.admin.query(`SELECT last_token FROM pos_business_day WHERE status = 'OPEN'`)).rows[0].last_token;
    const pizzaPart = { part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 };
    const cases: [Record<string, unknown>[], string][] = [
      [[pizzaPart], 'MISSING_PART'],
      [[pizzaPart, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }, { part_id: randomUUID(), size_id: m.pepsi.size, quantity: 1 }], 'UNKNOWN_PART'],
      [[pizzaPart, { part_id: m.deal.drinkPart, size_id: m.mango.size, quantity: 2 }], 'NOT_AN_OPTION'],
      [[pizzaPart, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 3 }], 'QUANTITY_MISMATCH'],
      [[{ ...pizzaPart, size_id: m.pizza.large }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }], 'NOT_AN_OPTION'],
    ];
    for (const [parts, reason] of cases) {
      const response = await create('Cashier', takeaway([DEAL(1, parts, '2000.00')], '2000.00'));
      expect({ reason, status: response.statusCode, error: response.json().error }).toEqual({ reason, status: 409, error: 'DEAL_CHOICE_INVALID' });
      expect(response.json().lines.map((l: { reason: string }) => l.reason)).toContain(reason);
    }
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(before);
    expect((await h.admin.query(`SELECT last_token FROM pos_business_day WHERE status = 'OPEN'`)).rows[0].last_token).toBe(tokens);
    // 2 x Deal 1 = 2 pizzas and 4 drinks: 3 Pepsi + 1 7up; one pizza with extra cheese (+150 x 1).
    const order = await created('Cashier', takeaway([DEAL(2, [
      { part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] },
      { part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 },
      { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 3 }, { part_id: m.deal.drinkPart, size_id: m.sevenUp.size, quantity: 1 },
    ], '4150.00')], '4150.00'));
    expect(order.items_total).toBe('4150.00');
    expect(order.lines.filter((l: { kind: string }) => l.kind === 'DEAL_PART').map((l: { line_total: string }) => l.line_total)).toEqual(['150.00', '0.00', '0.00', '0.00']);
    expect(order.tickets).toHaveLength(2);
  });

  it('price integrity: the server takes prices from the menu; an old cart -> 409 MENU_CHANGED with the line and the new total; a later price change never changes a sent order', async () => {
    const order = await created('Cashier', takeaway([ITEM(m.pizza.large, 1, '1600.00')], '1600.00'));
    const changed = await h.call('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: m.pizza.large, price: '1700', expected_price: '1600' }] });
    expect(changed.statusCode).toBe(200);
    const stale = await create('Cashier', takeaway([ITEM(m.pizza.large, 2, '3200.00')], '3200.00'));
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({
      error: 'MENU_CHANGED', menu_version: await h.menuVersion(), expected_total: '3200.00', total: '3400.00',
      lines: [{ line_index: 0, expected_line_total: '3200.00', line_total: '3400.00' }],
    });
    const after = await getOrder(order.id);
    expect(after.items_total).toBe('1600.00');
    expect(after.lines[0].unit_price).toBe('1600.00');
    await h.ok('Owner', 'PUT', '/api/pos/menu/prices', { changes: [{ target: 'SIZE', id: m.pizza.large, price: '1600', expected_price: '1700' }] });
    // A total the screen did not compute (only the order total differs) is refused too.
    const wrongTotal = await create('Cashier', takeaway([ITEM(m.pizza.large, 1, '1600.00')], '1500.00'));
    expect(wrongTotal.json()).toMatchObject({ error: 'MENU_CHANGED', expected_total: '1500.00', total: '1600.00', lines: [] });
  });

  it('order types: dine-in has no customer (with a table no token; Mahir 1.4: the table is optional); delivery needs name, phone, address (gets a token); 400 otherwise', async () => {
    const bad: Record<string, unknown>[] = [
      // Mahir 1.4 (D-1): a dine-in order without a table is no longer refused (mahir-1.4-waiter-covers.test.ts); a table on takeaway is.
      { order_type: 'TAKEAWAY', pos_table_id: m.table },
      { order_type: 'DINE_IN', pos_table_id: m.table, customer_name: 'X' },
      { order_type: 'DELIVERY', customer_name: 'X', customer_phone: '03001234567' },
      { order_type: 'TAKEAWAY', delivery_address: 'Street 1' },
      { order_type: 'TAKEAWAY', customer_phone: '12' },
      { order_type: 'TAKEAWAY', customer_name: 'A\u0007' },
      // Review fix S-MINOR-2 (contract 20): the refused characters of names; invisible-only text for a required field.
      { order_type: 'TAKEAWAY', customer_name: 'A\u00adli' },
      { order_type: 'DELIVERY', customer_name: 'Ali', customer_phone: '03001234567', delivery_address: 'Street\u2060 1' },
      { order_type: 'DELIVERY', customer_name: '\u200f \u200c', customer_phone: '03001234567', delivery_address: 'Street 1' },
      { order_type: 'DELIVERY', customer_name: 'Ali', customer_phone: '03001234567', delivery_address: '\u2800' },
    ];
    for (const extra of bad) {
      const response = await create('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', extra));
      expect({ extra, status: response.statusCode, error: response.json().error }).toEqual({ extra, status: 400, error: 'VALIDATION_ERROR' });
    }
    const dineIn = await created('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', { order_type: 'DINE_IN', pos_table_id: m.table }));
    expect(dineIn.token_no).toBeNull();
    expect(dineIn.table_name).toMatch(/^T /);
    expect((await card(dineIn.tickets[0].id))).toMatchObject({ order_type: 'DINE_IN', table_name: dineIn.table_name, token_no: null });
    // POS-4 (pos-4-contract.md 16 item 6): a delivery order names its delivery area.
    const area = await h.deliveryAreaFixture();
    // Mahir parity 1.2 (contract 3 A9): a delivery order names its customer record; the name and phone are copied from it.
    const sara = (await h.ok('Owner', 'POST', '/api/pos/customers', { name: 'Sara', phone: '+92 300 1234567', credit_allowed: false, credit_limit: '0' })).json();
    const delivery = await created('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', {
      order_type: 'DELIVERY', customer_id: sara.id, delivery_address: 'House 1, Street 2', ...area.fields,
    }));
    expect([delivery.customer_name, delivery.customer_phone]).toEqual(['Sara', '+92 300 1234567']);
    expect(delivery.token_no).toBeGreaterThan(0);
    expect(delivery.delivery_address).toBe('House 1, Street 2');
    expectNoCustomerOrMoney(await card(delivery.tickets[0].id), 'delivery card');
  });

  it('counter / table: unknown -> 404, switched off -> 409; unknown size -> 404 MENU_ITEM_NOT_FOUND; a deal size on an ITEM line -> 400', async () => {
    const line = [ITEM(m.mango.size, 1, '300.00')];
    expect((await create('Cashier', takeaway(line, '300.00', { pos_counter_id: randomUUID() }))).json().error).toBe('POS_COUNTER_NOT_FOUND');
    expect((await create('Cashier', takeaway(line, '300.00', { order_type: 'DINE_IN', pos_table_id: randomUUID() }))).json().error).toBe('POS_TABLE_NOT_FOUND');
    const offCounter = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Off') })).json().id;
    await h.ok('Owner', 'PATCH', `/api/pos/counters/${offCounter}`, { active: false });
    expect((await create('Cashier', takeaway(line, '300.00', { pos_counter_id: offCounter }))).json().error).toBe('COUNTER_INACTIVE');
    const unknown = await create('Cashier', takeaway([ITEM(randomUUID(), 1, '300.00')], '300.00'));
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ error: 'MENU_ITEM_NOT_FOUND', lines: [{ line_index: 0 }] });
    expect((await create('Cashier', takeaway([ITEM(m.deal.size, 1, '2000.00')], '2000.00'))).statusCode).toBe(400);
  });
});

describe('Idempotency-Key and tokens (plan point 7)', () => {
  it('same key twice -> one order, the replay is 201 with Idempotent-Replay: true; the same key with another body -> 409; missing / malformed key -> 400', async () => {
    const k = key();
    const body = takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00');
    const first = await create('Cashier', body, k);
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    const changes = await h.count('SELECT count(*) AS n FROM data_change');
    const replay = await create('Cashier', body, k);
    expect(replay.statusCode).toBe(201);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.json()).toEqual(first.json());
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
    expect(await h.count('SELECT count(*) AS n FROM data_change')).toBe(changes);
    const conflict = await create('Cashier', takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'), k);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error).toBe('IDEMPOTENCY_CONFLICT');
    // Another user's identical key is another identity.
    expect((await create('Manager', body, k)).headers['idempotent-replay']).toBeUndefined();
    expect((await h.call('Cashier', 'POST', '/api/pos/orders', body)).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await h.call('Cashier', 'POST', '/api/pos/orders', body, { 'idempotency-key': 'bad key!' })).json().error).toBe('INVALID_IDEMPOTENCY_KEY');
    // A refused request (4xx) leaves the key unused.
    const k2 = key();
    expect((await create('Cashier', takeaway([ITEM(m.mango.size, 1, '1.00')], '1.00'), k2)).statusCode).toBe(409);
    expect((await create('Cashier', body, k2)).statusCode).toBe(201);
  });

  it('five concurrent creates: tokens and order numbers contiguous, no gap, no duplicate', async () => {
    const before = (await h.admin.query(`SELECT max(order_number)::int AS n, (SELECT last_token FROM pos_business_day WHERE status = 'OPEN') AS t FROM pos_order`)).rows[0];
    const answers = await Promise.all(Array.from({ length: 5 }, () => create('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'))));
    expect(answers.map(a => a.statusCode)).toEqual([201, 201, 201, 201, 201]);
    const numbers = answers.map(a => a.json().order_number).sort((a, b) => a - b);
    const tokens = answers.map(a => a.json().token_no).sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2, 3, 4, 5].map(i => before.n + i));
    expect(tokens).toEqual([1, 2, 3, 4, 5].map(i => before.t + i));
  });
});

describe('Ready, take back, add items (plan points 4, 5) and live data', () => {
  it('Ready per line and per ticket; ticket and order follow; take back; POS stream gets READY within 1 s; double Ready -> 200 without event', async () => {
    const pos = await h.openStream(h.users.Cashier!.token, 'POS_ORDER');
    await pos.waitFor(e => e.event === 'hello');
    const order = await created('Cashier', takeaway(standardLines(), '5000.00'));
    const pizza = ticketOf(order, m.pizzaDept);
    const drinks = ticketOf(order, m.drinksDept);
    const juice = ticketOf(order, m.juiceDept);
    // One line of the pizza ticket (by the pizza screen): the ticket stays NEW.
    const pizzaLines = (await card(pizza.id)).lines;
    const one = await ready('PizzaScreen', pizza.id, [pizzaLines[0].id]);
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ status: 'NEW', lines: [{ status: 'READY' }, { status: 'NEW' }] });
    // The whole drinks ticket.
    expect((await ready('DrinksScreen', drinks.id)).json()).toMatchObject({ status: 'READY', ready_at: expect.any(String) });
    expect((await boardRow(order.id))).toMatchObject({ kitchen_status: 'IN_KITCHEN', tickets_ready: 1, tickets_total: 3 });
    await ready('PizzaScreen', pizza.id);
    const sent = performance.now();
    const last = await ready('Manager', juice.id);
    expect(last.json().status).toBe('READY');
    const event = await pos.waitFor(e => e.event === 'data' && e.data.id === order.id && (e.data.fields as { kitchen_status: string }).kitchen_status === 'READY', 1000);
    expect(event.at - sent).toBeLessThan(1000);
    expect(event.data.fields).toEqual({ ...(await boardRow(order.id)) });
    // Double Ready: 200, no write, no event.
    const changes = await h.count('SELECT count(*) AS n FROM data_change WHERE seq > 0');
    const seq = await h.count(`SELECT last_seq AS n FROM data_change_cursor WHERE branch_id = '${BRANCH}'`);
    const again = await ready('Manager', juice.id);
    expect(again.statusCode).toBe(200);
    expect(again.json().status).toBe('READY');
    expect(await h.count(`SELECT last_seq AS n FROM data_change_cursor WHERE branch_id = '${BRANCH}'`)).toBe(seq);
    expect(await h.count('SELECT count(*) AS n FROM data_change WHERE seq > 0')).toBe(changes);
    // Take back: ticket NEW, order back in the kitchen; ready_seq kept on take back, +1 on the next Ready.
    const back = await recall('PizzaScreen', pizza.id, [pizzaLines[0].id]);
    expect(back.json()).toMatchObject({ status: 'NEW', ready_at: null, lines: [{ status: 'NEW' }, { status: 'READY' }] });
    expect((await boardRow(order.id))).toMatchObject({ kitchen_status: 'IN_KITCHEN', ready_at: null, tickets_ready: 2 });
    const seqs = (await h.admin.query('SELECT ready_seq FROM pos_order_line WHERE id = $1', [pizzaLines[0].id])).rows[0].ready_seq;
    expect(seqs).toBe(1);
    await ready('PizzaScreen', pizza.id);
    expect((await h.admin.query('SELECT ready_seq FROM pos_order_line WHERE id = $1', [pizzaLines[0].id])).rows[0].ready_seq).toBe(2);
    // Audit rows: actor, role, session (the screen) and the changed lines.
    const audits = (await h.admin.query(
      `SELECT action, actor_role, session_id, line_ids FROM kds_ticket_audit WHERE ticket_id = $1 ORDER BY occurred_at, id`, [pizza.id])).rows;
    expect(audits.map(a => [a.action, a.actor_role, a.session_id !== null])).toEqual([
      ['READY', 'STATION', true], ['READY', 'STATION', true], ['RECALL', 'STATION', true], ['READY', 'STATION', true]]);
    expect(audits[0].line_ids).toEqual([pizzaLines[0].id]);
    // line_ids of another ticket -> 400.
    expect((await ready('Manager', juice.id, [pizzaLines[0].id])).json().error).toBe('VALIDATION_ERROR');
    pos.close();
  });

  it('add items: a new batch = new tickets with only the new lines; earlier tickets unchanged; a READY order goes back IN_KITCHEN; a Done order -> 409', async () => {
    const order = await created('Cashier', takeaway([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.pepsi.size, 1, '100.00')], '1300.00'));
    for (const ticket of order.tickets) await ready('Manager', ticket.id);
    expect((await boardRow(order.id)).kitchen_status).toBe('READY');
    const oldVersions = (await h.admin.query('SELECT id, live_version::text AS v FROM kds_ticket WHERE order_id = $1 ORDER BY id', [order.id])).rows;
    const k = key();
    const added = await h.call('Cashier', 'POST', `/api/pos/orders/${order.id}/lines`,
      { menu_version: '1', expected_batch_total: '100.00', lines: [ITEM(m.pepsi.size, 1, '100.00')] }, { 'idempotency-key': k });
    expect(added.statusCode).toBe(201);
    const after = added.json();
    expect(after).toMatchObject({ last_batch_no: 2, items_total: '1400.00', kitchen_status: 'IN_KITCHEN', ready_at: null, tickets_total: 3, tickets_ready: 2 });
    expect(after.lines.map((l: { line_no: number; batch_no: number }) => [l.line_no, l.batch_no])).toEqual([[1, 1], [2, 1], [3, 2]]);
    const newTicket = ticketOf(after, m.drinksDept, 2);
    const newCard = await card(newTicket.id);
    expect(newCard.batch_no).toBe(2);
    expect(newCard.lines).toHaveLength(1);
    expect((await h.admin.query('SELECT id, live_version::text AS v FROM kds_ticket WHERE order_id = $1 AND batch_no = 1 ORDER BY id', [order.id])).rows).toEqual(oldVersions);
    expect(after).toEqual(await getOrder(order.id));
    // Replay of add items; the ADD_LINES audit.
    const replay = await h.call('Cashier', 'POST', `/api/pos/orders/${order.id}/lines`,
      { menu_version: '1', expected_batch_total: '100.00', lines: [ITEM(m.pepsi.size, 1, '100.00')] }, { 'idempotency-key': k });
    expect(replay.headers['idempotent-replay']).toBe('true');
    const audit = (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit WHERE entity_id = $1 AND action = 'ADD_LINES'`, [order.id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].before_data).toEqual({ items_total: '1300.00', last_batch_no: 1 });
    expect(audit[0].after_data).toMatchObject({ items_total: '1400.00', last_batch_no: 2 });
    // Done -> no more items.
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    const refused = await h.call('Cashier', 'POST', `/api/pos/orders/${order.id}/lines`,
      { menu_version: '1', expected_batch_total: '100.00', lines: [ITEM(m.pepsi.size, 1, '100.00')] }, { 'idempotency-key': key() });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('ORDER_DONE');
    expect((await ready('Manager', newTicket.id)).json().error).toBe('ORDER_DONE');
    expect((await recall('Manager', newTicket.id)).json().error).toBe('ORDER_DONE');
  });

  it('Done (R-39): all Ready -> DONE; not Ready -> 409 ORDER_NOT_READY; with confirm the open lines are Ready by the cashier (HANDOVER_READY), every ticket gets order_done', async () => {
    const plain = await created('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    await ready('Manager', plain.tickets[0].id);
    expect((await h.ok('Cashier', 'POST', `/api/pos/orders/${plain.id}/done`, {}, 200)).json()).toMatchObject({ kitchen_status: 'DONE', done_by_name: 'Cashier Person' });
    // Done again: 200 unchanged.
    expect((await h.ok('Cashier', 'POST', `/api/pos/orders/${plain.id}/done`, {}, 200)).json().kitchen_status).toBe('DONE');

    const drinks = await h.openStream(h.users.DrinksScreen!.token, 'KDS_TICKET');
    await drinks.waitFor(e => e.event === 'hello');
    const order = await created('Cashier', takeaway(standardLines(), '5000.00'));
    await ready('PizzaScreen', ticketOf(order, m.pizzaDept).id);
    const refused = await h.call('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'ORDER_NOT_READY' });
    expect(refused.json().tickets.map((t: { lines_not_ready: number }) => t.lines_not_ready).sort()).toEqual([1, 2]);
    const done = (await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200)).json();
    expect(done).toMatchObject({ kitchen_status: 'DONE', tickets_ready: 3, done_at: expect.any(String), ready_at: expect.any(String) });
    const lines = (await h.admin.query(`SELECT l.status, u.role FROM pos_order_line l JOIN app_user u ON u.id = l.ready_by WHERE l.order_id = $1 AND l.ticket_id = $2`,
      [order.id, ticketOf(order, m.drinksDept).id])).rows;
    expect(lines.map(l => [l.status, l.role])).toEqual([['READY', 'CASHIER'], ['READY', 'CASHIER']]);
    const handover = (await h.admin.query(`SELECT ticket_id, actor_role FROM kds_ticket_audit WHERE order_id = $1 AND action = 'HANDOVER_READY' ORDER BY ticket_id`, [order.id])).rows;
    expect(handover.map(a => a.actor_role)).toEqual(['CASHIER', 'CASHIER']);
    const doneAudit = (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit WHERE entity_id = $1 AND action = 'DONE'`, [order.id])).rows[0];
    expect(doneAudit.before_data).toEqual({ kitchen_status: 'IN_KITCHEN' });
    expect(doneAudit.after_data.forced_ticket_ids).toHaveLength(2);
    for (const ticket of order.tickets) expect((await dataRow('KDS_TICKET', ticket.id)).fields.order_done).toBe(true);
    const event = await drinks.waitFor(e => e.event === 'data' && e.data.id === ticketOf(order, m.drinksDept).id && (e.data.fields as { order_done: boolean }).order_done);
    expect(event.data.fields).toEqual(await card(ticketOf(order, m.drinksDept).id));
    drinks.close();
  });

  it('live rows equal the read API rows for create, Ready, take back, add items and Done; the KDS_TICKET department comes from SQL', async () => {
    const order = await created('Cashier', takeaway(standardLines(), '5000.00'));
    const check = async () => {
      const row = await boardRow(order.id);
      expect((await dataRow('POS_ORDER', order.id)).fields).toEqual(row);
      for (const ticket of (await getOrder(order.id)).tickets) {
        const stored = await dataRow('KDS_TICKET', ticket.id);
        expect(stored.fields).toEqual(await card(ticket.id));
        expect(stored.department_id).toBe(ticket.department_id);
      }
    };
    await check();
    await ready('Manager', ticketOf(order, m.pizzaDept).id);
    await check();
    await recall('Manager', ticketOf(order, m.pizzaDept).id);
    await check();
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '1200.00', lines: [ITEM(m.pizza.medium, 1, '1200.00')] },
      201, { 'idempotency-key': key() });
    await check();
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    await check();
    // The writer takes the department from kds_ticket, never from the caller's row.
    const ticket = ticketOf(order, m.juiceDept);
    const forged = { ...(await card(ticket.id)), department_id: m.pizzaDept };
    await withTransaction(h.runtime, async client => {
      await client.query('SELECT id FROM kds_ticket WHERE id = $1 FOR UPDATE', [ticket.id]);
      markRecordLocked(client, 'KDS_TICKET', ticket.id);
      await appendPosChanges(client, BRANCH, { orders: [], tickets: [{ id: ticket.id, fields: kdsTicketFields(forged) }] });
    });
    expect((await dataRow('KDS_TICKET', ticket.id)).department_id).toBe(m.juiceDept);
  });

  it('size limits: a KDS_TICKET card over 16 000 bytes is sent without lines; the worst POS_ORDER row stays under 1 024 bytes', async () => {
    const instruction = 'ب'.repeat(140);
    const lines = Array.from({ length: 50 }, () => ITEM(m.pizza.medium, 1, '1350.00', { addon_ids: [m.cheese], instruction }));
    const order = await created('Cashier', takeaway(lines, '67500.00', { customer_name: 'ن'.repeat(60) }));
    const pizza = ticketOf(order, m.pizzaDept);
    const stored = await dataRow('KDS_TICKET', pizza.id);
    expect(stored.fields).toMatchObject({ lines: null, lines_omitted: true });
    expect((await card(pizza.id)).lines).toHaveLength(50);
    const worst = posOrderFields({
      id: randomUUID(), order_number: 9_999_999_999, business_day_id: randomUUID(), token_no: 99_999, order_type: 'DELIVERY',
      table_name: 'ٹ'.repeat(40), customer_name: 'ن'.repeat(60), counter_name: 'ک'.repeat(40), kitchen_status: 'IN_KITCHEN',
      tickets_total: 99, tickets_ready: 99, items_total: '99999999999.99', grand_total: '99999999999.99', created_at: '2026-12-11T10:00:00.123456Z',
      ready_at: '2026-12-11T10:00:00.123456Z', done_at: '2026-12-11T10:00:00.123456Z', payment_state: 'APPROVAL_PENDING',
      // POS-5 (pos-5-contract.md 10.1): + pending_approval, the longest kind.
      rider_id: randomUUID(), pending_approval: 'DISCOUNT',
      // Mahir 1.3 (6.4): + the reference at its maximum and the customer id.
      order_reference: 'ر'.repeat(30), customer_id: randomUUID(),
      // Mahir 1.4 (5.4): + the waiter at its maximum name and the most covers.
      waiter_id: randomUUID(), waiter_name: 'و'.repeat(40), covers: 99, planned_rider_id: randomUUID(), in_due_since: '2026-12-31T10:00:00.000000Z', live_version: '9223372036854775807',
    });
    const size = (await h.admin.query(`SELECT octet_length(($1::jsonb || jsonb_build_object('live_version', '9223372036854775807'))::text) AS n`,
      [JSON.stringify(worst)])).rows[0].n;
    expect(size).toBeLessThanOrEqual(1024);
  });
});

describe('who receives what (9.2; plan point 1)', () => {
  it('a STATION of department A receives only A\'s KDS_TICKET within 1 s; B only B\'s; a Kitchen user and a Cashier none; the all-departments Manager both', async () => {
    const kitchen = (await h.admin.query(`SELECT id FROM stock_location WHERE location_type = 'KITCHEN' LIMIT 1`)).rows[0]?.id
      ?? (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json().id;
    await h.addUser('Kitchen', 'KITCHEN', { kitchen, overrides: [['kds.ticket.view', 'GRANT'], ['pos.order.view', 'GRANT']] });
    const streams = {
      pizza: await h.openStream(h.users.PizzaScreen!.token, 'KDS_TICKET'),
      drinks: await h.openStream(h.users.DrinksScreen!.token, 'KDS_TICKET'),
      kitchen: await h.openStream(h.users.Kitchen!.token, 'KDS_TICKET,POS_ORDER'),
      cashier: await h.openStream(h.users.Cashier!.token, 'KDS_TICKET,POS_ORDER'),
      manager: await h.openStream(h.users.Manager!.token, 'KDS_TICKET,POS_ORDER'),
    };
    for (const stream of Object.values(streams)) await stream.waitFor(e => e.event === 'hello');
    expect((await streams.cashier.waitFor(e => e.event === 'hello')).data.topics).toEqual(['POS_ORDER']);
    expect((await streams.pizza.waitFor(e => e.event === 'hello')).data.topics).toEqual(['KDS_TICKET']);
    const sent = performance.now();
    const order = await created('Cashier', takeaway([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.pepsi.size, 1, '100.00')], '1300.00'));
    const pizzaTicket = ticketOf(order, m.pizzaDept).id;
    const drinksTicket = ticketOf(order, m.drinksDept).id;
    const got = await streams.pizza.waitFor(e => e.event === 'data' && e.data.id === pizzaTicket, 1000);
    expect(got.at - sent).toBeLessThan(1000);
    await streams.drinks.waitFor(e => e.event === 'data' && e.data.id === drinksTicket, 1000);
    await streams.manager.waitFor(e => e.event === 'data' && e.data.id === pizzaTicket, 1000);
    await streams.manager.waitFor(e => e.event === 'data' && e.data.id === drinksTicket, 1000);
    await streams.cashier.waitFor(e => e.event === 'data' && e.data.id === order.id, 1000);
    await sleep(300);
    expect(streams.pizza.received.filter(e => e.event === 'data').map(e => e.data.id)).toEqual([pizzaTicket]);
    expect(streams.drinks.received.filter(e => e.event === 'data').map(e => e.data.id)).toEqual([drinksTicket]);
    expect(streams.kitchen.data('KDS_TICKET')).toHaveLength(0);
    expect(streams.kitchen.data('POS_ORDER')).toHaveLength(0);
    expect(streams.cashier.data('KDS_TICKET')).toHaveLength(0);
    expect(streams.manager.data('POS_ORDER').map(e => e.data.id)).toEqual([order.id]);
    for (const event of streams.pizza.received.filter(e => e.event === 'data')) expectNoCustomerOrMoney(event.data, 'station event');
    for (const stream of Object.values(streams)) stream.close();
  });
});

describe('availability (6.9; plan point 9)', () => {
  it('PATCH -> MENU event within 1 s and gone from the selling menu; an order with it -> 409 ITEM_NOT_AVAILABLE; back on -> sellable; ?available=false lists it', async () => {
    const stream = await h.openStream(h.users.Cashier!.token, 'MENU');
    await stream.waitFor(e => e.event === 'hello');
    const sent = performance.now();
    const off = await h.call('Manager', 'PATCH', `/api/pos/menu/items/${m.mango.id}/availability`, { available: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ id: m.mango.id, available: false, sellable: false, not_sellable_reason: 'NOT_AVAILABLE' });
    expect(off.headers['x-menu-version']).toBe(await h.menuVersion());
    const event = await stream.waitFor(e => e.event === 'data' && e.data.type === 'MENU', 1000);
    expect(event.at - sent).toBeLessThan(1000);
    const menu = (await h.ok('Cashier', 'GET', '/api/pos/menu')).json();
    expect(JSON.stringify(menu)).not.toContain(m.mango.id);
    const refused = await create('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'ITEM_NOT_AVAILABLE', lines: [{ line_index: 0, menu_item_id: m.mango.id, reason: 'NOT_AVAILABLE' }] });
    const hidden = (await h.ok('Cashier', 'GET', '/api/pos/menu/items?available=false')).json();
    expect(hidden.map((i: { id: string }) => i.id)).toEqual([m.mango.id]);
    const audit = (await h.admin.query(`SELECT before_data, after_data FROM menu_audit WHERE entity_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [m.mango.id])).rows[0];
    expect(audit).toEqual({ before_data: { available: true }, after_data: { available: false } });
    // Same value: 200, nothing written (the version does not move).
    const version = await h.menuVersion();
    expect((await h.call('Manager', 'PATCH', `/api/pos/menu/items/${m.mango.id}/availability`, { available: false })).statusCode).toBe(200);
    expect(await h.menuVersion()).toBe(version);
    expect((await h.call('Cashier', 'PATCH', `/api/pos/menu/items/${m.mango.id}/availability`, { available: true })).statusCode).toBe(403);
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.mango.id}/availability`, { available: true });
    expect((await create('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'))).statusCode).toBe(201);
    stream.close();
  });

  it('a deal part option switched off: the deal answers ITEM_NOT_AVAILABLE (DEAL_PART_UNAVAILABLE); an add-on not offered -> ADDON_NOT_OFFERED', async () => {
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.sevenUp.id}/availability`, { available: false });
    const response = await create('Cashier', takeaway([DEAL(1, [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 },
      { part_id: m.deal.drinkPart, size_id: m.sevenUp.size, quantity: 2 }], '2000.00')], '2000.00'));
    expect(response.json()).toMatchObject({ error: 'ITEM_NOT_AVAILABLE', lines: [{ line_index: 0, part_index: 1, reason: 'DEAL_PART_UNAVAILABLE' }] });
    await h.ok('Manager', 'PATCH', `/api/pos/menu/items/${m.sevenUp.id}/availability`, { available: true });
    const addon = await create('Cashier', takeaway([ITEM(m.mango.size, 1, '450.00', { addon_ids: [m.cheese] })], '450.00'));
    expect(addon.json()).toMatchObject({ error: 'ITEM_NOT_AVAILABLE', lines: [{ addon_id: m.cheese, reason: 'ADDON_NOT_OFFERED' }] });
  });
});

describe('the transaction body (12.4) and the deal completeness backstop (3.4)', () => {
  it('createOrderInTransaction + a failing extra write in the same transaction -> no order, no token or number used, no live event', async () => {
    const owner = await h.contextOf(h.users.Cashier!.id);
    const before = (await h.admin.query(`SELECT (SELECT count(*) FROM pos_order)::int AS orders, (SELECT last_token FROM pos_business_day WHERE status = 'OPEN') AS token,
      (SELECT last_order_number FROM pos_order_counter)::int AS number, (SELECT count(*) FROM data_change)::int AS changes`)).rows[0];
    const body = createOrderSchema.parse(takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    const retry = { key: key(), hash: requestHash('CREATE', body) };
    await expect(withTransaction(h.runtime, async client => {
      await claimRetryIdentity(client, owner, retry);
      const createdOrder = await createOrderInTransaction(client, { body, retry }, owner);
      expect(createdOrder.order.order_number).toBe(before.number + 1);
      await client.query('INSERT INTO pos_setting (branch_id, late_after_minutes) VALUES ($1, 999)', [BRANCH]); // POS-3's payment would be here
    })).rejects.toThrow();
    const after = (await h.admin.query(`SELECT (SELECT count(*) FROM pos_order)::int AS orders, (SELECT last_token FROM pos_business_day WHERE status = 'OPEN') AS token,
      (SELECT last_order_number FROM pos_order_counter)::int AS number, (SELECT count(*) FROM data_change)::int AS changes`)).rows[0];
    expect(after).toEqual(before);
  });

  it('a deal part quantity changed in the menu between the read and the COMMIT -> the COMMIT check refuses, answered 409 MENU_CHANGED; never saved', async () => {
    const cashier = await h.contextOf(h.users.Cashier!.id);
    const body = createOrderSchema.parse(takeaway([DEAL(1, [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 },
      { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }], '2000.00')], '2000.00'));
    const before = await h.count('SELECT count(*) AS n FROM pos_order');
    // The menu change of "another POS", as the schema owner (version first, as every menu write): an UPDATE of a
    // non-key column, so it does not wait for the order transaction's key-share locks.
    const setDrinkQuantity = async (quantity: number) => {
      const client = await h.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(`UPDATE pos_menu_version SET version = version + 1 WHERE branch_id = $1`, [BRANCH]);
        await client.query('UPDATE menu_deal_part SET quantity = $2 WHERE id = $1', [m.deal.drinkPart, quantity]);
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    };
    const attempt = mapMenuRace(h.runtime, BRANCH, () => withTransaction(h.runtime, async client => {
      const retry = { key: key(), hash: requestHash('CREATE', body) };
      await claimRetryIdentity(client, cashier, retry);
      await createOrderInTransaction(client, { body, retry }, cashier);
      await setDrinkQuantity(3);
    }));
    await expect(attempt).rejects.toMatchObject({ status: 409, code: 'MENU_CHANGED' });
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(before);
    await setDrinkQuantity(2);
  });
});

describe('order board, days list and branch (6.3, 6.4, 6.8)', () => {
  it('GET /api/pos/start: day, counters, tables, late minutes and the board of the open day', async () => {
    const start = (await h.ok('Cashier', 'GET', '/api/pos/start')).json();
    expect(start.day.status).toBe('OPEN');
    expect(start.counters.map((c: { id: string }) => c.id)).toContain(m.counter);
    expect(start.tables.map((t: { id: string }) => t.id)).toEqual([m.table]);
    expect(start.late_after_minutes).toBe(15);
    expect(start.board.in_kitchen.length).toBeGreaterThan(0);
    for (const row of [...start.board.in_kitchen, ...start.board.ready]) expect(row).toEqual(await boardRow(row.id));
    expect(start.board.in_kitchen.map((r: { created_at: string }) => r.created_at)).toEqual([...start.board.in_kitchen.map((r: { created_at: string }) => r.created_at)].sort());
    expect((await h.call('PizzaScreen', 'GET', '/api/pos/start')).statusCode).toBe(403);
  });

  it('GET /api/pos/orders: by state, search by number / token / name, DONE newest first, paged', async () => {
    const order = await created('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', { customer_name: 'Zeenat Unique' }));
    const byName = (await h.ok('Cashier', 'GET', '/api/pos/orders?state=IN_KITCHEN&search=zeenat')).json();
    expect(byName.map((r: { id: string }) => r.id)).toEqual([order.id]);
    const byNumber = (await h.ok('Cashier', 'GET', `/api/pos/orders?state=IN_KITCHEN&search=${order.order_number}`)).json();
    expect(byNumber.map((r: { id: string }) => r.id)).toContain(order.id);
    const page = await h.ok('Cashier', 'GET', '/api/pos/orders?state=DONE&limit=1');
    expect(page.json()).toHaveLength(1);
    const next = page.headers['x-next-cursor'] as string;
    expect(next).toBeTruthy();
    const second = (await h.ok('Cashier', 'GET', `/api/pos/orders?state=DONE&limit=1&cursor=${next}`)).json();
    expect(second[0].done_at <= page.json()[0].done_at).toBe(true);
    expect((await h.call('Cashier', 'GET', '/api/pos/orders')).statusCode).toBe(400);
  });

  it('settings: pos.setup changes late minutes (audited); the board carries it', async () => {
    expect((await h.call('Cashier', 'PATCH', '/api/pos/settings', { late_after_minutes: 20 })).statusCode).toBe(403);
    expect((await h.ok('Manager', 'PATCH', '/api/pos/settings', { late_after_minutes: 20 })).json()).toEqual({ late_after_minutes: 20, car_service_enabled: false, delivery_limit_minutes: 40 });
    expect((await h.ok('PizzaScreen', 'GET', '/api/kds/board')).json().late_after_minutes).toBe(20);
    const audit = (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit WHERE entity_type = 'SETTING'`)).rows;
    expect(audit).toEqual([{ before_data: { late_after_minutes: 15 }, after_data: { late_after_minutes: 20 } }]);
    await h.ok('Manager', 'PATCH', '/api/pos/settings', { late_after_minutes: 15 });
  });

  it('the department board: a STATION gets only its department (with the department list of one); the Manager all departments, or one', async () => {
    const station = (await h.ok('PizzaScreen', 'GET', '/api/kds/board')).json();
    expect(station.department).toEqual({ id: m.pizzaDept, name: expect.any(String) });
    expect(station.departments.map((d: { id: string }) => d.id)).toEqual([m.pizzaDept]);
    expect(station.open.every((t: { department_id: string }) => t.department_id === m.pizzaDept)).toBe(true);
    for (const ticket of [...station.open, ...station.recent_ready]) expect(ticket).toEqual(await card(ticket.id));
    const all = (await h.ok('Manager', 'GET', '/api/kds/board')).json();
    expect(all.department).toBeNull();
    expect(new Set(all.open.map((t: { department_id: string }) => t.department_id)).size).toBeGreaterThan(1);
    const juice = (await h.ok('Manager', 'GET', `/api/kds/board?department_id=${m.juiceDept}`)).json();
    expect(juice.open.every((t: { department_id: string }) => t.department_id === m.juiceDept)).toBe(true);
    expect((await h.call('Manager', 'GET', `/api/kds/board?department_id=${randomUUID()}`)).statusCode).toBe(404);
    expect(station.open.map((t: { sent_at: string }) => t.sent_at)).toEqual([...station.open.map((t: { sent_at: string }) => t.sent_at)].sort());
  });

  it('a STATION: another department\'s ticket -> 404 (logged once per minute), its own -> 200', async () => {
    const order = await created('Cashier', takeaway([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.pepsi.size, 1, '100.00')], '1300.00'));
    const drinksTicket = ticketOf(order, m.drinksDept).id;
    const response = await ready('PizzaScreen', drinksTicket);
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe('KDS_TICKET_NOT_FOUND');
    expect((await h.call('PizzaScreen', 'GET', `/api/kds/tickets/${drinksTicket}`)).statusCode).toBe(404);
    expect((await h.call('PizzaScreen', 'GET', `/api/kds/tickets/${randomUUID()}`)).statusCode).toBe(404);
    const rows = (await h.admin.query(`SELECT details FROM identity_audit WHERE event_type = 'STATION_ACCESS_REFUSED' AND details->>'reason' = 'OTHER_DEPARTMENT'`)).rows;
    expect(rows.map(r => r.details.route).sort()).toEqual(['/api/kds/tickets/:id', '/api/kds/tickets/:id/ready']);
    expect(await h.count(`SELECT count(*) AS n FROM kds_ticket_audit WHERE ticket_id = $1`, [drinksTicket])).toBe(0);
    expect((await h.call('PizzaScreen', 'GET', `/api/kds/tickets/${ticketOf(order, m.pizzaDept).id}`)).statusCode).toBe(200);
  });

  it('another branch: every :id route answers 404', async () => {
    const order = await created('Cashier', takeaway([ITEM(m.pizza.medium, 1, '1200.00')], '1300.00'.replace('1300', '1200')));
    const ticket = order.tickets[0].id;
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id;
    await h.addUser('Other', 'MANAGER', { branch: 'branch-two' });
    const routes: [string, string, unknown?, Record<string, string>?][] = [
      ['GET', `/api/pos/orders/${order.id}`],
      ['POST', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '1200.00', lines: [ITEM(m.pizza.medium, 1, '1200.00')] }, { 'idempotency-key': key() }],
      ['POST', `/api/pos/orders/${order.id}/done`, {}],
      ['POST', `/api/pos/days/${day}/close`, {}],
      ['GET', `/api/kds/tickets/${ticket}`],
      ['POST', `/api/kds/tickets/${ticket}/ready`, {}],
      ['POST', `/api/kds/tickets/${ticket}/recall`, {}],
      ['PATCH', `/api/pos/menu/items/${m.mango.id}/availability`, { available: false }],
    ];
    for (const [method, url, payload, headers] of routes) {
      const response = await h.call('Other', method as 'GET', url, payload, headers);
      expect({ url, status: response.statusCode }).toEqual({ url, status: 404 });
    }
    expect((await h.call('Other', 'GET', `/api/kds/board?department_id=${m.pizzaDept}`)).statusCode).toBe(404);
    expect((await h.ok('Owner', 'GET', `/api/pos/orders/${order.id}`)).json().kitchen_status).toBe('IN_KITCHEN');
  });
});

describe('day close (5.5, 7.1; plan point 8)', () => {
  it('close with open orders -> 409 DAY_HAS_OPEN_ORDERS (list); a Cashier closes after Done; screens stay signed in; the next day starts tokens at 1, numbers continue', async () => {
    const stationStream = await h.openStream(h.users.PizzaScreen!.token, 'KDS_TICKET');
    await stationStream.waitFor(e => e.event === 'hello');
    const day = (await h.ok('Cashier', 'GET', '/api/pos/start')).json().day;
    const refused = await h.call('Cashier', 'POST', `/api/pos/days/${day.id}/close`, {});
    expect(refused.statusCode).toBe(409);
    const open = refused.json();
    expect(open.error).toBe('DAY_HAS_OPEN_ORDERS');
    expect(open.count).toBeGreaterThan(0);
    expect(open.orders.length).toBe(Math.min(open.count, 50));
    const ids = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [day.id])).rows.map(r => r.id);
    for (const id of ids) await h.ok('Cashier', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    // POS-3 (pos-3-contract.md 8.5): unpaid orders and open shifts also block; pay every order in a shift, close it.
    expect((await h.call('Cashier', 'POST', `/api/pos/days/${day.id}/close`, {})).json().error).toBe('DAY_HAS_UNPAID_ORDERS');
    const shift = (await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: m.counter, opening_float: '0' })).json();
    const cash = (await h.ok('Cashier', 'GET', '/api/pos/start')).json().payment_methods.find((x: { kind: string }) => x.kind === 'CASH').id;
    const unpaid = (await h.admin.query(`SELECT id, items_total::text AS t FROM pos_order WHERE business_day_id = $1 AND paid_at IS NULL`, [day.id])).rows;
    for (const order of unpaid) {
      await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/payments`, {
        expected_bill_total: order.t, parts: [{ method_id: cash, amount: order.t, tendered: order.t }],
      }, 201, { 'idempotency-key': key() });
    }
    expect((await h.call('Cashier', 'POST', `/api/pos/days/${day.id}/close`, {})).json().error).toBe('DAY_HAS_OPEN_SHIFTS');
    const figures = (await h.ok('Cashier', 'GET', '/api/pos/shifts/current')).json().shift.figures;
    await h.ok('Cashier', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: figures.expected_cash, expected_cash: figures.expected_cash }, 200);
    const lastNumber = await h.count('SELECT max(order_number)::int AS n FROM pos_order');
    const closed = (await h.ok('Cashier', 'POST', `/api/pos/days/${day.id}/close`, {}, 200)).json();
    expect(closed).toMatchObject({ status: 'CLOSED', closed_by_name: 'Cashier Person', open_order_count: 0 });
    expect((await h.call('Cashier', 'POST', `/api/pos/days/${day.id}/close`, {})).json().error).toBe('DAY_NOT_OPEN');
    expect((await h.call('Cashier', 'POST', `/api/pos/days/${randomUUID()}/close`, {})).json().error).toBe('POS_BUSINESS_DAY_NOT_FOUND');
    // Screens stay signed in: no session ended, the stream stays open, the next request works.
    expect(await h.count(`SELECT count(*) AS n FROM user_session WHERE revoked_at IS NOT NULL AND user_id = $1`, [h.users.PizzaScreen!.id])).toBe(0);
    expect((await h.call('PizzaScreen', 'GET', '/api/kds/board')).statusCode).toBe(200);
    await sleep(200);
    expect(stationStream.received.some(e => e.event === 'revoked')).toBe(false);
    expect(stationStream.ended()).toBe(false);
    await h.ok('Cashier', 'POST', '/api/pos/days/start', {});
    const next = await created('Cashier', takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    expect(next.token_no).toBe(1);
    expect(next.order_number).toBe(lastNumber + 1);
    const days = (await h.ok('Cashier', 'GET', '/api/pos/days')).json();
    expect(days.map((d: { status: string }) => d.status)).toEqual(['OPEN', 'CLOSED']);
    const audits = (await h.admin.query(`SELECT action, actor_role FROM pos_order_audit WHERE entity_type = 'DAY' ORDER BY occurred_at`)).rows;
    expect(audits.map(a => [a.action, a.actor_role])).toEqual([['DAY_START', 'CASHIER'], ['DAY_CLOSE', 'CASHIER'], ['DAY_START', 'CASHIER']]);
    stationStream.close();
  });
});
