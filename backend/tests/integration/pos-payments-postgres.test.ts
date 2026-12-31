import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInSharedTransaction } from '../../src/inventory/persistence/transaction.js';
import { collect } from '../../src/pos/persistence/customer-store.js';
import { createHarness, sleep } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * POS-3 (docs/engineering/pos-3-contract.md 14.2): Pay & Send, pay later,
 * bills and receipts, tax, shifts, customers, credit, approvals, collections
 * and advances, day close, live rows, audit, permissions and branches —
 * against a real PostgreSQL schema as the runtime role, through the real
 * login and the real stream over HTTP.
 */
const h = createHarness('pos3pay');
const f = pos3(h);
let m: Menu;
let methods: Methods;

const counts = async () => ({
  orders: await h.count('SELECT count(*) AS n FROM pos_order'),
  bills: await h.count('SELECT count(*) AS n FROM pos_bill'),
  tickets: await h.count('SELECT count(*) AS n FROM kds_ticket'),
  payments: await h.count('SELECT count(*) AS n FROM pos_payment'),
  requests: await h.count('SELECT count(*) AS n FROM pos_credit_request'),
  ledger: await h.count('SELECT count(*) AS n FROM pos_customer_ledger'),
  order_number: await h.count('SELECT COALESCE(max(last_order_number), 0) AS n FROM pos_order_counter'),
  token: await h.count(`SELECT COALESCE(max(last_token), 0) AS n FROM pos_business_day WHERE status = 'OPEN'`),
  kds_changes: await h.count(`SELECT count(*) AS n FROM data_change WHERE entity_type = 'KDS_TICKET'`),
});
const getOrder = async (id: string) => (await h.ok('Owner', 'GET', `/api/pos/orders/${id}`)).json();
const ROW_KEYS = ['id', 'order_number', 'business_day_id', 'token_no', 'order_type', 'table_name', 'customer_name', 'counter_name', 'kitchen_status',
  'tickets_total', 'tickets_ready', 'items_total', 'grand_total', 'created_at', 'ready_at', 'done_at', 'payment_state', 'rider_id', 'pending_approval',
  'order_reference', 'customer_id', 'waiter_id', 'waiter_name', 'covers', 'planned_rider_id', 'in_due_since', 'live_version'];
const boardRow = async (id: string) => {
  const order = await getOrder(id);
  return Object.fromEntries(ROW_KEYS.map(k => [k, order[k]]));
};
const liveRow = async (id: string) =>
  (await h.admin.query(`SELECT fields, live_version::text AS v FROM data_change WHERE entity_type = 'POS_ORDER' AND entity_key = $1`, [id])).rows[0];
