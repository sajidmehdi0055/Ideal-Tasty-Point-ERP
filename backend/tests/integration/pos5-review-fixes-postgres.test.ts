import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * POS-5 build review fixes (docs/engineering/pos-5-contract.md 21) against a
 * real PostgreSQL schema as the runtime role, through the real routes. The
 * day close runs last (the file has its own schema).
 */
const h = createHarness('pos5fix');
const f = pos3(h);
let m: Menu;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const post = (who: string, url: string, body: unknown, k?: string) => h.call(who, 'POST', url, body, k ? { 'idempotency-key': k } : {});
const cancel = (who: string, orderId: string, body: Json) => post(who, `/api/pos/orders/${orderId}/cancellations`, body, key());
const URDU = 'ابپتٹثجچحخدڈذرڑزژسشصضطظعغفقکگلمنوہیے';
const urdu = (n: number) => URDU.repeat(Math.ceil(n / URDU.length)).slice(0, n);
const liveBytes = async (type: string, id: string) => (await h.admin.query(
  `SELECT octet_length(fields::text) AS n, fields FROM data_change WHERE entity_type = $1 AND entity_key = $2`, [type, id])).rows[0] as { n: number; fields: Json };

/** The long-named item (120-character Urdu name, 40-character Urdu size, 500). */
let longSize: string;
const LONG = (quantity = 1) => [ITEM(longSize, quantity, `${500 * quantity}.00`)];

