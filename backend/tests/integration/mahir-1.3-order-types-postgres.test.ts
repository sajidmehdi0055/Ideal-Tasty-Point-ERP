import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 1.3 on real PostgreSQL (docs/engineering/mahir-1.3-order-types-contract.md 3, 6, 7, 10): Market
 * Delivery through the existing credit path (within the limit, over it with approve / reject, hand-over), Car Service
 * and its switch, the reference on every read, the day report, the database guards and grants, and the Down.
 * Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir13');
const LAST_13 = '202612240010_pos_order_types_reference';
const f = pos3(h);
let m: Menu;
let methods: Methods;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let area: { delivery_area_id: string; expected_delivery_charge: string };
let rider: string;
let phoneSeq = 7_000_000;
const nextPhone = () => { phoneSeq += 1; return `0311${String(phoneSeq).padStart(7, '0')}`; };
async function customer(extra: Json = {}): Promise<Json> {
  return (await h.ok('Manager', 'POST', '/api/pos/customers', { name: uniq('Shop'), phone: nextPhone(), credit_allowed: true, credit_limit: '5000', ...extra })).json();
}
/** One burger (850) + the area's 50 = 900. */
const marketOrder = (customerId: string | undefined, extra: Json = {}) => ({
  pos_counter_id: m.counter, order_type: 'MARKET_DELIVERY', menu_version: '1', expected_total: '850.00', lines: f.burger(1),
  delivery_address: 'Shop 4, Main Market', ...area, ...(customerId ? { customer_id: customerId } : {}), ...extra,
});
const creditPlan = (customerId: string, extra: Json = {}) => f.payment('900.00', [f.credit('900.00', customerId)], extra);
const handover = (orderIds: string[], k = key()) => h.call('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: orderIds, confirm_not_ready: true },
  { 'idempotency-key': k });