const withoutPrinted = (receipt: Record<string, unknown>) => ({ ...receipt, printed_at: null });
const shiftOf = async (who: string) => f.currentShift(who);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Manager2', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  ({ m, methods } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  await h.addUser('NoPay', 'CASHIER', { overrides: [['pos.payment.take', 'DENY']] });
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('shifts are required (14.2 point 1)', () => {
  it('Pay & Send without an open shift -> 409 NO_OPEN_SHIFT, nothing saved (no order, token, number or ticket)', async () => {
    const before = await counts();
    const response = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00', '1000.00')]));
    expect([response.statusCode, response.json().error]).toEqual([409, 'NO_OPEN_SHIFT']);
    expect(await counts()).toEqual(before);
  });

  it('open: one per cashier and per counter; the same counter is still 409 SHIFT_ALREADY_OPEN with the shift; Pay & Send on another counter -> 409 SHIFT_COUNTER_MISMATCH', async () => {
    const shift = await f.openShift('Cashier', m.counter, '5000');
    expect(shift).toMatchObject({ status: 'OPEN', counter_id: m.counter, cashier_name: 'Cashier Person', cash_out_total: '0.00', reviewed: false });
    expect(shift.figures).toMatchObject({ opening_float: '5000.00', expected_cash: '5000.00', bill_count: 0 });
    expect(shift.entries.map((e: { kind: string }) => e.kind)).toEqual(['FLOAT']);
    const again = await h.call('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: m.counter2, opening_float: '0' });
    expect([again.statusCode, again.json().error, again.json().shift.id]).toEqual([409, 'SHIFT_ALREADY_OPEN', shift.id]);
    const taken = await h.call('Cashier2', 'POST', '/api/pos/shifts', { pos_counter_id: m.counter, opening_float: '0' });
    expect([taken.statusCode, taken.json().error, taken.json().cashier_name]).toEqual([409, 'COUNTER_HAS_OPEN_SHIFT', 'Cashier Person']);
    await f.openShift('Cashier2', m.counter2, '1000');
    const mismatch = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00', m.counter2), f.payment('850.00', [f.cash('850.00')]));
    expect([mismatch.statusCode, mismatch.json().error, mismatch.json().shift_counter_id]).toEqual([409, 'SHIFT_COUNTER_MISMATCH', m.counter]);
    const start = (await h.ok('Cashier', 'GET', '/api/pos/start')).json();
    expect(start.my_shift.id).toBe(shift.id);
    expect(start.my_shift.figures).toBeUndefined();
    expect(start.counters.find((c: { id: string }) => c.id === m.counter2).open_shift).toEqual({ cashier_name: 'Cashier2 Person' });
    expect(start.payment_methods.map((x: { kind: string }) => x.kind)).toEqual(['CASH', 'CARD', 'CREDIT']);
    expect(start.bill_settings).toEqual({ tax: null, receipt_header: null, receipt_footer: null, bill_mark: null, next_bill_number: 1,
      tax_invoice: { on: false, authority: null } }); // Mahir 11.3: the registered name and number only with pos.bill.setup
    expect((await h.call('PizzaScreen', 'POST', '/api/pos/shifts', { pos_counter_id: m.counter3, opening_float: '0' })).statusCode).toBe(403);
  });
});

describe('Pay & Send (6.4, 7; plan points 2 – 5, 9, 11, 12)', () => {
  it('cash with change: bill 850, tendered 1000 -> change 150, expected cash + 850; receipt = GET /api/pos/bills/:id; live row PAID = GET row', async () => {
    const before = (await shiftOf('Cashier')).figures.expected_cash;
    const stream = await h.openStream(h.users.Manager!.token, 'POS_ORDER');
    await stream.waitFor(e => e.event === 'hello');
    const response = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00', m.counter, { customer_name: 'Ali' }),
      f.payment('850.00', [f.cash('850.00', '1000.00')]));
    expect(response.statusCode).toBe(201);
    expect(response.headers['x-menu-version']).toBe(await h.menuVersion());
    const body = response.json();
    expect(body.bill).toMatchObject({ bill_number: 1, status: 'PAID', total: '850.00', tax: null, change_due: '150.00', reprint_count: 0, approved_by_name: null });
    expect(body.bill.payments).toEqual([{ id: expect.any(String), refunded: '0.00', part_no: 1, method_id: methods.cash, method_name: 'Cash', method_kind: 'CASH', amount: '850.00', reference: null,
      tendered: '1000.00', change_due: '150.00', tax_group: null, customer: null }]);
    expect(body.receipt).toMatchObject({ kind: 'RECEIPT', duplicate: false, reprint_no: null, bill_number: 1, token_no: body.order.token_no, total: '850.00',
      change_due: '150.00', cashier_name: 'Cashier Person', credit: null });
    expect(body.receipt.lines).toEqual([expect.objectContaining({ kind: 'ITEM', quantity: 1, unit_price: '850.00', line_total: '850.00' })]);
    expect(body.order).toMatchObject({ payment_state: 'PAID', bill: { id: body.bill.id, bill_number: 1, total: '850.00' }, credit_request: null });
    const read = (await h.ok('Cashier', 'GET', `/api/pos/bills/${body.bill.id}`)).json();
    expect(read.bill).toEqual(body.bill);
    expect(withoutPrinted(read.receipt)).toEqual(withoutPrinted(body.receipt));
    expect(body.order).toEqual(await getOrder(body.order.id));
    expect((await liveRow(body.order.id)).fields).toEqual(await boardRow(body.order.id));
    const event = await stream.waitFor(e => e.event === 'data' && e.data.id === body.order.id);
    expect(event.data.fields).toMatchObject({ payment_state: 'PAID' });
    stream.close();
    const after = (await shiftOf('Cashier')).figures;
    expect(Number(after.expected_cash) - Number(before)).toBe(850);
    expect(after.cash_sales).toBe('850.00');
    const audit = (await h.admin.query(`SELECT action, actor_role, session_id, after_data FROM pos_money_audit WHERE entity_id = $1`, [body.bill.id])).rows;
    expect(audit.map(a => [a.action, a.actor_role, a.session_id !== null])).toEqual([['PAY', 'CASHIER', true]]);
    expect(audit[0].after_data).toMatchObject({ bill_number: 1, total: '850.00', parts: [expect.objectContaining({ method_kind: 'CASH', amount: '850.00' })] });
  });

  it('split card + cash + credit adding up -> paid; parts != total -> 409 PAYMENT_TOTAL_MISMATCH, no order, no ticket, no number', async () => {
    const customer = await f.customer();
    const before = await counts();
    const wrong = await f.payAndSend('Cashier', f.takeaway(f.seventeen(), '1700.00'),
      f.payment('1700.00', [f.card('700.00'), f.cash('500.00', '1000.00'), f.credit('400.00', customer.id)]));
    expect([wrong.statusCode, wrong.json()]).toEqual([409, expect.objectContaining({ error: 'PAYMENT_TOTAL_MISMATCH', total: '1700.00', parts_total: '1600.00' })]);
    expect(await counts()).toEqual(before);
    const ok = await f.paid('Cashier', f.takeaway(f.seventeen(), '1700.00'),
      f.payment('1700.00', [f.card('700.00', '4321'), f.cash('600.00', '1000.00'), f.credit('400.00', customer.id)]));
    expect(ok.bill.payments.map((p: { method_kind: string; amount: string }) => [p.method_kind, p.amount])).toEqual([['CARD', '700.00'], ['CASH', '600.00'], ['CREDIT', '400.00']]);
    expect(ok.bill.change_due).toBe('400.00');
    expect(ok.receipt.credit).toMatchObject({ customer_name: customer.name, outstanding_after: '400.00', advance_after: '0.00', approved_by_name: null });
    expect((await f.customerRow(customer.id))).toMatchObject({ outstanding: '400.00', advance: '0.00', available_credit: '600.00', opening_balance_allowed: false });
  });

  it('shape refusals (400): two cash parts, tendered < amount, tendered on card, customer on cash, reference on cash; unknown method', async () => {
    const order = f.takeaway(f.burger(), '850.00');
    const cases = [
      [f.cash('400.00'), f.cash('450.00')], [f.cash('850.00', '800.00')], [{ ...f.card('850.00'), tendered: '900.00' }],
      [{ ...f.cash('850.00'), customer_id: randomUUID() }], [{ ...f.cash('850.00'), reference: 'x1' }], [{ method_id: randomUUID(), amount: '850.00' }],
      [f.cash('850.00', '100900.01')],
    ];
    const before = await counts();
    for (const parts of cases) {
      const response = await f.payAndSend('Cashier', order, f.payment('850.00', parts));
      expect({ parts, status: response.statusCode, error: response.json().error }).toEqual({ parts, status: 400, error: 'VALIDATION_ERROR' });
    }
    expect(await counts()).toEqual(before);
  });

  it('reference required (plan point 4) and an inactive method -> 409; a named ONLINE method works; renaming keeps the old name on bills', async () => {
    const online = (await h.ok('Manager', 'POST', '/api/pos/payment-methods', { name: 'JazzCash', kind: 'ONLINE', reference_required: true, sort_order: 3 })).json();
    expect(online).toMatchObject({ kind: 'ONLINE', reference_required: true, active: true });
    const order = f.takeaway(f.burger(), '850.00');
    const missing = await f.payAndSend('Cashier', order, f.payment('850.00', [{ method_id: online.id, amount: '850.00' }]));
    expect([missing.statusCode, missing.json().error, missing.json().part_index]).toEqual([409, 'REFERENCE_REQUIRED', 0]);
    const ok = await f.paid('Cashier', order, f.payment('850.00', [{ method_id: online.id, amount: '850.00', reference: 'JC-88' }]));
    expect(ok.bill.payments[0]).toMatchObject({ method_name: 'JazzCash', reference: 'JC-88' });
    await h.ok('Manager', 'PATCH', `/api/pos/payment-methods/${online.id}`, { name: 'JazzCash Wallet' });
    expect((await h.ok('Owner', 'GET', `/api/pos/bills/${ok.bill.id}`)).json().bill.payments[0].method_name).toBe('JazzCash');
    await h.ok('Manager', 'PATCH', `/api/pos/payment-methods/${online.id}`, { active: false });
    const inactive = await f.payAndSend('Cashier', order, f.payment('850.00', [{ method_id: online.id, amount: '850.00', reference: 'x' }]));
    expect([inactive.statusCode, inactive.json().error, inactive.json().method_ids]).toEqual([409, 'PAYMENT_METHOD_INACTIVE', [online.id]]);
    const cashOff = await h.call('Manager', 'PATCH', `/api/pos/payment-methods/${methods.cash}`, { active: false });
    expect([cashOff.statusCode, cashOff.json().error]).toEqual([409, 'CASH_METHOD_REQUIRED']);
    const dup = await h.call('Manager', 'POST', '/api/pos/payment-methods', { name: 'jazzcash  WALLET', kind: 'CARD', reference_required: false });
    expect([dup.statusCode, dup.json().error]).toEqual([409, 'DUPLICATE_PAYMENT_METHOD_NAME']);
    expect((await h.call('Manager', 'POST', '/api/pos/payment-methods', { name: 'Cash 2', kind: 'CASH', reference_required: false })).statusCode).toBe(400);
    expect((await h.call('Manager', 'PATCH', `/api/pos/payment-methods/${methods.cash}`, { reference_required: true })).statusCode).toBe(400);
    expect((await h.call('Cashier', 'POST', '/api/pos/payment-methods', { name: 'Visa', kind: 'CARD', reference_required: false })).statusCode).toBe(403);
    const audits = await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE entity_type = 'PAYMENT_METHOD' AND entity_id = $1`, [online.id]);
    expect(audits).toBe(3);
  });

  it('retry (plan points 9, 12): same key twice -> one order, one token, one bill, one set of tickets and one live burst; the replay is marked; another body -> 409; a plain Send with that key -> 409', async () => {
    const k = key();
    const order = f.takeaway(f.burger(2), '1700.00');
    const pay = f.payment('1700.00', [f.cash('1700.00', '2000.00')]);
    const first = await f.payAndSend('Cashier', order, pay, k);
    expect(first.statusCode).toBe(201);
    const before = await counts();
    const replay = await f.payAndSend('Cashier', order, pay, k);
    expect([replay.statusCode, replay.headers['idempotent-replay']]).toEqual([201, 'true']);
    expect(replay.json().order).toEqual(first.json().order);
    expect(replay.json().bill).toEqual(first.json().bill);
    expect(withoutPrinted(replay.json().receipt)).toEqual(withoutPrinted(first.json().receipt));
    expect(replay.json().receipt.duplicate).toBe(false);
    expect(await counts()).toEqual(before);
    const other = await f.payAndSend('Cashier', order, f.payment('1700.00', [f.cash('1700.00', '1700.00')]), k);
    expect([other.statusCode, other.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    const plain = await h.call('Cashier', 'POST', '/api/pos/orders', order, { 'idempotency-key': k });
    expect([plain.statusCode, plain.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect((await f.payAndSend('Cashier', order, pay, '')).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('atomic (plan point 11): every failing payment check leaves no order, token, number or ticket, and no KDS_TICKET event reaches a department screen', async () => {
    const stream = await h.openStream(h.users.PizzaScreen!.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    const notAllowed = await f.customer({ credit_allowed: false });
    const small = await f.customer({ credit_limit: '100' });
    const order = f.takeaway(f.burger(), '850.00');
    const before = await counts();
    const refusals: [string, Record<string, unknown>, unknown, string][] = [
      ['Manager', order, f.payment('850.00', [f.cash('850.00')]), 'NO_OPEN_SHIFT'],
      ['Cashier', f.takeaway(f.burger(), '850.00', m.counter2), f.payment('850.00', [f.cash('850.00')]), 'SHIFT_COUNTER_MISMATCH'],
      ['Cashier', order, f.payment('850.00', [{ method_id: methods.card, amount: '850.00' }, ]), ''],
      ['NoPay', order, f.payment('850.00', [f.cash('850.00')]), 'FORBIDDEN'],
      ['Cashier', order, f.payment('850.00', [f.credit('850.00', notAllowed.id)]), 'CREDIT_NOT_ALLOWED'],
      ['Cashier', order, f.payment('850.00', [f.credit('850.00', small.id)]), 'CREDIT_LIMIT_EXCEEDED'],
      ['Cashier', order, f.payment('850.00', [f.credit('850.00', randomUUID())]), 'CUSTOMER_NOT_FOUND'],
      ['Cashier', order, f.payment('900.00', [f.cash('900.00')]), 'BILL_TOTAL_CHANGED'],
    ];
    // The card method without a reference is fine; make one that needs it for this case.
    await h.ok('Manager', 'PATCH', `/api/pos/payment-methods/${methods.card}`, { reference_required: true });
    refusals[2]![3] = 'REFERENCE_REQUIRED';
    for (const [who, body, pay, error] of refusals) {
      const response = await f.payAndSend(who, body, pay);
      expect({ error, got: response.json().error }).toEqual({ error, got: error });
    }
    await h.ok('Manager', 'PATCH', `/api/pos/payment-methods/${methods.card}`, { reference_required: false });
    const limit = await f.payAndSend('Cashier', order, f.payment('850.00', [f.credit('850.00', small.id)]));
    expect(limit.json()).toMatchObject({ error: 'CREDIT_LIMIT_EXCEEDED', credit_amount: '850.00', over_by: '750.00', can_request_approval: true,
      customer: { id: small.id, outstanding: '0.00', credit_limit: '100.00' } });
    await sleep(1000);
    expect(stream.data('KDS_TICKET')).toEqual([]);
    expect(await counts()).toEqual(before);
    stream.close();
  });
});

describe('send first, pay later (6.5, 6.6; plan point 13)', () => {
  it('dine-in, delivery and takeaway sent unpaid are on the unpaid list; paid later by another cashier at another counter; a Done order can be paid', async () => {
    const dine = await f.send('Cashier', f.dineIn(f.burger(), '850.00'));
    const del = await f.send('Cashier', f.delivery(f.burger(), '850.00'));
    const take = await f.send('Manager', f.takeaway(f.burger(), '850.00', m.counter3));
    expect([dine.payment_state, dine.bill, dine.credit_request]).toEqual(['UNPAID', null, null]);
    const unpaid = (await h.ok('Cashier', 'GET', '/api/pos/orders/unpaid')).json();
    for (const order of [dine, del, take]) expect(unpaid.map((r: { id: string }) => r.id)).toContain(order.id);
    expect(unpaid.every((r: { payment_state: string }) => r.payment_state === 'UNPAID')).toBe(true);
    const unpaidBill = (await h.ok('Cashier', 'GET', `/api/pos/orders/${dine.id}/bill`)).json();
    expect(unpaidBill.bill).toBeNull();
    expect(unpaidBill.receipt).toMatchObject({ kind: 'UNPAID_BILL', bill_number: null, total: '850.00', payments: [], paid_at: null, table_name: expect.any(String) });
    const stream = await h.openStream(h.users.Cashier!.token, 'POS_ORDER');
    await stream.waitFor(e => e.event === 'hello');
    const response = await f.payLater('Cashier2', dine.id, f.payment('850.00', [f.card('850.00')]));
    expect(response.statusCode).toBe(201);
    const body = response.json();
    const shift2 = await shiftOf('Cashier2');
    expect(body.bill).toMatchObject({ shift_id: shift2.id, paid_by_name: 'Cashier2 Person', counter_name: shift2.counter_name });
    expect(body.order).toMatchObject({ id: dine.id, payment_state: 'PAID', counter_name: dine.counter_name });
    expect(body.order).toEqual(await boardRow(dine.id));
    expect((await stream.waitFor(e => e.event === 'data' && e.data.id === dine.id)).data.fields).toMatchObject({ payment_state: 'PAID' });
    stream.close();
    await h.ok('Cashier', 'POST', `/api/pos/orders/${del.id}/done`, { confirm_not_ready: true }, 200);
    const doneBill = await f.payLater('Cashier', del.id, f.payment('850.00', [f.cash('850.00')]));
    expect(doneBill.statusCode).toBe(201);
    expect(doneBill.json().order).toMatchObject({ kitchen_status: 'DONE', payment_state: 'PAID' });
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${del.id}/bill`)).json().receipt).toMatchObject({
      kind: 'RECEIPT', customer_phone: '0300 7654321', delivery_address: 'House 1, Street 2',
    });
    const again = await f.payLater('Cashier', del.id, f.payment('850.00', [f.cash('850.00')]));
    expect([again.statusCode, again.json().error, again.json().bill.id]).toEqual([409, 'ORDER_ALREADY_PAID', doneBill.json().bill.id]);
    const k = key();
    const pay = f.payment('850.00', [f.cash('850.00')]);
    const first = await f.payLater('Cashier', take.id, pay, k);
    const replay = await f.payLater('Cashier', take.id, pay, k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().bill.id]).toEqual([201, 'true', first.json().bill.id]);
    expect((await f.payLater('Cashier', take.id, f.payment('850.00', [f.cash('850.00', '900.00')]), k)).json().error).toBe('IDEMPOTENCY_CONFLICT');
    expect((await f.payLater('Cashier', randomUUID(), pay)).json().error).toBe('POS_ORDER_NOT_FOUND');
  });

  it('paid is final (PKQ-27): adding items -> 409 ORDER_PAID; a new order gets a new token and bill; bill numbers are contiguous from 1', async () => {
    const order = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    const add = await h.call('Cashier', 'POST', `/api/pos/orders/${order.order.id}/lines`,
      { menu_version: '1', expected_batch_total: '300.00', lines: [ITEM(m.mango.size, 1, '300.00')] }, { 'idempotency-key': key() });
    expect([add.statusCode, add.json().error]).toEqual([409, 'ORDER_PAID']);
    const next = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'), f.payment('300.00', [f.cash('300.00')]));
    expect(next.order.token_no).toBe(order.order.token_no + 1);
    expect(next.bill.bill_number).toBe(order.bill.bill_number + 1);
    const numbers = (await h.admin.query('SELECT bill_number::int AS n FROM pos_bill ORDER BY bill_number')).rows.map(r => r.n);
    expect(numbers).toEqual(numbers.map((_n, i) => i + 1));
  });

  it('reprint (R-46): DUPLICATE (1), (2), counted and audited; reading a bill is not a reprint; 404 for an unknown bill', async () => {
    const order = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    const one = (await h.ok('Cashier', 'POST', `/api/pos/bills/${order.bill.id}/reprint`, {}, 200)).json();
    const two = (await h.ok('Cashier', 'POST', `/api/pos/bills/${order.bill.id}/reprint`, {}, 200)).json();
    expect([one.receipt.duplicate, one.receipt.reprint_no, two.receipt.reprint_no, two.bill.reprint_count]).toEqual([true, 1, 2, 2]);
    expect((await h.ok('Cashier', 'GET', `/api/pos/bills/${order.bill.id}`)).json().bill.reprint_count).toBe(2);
    const audits = (await h.admin.query(`SELECT after_data FROM pos_money_audit WHERE entity_id = $1 AND action = 'REPRINT' ORDER BY occurred_at`, [order.bill.id])).rows;
    expect(audits.map(a => a.after_data.reprint_no)).toEqual([1, 2]);
    expect((await h.call('Cashier', 'POST', `/api/pos/bills/${randomUUID()}/reprint`, {})).json().error).toBe('POS_BILL_NOT_FOUND');
    expect((await h.call('Keeper', 'POST', `/api/pos/bills/${order.bill.id}/reprint`, {})).statusCode).toBe(403);
  });
});

