import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapDeliveryAreaRace } from '../../src/pos/persistence/pg-pos-order-repository.js';
import { mapRiderRace } from '../../src/pos/persistence/rider-race.js';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity slice 1.11 on real PostgreSQL (docs/engineering/mahir-1.11-customer-delivery-contract.md 5, 9 "API"):
 * B1 blacklist list, B2 set / remove (and A2 / A7 through the same write), the order and credit rules of a blacklisted
 * customer (PKQ-62 (b)), B3 the planned rider (PKQ-151 (b)), B4 the area / address correction (PKQ-152 (a)), B5 / B6.
 */
const h = createHarness('mahir111');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let gulberg: Json;
let dha: Json;
let asif: string;
let bilal: string;
let offRider: string;
let sara: string;
let phoneSeq = 5_000_000;
const nextPhone = () => { phoneSeq += 1; return `0333${String(phoneSeq).padStart(7, '0')}`; };

const blacklist = (who: string, id: string, body: Json) => h.call(who, 'PUT', `/api/pos/customers/${id}/blacklist`, body);
const counterCustomer = async (extra: Json = {}) =>
  (await h.ok('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Cust'), phone: nextPhone(), ...extra })).json();
const creditCustomer = async (limit = '5000') =>
  (await h.ok('Manager', 'POST', '/api/pos/customers', { name: uniq('Credit'), phone: nextPhone(), credit_allowed: true, credit_limit: limit })).json();
const customerAudit = async (id: string) => (await h.admin.query(
  `SELECT action, actor_id, before_data, after_data FROM pos_money_audit WHERE entity_type = 'CUSTOMER' AND entity_id = $1 ORDER BY occurred_at, id`, [id])).rows;
const orderAudit = async (id: string, action: string) => (await h.admin.query(
  `SELECT actor_id, before_data, after_data FROM pos_money_audit WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = $2 ORDER BY occurred_at, id`,
  [id, action])).rows;