const decide = (id: string, decision: 'APPROVE' | 'REJECT') => h.call('Manager', 'POST', `/api/pos/credit-requests/${id}/decision`, { decision });
const candidates = async () => ((await h.ok('Cashier', 'GET', '/api/pos/orders/handover-candidates')).json() as Json[]).map(o => o.id);
const readyAll = async (order: Json) => {
  for (const ticket of order.tickets) await h.ok('Owner', 'POST', `/api/kds/tickets/${ticket.id}/ready`, {}, 200);
};
const getOrder = async (id: string) => (await h.ok('Owner', 'GET', `/api/pos/orders/${id}`)).json();
const createOrder = (who: string, body: Json) => h.call(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': key() });
const takeaway = (extra: Json = {}) => f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', m.counter, extra);
const settingAudits = async () => (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit WHERE entity_type = 'SETTING' AND branch_id = $1
  ORDER BY occurred_at, id`, [BRANCH])).rows;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m, methods } = await f.setUpMenu());
  area = (await h.deliveryAreaFixture('50')).fields as typeof area;
  rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  await f.openShift('Cashier', m.counter, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('Car Service switch and orders (D-7, D-8; contract 6.1, 6.3)', () => {
  it('off by default: start says so and a Car Service order is 409 ORDER_TYPE_OFF (nothing written)', async () => {
    expect((await h.ok('Cashier', 'GET', '/api/pos/start')).json().car_service_enabled).toBe(false);
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    const off = await createOrder('Cashier', takeaway({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234' }));
    expect([off.statusCode, off.json().error, off.json().order_type]).toEqual([409, 'ORDER_TYPE_OFF', 'CAR_SERVICE']);
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
  });

  it('PATCH /api/pos/settings: Manager switches it on (audited, changed key only), same value writes nothing; Cashier 403', async () => {
    const before = (await settingAudits()).length;
    expect((await h.call('Cashier', 'PATCH', '/api/pos/settings', { car_service_enabled: true })).statusCode).toBe(403);
    expect((await h.ok('Manager', 'PATCH', '/api/pos/settings', { car_service_enabled: true })).json()).toEqual({ late_after_minutes: 15, car_service_enabled: true, delivery_limit_minutes: null });
    const audits = await settingAudits();
    expect(audits.slice(before)).toEqual([{ before_data: { car_service_enabled: false }, after_data: { car_service_enabled: true } }]);
    expect((await h.ok('Manager', 'PATCH', '/api/pos/settings', { car_service_enabled: true })).json()).toEqual({ late_after_minutes: 15, car_service_enabled: true, delivery_limit_minutes: null });
    expect((await h.ok('Manager', 'PATCH', '/api/pos/settings', { late_after_minutes: 15 })).json().late_after_minutes).toBe(15);
    expect(await settingAudits()).toHaveLength(before + 1);
    expect((await h.ok('Cashier', 'GET', '/api/pos/start')).json().car_service_enabled).toBe(true);
  });

  it('on: 201 with the day\'s token and the car number; without the number 400; never a table, address or area', async () => {
    const response = await createOrder('Cashier', takeaway({ order_type: 'CAR_SERVICE', order_reference: ' LEA-1234 ' }));
    expect(response.statusCode).toBe(201);
    const order = response.json();
    expect(order).toMatchObject({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1234', table_name: null, delivery_address: null, delivery_area: null });
    expect(order.token_no).toBeGreaterThan(0);
    const missing = await createOrder('Cashier', takeaway({ order_type: 'CAR_SERVICE' }));
    expect([missing.statusCode, missing.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(JSON.stringify(missing.json())).toContain('Car Service needs the car number');
    // Pay first, like a takeaway (cash).
    const paid = await f.paid('Cashier', takeaway({ order_type: 'CAR_SERVICE', order_reference: 'KHI-77' }), f.payment('300.00', [f.cash('300.00')]));
    expect(paid.order).toMatchObject({ payment_state: 'PAID', order_reference: 'KHI-77' });
    expect(paid.receipt).toMatchObject({ order_type: 'CAR_SERVICE', order_reference: 'KHI-77', customer_phone: null, delivery_address: null });
  });
});

describe('the reference on every type and every read (D-9; contract 6.4)', () => {
  it('Takeaway, Dine-in, Delivery: returned on the order, board row, live row, KDS card, receipt, customer history; audited', async () => {
    const shop = await customer();
    const take = (await createOrder('Cashier', takeaway({ order_reference: 'Token 7', customer_id: shop.id }))).json();
    const dine = (await createOrder('Cashier', f.dineIn([ITEM(m.mango.size, 1, '300.00')], '300.00'))).json();
    const dineRef = (await createOrder('Cashier', { ...f.dineIn([ITEM(m.mango.size, 1, '300.00')], '300.00'), order_reference: 'Guest Ali' })).json();
    const del = (await createOrder('Cashier', { ...f.delivery(f.burger(1), '850.00'), ...area, order_reference: 'Gate 2' })).json();
    expect([take.order_reference, dine.order_reference, dineRef.order_reference, del.order_reference]).toEqual(['Token 7', null, 'Guest Ali', 'Gate 2']);
    expect(take.customer_id).toBe(shop.id);
    expect(del.customer_id).toBe(f.deliveryCustomer());
    expect((await getOrder(take.id)).order_reference).toBe('Token 7');
    const board = (await h.ok('Cashier', 'GET', '/api/pos/orders?state=IN_KITCHEN&limit=200')).json() as Json[];
    expect(board.find(o => o.id === del.id)).toMatchObject({ order_reference: 'Gate 2', customer_id: f.deliveryCustomer() });
    const live = (await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'POS_ORDER' AND entity_key = $1`, [take.id])).rows[0].fields;
    expect(live).toMatchObject({ order_reference: 'Token 7', customer_id: shop.id });
    const kds = (await h.ok('Owner', 'GET', '/api/kds/board')).json();
    expect(kds.open.find((c: Json) => c.order_id === del.id)).toMatchObject({ order_reference: 'Gate 2', order_type: 'DELIVERY' });
    const card = (await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'KDS_TICKET' AND entity_key = $1`, [take.tickets[0].id])).rows[0].fields;
    expect(card.order_reference).toBe('Token 7');
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${del.id}/bill`)).json().receipt).toMatchObject({ order_reference: 'Gate 2', kind: 'UNPAID_BILL' });
    const history = (await h.ok('Cashier', 'GET', `/api/pos/customers/${shop.id}/history`)).json();
    expect(history.last_orders[0]).toMatchObject({ order_id: take.id, order_reference: 'Token 7' });
    const audit = (await h.admin.query(`SELECT after_data FROM pos_order_audit WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = 'CREATE'`, [take.id])).rows[0];
    expect(audit.after_data.order_reference).toBe('Token 7');
    const plain = (await h.admin.query(`SELECT after_data FROM pos_order_audit WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = 'CREATE'`, [dine.id])).rows[0];
    expect(plain.after_data).not.toHaveProperty('order_reference');
  });
});