describe('tax (PKQ-07, 5.1; plan point 8)', () => {
  it('no tax by default; EXCLUSIVE and INCLUSIVE vectors through the API; a bill keeps its tax; an old total -> 409 BILL_TOTAL_CHANGED', async () => {
    const plain = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    expect([plain.bill.tax, plain.receipt.tax]).toEqual([null, null]);
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, receipt_header: 'Ideal Tasty Point\nMain Road', receipt_footer: 'Thank you' });
    const stale = await f.payAndSend('Cashier', f.takeaway(f.seventeen(), '1700.00'), f.payment('1700.00', [f.cash('1700.00')]));
    expect(stale.json()).toMatchObject({ error: 'BILL_TOTAL_CHANGED', subtotal: '1700.00', total: '1972.00', tax: { mode: 'EXCLUSIVE', rate: '16.00', label: 'GST', amount: '272.00' } });
    const excl = await f.paid('Cashier', f.takeaway(f.seventeen(), '1700.00'), f.payment('1972.00', [f.cash('1972.00', '2000.00')]));
    expect(excl.bill).toMatchObject({ subtotal: '1700.00', tax: { mode: 'EXCLUSIVE', rate: '16.00', label: 'GST', amount: '272.00' }, total: '1972.00', change_due: '28.00' });
    expect(excl.receipt).toMatchObject({ header: 'Ideal Tasty Point\nMain Road', footer: 'Thank you', tax: { amount: '272.00' } });
    const burger = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('986.00', [f.cash('986.00')]));
    expect(burger.bill.tax.amount).toBe('136.00');
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'INCLUSIVE', rate: '16.00', label: 'GST' }, receipt_header: null, receipt_footer: null });
    const incl = await f.paid('Cashier', f.takeaway(f.seventeen(), '1700.00'), f.payment('1700.00', [f.cash('1700.00')]));
    expect(incl.bill).toMatchObject({ tax: { mode: 'INCLUSIVE', amount: '234.48' }, total: '1700.00' });
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null });
    expect((await h.ok('Owner', 'GET', `/api/pos/bills/${excl.bill.id}`)).json().bill.tax).toMatchObject({ mode: 'EXCLUSIVE', amount: '272.00' });
    const audits = (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit WHERE entity_type = 'SETTING' ORDER BY occurred_at`)).rows;
    expect(audits.length).toBe(3);
    expect(audits[0].after_data.tax).toEqual({ mode: 'EXCLUSIVE', rate: '16.00', digital_rate: '16.00', label: 'GST' });
    expect((await h.call('Cashier', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null })).statusCode).toBe(403);
    for (const tax of [{ mode: 'EXCLUSIVE', rate: '0', label: 'GST' }, { mode: 'EXCLUSIVE', rate: '100', label: 'GST' }, { mode: 'X', rate: '5', label: 'GST' }]) {
      expect((await h.call('Manager', 'PUT', '/api/pos/bill-settings', { tax, receipt_header: null, receipt_footer: null })).statusCode).toBe(400);
    }
  });
});

describe('customers (PKQ-08, PKQ-33, 6.8)', () => {
  it('create / edit only with customer.credit.manage (a Cashier gets 403); phone unique by its key; every change audited with before / after; a per-user Block removes it from a Manager', async () => {
    const created = (await h.ok('Manager', 'POST', '/api/pos/customers', { name: 'Ali Traders', phone: '+92 300 1234567', credit_allowed: true, credit_limit: '1000' })).json();
    expect(created).toMatchObject({ name: 'Ali Traders', credit_limit: '1000.00', outstanding: '0.00', advance: '0.00', available_credit: '1000.00',
      has_opening_balance: false, opening_balance_allowed: true, active: true });
    for (const phone of ['0300-1234567', '0092 300 1234567', '923001234567']) {
      const dup = await h.call('Manager', 'POST', '/api/pos/customers', { name: 'Other', phone, credit_allowed: false, credit_limit: '0' });
      expect([dup.statusCode, dup.json().error, dup.json().customer.id]).toEqual([409, 'DUPLICATE_CUSTOMER_PHONE', created.id]);
    }
    expect((await h.call('Cashier', 'POST', '/api/pos/customers', { name: 'X', phone: '03111111111', credit_allowed: false, credit_limit: '0' })).statusCode).toBe(403);
    expect((await h.call('Cashier', 'PATCH', `/api/pos/customers/${created.id}`, { credit_limit: '5000' })).statusCode).toBe(403);
    expect((await h.ok('Cashier', 'GET', '/api/pos/customers?search=1234567')).json().map((c: { id: string }) => c.id)).toEqual([created.id]);
    expect((await h.ok('Cashier', 'GET', '/api/pos/customers?search=%2B92300123')).json().map((c: { id: string }) => c.id)).toEqual([created.id]);
    expect((await h.ok('Cashier', 'GET', '/api/pos/customers?search=ali%20trad')).json().map((c: { id: string }) => c.id)).toEqual([created.id]);
    const same = (await h.ok('Manager', 'PATCH', `/api/pos/customers/${created.id}`, { credit_limit: '1000.00' })).json();
    expect(same).toEqual(created);
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${created.id}`, { credit_limit: '1500', note: 'pays monthly' });
    const audits = (await h.admin.query(`SELECT action, before_data, after_data FROM pos_money_audit WHERE entity_id = $1 ORDER BY occurred_at`, [created.id])).rows;
    expect(audits.map(a => a.action)).toEqual(['CREATE', 'UPDATE']);
    expect(audits[1].before_data).toEqual({ credit_limit: '1000.00', note: null });
    expect(audits[1].after_data).toMatchObject({ credit_limit: '1500.00', note: 'pays monthly' });
    await h.ok('Owner', 'PUT', `/api/users/${h.users.Manager2!.id}/permissions`, { overrides: [{ code: 'customer.credit.manage', effect: 'DENY' }] }, 200);
    await h.login('Manager2', h.users.Manager2!.username);
    expect((await h.call('Manager2', 'PATCH', `/api/pos/customers/${created.id}`, { credit_limit: '2000' })).statusCode).toBe(403);
    await h.ok('Owner', 'PUT', `/api/users/${h.users.Manager2!.id}/permissions`, { overrides: [] }, 200);
    await h.login('Manager2', h.users.Manager2!.username);
    expect((await h.call('Manager', 'GET', `/api/pos/customers/${randomUUID()}`)).json().error).toBe('CUSTOMER_NOT_FOUND');
  });
});