/** A delivery order (one burger, 850) of `customer` to `area`, sent unpaid. */
const deliveryBody = (customer: string, area: Json, extra: Json = {}) => ({
  ...f.delivery(f.burger(1), '850.00'), customer_id: customer, delivery_area_id: area.id, expected_delivery_charge: area.delivery_charge, ...extra,
});
const sendOrder = (who: string, body: Json) => h.call(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': key() });
const getOrder = async (id: string) => (await h.ok('Owner', 'GET', `/api/pos/orders/${id}`)).json();
const ordersOf = (customer: string) => h.count('SELECT count(*) AS n FROM pos_order WHERE customer_id = $1', [customer]);
const plan = (who: string, order: string, body: Json) => h.call(who, 'PUT', `/api/pos/orders/${order}/planned-rider`, body);
const correct = (who: string, order: string, body: Json) => h.call(who, 'PUT', `/api/pos/orders/${order}/delivery`, body);
const handover = (who: string, rider: string, body: Json) => h.call(who, 'POST', `/api/pos/riders/${rider}/handovers`, body, { 'idempotency-key': key() });
const cancelWhole = async (order: Json) => {
  const response = await h.call('Manager', 'POST', `/api/pos/orders/${order.id}/cancellations`,
    { scope: 'ORDER', reason: 'Customer left', expected_amount: order.items_total }, { 'idempotency-key': key() });
  expect(response.statusCode, response.body).toBeLessThan(300);
};
/** The B4 body for an order now (its area, address, charge) moving to `area` / `address`. */
const correction = (order: Json, area: Json, address: string, extra: Json = {}) => ({
  delivery_area_id: area.id, delivery_address: address, reason: 'Wrong area typed',
  expected: { delivery_area_id: order.delivery_area.id, delivery_address: order.delivery_address, delivery_charge: order.delivery_charge },
  ...(area.id !== order.delivery_area.id ? { expected_new_area_charge: area.delivery_charge } : {}), ...extra,
});

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoHandover', 'CASHIER', { overrides: [['pos.delivery.handover', 'DENY']] });
  await h.addUser('NoChargeEdit', 'CASHIER', { overrides: [['pos.delivery.charge.edit', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  ({ m } = await f.setUpMenu());
  sara = f.deliveryCustomer();
  gulberg = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Gulberg'), delivery_charge: '150', return_minutes: 45 })).json();
  dha = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('DHA'), delivery_charge: '250', return_minutes: 90 })).json();
  asif = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Asif'), phone: '0300 1112223' })).json().id;
  bilal = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Bilal'), phone: '0300 1112224' })).json().id;
  offRider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Off'), phone: '0300 1112225' })).json().id;
  await h.ok('Manager', 'PATCH', `/api/pos/riders/${offRider}`, { active: false }, 200);
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Manager', m.counter2, '5000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('B2 blacklist set / remove; A2 / A7 through the same write (D-5 – D-7)', () => {
  it('Cashier sets with a reason (audit, by = Cashier); again 409; no reason 400; Cashier removes 403; Manager removes; again no write; other branch 404', async () => {
    const c = await counterCustomer();
    const set = await blacklist('Cashier', c.id, { blacklisted: true, reason: ' Fake orders ' });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toMatchObject({ id: c.id, blacklisted: true, blacklist_reason: 'Fake orders', blacklisted_by_name: expect.any(String),
      blacklisted_at: expect.any(String) });
    expect(set.json()).not.toHaveProperty('credit_limit');
    expect((await customerAudit(c.id)).slice(1)).toEqual([{ action: 'UPDATE', actor_id: h.users.Cashier!.id,
      before_data: { blacklisted: false, blacklist_reason: null, blacklisted_by: null },
      after_data: { blacklisted: true, blacklist_reason: 'Fake orders', blacklisted_by: h.users.Cashier!.id } }]);
    const again = await blacklist('Manager', c.id, { blacklisted: true, reason: 'Another reason' });
    expect([again.statusCode, again.json().error, again.json().customer.blacklist_reason]).toEqual([409, 'ALREADY_BLACKLISTED', 'Fake orders']);
    expect(again.json().customer).not.toHaveProperty('credit_limit');
    expect((await blacklist('Cashier', c.id, { blacklisted: true })).statusCode).toBe(400);
    expect((await blacklist('Cashier', c.id, { blacklisted: false })).statusCode).toBe(403);
    const removed = await blacklist('Manager', c.id, { blacklisted: false });
    expect([removed.statusCode, removed.json()]).toEqual([200, expect.objectContaining({ blacklisted: false, blacklist_reason: null, blacklisted_by_name: null,
      blacklisted_at: null })]);
    expect((await customerAudit(c.id)).at(-1)).toEqual({ action: 'UPDATE', actor_id: h.users.Manager!.id,
      before_data: { blacklisted: true, blacklist_reason: 'Fake orders', blacklisted_by: h.users.Cashier!.id },
      after_data: { blacklisted: false, blacklist_reason: null, blacklisted_by: null } });
    const audits = (await customerAudit(c.id)).length;
    expect((await blacklist('Manager', c.id, { blacklisted: false })).statusCode).toBe(200);
    expect((await customerAudit(c.id)).length).toBe(audits);
    const stored = (await h.admin.query('SELECT blacklist_reason, blacklisted_by, blacklisted_at FROM pos_customer WHERE id = $1', [c.id])).rows[0];
    expect(stored).toEqual({ blacklist_reason: null, blacklisted_by: null, blacklisted_at: null });
    expect((await blacklist('Other', c.id, { blacklisted: false })).statusCode).toBe(404);
    expect((await blacklist('Manager', randomUUID(), { blacklisted: true, reason: 'Fake orders' })).statusCode).toBe(404);
  });

  it('A2 with blacklisted: true and no reason 400; A7 set and remove write the same audit shape', async () => {
    expect((await h.call('Cashier', 'POST', '/api/pos/customers/counter', { name: 'X', phone: nextPhone(), blacklisted: true })).statusCode).toBe(400);
    const c = await creditCustomer();
    const patched = await h.ok('Manager', 'PATCH', `/api/pos/customers/${c.id}`, { blacklisted: true, blacklist_reason: 'Never pays' }, 200);
    expect(patched.json()).toMatchObject({ blacklisted: true, blacklist_reason: 'Never pays', blacklisted_by: h.users.Manager!.id });
    expect((await h.call('Manager', 'PATCH', `/api/pos/customers/${c.id}`, { blacklisted: true, blacklist_reason: 'Again' })).json().error).toBe('ALREADY_BLACKLISTED');
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${c.id}`, { blacklisted: false }, 200);
    expect((await customerAudit(c.id)).slice(1).map(row => [Object.keys(row.before_data).sort(), Object.keys(row.after_data).sort()])).toEqual([
      [['blacklist_reason', 'blacklisted', 'blacklisted_by'], ['blacklist_reason', 'blacklisted', 'blacklisted_by']],
      [['blacklist_reason', 'blacklisted', 'blacklisted_by'], ['blacklist_reason', 'blacklisted', 'blacklisted_by']],
    ]);
  });
});

describe('B1 GET /api/pos/customers?blacklisted=true (D-8)', () => {
  it('only blacklisted, own branch, search by phone / name, paging; a legacy row (no reason) is listed', async () => {
    const tag = uniq('Bl').replace(' ', '');
    const one = await counterCustomer({ name: `${tag} One`, blacklisted: true, blacklist_reason: 'Prank calls' });
    const two = await counterCustomer({ name: `${tag} Two` });
    await blacklist('Cashier', two.id, { blacklisted: true, reason: 'Fake address' });
    const plain = await counterCustomer({ name: `${tag} Plain` });
    // A customer blacklisted before 1.11: the flag only (written with the guard triggers off, as the old rows are).
    const legacy = await counterCustomer({ name: `${tag} Legacy`, note: 'Old reason' });
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query('UPDATE pos_customer SET blacklisted = true WHERE id = $1', [legacy.id]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await h.ok('Other', 'POST', '/api/pos/customers/counter', { name: `${tag} Far`, phone: nextPhone(), blacklisted: true, blacklist_reason: 'Elsewhere' });
    const page = (await h.ok('Cashier', 'GET', `/api/pos/customers?blacklisted=true&search=${encodeURIComponent(tag)}`)).json() as Json[];
    expect(page.map(r => r.id)).toEqual([legacy.id, one.id, two.id]);
    expect(page[0]).toMatchObject({ blacklisted: true, blacklist_reason: null, blacklisted_by: null, blacklisted_by_name: null, blacklisted_at: null, note: 'Old reason' });
    expect(page[1]).toMatchObject({ blacklist_reason: 'Prank calls', blacklisted_by: h.users.Cashier!.id });
    const others = (await h.ok('Cashier', 'GET', `/api/pos/customers?blacklisted=false&search=${encodeURIComponent(tag)}`)).json();
    expect(others.map((r: Json) => r.id)).toEqual([plain.id]);
    const byPhone = (await h.ok('Cashier', 'GET', `/api/pos/customers?blacklisted=true&search=${two.phone}`)).json();
    expect(byPhone.map((r: Json) => r.id)).toEqual([two.id]);
    const first = await h.ok('Cashier', 'GET', `/api/pos/customers?blacklisted=true&search=${encodeURIComponent(tag)}&limit=2`);
    const cursor = first.headers['x-next-cursor'];
    expect(first.json().map((r: Json) => r.id)).toEqual([legacy.id, one.id]);
    const second = (await h.ok('Cashier', 'GET', `/api/pos/customers?blacklisted=true&search=${encodeURIComponent(tag)}&limit=2&cursor=${encodeURIComponent(String(cursor))}`)).json();
    expect(second.map((r: Json) => r.id)).toEqual([two.id]);
  });
});

describe('order and credit rules of a blacklisted customer (D-1 – D-4, PENDING PKQ-62 (b))', () => {
  it('DELIVERY Send 409 PAY_FIRST (nothing written); Pay & Send cash 201; Pay & Send credit 409 NO_CREDIT; Market Delivery 409; takeaway unpaid 201', async () => {
    const c = await creditCustomer();
    await blacklist('Manager', c.id, { blacklisted: true, reason: 'Fake orders' });
    const lastNumber = async () => (await h.admin.query('SELECT max(last_order_number)::text AS n FROM pos_order_counter')).rows[0].n as string;
    const orderNumbers = await lastNumber();
    const send = await sendOrder('Cashier', deliveryBody(c.id, gulberg));
    expect([send.statusCode, send.json()]).toEqual([409, expect.objectContaining({ error: 'CUSTOMER_BLACKLISTED', rule: 'PAY_FIRST', customer_id: c.id,
      blacklist_reason: 'Fake orders' })]);
    expect(Object.keys(send.json()).sort()).toEqual(['blacklist_reason', 'customer_id', 'error', 'message', 'rule']);
    expect([await ordersOf(c.id), await lastNumber()]).toEqual([0, orderNumbers]);
    const paid = await f.payAndSend('Cashier', deliveryBody(c.id, gulberg), f.payment('1000.00', [f.cash('1000.00')]));
    expect([paid.statusCode, paid.json().order.payment_state]).toEqual([201, 'PAID']);
    const credit = await f.payAndSend('Cashier', deliveryBody(c.id, gulberg), f.payment('1000.00', [f.credit('1000.00', c.id)]));
    expect([credit.statusCode, credit.json().error, credit.json().rule]).toEqual([409, 'CUSTOMER_BLACKLISTED', 'NO_CREDIT']);
    const market = { ...deliveryBody(c.id, gulberg), order_type: 'MARKET_DELIVERY' };
    const marketSend = await sendOrder('Cashier', market);
    expect([marketSend.statusCode, marketSend.json().rule]).toEqual([409, 'NO_MARKET_DELIVERY']);
    const marketPay = await f.payAndSend('Cashier', market, f.payment('1000.00', [f.credit('1000.00', c.id)]));
    expect([marketPay.statusCode, marketPay.json().rule]).toEqual([409, 'NO_MARKET_DELIVERY']);
    const takeaway = await sendOrder('Cashier', f.takeaway(f.burger(1), '850.00', m.counter, { customer_id: c.id }));
    expect(takeaway.statusCode, takeaway.body).toBe(201);
    expect(await ordersOf(c.id)).toBe(2);
  });

  it('an order sent before the blacklist: pay later on credit 409, cash 201; credit request 409; a pending request cannot be approved; collection 201', async () => {
    const before = await creditCustomer();
    const sent = (await sendOrder('Cashier', deliveryBody(before.id, gulberg))).json();
    await blacklist('Cashier', before.id, { blacklisted: true, reason: 'Fake orders' });
    const credit = await f.payLater('Cashier', sent.id, f.payment('1000.00', [f.credit('1000.00', before.id)]));
    expect([credit.statusCode, credit.json().rule]).toEqual([409, 'NO_CREDIT']);
    const request = await f.payLater('Cashier', sent.id, f.payment('1000.00', [f.credit('1000.00', before.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect([request.statusCode, request.json().rule]).toEqual([409, 'NO_CREDIT']);
    expect((await f.payLater('Cashier', sent.id, f.payment('1000.00', [f.cash('1000.00')]))).statusCode).toBe(201);

    const small = await creditCustomer('100');
    const waiting = (await sendOrder('Cashier', f.takeaway(f.burger(1), '850.00', m.counter, { customer_id: small.id }))).json();
    const asked = await f.payLater('Cashier', waiting.id, f.payment('850.00', [f.credit('850.00', small.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(asked.statusCode, asked.body).toBe(202);
    await blacklist('Cashier', small.id, { blacklisted: true, reason: 'Disputes' });
    const approve = await h.call('Manager', 'POST', `/api/pos/credit-requests/${asked.json().credit_request.id}/decision`, { decision: 'APPROVE' });
    expect([approve.statusCode, approve.json().error, approve.json().rule]).toEqual([409, 'CUSTOMER_BLACKLISTED', 'NO_CREDIT']);
    expect((await h.call('Manager', 'POST', `/api/pos/credit-requests/${asked.json().credit_request.id}/decision`, { decision: 'REJECT' })).statusCode).toBe(200);

    const owes = await creditCustomer();
    await f.paid('Cashier', f.takeaway(f.burger(1), '850.00', m.counter, { customer_id: owes.id }), f.payment('850.00', [f.credit('850.00', owes.id)]));
    await blacklist('Cashier', owes.id, { blacklisted: true, reason: 'Late payer' });
    const collected = await h.call('Cashier', 'POST', `/api/pos/customers/${owes.id}/collections`,
      { method_id: f.methods().cash, amount: '850', tendered: '850' }, { 'idempotency-key': key() });
    expect(collected.statusCode, collected.body).toBe(201);
    expect(collected.json().customer.outstanding).toBe('0.00');
  });

  it('Pay & Send DELIVERY of a blacklisted customer paid with another customer\'s credit over its limit: 409 PAY_FIRST, nothing written', async () => {
    const c = await counterCustomer();
    await blacklist('Manager', c.id, { blacklisted: true, reason: 'Fake orders' });
    const payer = await creditCustomer('100');
    const lastNumber = async () => (await h.admin.query('SELECT max(last_order_number)::text AS n FROM pos_order_counter')).rows[0].n as string;
    const orderNumbers = await lastNumber();
    const requests = () => h.count('SELECT count(*) AS n FROM pos_credit_request WHERE customer_id = $1', [payer.id]);
    const ledger = () => h.count('SELECT count(*) AS n FROM pos_customer_ledger WHERE customer_id = $1', [payer.id]);
    const ledgerBefore = await ledger();
    const refused = await f.payAndSend('Cashier', deliveryBody(c.id, gulberg),
      f.payment('1000.00', [f.credit('1000.00', payer.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect([refused.statusCode, refused.json().error, refused.json().rule, refused.json().customer_id]).toEqual([409, 'CUSTOMER_BLACKLISTED', 'PAY_FIRST', c.id]);
    expect([await ordersOf(c.id), await lastNumber(), await requests(), await ledger()]).toEqual([0, orderNumbers, 0, ledgerBefore]);
  });

  it('a customer not blacklisted: unchanged (unpaid delivery, credit Pay & Send)', async () => {
    const c = await creditCustomer();
    expect((await sendOrder('Cashier', deliveryBody(c.id, gulberg))).statusCode).toBe(201);
    expect((await f.payAndSend('Cashier', deliveryBody(c.id, gulberg), f.payment('1000.00', [f.credit('1000.00', c.id)]))).statusCode).toBe(201);
  });
});

describe('B3 planned rider (D-10, PENDING PKQ-151 (b))', () => {
  it('plan, change, clear (history kept); same value no write; stale 409; dine-in / inactive / unknown rider / no right refused; live row and audit', async () => {
    const order = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    expect(order.planned_rider_id).toBeNull();
    const first = await plan('Cashier', order.id, { rider_id: asif, expected_rider_id: null });
    expect([first.statusCode, first.json().planned_rider_id]).toEqual([200, asif]);
    const live = (await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'POS_ORDER' AND entity_key = $1`, [order.id])).rows[0].fields;
    expect(live.planned_rider_id).toBe(asif);
    expect((await plan('Cashier', order.id, { rider_id: asif, expected_rider_id: null })).statusCode).toBe(200);
    const stale = await plan('Cashier', order.id, { rider_id: bilal, expected_rider_id: null });
    expect([stale.statusCode, stale.json().error, stale.json().planned_rider_id]).toEqual([409, 'PLANNED_RIDER_CHANGED', asif]);
    expect((await plan('Cashier', order.id, { rider_id: bilal, expected_rider_id: asif })).json().planned_rider_id).toBe(bilal);
    expect((await plan('Cashier', order.id, { rider_id: null, expected_rider_id: bilal })).json().planned_rider_id).toBeNull();
    const rows = (await h.admin.query('SELECT plan_no, rider_id, planned_by FROM pos_order_rider_plan WHERE order_id = $1 ORDER BY plan_no', [order.id])).rows;
    expect(rows).toEqual([{ plan_no: 1, rider_id: asif, planned_by: h.users.Cashier!.id }, { plan_no: 2, rider_id: bilal, planned_by: h.users.Cashier!.id },
      { plan_no: 3, rider_id: null, planned_by: h.users.Cashier!.id }]);
    expect((await orderAudit(order.id, 'RIDER_PLAN')).map(r => [r.before_data.planned_rider_id, r.after_data.planned_rider_id])).toEqual([
      [null, asif], [asif, bilal], [bilal, null]]);
    expect((await plan('Cashier', order.id, { rider_id: offRider, expected_rider_id: null })).json().error).toBe('RIDER_INACTIVE');
    expect((await plan('Cashier', order.id, { rider_id: randomUUID(), expected_rider_id: null })).json().error).toBe('POS_RIDER_NOT_FOUND');
    expect((await plan('NoHandover', order.id, { rider_id: asif, expected_rider_id: null })).statusCode).toBe(403);
    expect((await plan('Other', order.id, { rider_id: asif, expected_rider_id: null })).statusCode).toBe(404);
    const dineIn = (await sendOrder('Cashier', f.dineIn(f.burger(1), '850.00'))).json();
    expect((await plan('Cashier', dineIn.id, { rider_id: asif, expected_rider_id: null })).json().error).toBe('NOT_A_DELIVERY_ORDER');
    // No money, no Done, no hand-over from a plan.
    const after = await getOrder(order.id);
    expect([after.kitchen_status, after.payment_state, after.rider_id, after.rider_handover]).toEqual(['IN_KITCHEN', 'UNPAID', null, null]);
  });

  it('order create with planned_rider_id (403 without the right); candidates and detail carry it; hand-over with another rider keeps the plan; then 409', async () => {
    const refused = await sendOrder('NoHandover', deliveryBody(sara, gulberg, { planned_rider_id: asif }));
    expect(refused.statusCode).toBe(403);
    const order = (await sendOrder('Cashier', deliveryBody(sara, gulberg, { planned_rider_id: asif }))).json();
    expect(order.planned_rider_id).toBe(asif);
    expect((await getOrder(order.id)).planned_rider_id).toBe(asif);
    expect((await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'POS_ORDER' AND entity_key = $1`, [order.id])).rows[0].fields.planned_rider_id)
      .toBe(asif);
    expect((await sendOrder('Cashier', deliveryBody(sara, gulberg, { planned_rider_id: offRider }))).json().error).toBe('RIDER_INACTIVE');
    // Done before the hand-over: still planned.
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    expect((await plan('Cashier', order.id, { rider_id: bilal, expected_rider_id: asif })).statusCode).toBe(200);
    const candidates = (await h.ok('Cashier', 'GET', '/api/pos/orders/handover-candidates')).json() as Json[];
    expect(candidates.find(row => row.id === order.id)).toMatchObject({ planned_rider_id: bilal, delivery_area_id: gulberg.id, delivery_area_name: gulberg.name,
      delivery_address: order.delivery_address, delivery_charge: '150.00' });
    const handed = await handover('Cashier', asif, { order_ids: [order.id] });
    expect(handed.statusCode, handed.body).toBe(201);
    expect(handed.json().slip.handovers[0]).toMatchObject({ rider_id: asif, amount_due: '1000.00' });
    const detail = await getOrder(order.id);
    expect([detail.rider_id, detail.planned_rider_id, detail.payment_state]).toEqual([asif, bilal, 'WITH_RIDER']);
    expect(await h.count('SELECT count(*) AS n FROM pos_order_rider_plan WHERE order_id = $1', [order.id])).toBe(2);
    expect((await plan('Cashier', order.id, { rider_id: asif, expected_rider_id: bilal })).json().error).toBe('ALREADY_HANDED_OVER');
    const cancelled = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    await cancelWhole(cancelled);
    expect((await plan('Cashier', cancelled.id, { rider_id: asif, expected_rider_id: null })).json().error).toBe('ORDER_CANCELLED');
    // Paid orders may be planned (Pay & Send, then plan).
    const paid = await f.paid('Cashier', deliveryBody(sara, gulberg), f.payment('1000.00', [f.cash('1000.00')]));
    expect((await plan('Cashier', paid.order.id, { rider_id: asif, expected_rider_id: null })).statusCode).toBe(200);
  });
});

describe('B4 area / address correction (D-11 – D-13, PENDING PKQ-152 (a))', () => {
  it('area change: order area / charge / address updated, correction row, charge now = new area charge; detail and audit; hand-over uses the new area', async () => {
    const order = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    const response = await correct('Cashier', order.id, correction(order, dha, 'House 9, Phase 6'));
    expect(response.statusCode, response.body).toBe(200);
    const answer = response.json();
    expect(answer.delivery_charge).toBe('250.00');
    expect(answer.order).toMatchObject({ delivery_area: { id: dha.id }, area_delivery_charge: '250.00', delivery_charge: '250.00',
      delivery_address: 'House 9, Phase 6' });
    expect(answer.correction).toMatchObject({ correction_no: 1, old_area_id: gulberg.id, old_area_name: gulberg.name, new_area_id: dha.id, new_area_name: dha.name,
      old_area_charge: '150.00', new_area_charge: '250.00', old_delivery_charge: '150.00', old_address: order.delivery_address, new_address: 'House 9, Phase 6',
      reason: 'Wrong area typed', corrected_by: h.users.Cashier!.id });
    expect(answer.order.delivery_corrections).toEqual([answer.correction]);
    expect((await getOrder(order.id)).delivery_corrections).toEqual([answer.correction]);
    expect(await h.count('SELECT count(*) AS n FROM pos_delivery_charge_change WHERE order_id = $1', [order.id])).toBe(0);
    const [audit] = await orderAudit(order.id, 'DELIVERY_CORRECTION');
    expect(audit.after_data).toMatchObject({ order_number: order.order_number, old_area: { id: gulberg.id }, new_area: { id: dha.id }, old_area_charge: '150.00',
      new_area_charge: '250.00', delivery_charge_before: '150.00', delivery_charge_after: '250.00', new_address: 'House 9, Phase 6', reason: 'Wrong area typed' });
    // The same body again (a retry after success): 200, nothing written.
    const retry = await correct('Cashier', order.id, correction(order, dha, 'House 9, Phase 6'));
    expect([retry.statusCode, retry.json().correction.id]).toEqual([200, answer.correction.id]);
    expect(await h.count('SELECT count(*) AS n FROM pos_order_delivery_correction WHERE order_id = $1', [order.id])).toBe(1);
    // The hand-over after it: the new area's return minutes and charge, the new address on the slip.
    const handed = (await handover('Cashier', asif, { order_ids: [order.id], confirm_not_ready: true })).json();
    const line = handed.slip.handovers[0];
    expect(line).toMatchObject({ area: { id: dha.id }, return_minutes: 90, delivery_charge: '250.00', amount_due: '1100.00', delivery_address: 'House 9, Phase 6' });
    expect(new Date(line.due_at).getTime() - new Date(line.handed_at).getTime()).toBe(90 * 60_000);
    expect(handed.customer_bills[0]).toMatchObject({ delivery_address: 'House 9, Phase 6' });
    expect((await correct('Cashier', order.id, correction(await getOrder(order.id), gulberg, 'House 1'))).json().error).toBe('ALREADY_HANDED_OVER');
  });

  it('after a PKQ-41 lowering: one linked charge row restores the new area charge; the bill takes it; address only keeps the charge', async () => {
    const order = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    await h.ok('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, { delivery_charge: '100', expected_delivery_charge: '150', reason: 'Regular' }, 200);
    const lowered = await getOrder(order.id);
    expect(lowered.delivery_charge).toBe('100.00');
    const answer = (await h.ok('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery`, correction(lowered, dha, lowered.delivery_address), 200)).json();
    expect(answer.delivery_charge).toBe('250.00');
    const linked = (await h.admin.query(`SELECT change_no, old_charge::text, new_charge::text, correction_id FROM pos_delivery_charge_change WHERE order_id = $1
      ORDER BY change_no`, [order.id])).rows;
    expect(linked).toEqual([{ change_no: 1, old_charge: '150.00', new_charge: '100.00', correction_id: null },
      { change_no: 2, old_charge: '100.00', new_charge: '250.00', correction_id: answer.correction.id }]);
    expect(answer.correction.old_delivery_charge).toBe('100.00');
    const bill = await f.payLater('Cashier', order.id, f.payment('1100.00', [f.cash('1100.00')]));
    expect([bill.statusCode, bill.json().bill?.total]).toEqual([201, '1100.00']);

    const other = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    await h.ok('Cashier', 'PUT', `/api/pos/orders/${other.id}/delivery-charge`, { delivery_charge: '50', expected_delivery_charge: '150', reason: 'Regular' }, 200);
    const now = await getOrder(other.id);
    const addressOnly = (await h.ok('Cashier', 'PUT', `/api/pos/orders/${other.id}/delivery`, correction(now, gulberg, 'House 2, Street 5'), 200)).json();
    expect([addressOnly.delivery_charge, addressOnly.order.area_delivery_charge, addressOnly.order.delivery_address]).toEqual(['50.00', '150.00', 'House 2, Street 5']);
    expect(await h.count('SELECT count(*) AS n FROM pos_delivery_charge_change WHERE order_id = $1', [other.id])).toBe(1);
  });

  it('the PKQ-41 refusals and the 1.11 ones; Done-not-handed accepted; another branch 404; no right 403', async () => {
    const order = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    const now = await getOrder(order.id);
    const same = await correct('Cashier', order.id, correction(now, gulberg, now.delivery_address));
    expect([same.statusCode, same.json().error]).toEqual([400, 'NOTHING_TO_CORRECT']);
    const stale = await correct('Cashier', order.id, correction(now, dha, 'X 1', { expected: { ...correction(now, dha, 'X').expected, delivery_charge: '149' } }));
    expect([stale.statusCode, stale.json().error, stale.json().delivery_charge]).toEqual([409, 'DELIVERY_CHANGED', '150.00']);
    const changedCharge = await correct('Cashier', order.id, correction(now, dha, 'X 1', { expected_new_area_charge: '200' }));
    expect([changedCharge.statusCode, changedCharge.json().error, changedCharge.json().delivery_charge]).toEqual([409, 'DELIVERY_CHARGE_CHANGED', '250.00']);
    const off = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Off'), delivery_charge: '10', return_minutes: 30 })).json();
    await h.ok('Manager', 'PATCH', `/api/pos/delivery-areas/${off.id}`, { active: false }, 200);
    expect((await correct('Cashier', order.id, correction(now, off, 'X 1'))).json().error).toBe('DELIVERY_AREA_INACTIVE');
    const far = (await h.ok('Other', 'POST', '/api/pos/delivery-areas', { name: uniq('Far'), delivery_charge: '10', return_minutes: 30 })).json();
    expect((await correct('Cashier', order.id, correction(now, far, 'X 1'))).statusCode).toBe(404);
    expect((await correct('NoChargeEdit', order.id, correction(now, dha, 'X 1'))).statusCode).toBe(403);
    expect((await correct('Other', order.id, correction(now, dha, 'X 1'))).statusCode).toBe(404);
    expect(await h.count('SELECT count(*) AS n FROM pos_order_delivery_correction WHERE order_id = $1', [order.id])).toBe(0);
    // Done, not handed over: accepted.
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    expect((await correct('Cashier', order.id, correction(now, dha, 'X 1'))).statusCode).toBe(200);

    const paid = (await f.paid('Cashier', deliveryBody(sara, gulberg), f.payment('1000.00', [f.cash('1000.00')]))).order;
    expect((await correct('Cashier', paid.id, correction(await getOrder(paid.id), dha, 'X 1'))).json().error).toBe('ORDER_ALREADY_PAID');
    const cancelled = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    await cancelWhole(cancelled);
    expect((await correct('Cashier', cancelled.id, correction(await getOrder(cancelled.id), dha, 'X 1'))).json().error).toBe('ORDER_CANCELLED');
    const small = await creditCustomer('100');
    const waiting = (await sendOrder('Cashier', deliveryBody(small.id, gulberg))).json();
    expect((await f.payLater('Cashier', waiting.id, f.payment('1000.00', [f.credit('1000.00', small.id)], { credit_over_limit: 'REQUEST_APPROVAL' }))).statusCode)
      .toBe(202);
    expect((await correct('Cashier', waiting.id, correction(await getOrder(waiting.id), dha, 'X 1'))).json().error).toBe('CREDIT_APPROVAL_PENDING');
    const dineIn = (await sendOrder('Cashier', f.dineIn(f.burger(1), '850.00'))).json();
    const notDelivery = await correct('Cashier', dineIn.id, { delivery_area_id: dha.id, delivery_address: 'X', reason: 'Wrong one',
      expected: { delivery_area_id: dha.id, delivery_address: 'X', delivery_charge: '0' } });
    expect(notDelivery.json().error).toBe('NOT_A_DELIVERY_ORDER');
  });
});

