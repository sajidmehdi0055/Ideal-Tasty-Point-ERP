import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * CRM-1, one customer's page, on real PostgreSQL (docs/engineering/crm-1-customer-page-contract.md, AC-1 to AC-7). Orders,
 * bills, refunds and cancellations go through the real routes; only the time of an order is moved by the schema owner.
 */
const h = createHarness('crm1');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const NO_ONE = '00000000-0000-4000-8000-000000000000';
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const status = async (who: string, url: string) => {
  const response = await h.call(who, 'GET', url);
  return [response.statusCode, response.json().error];
};
const page = (id: string, part: string, query = '') => `/api/pos/customers/${id}/${part}${query ? `?${query}` : ''}`;
const summary = (id: string, query = '', who = 'Manager') => get(who, page(id, 'summary', query)) as Promise<Json>;
const orders = (id: string, query = '', who = 'Manager') => get(who, page(id, 'orders', query)) as Promise<Json[]>;
const customer = (extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', ...extra }) as Promise<Json>;
const buy = (id: string, lines: unknown[] = f.burger(), total = '850.00') => f.takeaway(lines, total, m.counter2, { customer_id: id });
const paid = async (id: string, lines?: unknown[], total = '850.00') => f.paid('Manager', buy(id, lines, total), f.payment(total, [f.cash(total)])) as Promise<Json>;
const cancel = (order: Json, body: Json) => h.ok('Manager', 'POST', `/api/pos/orders/${order.id}/cancellations`, { reason: 'Not wanted', ...body }, 201, { 'idempotency-key': key() });
const refund = (bill: Json, amount: string, left: string) => h.ok('Manager', 'POST', `/api/pos/bills/${bill.id}/refunds`,
  { parts: [{ payment_id: bill.payments[0].id, amount, payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: left }, 201, { 'idempotency-key': key() });

async function asOwner(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(sql, params);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}
const written = (order: Json, at: string) => asOwner('UPDATE pos_order SET created_at = $2 WHERE id = $1', [order.id, at]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  await h.addUser('Bare', 'CASHIER', { overrides: ['crm.followup.view', 'pos.order.view', 'complaint.view', 'review.view', 'booking.view'].map(code => [code, 'DENY']) });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Manager', m.counter2, '50000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-2, AC-6: figures and orders', () => {
  it('a customer without orders', async () => {
    const { id } = await customer();
    expect(await summary(id)).toEqual({
      orders: { order_count: 0, spend: '0.00', average: null, first_order_at: null, last_order_at: null, dishes: [] },
      complaints: { count: 0 }, reviews: { count: 0 }, bookings: { count: 0 }, calls: { count: 0 },
    });
    expect(await orders(id)).toEqual([]);
  });

  it('discount, credit, part and full refund, unpaid, part and whole cancellation; the spend of all time is the list\'s', async () => {
    const { id } = await customer({ credit_allowed: true, credit_limit: '5000' });
    const first = await paid(id);
    await refund(first.bill, '100', '850');
    const full = await paid(id);
    await refund(full.bill, '850', '850');
    const credit = await f.paid('Manager', buy(id), f.payment('850.00', [f.credit('850.00', id)]));
    const unpaid = await f.send('Manager', buy(id));
    await h.ok('Manager', 'POST', `/api/pos/orders/${unpaid.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Regular', expected_amount: '50' }, 201, { 'idempotency-key': key() });
    const part = await f.send('Manager', buy(id, f.burger(3), '2550.00'));
    await cancel(part, { scope: 'LINES', lines: [{ line_id: part.lines[0].id, quantity: 1 }], expected_amount: '850' });
    expect((await f.payLater('Manager', part.id, f.payment('1700.00', [f.cash('1700.00')]))).statusCode).toBe(201);
    const whole = await f.send('Manager', buy(id, f.burger(2), '1700.00'));
    await cancel(whole, { scope: 'ORDER', expected_amount: '1700' });

    // 750 + 0 + 850 + 1700 = 3300 of three bills above 0; the unpaid order is counted, the cancelled one is not.
    const { orders: figures } = await summary(id);
    expect(figures).toMatchObject({ order_count: 5, spend: '3300.00', average: '1100.00' });
    expect(figures.dishes).toEqual([expect.objectContaining({ orders: 5, quantity: 6 })]);
    const listed = (await get('Manager', `/api/pos/customers/${id}`)).figures;
    expect([listed.spend, listed.order_count, listed.last_order_at]).toEqual([figures.spend, figures.order_count, figures.last_order_at]);

    const rows = await orders(id);
    expect(rows.map(row => [row.id, row.payment_state, row.grand_total, row.on_credit, row.refunded, row.items.map((x: Json) => x.quantity)])).toEqual([
      [whole.id, 'CANCELLED', '0.00', false, '0.00', [2]],
      [part.id, 'PAID', '1700.00', false, '0.00', [2]],
      [unpaid.id, 'UNPAID', '800.00', false, '0.00', [1]],
      [credit.order.id, 'PAID', '850.00', true, '0.00', [1]],
      [full.order.id, 'PAID', '850.00', false, '850.00', [1]],
      [first.order.id, 'PAID', '850.00', false, '100.00', [1]],
    ]);
    // The same amounts as the Orders list (PKQ-231).
    const from = encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString());
    const to = encodeURIComponent(new Date(Date.now() + 60_000).toISOString());
    const board = (await get('Manager', `/api/pos/orders?view=full&from=${from}&to=${to}&limit=500`) as Json[]).filter(row => row.customer_id === id);
    expect(rows.map(row => [row.id, row.grand_total, row.payment_state])).toEqual(board.map(row => [row.id, row.grand_total, row.payment_state]));
  });

  it('pages without a gap or a double', async () => {
    const { id } = await customer();
    const made: string[] = [];
    for (let i = 0; i < 5; i += 1) made.unshift((await f.send('Manager', buy(id))).id);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const response = await h.ok('Cashier', 'GET', page(id, 'orders', `limit=2${cursor ? `&cursor=${cursor}` : ''}`));
      seen.push(...(response.json() as Json[]).map(row => row.id));
      cursor = response.headers['x-next-cursor'] as string | undefined;
    } while (cursor);
    expect(seen).toEqual(made);
  });
});

describe('AC-1: the period', () => {
  it('is by the time the order was written, at Karachi midnight', async () => {
    const { id } = await customer();
    const [before, start, end, after] = [await paid(id), await paid(id), await paid(id), await paid(id)].map(x => x.order as Json);
    await written(before!, '2026-11-30T18:59:59.999Z');
    await written(start!, '2026-11-30T19:00:00.000Z');
    await written(end!, '2026-12-02T18:59:59.999Z');
    await written(after!, '2026-12-02T19:00:00.000Z');
    const days = 'from=2026-12-01&to=2026-12-02';
    const inside = await summary(id, days);
    expect(inside.orders).toMatchObject({ order_count: 2, spend: '1700.00', average: '850.00', dishes: [{ orders: 2, quantity: 2 }] });
    // First and last are of all time.
    expect([inside.orders.first_order_at, inside.orders.last_order_at]).toEqual(['2026-11-30T18:59:59.999000Z', '2026-12-02T19:00:00.000000Z']);
    expect((await orders(id, days)).map(row => row.id)).toEqual([end!.id, start!.id]);
    expect((await summary(id)).orders.order_count).toBe(4);
  });

  it('a period over years is allowed; half, turned round, impossible or unknown is 400', async () => {
    const { id } = await customer();
    // The oldest and the newest day the schema takes (review M-1: a day worked out outside the database was a 500).
    for (const wide of ['from=2020-01-01&to=2026-12-31', 'from=0001-01-01&to=2026-12-31', 'from=2026-01-01&to=9999-12-31']) {
      expect([wide, await orders(id, wide), (await summary(id, wide)).orders.order_count]).toEqual([wide, [], 0]);
    }
    for (const part of ['summary', 'orders']) {
      for (const bad of ['from=2026-12-01', 'to=2026-12-01', 'from=2026-12-02&to=2026-12-01', 'from=2026-02-30&to=2026-03-01', 'x=1']) {
        expect([part, bad, await status('Manager', page(id, part, bad))]).toEqual([part, bad, [400, 'VALIDATION_ERROR']]);
      }
    }
    expect(await status('Manager', page(id, 'orders', 'cursor=x'))).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('AC-3: favourite dishes', () => {
  it('by orders, then quantity; a deal as itself, never its parts; at most five', async () => {
    const { id } = await customer();
    // Mango in two orders beats four pizzas in one.
    await f.send('Manager', buy(id, [ITEM(m.mango.size, 1, '300.00')], '300.00'));
    await f.send('Manager', buy(id, [ITEM(m.mango.size, 1, '300.00'), ITEM(m.pizza.medium, 4, '4800.00'), ITEM(m.pepsi.size, 2, '200.00')], '5300.00'));
    const dishes = (await summary(id)).orders.dishes as Json[];
    expect(dishes.map(dish => [dish.orders, dish.quantity])).toEqual([[2, 2], [1, 4], [1, 2]]);
    const names = new Map((await h.admin.query('SELECT id, name FROM menu_item WHERE branch_id = $1', [BRANCH])).rows.map(row => [row.id, row.name]));
    expect(dishes.map(dish => dish.name)).toEqual(dishes.map(dish => names.get(dish.menu_item_id)));

    // Six dishes in one order, the pizza and the pepsi also inside the deal: ranked by quantity, the sixth is left out.
    const eater = await customer();
    const deal = { kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2000.00',
      parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] };
    await f.send('Manager', buy(eater.id, [
      ITEM(m.burger, 6, '5100.00'), ITEM(m.mango.size, 5, '1500.00'), ITEM(m.sevenUp.size, 4, '400.00'), ITEM(m.pepsi.size, 3, '300.00'), ITEM(m.pizza.medium, 2, '2400.00'), deal,
    ], '11700.00'));
    const many = (await summary(eater.id)).orders.dishes as Json[];
    expect(many.map(dish => dish.quantity)).toEqual([6, 5, 4, 3, 2]);
    expect(many.map(dish => dish.menu_item_id)).not.toContain(m.deal.id);
    expect((await orders(eater.id))[0]!.items.map((x: Json) => x.quantity)).toEqual([6, 5, 4, 3, 2, 1]);
    await f.send('Manager', buy(eater.id, [deal], '2000.00'));
    expect(((await summary(eater.id)).orders.dishes as Json[])[0]).toMatchObject({ menu_item_id: m.deal.id, orders: 2, quantity: 2 });
  });
});

describe('AC-4, AC-5, AC-7: rights, branches, the present lists', () => {
  it('complaints, reviews and bookings of the customer; the lists without the filter are as before', async () => {
    const guest = await customer();
    const other = await customer();
    const write = async (url: string, body: Json) => (await h.ok('Cashier', 'POST', url, body, 201, { 'idempotency-key': key() })).json() as Json;
    const complaint = (phone: string) => write('/api/pos/complaints', { category: 'OTHER', priority: 'LOW', received_via: 'PHONE', subject: 'Late order', contact_phone: phone });
    const review = (phone: string) => write('/api/pos/reviews', { contact_phone: phone, food: 5 });
    const booking = (phone: string, date: string) => write('/api/pos/bookings',
      { date, time: '20:00', stay_minutes: 90, guests: 4, guest_name: uniq('Guest'), guest_phone: phone, kind: 'REGULAR', table_ids: [] });
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const mine = { c: await complaint(guest.phone), r: await review(guest.phone), b1: await booking(guest.phone, day(5)), b2: await booking(guest.phone, day(200)) };
    const his = { c: await complaint(other.phone), r: await review(other.phone), b: await booking(other.phone, day(5)) };

    expect(await summary(guest.id, '', 'Cashier')).toMatchObject({ complaints: { count: 1 }, reviews: { count: 1 }, bookings: { count: 2 } });
    const ids = async (url: string, who = 'Cashier') => (await get(who, url) as Json[]).map(row => row.id);
    const of = `customer_id=${guest.id}`;
    expect(await ids(`/api/pos/complaints?${of}`)).toEqual([mine.c.id]);
    expect(await ids(`/api/pos/reviews?${of}`)).toEqual([mine.r.id]);
    expect(await ids(`/api/pos/bookings?${of}`)).toEqual([mine.b2.id, mine.b1.id]);
    expect(await ids('/api/pos/complaints')).toEqual([his.c.id, mine.c.id]);
    expect(await ids('/api/pos/reviews')).toEqual([his.r.id, mine.r.id]);
    expect((await ids(`/api/pos/bookings?from=${day(4)}&to=${day(6)}`)).sort()).toEqual([mine.b1.id, his.b.id].sort());

    const response = await h.ok('Cashier', 'GET', `/api/pos/bookings?${of}&limit=1`);
    expect(await ids(`/api/pos/bookings?${of}&limit=1&cursor=${String(response.headers['x-next-cursor'])}`)).toEqual([mine.b1.id]);
    for (const bad of ['', `from=${day(1)}`, `${of}&from=${day(1)}&to=${day(2)}`, `${of}&to=${day(2)}`, 'customer_id=x']) {
      expect([bad, await status('Cashier', `/api/pos/bookings?${bad}`)]).toEqual([bad, [400, 'VALIDATION_ERROR']]);
    }
    for (const url of ['complaints', 'reviews', 'bookings']) expect([url, await ids(`/api/pos/${url}?${of}`, 'Other')]).toEqual([url, []]);
  });

  it('a Cashier gets no spend and no average; a missing right leaves its part out; STATION gets nothing', async () => {
    const { id } = await customer();
    await paid(id);
    const seen = await summary(id, '', 'Cashier');
    expect(Object.keys(seen.orders).sort()).toEqual(['dishes', 'first_order_at', 'last_order_at', 'order_count']);
    expect(await summary(id, '', 'Bare')).toEqual({ orders: null, complaints: null, reviews: null, bookings: null, calls: null });
    expect(await status('Bare', page(id, 'orders'))).toEqual([403, 'FORBIDDEN']);
    for (const part of ['summary', 'orders']) expect((await h.call('Screen', 'GET', page(id, part))).statusCode).toBe(403);
  });

  it('another branch\'s customer, an unknown and a malformed id are 404', async () => {
    const { id } = await customer();
    await paid(id);
    for (const part of ['summary', 'orders']) {
      expect(await status('Other', page(id, part))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
      for (const bad of [NO_ONE, 'x']) expect(await status('Manager', page(bad, part))).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    }
  });
});
