import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notificationRuntimeOf } from '../../src/app.js';
import { AppError } from '../../src/errors.js';
import { registerHealthRoutes } from '../../src/platform/health/health-routes.js';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * POS-4 (docs/engineering/pos-4-contract.md 15.2): delivery areas, riders,
 * the delivery charge and its change (PKQ-41), hand-over with change from the
 * giver's drawer (PKQ-09a), rider slips, rider outstanding, payment received
 * at any POS (R-61), the "rider late" alert through the real worker (PKQ-40),
 * day close with riders out (PKQ-43), live rows, audit, permissions and
 * branches — against a real PostgreSQL schema as the runtime role, through
 * the real login and the real stream over HTTP.
 */
const h = createHarness('pos4riders');
const f = pos3(h);
let m: Menu;
let methods: Methods;
let jazz: string;
let gulberg: { id: string; name: string };
let dha: { id: string; name: string };
let imran: string;
let bilal: string;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A delivery order (one burger, 850) to an area, sent unpaid. */
async function deliveryOrder(who: string, area: { id: string }, charge: string, n = 1, extra: Json = {}): Promise<Json> {
  return f.send(who, {
    ...f.delivery(f.burger(n), `${850 * n}.00`), delivery_area_id: area.id, expected_delivery_charge: charge, ...extra,
  });
}
const handover = (who: string, rider: string, body: Json, k = key()) => h.call(who, 'POST', `/api/pos/riders/${rider}/handovers`, body, { 'idempotency-key': k });
const receive = (who: string, rider: string, body: Json, k = key()) => h.call(who, 'POST', `/api/pos/riders/${rider}/receipts`, body, { 'idempotency-key': k });
async function handed(who: string, rider: string, body: Json, k = key()): Promise<Json> {
  const response = await handover(who, rider, body, k);
  if (response.statusCode !== 201) throw new Error(`handover: ${response.statusCode} ${response.body}`);
  return response.json();
}
async function received(who: string, rider: string, body: Json, k = key()): Promise<Json> {
  const response = await receive(who, rider, body, k);
  if (response.statusCode !== 201) throw new Error(`receipt: ${response.statusCode} ${response.body}`);
  return response.json();
}
const outstanding = async (rider: string) => (await h.ok('Owner', 'GET', `/api/pos/riders/${rider}/outstanding`)).json();
const getOrder = async (id: string) => (await h.ok('Owner', 'GET', `/api/pos/orders/${id}`)).json();
const drawer = async (who: string) => (await f.currentShift(who)).figures.expected_cash as string;
const readyAll = async (order: Json) => {
  for (const ticket of order.tickets) await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticket.id}/ready`, {}, 200);
};
const liveFields = async (type: string, id: string) =>
  (await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = $1 AND entity_key = $2`, [type, id])).rows[0]?.fields;
const audit = async (entityType: string, entityId: string) =>
  (await h.admin.query(`SELECT action, after_data FROM pos_money_audit WHERE entity_type = $1 AND entity_id = $2 ORDER BY occurred_at, id`, [entityType, entityId])).rows;
const keysOf = (value: unknown): string[] => {
  const keys: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); }
  };
  walk(value);
  return keys;
};
const noCustomerContact = (value: unknown, where: string) =>
  expect({ where, keys: keysOf(value).filter(k => k === 'customer_phone' || k === 'delivery_address') }).toEqual({ where, keys: [] });
const counts = async () => ({
  slips: await h.count('SELECT count(*) AS n FROM pos_rider_slip'),
  handovers: await h.count('SELECT count(*) AS n FROM pos_rider_handover'),
  receipts: await h.count('SELECT count(*) AS n FROM pos_rider_settlement'),
  bills: await h.count('SELECT count(*) AS n FROM pos_bill'),
  entries: await h.count('SELECT count(*) AS n FROM pos_cash_entry'),
  events: await h.count('SELECT count(*) AS n FROM outbox_event'),
  done: await h.count(`SELECT count(*) AS n FROM pos_order WHERE kitchen_status = 'DONE'`),
  numbers: await h.count(`SELECT COALESCE(sum(last_number), 0) AS n FROM pos_doc_counter`),
});

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('Cashier3', 'CASHIER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('NoCharge', 'CASHIER', { overrides: [['pos.delivery.charge.edit', 'DENY']] });
  await h.addUser('NoRider', 'CASHIER', { overrides: [['pos.rider.view', 'DENY']] });
  await h.addUser('ManagerNoRider', 'MANAGER', { overrides: [['pos.rider.view', 'DENY']] });
  ({ m, methods } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  jazz = (await h.ok('Owner', 'POST', '/api/pos/payment-methods', { name: uniq('JazzCash'), kind: 'ONLINE', reference_required: true })).json().id;
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Cashier2', m.counter2, '2000');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('delivery areas and riders (6.5, PKQ-09b, PKQ-39, PKQ-40)', () => {
  it('areas: Manager adds and edits (audited); look-alike name 409; bad values 400; Cashier reads (pos.order.view) but cannot add (403)', async () => {
    const created = await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Gulberg'), name_ur: 'گلبرگ', delivery_charge: '150', return_minutes: 45 });
    gulberg = created.json();
    expect(created.json()).toMatchObject({ delivery_charge: '150.00', return_minutes: 45, sort_order: 0, active: true, name_ur: 'گلبرگ' });
    dha = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('DHA'), delivery_charge: '200', return_minutes: 60, sort_order: 2 })).json();
    const clash = await h.call('Manager', 'POST', '/api/pos/delivery-areas', { name: ` ${gulberg.name.toUpperCase()}‌`, delivery_charge: '1', return_minutes: 5 });
    expect([clash.statusCode, clash.json().error, clash.json().delivery_area.id]).toEqual([409, 'DUPLICATE_DELIVERY_AREA_NAME', gulberg.id]);
    for (const bad of [{ return_minutes: 4 }, { return_minutes: 721 }, { delivery_charge: '-1' }, { delivery_charge: '100000.01' }]) {
      const response = await h.call('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('X'), delivery_charge: '10', return_minutes: 30, ...bad });
      expect({ bad, status: response.statusCode }).toEqual({ bad, status: 400 });
    }
    expect((await h.call('Cashier', 'POST', '/api/pos/delivery-areas', { name: uniq('Y'), delivery_charge: '1', return_minutes: 5 })).statusCode).toBe(403);
    const list = (await h.ok('Cashier', 'GET', '/api/pos/delivery-areas?active=true')).json() as Json[];
    expect(list.map(a => a.id)).toEqual(expect.arrayContaining([gulberg.id, dha.id]));
    const auditsBefore = (await audit('DELIVERY_AREA', dha.id)).length;
    expect((await h.ok('Manager', 'PATCH', `/api/pos/delivery-areas/${dha.id}`, { delivery_charge: '200.00' })).json().delivery_charge).toBe('200.00');
    expect((await audit('DELIVERY_AREA', dha.id)).length).toBe(auditsBefore);
    expect((await audit('DELIVERY_AREA', gulberg.id)).map(r => r.action)).toEqual(['CREATE']);
  });

  it('riders: Manager adds (POS_RIDER live row = the list row); look-alike 409; bad phone 400; Cashier reads, cannot add; Store Keeper 403', async () => {
    const stream = await h.openStream(h.users.Cashier2!.token, 'POS_RIDER');
    const created = await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223', note: 'Bike LEA-123' });
    imran = created.json().id;
    expect(created.json()).toMatchObject({ phone: '0300 1112223', note: 'Bike LEA-123', active: true, out_orders: 0, orders_due: '0.00', change_out: '0.00',
      outstanding: '0.00', oldest_handed_at: null, next_due_at: null });
    const event = await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_RIDER' && e.data.id === imran);
    const row = ((await h.ok('Cashier', 'GET', '/api/pos/riders')).json() as Json[]).find(r => r.id === imran);
    // POS-5 (pos-5-contract.md 10.3): the live row keeps its POS-4 shape; the list row also carries the debt.
    expect(event.data.fields).toEqual({ ...row, debt: undefined });
    stream.close();
    bilal = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Bilal'), phone: '+92 301 4445556' })).json().id;
    const name = created.json().name as string;
    const clash = await h.call('Manager', 'POST', '/api/pos/riders', { name: name.toLowerCase(), phone: '0300 0000000' });
    expect([clash.statusCode, clash.json().error, clash.json().rider.id]).toEqual([409, 'DUPLICATE_RIDER_NAME', imran]);
    expect((await h.call('Manager', 'POST', '/api/pos/riders', { name: uniq('Z'), phone: '12' })).statusCode).toBe(400);
    expect((await h.call('Cashier', 'POST', '/api/pos/riders', { name: uniq('Z'), phone: '0300 1234567' })).statusCode).toBe(403);
    expect((await h.call('Keeper', 'GET', '/api/pos/riders')).statusCode).toBe(403);
    expect((await audit('RIDER', imran)).map(r => r.action)).toEqual(['CREATE']);
  });

  it('start data: active areas for everyone with pos.order.view; riders only with pos.rider.view (the key is absent otherwise)', async () => {
    const start = (await h.ok('Cashier', 'GET', '/api/pos/start')).json();
    expect(start.delivery_areas.map((a: Json) => a.id)).toEqual(expect.arrayContaining([gulberg.id, dha.id]));
    expect(start.riders.map((r: Json) => r.id)).toEqual(expect.arrayContaining([imran, bilal]));
    const noRider = (await h.ok('NoRider', 'GET', '/api/pos/start')).json();
    expect(noRider.delivery_areas.length).toBe(start.delivery_areas.length);
    expect('riders' in noRider).toBe(false);
  });
});