describe('Market Delivery through the existing credit path (PKQ-104; contract 6.1, 6.2, 7)', () => {
  it('plain send 201 unpaid (1.7 Q-2); no customer 422; customer without credit 409 CREDIT_NOT_ALLOWED; cash / card / other customer 422', async () => {
    const shop = await customer();
    // Mahir 1.7 (contract 13 Q-2, PKQ-113) replaced D-6: the plain send of a Market Delivery order is accepted, unpaid.
    // It is received on credit at once, so the 1.3 Down check at the end of this file still meets only 1.3's own refusal.
    const plain = await createOrder('Cashier', marketOrder(shop.id));
    expect([plain.statusCode, plain.json().payment_state]).toEqual([201, 'UNPAID']);
    expect((await f.payLater('Cashier', plain.json().id, creditPlan(shop.id))).statusCode).toBe(201);
    const noCustomer = await f.payAndSend('Cashier', marketOrder(undefined, { customer_name: 'Shop', customer_phone: '0300 1234567' }), f.payment('900.00', [f.cash('900.00')]));
    expect([noCustomer.statusCode, noCustomer.json().error]).toEqual([422, 'CUSTOMER_REQUIRED']);
    const noCredit = await f.payAndSend('Cashier', marketOrder(f.deliveryCustomer()), creditPlan(f.deliveryCustomer()));
    expect([noCredit.statusCode, noCredit.json().error, noCredit.json().customer?.id]).toEqual([409, 'CREDIT_NOT_ALLOWED', f.deliveryCustomer()]);
    const other = await customer();
    for (const pay of [f.payment('900.00', [f.cash('900.00')]), f.payment('900.00', [f.card('900.00', 'R1')]),
      f.payment('900.00', [f.credit('400.00', shop.id), f.cash('500.00')]), creditPlan(other.id)]) {
      const response = await f.payAndSend('Cashier', marketOrder(shop.id), pay);
      expect([response.statusCode, response.json().error]).toEqual([422, 'MARKET_DELIVERY_CREDIT_ONLY']);
    }
    // Only the plain send above made an order (1.7 Q-2); none of the refusals did.
    expect(await h.count(`SELECT count(*) AS n FROM pos_order WHERE order_type = 'MARKET_DELIVERY'`)).toBe(1);
  });

  it('within the limit: paid by one CREDIT part with the ledger CHARGE; receipt with phone, address, charge; rider owes nothing', async () => {
    const shop = await customer();
    const answer = await f.paid('Cashier', marketOrder(shop.id, { order_reference: 'PO 55' }), creditPlan(shop.id));
    expect(answer.order).toMatchObject({ order_type: 'MARKET_DELIVERY', payment_state: 'PAID', customer_id: shop.id, order_reference: 'PO 55', delivery_charge: '50.00' });
    expect(answer.order.token_no).toBeGreaterThan(0);
    expect(answer.bill.payments).toEqual([expect.objectContaining({ method_kind: 'CREDIT', amount: '900.00', customer: expect.objectContaining({ id: shop.id }) })]);
    expect(answer.receipt).toMatchObject({ total: '900.00', delivery_charge: '50.00', customer_phone: shop.phone, delivery_address: 'Shop 4, Main Market',
      order_reference: 'PO 55', credit: expect.objectContaining({ outstanding_after: '900.00' }) });
    const ledger = (await h.admin.query(`SELECT kind, amount::text AS amount FROM pos_customer_ledger WHERE customer_id = $1`, [shop.id])).rows;
    expect(ledger).toEqual([{ kind: 'CHARGE', amount: '900.00' }]);
    await readyAll(answer.order);
    expect(await candidates()).toContain(answer.order.id);
    const handed = await handover([answer.order.id]);
    expect(handed.statusCode).toBe(201);
    expect(handed.json().slip.handovers[0]).toMatchObject({ order_id: answer.order.id, paid_before: true, amount_due: '0.00' });
  });

  it('over the limit: 409, then REQUEST_APPROVAL -> pending, kitchen has it, hand-over and charge change refused; approve -> paid -> hand-over', async () => {
    const shop = await customer({ credit_limit: '500' });
    const refused = await f.payAndSend('Cashier', marketOrder(shop.id), creditPlan(shop.id));
    expect([refused.statusCode, refused.json().error, refused.json().can_request_approval]).toEqual([409, 'CREDIT_LIMIT_EXCEEDED', true]);
    const pending = await f.paid('Cashier', marketOrder(shop.id), creditPlan(shop.id, { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(pending.order.payment_state).toBe('APPROVAL_PENDING');
    expect(pending.credit_request).toMatchObject({ status: 'PENDING', credit_amount: '900.00' });
    expect(await h.count('SELECT count(*) AS n FROM kds_ticket WHERE order_id = $1', [pending.order.id])).toBeGreaterThan(0);
    await readyAll(pending.order);
    expect(await candidates()).not.toContain(pending.order.id);
    const waiting = await handover([pending.order.id]);
    expect([waiting.statusCode, waiting.json().error]).toEqual([409, 'CREDIT_APPROVAL_PENDING']);
    const charge = await h.call('Cashier', 'PUT', `/api/pos/orders/${pending.order.id}/delivery-charge`, { delivery_charge: '0', expected_delivery_charge: '50.00', reason: 'Regular shop' });
    expect(charge.statusCode).toBe(409);
    expect((await decide(pending.credit_request.id, 'APPROVE')).statusCode).toBe(200);
    expect((await getOrder(pending.order.id)).payment_state).toBe('PAID');
    expect(await candidates()).toContain(pending.order.id);
    const handed = await handover([pending.order.id]);
    expect(handed.statusCode).toBe(201);
    expect(handed.json().slip.handovers[0]).toMatchObject({ paid_before: true, amount_due: '0.00' });
    const out = (await h.ok('Owner', 'GET', `/api/pos/riders/${rider}/outstanding`)).json();
    expect(out.rider).toMatchObject({ orders_due: '0.00', outstanding: '0.00' });
  });

  it('rejected (Q-1 default): stays unpaid, no hand-over, cash / card refused; charge change allowed; credit after a raised limit pays', async () => {
    const shop = await customer({ credit_limit: '500' });
    const pending = await f.paid('Cashier', marketOrder(shop.id), creditPlan(shop.id, { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect((await decide(pending.credit_request.id, 'REJECT')).statusCode).toBe(200);
    const order = await getOrder(pending.order.id);
    expect(order.payment_state).toBe('UNPAID');
    await readyAll(pending.order);
    expect(await candidates()).not.toContain(order.id);
    const handed = await handover([order.id]);
    expect([handed.statusCode, handed.json().error, handed.json().order_ids]).toEqual([409, 'MARKET_DELIVERY_NOT_CHARGED', [order.id]]);
    const cash = await f.payLater('Cashier', order.id, f.payment('900.00', [f.cash('900.00')]));
    expect([cash.statusCode, cash.json().error]).toEqual([422, 'MARKET_DELIVERY_CREDIT_ONLY']);
    const card = await f.payLater('Cashier', order.id, f.payment('900.00', [f.card('500.00', 'R'), f.credit('400.00', shop.id)]));
    expect([card.statusCode, card.json().error]).toEqual([422, 'MARKET_DELIVERY_CREDIT_ONLY']);
    // The delivery charge is lowered the existing way (unpaid, nothing pending).
    const charge = await h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, { delivery_charge: '0', expected_delivery_charge: '50.00', reason: 'Regular shop' });
    expect(charge.statusCode).toBe(200);
    expect((await h.call('Cashier', 'GET', '/api/pos/orders/handover-candidates')).statusCode).toBe(200);
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${shop.id}`, { credit_limit: '2000' });
    const paid = await f.payLater('Cashier', order.id, f.payment('850.00', [f.credit('850.00', shop.id)]));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().order).toMatchObject({ payment_state: 'PAID', customer_id: shop.id });
    expect((await handover([order.id])).statusCode).toBe(201);
  });
});

describe('day report by order type (D-11)', () => {
  it('lists Market Delivery and Car Service as their own lines, in JSON and CSV', async () => {
    const report = (await h.ok('Manager', 'GET', '/api/pos/reports/day')).json();
    const types = (report.sales.by_order_type as Json[]).map(x => x.order_type);
    expect(types).toEqual(expect.arrayContaining(['MARKET_DELIVERY', 'CAR_SERVICE', 'TAKEAWAY', 'DELIVERY', 'DINE_IN']));
    const market = (report.sales.by_order_type as Json[]).find(x => x.order_type === 'MARKET_DELIVERY')!;
    expect(Number(market.orders)).toBeGreaterThanOrEqual(3);
    expect(market.sales_total).not.toBe('0.00');
    const csv = (await h.ok('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${report.day.id}&section=sales`)).body;
    expect(csv).toContain('ORDER_TYPE,MARKET_DELIVERY,MARKET_DELIVERY');
    expect(csv).toContain('ORDER_TYPE,CAR_SERVICE,CAR_SERVICE');
  });
});

describe('database guards and grants (contract 3)', () => {
  let tokenSeq = 90_000;
  const day = async () => (await h.admin.query(`SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN'`, [BRANCH])).rows[0].id as string;
  /** One transaction as the schema owner, always rolled back; the error text (constraint name first) or null. */
  async function attempt(work: (client: PoolClient) => Promise<unknown>): Promise<string | null> {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      return null;
    } catch (error) {
      const e = error as { constraint?: string; message: string };
      return `${e.constraint ?? ''} ${e.message}`;
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  async function insertOrder(client: PoolClient, fields: Json): Promise<string> {
    tokenSeq += 1;
    const row: Json = {
      id: randomUUID(), branch_id: BRANCH, order_number: 9_000_000 + tokenSeq, business_day_id: await day(), token_no: tokenSeq, order_type: 'TAKEAWAY',
      pos_counter_id: m.counter, taken_by: h.users.Owner!.id, items_total: '0', ...fields,
    };
    const columns = Object.keys(row);
    await client.query(`INSERT INTO pos_order (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, columns.map(c => row[c]));
    return row.id as string;
  }
  const insert = (fields: Json, after?: (client: PoolClient, id: string) => Promise<unknown>) =>
    attempt(async client => { const id = await insertOrder(client, fields); if (after) await after(client, id); });
  let shop: Json;
  let plainCustomer: Json;
  const md = () => ({ order_type: 'MARKET_DELIVERY', customer_id: shop.id, customer_name: shop.name, customer_phone: shop.phone, delivery_address: 'Shop 1',
    delivery_area_id: area.delivery_area_id, area_delivery_charge: '50.00' });

  beforeAll(async () => {
    shop = await customer();
    plainCustomer = (await h.ok('Owner', 'GET', `/api/pos/customers/${f.deliveryCustomer()}`)).json();
  });

  it('pos_order constraints: type list, type fields, token, delivery fields, the reference text and Car Service reference', async () => {
    const car = { order_type: 'CAR_SERVICE', order_reference: 'LEA-1' };
    expect(await insert(car)).toBeNull();
    expect(await insert({ order_type: 'THIRD_PARTY' })).toMatch(/^pos_order_order_type_check/);
    expect(await insert({ ...car, delivery_address: 'House 1' })).toMatch(/^pos_order_type_fields/);
    expect(await insert({ ...car, pos_table_id: m.table })).toMatch(/^pos_order_type_fields/);
    expect(await insert({ ...car, delivery_area_id: area.delivery_area_id, area_delivery_charge: '50.00' })).toMatch(/^pos_order_delivery_fields/);
    expect(await insert({ ...car, order_reference: null })).toMatch(/^pos_order_car_service_reference/);
    expect(await insert({ ...car, token_no: null })).toMatch(/^pos_order_token_by_type/);
    expect(await insert({ ...md(), token_no: null })).toMatch(/^pos_order_token_by_type/);
    expect(await insert({ ...md(), delivery_address: null })).toMatch(/^pos_order_type_fields/);
    expect(await insert({ ...md(), delivery_area_id: null, area_delivery_charge: '0' })).toMatch(/names an active delivery area/);
    expect(await insert({ ...md(), customer_id: null })).toMatch(/names its customer/);
    expect(await insert({ ...md(), customer_id: plainCustomer.id, customer_name: plainCustomer.name, customer_phone: plainCustomer.phone }))
      .toMatch(/customer allowed credit \(PKQ-104\)/);
    for (const bad of ['x'.repeat(31), ' LEA', 'LEA ', 'LEA\n1', 'A\tB', '']) {
      expect({ bad, error: await insert({ order_reference: bad }) }).toEqual({ bad, error: expect.stringMatching(/^pos_order_reference_text/) });
    }
    expect(await insert({ order_reference: 'ر'.repeat(30) })).toBeNull();
  });

  it('Car Service only when switched on; the reference never changes; the runtime role cannot update it but can switch Car Service', async () => {
    await h.admin.query('UPDATE pos_setting SET car_service_enabled = false WHERE branch_id = $1', [BRANCH]);
    expect(await insert({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1' })).toMatch(/Car Service is switched off for this branch/);
    await h.runtime.query('UPDATE pos_setting SET car_service_enabled = true WHERE branch_id = $1', [BRANCH]);
    expect(await insert({ order_type: 'CAR_SERVICE', order_reference: 'LEA-1' })).toBeNull();
    const id = (await h.admin.query(`SELECT id FROM pos_order WHERE order_reference IS NOT NULL ORDER BY created_at LIMIT 1`)).rows[0].id;
    expect(await attempt(c => c.query(`UPDATE pos_order SET order_reference = 'CHANGED' WHERE id = $1`, [id]))).toMatch(/keeps the reference it was sent with/);
    expect(await attempt(c => c.query('UPDATE pos_order SET order_reference = NULL WHERE id = $1', [id]))).toMatch(/keeps the reference/);
    await expect(h.runtime.query(`UPDATE pos_order SET order_reference = 'CHANGED' WHERE id = $1`, [id])).rejects.toThrow(/permission denied/);
    expect((await h.runtime.query('SELECT pos_order_delivery_like($1) AS a, pos_order_delivery_like($2) AS b, pos_order_delivery_like(NULL) AS c',
      ['MARKET_DELIVERY', 'CAR_SERVICE'])).rows[0]).toEqual({ a: true, b: false, c: false });
  });

  // Mahir 1.7 (contract 13 Q-2, PKQ-113) replaced D-6: 202612300020 dropped the deferred check, so an unpaid Market
  // Delivery order commits; the other 1.3 guards (customer, credit-allowed, bill, hand-over) stay and are tested here.
  it('a Market Delivery order commits without its bill (the deferred check of D-6 is gone, 1.7 Q-2)', async () => {
    // The order's other deferred checks (lines, bill) are not this one's subject: the insert passes every immediate guard
    // and the deferred check it used to meet no longer exists.
    expect(await insert(md())).toBeNull();
    expect(await insert(md(), c => c.query('SET CONSTRAINTS pos_order_market_delivery_sent IMMEDIATE')))
      .toMatch(/constraint "pos_order_market_delivery_sent" does not exist/);
  });

  it('a Market Delivery bill and credit request: one CREDIT part for the order\'s customer only (the earlier guards set aside)', async () => {
    const paid = await f.paid('Cashier', marketOrder(shop.id), creditPlan(shop.id));
    const bill = paid.bill;
    const payment = (kind: string, method: string, customerId: string | null, extra: Json = {}) => attempt(async c => {
      await c.query('ALTER TABLE pos_payment DISABLE TRIGGER pos_payment_guard');
      await c.query(`INSERT INTO pos_payment (id, branch_id, bill_id, part_no, shift_id, method_id, method_kind, method_name, amount, tendered, change_due,
          reference, customer_id, received_by) VALUES ($1, $2, $3, 9, $4, $5, $6, 'X', 1, $7, $8, $9, $10, $11)`,
      [randomUUID(), BRANCH, bill.id, bill.shift_id, method, kind, extra.tendered ?? null, extra.change ?? null, extra.reference ?? null, customerId, bill.paid_by]);
    });
    const refused = /Market Delivery bill goes to its customer's credit only/;
    expect(await payment('CASH', methods.cash, null, { tendered: 1, change: 0 })).toMatch(refused);
    expect(await payment('CARD', methods.card, null, { reference: 'R' })).toMatch(refused);
    expect(await payment('ONLINE', methods.card, null)).toMatch(refused);
    const other = await customer();
    expect(await payment('CREDIT', methods.credit, other.id)).toMatch(refused);
    // Its own customer passes this guard (and then meets the existing one-CREDIT-part-per-bill rule).
    const passes = (error: string | null) => error === null || !refused.test(error);
    expect(passes(await payment('CREDIT', methods.credit, shop.id))).toBe(true);

    const shift = (await f.currentShift('Cashier')).id;
    const request = (customerId: string, parts: Json[]) => attempt(async c => {
      await c.query('ALTER TABLE pos_credit_request DISABLE TRIGGER pos_credit_request_guard');
      await c.query(`INSERT INTO pos_credit_request (id, branch_id, request_number, order_id, customer_id, shift_id, requested_by, bill_total, credit_amount,
          outstanding_before, credit_limit, parts) VALUES ($1, $2, 999999, $3, $4, $5, $6, 900, 900, 5000, 0, $7::jsonb)`,
      [randomUUID(), BRANCH, paid.order.id, customerId, shift, h.users.Cashier!.id, JSON.stringify(parts)]);
    });
    const creditPart = (customerId: string, amount = '900.00') => ({ method_kind: 'CREDIT', amount, customer_id: customerId });
    expect(await request(shop.id, [creditPart(shop.id, '500.00'), { method_kind: 'CASH', amount: '400.00' }])).toMatch(refused);
    expect(await request(other.id, [creditPart(other.id)])).toMatch(refused);
    expect(passes(await request(shop.id, [creditPart(shop.id)]))).toBe(true);
  });

  it('the hand-over guard refuses an unpaid Market Delivery (body as replaced), and the grants are as the contract says', async () => {
    const body = (await h.admin.query(`SELECT pg_get_functiondef('pos_guard_rider_handover'::regproc) AS d`)).rows[0].d as string;
    expect(body).toContain(`IF o.order_type = 'MARKET_DELIVERY' AND o.paid_at IS NULL THEN`);
    expect(body).toContain('IF NOT pos_order_delivery_like(o.order_type) THEN');
    const grants = (await h.admin.query(`SELECT table_name, column_name, privilege_type FROM information_schema.column_privileges
      WHERE grantee = $1 AND ((table_name = 'pos_order' AND column_name = 'order_reference') OR (table_name = 'pos_setting' AND column_name = 'car_service_enabled'))
      ORDER BY 1, 2, 3`, [h.role])).rows;
    expect(grants).toEqual([
      { table_name: 'pos_order', column_name: 'order_reference', privilege_type: 'INSERT' },
      { table_name: 'pos_order', column_name: 'order_reference', privilege_type: 'SELECT' },
      { table_name: 'pos_setting', column_name: 'car_service_enabled', privilege_type: 'INSERT' },
      { table_name: 'pos_setting', column_name: 'car_service_enabled', privilege_type: 'SELECT' },
      { table_name: 'pos_setting', column_name: 'car_service_enabled', privilege_type: 'UPDATE' },
    ]);
  });
});

describe('migration 202612240010 Down', () => {
  it('refuses with a Market Delivery / Car Service order, a reference or the switch on; otherwise restores 1.2 exactly and Up again', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir13down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid IN ('pos_order'::regclass, 'pos_setting'::regclass)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
        AND p.proname IN ('pos_guard_order_delivery', 'pos_guard_delivery_charge_change', 'pos_guard_rider_handover', 'pos_guard_order_customer',
          'pos_order_delivery_like', 'pos_guard_order_type_extra', 'pos_guard_market_delivery_credit', 'pos_check_market_delivery_sent')
      UNION ALL SELECT 'T ' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'A ' || table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = $1::text AND table_name IN ('pos_order', 'pos_setting')
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    // main's migration set (every file before this slice), applied first as main's `npm run migrate` would.
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir13-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612240010')) copyFileSync(join('migrations', file), join(mainDir, file));
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      await runAuthoritativeMigrate(connectionString, schema);
      // Later slices (no data of their own) step back first, so the next Down is 1.3's.
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_13);
      const full = await shape();
      expect(full).not.toEqual(before);
      expect(full).toContain('A pos_order.order_reference');
      await admin.query(`INSERT INTO pos_setting (branch_id, car_service_enabled) VALUES ('b1', true)`);
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 1.3 refused/);
      expect(await shape()).toEqual(full);
      await admin.query(`UPDATE pos_setting SET car_service_enabled = false`);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST_13);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 180_000);

  it('refuses while the harness schema holds Market Delivery orders and references', async () => {
    // Later slices (no data of their own here) step back first, so the next Down is 1.3's; applied again after.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST_13);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 1.3 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'order_reference'`, [h.schema])).toBe(1);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
  }, 60_000);
});
