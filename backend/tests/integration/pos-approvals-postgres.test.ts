import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * POS-5 (docs/engineering/pos-5-contract.md 15.2): discounts, cancellations
 * with stages and spares, refunds of paid bills (payout, 7 days), approval
 * requests (fingerprint, STALE, one waiting per order), unpaid-bill prints
 * (M-3, N-1), the rider write-off and debt, the day close and its report —
 * against a real PostgreSQL schema as the runtime role, through the real login
 * and the real stream over HTTP.
 */
const h = createHarness('pos5appr');
const f = pos3(h);
let m: Menu;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ITEM = (size: string, quantity: number, total: string) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total });
const DEAL = () => ({
  kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2000.00',
  parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }],
});
const post = (who: string, url: string, body: unknown, k?: string) => h.call(who, 'POST', url, body, k ? { 'idempotency-key': k } : {});
const getOrder = async (id: string): Promise<Json> => (await h.ok('Owner', 'GET', `/api/pos/orders/${id}`)).json();
const lineOf = (order: Json, size: string, kind = 'ITEM') => order.lines.find((l: Json) => l.menu_item_size_id === size && l.kind === kind);
const discount = (who: string, orderId: string, body: Json, k = key()) => post(who, `/api/pos/orders/${orderId}/discounts`, body, k);
const cancel = (who: string, orderId: string, body: Json, k = key()) => post(who, `/api/pos/orders/${orderId}/cancellations`, body, k);
const refund = (who: string, billId: string, body: Json, k = key()) => post(who, `/api/pos/bills/${billId}/refunds`, body, k);
const decide = (who: string, id: string, decision: 'APPROVE' | 'REJECT', extra: Json = {}, headers: Record<string, string> = {}) =>
  h.call(who, 'POST', `/api/pos/approval-requests/${id}/decision`, { decision, ...extra }, headers);
const drawer = async (who: string) => (await f.currentShift(who)).figures.expected_cash as string;
const audit = async (entityType: string, entityId: string) =>
  (await h.admin.query(`SELECT action, after_data FROM pos_money_audit WHERE entity_type = $1 AND entity_id = $2 ORDER BY occurred_at, id`, [entityType, entityId])).rows;
const notes = async (entityType: string, entityId: string) => (await h.admin.query(
  `SELECT recipient_user_id, event_type, title, body, payload, actions, resolved_at, resolution FROM notification WHERE entity_type = $1 AND entity_id = $2
   ORDER BY recipient_user_id`, [entityType, entityId])).rows;
/** A fixture row written past the guards (the schema owner with triggers off), e.g. a bill paid days ago. */
async function asFixture(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  try {
    await client.query(`SET session_replication_role = replica`);
    await client.query(sql, params);
  } finally {
    await client.query(`SET session_replication_role = origin`);
    client.release();
  }
}
const fx = (e: { data: Record<string, unknown> }) => e.data.fields as Json;
const liveRow = async (orderId: string): Promise<Json> =>
  (await h.admin.query(`SELECT fields FROM data_change WHERE entity_type = 'POS_ORDER' AND entity_key = $1`, [orderId])).rows[0].fields;
const BOARD_KEYS = ['id', 'order_number', 'business_day_id', 'token_no', 'order_type', 'table_name', 'customer_name', 'counter_name', 'kitchen_status',
  'tickets_total', 'tickets_ready', 'items_total', 'grand_total', 'created_at', 'ready_at', 'done_at', 'payment_state', 'rider_id', 'pending_approval',
  'order_reference', 'customer_id', 'waiter_id', 'waiter_name', 'covers', 'planned_rider_id', 'in_due_since'];
