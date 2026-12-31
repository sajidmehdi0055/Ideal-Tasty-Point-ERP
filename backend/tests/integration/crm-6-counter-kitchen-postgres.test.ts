import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, expectNoCustomerOrMoney, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { mapWaiterRace } from '../../src/pos/persistence/pg-pos-order-repository.js';

/**
 * CRM-6 on real PostgreSQL (docs/engineering/crm-6-counter-kitchen-contract.md 4, 7: AC-1 to AC-12, the server side):
 * a saved customer on a dine-in order at Send and Pay & Send, set, changed and removed afterwards ("Add items" and the
 * PUT), the allergy the order keeps on the detail, the kitchen cards and their live rows, the Cashier's write of allergy
 * and preference, the Counter's customer answers, and that money and the customer figures are as before. Real login,
 * the shipped runtime-grants.sql. The database's own rules: crm-6-db-postgres.test.ts.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const h = createHarness('crm6');
const f = pos3(h);
let m: Menu;
let nuts: Json;
let plain: Json;
let off: Json;
let foreign: string;
const NUTS = 'Mungphali (peanut)';
const OTHER_BRANCH = 'branch-other';

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
/** A pizza and a mango: two departments, so two kitchen cards. */
const two = () => [ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.mango.size, 1, '300.00')];
const dineIn = (extra: Json = {}, lines: unknown[] = mango(), total = '300.00') => ({ ...f.dineIn(lines, total), ...extra });
const createOrder = (who: string, body: Json) => h.call(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': key() });
const send = (extra: Json = {}, lines?: unknown[], total?: string) => f.send('Cashier', dineIn(extra, lines, total)) as Promise<Json>;
const addItems = (orderId: string, extra: Json = {}, who = 'Cashier') => h.call(who, 'POST', `/api/pos/orders/${orderId}/lines`,
  { menu_version: '1', expected_batch_total: '300.00', lines: mango(), ...extra }, { 'idempotency-key': key() });
const setCustomer = (orderId: string, customerId: string | null, who = 'Cashier') => h.call(who, 'PUT', `/api/pos/orders/${orderId}/customer`, { customer_id: customerId });
const getOrder = async (id: string) => (await h.ok('Cashier', 'GET', `/api/pos/orders/${id}`)).json() as Json;
const outcome = async (response: Promise<{ statusCode: number; json: () => Json }>) => { const r = await response; return [r.statusCode, r.json().error]; };
const live = async (type: 'POS_ORDER' | 'KDS_TICKET', id: string) =>
  (await h.admin.query(`SELECT fields, live_version::text AS v FROM data_change WHERE entity_type = $1 AND entity_key = $2`, [type, id])).rows[0] as Json;
const cards = async (orderId: string, who = 'Owner') => {
  const board = (await h.ok(who, 'GET', '/api/kds/board')).json() as Json;
  return [...board.open, ...board.recent_ready].filter((card: Json) => card.order_id === orderId) as Json[];
};
const orderAudits = async (id: string, action: string) => (await h.admin.query(`SELECT actor_id, actor_role, occurred_at, before_data, after_data FROM pos_order_audit
  WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = $2 ORDER BY occurred_at, id`, [id, action])).rows as Json[];
const customerAudits = async (id: string) => (await h.admin.query(`SELECT actor_id, action, before_data, after_data FROM pos_money_audit
  WHERE entity_type = 'CUSTOMER' AND entity_id = $1 ORDER BY occurred_at, id`, [id])).rows as Json[];
const orderRow = async (id: string) => (await h.admin.query(`SELECT customer_id, customer_name, customer_phone, customer_allergy, items_total::text AS items_total,
  last_batch_no, kitchen_status, paid_at FROM pos_order WHERE id = $1`, [id])).rows[0] as Json;
const customer = (name: string, extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', name: uniq(name), ...extra }) as Promise<Json>;
const patchTexts = (id: string, body: Json, who = 'Cashier') => h.call(who, 'PATCH', `/api/pos/customers/${id}/allergy-preference`, body);
const lookup = async (q: string) => ((await h.ok('Cashier', 'GET', `/api/pos/customers/lookup?q=${encodeURIComponent(q)}`)).json().items as Json[]);
/** Every key and every text of an answer, for "never carries". */
const walk = (value: unknown, keys: string[] = [], texts: string[] = []) => {
  if (Array.isArray(value)) value.forEach(v => walk(v, keys, texts));
  else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) { keys.push(k); walk(v, keys, texts); }
  else if (typeof value === 'string') texts.push(value);
  return { keys, texts };
};
const noAllergy = (value: unknown, where: string) => {
  const { keys, texts } = walk(value);
  expect({ where, keys: keys.filter(k => /allerg|preference/i.test(k)), texts: texts.filter(t => t.includes('Mungphali')) }).toEqual({ where, keys: [], texts: [] });
};
const kitchenOnly = (value: unknown, where: string) => {
  expectNoCustomerOrMoney(value, where);
  expect({ where, bad: walk(value).keys.filter(k => ['preference', 'customer_id', 'phone', 'credit_limit', 'note'].includes(k)) }).toEqual({ where, bad: [] });
};

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoCreate', 'CASHIER', { overrides: [['pos.order.create', 'DENY']] });
  await h.addUser('NoView', 'CASHIER', { overrides: [['customer.view', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: OTHER_BRANCH });
  ({ m } = await f.setUpMenu());
  await h.addUser('JuiceScreen', 'STATION', { department: m.juiceDept });
  await f.openShift('Cashier', m.counter, '0');
  nuts = await customer('Nuts', { allergy: NUTS, preference: 'Kam mirch' });
  plain = await customer('Plain');
  off = await customer('Off', { allergy: 'Anda' });
  await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { active: false });
  foreign = randomUUID();
  await h.admin.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by) VALUES ($1, $2, 'Foreign', '0300 9999999', $3)`,
    [foreign, OTHER_BRANCH, h.users.Other!.id]);
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('Send and Pay & Send (AC-1, AC-2, AC-3)', () => {
  it('AC-1: a dine-in order without a customer is as before: no name, phone or allergy on the order, the card, the live rows, the audit and the bill', async () => {
    const order = await send();
    expect(order).toMatchObject({ order_type: 'DINE_IN', customer_id: null, customer_name: null, customer_phone: null, customer_allergy: null });
    expect(await getOrder(order.id)).toMatchObject({ customer_id: null, customer_name: null, customer_phone: null, customer_allergy: null });
    const [card] = await cards(order.id);
    expect(card).toMatchObject({ customer_name: null, customer_allergy: null });
    expect((await live('KDS_TICKET', card!.id)).fields).toMatchObject({ customer_name: null, customer_allergy: null });
    const row = (await live('POS_ORDER', order.id)).fields;
    expect(row).toMatchObject({ customer_id: null, customer_name: null });
    expect(row).not.toHaveProperty('customer_allergy');
    const audit = (await orderAudits(order.id, 'CREATE'))[0]!.after_data;
    expect(audit).not.toHaveProperty('customer_id');
    expect(audit).not.toHaveProperty('allergy');
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json().receipt).toMatchObject({ customer_name: null, customer_phone: null });
  });

  it('AC-2: with a customer the server copies his name, phone and allergy (Send and Pay & Send); the board row has no allergy', async () => {
    const sent = await send({ customer_id: nuts.id });
    expect(sent).toMatchObject({ customer_id: nuts.id, customer_name: nuts.name, customer_phone: nuts.phone, customer_allergy: NUTS });
    expect(await getOrder(sent.id)).toMatchObject({ customer_id: nuts.id, customer_name: nuts.name, customer_phone: nuts.phone, customer_allergy: NUTS });
    expect(await orderRow(sent.id)).toMatchObject({ customer_id: nuts.id, customer_name: nuts.name, customer_phone: nuts.phone, customer_allergy: NUTS });
    expect((await orderAudits(sent.id, 'CREATE'))[0]!.after_data).toMatchObject({ customer_id: nuts.id });
    const board = (await h.ok('Cashier', 'GET', '/api/pos/orders?state=IN_KITCHEN&limit=200')).json() as Json[];
    expect(board.find(row => row.id === sent.id)).toMatchObject({ customer_id: nuts.id, customer_name: nuts.name });
    expect(board.find(row => row.id === sent.id)).not.toHaveProperty('customer_allergy');
    expect((await live('POS_ORDER', sent.id)).fields).not.toHaveProperty('customer_allergy');
    const paid = await f.paid('Cashier', dineIn({ customer_id: nuts.id, pos_table_id: undefined }), f.payment('300.00', [f.cash('300.00')]));
    expect(paid.order).toMatchObject({ customer_id: nuts.id, customer_name: nuts.name, customer_phone: nuts.phone, customer_allergy: NUTS, payment_state: 'PAID' });
    // A customer without an allergy: the name and phone, no allergy.
    expect(await send({ customer_id: plain.id })).toMatchObject({ customer_id: plain.id, customer_name: plain.name, customer_allergy: null });
  });

  it('AC-2: another branch\'s or an unknown customer 404, a switched-off one 409; a typed name or phone on dine-in 400 (both routes); nothing written', async () => {
    const before = await h.count('SELECT count(*) AS n FROM pos_order');
    for (const id of [foreign, randomUUID()]) {
      expect(await outcome(createOrder('Cashier', dineIn({ customer_id: id })))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
      expect(await outcome(f.payAndSend('Cashier', dineIn({ customer_id: id }), f.payment('300.00', [f.cash('300.00')])))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    }
    expect(await outcome(createOrder('Cashier', dineIn({ customer_id: off.id })))).toEqual([409, 'CUSTOMER_INACTIVE']);
    expect(await outcome(f.payAndSend('Cashier', dineIn({ customer_id: off.id }), f.payment('300.00', [f.cash('300.00')])))).toEqual([409, 'CUSTOMER_INACTIVE']);
    for (const typed of [{ customer_name: 'Walk-in' }, { customer_phone: '0300 1234567' }, { customer_id: nuts.id, customer_name: 'Walk-in' }, { customer_id: nuts.id, customer_phone: '0300 1234567' }]) {
      expect(await outcome(createOrder('Cashier', dineIn(typed)))).toEqual([400, 'VALIDATION_ERROR']);
      expect(await outcome(f.payAndSend('Cashier', dineIn(typed), f.payment('300.00', [f.cash('300.00')])))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(before);
  });

  it('AC-3: customer_allergy in any request body is 400', async () => {
    const order = await send({ customer_id: plain.id });
    expect(await outcome(createOrder('Cashier', dineIn({ customer_id: plain.id, customer_allergy: 'Doodh' })))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await outcome(createOrder('Cashier', f.takeaway(mango(), '300.00', m.counter, { customer_id: plain.id, customer_allergy: 'Doodh' })))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await outcome(f.payAndSend('Cashier', dineIn({ customer_id: plain.id, customer_allergy: 'Doodh' }), f.payment('300.00', [f.cash('300.00')])))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await outcome(addItems(order.id, { customer_allergy: 'Doodh' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await outcome(h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/customer`, { customer_id: nuts.id, customer_allergy: 'Doodh' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await outcome(h.call('Cashier', 'POST', '/api/pos/customers/counter', { name: 'X Y', phone: '0301 4444444', customer_allergy: 'Doodh' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await orderRow(order.id)).toMatchObject({ customer_id: plain.id, customer_allergy: null, last_batch_no: 1 });
  });
});

