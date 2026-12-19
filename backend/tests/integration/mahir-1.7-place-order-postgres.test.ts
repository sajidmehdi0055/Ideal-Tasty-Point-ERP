import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 1.7 on real PostgreSQL (docs/engineering/mahir-1.7-place-order-contract.md 3, 5, 9 "Server", 13):
 * the route chains the Counter composes. Send & Print = create (POST /api/pos/orders) then the recorded unpaid-bill print
 * (6.15) for every order type it is offered on; Cash & Send = Pay & Send with one CASH part tendered = the bill total.
 * Update 13 Q-2 (PKQ-113): a Market Delivery order is sent unpaid (Quick Order) and received later on its customer's
 * credit only (within the limit / over it with approval), never cash or card; the rider takes it only once charged;
 * migration 202612300020 up / down. Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir17');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const createOrder = (body: Json, k = key()) => h.call('Cashier', 'POST', '/api/pos/orders', body, { 'idempotency-key': k });
const printBill = (orderId: string, who = 'Cashier') => h.call(who, 'POST', `/api/pos/orders/${orderId}/unpaid-bill/print`, {});
const printRows = async (orderId: string) => (await h.admin.query(
  `SELECT printed_total::text AS total, printed_by FROM pos_unpaid_print WHERE order_id = $1 ORDER BY printed_at, id`, [orderId])).rows;
const printAudits = async (orderId: string) => h.count(
  `SELECT count(*) AS n FROM pos_money_audit WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = 'PRINT_UNPAID'`, [orderId]);
const expectedCash = async (who: string) => (await f.currentShift(who)).figures.expected_cash as string;
const counts = async () => ({
  orders: await h.count('SELECT count(*) AS n FROM pos_order'),
  bills: await h.count('SELECT count(*) AS n FROM pos_bill'),
  payments: await h.count('SELECT count(*) AS n FROM pos_payment'),
});