describe('credit within the limit (PKQ-08, 9.1)', () => {
  it('not allowed / inactive -> 409 CREDIT_NOT_ALLOWED; within the limit -> paid with a ledger CHARGE; exactly at the limit -> paid', async () => {
    const off = await f.customer({ credit_allowed: false });
    const inactive = await f.customer();
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${inactive.id}`, { active: false });
    for (const c of [off, inactive]) {
      const response = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', c.id)]));
      expect([response.statusCode, response.json().error, response.json().customer.id]).toEqual([409, 'CREDIT_NOT_ALLOWED', c.id]);
    }
    const c = await f.customer({ credit_limit: '1700' });
    const first = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', c.id)]));
    expect(first.receipt.credit).toMatchObject({ outstanding_after: '850.00', advance_after: '0.00' });
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', c.id)]));
    expect(await f.customerRow(c.id)).toMatchObject({ outstanding: '1700.00', available_credit: '0.00' });
    const ledger = (await h.ok('Cashier', 'GET', `/api/pos/customers/${c.id}/ledger`)).json();
    expect(ledger.map((e: { entry_no: number; kind: string; balance_after: string; bill_number: number }) => [e.entry_no, e.kind, e.balance_after]))
      .toEqual([[2, 'CHARGE', '1700.00'], [1, 'CHARGE', '850.00']]);
    expect(ledger[1].bill_number).toBe(first.bill.bill_number);
  });

  it('two cashiers charge one customer at once (sum over the limit): one paid, the other 409 CREDIT_LIMIT_EXCEEDED', async () => {
    const c = await f.customer({ credit_limit: '1000' });
    const a = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'));
    const b = await f.send('Cashier2', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00', m.counter2));
    const [ra, rb] = await Promise.all([
      f.payLater('Cashier', a.id, f.payment('600.00', [f.credit('600.00', c.id)])),
      f.payLater('Cashier2', b.id, f.payment('600.00', [f.credit('600.00', c.id)])),
    ]);
    expect([ra.statusCode, rb.statusCode].sort()).toEqual([201, 409]);
    expect([ra, rb].find(r => r.statusCode === 409)!.json().error).toBe('CREDIT_LIMIT_EXCEEDED');
    expect((await f.customerRow(c.id)).outstanding).toBe('600.00');
  });
});

describe('opening balance, collection and advance (PKQ-34, PKQ-38, 9.3, 9.4)', () => {
  it('opening once, with a note, only as the first entry (MINOR-1); after a charge -> 409 CUSTOMER_LEDGER_STARTED', async () => {
    const c = await f.customer();
    expect((await h.call('Manager', 'POST', `/api/pos/customers/${c.id}/opening-balance`, { amount: '600' })).statusCode).toBe(400);
    const row = (await h.ok('Manager', 'POST', `/api/pos/customers/${c.id}/opening-balance`, { amount: '600', note: 'Register page 12' })).json();
    expect(row).toMatchObject({ outstanding: '600.00', has_opening_balance: true, opening_balance_allowed: false });
    const twice = await h.call('Manager', 'POST', `/api/pos/customers/${c.id}/opening-balance`, { amount: '100', note: 'again' });
    expect([twice.statusCode, twice.json().error, twice.json().entry.entry_no]).toEqual([409, 'OPENING_BALANCE_EXISTS', 1]);
    const charged = await f.customer();
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', charged.id)]));
    const late = await h.call('Manager', 'POST', `/api/pos/customers/${charged.id}/opening-balance`, { amount: '100', note: 'old register' });
    expect([late.statusCode, late.json().error, late.json().first_entry.kind]).toEqual([409, 'CUSTOMER_LEDGER_STARTED', 'CHARGE']);
    expect((await h.call('Cashier', 'POST', `/api/pos/customers/${c.id}/opening-balance`, { amount: '1', note: 'abc' })).statusCode).toBe(403);
    const audit = (await h.admin.query(`SELECT after_data FROM pos_money_audit WHERE entity_id = $1 AND action = 'OPENING_BALANCE'`, [c.id])).rows;
    expect(audit).toEqual([{ after_data: { amount: '600.00', note: 'Register page 12', entry_no: 1 } }]);
  });

  it('advance: a collection above the outstanding leaves a balance below zero; the next charge uses it first; available = limit + advance; receipts show it; cash into the drawer, card as figures; replay', async () => {
    const c = await f.customer({ credit_limit: '1000' });
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', c.id)]));
    const drawer = Number((await shiftOf('Cashier2')).figures.expected_cash);
    const k = key();
    const body = { method_id: methods.cash, amount: '1150', tendered: '1200' };
    const response = await h.call('Cashier2', 'POST', `/api/pos/customers/${c.id}/collections`, body, { 'idempotency-key': k });
    expect(response.statusCode).toBe(201);
    const answer = response.json();
    expect(answer.collection).toMatchObject({ collection_number: 1, amount: '1150.00', tendered: '1200.00', change_due: '50.00', outstanding_after: '0.00',
      advance_after: '300.00', received_by_name: 'Cashier2 Person' });
    expect(answer.receipt).toMatchObject({ kind: 'COLLECTION', collection_number: 1, outstanding_after: '0.00', advance_after: '300.00', customer_name: c.name });
    expect(answer.customer).toMatchObject({ outstanding: '0.00', advance: '300.00', available_credit: '1300.00' });
    const replay = await h.call('Cashier2', 'POST', `/api/pos/customers/${c.id}/collections`, body, { 'idempotency-key': k });
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().collection.id]).toEqual([201, 'true', answer.collection.id]);
    expect((await h.call('Cashier2', 'POST', `/api/pos/customers/${c.id}/collections`, { ...body, amount: '1' }, { 'idempotency-key': k })).json().error)
      .toBe('IDEMPOTENCY_CONFLICT');
    const figures = (await shiftOf('Cashier2')).figures;
    expect(Number(figures.expected_cash) - drawer).toBe(1150);
    const card = await h.call('Cashier2', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.card, amount: '200' }, { 'idempotency-key': key() });
    expect(card.json().customer).toMatchObject({ advance: '500.00', available_credit: '1500.00' });
    const after = (await shiftOf('Cashier2')).figures;
    expect(after.expected_cash).toBe(figures.expected_cash);
    expect(after.by_method.find((x: { kind: string }) => x.kind === 'CARD').collections).toBe('200.00');
    // The next credit bill uses the advance first: 1 700 with advance 500 and limit 1 000 -> balance 1 200 > 1 000 -> over; 1 500 is exactly limit + advance.
    const over = await f.payAndSend('Cashier', f.takeaway(f.seventeen(), '1700.00'), f.payment('1700.00', [f.credit('1700.00', c.id)]));
    expect(over.json()).toMatchObject({ error: 'CREDIT_LIMIT_EXCEEDED', over_by: '200.00' });
    const fits = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 5, '1500.00')], '1500.00'), f.payment('1500.00', [f.credit('1500.00', c.id)]));
    expect(fits.receipt.credit).toMatchObject({ outstanding_after: '1000.00', advance_after: '0.00' });
    const small = await f.paid('Cashier', f.takeaway([ITEM(m.pepsi.size, 1, '100.00')], '100.00'), f.payment('100.00', [f.cash('100.00')]));
    void small;
    // Re-review N-1: a reprint shows the outstanding of the bill's own time, not today's.
    await h.ok('Cashier2', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.card, amount: '1000' }, 201, { 'idempotency-key': key() });
    const reprint = (await h.ok('Cashier', 'POST', `/api/pos/bills/${fits.bill.id}/reprint`, {}, 200)).json();
    expect(reprint.receipt.credit).toMatchObject({ outstanding_after: '1000.00', advance_after: '0.00' });
    expect((await f.customerRow(c.id)).outstanding).toBe('0.00');
    const audit = (await h.admin.query(`SELECT after_data FROM pos_money_audit WHERE entity_id = $1`, [answer.collection.id])).rows[0].after_data;
    expect(audit).toMatchObject({ amount: '1150.00', outstanding_after: '0.00', advance_after: '300.00' });
  });

  it('an inactive or non-credit customer pays back up to the outstanding, never more (409 ADVANCE_NOT_ALLOWED); a credit method cannot collect (400); re-review N-2: switching credit off with an advance is audited with it', async () => {
    const c = await f.customer({ credit_limit: '1000' });
    await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.credit('850.00', c.id)]));
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${c.id}`, { credit_allowed: false });
    const more = await h.call('Cashier', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.cash, amount: '900', tendered: '900' }, { 'idempotency-key': key() });
    expect([more.statusCode, more.json().error, more.json().outstanding]).toEqual([409, 'ADVANCE_NOT_ALLOWED', '850.00']);
    await h.ok('Cashier', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.cash, amount: '850', tendered: '1000' }, 201, { 'idempotency-key': key() });
    const viaCredit = await h.call('Cashier', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.credit, amount: '1' }, { 'idempotency-key': key() });
    expect(viaCredit.statusCode).toBe(400);
    const adv = await f.customer();
    await h.ok('Cashier', 'POST', `/api/pos/customers/${adv.id}/collections`, { method_id: methods.card, amount: '300' }, 201, { 'idempotency-key': key() });
    const off = (await h.ok('Manager', 'PATCH', `/api/pos/customers/${adv.id}`, { credit_allowed: false })).json();
    expect(off).toMatchObject({ credit_allowed: false, advance: '300.00', available_credit: '0.00' });
    const audit = (await h.admin.query(`SELECT after_data FROM pos_money_audit WHERE entity_id = $1 AND action = 'UPDATE'`, [adv.id])).rows[0].after_data;
    expect(audit).toMatchObject({ credit_allowed: false, advance_at_change: '300.00', balance: '-300.00' });
    expect((await h.call('Keeper', 'POST', `/api/pos/customers/${adv.id}/collections`, { method_id: methods.card, amount: '1' }, { 'idempotency-key': key() })).statusCode).toBe(403);
  });

  it('a forced failure after the audit leaves nothing (one transaction)', async () => {
    const c = await f.customer();
    const before = await h.count('SELECT count(*) AS n FROM pos_money_audit');
    const ctx = await h.contextOf(h.users.Cashier!.id);
    await expect(runInSharedTransaction(h.runtime, async () => {
      await collect(h.runtime, ctx, c.id, { method_id: methods.card, amount: '10.00' }, { key: key(), hash: 'a'.repeat(64) });
      throw new Error('forced');
    })).rejects.toThrow('forced');
    expect(await h.count('SELECT count(*) AS n FROM pos_money_audit')).toBe(before);
    expect(await h.count('SELECT count(*) AS n FROM pos_credit_collection WHERE customer_id = $1', [c.id])).toBe(0);
  });
});