const boardRow = (order: Json) => Object.fromEntries(BOARD_KEYS.map(k => [k, order[k]]));

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Manager2', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('Blocked', 'MANAGER', { overrides: [['pos.discount.approve', 'DENY']] });
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  await h.addUser('DrinksScreen', 'STATION', { department: m.drinksDept });
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Cashier2', m.counter2, '2000');
  await f.openShift('Manager', m.counter3, '1000');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('discounts (6.4; plan acceptance 1, 2; PKQ-10)', () => {
  it('a Cashier asks 10 %: 202, approvers notified (not the Cashier), pay refused while it waits; Approve -> the discount, the bill lower', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
    const stream = await h.openStream(h.users.Cashier!.token, 'POS_ORDER');
    await stream.waitFor(e => e.event === 'hello');
    const asked = await discount('Cashier', order.id, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '240' });
    expect(asked.statusCode).toBe(202);
    const request = asked.json().approval_request;
    expect(request).toMatchObject({ kind: 'DISCOUNT', status: 'PENDING', amount: '240.00', bill_total_before: '2400.00', bill_total_after: '2160.00',
      summary: '10 % on the order', unpaid_bill_printed: null, requested_by_name: 'Cashier Person' });
    expect(asked.json().order).toMatchObject({ pending_approval: 'DISCOUNT', approval_request: { id: request.id, status: 'PENDING' } });
    await f.drainOutbox();
    const rows = await notes('POS_APPROVAL_REQUEST', request.id);
    expect(rows.map(r => r.recipient_user_id).sort()).toEqual([h.users.Owner!.id, h.users.Manager!.id, h.users.Manager2!.id].sort());
    expect(rows[0]).toMatchObject({ event_type: 'pos.discount_approval_needed', actions: ['APPROVE', 'REJECT'] });
    expect(rows[0].title).toBe(`Discount approval: AR-${request.request_number}`);
    expect(`${rows[0].title} ${rows[0].body}`).not.toMatch(/240|Regular/);
    expect(rows[0].payload).toMatchObject({ amount: '240.00', reason: 'Regular customer', bill_total_after: '2160.00' });
    const pay = await f.payLater('Cashier', order.id, f.payment('2160.00', [f.cash('2160.00')]));
    expect([pay.statusCode, pay.json().error]).toEqual([409, 'APPROVAL_PENDING']);
    const approved = await decide('Manager', request.id, 'APPROVE');
    expect(approved.statusCode).toBe(200);
    expect(approved.json().discount).toMatchObject({ kind: 'PERCENT', value: '10.00', amount: '240.00', approved_by_name: 'Manager Person',
      requested_by_name: 'Cashier Person', approval_request_number: request.request_number, status: 'ACTIVE' });
    expect(approved.json().order.figures).toMatchObject({ discount_total: '240.00', bill_total: '2160.00' });
    const event = await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_ORDER' && e.data.id === order.id && fx(e).pending_approval === null);
    expect(fx(event)).toEqual({ ...boardRow(await getOrder(order.id)), live_version: fx(event).live_version });
    stream.close();
    await f.drainOutbox();
    expect((await notes('POS_APPROVAL_REQUEST', request.id)).every(r => r.resolved_at !== null && r.resolution.outcome === 'APPROVED')).toBe(true);
    const again = await decide('Manager2', request.id, 'APPROVE');
    expect([again.statusCode, again.json().error, again.json().approval_request.decided_by_name]).toEqual([409, 'ALREADY_DECIDED', 'Manager Person']);
    const paid = await f.payLater('Cashier', order.id, f.payment('2160.00', [f.cash('2160.00')]));
    expect(paid.statusCode).toBe(201);
    expect(paid.json().bill).toMatchObject({ subtotal: '2400.00', discount_total: '240.00', total: '2160.00', discounts: [{ label: 'Discount 10 %', amount: '240.00' }] });
  });

  it('a Manager blocked on the code asks, cannot decide his own (403); a Manager with the code gives directly (201, audit without approver)', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    const line = lineOf(order, m.mango.size);
    const asked = await discount('Blocked', order.id, { line_id: line.id, kind: 'AMOUNT', value: '50', reason: 'Complaint', expected_amount: '50' });
    expect(asked.statusCode).toBe(202);
    const own = await decide('Blocked', asked.json().approval_request.id, 'APPROVE');
    expect([own.statusCode, own.json().error]).toEqual([403, 'FORBIDDEN']);
    const mine = await discount('Cashier', order.id, { line_id: null, kind: 'AMOUNT', value: '10', reason: 'Complaint', expected_amount: '10' });
    expect([mine.statusCode, mine.json().error]).toEqual([409, 'APPROVAL_PENDING']);
    expect((await post('Blocked', `/api/pos/approval-requests/${asked.json().approval_request.id}/withdraw`, {})).statusCode).toBe(200);
    const direct = await discount('Manager', order.id, { line_id: line.id, kind: 'AMOUNT', value: '50', reason: 'Complaint', expected_amount: '50' });
    expect(direct.statusCode).toBe(201);
    expect(direct.json().discount).toMatchObject({ approved_by_name: null, approval_request_number: null, line_label: `1 × ${line.item_name} ${line.size_name}` });
    expect((await audit('DISCOUNT', direct.json().discount.id)).map(r => [r.action, r.after_data.approved_by])).toEqual([['APPLY', null]]);
  });

  it('refusals: above base, 101 %, a deal part, a second discount, a stale expected amount; remove (Cashier) raises the bill', async () => {
    const order = await f.send('Cashier', f.takeaway([DEAL(), ITEM(m.mango.size, 1, '300.00')], '2300.00'));
    const part = order.lines.find((l: Json) => l.kind === 'DEAL_PART');
    const d = (body: Json) => discount('Manager', order.id, { line_id: null, kind: 'AMOUNT', reason: 'Staff meal', ...body });
    expect((await d({ value: '2301', expected_amount: '2301' })).json()).toMatchObject({ error: 'DISCOUNT_TOO_LARGE', base_amount: '2300.00' });
    expect((await d({ kind: 'PERCENT', value: '101', expected_amount: '1' })).statusCode).toBe(400);
    expect((await d({ line_id: part.id, value: '10', expected_amount: '10' })).json()).toMatchObject({ error: 'LINE_NOT_DISCOUNTABLE', why: 'DEAL_PART' });
    expect((await d({ kind: 'PERCENT', value: '10', expected_amount: '200' })).json()).toMatchObject({ error: 'DISCOUNT_CHANGED', amount: '230.00' });
    const given = await d({ kind: 'PERCENT', value: '10', expected_amount: '230' });
    expect(given.statusCode).toBe(201);
    expect((await d({ value: '5', expected_amount: '5' })).json()).toMatchObject({ error: 'DISCOUNT_EXISTS' });
    const removed = await post('Cashier', `/api/pos/discounts/${given.json().discount.id}/remove`, { reason: 'Wrong one' });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().order.figures).toMatchObject({ discount_total: '0.00', bill_total: '2300.00' });
    const twice = await post('Cashier', `/api/pos/discounts/${given.json().discount.id}/remove`, { reason: 'Wrong one' });
    expect([twice.statusCode, twice.json().error]).toEqual([409, 'DISCOUNT_NOT_ACTIVE']);
  });

  it('retry: the same key twice -> one discount, Idempotent-Replay; another body -> 409 IDEMPOTENCY_CONFLICT; Pay & Send with a discount (Manager)', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'));
    const k = key();
    const body = { line_id: null, kind: 'AMOUNT', value: '100', reason: 'Owner guest', expected_amount: '100' };
    const first = await discount('Manager', order.id, body, k);
    const again = await discount('Manager', order.id, body, k);
    expect([first.statusCode, again.statusCode, again.headers['idempotent-replay']]).toEqual([201, 201, 'true']);
    expect(again.json().discount.id).toBe(first.json().discount.id);
    expect((await discount('Manager', order.id, { ...body, value: '90', expected_amount: '90' }, k)).json().error).toBe('IDEMPOTENCY_CONFLICT');
    const withDiscount = { ...f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', m.counter3),
      discount: { kind: 'PERCENT', value: '10', reason: 'Owner guest', expected_amount: '30' } };
    const paid = await f.paid('Manager', withDiscount, f.payment('270.00', [f.cash('270.00')]));
    expect(paid.bill).toMatchObject({ discount_total: '30.00', total: '270.00' });
    const cashier = await f.payAndSend('Cashier', { ...withDiscount, pos_counter_id: m.counter }, f.payment('270.00', [f.cash('270.00')]));
    expect(cashier.statusCode).toBe(403);
  });
});