describe('the customer of a sent dine-in order: PUT (AC-4, AC-5, AC-7)', () => {
  it('set, change and remove: name, phone and allergy follow; total, batch, kitchen state, lines and tickets do not; who, when, before and after are recorded', async () => {
    const order = await send({}, two(), '1500.00');
    expect(order.tickets).toHaveLength(2);
    const versions = async () => [(await live('POS_ORDER', order.id)).v, ...await Promise.all(order.tickets.map(async (t: Json) => (await live('KDS_TICKET', t.id)).v))];
    const start = await versions();
    const set = await setCustomer(order.id, nuts.id);
    expect(set.statusCode).toBe(200);
    expect(set.json()).toMatchObject({
      id: order.id, customer_id: nuts.id, customer_name: nuts.name, customer_phone: nuts.phone, customer_allergy: NUTS,
      items_total: '1500.00', last_batch_no: 1, kitchen_status: 'IN_KITCHEN', payment_state: 'UNPAID', credit_request: null,
    });
    expect(set.json().lines).toHaveLength(2);
    expect(set.json().tickets.map((t: Json) => t.id).sort()).toEqual(order.tickets.map((t: Json) => t.id).sort());
    expect(await orderRow(order.id)).toMatchObject({ customer_id: nuts.id, customer_allergy: NUTS, items_total: '1500.00', last_batch_no: 1, kitchen_status: 'IN_KITCHEN', paid_at: null });
    // The order row and every card are published again; the answer carries the new versions.
    const afterSet = await versions();
    afterSet.forEach((v, index) => expect(BigInt(v)).toBeGreaterThan(BigInt(start[index])));
    expect(set.json().live_version).toBe(afterSet[0]);
    expect((await live('POS_ORDER', order.id)).fields).toMatchObject({ customer_id: nuts.id, customer_name: nuts.name });
    for (const ticket of order.tickets) expect((await live('KDS_TICKET', ticket.id)).fields).toMatchObject({ customer_name: nuts.name, customer_allergy: NUTS });
    // The same customer again: 200, the order, nothing written and nothing published.
    const again = await setCustomer(order.id, nuts.id);
    expect([again.statusCode, again.json().customer_id, again.json().customer_allergy]).toEqual([200, nuts.id, NUTS]);
    expect(await versions()).toEqual(afterSet);
    expect(await orderAudits(order.id, 'SET_CUSTOMER')).toHaveLength(1);
    // Changed to a customer without an allergy, then removed.
    expect((await setCustomer(order.id, plain.id)).json()).toMatchObject({ customer_id: plain.id, customer_name: plain.name, customer_phone: plain.phone, customer_allergy: null });
    for (const ticket of order.tickets) expect((await live('KDS_TICKET', ticket.id)).fields).toMatchObject({ customer_name: plain.name, customer_allergy: null });
    await setCustomer(order.id, nuts.id);
    const removed = await setCustomer(order.id, null);
    expect(removed.json()).toMatchObject({ customer_id: null, customer_name: null, customer_phone: null, customer_allergy: null, items_total: '1500.00', last_batch_no: 1 });
    for (const ticket of order.tickets) expect((await live('KDS_TICKET', ticket.id)).fields).toMatchObject({ customer_name: null, customer_allergy: null });
    expect((await setCustomer(order.id, null)).statusCode).toBe(200);
    const audits = await orderAudits(order.id, 'SET_CUSTOMER');
    expect(audits.map(a => [a.before_data, a.after_data])).toEqual([
      [{ customer_id: null, allergy: null }, { customer_id: nuts.id, allergy: NUTS }],
      [{ customer_id: nuts.id, allergy: NUTS }, { customer_id: plain.id, allergy: null }],
      [{ customer_id: plain.id, allergy: null }, { customer_id: nuts.id, allergy: NUTS }],
      [{ customer_id: nuts.id, allergy: NUTS }, { customer_id: null, allergy: null }],
    ]);
    for (const audit of audits) {
      expect([audit.actor_id, audit.actor_role]).toEqual([h.users.Cashier!.id, 'CASHIER']);
      expect(audit.occurred_at).toBeInstanceOf(Date);
    }
    // No batch, no line, no ticket, no retry row was made.
    expect(await h.count('SELECT count(*) AS n FROM pos_order_line WHERE order_id = $1', [order.id])).toBe(2);
    expect(await h.count('SELECT count(*) AS n FROM kds_ticket WHERE order_id = $1', [order.id])).toBe(2);
    expect(await h.count('SELECT count(*) AS n FROM pos_order_request WHERE order_id = $1', [order.id])).toBe(1);
    expect(await orderAudits(order.id, 'ADD_LINES')).toHaveLength(0);
  });

  it('refused: unknown, another branch\'s, switched-off customer; another branch\'s or unknown order 404; without pos.order.create 403 before a wrong body\'s 400', async () => {
    const order = await send({ customer_id: plain.id });
    for (const id of [foreign, randomUUID()]) expect(await outcome(setCustomer(order.id, id))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await outcome(setCustomer(order.id, off.id))).toEqual([409, 'CUSTOMER_INACTIVE']);
    expect(await outcome(setCustomer(order.id, nuts.id, 'Other'))).toEqual([404, 'POS_ORDER_NOT_FOUND']);
    expect(await outcome(setCustomer(order.id, null, 'Other'))).toEqual([404, 'POS_ORDER_NOT_FOUND']);
    expect(await outcome(setCustomer(randomUUID(), nuts.id))).toEqual([404, 'POS_ORDER_NOT_FOUND']);
    expect(await outcome(h.call('NoCreate', 'PUT', `/api/pos/orders/${order.id}/customer`, { nonsense: true }))).toEqual([403, 'FORBIDDEN']);
    expect(await outcome(setCustomer(order.id, nuts.id, 'NoCreate'))).toEqual([403, 'FORBIDDEN']);
    for (const body of [{}, { nonsense: true }, { customer_id: 'ali' }, { customer_id: nuts.id, waiter_id: null }]) {
      expect(await outcome(h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/customer`, body))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(await orderRow(order.id)).toMatchObject({ customer_id: plain.id, customer_name: plain.name });
    expect(await orderAudits(order.id, 'SET_CUSTOMER')).toHaveLength(0);
  });

  it('a customer switched off between the read and the write: the guard\'s refusal is the same 409 CUSTOMER_INACTIVE (no 500)', async () => {
    const order = await send();
    const error = await h.runtime.query('UPDATE pos_order SET customer_id = $2 WHERE id = $1', [order.id, off.id]).catch((e: { message: string; detail?: string }) => e);
    expect(error).toMatchObject({ message: 'CUSTOMER_INACTIVE: an order names an active customer of its branch', detail: off.id });
    const mapped = await mapWaiterRace(h.runtime, BRANCH, () => Promise.reject(error)).catch((e: Json) => e);
    expect([mapped.status, mapped.code, mapped.message]).toEqual([409, 'CUSTOMER_INACTIVE', `${off.name} is switched off; choose another customer`]);
    expect(mapped.details).toBeUndefined();
    expect(await orderRow(order.id)).toMatchObject({ customer_id: null });
  });

  it('paid 409 ORDER_PAID, Done 409 ORDER_DONE, a waiting credit approval 409; takeaway, delivery and car service 409 NOT_A_DINE_IN_ORDER (PUT and "Add items")', async () => {
    const paid = (await f.paid('Cashier', dineIn(), f.payment('300.00', [f.cash('300.00')]))).order as Json;
    expect(await outcome(setCustomer(paid.id, nuts.id))).toEqual([409, 'ORDER_PAID']);
    expect(await outcome(addItems(paid.id, { customer_id: nuts.id }))).toEqual([409, 'ORDER_PAID']);
    const done = await send({ customer_id: nuts.id });
    await h.ok('Cashier', 'POST', `/api/pos/orders/${done.id}/done`, { confirm_not_ready: true }, 200);
    expect(await outcome(setCustomer(done.id, null))).toEqual([409, 'ORDER_DONE']);
    expect(await outcome(setCustomer(done.id, plain.id))).toEqual([409, 'ORDER_DONE']);
    expect(await outcome(addItems(done.id, { customer_id: null }))).toEqual([409, 'ORDER_DONE']);
    expect(await orderRow(done.id)).toMatchObject({ customer_id: nuts.id, customer_allergy: NUTS });
    // A credit approval of the order waits (another customer's credit, over his limit).
    const debtor = await f.customer({ credit_limit: '100' });
    const waiting = await send({ customer_id: nuts.id });
    const asked = await f.payLater('Cashier', waiting.id, f.payment('300.00', [f.credit('300.00', debtor.id)], { credit_over_limit: 'REQUEST_APPROVAL', credit_note: 'regular' }));
    expect(asked.statusCode).toBe(202);
    const refused = await setCustomer(waiting.id, plain.id);
    expect([refused.statusCode, refused.json().error, refused.json().credit_request.id]).toEqual([409, 'CREDIT_APPROVAL_PENDING', asked.json().credit_request.id]);
    expect(await outcome(setCustomer(waiting.id, null))).toEqual([409, 'CREDIT_APPROVAL_PENDING']);
    // Without customer.view the refusal carries the request's reference only.
    const narrow = (await setCustomer(waiting.id, null, 'NoView')).json();
    expect(Object.keys(narrow.credit_request).sort()).toEqual(['id', 'request_number', 'status']);
    expect(await outcome(addItems(waiting.id, { customer_id: plain.id }))).toEqual([409, 'CREDIT_APPROVAL_PENDING']);
    expect(await orderRow(waiting.id)).toMatchObject({ customer_id: nuts.id });
    // Other order types keep their customer.
    await h.ok('Manager', 'PATCH', '/api/pos/settings', { car_service_enabled: true });
    const takeaway = await f.send('Cashier', f.takeaway(mango(), '300.00', m.counter, { customer_id: plain.id }));
    const walkIn = await f.send('Cashier', f.takeaway(mango(), '300.00'));
    const delivery = await f.send('Cashier', f.delivery(mango(), '300.00'));
    const car = await f.send('Cashier', f.takeaway(mango(), '300.00', m.counter, { order_type: 'CAR_SERVICE', order_reference: 'LEA 123' }));
    for (const other of [takeaway, walkIn, delivery, car]) {
      const row = await orderRow(other.id);
      for (const target of [nuts.id, null]) {
        expect([other.order_type, await outcome(setCustomer(other.id, target))]).toEqual([other.order_type, [409, 'NOT_A_DINE_IN_ORDER']]);
        expect([other.order_type, await outcome(addItems(other.id, { customer_id: target }))]).toEqual([other.order_type, [409, 'NOT_A_DINE_IN_ORDER']]);
      }
      expect(await orderRow(other.id)).toEqual(row);
    }
  });
});

describe('"Add items" with customer_id (AC-4, AC-5, AC-6, AC-7)', () => {
  it('set, change and remove with a new batch; the audit ADD_LINES has customer_id and allergy before / after only when they changed', async () => {
    const order = await send();
    const set = await addItems(order.id, { customer_id: nuts.id });
    expect(set.statusCode).toBe(201);
    expect(set.json()).toMatchObject({ customer_id: nuts.id, customer_name: nuts.name, customer_phone: nuts.phone, customer_allergy: NUTS, items_total: '600.00', last_batch_no: 2 });
    let audits = await orderAudits(order.id, 'ADD_LINES');
    expect(audits[0]).toMatchObject({ actor_id: h.users.Cashier!.id, before_data: { customer_id: null, allergy: null, items_total: '300.00' }, after_data: { customer_id: nuts.id, allergy: NUTS, items_total: '600.00' } });
    // The same customer sent again, and no key at all: nothing of the customer in the audit.
    expect((await addItems(order.id, { customer_id: nuts.id })).json()).toMatchObject({ customer_id: nuts.id, customer_allergy: NUTS, last_batch_no: 3 });
    expect((await addItems(order.id)).json()).toMatchObject({ customer_id: nuts.id, customer_allergy: NUTS, last_batch_no: 4 });
    audits = await orderAudits(order.id, 'ADD_LINES');
    for (const audit of audits.slice(1)) for (const side of [audit.before_data, audit.after_data]) {
      expect(side).not.toHaveProperty('customer_id');
      expect(side).not.toHaveProperty('allergy');
    }
    // Changed, with the waiter and covers of the same request; then removed.
    const changed = (await addItems(order.id, { customer_id: plain.id, covers: 3 })).json();
    expect(changed).toMatchObject({ customer_id: plain.id, customer_name: plain.name, customer_allergy: null, covers: 3, last_batch_no: 5 });
    const removed = (await addItems(order.id, { customer_id: null })).json();
    expect(removed).toMatchObject({ customer_id: null, customer_name: null, customer_phone: null, customer_allergy: null, last_batch_no: 6, items_total: '1800.00' });
    audits = await orderAudits(order.id, 'ADD_LINES');
    expect(audits[3]).toMatchObject({ before_data: { customer_id: nuts.id, allergy: NUTS, covers: null }, after_data: { customer_id: plain.id, allergy: null, covers: 3 } });
    expect(audits[4]!.before_data).toMatchObject({ customer_id: plain.id });
    expect(audits[4]!.after_data).toMatchObject({ customer_id: null });
    expect(audits[4]!.before_data).not.toHaveProperty('allergy');
    expect(await orderAudits(order.id, 'SET_CUSTOMER')).toHaveLength(0);
    // Every card of the order (six batches, one department) shows the same: no customer now.
    const all = await cards(order.id);
    expect(all).toHaveLength(6);
    for (const card of all) expect(card).toMatchObject({ customer_name: null, customer_allergy: null });
    // Refused customers write nothing.
    for (const id of [foreign, randomUUID()]) expect(await outcome(addItems(order.id, { customer_id: id }))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await outcome(addItems(order.id, { customer_id: off.id }))).toEqual([409, 'CUSTOMER_INACTIVE']);
    expect(await outcome(addItems(order.id, { customer_id: 'ali' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await outcome(addItems(order.id, { customer_id: nuts.id, lines: [] }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(await outcome(addItems(order.id, { nonsense: true }, 'NoCreate'))).toEqual([403, 'FORBIDDEN']);
    expect(await orderRow(order.id)).toMatchObject({ customer_id: null, last_batch_no: 6 });
  });

  it('AC-6: a later change of the record changes no order or card; "Add items" takes the allergy of that moment onto the order and ALL its open cards; removed: gone from them', async () => {
    const person = await customer('Changes', { allergy: 'Anda' });
    const order = await send({ customer_id: person.id }, two(), '1500.00');
    const other = await f.send('Cashier', f.takeaway(mango(), '300.00', m.counter, { customer_id: person.id }));
    const first = order.tickets.map((t: Json) => t.id) as string[];
    const before = await Promise.all(first.map(async id => (await live('KDS_TICKET', id)).v));
    // The Cashier's own write of the allergy (R-7), and the Manager's of the name: no open order changes (R-3).
    expect((await patchTexts(person.id, { allergy: 'Machhli' })).statusCode).toBe(200);
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${person.id}`, { name: `${person.name} X` });
    for (const id of [order.id, other.id]) expect(await getOrder(id)).toMatchObject({ customer_name: person.name, customer_allergy: 'Anda' });
    for (const card of await cards(order.id)) expect(card).toMatchObject({ customer_name: person.name, customer_allergy: 'Anda' });
    expect(await Promise.all(first.map(async id => (await live('KDS_TICKET', id)).v))).toEqual(before);
    for (const id of first) expect((await live('KDS_TICKET', id)).fields).toMatchObject({ customer_allergy: 'Anda' });
    expect((await h.ok('Owner', 'GET', `/api/kds/tickets/${first[0]}`)).json()).toMatchObject({ customer_allergy: 'Anda' });
    // "Add items" (no customer key): the allergy of this moment, on the order, the new card and the old batch's cards.
    const added = await addItems(order.id);
    expect(added.json()).toMatchObject({ customer_id: person.id, customer_name: person.name, customer_allergy: 'Machhli', last_batch_no: 2 });
    const audit = (await orderAudits(order.id, 'ADD_LINES'))[0]!;
    expect(audit.before_data).toMatchObject({ allergy: 'Anda' });
    expect(audit.after_data).toMatchObject({ allergy: 'Machhli' });
    expect(audit.after_data).not.toHaveProperty('customer_id');
    const now = await cards(order.id);
    expect(now).toHaveLength(3);
    for (const card of now) {
      expect(card).toMatchObject({ customer_allergy: 'Machhli' });
      expect((await live('KDS_TICKET', card.id)).fields).toMatchObject({ customer_allergy: 'Machhli' });
      kitchenOnly(card, 'card after add items');
    }
    // The takeaway order was not touched; its own "Add items" takes it then.
    expect(await getOrder(other.id)).toMatchObject({ customer_allergy: 'Anda' });
    expect((await addItems(other.id)).json()).toMatchObject({ customer_allergy: 'Machhli', customer_name: person.name });
    // A Ready card is still an open card of the order; a card cancelled whole is not published again.
    await h.ok('Owner', 'POST', `/api/kds/tickets/${first[0]}/ready`, {}, 200);
    const removed = await setCustomer(order.id, null);
    expect(removed.json()).toMatchObject({ customer_id: null, customer_allergy: null });
    for (const card of await cards(order.id)) {
      expect(card).toMatchObject({ customer_name: null, customer_allergy: null });
      expect((await live('KDS_TICKET', card.id)).fields).toMatchObject({ customer_name: null, customer_allergy: null });
    }
  });

  it('AC-7: every department\'s card and KDS_TICKET live row carries the allergy after create, PUT and "Add items"; no phone, address, price or preference; a STATION reads it on its board and on Recent', async () => {
    const order = await send({ customer_id: nuts.id }, two(), '1500.00');
    const check = async (allergy: string | null, count: number) => {
      const all = await cards(order.id);
      expect(all).toHaveLength(count);
      expect(new Set(all.map(card => card.department_id)).size).toBe(2);
      for (const card of all) {
        expect(card.customer_allergy).toBe(allergy);
        kitchenOnly(card, 'board card');
        const fields = (await live('KDS_TICKET', card.id)).fields;
        expect(fields.customer_allergy).toBe(allergy);
        kitchenOnly(fields, 'KDS_TICKET live row');
        const one = (await h.ok('Owner', 'GET', `/api/kds/tickets/${card.id}`)).json();
        expect(one.customer_allergy).toBe(allergy);
        kitchenOnly(one, 'GET ticket');
      }
    };
    await check(NUTS, 2);
    await setCustomer(order.id, plain.id);
    await check(null, 2);
    expect((await addItems(order.id, { customer_id: nuts.id })).statusCode).toBe(201);
    await check(NUTS, 3);
    // The department screen: its own cards only, on the open column and, once Ready, on Recent.
    const mine = (await h.ok('JuiceScreen', 'GET', '/api/kds/board')).json() as Json;
    const open = mine.open.filter((card: Json) => card.order_id === order.id) as Json[];
    expect(open).toHaveLength(2);
    for (const card of open) expect(card).toMatchObject({ department_id: m.juiceDept, customer_allergy: NUTS, customer_name: nuts.name });
    await h.ok('JuiceScreen', 'POST', `/api/kds/tickets/${open[0]!.id}/ready`, {}, 200);
    const recent = ((await h.ok('JuiceScreen', 'GET', '/api/kds/board')).json().recent_ready as Json[]).find(card => card.id === open[0]!.id);
    expect(recent).toMatchObject({ status: 'READY', customer_allergy: NUTS });
    kitchenOnly(recent, 'Recent');
    expect((await live('KDS_TICKET', open[0]!.id)).fields).toMatchObject({ status: 'READY', customer_allergy: NUTS });
    // The Counter's answers of the kitchen calls never widen.
    expect(await outcome(h.call('JuiceScreen', 'GET', `/api/pos/orders/${order.id}`))).toEqual([403, 'STATION_NOT_ALLOWED']);
    expect(await outcome(setCustomer(order.id, null, 'JuiceScreen'))).toEqual([403, 'STATION_NOT_ALLOWED']);
  });

  it('AC-5: both ways are in the activity log with the customer\'s name; the allergy is never shown', async () => {
    const order = await send();
    await setCustomer(order.id, nuts.id);
    await addItems(order.id, { customer_id: plain.id });
    const rows = ((await h.ok('Owner', 'GET', '/api/activity?section=all&limit=100')).json() as Json[]).filter(row => row.order_number === String(order.order_number));
    const put = rows.find(row => /ka customer badla/.test(row.text));
    expect(put).toMatchObject({ who: { id: h.users.Cashier!.id }, text: `ne order #${order.order_number} ka customer badla` });
    expect(put!.changes.find((c: Json) => c.label === 'Customer')).toMatchObject({ after: nuts.name });
    expect(put!.changes.find((c: Json) => c.label === 'Allergy')).toMatchObject({ kind: 'hidden' });
    const added = rows.find(row => /aur items dale/.test(row.text));
    expect(added!.changes.find((c: Json) => c.label === 'Customer')).toMatchObject({ before: nuts.name, after: plain.name });
    expect(added!.changes.find((c: Json) => c.label === 'Allergy')).toMatchObject({ kind: 'hidden' });
    expect(JSON.stringify(rows)).not.toContain('Mungphali');
    expect((await h.ok('Owner', 'GET', '/api/activity/export.csv?section=all')).body).not.toContain('Mungphali');
  });
});

describe('AC-8: the bill and the rider slip', () => {
  it('no allergy on the unpaid print, the paid receipt or the rider slip; a dine-in bill shows the customer\'s name and no number (R-9)', async () => {
    const order = await send({ customer_id: nuts.id });
    const unpaid = (await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json();
    expect(unpaid.receipt).toMatchObject({ kind: 'UNPAID_BILL', customer_name: nuts.name, customer_phone: null });
    noAllergy(unpaid, 'unpaid bill');
    noAllergy((await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/unpaid-bill/print`, {}, 200)).json(), 'unpaid bill print');
    const paid = await f.payLater('Cashier', order.id, f.payment('300.00', [f.cash('300.00')]));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().receipt).toMatchObject({ customer_name: nuts.name, customer_phone: null });
    noAllergy({ bill: paid.json().bill, receipt: paid.json().receipt }, 'paid bill');
    noAllergy((await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json(), 'paid bill read');
    // A paid delivery to the same customer, handed to a rider: the kitchen has the allergy, the slip has not.
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Rider'), phone: '0300 1110000' })).json().id as string;
    const delivery = (await f.paid('Cashier', { ...f.delivery(mango(), '300.00'), customer_id: nuts.id }, f.payment('300.00', [f.cash('300.00')]))).order as Json;
    expect(delivery.customer_allergy).toBe(NUTS);
    const handed = await h.call('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: [delivery.id], confirm_not_ready: true }, { 'idempotency-key': key() });
    expect(handed.statusCode).toBe(201);
    noAllergy(handed.json(), 'hand-over answer');
    const slipId = handed.json().slip.id as string;
    noAllergy((await h.ok('Cashier', 'GET', `/api/pos/rider-slips/${slipId}`)).json(), 'rider slip');
  });
});

describe('AC-9: a Cashier writes the allergy and the preference only (R-7, PKQ-369)', () => {
  it('each alone, both, cleared with null; the answer is the Counter\'s customer without a credit field; the audit names the Cashier and the changed keys', async () => {
    const person = await customer('Texts', { credit_allowed: true, credit_limit: '5000' });
    const one = await patchTexts(person.id, { allergy: '  Doodh ' });
    expect(one.statusCode).toBe(200);
    expect(one.json()).toMatchObject({ id: person.id, name: person.name, phone: person.phone, allergy: 'Doodh', preference: null });
    expect(Object.keys(one.json()).sort()).toEqual(['active', 'addresses', 'allergy', 'alt_phone', 'blacklist_reason', 'blacklisted', 'blacklisted_at', 'blacklisted_by_name',
      'city', 'customer_type', 'date_of_birth', 'email', 'group_name', 'id', 'landline', 'level', 'name', 'note', 'ntn', 'phone', 'preference', 'stats']);
    expect(walk(one.json()).keys.filter(k => /credit|outstanding|advance|balance|ledger|spend/.test(k))).toEqual([]);
    expect((await patchTexts(person.id, { preference: 'Kam mirch' })).json()).toMatchObject({ allergy: 'Doodh', preference: 'Kam mirch' });
    expect((await patchTexts(person.id, { allergy: 'Anda', preference: 'Zyada mirch' })).json()).toMatchObject({ allergy: 'Anda', preference: 'Zyada mirch' });
    // The same values again write nothing.
    expect((await patchTexts(person.id, { allergy: 'Anda', preference: 'Zyada mirch' })).statusCode).toBe(200);
    expect((await patchTexts(person.id, { allergy: null })).json()).toMatchObject({ allergy: null, preference: 'Zyada mirch' });
    expect((await patchTexts(person.id, { allergy: null, preference: null })).json()).toMatchObject({ allergy: null, preference: null });
    const audits = (await customerAudits(person.id)).filter(a => a.action === 'UPDATE');
    expect(audits.map(a => [a.actor_id, a.before_data, Object.fromEntries(Object.entries(a.after_data).filter(([k]) => k !== 'balance'))])).toEqual([
      [h.users.Cashier!.id, { allergy: null }, { allergy: 'Doodh' }],
      [h.users.Cashier!.id, { preference: null }, { preference: 'Kam mirch' }],
      [h.users.Cashier!.id, { allergy: 'Doodh', preference: 'Kam mirch' }, { allergy: 'Anda', preference: 'Zyada mirch' }],
      [h.users.Cashier!.id, { allergy: 'Anda' }, { allergy: null }],
      [h.users.Cashier!.id, { preference: 'Zyada mirch' }, { preference: null }],
    ]);
    // Nothing else of the record moved.
    expect(await f.customerRow(person.id)).toMatchObject({ name: person.name, phone: person.phone, credit_allowed: true, credit_limit: '5000.00', active: true, blacklisted: false });
  });

  it('any other key 400 and nothing written; without customer.view or pos.order.create 403 (before the body); switched off 409; another branch 404; the record\'s own PATCH stays 403 for a Cashier', async () => {
    const person = await customer('Guarded', { allergy: 'Anda' });
    for (const body of [{}, { name: 'New name' }, { phone: '0300 2222222' }, { allergy: 'x', credit_allowed: true }, { allergy: 'x', credit_limit: '10' }, { allergy: 'x', active: false },
      { allergy: 'x', blacklisted: true, blacklist_reason: 'Argues' }, { preference: 'x', note: 'abc' }, { allergy: 'x', nonsense: 1 }, { allergy: 'x'.repeat(101) },
      { preference: 'y'.repeat(201) }, { allergy: 'a\u0007b' }, { preference: 'a\u0000b' }]) {
      expect([JSON.stringify(body).slice(0, 40), await outcome(patchTexts(person.id, body))]).toEqual([JSON.stringify(body).slice(0, 40), [400, 'VALIDATION_ERROR']]);
    }
    expect((await patchTexts(person.id, { allergy: 'x'.repeat(100), preference: 'y'.repeat(200) })).statusCode).toBe(200);
    await patchTexts(person.id, { allergy: 'Anda', preference: null });
    for (const who of ['NoView', 'NoCreate', 'JuiceScreen']) {
      const refused = await patchTexts(person.id, { name: 'New name' }, who);
      expect([who, refused.statusCode]).toEqual([who, 403]);
      expect([who, (await patchTexts(person.id, { allergy: 'Doodh' }, who)).statusCode]).toEqual([who, 403]);
    }
    expect(await outcome(patchTexts(off.id, { allergy: 'Doodh' }))).toEqual([409, 'CUSTOMER_INACTIVE']);
    expect(await outcome(patchTexts(foreign, { allergy: 'Doodh' }))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await outcome(patchTexts(randomUUID(), { allergy: 'Doodh' }))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await outcome(patchTexts(person.id, { allergy: 'Doodh' }, 'Other'))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await outcome(h.call('Cashier', 'PATCH', `/api/pos/customers/${person.id}`, { allergy: 'Doodh' }))).toEqual([403, 'FORBIDDEN']);
    expect(await outcome(h.call('Cashier', 'PATCH', `/api/pos/customers/${person.id}`, { name: 'New name' }))).toEqual([403, 'FORBIDDEN']);
    expect(await f.customerRow(person.id)).toMatchObject({ name: person.name, allergy: 'Anda', preference: null });
    expect(await f.customerRow(off.id)).toMatchObject({ allergy: 'Anda', active: false });
    expect((await h.admin.query('SELECT allergy FROM pos_customer WHERE id = $1', [foreign])).rows[0].allergy).toBeNull();
    // A Manager still edits a switched-off customer in the Customers screen.
    expect((await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { preference: 'Kam namak' })).json()).toMatchObject({ preference: 'Kam namak', active: false });
  });
});

describe('AC-10: the Counter\'s customer answers', () => {
  it('Counter add with allergy and preference; lookup carries them; limits 100 / 200 and a control character 400', async () => {
    const phone = '0301 5550001';
    const added = await h.call('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Counter'), phone, allergy: ' Til ', preference: 'Extra raita' });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ allergy: 'Til', preference: 'Extra raita', blacklist_request: null });
    expect(walk(added.json()).keys.filter(k => /credit|outstanding|advance/.test(k))).toEqual([]);
    expect(await f.customerRow(added.json().id)).toMatchObject({ allergy: 'Til', preference: 'Extra raita', credit_allowed: false, credit_limit: '0.00' });
    expect((await customerAudits(added.json().id))[0]).toMatchObject({ action: 'CREATE', actor_id: h.users.Cashier!.id, after_data: { allergy: 'Til', preference: 'Extra raita' } });
    const found = (await lookup(phone)).find(row => row.id === added.json().id);
    expect(found).toMatchObject({ allergy: 'Til', preference: 'Extra raita' });
    expect((await lookup(plain.phone)).find(row => row.id === plain.id)).toMatchObject({ allergy: null, preference: null });
    const without = await h.call('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Counter'), phone: '0301 5550002' });
    expect(without.json()).toMatchObject({ allergy: null, preference: null });
    for (const [n, texts] of [[3, { allergy: 'x'.repeat(101) }], [4, { preference: 'y'.repeat(201) }], [5, { allergy: 'a\u0007b' }], [6, { preference: 'a\u0000b' }]] as const) {
      expect(await outcome(h.call('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Counter'), phone: `0301 555000${n}`, ...texts }))).toEqual([400, 'VALIDATION_ERROR']);
    }
    const edge = await h.call('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Counter'), phone: '0301 5550007', allergy: 'x'.repeat(100), preference: 'y'.repeat(200) });
    expect(edge.statusCode).toBe(201);
    // The blacklist answer is the same Counter customer.
    const marked = await h.call('Manager', 'PUT', `/api/pos/customers/${added.json().id}/blacklist`, { blacklisted: true, reason: 'Argues' });
    expect(marked.json()).toMatchObject({ blacklisted: true, allergy: 'Til', preference: 'Extra raita' });
  });

  it('history: each of the last orders carries its kitchen remark (dine-in orders with a customer included)', async () => {
    const person = await customer('History');
    await send({ customer_id: person.id, kitchen_remark: 'Kam mirch' });
    await f.send('Cashier', f.takeaway(mango(), '300.00', m.counter, { customer_id: person.id }));
    const history = (await h.ok('Cashier', 'GET', `/api/pos/customers/${person.id}/history`)).json() as Json;
    expect(history.stats.order_count).toBe(2);
    expect(history.last_orders.map((o: Json) => [o.order_type, o.kitchen_remark])).toEqual([['TAKEAWAY', null], ['DINE_IN', 'Kam mirch']]);
    expect(Object.keys(history.last_orders[0]).sort()).toEqual(['cancelled_whole', 'created_at', 'items_total', 'kitchen_remark', 'lines', 'order_id', 'order_number', 'order_reference', 'order_type']);
  });
});

describe('AC-11: money is as before', () => {
  it('totals, tax, bill and shift figures of a dine-in order are equal with and without a customer', async () => {
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, receipt_header: null, receipt_footer: null }, 200);
    try {
      const money = (order: Json) => ({ items_total: order.items_total, grand_total: order.grand_total, figures: order.figures, delivery_charge: order.delivery_charge });
      const without = await send({}, two(), '1500.00');
      const withOne = await send({ customer_id: nuts.id }, two(), '1500.00');
      expect(money(withOne)).toEqual(money(without));
      expect(withOne.figures).toMatchObject({ items_total: '1500.00', bill_total: '1740.00' });
      // Setting, changing and removing the customer moves no figure.
      const base = await send({}, two(), '1500.00');
      for (const target of [nuts.id, plain.id, null]) expect(money((await setCustomer(base.id, target)).json())).toEqual(money(without));
      const billOf = async (id: string) => {
        const before = (await f.currentShift('Cashier')).figures;
        const paid = (await f.payLater('Cashier', id, f.payment('1740.00', [f.cash('1740.00')]))).json();
        const after = (await f.currentShift('Cashier')).figures;
        const { id: _id, bill_number: _n, bill_label: _l, order_id: _o, order_number: _on, paid_at: _p, payments, ...bill } = paid.bill as Json;
        void _id; void _n; void _l; void _o; void _on; void _p;
        return {
          bill, parts: (payments as Json[]).map(part => [part.method_kind, part.amount, part.tendered, part.change_due]),
          drawer: (BigInt(after.expected_cash.replace('.', '')) - BigInt(before.expected_cash.replace('.', ''))).toString(),
        };
      };
      const plainBill = await billOf(without.id);
      const customerBill = await billOf(withOne.id);
      expect(customerBill).toEqual(plainBill);
      expect(customerBill.drawer).toBe('174000');
    } finally {
      await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null }, 200);
    }
  });

  it('a dine-in customer who is allowed credit opens no credit request and no ledger row by himself; a credit part on that bill follows today\'s rules', async () => {
    const rich = await customer('Credit', { credit_allowed: true, credit_limit: '1000' });
    const ledger = () => h.count('SELECT count(*) AS n FROM pos_customer_ledger WHERE customer_id = $1', [rich.id]);
    const requests = () => h.count('SELECT count(*) AS n FROM pos_credit_request');
    const before = await requests();
    const order = await send({ customer_id: rich.id });
    await setCustomer(order.id, plain.id);
    await setCustomer(order.id, rich.id);
    await addItems(order.id);
    expect([await ledger(), await requests()]).toEqual([0, before]);
    expect(await f.customerRow(rich.id)).toMatchObject({ outstanding: '0.00', available_credit: '1000.00' });
    // Paid in cash: still nothing on his ledger.
    const cash = await send({ customer_id: rich.id });
    expect((await f.payLater('Cashier', cash.id, f.payment('300.00', [f.cash('300.00')]))).statusCode).toBe(201);
    expect(await ledger()).toBe(0);
    // A credit part names its own customer: over the limit it is refused as today, within it charged once.
    expect(await outcome(f.payLater('Cashier', order.id, f.payment('600.00', [f.credit('600.00', plain.id)])))).toEqual([409, 'CREDIT_NOT_ALLOWED']);
    const over = await customer('Over', { credit_allowed: true, credit_limit: '100' });
    expect(await outcome(f.payLater('Cashier', order.id, f.payment('600.00', [f.credit('600.00', over.id)])))).toEqual([409, 'CREDIT_LIMIT_EXCEEDED']);
    const charged = await f.payLater('Cashier', order.id, f.payment('600.00', [f.credit('600.00', rich.id)]));
    expect(charged.statusCode).toBe(201);
    expect(await ledger()).toBe(1);
    expect(await f.customerRow(rich.id)).toMatchObject({ outstanding: '600.00', available_credit: '400.00' });
    expect(await requests()).toBe(before);
  });
});

describe('AC-12: a dine-in order counts for its customer (R-8)', () => {
  it('paid with a customer: his page, the list figures, Top customers and his level; removed before paying: it counts for nobody', async () => {
    const [guest, dropped] = [await customer('Guest'), await customer('Dropped')] as [Json, Json];
    const level = (await h.ok('Manager', 'POST', '/api/pos/customer-levels',
      { name: uniq('Dine'), colour: 'BLUE', rank: 9, min_spend: '0', min_orders: 1, window_days: 30, hold_days: 30 })).json() as Json;
    const kept = await send({ customer_id: guest.id }, two(), '1500.00');
    expect((await f.payLater('Cashier', kept.id, f.payment('1500.00', [f.cash('1500.00')]))).statusCode).toBe(201);
    const left = await send({ customer_id: dropped.id });
    expect((await setCustomer(left.id, null)).statusCode).toBe(200);
    expect((await f.payLater('Cashier', left.id, f.payment('300.00', [f.cash('300.00')]))).statusCode).toBe(201);
    const page = async (id: string) => (await h.ok('Manager', 'GET', `/api/pos/customers/${id}/summary`)).json().orders as Json;
    expect(await page(guest.id)).toMatchObject({ order_count: 1, spend: '1500.00' });
    expect(await page(dropped.id)).toMatchObject({ order_count: 0, spend: '0.00' });
    const orders = async (id: string) => (await h.ok('Manager', 'GET', `/api/pos/customers/${id}/orders`)).json() as Json[];
    expect((await orders(guest.id)).map(row => row.order_number)).toEqual([kept.order_number]);
    expect(await orders(dropped.id)).toEqual([]);
    const row = async (person: Json) => ((await h.ok('Manager', 'GET', `/api/pos/customers?figures=true&sort=orders&limit=200`)).json() as Json[]).find(r => r.id === person.id)!;
    expect(await row(guest)).toMatchObject({ figures: { order_count: 1, spend: '1500.00' }, level: { id: level.id } });
    expect(await row(dropped)).toMatchObject({ figures: { order_count: 0, spend: '0.00' }, level: null });
    expect((await h.ok('Manager', 'GET', `/api/pos/customers/${guest.id}`)).json()).toMatchObject({ level: { id: level.id }, figures: { order_count: 1 } });
    expect((await h.ok('Manager', 'GET', `/api/pos/customers/${dropped.id}`)).json()).toMatchObject({ level: null, figures: { order_count: 0 } });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
    const top = (await h.ok('Manager', 'GET', `/api/pos/crm-reports/top?from=${today}&to=${today}&order_type=DINE_IN`)).json().rows as Json[];
    const text = JSON.stringify(top);
    expect(text).toContain(guest.id);
    expect(text).not.toContain(dropped.id);
    expect(JSON.stringify((await h.ok('Manager', 'GET', `/api/pos/crm-reports/top?from=${today}&to=${today}&order_type=TAKEAWAY`)).json().rows)).not.toContain(guest.id);
    // The Counter's own figures of the customer (lookup) count it too.
    expect((await lookup(guest.phone)).find(r => r.id === guest.id)!.stats.order_count).toBe(1);
    expect((await lookup(dropped.phone)).find(r => r.id === dropped.id)!.stats.order_count).toBe(0);
    await h.ok('Manager', 'PATCH', `/api/pos/customer-levels/${level.id}`, { active: false });
  });
});