describe('over the limit: approval by notification (PKQ-32, PKQ-35, 9.2)', () => {
  const overLimit = async (who = 'Cashier', counter = m.counter, limit = '1000', note: string | null = 'regular customer') => {
    const c = await f.customer({ credit_limit: limit });
    const response = await f.payAndSend(who, f.takeaway(f.seventeen(), '1700.00', counter),
      f.payment('1700.00', [f.credit('1700.00', c.id)], { credit_over_limit: 'REQUEST_APPROVAL', ...(note ? { credit_note: note } : {}) }));
    expect(response.statusCode).toBe(201);
    return { c, body: response.json() };
  };
  const notifications = async (requestId: string) => (await h.admin.query(
    `SELECT recipient_user_id, title, body, payload, actions, resolved_at, resolution FROM notification WHERE entity_type = 'POS_CREDIT_REQUEST' AND entity_id = $1
     ORDER BY recipient_user_id`, [requestId])).rows;
  const decide = (who: string, id: string, decision: 'APPROVE' | 'REJECT', headers: Record<string, string> = {}, note?: string) =>
    h.call(who, 'POST', `/api/pos/credit-requests/${id}/decision`, { decision, ...(note ? { note } : {}) }, headers);

  it('Pay & Send with REQUEST_APPROVAL: the order is sent (tickets) and waits APPROVAL_PENDING (live < 1 s); every approver but the requester is notified, title / body without amounts', async () => {
    const stream = await h.openStream(h.users.Manager!.token, 'POS_ORDER');
    await stream.waitFor(e => e.event === 'hello');
    const sentAt = performance.now();
    const { c, body } = await overLimit();
    const event = await stream.waitFor(e => e.event === 'data' && e.data.id === body.order.id, 1000);
    expect(event.at - sentAt).toBeLessThan(1000);
    expect(event.data.fields).toMatchObject({ payment_state: 'APPROVAL_PENDING' });
    stream.close();
    expect(body).toMatchObject({ bill: null, receipt: null, order: { payment_state: 'APPROVAL_PENDING', bill: null } });
    expect(body.order.tickets.length).toBeGreaterThan(0);
    expect(body.credit_request).toMatchObject({ request_number: 1, status: 'PENDING', bill_total: '1700.00', credit_amount: '1700.00',
      outstanding_before: '0.00', advance_before: '0.00', credit_limit: '1000.00', over_by: '700.00', note: 'regular customer',
      customer: { id: c.id }, requested_by_name: 'Cashier Person' });
    expect(body.credit_request.parts).toEqual([{ method_name: 'Credit (udhaar)', method_kind: 'CREDIT', amount: '1700.00', tendered: null, reference: null }]);
    expect(body.order.credit_request).toEqual(body.credit_request);
    expect(await getOrder(body.order.id)).toMatchObject({ payment_state: 'APPROVAL_PENDING', credit_request: { id: body.credit_request.id } });
    await f.drainOutbox();
    const rows = await notifications(body.credit_request.id);
    expect(rows.map(r => r.recipient_user_id).sort()).toEqual([h.users.Owner!.id, h.users.Manager!.id, h.users.Manager2!.id].sort());
    expect(rows[0]).toMatchObject({ title: 'Credit approval: CR-1', actions: ['APPROVE', 'REJECT'] });
    expect(rows[0].body).toContain(c.name);
    expect(`${rows[0].title} ${rows[0].body}`).not.toMatch(/1700|1,700|700|1000/);
    expect(rows[0].payload).toMatchObject({ bill_total: '1700.00', over_by: '700.00', note: 'regular customer', customer_name: c.name });
    // Clean up: the request is withdrawn (the cashier's shift must not stay blocked).
    const withdrawn = (await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${body.credit_request.id}/withdraw`, {}, 200)).json();
    expect(withdrawn.credit_request).toMatchObject({ status: 'CANCELLED', cancel_reason: 'WITHDRAWN' });
    await f.drainOutbox();
    expect((await notifications(body.credit_request.id)).every(r => r.resolved_at !== null && r.resolution.outcome === 'CANCELLED')).toBe(true);
    expect((await boardRow(body.order.id)).payment_state).toBe('UNPAID');
    expect((await liveRow(body.order.id)).fields).toEqual(await boardRow(body.order.id));
    await f.payLater('Cashier', body.order.id, f.payment('1700.00', [f.cash('1700.00')]));
  });

  it('Approve: the bill is written in the CASHIER\'s shift exactly as planned (cash part kept aside included); CHARGE names the request; POS_ORDER PAID; all notifications APPROVED; again -> ALREADY_DECIDED; from a notification -> notification_action APPLIED / ALREADY_DONE', async () => {
    const c = await f.customer({ credit_limit: '1000' });
    const response = await f.payAndSend('Cashier', f.takeaway(f.seventeen(), '1700.00'),
      f.payment('1700.00', [f.cash('500.00', '500.00'), f.credit('1200.00', c.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    const request = response.json().credit_request;
    const drawer = (await shiftOf('Cashier')).figures.expected_cash;
    await f.drainOutbox();
    const mine = (await h.admin.query(`SELECT id FROM notification WHERE entity_id = $1 AND recipient_user_id = $2`, [request.id, h.users.Manager!.id])).rows[0].id;
    const stream = await h.openStream(h.users.Cashier!.token, 'POS_ORDER');
    await stream.waitFor(e => e.event === 'hello');
    const sentAt = performance.now();
    const approved = await decide('Manager', request.id, 'APPROVE', { 'x-notification-id': mine, 'x-notification-channel': 'LIVE' }, 'ok this once');
    expect(approved.statusCode).toBe(200);
    const event = await stream.waitFor(e => e.event === 'data' && e.data.id === request.order_id, 1000);
    expect(event.at - sentAt).toBeLessThan(1000);
    expect(event.data.fields).toMatchObject({ payment_state: 'PAID' });
    stream.close();
    const answer = approved.json();
    const shift = await shiftOf('Cashier');
    expect(answer.credit_request).toMatchObject({ status: 'APPROVED', decided_by_name: 'Manager Person', decision_note: 'ok this once', bill_id: answer.bill.id });
    expect(answer.bill).toMatchObject({ shift_id: shift.id, paid_by_name: 'Cashier Person', approved_by_name: 'Manager Person', total: '1700.00' });
    expect(answer.bill.payments.map((p: { method_kind: string; amount: string }) => [p.method_kind, p.amount])).toEqual([['CASH', '500.00'], ['CREDIT', '1200.00']]);
    expect(answer.receipt.credit).toMatchObject({ outstanding_after: '1200.00', approved_by_name: 'Manager Person' });
    expect(Number(shift.figures.expected_cash) - Number(drawer)).toBe(500);
    const charge = (await h.admin.query(`SELECT credit_request_id, created_by FROM pos_customer_ledger WHERE customer_id = $1 AND kind = 'CHARGE'`, [c.id])).rows;
    expect(charge).toEqual([{ credit_request_id: request.id, created_by: h.users.Cashier!.id }]);
    const again = await decide('Manager2', request.id, 'APPROVE');
    expect([again.statusCode, again.json().error, again.json().credit_request.status]).toEqual([409, 'ALREADY_DECIDED', 'APPROVED']);
    const other = (await h.admin.query(`SELECT id FROM notification WHERE entity_id = $1 AND recipient_user_id = $2`, [request.id, h.users.Manager2!.id])).rows[0].id;
    await decide('Manager2', request.id, 'APPROVE', { 'x-notification-id': other, 'x-notification-channel': 'CENTRE' });
    await sleep(100);
    const actions = (await h.admin.query(`SELECT user_id, outcome, channel, entity_type, error_code FROM notification_action WHERE entity_id = $1 ORDER BY occurred_at`, [request.id])).rows;
    expect(actions).toEqual([
      { user_id: h.users.Manager!.id, outcome: 'APPLIED', channel: 'LIVE', entity_type: 'POS_CREDIT_REQUEST', error_code: null },
      { user_id: h.users.Manager2!.id, outcome: 'ALREADY_DONE', channel: 'CENTRE', entity_type: 'POS_CREDIT_REQUEST', error_code: 'ALREADY_DECIDED' },
    ]);
    await f.drainOutbox();
    const rows = await notifications(request.id);
    expect(rows.every(r => r.resolved_at !== null && r.resolution.outcome === 'APPROVED' && r.resolution.by_name === 'Manager Person')).toBe(true);
    const resolve = (await h.admin.query(`SELECT facts FROM outbox_event WHERE event_type = 'pos.credit_approval_resolved' AND entity_id = $1`, [request.id])).rows[0].facts;
    expect(Object.keys(resolve).sort()).toEqual(['at', 'by_name', 'outcome', 'request_id', 'request_number']);
    const audits = (await h.admin.query(`SELECT action, actor_role FROM pos_money_audit WHERE entity_id = $1 ORDER BY occurred_at`, [request.id])).rows;
    expect(audits.map(a => [a.action, a.actor_role])).toEqual([['REQUEST', 'CASHIER'], ['APPROVE', 'MANAGER']]);
    const billAudit = (await h.admin.query(`SELECT actor_role, after_data FROM pos_money_audit WHERE entity_id = $1`, [answer.bill.id])).rows[0];
    expect(billAudit).toMatchObject({ actor_role: 'MANAGER', after_data: { approved_by: h.users.Manager!.id, credit_request_id: request.id } });
    expect((await liveRow(request.order_id)).fields).toEqual(await boardRow(request.order_id));
  });

  it('nobody decides his own request (403 OWN_CREDIT_REQUEST); two approvers at once -> one bill, the other ALREADY_DECIDED; a Cashier cannot decide (403)', async () => {
    await f.openShift('Manager', m.counter3, '0');
    const { body } = await overLimit('Manager', m.counter3);
    const own = await decide('Manager', body.credit_request.id, 'APPROVE');
    expect([own.statusCode, own.json().error]).toEqual([403, 'OWN_CREDIT_REQUEST']);
    expect((await decide('Cashier', body.credit_request.id, 'APPROVE')).statusCode).toBe(403);
    const [a, b] = await Promise.all([decide('Manager2', body.credit_request.id, 'APPROVE'), decide('Owner', body.credit_request.id, 'APPROVE')]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect([a, b].find(r => r.statusCode === 409)!.json().error).toBe('ALREADY_DECIDED');
    expect(await h.count('SELECT count(*) AS n FROM pos_bill WHERE order_id = $1', [body.order.id])).toBe(1);
  });

  it('Reject: the order stays unpaid (UNPAID), resolved REJECTED; then cash pays it; pay otherwise while pending cancels the request (PAID_OTHERWISE)', async () => {
    const first = await overLimit();
    const rejected = await decide('Manager', first.body.credit_request.id, 'REJECT', {}, 'too much');
    expect(rejected.json().credit_request).toMatchObject({ status: 'REJECTED', decision_note: 'too much', bill_id: null });
    expect((await boardRow(first.body.order.id)).payment_state).toBe('UNPAID');
    await f.drainOutbox();
    expect((await notifications(first.body.credit_request.id)).every(r => r.resolution?.outcome === 'REJECTED')).toBe(true);
    expect((await f.payLater('Cashier', first.body.order.id, f.payment('1700.00', [f.cash('1700.00')]))).statusCode).toBe(201);

    const second = await overLimit();
    const paid = await f.payLater('Cashier2', second.body.order.id, f.payment('1700.00', [f.card('1700.00')]));
    expect(paid.statusCode).toBe(201);
    const request = (await h.ok('Manager', 'GET', `/api/pos/credit-requests/${second.body.credit_request.id}`)).json();
    expect(request).toMatchObject({ status: 'CANCELLED', cancel_reason: 'PAID_OTHERWISE', decided_by_name: 'Cashier2 Person' });
    await f.drainOutbox();
    expect((await notifications(request.id)).every(r => r.resolution?.outcome === 'CANCELLED')).toBe(true);
    expect((await decide('Manager', request.id, 'APPROVE')).json().error).toBe('ALREADY_DECIDED');
  });

  it('while pending: no items (409 CREDIT_APPROVAL_PENDING), the shift and the day cannot close; withdraw only by the requester (404 for another)', async () => {
    const { body } = await overLimit();
    const add = await h.call('Cashier', 'POST', `/api/pos/orders/${body.order.id}/lines`,
      { menu_version: '1', expected_batch_total: '300.00', lines: [ITEM(m.mango.size, 1, '300.00')] }, { 'idempotency-key': key() });
    expect([add.statusCode, add.json().error]).toEqual([409, 'CREDIT_APPROVAL_PENDING']);
    const shift = await shiftOf('Cashier');
    const close = await h.call('Cashier', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: shift.figures.expected_cash, expected_cash: shift.figures.expected_cash });
    expect([close.statusCode, close.json().error, close.json().credit_requests[0].id]).toEqual([409, 'SHIFT_HAS_PENDING_CREDIT', body.credit_request.id]);
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id;
    const dayClose = await h.call('Owner', 'POST', `/api/pos/days/${day}/close`, {});
    expect(dayClose.statusCode).toBe(409);
    expect(dayClose.json().blockers.unpaid_orders.orders.find((o: { id: string }) => o.id === body.order.id).payment_state).toBe('APPROVAL_PENDING');
    expect((await h.call('Cashier2', 'POST', `/api/pos/credit-requests/${body.credit_request.id}/withdraw`, {})).json().error).toBe('CREDIT_REQUEST_NOT_FOUND');
    const own = (await h.ok('Cashier', 'GET', '/api/pos/credit-requests')).json();
    expect(own.map((r: { id: string }) => r.id)).toContain(body.credit_request.id);
    expect((await h.ok('Cashier2', 'GET', '/api/pos/credit-requests')).json().map((r: { id: string }) => r.id)).not.toContain(body.credit_request.id);
    expect((await h.call('Cashier2', 'GET', `/api/pos/credit-requests/${body.credit_request.id}`)).statusCode).toBe(404);
    await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${body.credit_request.id}/withdraw`, {}, 200);
    expect((await h.call('Cashier', 'POST', `/api/pos/credit-requests/${body.credit_request.id}/withdraw`, {})).json().error).toBe('ALREADY_DECIDED');
    await f.payLater('Cashier', body.order.id, f.payment('1700.00', [f.cash('1700.00')]));
  });

  it('stale (review M-1): a later charge raised the balance, or the limit was lowered -> 409 CREDIT_REQUEST_STALE with the new figures, PENDING, no bill; a collection or a higher limit -> Approve works; tax changed -> BILL_TOTAL_CHANGED', async () => {
    const { c, body } = await overLimit('Cashier', m.counter, '1000');
    await f.paid('Cashier2', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', m.counter2), f.payment('300.00', [f.credit('300.00', c.id)]));
    const stale = await decide('Manager', body.credit_request.id, 'APPROVE');
    expect(stale.json()).toMatchObject({ error: 'CREDIT_REQUEST_STALE', reason: 'BALANCE_OR_LIMIT_CHANGED', outstanding_now: '300.00', advance_now: '0.00',
      credit_limit_now: '1000.00', over_by_now: '1000.00', credit_request: { status: 'PENDING' } });
    expect(await h.count('SELECT count(*) AS n FROM pos_bill WHERE order_id = $1', [body.order.id])).toBe(0);
    // A collection brings the balance back below the recorded one, and the limit is raised: no longer stale.
    await h.ok('Cashier2', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.card, amount: '400' }, 201, { 'idempotency-key': key() });
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${c.id}`, { credit_limit: '1200' });
    const ok = await decide('Manager', body.credit_request.id, 'APPROVE');
    expect(ok.statusCode).toBe(200);
    expect(ok.json().receipt.credit).toMatchObject({ outstanding_after: '1600.00' });

    const lowered = await overLimit('Cashier', m.counter, '1000');
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${lowered.c.id}`, { credit_limit: '900' });
    expect((await decide('Manager', lowered.body.credit_request.id, 'APPROVE')).json()).toMatchObject({ error: 'CREDIT_REQUEST_STALE', credit_limit_now: '900.00' });
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '5', label: 'GST' }, receipt_header: null, receipt_footer: null });
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${lowered.c.id}`, { credit_limit: '1000' });
    expect((await decide('Manager', lowered.body.credit_request.id, 'APPROVE')).json()).toMatchObject({ error: 'CREDIT_REQUEST_STALE', reason: 'BILL_TOTAL_CHANGED', bill_total_now: '1785.00' });
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null });
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${lowered.c.id}`, { credit_allowed: false });
    expect((await decide('Manager', lowered.body.credit_request.id, 'APPROVE')).json().error).toBe('CREDIT_NOT_ALLOWED');
    await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${lowered.body.credit_request.id}/withdraw`, {}, 200);
    await f.payLater('Cashier', lowered.body.order.id, f.payment('1700.00', [f.cash('1700.00')]));
  });

  it('races (M-1): the approval and a within-limit charge on two pool clients at once -> never a bill beyond what the approver saw', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { c, body } = await overLimit('Cashier', m.counter, '1000', null);
      const small = await f.send('Cashier2', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', m.counter2));
      const [approve, charge] = await Promise.all([
        decide('Manager', body.credit_request.id, 'APPROVE'),
        f.payLater('Cashier2', small.id, f.payment('300.00', [f.credit('300.00', c.id)])),
      ]);
      const balance = (await f.customerRow(c.id)).outstanding;
      if (approve.statusCode === 200) {
        expect([charge.statusCode, charge.json().error, balance]).toEqual([409, 'CREDIT_LIMIT_EXCEEDED', '1700.00']);
        await f.payLater('Cashier2', small.id, f.payment('300.00', [f.cash('300.00')]));
      } else {
        expect([approve.json().error, charge.statusCode, balance]).toEqual(['CREDIT_REQUEST_STALE', 201, '300.00']);
        await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${body.credit_request.id}/withdraw`, {}, 200);
        await f.payLater('Cashier', body.order.id, f.payment('1700.00', [f.cash('1700.00')]));
      }
    }
  });

  it('pay later with REQUEST_APPROVAL -> 202 (review MINOR-5): the replay answers the request in its CURRENT state; another body -> 409; a second request under another key -> 409 CREDIT_APPROVAL_PENDING', async () => {
    const c = await f.customer({ credit_limit: '1000' });
    const order = await f.send('Cashier', f.dineIn(f.seventeen(), '1700.00'));
    const k = key();
    const pay = f.payment('1700.00', [f.credit('1700.00', c.id)], { credit_over_limit: 'REQUEST_APPROVAL' });
    const first = await f.payLater('Cashier', order.id, pay, k);
    expect([first.statusCode, first.json().credit_request.status, first.json().order.payment_state]).toEqual([202, 'PENDING', 'APPROVAL_PENDING']);
    const replay = await f.payLater('Cashier', order.id, pay, k);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().credit_request.status]).toEqual([202, 'true', 'PENDING']);
    expect((await f.payLater('Cashier', order.id, { ...pay, credit_note: 'please' }, k)).json().error).toBe('IDEMPOTENCY_CONFLICT');
    const second = await f.payLater('Cashier', order.id, pay);
    expect([second.statusCode, second.json().error, second.json().credit_request.id]).toEqual([409, 'CREDIT_APPROVAL_PENDING', first.json().credit_request.id]);
    await decide('Owner', first.json().credit_request.id, 'APPROVE');
    const later = await f.payLater('Cashier', order.id, pay, k);
    expect([later.statusCode, later.json().credit_request.status, later.json().order.payment_state]).toEqual([202, 'APPROVED', 'PAID']);
    expect(await h.count('SELECT count(*) AS n FROM pos_payment_request WHERE credit_request_id = $1', [first.json().credit_request.id])).toBe(1);
  });
});

