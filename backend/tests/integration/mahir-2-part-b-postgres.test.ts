import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity Phase 2 Part B on real PostgreSQL: 2.8 "Delivered" (happy path, replay, twice -> 409, after the
 * receipt -> 409, 403, branch isolation, no money changed, audit, live rows, the guard and the grant), the 2.8
 * Dispatcher (times, late, averages, outstanding, customer view), 2.5 Due orders (summary / groups / aging add up,
 * oldest-first split of collections, aging, permissions, branch) and 2.4 Item history (order and content, views).
 * Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir2b');
const f = pos3(h);
let m: Menu;
let methods: Methods;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OTHER_BRANCH = 'branch-other';
const cents = (value: string) => Math.round(Number(value) * 100);
async function posted(who: string, url: string, body: Json, status = 201, k = key()): Promise<Json> {
  const response = await h.call(who, 'POST', url, body, { 'idempotency-key': k });
  if (response.statusCode !== status) throw new Error(`${url}: ${response.statusCode} ${response.body}`);
  return response.json();
}
const delivered = (who: string, handoverId: string, k = key(), body: Json = {}) =>
  h.call(who, 'POST', `/api/pos/rider-handovers/${handoverId}/delivered`, body, { 'idempotency-key': k });
/** Moves a hand-over (and its slip) back in time, as if handed `minutes` earlier (admin, triggers off: test set-up only). */
async function backdate(handoverId: string, minutes: number) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL session_replication_role = replica`);
    await client.query(`UPDATE pos_rider_slip SET handed_at = handed_at - make_interval(mins => $2) WHERE id = (SELECT slip_id FROM pos_rider_handover WHERE id = $1)`,
      [handoverId, minutes]);
    await client.query(`UPDATE pos_rider_handover SET due_at = due_at - make_interval(mins => $2) WHERE id = $1`, [handoverId, minutes]);
    await client.query('COMMIT');
  } finally { client.release(); }
}

let area: { id: string; fields: Record<string, string> };
let imran: string;
let asif: string;
const o = {} as Record<'D1' | 'D2' | 'D3' | 'U' | 'H', Json>;
const ho = {} as Record<'D1' | 'D2' | 'D3', string>;
let c1: Json;
let c2: Json;
let bill1: Json;
let bill2: Json;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoHandover', 'CASHIER', { overrides: [['pos.delivery.handover', 'DENY']] });
  await h.addUser('NoCustomer', 'CASHIER', { overrides: [['customer.view', 'DENY'], ['pos.payment.credit', 'DENY'], ['customer.credit.collect', 'DENY']] });
  await h.addUser('NoRider', 'CASHIER', { overrides: [['pos.rider.view', 'DENY'], ['pos.delivery.handover', 'DENY'], ['pos.rider.receive', 'DENY']] });
  ({ m, methods } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Cashier', m.counter, '0');
  await f.openShift('Manager', m.counter2, '0');
  area = await h.deliveryAreaFixture('100', 45);
  imran = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  asif = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Asif'), phone: '0300 4445556' })).json().id;
  // D1, D2 with Imran (one slip), D3 with Asif: delivery 850 + 100, unpaid.
  for (const name of ['D1', 'D2', 'D3'] as const) o[name] = await f.send('Cashier', { ...f.delivery(f.burger(1), '850.00'), ...area.fields });
  const slip = await posted('Cashier', `/api/pos/riders/${imran}/handovers`, { order_ids: [o.D1.id, o.D2.id], confirm_not_ready: true });
  for (const handover of slip.slip.handovers) ho[handover.order_id === o.D1.id ? 'D1' : 'D2'] = handover.id;
  ho.D3 = (await posted('Cashier', `/api/pos/riders/${asif}/handovers`, { order_ids: [o.D3.id], confirm_not_ready: true })).slip.handovers[0].id;
  // U: an unpaid takeaway (no customer).
  o.U = await f.send('Cashier', f.takeaway(f.burger(1), '850.00'));
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('2.8 Delivered (POST /api/pos/rider-handovers/:id/delivered)', () => {
  it('marks an OUT hand-over delivered once: time and who; no money, status or outstanding changed; audit; live rows; replay', async () => {
    const before = (await h.ok('Manager', 'GET', `/api/pos/riders/${imran}/outstanding`)).json();
    const versions = (await h.admin.query(`SELECT (SELECT live_version FROM pos_order WHERE id = $1)::text AS o, (SELECT live_version FROM pos_rider WHERE id = $2)::text AS r`,
      [o.D1.id, imran])).rows[0];
    const k = key();
    const response = await delivered('Cashier', ho.D1, k);
    expect(response.statusCode).toBe(200);
    const handover = response.json().handover;
    expect(handover).toMatchObject({ id: ho.D1, status: 'OUT', delivered_by_name: 'Cashier Person', amount_due: '950.00', receipt: null });
    expect(handover.delivered_at >= handover.handed_at).toBe(true);
    expect(response.headers['idempotent-replay']).toBeUndefined();
    const after = (await h.ok('Manager', 'GET', `/api/pos/riders/${imran}/outstanding`)).json();
    expect([after.rider.outstanding, after.rider.out_orders]).toEqual([before.rider.outstanding, before.rider.out_orders]);
    expect(after.handovers.find((x: Json) => x.id === ho.D1)).toMatchObject({ delivered_at: handover.delivered_at, delivered_by_name: 'Cashier Person' });
    const audit = (await h.admin.query(`SELECT entity_type, entity_id, after_data FROM pos_money_audit WHERE action = 'DELIVERED'`)).rows;
    expect(audit).toEqual([{ entity_type: 'ORDER', entity_id: o.D1.id, after_data: { handover_id: ho.D1, rider_id: imran, delivered_at: handover.delivered_at } }]);
    const now = (await h.admin.query(`SELECT (SELECT live_version FROM pos_order WHERE id = $1)::text AS o, (SELECT live_version FROM pos_rider WHERE id = $2)::text AS r`,
      [o.D1.id, imran])).rows[0];
    expect(BigInt(now.o) > BigInt(versions.o) && BigInt(now.r) > BigInt(versions.r)).toBe(true);
    expect(await h.count(`SELECT count(*) AS n FROM data_change WHERE entity_id = ANY($1::uuid[]) AND live_version IN ($2::bigint, $3::bigint)`,
      [[o.D1.id, imran], now.o, now.r])).toBe(2);
    // Replay: the same key and body -> the same answer, marked; nothing written twice.
    const replay = await delivered('Cashier', ho.D1, k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().handover.delivered_at]).toEqual([200, 'true', handover.delivered_at]);
    expect(await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE action = 'DELIVERED'`)).toBe(1);
    // The same key for another hand-over or another body -> 409 IDEMPOTENCY_CONFLICT.
    expect((await delivered('Cashier', ho.D2, k)).json().error).toBe('IDEMPOTENCY_CONFLICT');
    expect((await delivered('Cashier', ho.D1, k, { note: 'x' })).statusCode).toBe(400);
  });

  it('a second Delivered (new key, any user) -> 409 HANDOVER_ALREADY_DELIVERED; the time never changes', async () => {
    const first = (await h.admin.query(`SELECT delivered_at::text AS t FROM pos_rider_handover WHERE id = $1`, [ho.D1])).rows[0].t;
    for (const who of ['Cashier', 'Manager']) {
      const again = await delivered(who, ho.D1);
      expect([again.statusCode, again.json().error, again.json().handover.id]).toEqual([409, 'HANDOVER_ALREADY_DELIVERED', ho.D1]);
      expect(again.json().handover.customer_phone).toBeUndefined();
    }
    expect((await h.admin.query(`SELECT delivered_at::text AS t FROM pos_rider_handover WHERE id = $1`, [ho.D1])).rows[0].t).toBe(first);
  });

  it('after the rider receipt (not OUT) -> 409 HANDOVER_NOT_OUT; a delivered hand-over is still received normally', async () => {
    const receipt = await posted('Cashier', `/api/pos/riders/${imran}/receipts`,
      { handovers: [{ handover_id: ho.D1 }, { handover_id: ho.D2 }], change_slip_ids: [], expected_total: '1900' });
    expect(receipt.receipt.orders_total).toBe('1900.00');
    const late = await delivered('Cashier', ho.D2);
    expect([late.statusCode, late.json().error]).toEqual([409, 'HANDOVER_NOT_OUT']);
    const rows = (await h.admin.query(`SELECT id, status, delivered_at IS NOT NULL AS d FROM pos_rider_handover WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [[ho.D1, ho.D2]])).rows;
    expect(rows.map(r => [r.id, r.status, r.d]).sort()).toEqual([[ho.D1, 'SETTLED', true], [ho.D2, 'SETTLED', false]].sort());
  });

  it('403 without pos.delivery.handover; unknown, malformed or another branch\'s hand-over -> 404', async () => {
    const denied = await delivered('NoHandover', ho.D3);
    expect([denied.statusCode, denied.json().error]).toEqual([403, 'FORBIDDEN']);
    await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
    for (const [who, id] of [['OtherOwner', ho.D3], ['Cashier', '00000000-0000-4000-8000-000000000999'], ['Cashier', 'nope']]) {
      const response = await delivered(who!, id!);
      expect([who, response.statusCode, response.json().error]).toEqual([who, 404, 'RIDER_HANDOVER_NOT_FOUND']);
    }
    expect(await h.count(`SELECT count(*) AS n FROM pos_rider_handover WHERE id = $1 AND delivered_at IS NOT NULL`, [ho.D3])).toBe(0);
  });

  it('the database: no grant on delivered_at; the guard refuses a second mark, a change of the time and a mark on a closed hand-over', async () => {
    const runtime = await h.runtime.connect();
    try {
      await expect(runtime.query(`UPDATE pos_rider_handover SET delivered_at = now() WHERE id = $1`, [ho.D3])).rejects.toMatchObject({ code: '42501' });
    } finally { runtime.release(); }
    const user = (await h.admin.query(`SELECT id FROM app_user WHERE username LIKE 'manager.%'`)).rows[0].id;
    const hash = 'a'.repeat(64);
    await expect(h.admin.query(`UPDATE pos_rider_handover SET delivered_by = $2, delivered_request_key = 'kk', delivered_request_hash = $3 WHERE id = $1`,
      [ho.D2, user, hash])).rejects.toThrow(/only while it is out/);
    await expect(h.admin.query(`UPDATE pos_rider_handover SET delivered_at = delivered_at - interval '1 minute' WHERE id = $1`, [ho.D1]))
      .rejects.toThrow(/marked delivered once/);
    await expect(h.admin.query(`UPDATE pos_rider_handover SET delivered_by = $2, delivered_request_key = 'kk', delivered_request_hash = $3, amount_due = 1 WHERE id = $1`,
      [ho.D3, user, hash])).rejects.toThrow(/keeps its rider, order and amount/);
  });
});

describe('2.8 Dispatcher (GET /api/pos/dispatcher)', () => {
  it('riders with their hand-overs: times, late, round trip, trips, averages, the existing outstanding', async () => {
    await backdate(ho.D3, 120); // Asif: out 2 h ago, due 75 min ago -> LATE
    const answer = (await h.ok('Manager', 'GET', '/api/pos/dispatcher')).json();
    expect(answer).toMatchObject({ day_open: true, delivered_count: 1, avg_delivery_minutes: 0, riders_out: 1, riders_back: 1 });
    expect(answer.riders.map((r: Json) => [r.rider.id, r.state])).toEqual([[asif, 'LATE'], [imran, 'BACK']]);
    const [late, back] = answer.riders;
    expect(late).toMatchObject({ trips: 1, avg_round_trip_minutes: null, orders_due: '950.00', outstanding: '950.00' });
    const asifOut = (await h.ok('Manager', 'GET', `/api/pos/riders/${asif}/outstanding`)).json().rider;
    expect([late.orders_due, late.change_out, late.outstanding]).toEqual([asifOut.orders_due, asifOut.change_out, asifOut.outstanding]);
    const d3 = late.orders[0];
    expect(d3).toMatchObject({ handover_id: ho.D3, order_id: o.D3.id, order_number: o.D3.order_number, status: 'OUT', late: true, round_trip_minutes: null,
      delivered_at: null, back_at: null, paid_before: false, amount: '950.00', to_collect: '950.00', credit_amount: '0.00', carried: false,
      customer_name: 'Sara', customer_phone: '0300 7654321', delivery_address: 'House 1, Street 2' });
    expect(d3.late_minutes).toBeGreaterThanOrEqual(74);
    expect(d3.late_minutes).toBeLessThanOrEqual(77);
    expect(new Date(d3.due_at).getTime() - new Date(d3.handed_at).getTime()).toBe(45 * 60_000);
    expect(d3.placed_at).toBe(o.D3.created_at);
    expect(back).toMatchObject({ state: 'BACK', trips: 1, avg_round_trip_minutes: 0, outstanding: '0.00' });
    expect(back.orders.map((x: Json) => [x.order_number, x.status, x.late, x.late_minutes, x.round_trip_minutes, x.to_collect]))
      .toEqual([[o.D1.order_number, 'SETTLED', false, 0, 0, '0.00'], [o.D2.order_number, 'SETTLED', false, 0, 0, '0.00']]);
    const d1 = back.orders[0];
    expect(d1.delivered_by_name).toBe('Cashier Person');
    expect(d1.handed_at <= d1.delivered_at && d1.delivered_at <= d1.back_at).toBe(true);
  });

  it('customer name, phone and address only with customer.view; 403 without pos.rider.view; another branch sees none', async () => {
    const blind = (await h.ok('NoCustomer', 'GET', '/api/pos/dispatcher')).json();
    for (const rider of blind.riders) {
      for (const order of rider.orders) expect([order.customer_name, order.customer_phone, order.delivery_address]).toEqual([null, null, null]);
    }
    expect(blind.riders[0].orders[0].area.id).toBe(area.id);
    const denied = await h.call('NoRider', 'GET', '/api/pos/dispatcher');
    expect([denied.statusCode, denied.json().error]).toEqual([403, 'FORBIDDEN']);
    expect((await h.ok('OtherOwner', 'GET', '/api/pos/dispatcher')).json()).toMatchObject({ business_day_id: null, riders: [] });
    const day = (await h.ok('Manager', 'GET', '/api/pos/dispatcher')).json().business_day_id;
    expect((await h.call('OtherOwner', 'GET', `/api/pos/dispatcher?day_id=${day}`)).json().error).toBe('POS_BUSINESS_DAY_NOT_FOUND');
  });
});

describe('2.5 Due orders', () => {
  beforeAll(async () => {
    // C1 (credit 5000): bill 1 on credit 1000 (40 days ago), bill 2 on credit 500, then 700 collected -> oldest first: 300 + 500 open.
    c1 = await f.customer({ credit_limit: '5000', customer_type: 'BUSINESS' });
    const a = await f.paid('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00', m.counter),
      f.payment('1200.00', [f.cash('200.00'), f.credit('1000.00', c1.id)]));
    bill1 = a.bill;
    bill2 = (await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00'), ITEM(m.pepsi.size, 2, '200.00')], '500.00', m.counter),
      f.payment('500.00', [f.credit('500.00', c1.id)]))).bill;
    await posted('Cashier', `/api/pos/customers/${c1.id}/collections`, { method_id: methods.cash, amount: '700', tendered: '700' });
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(`UPDATE pos_customer_ledger SET created_at = created_at - interval '40 days'
                          WHERE payment_id = (SELECT id FROM pos_payment WHERE bill_id = $1 AND method_kind = 'CREDIT')`, [bill1.id]);
      await client.query('COMMIT');
    } finally { client.release(); }
    // C2: an opening balance of 200.
    c2 = await f.customer({ credit_limit: '1000' });
    await h.ok('Manager', 'POST', `/api/pos/customers/${c2.id}/opening-balance`, { amount: '200', note: 'Register page 3' });
  }, 60_000);

  it('summary: unpaid orders + open credit bills + opening balances; older than 30; the oldest', async () => {
    const summary = (await h.ok('Cashier', 'GET', '/api/pos/due-orders/summary')).json();
    // Unpaid: D3 (950, with Asif) and U (850); credit: C1 300 (40 days) + 500; C2 opening 200.
    expect(summary).toMatchObject({ orders_due: 5, customers_due: 3, amount_due: '2800.00', older_than_30_amount: '300.00', older_than_30_count: 1 });
    expect(summary.oldest).toMatchObject({ kind: 'CREDIT_BILL', days: 40, customer_name: c1.name });
    const customer = (await h.ok('Cashier', 'GET', `/api/pos/customers/${c1.id}`)).json();
    expect(customer.outstanding).toBe('800.00');
  });

  it('groups (customer / order type / customer type) and aging all add up to the summary', async () => {
    const total = cents((await h.ok('Cashier', 'GET', '/api/pos/due-orders/summary')).json().amount_due);
    for (const group of ['customer', 'order_type', 'customer_type']) {
      const answer = (await h.ok('Cashier', 'GET', `/api/pos/due-orders?group=${group}`)).json();
      const sum = answer.rows.reduce((s: number, r: Json) => s + cents(r.amount_due), 0);
      const buckets = answer.rows.reduce((s: number, r: Json) => s + Object.values(r.aging as Record<string, string>).reduce((x, v) => x + cents(v), 0), 0);
      expect([group, sum, buckets, cents(answer.total.amount_due), answer.total.orders]).toEqual([group, total, total, total, 5]);
    }
    const byCustomer = (await h.ok('Cashier', 'GET', '/api/pos/due-orders?group=customer')).json().rows as Json[];
    expect(byCustomer.find(r => r.key === c1.id)).toMatchObject({ label: c1.name, phone: c1.phone, credit_limit: '5000.00', orders: 2, amount_due: '800.00',
      oldest_days: 40, aging: { '0-7': '500.00', '8-30': '0.00', '31-60': '300.00', '60+': '0.00' } });
    expect(byCustomer.find(r => r.key === c2.id)).toMatchObject({ orders: 1, amount_due: '200.00' });
    expect(byCustomer.find(r => r.key === null)).toMatchObject({ label: null, orders: 1, amount_due: '850.00' });
    expect(byCustomer.find(r => r.key === f.deliveryCustomer())).toMatchObject({ orders: 1, amount_due: '950.00' });
    // "Paisay lo": the credit part goes to a collection, an unpaid order to its own payment.
    expect(byCustomer.find(r => r.key === c1.id)).toMatchObject({ credit_due: '800.00', unpaid_orders: [] });
    expect(byCustomer.find(r => r.key === null)).toMatchObject({ credit_due: '0.00',
      unpaid_orders: [{ id: o.U.id, order_number: o.U.order_number, token_no: o.U.token_no, payment_state: 'UNPAID', pending_approval: null, rider_id: null, due: '850.00' }] });
    expect(byCustomer.find(r => r.key === f.deliveryCustomer())).toMatchObject({ credit_due: '0.00',
      unpaid_orders: [{ id: o.D3.id, payment_state: 'WITH_RIDER', rider_id: asif, due: '950.00' }] });
    const byType = (await h.ok('Cashier', 'GET', '/api/pos/due-orders?group=order_type')).json().rows as Json[];
    expect(Object.fromEntries(byType.map(r => [r.key ?? 'none', r.amount_due]))).toEqual({ TAKEAWAY: '1650.00', DELIVERY: '950.00', none: '200.00' });
    const byCustomerType = (await h.ok('Cashier', 'GET', '/api/pos/due-orders?group=customer_type')).json().rows as Json[];
    expect(Object.fromEntries(byCustomerType.map(r => [r.key ?? 'none', r.amount_due]))).toEqual({ BUSINESS: '800.00', INDIVIDUAL: '1150.00', none: '850.00' });
    const aging = (await h.ok('Cashier', 'GET', '/api/pos/due-orders/aging')).json();
    expect(aging.buckets.map((b: Json) => [b.key, b.amount, b.count])).toEqual([['0-7', '2500.00', 4], ['8-30', '0.00', 0], ['31-60', '300.00', 1], ['60+', '0.00', 0]]);
    expect(aging.total).toBe('2800.00');
  });

  it('a credit refund (REVERSAL) lowers its own bill first; the customer total stays his outstanding', async () => {
    const part = (await h.admin.query(`SELECT id FROM pos_payment WHERE bill_id = $1 AND method_kind = 'CREDIT'`, [bill2.id])).rows[0].id;
    await posted('Manager', `/api/pos/bills/${bill2.id}/refunds`, { parts: [{ payment_id: part, amount: '100' }], reason: 'Returned', expected_refundable: '500' });
    expect((await h.ok('Cashier', 'GET', `/api/pos/customers/${c1.id}`)).json().outstanding).toBe('700.00');
    const row = ((await h.ok('Cashier', 'GET', '/api/pos/due-orders?group=customer')).json().rows as Json[]).find(r => r.key === c1.id);
    expect(row).toMatchObject({ orders: 2, amount_due: '700.00', aging: { '0-7': '400.00', '31-60': '300.00' } });
    expect((await h.ok('Cashier', 'GET', '/api/pos/due-orders/summary')).json()).toMatchObject({ amount_due: '2700.00', older_than_30_amount: '300.00' });
  });

  it('403 without customer.view; another branch sees only its own (none)', async () => {
    for (const url of ['/api/pos/due-orders/summary', '/api/pos/due-orders', '/api/pos/due-orders/aging']) {
      const response = await h.call('NoCustomer', 'GET', url);
      expect([url, response.statusCode]).toEqual([url, 403]);
    }
    expect((await h.ok('OtherOwner', 'GET', '/api/pos/due-orders/summary')).json()).toMatchObject({ orders_due: 0, amount_due: '0.00', oldest: null });
  });
});

describe('2.4 Item history (GET /api/pos/orders/:id/history)', () => {
  it('time-ordered events from the existing records, with who, counter and department', async () => {
    o.H = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.pepsi.size, 1, '100.00')], '1300.00'));
    const pepsi = o.H.lines.find((l: Json) => l.menu_item_size_id === m.pepsi.size);
    await posted('Manager', `/api/pos/orders/${o.H.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: pepsi.id, quantity: 1 }], reason: 'Changed mind',
      expected_amount: '100' });
    await posted('Manager', `/api/pos/orders/${o.H.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '200', reason: 'Regular guest', expected_amount: '200' });
    const pizzaTicket = o.H.tickets.find((t: Json) => t.department_id === m.pizzaDept);
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${pizzaTicket.id}/ready`, {}, 200);
    const paid = await posted('Cashier', `/api/pos/orders/${o.H.id}/payments`, f.payment('1000.00', [f.cash('1000.00')]));
    await h.ok('Cashier', 'POST', `/api/pos/bills/${paid.bill.id}/reprint`, {}, 200);
    const events = (await h.ok('Cashier', 'GET', `/api/pos/orders/${o.H.id}/history`)).json();
    expect(events).toMatchObject({ order_id: o.H.id, order_number: o.H.order_number });
    expect(events.events.map((e: Json) => e.kind)).toEqual(['ORDER_CREATED', 'CANCELLED', 'DISCOUNT_APPLIED', 'TICKET_READY', 'PAID']);
    const times = events.events.map((e: Json) => e.at as string);
    expect([...times].sort()).toEqual(times);
    const [created, cancelled, discount, ready, pay] = events.events;
    expect(created).toMatchObject({ by_name: 'Cashier Person', details: { batch_no: 1 } });
    expect(created.counter_name).toEqual(expect.any(String));
    expect(created.details.lines.map((l: Json) => [l.quantity, l.line_total])).toEqual([[1, '1200.00'], [1, '100.00']]);
    expect(cancelled).toMatchObject({ by_name: 'Manager Person', details: { scope: 'LINES', reason: 'Changed mind', amount: '100.00',
      lines: [{ quantity: 1, amount: '100.00', stage: 'BEFORE_READY', spare_state: 'NONE' }] } });
    expect(discount).toMatchObject({ by_name: 'Manager Person', details: { discount_kind: 'AMOUNT', amount: '200.00', reason: 'Regular guest', line: null } });
    expect(ready).toMatchObject({ kind: 'TICKET_READY', by_name: 'PizzaScreen Person', details: { ticket_id: pizzaTicket.id } });
    expect(ready.department_name).toEqual(expect.any(String));
    expect(pay).toMatchObject({ by_name: 'Cashier Person', details: { bill_number: paid.bill.bill_number, total: '1000.00', by_rider_receipt: false,
      reprint_count: 1, parts: [{ method_kind: 'CASH', amount: '1000.00' }] } });
  });

  it('a delivery order: hand-over, Delivered, receipt; rider details only with pos.rider.view; 404 for another branch', async () => {
    const full = (await h.ok('Manager', 'GET', `/api/pos/orders/${o.D1.id}/history`)).json().events as Json[];
    // One hand-over transaction writes the slip (rider out), then the forced Ready and Done; the receipt writes the bill, then settles.
    expect(full.map(e => e.kind)).toEqual(['ORDER_CREATED', 'RIDER_HANDOVER', 'TICKET_READY', 'ORDER_DONE', 'RIDER_DELIVERED', 'PAID', 'RIDER_RECEIVED']);
    expect(full.find(e => e.kind === 'TICKET_READY')).toMatchObject({ by_name: 'Cashier Person' });
    expect(full.find(e => e.kind === 'RIDER_RECEIVED')).toMatchObject({ by_name: 'Cashier Person', details: { receipt_number: 1, amount: '950.00' } });
    expect(full.find(e => e.kind === 'RIDER_HANDOVER')).toMatchObject({ by_name: 'Cashier Person', details: { slip_number: 1, paid_before: false,
      amount_due: '950.00' } });
    expect(full.find(e => e.kind === 'RIDER_HANDOVER')!.details.rider_name).toMatch(/^Imran/);
    expect(full.find(e => e.kind === 'RIDER_DELIVERED')).toMatchObject({ by_name: 'Cashier Person' });
    expect(full.find(e => e.kind === 'PAID')!.details.by_rider_receipt).toBe(true);
    const blind = (await h.ok('NoRider', 'GET', `/api/pos/orders/${o.D1.id}/history`)).json().events as Json[];
    expect(blind.map(e => e.kind)).toEqual(full.map(e => e.kind));
    for (const event of blind.filter(e => e.kind.startsWith('RIDER_'))) expect([event.kind, event.details.rider_name]).toEqual([event.kind, undefined]);
    const other = await h.call('OtherOwner', 'GET', `/api/pos/orders/${o.D1.id}/history`);
    expect([other.statusCode, other.json().error]).toEqual([404, 'POS_ORDER_NOT_FOUND']);
  });
});