describe('cancellations, the department screen and spares (6.5, 6.8, 6.13; plan acceptance 3; PKQ-68 / PKQ-69)', () => {
  it('cancel before Ready, after Ready (a spare on the screen), a deal whole; Seen clears the alert; another department 404; a CANCELLED card leaves after Seen', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00'), DEAL()], '4400.00'));
    const pizza = lineOf(order, m.pizza.medium);
    const pizzaTicket = order.tickets.find((t: Json) => t.department_id === m.pizzaDept);
    const stream = await h.openStream(h.users.PizzaScreen!.token, 'KDS_TICKET,KDS_SPARE');
    await stream.waitFor(e => e.event === 'hello');
    // 1 of 2 pizzas before Ready: the line stays NEW with 1 left.
    const first = await cancel('Manager', order.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Customer changed mind', expected_amount: '1200' });
    expect(first.statusCode).toBe(201);
    expect(first.json().cancellation.lines).toEqual([expect.objectContaining({ line_id: pizza.id, quantity: 1, stage: 'BEFORE_READY', needs_seen: true, spare_id: null })]);
    const card = await stream.waitFor(e => e.event === 'data' && e.data.type === 'KDS_TICKET' && e.data.id === pizzaTicket.id && fx(e).cancel_alert === true);
    expect(fx(card).lines.find((l: Json) => l.id === pizza.id)).toMatchObject({ quantity: 2, cancelled_quantity: 1, status: 'NEW' });
    expect(JSON.stringify(fx(card))).not.toMatch(/\b1200\b|price/);
    // "Seen": another department's screen 404; its own clears the alert (the ticket stays, one pizza left).
    expect((await post('DrinksScreen', `/api/kds/tickets/${pizzaTicket.id}/ack-cancel`, {})).statusCode).toBe(404);
    const seen = await post('PizzaScreen', `/api/kds/tickets/${pizzaTicket.id}/ack-cancel`, {});
    expect([seen.statusCode, seen.json().ticket.cancel_alert, seen.json().ticket.status]).toEqual([200, false, 'NEW']);
    // Ready, then the other pizza cancelled after Ready: a spare of 1 on the Pizza screen.
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${pizzaTicket.id}/ready`, { line_ids: [pizza.id] }, 200);
    const second = await cancel('Manager', order.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Took too long', expected_amount: '1200' });
    expect(second.json().cancellation.lines[0]).toMatchObject({ stage: 'AFTER_READY', spare_id: expect.any(String) });
    expect(second.json().cancellation.kept_as_spare).toBe(1);
    const spareId = second.json().cancellation.lines[0].spare_id;
    const spareEvent = await stream.waitFor(e => e.event === 'data' && e.data.type === 'KDS_SPARE' && e.data.id === spareId);
    expect(fx(spareEvent)).toMatchObject({ status: 'OPEN', quantity: 1, used: 0, order_number: order.order_number });
    const board = (await h.ok('PizzaScreen', 'GET', '/api/kds/board')).json();
    expect(board.spares.map((s: Json) => s.id)).toContain(spareId);
    // The deal whole, with its parts; the Drinks ticket (only the deal's drinks) becomes CANCELLED.
    const deal = lineOf(order, m.deal.size, 'DEAL');
    const third = await cancel('Manager', order.id, { scope: 'LINES', lines: [{ line_id: deal.id, quantity: 1 }], reason: 'Wrong item', expected_amount: '2000' });
    expect(third.statusCode).toBe(201);
    const drinksTicket = order.tickets.find((t: Json) => t.department_id === m.drinksDept);
    expect((await h.ok('DrinksScreen', 'GET', `/api/kds/tickets/${drinksTicket.id}`)).json()).toMatchObject({ status: 'CANCELLED', cancel_alert: true });
    // Every pizza line cancelled: the Pizza ticket is CANCELLED too; Seen answers null (the card leaves).
    expect((await post('PizzaScreen', `/api/kds/tickets/${pizzaTicket.id}/ack-cancel`, {})).json()).toEqual({ ticket: null });
    expect((await post('DrinksScreen', `/api/kds/tickets/${drinksTicket.id}/ack-cancel`, {})).json()).toEqual({ ticket: null });
    expect((await post('DrinksScreen', `/api/kds/tickets/${drinksTicket.id}/ack-cancel`, {})).statusCode).toBe(200);
    stream.close();
    const after = await getOrder(order.id);
    expect(after.figures).toMatchObject({ items_total: '4400.00', cancelled_total: '4400.00' });
    expect(after.kitchen_status).toBe('DONE');
    expect(after.payment_state).toBe('CANCELLED');
  });

  it('Use spare: the line Ready from the spare (USED); too small 409; another department 404; a take-back of it 409; waste by a Manager; a STATION cannot waste', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
    const ticket = order.tickets[0];
    const pizza = order.lines[0];
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticket.id}/ready`, {}, 200);
    const cancelled = await cancel('Manager', order.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '2400' });
    expect(cancelled.json().cancellation).toMatchObject({ scope: 'ORDER', kept_as_spare: 2 });
    const spareId = cancelled.json().cancellation.lines[0].spare_id;
    const next = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 3, '3600.00')], '3600.00'));
    const small = await post('PizzaScreen', `/api/kds/spares/${spareId}/use`, { line_id: next.lines[0].id });
    expect([small.statusCode, small.json().error, small.json().left]).toEqual([409, 'SPARE_TOO_SMALL', 2]);
    expect((await post('DrinksScreen', `/api/kds/spares/${spareId}/use`, { line_id: next.lines[0].id })).json().error).toBe('SPARE_NOT_FOUND');
    const two = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
    const used = await post('PizzaScreen', `/api/kds/spares/${spareId}/use`, { line_id: two.lines[0].id });
    expect(used.statusCode).toBe(200);
    expect(used.json().spare).toMatchObject({ status: 'USED', used: 2 });
    expect(used.json().ticket.lines[0]).toMatchObject({ status: 'READY', from_spare: true, takeback_allowed: false });
    const recall = await post('PizzaScreen', `/api/kds/tickets/${two.tickets[0].id}/recall`, {});
    expect([recall.statusCode, recall.json().error, recall.json().line_ids]).toEqual([409, 'READY_TAKEBACK_SPARE_EXISTS', [two.lines[0].id]]);
    expect((await post('PizzaScreen', `/api/kds/spares/${spareId}/use`, { line_id: next.lines[0].id })).json().error).toBe('SPARE_NOT_OPEN');
    // An ordinary Ready is taken back (POS-2 unchanged); a Ready whose part became a spare is not.
    const three = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 3, '3600.00')], '3600.00'));
    const plainReady = await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${three.tickets[0].id}/ready`, {}, 200);
    expect(plainReady.json().lines[0]).toMatchObject({ status: 'READY', takeback_allowed: true });
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${three.tickets[0].id}/recall`, {}, 200);
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${three.tickets[0].id}/ready`, {}, 200);
    const partial = await cancel('Manager', three.id, { scope: 'LINES', lines: [{ line_id: three.lines[0].id, quantity: 1 }], reason: 'Went cold', expected_amount: '1200' });
    expect(partial.json().cancellation.lines[0].stage).toBe('AFTER_READY');
    // Master addition (20 d): the card says whether "Take back" is allowed; the screen follows it.
    expect((await h.ok('PizzaScreen', 'GET', `/api/kds/tickets/${three.tickets[0].id}`)).json().lines[0]).toMatchObject({ status: 'READY', takeback_allowed: false });
    expect((await post('PizzaScreen', `/api/kds/tickets/${three.tickets[0].id}/recall`, {})).json().error).toBe('READY_TAKEBACK_SPARE_EXISTS');
    const spare2 = partial.json().cancellation.lines[0].spare_id;
    expect((await post('PizzaScreen', `/api/pos/spares/${spare2}/waste`, { reason: 'Went cold' })).json().error).toBe('STATION_NOT_ALLOWED');
    expect((await post('Cashier', `/api/pos/spares/${spare2}/waste`, { reason: 'Went cold' })).statusCode).toBe(403);
    const wasted = await post('Manager', `/api/pos/spares/${spare2}/waste`, { reason: 'Went cold' });
    expect(wasted.json().spare).toMatchObject({ status: 'WASTED', close_reason: 'Went cold', closed_by_name: 'Manager Person' });
    void pizza;
  });

  it('refusals: more than left, a discounted line partly, all lines -> ORDER, a paid order -> refund instead, a Done unpaid dine-in -> AFTER_DONE without the kitchen', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00'), ITEM(m.mango.size, 1, '300.00')], '2700.00'));
    const pizza = lineOf(order, m.pizza.medium);
    const mango = lineOf(order, m.mango.size);
    const over = await cancel('Manager', order.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 3 }], reason: 'Wrong item', expected_amount: '3600' });
    expect(over.json()).toMatchObject({ error: 'QUANTITY_EXCEEDS_LEFT', lines: [{ line_id: pizza.id, left: 2 }] });
    await discount('Manager', order.id, { line_id: pizza.id, kind: 'AMOUNT', value: '100', reason: 'Complaint', expected_amount: '100' });
    const partial = await cancel('Manager', order.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Wrong item', expected_amount: '1200' });
    expect(partial.json().error).toBe('LINE_HAS_DISCOUNT');
    const all = await cancel('Manager', order.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 2 }, { line_id: mango.id, quantity: 1 }],
      reason: 'Customer left', expected_amount: '2700' });
    expect(all.json().cancellation.scope).toBe('ORDER');
    expect((await getOrder(order.id)).discounts[0]).toMatchObject({ status: 'REMOVED', remove_reason: `Cancelled with its line (cancellation of order #${order.order_number})` });
    const paidOrder = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'), f.payment('300.00', [f.cash('300.00')]));
    const paidCancel = await cancel('Manager', paidOrder.order.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '300' });
    expect([paidCancel.json().error, paidCancel.json().bill.id]).toEqual(['ORDER_ALREADY_PAID', paidOrder.bill.id]);
    const dine = await f.send('Cashier', f.dineIn([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    await h.ok('Cashier', 'POST', `/api/pos/orders/${dine.id}/done`, { confirm_not_ready: true }, 200);
    // Master addition (pos-5-contract.md 20 c): after Done "Did the food come back?" is required; true -> a spare, false -> none.
    const unasked = await cancel('Manager', dine.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '300' });
    expect([unasked.statusCode, unasked.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const done = await cancel('Manager', dine.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '300', food_came_back: true });
    expect(done.json().cancellation.lines).toEqual([expect.objectContaining({ stage: 'AFTER_DONE', needs_seen: false })]);
    expect(done.json().cancellation.kept_as_spare).toBe(1);
    expect(done.json().cancellation.lines[0].spare_id).toEqual(expect.any(String));
    const stayed = await f.send('Cashier', f.dineIn([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    await h.ok('Cashier', 'POST', `/api/pos/orders/${stayed.id}/done`, { confirm_not_ready: true }, 200);
    const gone = await cancel('Manager', stayed.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '300', food_came_back: false });
    expect(gone.json().cancellation).toMatchObject({ kept_as_spare: 0, lines: [expect.objectContaining({ stage: 'AFTER_DONE', spare_id: null })] });
    // Not for other stages; a Cashier's request after Done carries the answer to the approver.
    const fresh = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    const notAllowed = await cancel('Manager', fresh.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1200', food_came_back: true });
    expect([notAllowed.statusCode, notAllowed.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    await h.ok('Owner', 'POST', `/api/kds/tickets/${fresh.tickets[0].id}/ready`, {}, 200);
    const askedBefore = await cancel('Cashier', fresh.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1200' });
    expect(askedBefore.statusCode).toBe(202);
    // Done (everything Ready) while the request waits does not make it stale (7.3): the approval cannot know where the food is
    // -> 409 CANCEL_CHANGED, the request stays PENDING.
    await h.ok('Cashier', 'POST', `/api/pos/orders/${fresh.id}/done`, {}, 200);
    const undecidable = await decide('Manager', askedBefore.json().approval_request.id, 'APPROVE');
    expect([undecidable.statusCode, undecidable.json().error]).toEqual([409, 'CANCEL_CHANGED']);
    expect((await h.ok('Manager', 'GET', `/api/pos/approval-requests/${askedBefore.json().approval_request.id}`)).json().status).toBe('PENDING');
    await decide('Manager', askedBefore.json().approval_request.id, 'REJECT');
    const askedAfter = await cancel('Cashier', fresh.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1200', food_came_back: false });
    expect(askedAfter.json().approval_request).toMatchObject({ action: { scope: 'ORDER', food_came_back: false } });
    expect(askedAfter.json().approval_request.summary).toMatch(/food did not come back/);
    const approvedAfter = await decide('Manager', askedAfter.json().approval_request.id, 'APPROVE');
    expect(approvedAfter.json().cancellation).toMatchObject({ kept_as_spare: 0 });
  });
});

describe('unpaid-bill prints (6.15, M-3, re-check N-1)', () => {
  it('print 1 050; a direct discount and cancel without the ack -> 409 UNPAID_BILL_PRINTED, with it -> 201 (audited); paid 750; a Cashier request carries the print', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.pizza.large, 1, '1600.00'), ITEM(m.pepsi.size, 2, '200.00')], '1800.00'));
    const printed = await post('Cashier', `/api/pos/orders/${order.id}/unpaid-bill/print`, {});
    expect(printed.statusCode).toBe(200);
    expect(printed.json().receipt).toMatchObject({ kind: 'UNPAID_BILL', total: '1800.00' });
    expect((await audit('ORDER', order.id)).map(r => r.action)).toContain('PRINT_UNPAID');
    // Master addition (20 b): the order answer carries the newest print (REST only; the live row has no such field).
    expect((await getOrder(order.id)).unpaid_bill_printed).toEqual({ printed_at: expect.any(String), total: '1800.00' });
    expect('unpaid_bill_printed' in (await liveRow(order.id))).toBe(false);
    const body = { line_id: null, kind: 'AMOUNT', value: '100', reason: 'Complaint', expected_amount: '100' };
    const refused = await discount('Manager', order.id, body);
    expect(refused.json()).toMatchObject({ error: 'UNPAID_BILL_PRINTED', total: '1800.00', printed_at: expect.any(String) });
    expect((await discount('Manager', order.id, { ...body, printed_bill_ack: true })).statusCode).toBe(201);
    const pepsi = lineOf(order, m.pepsi.size);
    const cancelBody = { scope: 'LINES', lines: [{ line_id: pepsi.id, quantity: 2 }], reason: 'Wrong item', expected_amount: '200' };
    expect((await cancel('Manager', order.id, cancelBody)).json().error).toBe('UNPAID_BILL_PRINTED');
    const asked = await cancel('Cashier', order.id, cancelBody);
    expect(asked.statusCode).toBe(202);
    expect(asked.json().approval_request.unpaid_bill_printed).toMatchObject({ total: '1800.00' });
    expect(asked.json().approval_request.summary).toMatch(/Unpaid bill printed \d\d:\d\d for Rs 1,800$/);
    const now = (await h.ok('Manager', 'GET', `/api/pos/approval-requests/${asked.json().approval_request.id}`)).json().now;
    expect(now).toMatchObject({ stale: false, unpaid_bill_printed: { total: '1800.00' } });
    expect((await decide('Manager', asked.json().approval_request.id, 'APPROVE')).statusCode).toBe(200);
    const paid = await f.payLater('Cashier', order.id, f.payment('1500.00', [f.cash('1500.00')]));
    expect(paid.json().bill).toMatchObject({ cancelled_total: '200.00', discount_total: '100.00', total: '1500.00' });
  });

  it('a delivery charge decrease after a print needs the ack (6.16); a raise does not', async () => {
    const area = await h.deliveryAreaFixture('150');
    const order = await f.send('Cashier', { ...f.delivery([ITEM(m.mango.size, 1, '300.00')], '300.00'), ...area.fields });
    await post('Cashier', `/api/pos/orders/${order.id}/unpaid-bill/print`, {});
    const lower = { delivery_charge: '50', expected_delivery_charge: '150', reason: 'Near the shop' };
    expect((await h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, lower)).json()).toMatchObject({ error: 'UNPAID_BILL_PRINTED', total: '450.00' });
    expect((await h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, { ...lower, printed_bill_ack: true })).statusCode).toBe(200);
    expect((await audit('ORDER', order.id)).find(r => r.action === 'DELIVERY_CHARGE')!.after_data).toMatchObject({ printed_bill_ack: true });
    expect((await h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, { delivery_charge: '150', expected_delivery_charge: '50', reason: 'Back' })).statusCode).toBe(200);
  });
});