describe('cash in / out, shift close and review (PKQ-06, PKQ-36, 8; plan point 7)', () => {
  it('cash in / out with a reason (retry-safe); never more out than the drawer; the cashier sees his figures; SHIFT_CHANGED after a collection; a difference needs a note', async () => {
    const shift = await shiftOf('Cashier2');
    const k = key();
    const cashIn = await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_IN', amount: '500', reason: 'change from bank' }, { 'idempotency-key': k });
    expect(cashIn.statusCode).toBe(201);
    const replay = await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_IN', amount: '500', reason: 'change from bank' }, { 'idempotency-key': k });
    expect([replay.statusCode, replay.headers['idempotent-replay']]).toEqual([201, 'true']);
    const drawer = Number(cashIn.json().figures.expected_cash);
    const tooMuch = await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_OUT', amount: String(drawer + 1), reason: 'to the safe' }, { 'idempotency-key': key() });
    expect([tooMuch.statusCode, tooMuch.json().error, Number(tooMuch.json().expected_cash)]).toEqual([409, 'CASH_OUT_EXCEEDS_DRAWER', drawer]);
    const out = (await h.ok('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_OUT', amount: '300', reason: 'gas cylinder' }, 201, { 'idempotency-key': key() })).json();
    expect(out.figures).toMatchObject({ cash_in: '500.00', cash_out: '300.00' });
    expect(out.cash_out_total).toBe('300.00');
    expect(out.entries[0]).toMatchObject({ kind: 'CASH_OUT', amount: '-300.00', reason: 'gas cylinder' });
    expect((await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_OUT', amount: '1', reason: 'x' }, { 'idempotency-key': key() })).statusCode).toBe(400);
    expect((await h.call('Cashier', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_IN', amount: '1', reason: 'abc' }, { 'idempotency-key': key() })).json().error).toBe('POS_SHIFT_NOT_FOUND');
    const seen = out.figures.expected_cash;
    const c = await f.customer();
    await f.paid('Cashier2', f.takeaway(f.burger(), '850.00', m.counter2), f.payment('850.00', [f.credit('850.00', c.id)]));
    await h.ok('Cashier2', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.cash, amount: '100', tendered: '100' }, 201, { 'idempotency-key': key() });
    const changed = await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: seen, expected_cash: seen });
    expect([changed.statusCode, changed.json().error, Number(changed.json().figures.expected_cash)]).toEqual([409, 'SHIFT_CHANGED', Number(seen) + 100]);
    const expected = changed.json().figures.expected_cash;
    const counted = (Number(expected) - 50).toFixed(2);
    const noNote = await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: counted, expected_cash: expected });
    expect([noNote.statusCode, noNote.json().error]).toEqual([400, 'CLOSE_NOTE_REQUIRED']);
    expect((await h.call('Cashier', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: counted, expected_cash: expected, note: 'x' })).json().error).toBe('POS_SHIFT_NOT_FOUND');
    const closed = (await h.ok('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: counted, expected_cash: expected, note: 'short, a note fell' }, 200)).json();
    expect(closed).toMatchObject({ status: 'CLOSED', expected_cash: expected, counted_cash: counted, cash_difference: '-50.00', close_note: 'short, a note fell',
      closed_by_name: 'Cashier2 Person', closed_by_id: h.users.Cashier2!.id, reviewed: false });
    const repeat = await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: counted, expected_cash: expected, note: 'again' });
    expect([repeat.statusCode, repeat.json().error, repeat.json().shift.status]).toEqual([409, 'SHIFT_NOT_OPEN', 'CLOSED']);
    // A closed shift takes no payment and no cash entry.
    expect((await f.payAndSend('Cashier2', f.takeaway(f.burger(), '850.00', m.counter2), f.payment('850.00', [f.cash('850.00')]))).json().error).toBe('NO_OPEN_SHIFT');
    expect((await h.call('Cashier2', 'POST', `/api/pos/shifts/${shift.id}/cash-entries`, { kind: 'CASH_IN', amount: '1', reason: 'abc' }, { 'idempotency-key': key() })).json().error).toBe('SHIFT_NOT_OPEN');
    const audits = (await h.admin.query(`SELECT action FROM pos_money_audit WHERE entity_id = $1 ORDER BY occurred_at`, [shift.id])).rows.map(r => r.action);
    expect(audits).toEqual(['OPEN', 'CASH_IN', 'CASH_OUT', 'CLOSE']);
  });

  it('review: a Manager, never the cashier nor the closer (403 OWN_SHIFT_REVIEW, MINOR-2), once; a Manager closes a shift left open and an Owner reviews it; the list shows cash_out_total and the not-reviewed count', async () => {
    const list = await h.call('Manager', 'GET', '/api/pos/shifts?status=CLOSED&reviewed=false');
    const closed = list.json().find((s: { cashier_name: string }) => s.cashier_name === 'Cashier2 Person');
    expect(closed).toMatchObject({ cash_out_total: '300.00', reviewed: false });
    expect(Number(list.headers['x-not-reviewed-count'])).toBeGreaterThanOrEqual(1);
    expect((await h.call('Cashier2', 'POST', `/api/pos/shifts/${closed.id}/review`, {})).statusCode).toBe(403);
    const reviewed = (await h.ok('Manager', 'POST', `/api/pos/shifts/${closed.id}/review`, { note: 'checked the drawer' }, 200)).json();
    expect(reviewed).toMatchObject({ reviewed: true, reviewed_by_name: 'Manager Person', review_note: 'checked the drawer' });
    const twice = await h.call('Manager2', 'POST', `/api/pos/shifts/${closed.id}/review`, {});
    expect([twice.statusCode, twice.json().error, twice.json().reviewed_by_name]).toEqual([409, 'SHIFT_ALREADY_REVIEWED', 'Manager Person']);
    // The Manager closes the open shift of Cashier2 (re-opened) left open; he cannot review it, the Owner can.
    await f.openShift('Cashier2', m.counter2, '0');
    const open = await shiftOf('Cashier2');
    expect((await h.call('Manager', 'POST', `/api/pos/shifts/${open.id}/review`, {})).json().error).toBe('SHIFT_NOT_CLOSED');
    const byManager = (await h.ok('Manager', 'POST', `/api/pos/shifts/${open.id}/close`, { counted_cash: '0', expected_cash: '0' }, 200)).json();
    expect(byManager).toMatchObject({ status: 'CLOSED', closed_by_name: 'Manager Person', cashier_name: 'Cashier2 Person' });
    const ownClose = await h.call('Manager', 'POST', `/api/pos/shifts/${open.id}/review`, {});
    expect([ownClose.statusCode, ownClose.json().error]).toEqual([403, 'OWN_SHIFT_REVIEW']);
    await h.ok('Owner', 'POST', `/api/pos/shifts/${open.id}/review`, {}, 200);
    expect((await h.call('Cashier', 'GET', '/api/pos/shifts')).statusCode).toBe(403);
    expect((await h.call('Cashier', 'GET', `/api/pos/shifts/${open.id}`)).json().error).toBe('POS_SHIFT_NOT_FOUND');
    expect((await h.ok('Manager', 'GET', `/api/pos/shifts/${open.id}`)).json().id).toBe(open.id);
    await f.openShift('Cashier2', m.counter2, '1000');
  });
});

