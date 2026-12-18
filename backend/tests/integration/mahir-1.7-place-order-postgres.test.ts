import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * Mahir parity slice 1.7 on real PostgreSQL (docs/engineering/mahir-1.7-place-order-contract.md 3, 5, 9 "Server"): no
 * backend change; this file proves the route chains the Counter composes. Send & Print = create (POST /api/pos/orders)
 * then the recorded unpaid-bill print (6.15) for every order type it is offered on; Cash & Send = Pay & Send with one
 * CASH part tendered = the bill total. Real login, the shipped runtime-grants.sql.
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

  it('Market Delivery is refused at the create (Send & Print is not offered there, 1.3 D-6): 422, no order, nothing printed', async () => {
    const shop = await f.customer();
    const area = await h.deliveryAreaFixture('0');
    const before = await counts();
    const prints = await h.count('SELECT count(*) AS n FROM pos_unpaid_print');
    const market = { pos_counter_id: m.counter, order_type: 'MARKET_DELIVERY', menu_version: '1', expected_total: '300.00', lines: mango(),
      customer_id: shop.id, delivery_address: 'Shop 4, Main Market', ...area.fields };
    const response = await createOrder(market);
    expect([response.statusCode, response.json().error]).toEqual([422, 'MARKET_DELIVERY_CREDIT_ONLY']);
    // Cash & Send is not offered there either: one CASH part for the whole bill is refused the same way.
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