/** A spare of the long item: an order Ready, cancelled whole by the Manager (the spare's id). */
async function longSpare(): Promise<string> {
  const order = await f.send('Cashier', f.takeaway(LONG(), '500.00'));
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${order.tickets[0].id}/ready`, {}, 200);
  const cancelled = await cancel('Manager', order.id, { scope: 'ORDER', reason: urdu(200), expected_amount: '500' });
  expect(cancelled.statusCode).toBe(201);
  return cancelled.json().cancellation.lines[0].spare_id as string;
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  // 100-character Urdu names for the Manager and the screen (display_name ≤ 100).
  await h.admin.query(`UPDATE app_user SET display_name = $2 WHERE id = $1`, [h.users.Manager!.id, urdu(100)]);
  await h.admin.query(`UPDATE app_user SET display_name = $2 WHERE id = $1`, [h.users.PizzaScreen!.id, urdu(99)]);
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Long') })).json().id as string;
  const item = (await h.ok('Owner', 'POST', '/api/pos/menu/items', {
    kind: 'ITEM', name: urdu(120), category_id: category, department_id: m.pizzaDept, sizes: [{ name: urdu(40), price: '500' }],
  })).json();
  longSize = item.sizes[0].id as string;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('21.1 QA F1: the KDS_SPARE live row never fails the write', () => {
  it('Mark wasted by the long-named Manager with a 200-character Urdu reason: 200, the live row ≤ 1 024 bytes with names_omitted', async () => {
    const spareId = await longSpare();
    const wasted = await post('Manager', `/api/pos/spares/${spareId}/waste`, { reason: urdu(200) });
    expect(wasted.statusCode).toBe(200);
    // The answer keeps every text; only the live row is shortened.
    expect(wasted.json().spare).toMatchObject({ status: 'WASTED', close_reason: urdu(200), closed_by_name: urdu(100), item_name: urdu(120) });
    const row = await liveBytes('KDS_SPARE', spareId);
    expect(row.n).toBeLessThanOrEqual(1024);
    expect(row.fields).toMatchObject({ names_omitted: true, close_reason: null, status: 'WASTED' });
  });

  it('Use spare by the long-named screen: 200, the live row ≤ 1 024 bytes', async () => {
    const spareId = await longSpare();
    const next = await f.send('Cashier', f.takeaway(LONG(), '500.00'));
    const used = await post('PizzaScreen', `/api/kds/spares/${spareId}/use`, { line_id: next.lines[0].id });
    expect(used.statusCode).toBe(200);
    expect(used.json().spare).toMatchObject({ status: 'USED', closed_by_name: urdu(99) });
    expect((await liveBytes('KDS_SPARE', spareId)).n).toBeLessThanOrEqual(1024);
    // The order of the used spare is cancelled too (its Ready line becomes one more OPEN spare for the day close).
    expect((await cancel('Manager', next.id, { scope: 'ORDER', reason: urdu(200), expected_amount: '500' })).statusCode).toBe(201);
  });
});

describe('21.3 QA F2: a big approval NEED payload is delivered', () => {
  it('a Cashier cancel request of 17 long Urdu lines with a 200-character Urdu reason reaches every approver (payload ≤ 2 048 bytes)', async () => {
    await h.admin.query(`UPDATE app_user SET display_name = $2 WHERE id = $1`, [h.users.Cashier!.id, urdu(100)]);
    const order = await f.send('Cashier', f.takeaway(Array.from({ length: 18 }, () => LONG()[0]), '9000.00'));
    const asked = await cancel('Cashier', order.id, {
      scope: 'LINES', lines: order.lines.slice(0, 17).map((l: Json) => ({ line_id: l.id, quantity: 1 })), reason: urdu(200), expected_amount: '8500',
    });
    expect(asked.statusCode).toBe(202);
    const request = asked.json().approval_request;
    await f.drainOutbox();
    const rows = (await h.admin.query(`SELECT recipient_user_id, octet_length(payload::text) AS n, payload FROM notification WHERE entity_id = $1`, [request.id])).rows;
    expect(rows.map(r => r.recipient_user_id).sort()).toEqual([h.users.Owner!.id, h.users.Manager!.id].sort());
    expect(rows.every(r => r.n <= 2048)).toBe(true);
    expect(rows[0].payload.request_id).toBe(request.id);
    expect((await post('Cashier', `/api/pos/approval-requests/${request.id}/withdraw`, {})).statusCode).toBe(200);
    // The order is cleared for the day close.
    expect((await cancel('Manager', order.id, { scope: 'ORDER', reason: 'QA cleanup', expected_amount: '9000' })).statusCode).toBe(201);
  });
});

describe('21.4 QA F3: a request too big to store answers 400, not 500', () => {
  const fifty = () => Array.from({ length: 50 }, () => ITEM(m.pepsi.size, 1, '100.00'));
  const three = (n: number) => '\uFDFA'.repeat(n);
  const tooMany = (response: { statusCode: number; json: () => Json }, path: string[]) => {
    expect([response.statusCode, response.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(response.json().issues).toEqual([{ path, message: 'Too many items in one request — split it' }]);
  };

  it('a Cashier cancel request of 10 of 20 on 50 lines with a 200-character reason in 3-byte characters: 400 (lines); nothing written', async () => {
    const order = await f.send('Cashier', f.takeaway(Array.from({ length: 50 }, () => ITEM(m.pepsi.size, 20, '2000.00')), '100000.00'));
    const before = await h.count(`SELECT count(*) AS n FROM pos_approval_request`);
    const asked = await cancel('Cashier', order.id, {
      scope: 'LINES', lines: order.lines.map((l: Json) => ({ line_id: l.id, quantity: 10 })), reason: three(200), expected_amount: '50000',
    });
    tooMany(asked, ['lines']);
    expect(await h.count(`SELECT count(*) AS n FROM pos_approval_request`)).toBe(before);
    // 1 of each of the 50 lines fits (4 073 bytes): asked, then withdrawn.
    const fits = await cancel('Cashier', order.id, {
      scope: 'LINES', lines: order.lines.map((l: Json) => ({ line_id: l.id, quantity: 1 })), reason: three(200), expected_amount: '5000',
    });
    expect(fits.statusCode).toBe(202);
    expect((await post('Cashier', `/api/pos/approval-requests/${fits.json().approval_request.id}/withdraw`, {})).statusCode).toBe(200);
    // A Manager cancels directly (nothing stored as an action): allowed.
    expect((await cancel('Manager', order.id, { scope: 'ORDER', reason: three(200), expected_amount: '100000' })).statusCode).toBe(201);
  });

  it('a Cashier refund request of a cash part and 49 cancelled lines with a 200-character Urdu reason: 400 (cancel.lines)', async () => {
    await f.openShift('Cashier', m.counter, '0');
    const order = await f.send('Cashier', f.takeaway(fifty(), '5000.00'));
    const paid = await f.payLater('Cashier', order.id, f.payment('5000.00', [f.cash('5000.00')]));
    expect(paid.statusCode).toBe(201);
    const bill = paid.json().bill;
    const asked = await post('Cashier', `/api/pos/bills/${bill.id}/refunds`, {
      parts: [{ payment_id: bill.payments[0].id, amount: '4900' }], reason: three(200), expected_refundable: '5000',
      cancel: { scope: 'LINES', lines: order.lines.slice(0, 49).map((l: Json) => ({ line_id: l.id, quantity: 1 })) },
    }, key());
    tooMany(asked, ['cancel', 'lines']);
    expect((await post('Cashier', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true })).statusCode).toBe(200);
    await f.closeOwnShift('Cashier');
  });
});

describe('21.5 Security MINOR-2: removing a discount follows the order\'s state', () => {
  it('refused while a POS-3 credit request waits (CREDIT_APPROVAL_PENDING) and on an order cancelled whole (ORDER_CANCELLED)', async () => {
    await f.openShift('Cashier', m.counter, '0');
    const order = await f.send('Cashier', f.takeaway(f.seventeen(), '1700.00'));
    const given = await post('Manager', `/api/pos/orders/${order.id}/discounts`,
      { line_id: null, kind: 'AMOUNT', value: '100', reason: 'Regular customer', expected_amount: '100' }, key());
    expect(given.statusCode).toBe(201);
    const discountId = given.json().discount.id as string;
    const remove = () => post('Manager', `/api/pos/discounts/${discountId}/remove`, { reason: 'Wrong one' });
    const customer = await f.customer({ credit_limit: '1000' });
    const asked = await f.payLater('Cashier', order.id, f.payment('1600.00', [f.credit('1600.00', customer.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(asked.statusCode).toBe(202);
    const waiting = await remove();
    expect([waiting.statusCode, waiting.json().error, waiting.json().credit_request.id]).toEqual([409, 'CREDIT_APPROVAL_PENDING', asked.json().credit_request.id]);
    expect((await post('Cashier', `/api/pos/credit-requests/${asked.json().credit_request.id}/withdraw`, {})).statusCode).toBe(200);
    expect((await cancel('Manager', order.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1700' })).statusCode).toBe(201);
    const cancelled = await remove();
    expect([cancelled.statusCode, cancelled.json().error]).toEqual([409, 'ORDER_CANCELLED']);
    expect((await h.admin.query(`SELECT status FROM pos_discount WHERE id = $1`, [discountId])).rows[0].status).toBe('ACTIVE');
    await f.closeOwnShift('Cashier');
  });
});

describe('21.6 Security MINOR-3: the waiting request is reduced for anyone but its requester and the approvers', () => {
  it('in the order and in 409 APPROVAL_PENDING: full for the requester and a Manager, reduced for another Cashier', async () => {
    const order = await f.send('Cashier', f.takeaway(f.seventeen(), '1700.00'));
    const body = { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '170' };
    const asked = await post('Cashier2', `/api/pos/orders/${order.id}/discounts`, body, key());
    expect(asked.statusCode).toBe(202);
    const request = asked.json().approval_request;
    expect(asked.json().order.approval_request).toMatchObject({ id: request.id, reason: 'Regular customer', amount: '170.00' });
    const reduced = { id: request.id, request_number: request.request_number, kind: 'DISCOUNT', status: 'PENDING', requested_by_name: 'Cashier2 Person',
      created_at: request.created_at };
    const seen = async (who: string) => (await h.ok(who, 'GET', `/api/pos/orders/${order.id}`)).json().approval_request;
    expect(await seen('Cashier')).toEqual(reduced);
    expect(await seen('Cashier2')).toMatchObject({ id: request.id, reason: 'Regular customer', summary: expect.any(String) });
    expect(await seen('Manager')).toMatchObject({ id: request.id, reason: 'Regular customer', amount: '170.00' });
    const other = await post('Cashier', `/api/pos/orders/${order.id}/discounts`, body, key());
    expect([other.statusCode, other.json().error, other.json().approval_request]).toEqual([409, 'APPROVAL_PENDING', reduced]);
    const own = await post('Cashier2', `/api/pos/orders/${order.id}/discounts`, body, key());
    expect([own.statusCode, own.json().error, own.json().approval_request.reason]).toEqual([409, 'APPROVAL_PENDING', 'Regular customer']);
    await f.openShift('Cashier', m.counter, '0');
    const pay = await f.payLater('Cashier', order.id, f.payment('1700.00', [f.cash('1700.00')]));
    expect([pay.statusCode, pay.json().error, pay.json().approval_request]).toEqual([409, 'APPROVAL_PENDING', reduced]);
    await f.closeOwnShift('Cashier');
    expect((await post('Cashier2', `/api/pos/approval-requests/${request.id}/withdraw`, {})).statusCode).toBe(200);
    expect((await cancel('Manager', order.id, { scope: 'ORDER', reason: 'QA cleanup', expected_amount: '1700' })).statusCode).toBe(201);
  });
});

describe('21.8 QA MINOR: the approver marks a changed request STALE', () => {
  it('MARK_STALE closes a request whose order changed (200, STALE, the resolve); on an unchanged order 409 APPROVAL_NOT_STALE and it stays PENDING', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
    const ask = async () => (await post('Cashier', `/api/pos/orders/${order.id}/discounts`,
      { line_id: null, kind: 'AMOUNT', value: '10', reason: 'Regular customer', expected_amount: '10' }, key())).json().approval_request;
    const decide = (id: string, body: Json) => post('Manager', `/api/pos/approval-requests/${id}/decision`, body);
    const first = await ask();
    const notStale = await decide(first.id, { decision: 'MARK_STALE' });
    expect([notStale.statusCode, notStale.json().error, notStale.json().approval_request.status]).toEqual([409, 'APPROVAL_NOT_STALE', 'PENDING']);
    // Items added while it waits make it stale (7.3).
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '300.00', lines: [ITEM(m.mango.size, 1, '300.00')] },
      201, { 'idempotency-key': key() });
    expect((await h.ok('Manager', 'GET', `/api/pos/approval-requests/${first.id}`)).json().now).toMatchObject({ stale: true });
    const marked = await decide(first.id, { decision: 'MARK_STALE' });
    expect(marked.statusCode).toBe(200);
    expect(marked.json().approval_request).toMatchObject({ status: 'STALE', decided_by_name: urdu(100) });
    expect(marked.json().order).toMatchObject({ pending_approval: null });
    expect((await h.admin.query(`SELECT action, after_data FROM pos_money_audit WHERE entity_id = $1 ORDER BY occurred_at DESC LIMIT 1`, [first.id])).rows[0])
      .toMatchObject({ action: 'STALE', after_data: { status: 'STALE', marked: true } });
    expect((await decide(first.id, { decision: 'MARK_STALE' })).json().error).toBe('ALREADY_DECIDED');
    expect((await post('Cashier', `/api/pos/approval-requests/${first.id}/decision`, { decision: 'MARK_STALE' })).statusCode).toBe(403);
    expect((await cancel('Manager', order.id, { scope: 'ORDER', reason: 'QA cleanup', expected_amount: '600' })).statusCode).toBe(201);
  });
});

describe('the day close (last)', () => {
  it('21.1 QA F1: the long-named Manager closes the day with 3 long OPEN spares: 200, each live row ≤ 1 024 bytes', async () => {
    await longSpare();
    await longSpare();
    const open = (await h.ok('Manager', 'GET', '/api/pos/spares?status=OPEN')).json() as Json[];
    expect(open.length).toBeGreaterThanOrEqual(3);
    const day = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const closed = await post('Manager', `/api/pos/days/${day}/close`, {});
    expect([closed.statusCode, closed.json().error]).toEqual([200, undefined]);
    for (const spare of open) {
      const row = await liveBytes('KDS_SPARE', spare.id);
      expect(row.n).toBeLessThanOrEqual(1024);
      expect(row.fields).toMatchObject({ status: 'WASTED', names_omitted: true });
    }
  });
});