describe('day close (6.11, 8.5)', () => {
  it('refused with an unpaid order and open shifts (all three lists in every answer); allowed after Done -> paid -> shifts closed', async () => {
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id;
    const unpaid = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    const refused = await h.call('Owner', 'POST', `/api/pos/days/${day}/close`, {});
    expect(refused.json().error).toBe('DAY_HAS_OPEN_ORDERS');
    expect(Object.keys(refused.json().blockers).sort()).toEqual(['due_orders', 'open_orders', 'open_shifts', 'open_spares', 'pending_approvals', 'riders_out', 'unpaid_orders']);
    const notDone = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [day])).rows.map(r => r.id);
    for (const id of notDone) await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    const unpaidAnswer = (await h.call('Owner', 'POST', `/api/pos/days/${day}/close`, {})).json();
    expect(unpaidAnswer.error).toBe('DAY_HAS_UNPAID_ORDERS');
    expect(unpaidAnswer.blockers.unpaid_orders.orders.map((o: { id: string }) => o.id)).toContain(unpaid.id);
    expect(unpaidAnswer.blockers.open_shifts.length).toBeGreaterThan(0);
    expect((await h.ok('Cashier', 'GET', '/api/pos/start')).json().unpaid_count).toBe(unpaidAnswer.blockers.unpaid_orders.count);
    const rest = (await h.admin.query(`SELECT id, items_total::text AS t FROM pos_order WHERE business_day_id = $1 AND paid_at IS NULL`, [day])).rows;
    for (const order of rest) expect((await f.payLater('Cashier', order.id, f.payment(order.t, [f.cash(order.t)]))).statusCode).toBe(201);
    const shifts = (await h.call('Owner', 'POST', `/api/pos/days/${day}/close`, {})).json();
    expect(shifts.error).toBe('DAY_HAS_OPEN_SHIFTS');
    expect(shifts.blockers.unpaid_orders.count).toBe(0);
    for (const who of ['Cashier', 'Cashier2', 'Manager']) await f.closeOwnShift(who);
    expect((await h.ok('Owner', 'POST', `/api/pos/days/${day}/close`, {}, 200)).json().status).toBe('CLOSED');
  });

  it('review MINOR-6: an order left unpaid in a day closed under POS-2 -> pay later 409 ORDER_DAY_CLOSED, nothing written', async () => {
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    await f.openShift('Cashier', m.counter, '0');
    const old = await f.send('Cashier', f.takeaway(f.burger(), '850.00'));
    // A POS-2-style close (orders left unpaid; POS-2 allowed it): the schema owner closes the day past the POS-3 guard.
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(`UPDATE pos_shift SET status = 'CLOSED', expected_cash = 0, counted_cash = 0, cash_difference = 0, closed_by = cashier_id, closed_at = now()
                          WHERE status = 'OPEN'`);
      await client.query(`UPDATE pos_order SET kitchen_status = 'DONE', ready_at = now(), done_at = now(), done_by = taken_by WHERE id = $1`, [old.id]);
      await client.query(`UPDATE pos_business_day SET status = 'CLOSED', closed_at = now(), closed_by = opened_by WHERE status = 'OPEN'`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    await f.openShift('Cashier', m.counter, '0');
    const before = await counts();
    const refused = await f.payLater('Cashier', old.id, f.payment('850.00', [f.cash('850.00')]));
    expect([refused.statusCode, refused.json().error, refused.json().business_date]).toEqual([409, 'ORDER_DAY_CLOSED', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]);
    expect(await counts()).toEqual(before);
  });
});