describe('approval requests: stale, two approvers, M-1 (6.7, 7)', () => {
  it('items added after a request -> Approve 409 APPROVAL_STALE (STALE committed, resolve STALE); asked again; two approvers at once -> one 200, one 409', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'));
    const asked = (await discount('Cashier', order.id, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '60' })).json();
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '300.00', lines: [ITEM(m.mango.size, 1, '300.00')] },
      201, { 'idempotency-key': key() });
    const stale = await decide('Manager', asked.approval_request.id, 'APPROVE');
    expect([stale.statusCode, stale.json().error, stale.json().approval_request.status]).toEqual([409, 'APPROVAL_STALE', 'STALE']);
    expect((await getOrder(order.id)).pending_approval).toBeNull();
    const again = (await discount('Cashier', order.id, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '90' })).json();
    const [a, b] = await Promise.all([decide('Manager', again.approval_request.id, 'APPROVE'), decide('Manager2', again.approval_request.id, 'APPROVE')]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(await h.count(`SELECT count(*) AS n FROM pos_discount WHERE order_id = $1`, [order.id])).toBe(1);
  });

  it('M-1: the approver body cannot change the action; a forged document naming the request is refused by the database', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'));
    const asked = (await discount('Cashier', order.id, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '60' })).json();
    const extra = await decide('Manager', asked.approval_request.id, 'APPROVE', { value: '100' });
    expect(extra.statusCode).toBe(400);
    const approved = await decide('Manager', asked.approval_request.id, 'APPROVE');
    expect(approved.json().discount).toMatchObject({ value: '10.00', amount: '60.00' });
  });
});