/** Send & Print: the create, then one print; returns the order and the printed receipt. */
async function sendAndPrint(body: Json): Promise<{ order: Json; receipt: Json }> {
  const created = await createOrder(body);
  expect(created.statusCode).toBe(201);
  const order = created.json();
  const printed = await printBill(order.id);
  expect(printed.statusCode).toBe(200);
  return { order, receipt: printed.json().receipt };
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.ok('Manager', 'PATCH', '/api/pos/settings', { car_service_enabled: true });
  await f.openShift('Cashier', m.counter, '1000');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('Send & Print = create then the recorded unpaid-bill print (D-2, D-3, D-5)', () => {
  it('TAKEAWAY: UNPAID_BILL with the token, total and bill remark; one pos_unpaid_print row and one PRINT_UNPAID audit', async () => {
    const { order, receipt } = await sendAndPrint(f.takeaway(mango(), '300.00', m.counter, { bill_remark: 'Office party' }));
    expect(order.token_no).toEqual(expect.any(Number));
    expect(receipt).toMatchObject({ kind: 'UNPAID_BILL', order_type: 'TAKEAWAY', token_no: order.token_no, table_name: null, total: '300.00',
      bill_remark: 'Office party' });
    expect(await printRows(order.id)).toEqual([{ total: '300.00', printed_by: h.users.Cashier!.id }]);
    expect(await printAudits(order.id)).toBe(1);
  });

  it('CAR_SERVICE: UNPAID_BILL with the token, the car number and the total; one row', async () => {
    const { order, receipt } = await sendAndPrint(f.takeaway(mango(), '300.00', m.counter, { order_type: 'CAR_SERVICE', order_reference: 'LEA-1707' }));
    expect(receipt).toMatchObject({ kind: 'UNPAID_BILL', order_type: 'CAR_SERVICE', token_no: order.token_no, order_reference: 'LEA-1707',
      table_name: null, total: '300.00' });
    expect(order.token_no).toEqual(expect.any(Number));
    expect(await printRows(order.id)).toHaveLength(1);
  });

  it('DINE_IN with a table: UNPAID_BILL with the table (no token) and the total; one row', async () => {
    const { order, receipt } = await sendAndPrint(f.dineIn(mango(), '300.00'));
    expect(order.table_name).toEqual(expect.any(String));
    expect(receipt).toMatchObject({ kind: 'UNPAID_BILL', order_type: 'DINE_IN', table_name: order.table_name, token_no: null, total: '300.00' });
    expect(await printRows(order.id)).toHaveLength(1);
  });

  it('DINE_IN without a table: UNPAID_BILL with the day\'s token and no table; one row', async () => {
    const { order, receipt } = await sendAndPrint({ ...f.dineIn(mango(), '300.00'), pos_table_id: undefined, bill_remark: 'Corner seat' });
    expect(order).toMatchObject({ pos_table_id: null, table_name: null, token_no: expect.any(Number) });
    expect(receipt).toMatchObject({ kind: 'UNPAID_BILL', order_type: 'DINE_IN', token_no: order.token_no, table_name: null, total: '300.00',
      bill_remark: 'Corner seat' });
    expect(await printRows(order.id)).toHaveLength(1);
  });

  it('DELIVERY: UNPAID_BILL with the token, address and the total with the area charge; one row', async () => {
    const area = await h.deliveryAreaFixture('150');
    const { order, receipt } = await sendAndPrint({ ...f.delivery(mango(), '300.00'), ...area.fields });
    expect(receipt).toMatchObject({ kind: 'UNPAID_BILL', order_type: 'DELIVERY', token_no: order.token_no, delivery_address: 'House 1, Street 2',
      delivery_charge: '150.00', total: '450.00' });
    expect(await printRows(order.id)).toEqual([{ total: '450.00', printed_by: h.users.Cashier!.id }]);
  });

  it('a second print -> a second row (every print is recorded); a direct discount without printed_bill_ack -> 409 UNPAID_BILL_PRINTED (D-4)', async () => {
    const { order } = await sendAndPrint(f.takeaway(f.burger(), '850.00'));
    expect((await printBill(order.id)).statusCode).toBe(200);
    expect(await printRows(order.id)).toHaveLength(2);
    expect(await printAudits(order.id)).toBe(2);
    const body = { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Complaint', expected_amount: '50' };
    const refused = await h.call('Manager', 'POST', `/api/pos/orders/${order.id}/discounts`, body, { 'idempotency-key': key() });
    expect([refused.statusCode, refused.json().error, refused.json().total]).toEqual([409, 'UNPAID_BILL_PRINTED', '850.00']);
    expect(await h.count('SELECT count(*) AS n FROM pos_discount WHERE order_id = $1', [order.id])).toBe(0);
  });

  it('Market Delivery: Cash & Send is still refused (credit only, 1.3 D-4); no order, nothing printed', async () => {
    // Before 1.7 Q-2 (PKQ-113) this test also expected the plain create to be refused (1.3 D-6); that send is now
    // accepted unpaid and tested in "Market Delivery sent unpaid" below.
    const shop = await f.customer();
    const area = await h.deliveryAreaFixture('0');
    const before = await counts();
    const prints = await h.count('SELECT count(*) AS n FROM pos_unpaid_print');
    const market = { pos_counter_id: m.counter, order_type: 'MARKET_DELIVERY', menu_version: '1', expected_total: '300.00', lines: mango(),
      customer_id: shop.id, delivery_address: 'Shop 4, Main Market', ...area.fields };
    const cash = await f.payAndSend('Cashier', market, f.payment('300.00', [f.cash('300.00')]));
    expect([cash.statusCode, cash.json().error]).toEqual([422, 'MARKET_DELIVERY_CREDIT_ONLY']);
    expect(await counts()).toEqual(before);
    expect(await h.count('SELECT count(*) AS n FROM pos_unpaid_print')).toBe(prints);
  });

  it('an unknown order -> 404 POS_ORDER_NOT_FOUND, no row', async () => {
    const prints = await h.count('SELECT count(*) AS n FROM pos_unpaid_print');
    const response = await printBill('00000000-0000-4000-8000-000000000017');
    expect([response.statusCode, response.json().error]).toEqual([404, 'POS_ORDER_NOT_FOUND']);
    expect(await h.count('SELECT count(*) AS n FROM pos_unpaid_print')).toBe(prints);
  });
});

describe('Cash & Send = Pay & Send with one CASH part tendered = the bill total (D-7, D-9)', () => {
  for (const type of ['TAKEAWAY', 'CAR_SERVICE'] as const) {
    it(`${type}: PAID, change 0, receipt; the shift's expected cash up by the bill total; the paid order's unpaid-bill print -> 409 ORDER_ALREADY_PAID`, async () => {
      const before = Number(await expectedCash('Cashier'));
      const extra = type === 'CAR_SERVICE' ? { order_type: 'CAR_SERVICE', order_reference: 'KHI-17' } : {};
      const response = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00', m.counter, extra), f.payment('850.00', [f.cash('850.00', '850.00')]));
      expect(response.statusCode).toBe(201);
      const body = response.json();
      expect(body.order).toMatchObject({ order_type: type, payment_state: 'PAID' });
      expect(body.bill).toMatchObject({ status: 'PAID', total: '850.00', change_due: '0.00' });
      expect(body.bill.payments).toEqual([expect.objectContaining({ method_kind: 'CASH', amount: '850.00', tendered: '850.00', change_due: '0.00' })]);
      expect(body.receipt).toMatchObject({ kind: 'RECEIPT', total: '850.00', change_due: '0.00', token_no: body.order.token_no });
      expect(Number(await expectedCash('Cashier'))).toBe(before + 850);
      const print = await printBill(body.order.id);
      expect([print.statusCode, print.json().error]).toEqual([409, 'ORDER_ALREADY_PAID']);
      expect(await printRows(body.order.id)).toEqual([]);
    });
  }

  it('replay with the same key -> the same order, one bill, cash counted once', async () => {
    const k = key();
    const order = f.takeaway(f.burger(), '850.00', m.counter, { customer_name: uniq('Ali') });
    const pay = f.payment('850.00', [f.cash('850.00', '850.00')]);
    const first = await f.payAndSend('Cashier', order, pay, k);
    expect(first.statusCode).toBe(201);
    const cashAfterFirst = await expectedCash('Cashier');
    const replay = await f.payAndSend('Cashier', order, pay, k);
    expect([replay.statusCode, replay.headers['idempotent-replay']]).toEqual([201, 'true']);
    expect(replay.json().order.id).toBe(first.json().order.id);
    expect(replay.json().bill).toEqual(first.json().bill);
    expect(await h.count('SELECT count(*) AS n FROM pos_bill WHERE order_id = $1', [first.json().order.id])).toBe(1);
    expect(await expectedCash('Cashier')).toBe(cashAfterFirst);
  });

  it('without an open shift -> 409 NO_OPEN_SHIFT; no order, bill or payment', async () => {
    const before = await counts();
    const response = await f.payAndSend('Cashier2', f.takeaway(f.burger(), '850.00', m.counter2), f.payment('850.00', [f.cash('850.00', '850.00')]));
    expect([response.statusCode, response.json().error]).toEqual([409, 'NO_OPEN_SHIFT']);
    expect(await counts()).toEqual(before);
  });
});

describe('Market Delivery sent unpaid (contract 13 Q-2, PKQ-113; replaces 1.3 D-6)', () => {
  let area: { delivery_area_id: string; expected_delivery_charge: string };
  let rider: string;
  /** One burger (850) + the area's 50 = 900. */
  const marketOrder = (customerId: string | undefined, extra: Json = {}) => ({
    pos_counter_id: m.counter, order_type: 'MARKET_DELIVERY', menu_version: '1', expected_total: '850.00', lines: f.burger(1),
    delivery_address: 'Shop 4, Main Market', ...area, ...(customerId ? { customer_id: customerId } : {}), ...extra,
  });
  const creditPlan = (customerId: string, extra: Json = {}) => f.payment('900.00', [f.credit('900.00', customerId)], extra);
  const handover = (orderIds: string[]) => h.call('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: orderIds, confirm_not_ready: true },
    { 'idempotency-key': key() });
  const candidates = async () => ((await h.ok('Cashier', 'GET', '/api/pos/orders/handover-candidates')).json() as Json[]).map(o => o.id);
  const readyAll = async (order: Json) => {
    for (const ticket of order.tickets) await h.ok('Owner', 'POST', `/api/kds/tickets/${ticket.id}/ready`, {}, 200);
  };
  const getOrder = async (id: string) => (await h.ok('Owner', 'GET', `/api/pos/orders/${id}`)).json();
  const quickOrder = async (customerId: string) => {
    const created = await createOrder(marketOrder(customerId));
    expect(created.statusCode).toBe(201);
    return created.json() as Json;
  };
  const ledger = async (customerId: string) => (await h.admin.query(
    `SELECT kind, amount::text AS amount FROM pos_customer_ledger WHERE customer_id = $1 ORDER BY created_at, id`, [customerId])).rows;

  beforeAll(async () => {
    area = (await h.deliveryAreaFixture('50')).fields as typeof area;
    rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  });

  it('create without payment: 201 UNPAID with token and kitchen ticket; no bill, payment or ledger row; in the unpaid list and the day-close blockers', async () => {
    const shop = await f.customer({ credit_limit: '5000' });
    const order = await quickOrder(shop.id);
    expect(order).toMatchObject({ order_type: 'MARKET_DELIVERY', payment_state: 'UNPAID', customer_id: shop.id, delivery_charge: '50.00' });
    expect(order.token_no).toEqual(expect.any(Number));
    expect(await h.count('SELECT count(*) AS n FROM kds_ticket WHERE order_id = $1', [order.id])).toBeGreaterThan(0);
    expect(await h.count('SELECT count(*) AS n FROM pos_bill WHERE order_id = $1', [order.id])).toBe(0);
    expect(await ledger(shop.id)).toEqual([]);
    // Treated as every other unpaid order (no new rule): listed as unpaid, and it holds the day close as unpaid.
    expect(((await h.ok('Cashier', 'GET', '/api/pos/orders/unpaid')).json() as Json[]).map(o => o.id)).toContain(order.id);
    const dayId = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const close = await h.call('Manager', 'POST', `/api/pos/days/${dayId}/close`, {});
    expect(close.statusCode).toBe(409);
    expect((close.json().blockers.unpaid_orders.orders as Json[]).map(o => o.id)).toContain(order.id);
    // Received on credit like any unpaid bill (the later tests cover each refusal of that path).
    expect((await f.payLater('Cashier', order.id, creditPlan(shop.id))).statusCode).toBe(201);
  });

  it('no customer 422 CUSTOMER_REQUIRED; customer without credit 409 CREDIT_NOT_ALLOWED; nothing written', async () => {
    const before = await counts();
    const noCustomer = await createOrder(marketOrder(undefined, { customer_name: 'Shop', customer_phone: '0300 1234567' }));
    expect([noCustomer.statusCode, noCustomer.json().error]).toEqual([422, 'CUSTOMER_REQUIRED']);
    const noCredit = await createOrder(marketOrder(f.deliveryCustomer()));
    expect([noCredit.statusCode, noCredit.json().error, noCredit.json().customer?.id]).toEqual([409, 'CREDIT_NOT_ALLOWED', f.deliveryCustomer()]);
    expect(await counts()).toEqual(before);
  });

  it('received later: cash / card / other customer 422, rider 409 until charged; one CREDIT part (other cashier) pays, no cash in the drawer', async () => {
    const shop = await f.customer({ credit_limit: '5000' });
    const other = await f.customer();
    const order = await quickOrder(shop.id);
    await readyAll(order);
    expect(await candidates()).not.toContain(order.id);
    const refused = await handover([order.id]);
    expect([refused.statusCode, refused.json().error, refused.json().order_ids]).toEqual([409, 'MARKET_DELIVERY_NOT_CHARGED', [order.id]]);
    await f.openShift('Cashier2', m.counter2, '0');
    for (const pay of [f.payment('900.00', [f.cash('900.00')]), f.payment('900.00', [f.card('900.00', 'R1')]),
      f.payment('900.00', [f.credit('400.00', shop.id), f.cash('500.00')]), creditPlan(other.id)]) {
      const response = await f.payLater('Cashier2', order.id, pay);
      expect([response.statusCode, response.json().error]).toEqual([422, 'MARKET_DELIVERY_CREDIT_ONLY']);
    }
    const cashBefore = await expectedCash('Cashier2');
    const paid = await f.payLater('Cashier2', order.id, creditPlan(shop.id));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().order).toMatchObject({ payment_state: 'PAID', customer_id: shop.id });
    expect(paid.json().bill).toMatchObject({ total: '900.00', paid_by: h.users.Cashier2!.id });
    expect(paid.json().bill.payments).toEqual([expect.objectContaining({ method_kind: 'CREDIT', amount: '900.00' })]);
    expect(await ledger(shop.id)).toEqual([{ kind: 'CHARGE', amount: '900.00' }]);
    expect(await expectedCash('Cashier2')).toBe(cashBefore);
    expect(await candidates()).toContain(order.id);
    const handed = await handover([order.id]);
    expect(handed.statusCode).toBe(201);
    expect(handed.json().slip.handovers[0]).toMatchObject({ order_id: order.id, paid_before: true, amount_due: '0.00' });
  });

  it('over the limit: 409 CREDIT_LIMIT_EXCEEDED, then REQUEST_APPROVAL -> 202 pending (rider still refused); approve -> paid -> hand-over', async () => {
    const shop = await f.customer({ credit_limit: '500' });
    const order = await quickOrder(shop.id);
    const over = await f.payLater('Cashier', order.id, creditPlan(shop.id));
    expect([over.statusCode, over.json().error, over.json().can_request_approval]).toEqual([409, 'CREDIT_LIMIT_EXCEEDED', true]);
    const pending = await f.payLater('Cashier', order.id, creditPlan(shop.id, { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(pending.statusCode).toBe(202);
    expect(pending.json().credit_request).toMatchObject({ status: 'PENDING', credit_amount: '900.00' });
    expect(pending.json().order.payment_state).toBe('APPROVAL_PENDING');
    const waiting = await handover([order.id]);
    expect([waiting.statusCode, waiting.json().error]).toEqual([409, 'CREDIT_APPROVAL_PENDING']);
    const decided = await h.call('Manager', 'POST', `/api/pos/credit-requests/${pending.json().credit_request.id}/decision`, { decision: 'APPROVE' });
    expect(decided.statusCode).toBe(200);
    expect((await getOrder(order.id)).payment_state).toBe('PAID');
    expect(await ledger(shop.id)).toEqual([{ kind: 'CHARGE', amount: '900.00' }]);
    expect((await handover([order.id])).statusCode).toBe(201);
  });

  it('the database: no deferred send check is left; the bill guard still refuses a cash part on a Market Delivery bill', async () => {
    expect(await h.count(`SELECT count(*) AS n FROM pg_proc WHERE proname = 'pos_check_market_delivery_sent' AND pronamespace = $1::text::regnamespace`,
      [h.schema])).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE t.tgname = 'pos_order_market_delivery_sent' AND c.relnamespace = $1::text::regnamespace`, [h.schema])).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE t.tgname IN ('pos_payment_market_delivery_guard', 'pos_credit_request_market_delivery_guard') AND c.relnamespace = $1::text::regnamespace`,
    [h.schema])).toBe(2);
  });
});

describe('migration 202612300020 Down', () => {
  const LAST = '202612300020_pos_market_delivery_unpaid_send';
  const refused = /Rollback of the Market Delivery unpaid send refused/;

  it('fresh run: drops the check; Down restores 202612240010\'s function and trigger exactly; Up again', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir17down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname || ' ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir17-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612300020')) copyFileSync(join('migrations', file), join(mainDir, file));
    // Only up to this slice, so later slices (e.g. Mahir 3.2) do not change the shapes compared here.
    const upToDir = mkdtempSync(join(tmpdir(), 'mahir17-upto-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612300030')) copyFileSync(join('migrations', file), join(upToDir, file));
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      expect(before.some(d => d.startsWith('F pos_check_market_delivery_sent '))).toBe(true);
      expect(before.some(d => d.startsWith('T pos_order_market_delivery_sent ') && d.includes('DEFERRABLE INITIALLY DEFERRED'))).toBe(true);
      await runAuthoritativeMigrate(connectionString, schema, undefined, upToDir);
      expect((await admin.query('SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1')).rows[0].name).toBe(LAST);
      const full = await shape();
      // The function, the constraint trigger and its pg_constraint row go; nothing else changes.
      expect(before.filter(d => d.includes('market_delivery_sent'))).toHaveLength(3);
      expect(full).toEqual(before.filter(d => !d.includes('market_delivery_sent')));
      await runAuthoritativeMigrate(connectionString, schema, undefined, upToDir);
      expect(await shape()).toEqual(full);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, undefined, upToDir);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      rmSync(upToDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 180_000);

  it('refuses while an unpaid Market Delivery order without a pending credit request exists; after it is received on credit it runs', async () => {
    const area = (await h.deliveryAreaFixture('0')).fields;
    const shop = await f.customer({ credit_limit: '5000' });
    const created = await createOrder({ pos_counter_id: m.counter, order_type: 'MARKET_DELIVERY', menu_version: '1', expected_total: '300.00',
      lines: mango(), customer_id: shop.id, delivery_address: 'Shop 9', ...area });
    expect(created.statusCode).toBe(201);
    const fn = `SELECT count(*) AS n FROM pg_proc WHERE proname = 'pos_check_market_delivery_sent' AND pronamespace = $1::text::regnamespace`;
    // Later slices (e.g. Mahir 3.2) are rolled back first so the Down targets 1.7 itself.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST);
    const error = await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema).then(() => null, (e: Error) => e.message);
    expect(error).toMatch(refused);
    expect(await h.count(fn, [h.schema])).toBe(0);
    // The API runs on the full schema (Mahir 1.9: the payment methods' account columns), so the later slices are applied again to pay.
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    await applyRuntimeGrants(h.admin, h.role, h.schema);
    const paid = await f.payLater('Cashier', created.json().id, f.payment('300.00', [f.credit('300.00', shop.id)]));
    expect(paid.statusCode).toBe(201);
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST);
    await runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await h.count(fn, [h.schema])).toBe(1);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
    expect(await h.count(fn, [h.schema])).toBe(0);
  }, 120_000);
});