describe('races mapped to their 409 (a rider / area switched off between the read and the row)', () => {
  it("the plan guard's and the correction guard's refusals -> 409 RIDER_INACTIVE / DELIVERY_AREA_INACTIVE / DELIVERY_CHARGE_CHANGED", async () => {
    // The race itself cannot be timed from outside, so its two halves: the guard's refusal and its mapping.
    const order = (await sendOrder('Cashier', deliveryBody(sara, gulberg))).json();
    const planError = await h.admin.query('INSERT INTO pos_order_rider_plan (id, branch_id, order_id, rider_id, planned_by) VALUES ($1, $2, $3, $4, $5)',
      [randomUUID(), BRANCH, order.id, offRider, h.users.Cashier!.id]).catch((e: Json) => e);
    expect(planError).toMatchObject({ code: 'P0001', message: 'A planned rider is an active rider of the branch' });
    const auth = { branchId: BRANCH } as Json;
    for (const mapped of [await mapRiderRace(h.runtime, auth as never, () => Promise.reject(planError)).catch((e: Json) => e),
      await mapDeliveryAreaRace(h.runtime, BRANCH, gulberg.id, () => Promise.reject(planError)).catch((e: Json) => e)]) {
      expect([mapped.status, mapped.code]).toEqual([409, 'RIDER_INACTIVE']);
    }
    const off = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Gone'), delivery_charge: '10', return_minutes: 30 })).json();
    await h.ok('Manager', 'PATCH', `/api/pos/delivery-areas/${off.id}`, { active: false }, 200);
    const insertCorrection = (area: string, charge: string) => h.admin.query(`INSERT INTO pos_order_delivery_correction (id, branch_id, order_id, old_area_id,
        new_area_id, old_area_charge, new_area_charge, old_delivery_charge, old_address, new_address, reason, corrected_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $6, $8, 'X 1', 'Wrong area typed', $9)`,
    [randomUUID(), BRANCH, order.id, gulberg.id, area, order.delivery_charge, charge, order.delivery_address, h.users.Cashier!.id]).catch((e: Json) => e);
    const areaError = await insertCorrection(off.id, '10');
    expect(areaError).toMatchObject({ code: 'P0001', message: expect.stringContaining('names an active delivery area') });
    const areaMapped = await mapDeliveryAreaRace(h.runtime, BRANCH, off.id, () => Promise.reject(areaError)).catch((e: Json) => e);
    expect([areaMapped.status, areaMapped.code, areaMapped.details.delivery_area.id]).toEqual([409, 'DELIVERY_AREA_INACTIVE', off.id]);
    const chargeError = await insertCorrection(dha.id, '200');
    expect(chargeError).toMatchObject({ code: 'P0001', message: expect.stringContaining("takes its new area's delivery charge of this moment") });
    const chargeMapped = await mapDeliveryAreaRace(h.runtime, BRANCH, dha.id, () => Promise.reject(chargeError)).catch((e: Json) => e);
    expect([chargeMapped.status, chargeMapped.code, chargeMapped.details.delivery_area.id]).toEqual([409, 'DELIVERY_CHARGE_CHANGED', dha.id]);
  });
});