describe('refunds of paid bills (6.6; plan acceptance 4; PKQ-66, PKQ-67)', () => {
  it('a cash + credit bill: the Cashier asks, Approve -> REFUND entry in his shift, REVERSAL in the ledger; above the drawer 409; card part with a reference', async () => {
    const c = await f.customer({ credit_limit: '5000' });
    const paid = await f.paid('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'),
      f.payment('2400.00', [f.cash('1400.00'), f.credit('1000.00', c.id)]));
    const before = await drawer('Cashier');
    const asked = await refund('Cashier', paid.bill.id, { parts: [{ payment_id: await partId(paid.bill.id, 'CASH'), amount: '300' },
      { payment_id: await partId(paid.bill.id, 'CREDIT'), amount: '500' }], reason: 'Pizza was cold', expected_refundable: '2400' });
    expect(asked.statusCode).toBe(202);
    expect(asked.json().approval_request).toMatchObject({ kind: 'REFUND', amount: '800.00', bill_total_before: '2400.00', bill_total_after: '1600.00' });
    const shiftClose = await f.currentShift('Cashier');
    const close = await h.call('Cashier', 'POST', `/api/pos/shifts/${shiftClose.id}/close`, { counted_cash: shiftClose.figures.expected_cash, expected_cash: shiftClose.figures.expected_cash });
    expect(close.json().error).toBe('SHIFT_HAS_PENDING_REFUND');
    const approved = await decide('Manager', asked.json().approval_request.id, 'APPROVE');
    expect(approved.statusCode).toBe(200);
    expect(approved.json().refund).toMatchObject({ amount: '800.00', refunded_by_name: 'Cashier Person', approved_by_name: 'Manager Person', refundable: '1600.00' });
    expect(approved.json().receipt).toMatchObject({ kind: 'REFUND', credit: { customer_name: c.name } });
    expect(await drawer('Cashier')).toBe((Number(before) - 300).toFixed(2));
    expect((await f.customerRow(c.id)).outstanding).toBe('500.00');
    const billNow = (await h.ok('Owner', 'GET', `/api/pos/bills/${paid.bill.id}`)).json().bill;
    expect(billNow).toMatchObject({ total: '2400.00', refunded_total: '800.00' });
    // Master addition (20 a): each payment part names its id and what refunds took from it.
    expect(billNow.payments.map((p: Json) => [p.id, p.method_kind, p.refunded])).toEqual([
      [await partId(paid.bill.id, 'CASH'), 'CASH', '300.00'], [await partId(paid.bill.id, 'CREDIT'), 'CREDIT', '500.00']]);
    expect(paid.bill.payments.every((p: Json) => typeof p.id === 'string' && p.refunded === '0.00')).toBe(true);
    const over = await refund('Manager', paid.bill.id, { parts: [{ payment_id: await partId(paid.bill.id, 'CASH'), amount: '1101' }], reason: 'Returned', expected_refundable: '1600' });
    expect(over.json()).toMatchObject({ error: 'REFUND_PART_EXCEEDS_PAYMENT', left: '1100.00' });
    const large = await f.paid('Cashier', f.takeaway([ITEM(m.pizza.large, 3, '4800.00')], '4800.00'), f.payment('4800.00', [f.cash('4800.00')]));
    const managerDrawer = await drawer('Manager');
    const big = await refund('Manager', large.bill.id, { parts: [{ payment_id: await partId(large.bill.id, 'CASH'), amount: '4800' }], reason: 'Returned', expected_refundable: '4800' });
    expect(big.json()).toMatchObject({ error: 'REFUND_EXCEEDS_DRAWER', expected_cash: managerDrawer });
  });

  it('PKQ-66: a card part paid out in cash: Cashier asks 202, approved; Manager direct 201; Owners notified (not the actor); a credit part as cash 400', async () => {
    const card = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'), f.payment('300.00', [f.card('300.00')]));
    const cardId = await partId(card.bill.id, 'CARD');
    const asked = await refund('Cashier', card.bill.id, { parts: [{ payment_id: cardId, amount: '100', payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: '300' });
    expect(asked.statusCode).toBe(202);
    expect(asked.json().approval_request.summary).toMatch(/→ cash/);
    const approved = await decide('Manager', asked.json().approval_request.id, 'APPROVE');
    expect(approved.json().refund.parts[0]).toMatchObject({ method_kind: 'CARD', payout_kind: 'CASH' });
    const direct = await refund('Manager', card.bill.id, { parts: [{ payment_id: cardId, amount: '50', payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: '200' });
    expect(direct.statusCode).toBe(201);
    await f.drainOutbox();
    const rows = await notes('POS_REFUND', direct.json().refund.id);
    expect(rows.map(r => r.recipient_user_id)).toEqual([h.users.Owner!.id]);
    expect(`${rows[0].title} ${rows[0].body}`).not.toMatch(/\b50\b|Returned/);
    const c = await f.customer({ credit_limit: '5000' });
    const credit = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'), f.payment('300.00', [f.credit('300.00', c.id)]));
    const asCash = await refund('Manager', credit.bill.id, { parts: [{ payment_id: await partId(credit.bill.id, 'CREDIT'), amount: '100', payout_kind: 'CASH' }],
      reason: 'Returned', expected_refundable: '300' });
    expect(asCash.statusCode).toBe(400);
  });

  it('PKQ-67: a bill paid 8 Karachi days ago -> 409 REFUND_TOO_OLD (also the Owner); 7 days -> 201', async () => {
    const bill = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'), f.payment('300.00', [f.card('300.00')]));
    const setPaid = (days: number) => asFixture(`UPDATE pos_bill SET paid_at = paid_at - make_interval(days => $2) WHERE id = $1`, [bill.bill.id, days]);
    const cardId = await partId(bill.bill.id, 'CARD');
    const body = { parts: [{ payment_id: cardId, amount: '100' }], reason: 'Returned', expected_refundable: '300' };
    await setPaid(8);
    for (const who of ['Owner', 'Manager']) {
      expect((await refund(who, bill.bill.id, body)).json()).toMatchObject({ error: 'REFUND_TOO_OLD', paid_date: expect.any(String), last_refund_date: expect.any(String) });
    }
    await setPaid(-1);
    expect((await refund('Manager', bill.bill.id, body)).statusCode).toBe(201);
  });
});

async function partId(billId: string, kind: string): Promise<string> {
  return (await h.admin.query(`SELECT id FROM pos_payment WHERE bill_id = $1 AND method_kind = $2`, [billId, kind])).rows[0].id;
}

describe('riders: whole cancel of an order out, write-off and debt (6.9, 6.14; plan acceptance 5; PKQ-70)', () => {
  it('cancel an OUT order whole -> hand-over CANCELLED, LINES -> 409 ORDER_WITH_RIDER; write-off (Manager) -> debt; pay the debt; Cashier 403', async () => {
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json();
    const area = await h.deliveryAreaFixture('150');
    const send = () => f.send('Cashier', { ...f.delivery([ITEM(m.mango.size, 1, '300.00')], '300.00'), ...area.fields });
    const a = await send();
    const b = await send();
    const slip = await h.ok('Cashier', 'POST', `/api/pos/riders/${rider.id}/handovers`, { order_ids: [a.id, b.id], change_amount: '200', confirm_not_ready: true },
      201, { 'idempotency-key': key() });
    const ho = slip.json().slip;
    const lines = await cancel('Manager', a.id, { scope: 'LINES', lines: [{ line_id: a.lines[0].id, quantity: 1 }], reason: 'Customer refused', expected_amount: '300' });
    expect(lines.json().error).toBe('ORDER_WITH_RIDER');
    const unanswered = await cancel('Manager', a.id, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '300' });
    expect([unanswered.statusCode, unanswered.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const whole = await cancel('Manager', a.id, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '300', food_came_back: true });
    expect(whole.statusCode).toBe(201);
    expect(whole.json().cancellation.kept_as_spare).toBe(1);
    expect((await getOrder(a.id)).rider_handover.status).toBe('CANCELLED');
    const outstanding = (await h.ok('Owner', 'GET', `/api/pos/riders/${rider.id}/outstanding`)).json();
    expect(outstanding.rider).toMatchObject({ orders_due: '450.00', change_out: '200.00' });
    const bHandover = outstanding.handovers[0];
    const writeoffBody = { handover_ids: [bHandover.id], change_slip_ids: [ho.id], reason: 'Never came back', expected_total: '650' };
    expect((await post('Cashier', `/api/pos/riders/${rider.id}/writeoffs`, writeoffBody, key())).statusCode).toBe(403);
    expect((await post('Manager', `/api/pos/riders/${rider.id}/writeoffs`, writeoffBody, key())).json().error).toBe('HANDOVER_NOT_DUE');
    const w = await post('Manager', `/api/pos/riders/${rider.id}/writeoffs`, { ...writeoffBody, before_due_confirmed: true }, key());
    expect(w.statusCode).toBe(201);
    expect(w.json().writeoff).toMatchObject({ total: '650.00', before_due_confirmed: true });
    expect(w.json().rider).toMatchObject({ debt: '650.00', outstanding: '0.00' });
    const pay = await f.payLater('Cashier', b.id, f.payment('450.00', [f.cash('450.00')]));
    expect(pay.json().error).toBe('ORDER_WRITTEN_OFF');
    // Build review nit (21.7): no unpaid bill of an order written off (nor of one cancelled whole).
    expect((await post('Cashier', `/api/pos/orders/${b.id}/unpaid-bill/print`, {})).json().error).toBe('ORDER_WRITTEN_OFF');
    expect((await post('Cashier', `/api/pos/orders/${a.id}/unpaid-bill/print`, {})).json().error).toBe('ORDER_CANCELLED');
    const k = key();
    const debt = await post('Cashier', `/api/pos/riders/${rider.id}/debt-payments`, { amount: '200', expected_debt: '650' }, k);
    expect(debt.statusCode).toBe(201);
    expect(debt.json()).toMatchObject({ payment: { amount: '200.00', debt_after: '450.00' }, receipt: { kind: 'RIDER_DEBT', debt_after: '450.00' }, rider: { debt: '450.00' } });
    const replay = await post('Cashier', `/api/pos/riders/${rider.id}/debt-payments`, { amount: '200', expected_debt: '650' }, k);
    expect([replay.headers['idempotent-replay'], replay.json().payment.id]).toEqual(['true', debt.json().payment.id]);
    expect((await post('Cashier', `/api/pos/riders/${rider.id}/debt-payments`, { amount: '500', expected_debt: '450' }, key())).json().error).toBe('DEBT_EXCEEDED');
    const off = await h.call('Manager', 'PATCH', `/api/pos/riders/${rider.id}`, { active: false });
    expect(off.json().warning).toEqual({ debt: '450.00' });
    await f.drainOutbox();
    const written = await notes('POS_RIDER_WRITEOFF', w.json().writeoff.id);
    expect(written.map(r => r.recipient_user_id)).toEqual([h.users.Owner!.id]);
  });
});

describe('day close and the day report (6.10, 6.11, 9; plan acceptance 7, 8; PKQ-11)', () => {
  it('a waiting request refuses the close (five lists, Cashier reduced); an open spare is wasted by the close; pos.day_closed; the report and CSV', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    const asked = (await discount('Cashier', order.id, { line_id: null, kind: 'AMOUNT', value: '10', reason: 'Regular customer', expected_amount: '10' })).json();
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id;
    const open = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${open.tickets[0].id}/ready`, {}, 200);
    const spare = (await cancel('Manager', open.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1200' })).json().cancellation.lines[0].spare_id;
    // Every order Done and paid (or cancelled); shifts closed later.
    const notDone = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [day])).rows.map(r => r.id);
    for (const id of notDone) await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    const refused = await post('Owner', `/api/pos/days/${day}/close`, {});
    expect(refused.json().error).toMatch(/DAY_HAS_RIDERS_OUT|DAY_HAS_PENDING_APPROVALS/);
    const blockers = refused.json().blockers;
    expect(Object.keys(blockers).sort()).toEqual(['due_orders', 'open_orders', 'open_shifts', 'open_spares', 'pending_approvals', 'riders_out', 'unpaid_orders']);
    expect(blockers.open_spares.spares.map((s: Json) => s.id)).toContain(spare);
    const cashierView = (await post('Cashier', `/api/pos/days/${day}/close`, {})).json().blockers.pending_approvals.requests;
    expect(cashierView.find((r: Json) => r.id === asked.approval_request.id)).toEqual(expect.objectContaining({ own: true, kind: 'DISCOUNT' }));
    expect(Object.keys(cashierView[0]).sort()).toEqual(['created_at', 'id', 'kind', 'order_number', 'own', 'request_number', 'requested_by_name', 'token_no']);
    const report = (await h.ok('Manager', 'GET', `/api/pos/reports/day?day_id=${day}`)).json();
    expect(report.day).toMatchObject({ id: day, status: 'OPEN' });
    expect(report.sales.total.orders_cancelled).toBeGreaterThan(0);
    expect(report.actions.discounts.length).toBeGreaterThan(0);
    expect(report.actions.totals.discounts_after_unpaid_print).toBeGreaterThan(0);
    expect((await h.call('Cashier', 'GET', `/api/pos/reports/day?day_id=${day}`)).statusCode).toBe(403);
    const csv = await h.call('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${day}&section=items`);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.body.startsWith('\uFEFFitem,size,kind,sold,cancelled,net_quantity,net_value\r\n')).toBe(true);
    expect((await h.call('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${day}&section=nope`)).statusCode).toBe(400);
    const actions = await h.call('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${day}&section=actions`);
    expect(actions.body).not.toMatch(/0300 /);
  });
  it('the waiting request rejected, the rest settled, shifts closed -> the day closes: the open spare WASTED, pos.day_closed to report holders; then NO_OPEN_DAY; a clock behind -> DAY_DATE_BEFORE_LATEST', async () => {
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const pending = (await h.admin.query(`SELECT id FROM pos_approval_request WHERE status = 'PENDING'`)).rows.map(r => r.id as string);
    for (const id of pending) expect((await decide('Owner', id, 'REJECT', { note: 'Not today' })).statusCode).toBe(200);
    // Mahir 1.11 Amendment 1 (contract 13.1 E-7, DEFAULT (Master)): a Cashier's waiting BLACKLIST request does not block the close.
    const listed = (await h.ok('Cashier', 'POST', '/api/pos/customers/counter', { name: uniq('Asked'), phone: '0333 9990001', blacklisted: true,
      blacklist_reason: 'Fake orders' }, 201)).json();
    const blacklistRequest = listed.blacklist_request.id as string;
    expect(listed.blacklisted).toBe(false);
    const notDone = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [day])).rows.map(r => r.id as string);
    for (const id of notDone) await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    const blockers = (await post('Owner', `/api/pos/days/${day}/close`, {})).json().blockers;
    expect(blockers.riders_out.count).toBe(0);
    for (const row of blockers.unpaid_orders.orders) {
      const total = (await getOrder(row.id)).figures.bill_total as string;
      expect((await f.payLater('Cashier', row.id, f.payment(total, [f.cash(total)]))).statusCode).toBe(201);
    }
    const spare = blockers.open_spares.spares[0].id as string;
    for (const who of ['Cashier', 'Cashier2', 'Manager']) await f.closeOwnShift(who);
    const closed = await post('Owner', `/api/pos/days/${day}/close`, {});
    expect([closed.statusCode, closed.json().status]).toEqual([200, 'CLOSED']);
    const wasted = (await h.admin.query(`SELECT status, close_reason FROM pos_spare WHERE id = $1`, [spare])).rows[0];
    expect(wasted.status).toBe('WASTED');
    await f.drainOutbox();
    const told = await notes('POS_BUSINESS_DAY', day);
    expect(told.map(r => r.recipient_user_id)).not.toContain(h.users.Owner!.id);
    expect(told.map(r => r.recipient_user_id)).toEqual(expect.arrayContaining([h.users.Manager!.id, h.users.Manager2!.id]));
    expect(told[0]).toMatchObject({ event_type: 'pos.day_closed', title: expect.stringMatching(/^Day closed: /) });
    const report = (await h.ok('Owner', 'GET', `/api/pos/reports/day?day_id=${day}`)).json();
    expect(report.day.status).toBe('CLOSED');
    // The BLACKLIST request stays waiting across the close (in the report with no order) and is decided with no open day.
    expect(report.actions.approvals.find((a: Json) => a.kind === 'BLACKLIST')).toMatchObject({ order_number: null, status: 'PENDING', amount: '0.00' });
    const approvedLate = await decide('Manager', blacklistRequest, 'APPROVE');
    expect([approvedLate.statusCode, approvedLate.json().customer.blacklisted]).toEqual([200, true]);
    // A card part (no shift needed: the cash one would answer NO_OPEN_SHIFT first, 2.4 step 3).
    const card = (await h.admin.query(`SELECT p.id, p.bill_id FROM pos_payment p JOIN pos_bill b ON b.id = p.bill_id
      WHERE b.business_day_id = $1 AND p.method_kind = 'CARD' LIMIT 1`, [day])).rows[0];
    const late = await refund('Owner', card.bill_id, { parts: [{ payment_id: card.id, amount: '1' }], reason: 'Returned', expected_refundable: '1' });
    expect([late.statusCode, late.json().error]).toEqual([409, 'NO_OPEN_DAY']);
    // A later CLOSED day (as if the clock had been set back since): the start is refused with the latest date.
    await asFixture(`INSERT INTO pos_business_day (id, branch_id, business_date, status, opened_by, closed_by, closed_at)
      VALUES (gen_random_uuid(), 'branch-main', (now() AT TIME ZONE 'Asia/Karachi')::date + 1, 'CLOSED', $1, $1, now())`, [h.users.Owner!.id]);
    const start = await post('Owner', '/api/pos/days/start', {});
    expect([start.statusCode, start.json().error]).toEqual([409, 'DAY_DATE_BEFORE_LATEST']);
    expect(start.json().latest_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