describe('delivery orders name their area; the charge on the bill (5.1, PKQ-09b, 15.2 row 7)', () => {
  it('no area 400; area on a takeaway 400; unknown 404; switched off 409; a stale charge 409 DELIVERY_CHARGE_CHANGED with the area', async () => {
    const body = f.delivery(f.burger(), '850.00');
    const send = (extra: Json, base: Json = body) => h.call('Cashier', 'POST', '/api/pos/orders', { ...base, ...extra }, { 'idempotency-key': key() });
    const noArea = await send({ delivery_area_id: undefined, expected_delivery_charge: undefined });
    expect([noArea.statusCode, noArea.json().issues.map((i: Json) => i.path.join('.'))]).toEqual([400, expect.arrayContaining(['delivery_area_id'])]);
    const takeaway = await send({ delivery_area_id: gulberg.id, expected_delivery_charge: '150' }, f.takeaway(f.burger(), '850.00'));
    expect(takeaway.statusCode).toBe(400);
    expect((await send({ delivery_area_id: randomUUID(), expected_delivery_charge: '150' })).json().error).toBe('DELIVERY_AREA_NOT_FOUND');
    const off = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Off'), delivery_charge: '50', return_minutes: 30 })).json();
    await h.ok('Manager', 'PATCH', `/api/pos/delivery-areas/${off.id}`, { active: false });
    const inactive = await send({ delivery_area_id: off.id, expected_delivery_charge: '50' });
    expect([inactive.statusCode, inactive.json().error, inactive.json().delivery_area.id]).toEqual([409, 'DELIVERY_AREA_INACTIVE', off.id]);
    const stale = await send({ delivery_area_id: gulberg.id, expected_delivery_charge: '120' });
    expect([stale.statusCode, stale.json().error, stale.json().delivery_area.delivery_charge]).toEqual([409, 'DELIVERY_CHARGE_CHANGED', '150.00']);
  });

  it('the order takes the area\'s charge of its moment; a later area change keeps it; the unpaid bill and the paid bill / receipt show the delivery line', async () => {
    const order = await deliveryOrder('Cashier', gulberg, '150');
    expect(order).toMatchObject({ delivery_area: { id: gulberg.id, name: gulberg.name, name_ur: 'گلبرگ' }, area_delivery_charge: '150.00',
      delivery_charge: '150.00', delivery_charge_changes: [], rider_handover: null, rider_id: null, payment_state: 'UNPAID' });
    await h.ok('Manager', 'PATCH', `/api/pos/delivery-areas/${gulberg.id}`, { delivery_charge: '175' });
    expect((await getOrder(order.id)).delivery_charge).toBe('150.00');
    const unpaid = (await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json();
    expect(unpaid.receipt).toMatchObject({ kind: 'UNPAID_BILL', subtotal: '850.00', delivery_charge: '150.00', delivery_charge_changed: false,
      delivery_area_name: gulberg.name, delivery_area_name_ur: 'گلبرگ', total: '1000.00', rider_name: null, rider_receipt_number: null });
    const stale = await f.payLater('Cashier', order.id, f.payment('850.00', [f.cash('850.00')]));
    expect([stale.statusCode, stale.json().error, stale.json().delivery_charge, stale.json().total]).toEqual([409, 'BILL_TOTAL_CHANGED', '150.00', '1000.00']);
    const paid = await f.payLater('Cashier', order.id, f.payment('1000.00', [f.cash('1000.00')]));
    expect(paid.json().bill).toMatchObject({ subtotal: '850.00', delivery_charge: '150.00', delivery_charge_changed: false, delivery_area_name: gulberg.name,
      total: '1000.00', rider_receipt_number: null });
    expect(paid.json().receipt).toMatchObject({ kind: 'RECEIPT', delivery_charge: '150.00', total: '1000.00', delivery_area_name_ur: 'گلبرگ' });
    await h.ok('Manager', 'PATCH', `/api/pos/delivery-areas/${gulberg.id}`, { delivery_charge: '150' });
  });

  it('tax on (EXCLUSIVE 16 %): 1 700 + 150 -> tax 296.00, total 2 146.00 through the API = the database function; Pay & Send with expected_bill_total incl. the charge', async () => {
    await h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, receipt_header: null, receipt_footer: null });
    const body = { ...f.delivery(f.seventeen(), '1700.00'), delivery_area_id: gulberg.id, expected_delivery_charge: '150' };
    const paid = await f.paid('Cashier', body, f.payment('2146.00', [f.cash('2146.00')]));
    expect(paid.bill).toMatchObject({ subtotal: '1700.00', delivery_charge: '150.00', tax: { mode: 'EXCLUSIVE', rate: '16.00', amount: '296.00' }, total: '2146.00' });
    expect((await h.admin.query(`SELECT pos_bill_tax(1850, 'EXCLUSIVE', 16)::text AS t`)).rows[0].t).toBe('296.00');
    await h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null });
  });
});