describe('permissions, branches and department screens (4, 14.2)', () => {
  const ID = '00000000-0000-4000-8000-00000000abcd';
  const routes: [string, string, unknown?][] = [
    ['POST', '/api/pos/orders/pay-and-send', {}], ['POST', `/api/pos/orders/${ID}/payments`, {}], ['GET', '/api/pos/orders/unpaid'],
    ['GET', `/api/pos/orders/${ID}/bill`], ['GET', `/api/pos/bills/${ID}`], ['POST', `/api/pos/bills/${ID}/reprint`, {}],
    ['POST', '/api/pos/shifts', {}], ['GET', '/api/pos/shifts/current'], ['GET', '/api/pos/shifts'], ['GET', `/api/pos/shifts/${ID}`],
    ['POST', `/api/pos/shifts/${ID}/cash-entries`, {}], ['POST', `/api/pos/shifts/${ID}/close`, {}], ['POST', `/api/pos/shifts/${ID}/review`, {}],
    ['GET', '/api/pos/customers'], ['POST', '/api/pos/customers', {}], ['GET', `/api/pos/customers/${ID}`], ['PATCH', `/api/pos/customers/${ID}`, {}],
    ['GET', `/api/pos/customers/${ID}/ledger`], ['POST', `/api/pos/customers/${ID}/opening-balance`, {}], ['POST', `/api/pos/customers/${ID}/collections`, {}],
    ['GET', '/api/pos/bill-settings'], ['PUT', '/api/pos/bill-settings', {}], ['GET', '/api/pos/payment-methods'], ['POST', '/api/pos/payment-methods', {}],
    ['PATCH', `/api/pos/payment-methods/${ID}`, {}], ['GET', '/api/pos/credit-requests'], ['GET', `/api/pos/credit-requests/${ID}`],
    ['POST', `/api/pos/credit-requests/${ID}/decision`, {}], ['POST', `/api/pos/credit-requests/${ID}/withdraw`, {}],
  ];

  it('a Store Keeper and a Kitchen user (no POS-3 code) get 403 on every new route; a department screen is refused by the route guard', async () => {
    const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: `Kitchen ${randomUUID().slice(0, 6)}`, location_type: 'KITCHEN' })).json().id;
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
    // KDS_TICKET carries no money: the department board is unchanged.
    const board = (await h.ok('PizzaScreen', 'GET', '/api/kds/board')).json();
    expect(JSON.stringify(board)).not.toMatch(/payment_state|total|price|bill/);
  });

  it('another branch: every :id route answers 404', async () => {
    await h.addUser('Other', 'MANAGER', { branch: 'branch-two' });
    const order = await f.paid('Cashier', f.takeaway(f.burger(), '850.00'), f.payment('850.00', [f.cash('850.00')]));
    const c = await f.customer();
    const shift = await shiftOf('Cashier');
    const { body } = await (async () => {
      const big = await f.customer({ credit_limit: '0' });
      const response = await f.payAndSend('Cashier', f.takeaway(f.burger(), '850.00'),
        f.payment('850.00', [f.credit('850.00', big.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
      return { body: response.json() };
    })();
    const ids: [string, string, unknown?][] = [
      ['POST', `/api/pos/orders/${order.order.id}/payments`, f.payment('850.00', [f.cash('850.00')])], ['GET', `/api/pos/orders/${order.order.id}/bill`],
      ['GET', `/api/pos/bills/${order.bill.id}`], ['POST', `/api/pos/bills/${order.bill.id}/reprint`, {}], ['GET', `/api/pos/shifts/${shift.id}`],
      ['POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: '0', expected_cash: '0' }], ['POST', `/api/pos/shifts/${shift.id}/review`, {}],
      ['GET', `/api/pos/customers/${c.id}`], ['PATCH', `/api/pos/customers/${c.id}`, { credit_limit: '5' }], ['GET', `/api/pos/customers/${c.id}/ledger`],
      ['POST', `/api/pos/customers/${c.id}/opening-balance`, { amount: '1', note: 'abc' }], ['PATCH', `/api/pos/payment-methods/${methods.card}`, { sort_order: 5 }],
      ['GET', `/api/pos/credit-requests/${body.credit_request.id}`], ['POST', `/api/pos/credit-requests/${body.credit_request.id}/decision`, { decision: 'APPROVE' }],
    ];
    for (const [method, url, payload] of ids) {
      const response = await h.call('Other', method as 'GET', url, payload, { 'idempotency-key': key() });
      expect({ url, status: response.statusCode }).toEqual({ url, status: 404 });
    }
    expect((await h.call('Other', 'POST', `/api/pos/customers/${c.id}/collections`, { method_id: methods.card, amount: '1' }, { 'idempotency-key': key() })).statusCode)
      .toBe(400);  // the method is another branch's: unknown here (400), never this branch's customer
    await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${body.credit_request.id}/withdraw`, {}, 200);
    await f.payLater('Cashier', body.order.id, f.payment('850.00', [f.cash('850.00')]));
  });
});