describe('delivery charge change (PKQ-41, 6.4.1, 15.2 row 7a)', () => {
  const put = (who: string, orderId: string, body: Json) => h.call(who, 'PUT', `/api/pos/orders/${orderId}/delivery-charge`, body);

  it('a Cashier lowers 150 -> 100 with a reason (one row, audit, live version bump, the bill says "(changed)"); same value 200 without a write; remove -> 0', async () => {
    const order = await deliveryOrder('Cashier', gulberg, '150');
    const version = (await getOrder(order.id)).live_version;
    const changed = await put('Cashier', order.id, { delivery_charge: '100', expected_delivery_charge: '150', reason: 'Near home' });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({ area_delivery_charge: '150.00', delivery_charge: '100.00',
      delivery_charge_changes: [{ change_no: 1, old_charge: '150.00', new_charge: '100.00', reason: 'Near home', changed_by_name: 'Cashier Person' }] });
    expect(BigInt(changed.json().live_version)).toBeGreaterThan(BigInt(version));
    expect((await audit('ORDER', order.id)).map(r => [r.action, r.after_data.old_charge, r.after_data.new_charge, r.after_data.reason]))
      .toEqual([['DELIVERY_CHARGE', '150.00', '100.00', 'Near home']]);
    const unpaid = (await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json().receipt;
    expect(unpaid).toMatchObject({ delivery_charge: '100.00', delivery_charge_changed: true, total: '950.00' });
    const again = await put('Cashier', order.id, { delivery_charge: '100', expected_delivery_charge: '150', reason: 'Near home' });
    expect([again.statusCode, again.json().delivery_charge_changes.length]).toEqual([200, 1]);
    const removed = await put('Cashier', order.id, { delivery_charge: '0', expected_delivery_charge: '100', reason: 'Old customer' });
    expect(removed.json().delivery_charge_changes.map((c: Json) => [c.change_no, c.old_charge, c.new_charge])).toEqual([[1, '150.00', '100.00'], [2, '100.00', '0.00']]);
    const paid = await f.payLater('Cashier', order.id, f.payment('850.00', [f.cash('850.00')]));
    expect(paid.json().bill).toMatchObject({ delivery_charge: '0.00', delivery_charge_changed: true, total: '850.00' });
    const afterPaid = await put('Cashier', order.id, { delivery_charge: '50', expected_delivery_charge: '0', reason: 'Too late' });
    expect([afterPaid.statusCode, afterPaid.json().error, afterPaid.json().bill.id]).toEqual([409, 'ORDER_ALREADY_PAID', paid.json().bill.id]);
  });

  it('refused: above the area 409, stale 409 with the changes, no / short reason 400, takeaway 409, a blocked Cashier 403; a Done unpaid order is allowed', async () => {
    const order = await deliveryOrder('Cashier', gulberg, '150');
    expect((await put('Cashier', order.id, { delivery_charge: '160', expected_delivery_charge: '150', reason: 'More' })).json())
      .toMatchObject({ error: 'DELIVERY_CHARGE_ABOVE_AREA', area_delivery_charge: '150.00' });
    await h.ok('Cashier2', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, { delivery_charge: '120', expected_delivery_charge: '150', reason: 'Regular' }, 200);
    const stale = await put('Cashier', order.id, { delivery_charge: '100', expected_delivery_charge: '150', reason: 'Near home' });
    expect([stale.statusCode, stale.json().error, stale.json().delivery_charge, stale.json().changes.length]).toEqual([409, 'DELIVERY_CHARGE_CHANGED', '120.00', 1]);
    for (const reason of [undefined, 'ab', '  ']) {
      expect((await put('Cashier', order.id, { delivery_charge: '100', expected_delivery_charge: '120', ...(reason === undefined ? {} : { reason }) })).statusCode).toBe(400);
    }
    expect((await put('Cashier', order.id, { delivery_charge: '-1', expected_delivery_charge: '120', reason: 'abc' })).statusCode).toBe(400);
    expect((await put('NoCharge', order.id, { delivery_charge: '100', expected_delivery_charge: '120', reason: 'abc' })).statusCode).toBe(403);
    const take = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    expect((await put('Cashier', take.id, { delivery_charge: '0', expected_delivery_charge: '0', reason: 'abc' })).json().error).toBe('NOT_A_DELIVERY_ORDER');
    // "Customer collected": Done, still unpaid -> the charge may still change.
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    expect((await put('Cashier', order.id, { delivery_charge: '0', expected_delivery_charge: '120', reason: 'Picked up himself' })).statusCode).toBe(200);
    await f.payLater('Cashier', order.id, f.payment('850.00', [f.cash('850.00')]));
  });

  it('in the cart: Pay & Send with a lowered charge bills it (one transaction); equal to the area 400; above 409; without the code 403', async () => {
    const body = { ...f.delivery(f.burger(), '850.00'), delivery_area_id: gulberg.id, expected_delivery_charge: '150' };
    const paid = await f.paid('Cashier', { ...body, delivery_charge_change: { delivery_charge: '50', reason: 'Near home' } }, f.payment('900.00', [f.cash('900.00')]));
    expect(paid.bill).toMatchObject({ delivery_charge: '50.00', delivery_charge_changed: true, total: '900.00' });
    expect(paid.order).toMatchObject({ area_delivery_charge: '150.00', delivery_charge: '50.00', delivery_charge_changes: [{ change_no: 1, new_charge: '50.00' }] });
    const send = (who: string, change: Json) => h.call(who, 'POST', '/api/pos/orders', { ...body, delivery_charge_change: change }, { 'idempotency-key': key() });
    expect((await send('Cashier', { delivery_charge: '150', reason: 'Same' })).statusCode).toBe(400);
    expect((await send('Cashier', { delivery_charge: '151', reason: 'More' })).json().error).toBe('DELIVERY_CHARGE_ABOVE_AREA');
    expect((await send('NoCharge', { delivery_charge: '0', reason: 'Near home' })).statusCode).toBe(403);
    const sent = (await send('Cashier', { delivery_charge: '0', reason: 'Near home' })).json();
    expect(sent.delivery_charge).toBe('0.00');
    await f.payLater('Cashier', sent.id, f.payment('850.00', [f.cash('850.00')]));
  });

  it('two cashiers change the same charge at once: one 200, one 409 DELIVERY_CHARGE_CHANGED', async () => {
    const order = await deliveryOrder('Cashier', gulberg, '150');
    const [a, b] = await Promise.all([
      put('Cashier', order.id, { delivery_charge: '100', expected_delivery_charge: '150', reason: 'Near home' }),
      put('Cashier2', order.id, { delivery_charge: '120', expected_delivery_charge: '150', reason: 'Regular' }),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect([a, b].find(r => r.statusCode === 409)!.json().error).toBe('DELIVERY_CHARGE_CHANGED');
    expect(await h.count('SELECT count(*) AS n FROM pos_delivery_charge_change WHERE order_id = $1', [order.id])).toBe(1);
    const now = (await getOrder(order.id)).delivery_charge;
    await f.payLater('Cashier', order.id, f.payment(`${850 + Number(now)}.00`, [f.cash(`${850 + Number(now)}.00`)]));
  });

  it('a credit approval waiting -> 409 CREDIT_APPROVAL_PENDING; an order made before POS-4 (no area) -> 409 ORDER_HAS_NO_DELIVERY_AREA', async () => {
    const order = await deliveryOrder('Cashier', gulberg, '150');
    const c = await f.customer({ credit_limit: '0' });
    const pending = await f.payLater('Cashier', order.id, f.payment('1000.00', [f.credit('1000.00', c.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(pending.statusCode).toBe(202);
    expect((await put('Cashier', order.id, { delivery_charge: '0', expected_delivery_charge: '150', reason: 'abc' })).json().error).toBe('CREDIT_APPROVAL_PENDING');
    await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${pending.json().credit_request.id}/withdraw`, {}, 200);
    await f.payLater('Cashier', order.id, f.payment('1000.00', [f.cash('1000.00')]));
    const old = await oldDeliveryOrder();
    expect((await put('Cashier', old, { delivery_charge: '0', expected_delivery_charge: '0', reason: 'abc' })).json().error).toBe('ORDER_HAS_NO_DELIVERY_AREA');
  });
});

/** A DELIVERY order of the OPEN day without an area, as an order made before POS-4 (its area removed past the guards by the schema owner). */
async function oldDeliveryOrder(): Promise<string> {
  const order = await deliveryOrder('Cashier', gulberg, '150');
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(`UPDATE pos_order SET delivery_area_id = NULL, area_delivery_charge = 0 WHERE id = $1`, [order.id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return order.id;
}

let orderA: Json; // Imran, Gulberg, Ready, no change: 1 000 due
let orderB: Json; // Imran, Gulberg, not Ready (confirmed), with change 1 000 from Cashier's drawer: 1 000 due
let orderP: Json; // Imran, DHA, paid before hand-over: nothing due
let slip1: Json;
let slip2: Json;

describe('hand-over (6.6, 7; R-60, PKQ-31, PKQ-09a; 15.2 rows 1, 5, 6, 8)', () => {
  it('a Ready delivery order to Imran without change: Done, WITH_RIDER + rider_id, POS_RIDER on another POS stream < 1 s; no cashier account changes; alert scheduled at due_at', async () => {
    orderA = await deliveryOrder('Cashier', gulberg, '150');
    await readyAll(orderA);
    const stream = await h.openStream(h.users.Cashier2!.token, 'POS_ORDER,POS_RIDER');
    const entriesBefore = await h.count('SELECT count(*) AS n FROM pos_cash_entry');
    const sent = performance.now();
    const answer = await handed('Cashier', imran, { order_ids: [orderA.id] });
    const riderEvent = await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_RIDER' && e.data.id === imran);
    const orderEvent = await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_ORDER' && e.data.id === orderA.id
      && (e.data.fields as Json).payment_state === 'WITH_RIDER');
    expect(riderEvent.at - sent).toBeLessThan(1000);
    expect(orderEvent.at - sent).toBeLessThan(1000);
    stream.close();
    slip1 = answer.slip;
    expect(answer.slip).toMatchObject({ slip_number: 1, rider: { id: imran, phone: '0300 1112223' }, handed_by_name: 'Cashier Person', counter_name: null,
      change_amount: '0.00', change_back: null, orders_due: '1000.00', bring_back: '1000.00' });
    const ho = answer.slip.handovers[0];
    expect(ho).toMatchObject({ order_id: orderA.id, paid_before: false, subtotal: '850.00', delivery_charge: '150.00', tax: null, amount_due: '1000.00',
      status: 'OUT', return_minutes: 45, customer_phone: '0300 7654321', delivery_address: 'House 1, Street 2', receipt: null });
    expect(new Date(ho.due_at).getTime() - new Date(ho.handed_at).getTime()).toBe(45 * 60_000);
    expect(answer.slip.due_by).toBe(ho.due_at);
    expect(answer.orders[0]).toMatchObject({ id: orderA.id, kitchen_status: 'DONE', payment_state: 'WITH_RIDER', rider_id: imran });
    expect(answer.rider).toMatchObject({ id: imran, out_orders: 1, orders_due: '1000.00', change_out: '0.00', outstanding: '1000.00', next_due_at: ho.due_at });
    expect(answer.customer_bills).toHaveLength(1);
    expect(answer.customer_bills[0]).toMatchObject({ kind: 'UNPAID_BILL', rider_name: answer.rider.name, total: '1000.00', delivery_charge: '150.00' });
    expect(await h.count('SELECT count(*) AS n FROM pos_cash_entry')).toBe(entriesBefore);
    const event = (await h.admin.query(`SELECT event_type, facts, actor_id, next_attempt_at = $2::timestamptz AS at_due FROM outbox_event
                                         WHERE entity_type = 'POS_RIDER_HANDOVER' AND entity_id = $1`, [ho.id, ho.due_at])).rows;
    expect(event).toEqual([{ event_type: 'pos.rider_overdue', actor_id: null, at_due: true, facts: expect.objectContaining({ rider_id: imran, area_name: gulberg.name }) }]);
    expect(JSON.stringify(event[0].facts)).not.toMatch(/\b1000\b|Sara|0300 7654321|House/);
    // Live rows equal the read rows.
    const live = await liveFields('POS_RIDER', imran);
    const list = (await h.ok('Owner', 'GET', '/api/pos/riders/outstanding')).json();
    expect(live).toEqual({ ...list.riders.find((r: Json) => r.id === imran), debt: undefined });
    const order = await getOrder(orderA.id);
    const { live_version: _v, ...orderLive } = await liveFields('POS_ORDER', orderA.id);
    void _v;
    expect(orderLive).toMatchObject({ payment_state: order.payment_state, rider_id: order.rider_id, kitchen_status: 'DONE' });
    expect(order.rider_handover).toMatchObject({ id: ho.id, status: 'OUT' });
    noCustomerContact(order.rider_handover, 'PosOrder.rider_handover');
    // Review fix MINOR-1 (22): without pos.rider.view only { rider_id, status } (no rider name, no amounts).
    expect((await h.ok('NoRider', 'GET', `/api/pos/orders/${orderA.id}`)).json().rider_handover).toEqual({ rider_id: imran, status: 'OUT' });
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${orderA.id}`)).json().rider_handover).toEqual(order.rider_handover);
    // Audit: the slip, and POS-2's ORDER / DONE via the hand-over.
    expect((await audit('RIDER_SLIP', slip1.id)).map(r => r.action)).toEqual(['HANDOVER']);
    const done = (await h.admin.query(`SELECT after_data FROM pos_order_audit WHERE entity_id = $1 AND action = 'DONE'`, [orderA.id])).rows;
    expect(done).toEqual([{ after_data: { kitchen_status: 'DONE', forced_ticket_ids: [], via: 'RIDER_HANDOVER' } }]);
  });

  it('not Ready -> 409 ORDER_NOT_READY per order (nothing written); confirmed: lines Ready stamped with the cashier; change 1 000 from the giver\'s drawer', async () => {
    orderB = await deliveryOrder('Cashier', gulberg, '150');
    const before = await counts();
    const refused = await handover('Cashier', imran, { order_ids: [orderB.id], change_amount: '1000' });
    expect([refused.statusCode, refused.json().error, refused.json().orders[0].order_id]).toEqual([409, 'ORDER_NOT_READY', orderB.id]);
    expect(await counts()).toEqual(before);
    const drawerBefore = await drawer('Cashier');
    const tooMuch = await handover('Cashier', imran, { order_ids: [orderB.id], change_amount: String(Number(drawerBefore) + 1), confirm_not_ready: true });
    expect([tooMuch.statusCode, tooMuch.json().error, tooMuch.json().expected_cash]).toEqual([409, 'CHANGE_EXCEEDS_DRAWER', drawerBefore]);
    expect(await counts()).toEqual(before);
    const answer = await handed('Cashier', imran, { order_ids: [orderB.id], change_amount: '1000', confirm_not_ready: true });
    slip2 = answer.slip;
    expect(answer.slip).toMatchObject({ slip_number: 2, change_amount: '1000.00', counter_name: expect.any(String), orders_due: '1000.00', bring_back: '2000.00' });
    expect(answer.rider).toMatchObject({ out_orders: 2, orders_due: '2000.00', change_out: '1000.00', outstanding: '3000.00' });
    expect(Number(await drawer('Cashier'))).toBe(Number(drawerBefore) - 1000);
    const lines = (await h.admin.query(`SELECT DISTINCT status, ready_by FROM pos_order_line WHERE order_id = $1`, [orderB.id])).rows;
    expect(lines).toEqual([{ status: 'READY', ready_by: h.users.Cashier!.id }]);
    const shift = await f.currentShift('Cashier');
    expect(shift.figures).toMatchObject({ rider_change_out: '1000.00', rider_change_back: '0.00' });
    expect(shift.entries.find((e: Json) => e.kind === 'RIDER_CHANGE')).toMatchObject({ amount: '-1000.00', rider_slip_number: 2, rider_receipt_number: null });
  });

  it('a delivery order paid before hand-over goes with nothing due; a takeaway 409 NOT_A_DELIVERY_ORDER; already handed 409 (brief, no phone or address)', async () => {
    const paid = await f.paid('Cashier', { ...f.delivery(f.burger(), '850.00'), delivery_area_id: dha.id, expected_delivery_charge: '200' },
      f.payment('1050.00', [f.card('1050.00')]));
    orderP = paid.order;
    const answer = await handed('Cashier', imran, { order_ids: [orderP.id], confirm_not_ready: true });
    expect(answer.slip.handovers[0]).toMatchObject({ paid_before: true, amount_due: '0.00', subtotal: null, delivery_charge: null, tax: null, return_minutes: 60 });
    expect(answer.customer_bills).toEqual([]);
    expect(answer.orders[0]).toMatchObject({ payment_state: 'PAID', rider_id: imran });
    const take = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    const notDelivery = await handover('Cashier', imran, { order_ids: [take.id] });
    expect([notDelivery.statusCode, notDelivery.json().error, notDelivery.json().order_ids]).toEqual([409, 'NOT_A_DELIVERY_ORDER', [take.id]]);
    await f.payLater('Cashier', take.id, f.payment('850.00', [f.cash('850.00')]));
    const again = await handover('Cashier', bilal, { order_ids: [orderA.id] });
    expect([again.statusCode, again.json().error, again.json().handovers[0].rider_id]).toEqual([409, 'ALREADY_HANDED_OVER', imran]);
    noCustomerContact(again.json(), 'ALREADY_HANDED_OVER');
  });

  it('change without an open shift -> 409 NO_OPEN_SHIFT; without change a Manager (no shift) hands over; an inactive rider 409; an order of a pending credit approval 409; no area 409', async () => {
    const order = await deliveryOrder('Cashier', dha, '200');
    await readyAll(order);
    const noShift = await handover('Manager', bilal, { order_ids: [order.id], change_amount: '500' });
    expect([noShift.statusCode, noShift.json().error]).toEqual([409, 'NO_OPEN_SHIFT']);
    const off = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Off'), phone: '0300 9999999' })).json();
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${off.id}`, { active: false });
    expect((await handover('Cashier', off.id, { order_ids: [order.id] })).json().error).toBe('RIDER_INACTIVE');
    const credit = await deliveryOrder('Cashier', dha, '200');
    const c = await f.customer({ credit_limit: '0' });
    const pending = await f.payLater('Cashier', credit.id, f.payment('1050.00', [f.credit('1050.00', c.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    const refused = await handover('Cashier', bilal, { order_ids: [credit.id], confirm_not_ready: true });
    expect([refused.statusCode, refused.json().error, refused.json().order_ids]).toEqual([409, 'CREDIT_APPROVAL_PENDING', [credit.id]]);
    await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${pending.json().credit_request.id}/withdraw`, {}, 200);
    await f.payLater('Cashier', credit.id, f.payment('1050.00', [f.cash('1050.00')]));
    const old = await oldDeliveryOrder();
    const noArea = await handover('Cashier', bilal, { order_ids: [old] });
    expect([noArea.statusCode, noArea.json().error, noArea.json().order_ids]).toEqual([409, 'ORDER_HAS_NO_DELIVERY_AREA', [old]]);
    const byManager = await handed('Manager', bilal, { order_ids: [order.id] });
    expect(byManager.slip).toMatchObject({ handed_by_name: 'Manager Person', counter_name: null, change_amount: '0.00' });
    await received('Cashier', bilal, { handovers: [{ handover_id: byManager.slip.handovers[0].id }], change_slip_ids: [], expected_total: '1050.00' });
  });

  it('retry: the same key -> the slip now, Idempotent-Replay, no second event; another body -> 409 IDEMPOTENCY_CONFLICT', async () => {
    const order = await deliveryOrder('Cashier', dha, '200');
    const k = key();
    const first = await handed('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true }, k);
    const events = await h.count('SELECT count(*) AS n FROM outbox_event');
    const replay = await handover('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true }, k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().slip.id]).toEqual([201, 'true', first.slip.id]);
    expect(await h.count('SELECT count(*) AS n FROM outbox_event')).toBe(events);
    const conflict = await handover('Cashier', bilal, { order_ids: [order.id] }, k);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    await received('Cashier', bilal, { handovers: [{ handover_id: first.slip.handovers[0].id }], change_slip_ids: [], expected_total: '1050.00' });
  });

  it('two cashiers hand one order to two riders at once: one slip, the other 409 ALREADY_HANDED_OVER', async () => {
    const order = await deliveryOrder('Cashier', dha, '200');
    await readyAll(order);
    const [a, b] = await Promise.all([handover('Cashier', imran, { order_ids: [order.id] }), handover('Cashier2', bilal, { order_ids: [order.id] })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    expect([a, b].find(r => r.statusCode === 409)!.json().error).toBe('ALREADY_HANDED_OVER');
    expect(await h.count('SELECT count(*) AS n FROM pos_rider_handover WHERE order_id = $1', [order.id])).toBe(1);
    const winner = [a, b].find(r => r.statusCode === 201)!.json();
    await received('Cashier', winner.slip.rider.id, { handovers: [{ handover_id: winner.slip.handovers[0].id }], change_slip_ids: [], expected_total: '1050.00' });
  });

  it('an order OUT with a rider: pay later / credit request 409 ORDER_WITH_RIDER; add items -> POS-2 ORDER_DONE; its charge does not change; tax locked (receipt texts may change)', async () => {
    const pay = await f.payLater('Cashier', orderA.id, f.payment('1000.00', [f.cash('1000.00')]));
    expect([pay.statusCode, pay.json().error, pay.json().handover_id]).toEqual([409, 'ORDER_WITH_RIDER', slip1.handovers[0].id]);
    const c = await f.customer({ credit_limit: '0' });
    const credit = await f.payLater('Cashier', orderA.id, f.payment('1000.00', [f.credit('1000.00', c.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(credit.json().error).toBe('ORDER_WITH_RIDER');
    const add = await h.call('Cashier', 'POST', `/api/pos/orders/${orderA.id}/lines`, { menu_version: '1', expected_batch_total: '850.00', lines: f.burger() },
      { 'idempotency-key': key() });
    expect(add.json().error).toBe('ORDER_DONE');
    const charge = await h.call('Cashier', 'PUT', `/api/pos/orders/${orderA.id}/delivery-charge`, { delivery_charge: '0', expected_delivery_charge: '150', reason: 'abc' });
    expect(charge.json().error).toBe('ALREADY_HANDED_OVER');
    noCustomerContact(charge.json(), 'ALREADY_HANDED_OVER (charge)');
    const tax = await h.call('Owner', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, receipt_header: null, receipt_footer: null });
    expect([tax.statusCode, tax.json().error, tax.json().count]).toEqual([409, 'TAX_LOCKED_RIDERS_OUT', 2]);
    await h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: 'Ideal Tasty Point', receipt_footer: null }, 200);
  });

  it('rider slip and outstanding reads (6.8): full shapes with the customer contact; GET /api/pos/rider-handovers brief (no phone or address)', async () => {
    const slip = (await h.ok('Cashier', 'GET', `/api/pos/rider-slips/${slip2.id}`)).json();
    // UI Counter 8: the paid order went out with Imran after this slip, so that hand-over wrote his return from it.
    expect(slip).toEqual({ ...slip2, handovers: slip2.handovers.map((x: Json) => ({ ...x, returned_at: expect.any(String), returned_by_name: 'Cashier Person' })) });
    const out = await outstanding(imran);
    expect(out.rider).toMatchObject({ out_orders: 3, orders_due: '2000.00', change_out: '1000.00', outstanding: '3000.00' });
    expect(out.handovers.map((x: Json) => x.order_id).sort()).toEqual([orderA.id, orderB.id, orderP.id].sort());
    const due = out.handovers.map((x: Json) => x.due_at);
    expect(due).toEqual([...due].sort());
    expect(out.handovers[0].customer_phone).toBe('0300 7654321');
    expect(out.change).toEqual([expect.objectContaining({ slip_id: slip2.id, slip_number: 2, amount: '1000.00', handed_by_name: 'Cashier Person' })]);
    const history = await h.ok('Cashier', 'GET', `/api/pos/rider-handovers?rider_id=${imran}&status=OUT`);
    expect(history.json().length).toBe(3);
    noCustomerContact(history.json(), 'rider-handovers');
    expect((await h.call('Cashier', 'GET', `/api/pos/rider-slips/${randomUUID()}`)).json().error).toBe('RIDER_SLIP_NOT_FOUND');
  });
});

let receipt1: Json;

describe('payment received at any POS (6.7, 8; R-61, R-64, PKQ-42; 15.2 rows 2 – 4, 8, 9)', () => {
  it('refused before anything is written: no open shift 409; a wrong total 409 with the outstanding; a credit method 400; a method on a paid-before order 400; nothing 400', async () => {
    const before = await counts();
    const all = { handovers: [{ handover_id: slip1.handovers[0].id }], change_slip_ids: [], expected_total: '1000.00' };
    expect((await receive('Manager', imran, all)).json().error).toBe('NO_OPEN_SHIFT');
    const wrong = await receive('Cashier2', imran, { ...all, expected_total: '999.00' });
    expect([wrong.statusCode, wrong.json().error, wrong.json().outstanding.rider.outstanding]).toEqual([409, 'RIDER_TOTAL_CHANGED', '3000.00']);
    expect((await receive('Cashier2', imran, { ...all, handovers: [{ handover_id: slip1.handovers[0].id, method_id: methods.credit }] })).statusCode).toBe(400);
    const paidBefore = (await outstanding(imran)).handovers.find((x: Json) => x.paid_before);
    expect((await receive('Cashier2', imran, { handovers: [{ handover_id: paidBefore.id, method_id: methods.cash }], change_slip_ids: [], expected_total: '0' })).statusCode)
      .toBe(400);
    expect((await receive('Cashier2', imran, { handovers: [], change_slip_ids: [], expected_total: '0' })).statusCode).toBe(400);
    const noRef = await receive('Cashier2', imran, { ...all, handovers: [{ handover_id: slip1.handovers[0].id, method_id: jazz }] });
    expect([noRef.json().error, noRef.json().handover_id]).toEqual(['REFERENCE_REQUIRED', slip1.handovers[0].id]);
    expect((await receive('Cashier2', bilal, all)).json().error).toBe('HANDOVER_OTHER_RIDER');
    expect((await receive('Cashier2', imran, { ...all, handovers: [{ handover_id: randomUUID() }] })).json().error).toBe('RIDER_HANDOVER_NOT_FOUND');
    expect(await counts()).toEqual(before);
  });

  it('received at POS 2: A cash + P delivered + the change; B left with him. Bills in POS 2\'s shift by its cashier; POS 2 drawer + cash + change; POS 1 unchanged; the order\'s counter unchanged', async () => {
    const pos1 = await drawer('Cashier');
    const pos2 = await drawer('Cashier2');
    const paidBefore = (await outstanding(imran)).handovers.find((x: Json) => x.paid_before);
    const stream = await h.openStream(h.users.Cashier!.token, 'POS_ORDER,POS_RIDER');
    const answer = await received('Cashier2', imran, {
      handovers: [{ handover_id: slip1.handovers[0].id }, { handover_id: paidBefore.id }], change_slip_ids: [slip2.id], expected_total: '2000.00',
    });
    await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_RIDER' && e.data.id === imran && (e.data.fields as Json).outstanding === '1000.00');
    stream.close();
    receipt1 = answer.receipt;
    expect(answer.receipt).toMatchObject({ receipt_number: expect.any(Number), received_by_name: 'Cashier2 Person', orders_total: '1000.00', change_total: '1000.00',
      cash_total: '2000.00', non_cash_total: '0.00', change_back: [{ slip_number: 2, amount: '1000.00' }] });
    expect(answer.receipt.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ handover_id: slip1.handovers[0].id, paid_before: false, amount: '1000.00', method_kind: 'CASH', bill_number: expect.any(Number) }),
      expect.objectContaining({ handover_id: paidBefore.id, paid_before: true, amount: '0.00', method_kind: null, bill_number: null }),
    ]));
    expect(answer.rider).toMatchObject({ out_orders: 1, orders_due: '1000.00', change_out: '0.00', outstanding: '1000.00' });
    expect(Number(await drawer('Cashier2'))).toBe(Number(pos2) + 2000);
    expect(await drawer('Cashier')).toBe(pos1);
    const bill = (await h.ok('Cashier', 'GET', `/api/pos/orders/${orderA.id}/bill`)).json();
    const shift2 = await f.currentShift('Cashier2');
    expect(bill.bill).toMatchObject({ shift_id: shift2.id, paid_by_name: 'Cashier2 Person', delivery_charge: '150.00', total: '1000.00',
      rider_receipt_number: receipt1.receipt_number });
    expect([bill.receipt.rider_name, bill.receipt.rider_receipt_number]).toEqual([answer.rider.name, receipt1.receipt_number]);
    expect((await getOrder(orderA.id))).toMatchObject({ payment_state: 'PAID', counter_name: orderA.counter_name, pos_counter_id: m.counter });
    expect(shift2.figures).toMatchObject({ rider_cash: '1000.00', rider_change_back: '1000.00' });
    expect(shift2.entries.find((e: Json) => e.kind === 'RIDER_CHANGE_BACK'))
      .toMatchObject({ amount: '1000.00', rider_slip_number: 2, rider_receipt_number: receipt1.receipt_number });
    // Unpaid stays: B is still OUT, with its age.
    const out = await outstanding(imran);
    expect(out.handovers.map((x: Json) => x.order_id)).toEqual([orderB.id]);
    // Audit: RIDER_RECEIPT / RECEIVE and BILL / PAY with the receipt.
    expect((await audit('RIDER_RECEIPT', receipt1.id)).map(r => r.action)).toEqual(['RECEIVE']);
    expect((await h.admin.query(`SELECT important FROM activity_log WHERE entity_type = 'RIDER_RECEIPT' AND entity_id = $1`, [receipt1.id])).rows).toEqual([{ important: false }]);
    expect((await audit('BILL', bill.bill.id))[0].after_data.rider_receipt_id).toBe(receipt1.id);
    // Resolve events for both hand-overs.
    expect(await h.count(`SELECT count(*) AS n FROM outbox_event WHERE event_type = 'pos.rider_overdue_resolved' AND entity_id = ANY($1::uuid[])`,
      [[slip1.handovers[0].id, paidBefore.id]])).toBe(2);
    // GET receipt (reprint) = the answer; the list has it.
    expect((await h.ok('Cashier', 'GET', `/api/pos/rider-receipts/${receipt1.id}`)).json()).toEqual(receipt1);
    expect((await h.ok('Cashier', 'GET', `/api/pos/rider-receipts?rider_id=${imran}`)).json().map((r: Json) => r.id)).toContain(receipt1.id);
  });

  it('again for a received order -> 409 HANDOVER_NOT_OUT naming the receipt; change already back -> 409 CHANGE_NOT_OUT; replay -> Idempotent-Replay, no second event', async () => {
    const again = await receive('Cashier', imran, { handovers: [{ handover_id: slip1.handovers[0].id }], change_slip_ids: [], expected_total: '1000.00' });
    expect([again.statusCode, again.json().error, again.json().handovers[0].receipt]).toEqual([409, 'HANDOVER_NOT_OUT',
      { id: receipt1.id, receipt_number: receipt1.receipt_number, received_by_name: 'Cashier2 Person', counter_name: expect.any(String) }]);
    noCustomerContact(again.json(), 'HANDOVER_NOT_OUT');
    expect((await receive('Cashier', imran, { handovers: [], change_slip_ids: [slip2.id], expected_total: '1000.00' })).json().error).toBe('CHANGE_NOT_OUT');
    const order = await deliveryOrder('Cashier', dha, '200');
    const slip = (await handed('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true })).slip;
    const k = key();
    const body = { handovers: [{ handover_id: slip.handovers[0].id, method_id: jazz, reference: '7788' }], change_slip_ids: [], expected_total: '1050.00' };
    const first = await received('Cashier', bilal, body, k);
    expect(first.receipt).toMatchObject({ cash_total: '0.00', non_cash_total: '1050.00', lines: [expect.objectContaining({ method_kind: 'ONLINE', reference: '7788' })] });
    const events = await h.count('SELECT count(*) AS n FROM outbox_event');
    const replay = await receive('Cashier', bilal, body, k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().receipt]).toEqual([201, 'true', first.receipt]);
    expect(await h.count('SELECT count(*) AS n FROM outbox_event')).toBe(events);
    expect((await receive('Cashier', bilal, { ...body, note: 'other' }, k)).json().error).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('two POS receive the same order at once (two cashiers, two pool clients): one bill, the other 409 HANDOVER_NOT_OUT naming the first', async () => {
    const order = await deliveryOrder('Cashier', dha, '200');
    const slip = (await handed('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true })).slip;
    const body = { handovers: [{ handover_id: slip.handovers[0].id }], change_slip_ids: [], expected_total: '1050.00' };
    const [a, b] = await Promise.all([receive('Cashier', bilal, body), receive('Cashier2', bilal, body)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    const loser = [a, b].find(r => r.statusCode === 409)!.json();
    const winner = [a, b].find(r => r.statusCode === 201)!.json();
    expect([loser.error, loser.handovers[0].receipt.id]).toEqual(['HANDOVER_NOT_OUT', winner.receipt.id]);
    expect(await h.count('SELECT count(*) AS n FROM pos_bill WHERE order_id = $1', [order.id])).toBe(1);
  });
});

describe('"rider late" alert through the real worker (9, PKQ-40; 15.2 row 9) and the health backlog (9.4)', () => {
  let fast: { id: string; name: string };
  const runtime = () => notificationRuntimeOf(h.app)!;
  const alertsOf = async (handoverId: string) => (await h.admin.query(
    `SELECT n.recipient_user_id, n.kind, n.title, n.body, n.payload, n.actions, n.resolution FROM notification n
     WHERE n.entity_type = 'POS_RIDER_HANDOVER' AND n.entity_id = $1 AND n.event_type = 'pos.rider_overdue' ORDER BY n.recipient_user_id`, [handoverId])).rows;
  const makeDue = (handoverId: string, inMs = 0) => h.admin.query(
    `UPDATE outbox_event SET next_attempt_at = clock_timestamp() + make_interval(secs => $2::double precision / 1000)
     WHERE entity_id = $1 AND event_type = 'pos.rider_overdue'`, [handoverId, inMs]);

  beforeAll(async () => {
    fast = (await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: uniq('Fast'), delivery_charge: '0', return_minutes: 5 })).json();
    await f.drainOutbox();
    runtime().runner.start();
  });
  afterAll(async () => { await runtime().runner.stop(); });

  it('the health backlog counts a scheduled alert as "scheduled" only (real statement): not pending, no age', async () => {
    const order = await deliveryOrder('Cashier', fast, '0');
    const slip = (await handed('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true })).slip;
    await runtime().runner.idle();
    await sleep(300);
    const app = Fastify();
    app.setErrorHandler((error, _request, reply) => reply.code(error instanceof AppError ? error.status : 500).send({}));
    registerHealthRoutes(app, { pool: h.runtime, worker: () => ({ enabled: true, running: true, listenerConnected: true, openStreams: 0 }) },
      async () => ({ userId: h.users.Owner!.id, role: 'OWNER', branchId: 'branch-main', permissions: new Set() }));
    const scheduled = await h.count(`SELECT count(*) AS n FROM outbox_event WHERE processed_at IS NULL AND attempts = 0 AND next_attempt_at > clock_timestamp()`);
    const outbox = (await app.inject({ method: 'GET', url: '/api/health/details' })).json().outbox;
    await app.close();
    expect(scheduled).toBeGreaterThanOrEqual(1);
    expect(outbox).toEqual({ pending: 0, overdue: 0, failing: 0, scheduled, oldest_pending_seconds: null });
    await received('Cashier', bilal, { handovers: [{ handover_id: slip.handovers[0].id }], change_slip_ids: [], expected_total: '850.00' });
  });

  it('after the due time: one INFO notification per hand-over to each pos.rider.alert holder (Owner, Manager; not a Cashier), no amount; received later -> resolved RECEIVED by the receiver', async () => {
    const order = await deliveryOrder('Cashier', fast, '0');
    const slip = (await handed('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true })).slip;
    const handoverId = slip.handovers[0].id;
    await makeDue(handoverId, 1000);
    const due = Date.now() + 1000;
    let alerts: Json[] = [];
    for (let i = 0; i < 100 && alerts.length < 2; i += 1) { await sleep(50); alerts = await alertsOf(handoverId); }
    const late = Date.now() - due;
    expect(late).toBeLessThan(5000);
    expect(alerts.map(a => a.recipient_user_id).sort()).toEqual([h.users.Owner!.id, h.users.Manager!.id].sort());
    expect(alerts[0]).toMatchObject({ kind: 'INFO', actions: [], resolution: null, title: `Rider late: ${slip.rider.name}` });
    expect(alerts[0]!.body).toMatch(new RegExp(`^Order #${order.order_number} \\(token ${order.token_no}\\) · ${fast.name} · due \\d\\d:\\d\\d$`));
    expect(JSON.stringify(alerts[0])).not.toMatch(/Sara|0300 7654321|House 1|\b850\b/);
    await received('Cashier2', bilal, { handovers: [{ handover_id: handoverId }], change_slip_ids: [], expected_total: '850.00' });
    let resolved: Json[] = [];
    for (let i = 0; i < 100; i += 1) {
      await sleep(50);
      resolved = await alertsOf(handoverId);
      if (resolved.every(a => a.resolution !== null)) break;
    }
    const counter = (await f.currentShift('Cashier2')).counter_name;
    const resolution = { outcome: 'RECEIVED', by_name: 'Cashier2 Person', at: expect.any(String), counter_name: counter };
    expect(resolved.map(a => a.resolution)).toEqual([resolution, resolution]);
    // Review fix MINOR-2 (22): the resolve's `at` is the database's settled_at, not the API's clock.
    const settledAt = (await h.admin.query(`SELECT to_char(settled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
                                            FROM pos_rider_handover WHERE id = $1`, [handoverId])).rows[0].at;
    const resolveFacts = (await h.admin.query(`SELECT facts FROM outbox_event WHERE entity_id = $1 AND event_type = 'pos.rider_overdue_resolved'`,
      [handoverId])).rows.map(r => r.facts);
    expect(resolveFacts).toEqual([expect.objectContaining({ at: settledAt })]);
    expect(settledAt).toMatch(/\.\d{6}Z$/);
    // pos.rider.alert: not a Cashier.
    expect(await h.count(`SELECT count(*) AS n FROM notification WHERE event_type = 'pos.rider_overdue' AND recipient_user_id = $1`, [h.users.Cashier!.id])).toBe(0);
  });

  it('received before due: the alert never creates a notification', async () => {
    const order = await deliveryOrder('Cashier', fast, '0');
    const slip = (await handed('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true })).slip;
    const handoverId = slip.handovers[0].id;
    await received('Cashier2', bilal, { handovers: [{ handover_id: handoverId }], change_slip_ids: [], expected_total: '850.00' });
    await sleep(500);
    await makeDue(handoverId);
    await sleep(800);
    await runtime().runner.idle();
    expect((await h.admin.query(`SELECT processed_at IS NOT NULL AS processed, resolved_at IS NOT NULL AS resolved FROM outbox_event
                                  WHERE entity_id = $1 AND event_type = 'pos.rider_overdue'`, [handoverId])).rows).toEqual([{ processed: true, resolved: true }]);
    expect(await alertsOf(handoverId)).toEqual([]);
  });
});

let carriedOrder: Json;
let carriedSlip: Json;

describe('day close with riders out (PKQ-43, 6.10, 10.2; 15.2 row 10; build notes 19 MINOR-2)', () => {
  const close = async (who: string, body: Json = {}) => {
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day;
    return h.call(who, 'POST', `/api/pos/days/${day.id}/close`, body);
  };
  /** Every order of the open day Done (the kitchen part of the close), so the riders are the first blocker. */
  const doneAll = async () => {
    const open = (await h.admin.query(`SELECT o.id FROM pos_order o JOIN pos_business_day d ON d.id = o.business_day_id
                                       WHERE d.status = 'OPEN' AND o.kitchen_status <> 'DONE'`)).rows;
    for (const row of open) await h.ok('Cashier', 'POST', `/api/pos/orders/${row.id}/done`, { confirm_not_ready: true }, 200);
  };
  beforeAll(doneAll);

  it('a Cashier -> 409 DAY_HAS_RIDERS_OUT (can_close false, four lists, WITH_RIDER not unpaid); a Manager without or with other figures -> the same (can_close true)', async () => {
    // Bilal: an unpaid DHA order and change 500 from POS 2. Imran still has B (1 000).
    carriedOrder = await deliveryOrder('Cashier2', dha, '200');
    carriedSlip = (await handed('Cashier2', bilal, { order_ids: [carriedOrder.id], confirm_not_ready: true, change_amount: '500' })).slip;
    const cashier = await close('Cashier');
    expect([cashier.statusCode, cashier.json().error]).toEqual([409, 'DAY_HAS_RIDERS_OUT']);
    const blockers = cashier.json().blockers;
    expect(Object.keys(blockers).sort()).toEqual(['due_orders', 'open_orders', 'open_shifts', 'open_spares', 'pending_approvals', 'riders_out', 'unpaid_orders']);
    expect(blockers.riders_out).toMatchObject({ count: 3, can_close_with_riders_out: false,
      confirm: { handovers: 2, orders_due: '2050.00', change_slips: 1, change_out: '500.00', out_digest: expect.stringMatching(/^[0-9a-f]{32}$/) } });
    expect(blockers.riders_out.riders.map((r: Json) => [r.rider_id, r.outstanding]).sort()).toEqual([[bilal, '1550.00'], [imran, '1000.00']].sort());
    noCustomerContact(blockers.riders_out, 'riders_out');
    expect(blockers.unpaid_orders.orders.map((o: Json) => o.id)).not.toContain(carriedOrder.id);
    const manager = await close('Manager');
    expect(manager.json()).toMatchObject({ error: 'DAY_HAS_RIDERS_OUT', blockers: { riders_out: { can_close_with_riders_out: true } } });
    const confirm = manager.json().blockers.riders_out.confirm;
    expect((await close('Manager', { riders_out_confirm: { ...confirm, orders_due: '2049.00' } })).json().error).toBe('DAY_HAS_RIDERS_OUT');
    // Review fix MINOR-1 (22): without pos.rider.view only the count (no names, no amounts, nothing to confirm) — a Cashier,
    // and a Manager (override held) whose rider view is denied: he cannot close with riders out, even with the right figures.
    const reduced = { count: 3, handovers: [], change: [], riders: [], confirm: null, can_close_with_riders_out: false };
    const noRider = await close('NoRider');
    expect([noRider.statusCode, noRider.json().error, noRider.json().blockers.riders_out]).toEqual([409, 'DAY_HAS_RIDERS_OUT', reduced]);
    const blind = await close('ManagerNoRider', { riders_out_confirm: confirm });
    expect([blind.statusCode, blind.json().error, blind.json().blockers.riders_out]).toEqual([409, 'DAY_HAS_RIDERS_OUT', reduced]);
    expect(blind.json().message).toMatch(/A Manager or the Owner can close the day/);
  });

  it('MINOR-2: one OUT order swapped for another of the same amount -> the old confirmation (same counts and sums) is refused', async () => {
    const before = (await close('Manager')).json().blockers.riders_out.confirm;
    // Imran's B (1 000) is received; another Gulberg order of the same amount goes out with him.
    await received('Cashier2', imran, { handovers: [{ handover_id: slip2.handovers[0].id }], change_slip_ids: [], expected_total: '1000.00' });
    orderB = await deliveryOrder('Cashier', gulberg, '150');
    slip2 = (await handed('Cashier', imran, { order_ids: [orderB.id], confirm_not_ready: true })).slip;
    const after = (await close('Manager')).json().blockers.riders_out.confirm;
    expect({ ...after, out_digest: null }).toEqual({ ...before, out_digest: null });
    expect(after.out_digest).not.toBe(before.out_digest);
    const refused = await close('Manager', { riders_out_confirm: before });
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'DAY_HAS_RIDERS_OUT']);
  });

  it('with the confirmed figures (shifts closed; one with change still out): closed; carry row, audit, riders_carried on the answer and the days list', async () => {
    // Pay or settle everything else of the day; close both shifts (POS 2 has change out with Bilal: allowed).
    await doneAll();
    const unpaid = (await h.ok('Owner', 'GET', '/api/pos/orders/unpaid?limit=500')).json() as Json[];
    for (const order of unpaid.filter(o => o.payment_state === 'UNPAID')) {
      const total = (await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json().receipt.total;
      const paid = await f.payLater('Cashier', order.id, f.payment(total, Number(total) > 0 ? [f.cash(total)] : []));
      expect([order.id, paid.statusCode, paid.statusCode === 201 ? null : paid.body]).toEqual([order.id, 201, null]);
    }
    const shiftClosed = await f.closeOwnShift('Cashier2');
    expect(shiftClosed.status).toBe('CLOSED');
    await f.closeOwnShift('Cashier');
    const confirm = (await close('Manager')).json().blockers.riders_out.confirm;
    expect((await close('Cashier', { riders_out_confirm: confirm })).json()).toMatchObject({ error: 'DAY_HAS_RIDERS_OUT',
      blockers: { riders_out: { can_close_with_riders_out: false } } });
    const closed = await close('Manager', { riders_out_confirm: confirm });
    expect([closed.statusCode, closed.statusCode === 200 ? null : closed.body]).toEqual([200, null]);
    expect(closed.json()).toMatchObject({ status: 'CLOSED', closed_by_name: 'Manager Person',
      riders_carried: { handovers: 2, orders_due: confirm.orders_due, change_slips: 1, change_out: '500.00', confirmed_by_name: 'Manager Person' } });
    const dayId = closed.json().id;
    expect((await h.admin.query(`SELECT confirmed_by, out_digest FROM pos_day_riders_carry WHERE business_day_id = $1`, [dayId])).rows)
      .toEqual([{ confirmed_by: h.users.Manager!.id, out_digest: confirm.out_digest }]);
    const audits = await audit('BUSINESS_DAY', dayId);
    expect(audits.map(r => r.action)).toEqual(['CLOSE_RIDERS_OUT']);
    expect(audits[0].after_data.riders.map((r: Json) => r.rider_id).sort()).toEqual([bilal, imran].sort());
    const days = (await h.ok('Manager', 'GET', '/api/pos/days')).json() as Json[];
    expect(days.find(d => d.id === dayId)!.riders_carried).toMatchObject({ confirmed_by_name: 'Manager Person' });
  });

  it('next day: the carried order is listed (unpaid list, OUT history with its own day), pay later 409 ORDER_WITH_RIDER; the next close still lists it; its alert still fires', async () => {
    const day1 = carriedOrder.business_day_id;
    const day2 = (await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json();
    await f.openShift('Cashier3', m.counter3, '100');
    const pay = await f.payLater('Cashier3', carriedOrder.id, f.payment('1050.00', [f.cash('1050.00')]));
    expect([pay.statusCode, pay.json().error]).toEqual([409, 'ORDER_WITH_RIDER']);
    const unpaid = (await h.ok('Cashier3', 'GET', '/api/pos/orders/unpaid')).json() as Json[];
    expect(unpaid.find(o => o.id === carriedOrder.id)).toMatchObject({ payment_state: 'WITH_RIDER', business_day_id: day1 });
    expect((await h.ok('Cashier3', 'GET', '/api/pos/start')).json().unpaid_count).toBeGreaterThanOrEqual(2);
    const history = (await h.ok('Cashier3', 'GET', '/api/pos/rider-handovers?status=OUT')).json() as Json[];
    const carried = history.find(x => x.order_id === carriedOrder.id);
    expect(carried!.business_date).toBe((await h.admin.query(`SELECT to_char(business_date, 'YYYY-MM-DD') AS d FROM pos_business_day WHERE id = $1`, [day1])).rows[0].d);
    const blocked = await h.call('Cashier3', 'POST', `/api/pos/days/${day2.id}/close`, {});
    expect([blocked.json().error, blocked.json().blockers.riders_out.count]).toEqual(['DAY_HAS_RIDERS_OUT', 3]);
    // The late alert of a carried hand-over still fires (drained by the worker of the previous block: drained here directly).
    await h.admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE entity_id = $1 AND event_type = 'pos.rider_overdue'`,
      [carriedSlip.handovers[0].id]);
    await f.drainOutbox();
    expect(await h.count(`SELECT count(*) AS n FROM notification WHERE event_type = 'pos.rider_overdue' AND entity_id = $1`, [carriedSlip.handovers[0].id])).toBe(2);
  });

  it('next day: the rider pays at any POS -> the bill in that day\'s shift (the order keeps its day); the drawer + cash + change; then a Cashier closes a day with nobody out', async () => {
    const day2 = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day;
    const drawerBefore = await drawer('Cashier3');
    const answer = await received('Cashier3', bilal, {
      handovers: [{ handover_id: carriedSlip.handovers[0].id }], change_slip_ids: [carriedSlip.id], expected_total: '1550.00',
    });
    expect(answer.receipt).toMatchObject({ orders_total: '1050.00', change_total: '500.00', cash_total: '1550.00' });
    expect(Number(await drawer('Cashier3'))).toBe(Number(drawerBefore) + 1550);
    const bill = (await h.admin.query(`SELECT b.business_day_id AS bill_day, o.business_day_id AS order_day FROM pos_bill b JOIN pos_order o ON o.id = b.order_id
                                       WHERE b.order_id = $1`, [carriedOrder.id])).rows[0];
    expect(bill).toEqual({ bill_day: day2.id, order_day: carriedOrder.business_day_id });
    // Imran's carried order too, then a Cashier closes the day (nobody out).
    await received('Cashier3', imran, { handovers: [{ handover_id: slip2.handovers[0].id }], change_slip_ids: [], expected_total: '1000.00' });
    await f.closeOwnShift('Cashier3');
    const closed = await h.call('Cashier3', 'POST', `/api/pos/days/${day2.id}/close`, {});
    expect([closed.statusCode, closed.json().riders_carried]).toEqual([200, null]);
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    await f.openShift('Cashier', m.counter, '5000');
  });
});

describe('permissions, branches, department screens and privacy (4.2, 6.1; 15.2 "Branch / permissions")', () => {
  const ID = '00000000-0000-4000-8000-00000000abcd';
  const routes: [string, string, unknown?][] = [
    ['GET', '/api/pos/delivery-areas'], ['POST', '/api/pos/delivery-areas', {}], ['PATCH', `/api/pos/delivery-areas/${ID}`, {}],
    ['GET', '/api/pos/riders'], ['POST', '/api/pos/riders', {}], ['PATCH', `/api/pos/riders/${ID}`, {}],
    ['POST', `/api/pos/riders/${ID}/handovers`, {}], ['POST', `/api/pos/riders/${ID}/receipts`, {}], ['PUT', `/api/pos/orders/${ID}/delivery-charge`, {}],
    ['GET', '/api/pos/riders/outstanding'], ['GET', `/api/pos/riders/${ID}/outstanding`], ['GET', '/api/pos/rider-handovers'],
    ['GET', `/api/pos/rider-slips/${ID}`], ['GET', '/api/pos/rider-receipts'], ['GET', `/api/pos/rider-receipts/${ID}`],
    ['GET', '/api/pos/orders/handover-candidates'],
  ];

  it('a Store Keeper and a Kitchen user get 403 on every POS-4 route; a department screen is refused by the route guard; a Cashier cannot manage', async () => {
    const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json().id;
    await h.addUser('Cook', 'KITCHEN', { kitchen });
    for (const who of ['Keeper', 'Cook']) {
      for (const [method, url, payload] of routes) {
        const response = await h.call(who, method as 'GET', url, payload, { 'idempotency-key': key() });
        expect({ who, url, method, status: response.statusCode }).toEqual({ who, url, method, status: 403 });
      }
    }
    for (const [method, url, payload] of routes) {
      const response = await h.call('PizzaScreen', method as 'GET', url, payload, { 'idempotency-key': key() });
      expect({ url, method, status: response.statusCode, error: response.json().error }).toEqual({ url, method, status: 403, error: 'STATION_NOT_ALLOWED' });
    }
    for (const [method, url] of [['POST', '/api/pos/delivery-areas'], ['PATCH', `/api/pos/delivery-areas/${gulberg.id}`], ['POST', '/api/pos/riders'],
      ['PATCH', `/api/pos/riders/${imran}`]] as const) {
      expect((await h.call('Cashier', method, url, { name: 'x' })).statusCode).toBe(403);
    }
    const noHandover = await h.addUser('NoHand', 'CASHIER', { overrides: [['pos.delivery.handover', 'DENY'], ['pos.rider.receive', 'DENY']] });
    void noHandover;
    expect((await handover('NoHand', imran, { order_ids: [ID] })).statusCode).toBe(403);
    expect((await receive('NoHand', imran, { handovers: [], change_slip_ids: [ID], expected_total: '0' })).statusCode).toBe(403);
    expect((await h.call('NoHand', 'GET', '/api/pos/orders/handover-candidates')).statusCode).toBe(403);
  });

  it('who receives POS_RIDER: a Cashier with pos.rider.view yes; without it no; a STATION never (topic not accepted)', async () => {
    const yes = await h.openStream(h.users.Cashier2!.token, 'POS_RIDER');
    const no = await h.openStream(h.users.NoRider!.token, 'POS_RIDER,POS_ORDER');
    const station = await h.openStream(h.users.PizzaScreen!.token, 'POS_RIDER,KDS_TICKET');
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${bilal}`, { note: 'Changed bike' });
    await yes.waitFor(e => e.event === 'data' && e.data.type === 'POS_RIDER' && e.data.id === bilal);
    await sleep(300);
    expect(no.data('POS_RIDER')).toEqual([]);
    expect(station.data('POS_RIDER')).toEqual([]);
    for (const s of [yes, no, station]) s.close();
    expect((await audit('RIDER', bilal)).at(-1)!.after_data).toEqual({ note: 'Changed bike', outstanding: '0.00' });
  });

  it('another branch: every :id route answers 404', async () => {
    await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
    const order = await deliveryOrder('Cashier', gulberg, '150');
    const slip = (await handed('Cashier', imran, { order_ids: [order.id], confirm_not_ready: true })).slip;
    const answer = await received('Cashier', imran, { handovers: [{ handover_id: slip.handovers[0].id }], change_slip_ids: [], expected_total: '1000.00' });
    const ids: [string, string, unknown?][] = [
      ['PATCH', `/api/pos/delivery-areas/${gulberg.id}`, { sort_order: 1 }], ['PATCH', `/api/pos/riders/${imran}`, { note: 'abc' }],
      ['POST', `/api/pos/riders/${imran}/handovers`, { order_ids: [order.id] }],
      ['POST', `/api/pos/riders/${imran}/receipts`, { handovers: [{ handover_id: slip.handovers[0].id }], change_slip_ids: [], expected_total: '0' }],
      ['PUT', `/api/pos/orders/${order.id}/delivery-charge`, { delivery_charge: '0', expected_delivery_charge: '150', reason: 'abc' }],
      ['GET', `/api/pos/riders/${imran}/outstanding`], ['GET', `/api/pos/rider-slips/${slip.id}`], ['GET', `/api/pos/rider-receipts/${answer.receipt.id}`],
    ];
    for (const [method, url, payload] of ids) {
      const response = await h.call('Other', method as 'GET', url, payload, { 'idempotency-key': key() });
      expect({ url, status: response.statusCode }).toEqual({ url, status: 404 });
    }
    expect((await h.ok('Other', 'GET', '/api/pos/riders/outstanding')).json().riders).toEqual([]);
    expect((await h.ok('Other', 'GET', '/api/pos/rider-handovers?status=OUT')).json()).toEqual([]);
    expect((await h.ok('Other', 'GET', '/api/pos/orders/handover-candidates')).json()).toEqual([]);
  });

  it('live sizes: the worst POS_RIDER row stays within 1 KB (the note is left out of the row when it would not)', async () => {
    const long = await h.ok('Manager', 'POST', '/api/pos/riders', { name: '\u20ac'.repeat(40), phone: '+92 300 123 4567 890', note: '\u{1F600}'.repeat(200) });
    const fields = await liveFields('POS_RIDER', long.json().id);
    expect(fields).toMatchObject({ note: null, note_omitted: true });
    const size = (await h.admin.query(`SELECT octet_length(fields::text) AS n FROM data_change WHERE entity_type = 'POS_RIDER' AND entity_key = $1`,
      [long.json().id])).rows[0].n;
    expect(size).toBeLessThanOrEqual(1024);
    const short = await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Short'), phone: '0300 1231231', note: 'ok note' });
    expect(await liveFields('POS_RIDER', short.json().id)).toMatchObject({ note: 'ok note' });
    expect('note_omitted' in await liveFields('POS_RIDER', short.json().id)).toBe(false);
  });

  it('a pre-POS-4 delivery order in a closed day (no area): lists and reads work (area null, charge 0)', async () => {
    const rows = (await h.admin.query(`SELECT id FROM pos_order WHERE order_type = 'DELIVERY' AND delivery_area_id IS NULL LIMIT 1`)).rows;
    const order = await getOrder(rows[0].id);
    expect(order).toMatchObject({ delivery_area: null, area_delivery_charge: '0.00', delivery_charge: '0.00', delivery_charge_changes: [], rider_handover: null });
    const bill = (await h.ok('Owner', 'GET', `/api/pos/orders/${rows[0].id}/bill`)).json();
    expect(bill.receipt).toMatchObject({ delivery_charge: '0.00', delivery_area_name: null });
  });
});

describe('review fixes (22)', () => {
  const candidates = async (who = 'Cashier') => ((await h.ok(who, 'GET', '/api/pos/orders/handover-candidates')).json() as Json[]).map(o => o.id);

  it('GET /api/pos/orders/handover-candidates: the open day\'s Ready and Done delivery orders with an area and no hand-over; not in the kitchen, not a takeaway, not handed over', async () => {
    const inKitchen = await deliveryOrder('Cashier', gulberg, '150');
    const ready = await deliveryOrder('Cashier', gulberg, '150');
    await readyAll(ready);
    const done = await deliveryOrder('Cashier2', dha, '200');
    await h.ok('Cashier2', 'POST', `/api/pos/orders/${done.id}/done`, { confirm_not_ready: true }, 200);
    const takeaway = await f.send('Cashier', f.takeaway(f.burger(1), '850.00'));
    await h.ok('Cashier', 'POST', `/api/pos/orders/${takeaway.id}/done`, { confirm_not_ready: true }, 200);
    const listed = await candidates();
    expect(listed).toEqual(expect.arrayContaining([ready.id, done.id]));
    expect(listed).not.toContain(inKitchen.id);
    expect(listed).not.toContain(takeaway.id);
    const rows = (await h.ok('Cashier', 'GET', '/api/pos/orders/handover-candidates')).json() as Json[];
    // Mahir 1.11 (B5): the board row + the area, address and charge now.
    expect(rows.find(o => o.id === done.id)).toEqual({
      ...(await h.ok('Cashier', 'GET', '/api/pos/orders?state=DONE&limit=500')).json().find((o: Json) => o.id === done.id),
      digital_total: null, delivery_area_id: dha.id, delivery_area_name: dha.name, delivery_address: done.delivery_address, delivery_charge: '200.00',
    });
    // A Done order offered here is handed over (7.1: already Done skips the Done write), then leaves the list.
    await handed('Cashier', imran, { order_ids: [done.id, ready.id] });
    const after = await candidates();
    expect(after).not.toContain(done.id);
    expect(after).not.toContain(ready.id);
    await h.ok('Cashier', 'POST', `/api/pos/orders/${inKitchen.id}/done`, { confirm_not_ready: true }, 200);
    expect(await candidates('Manager')).toContain(inKitchen.id);
  });

  it('the day-close change list holds at most 50 slips (the rest = confirm.change_slips - change.length), like the hand-overs', async () => {
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day;
    for (let i = 0; i < 51; i += 1) {
      const order = await deliveryOrder('Cashier', gulberg, '150');
      await handed('Cashier', bilal, { order_ids: [order.id], confirm_not_ready: true, change_amount: '1' });
    }
    const refused = await h.call('Manager', 'POST', `/api/pos/days/${day.id}/close`, {});
    const out = refused.json().blockers.riders_out;
    expect(out.confirm.change_slips).toBeGreaterThanOrEqual(51);
    expect(out.change).toHaveLength(50);
    expect(out.handovers).toHaveLength(50);
    expect(out.confirm.handovers).toBeGreaterThan(50);
  }, 120_000);

  it('QA note (POS-3 bug): Cash and Credit always exist — JazzCash added first on a fresh branch, or a branch left with only JazzCash, gets them; the rider receipt defaults to Cash', async () => {
    const methodsOf = async (who: string) => ((await h.ok(who, 'GET', '/api/pos/payment-methods')).json() as Json[]).map(x => [x.kind, x.name]).sort();
    // A fresh branch: the Owner adds JazzCash before any day start -> Cash and Credit are there too (Card only with the very first day start).
    await h.addUser('Fresh', 'OWNER', { branch: 'branch-fresh' });
    const added = await h.call('Fresh', 'POST', '/api/pos/payment-methods', { name: 'JazzCash', kind: 'ONLINE', reference_required: true });
    expect(added.statusCode).toBe(201);
    expect(await methodsOf('Fresh')).toEqual([['CASH', 'Cash'], ['CREDIT', 'Credit (udhaar)'], ['ONLINE', 'JazzCash']]);
    // A branch left in the old state (only JazzCash, written before this fix): the day start adds Cash and Credit, once.
    await h.addUser('Broken', 'OWNER', { branch: 'branch-broken' });
    await h.admin.query(`INSERT INTO pos_payment_method (id, branch_id, name, kind, reference_required, sort_order) VALUES ($1, 'branch-broken', 'JazzCash', 'ONLINE', true, 3)`,
      [randomUUID()]);
    const dept = (await h.ok('Broken', 'POST', '/api/pos/departments', { name: uniq('Grill') })).json().id;
    const category = (await h.ok('Broken', 'POST', '/api/pos/menu/categories', { name: uniq('Cat') })).json().id;
    const item = (await h.ok('Broken', 'POST', '/api/pos/menu/items', {
      kind: 'ITEM', name: uniq('Tikka'), category_id: category, department_id: dept, sizes: [{ name: 'Regular', price: '500' }],
    })).json();
    const counter = (await h.ok('Broken', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id;
    await h.ok('Broken', 'POST', '/api/pos/days/start', {});
    await h.ok('Broken', 'POST', '/api/pos/days/start', {}, 409);
    expect(await methodsOf('Broken')).toEqual([['CASH', 'Cash'], ['CREDIT', 'Credit (udhaar)'], ['ONLINE', 'JazzCash']]);
    await f.openShift('Broken', counter, '0');
    const area = (await h.ok('Broken', 'POST', '/api/pos/delivery-areas', { name: uniq('Area'), delivery_charge: '0', return_minutes: 30 })).json();
    const rider = (await h.ok('Broken', 'POST', '/api/pos/riders', { name: uniq('Rider'), phone: '0300 1110000' })).json().id;
    const version = (await h.admin.query(`SELECT version::text AS v FROM pos_menu_version WHERE branch_id = 'branch-broken'`)).rows[0].v;
    const sara = (await h.ok('Broken', 'POST', '/api/pos/customers', { name: 'Sara', phone: '0300 7654321', credit_allowed: false, credit_limit: '0' })).json().id;
    const order = await f.send('Broken', {
      pos_counter_id: counter, order_type: 'DELIVERY', menu_version: version, expected_total: '500.00',
      lines: [{ kind: 'ITEM', size_id: item.sizes[0].id, quantity: 1, expected_line_total: '500.00' }],
      customer_id: sara, delivery_address: 'House 1, Street 2', delivery_area_id: area.id, expected_delivery_charge: '0.00',
    });
    const slip = (await handed('Broken', rider, { order_ids: [order.id], confirm_not_ready: true })).slip;
    const answer = await received('Broken', rider, { handovers: [{ handover_id: slip.handovers[0].id }], change_slip_ids: [], expected_total: '500.00' });
    expect(answer.receipt.lines).toEqual([expect.objectContaining({ method_kind: 'CASH', method_name: 'Cash', amount: '500.00' })]);
    expect(answer.receipt.cash_total).toBe('500.00');
  });
});

