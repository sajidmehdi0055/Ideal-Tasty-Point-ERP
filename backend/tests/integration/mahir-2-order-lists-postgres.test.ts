import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { readOrderFigures } from '../../src/pos/persistence/pos5-sql.js';

/**
 * Mahir parity 2.2 / 2.3 on real PostgreSQL (docs/engineering/mahir-2-order-lists-contract.md 4): the widened
 * GET /api/pos/orders (each filter group, view=full columns and money, paging, the unchanged board shape), the summary
 * (sums of exactly the listed rows), the CSV export (header, cells, permission), the cancellations list (whole order and
 * lines, approver, spare states OPEN / USED / WASTED / NONE), branch isolation and the 403s. Real login, the shipped
 * runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir2');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OTHER_BRANCH = 'branch-other';
const BOARD_KEYS = ['id', 'order_number', 'business_day_id', 'token_no', 'order_type', 'table_name', 'customer_name', 'counter_name', 'kitchen_status',
  'tickets_total', 'tickets_ready', 'items_total', 'grand_total', 'created_at', 'ready_at', 'done_at', 'payment_state', 'rider_id', 'pending_approval',
  'order_reference', 'customer_id', 'waiter_id', 'waiter_name', 'covers', 'planned_rider_id', 'in_due_since', 'live_version'];
const MONEY = ['subtotal', 'cancelled_total', 'discount_total', 'tax_amount', 'delivery_charge', 'grand_total', 'paid', 'due'] as const;

const post = (who: string, url: string, body: Json) => h.call(who, 'POST', url, body, { 'idempotency-key': key() });
async function posted(who: string, url: string, body: Json, status = 201): Promise<Json> {
  const response = await post(who, url, body);
  if (response.statusCode !== status) throw new Error(`${url}: ${response.statusCode} ${response.body}`);
  return response.json();
}
const cents = (value: string) => Math.round(Number(value) * 100);

let start = '';
let range = '';
const o = {} as Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G', Json>;
let waiter: string;
let rider: string;
let area: { id: string; fields: Record<string, string> };
let cashier2Shift: string;
let other: { orderId: string; itemId: string };

async function list(who: string, query: string): Promise<Json[]> {
  const rows: Json[] = [];
  let cursor: string | undefined;
  do {
    const response = await h.ok(who, 'GET', `/api/pos/orders?${query}&limit=500${cursor ? `&cursor=${cursor}` : ''}`);
    rows.push(...(response.json() as Json[]));
    cursor = response.headers['x-next-cursor'] as string | undefined;
  } while (cursor);
  return rows;
}
const ids = async (filter: string, who = 'Manager') => (await list(who, `${range}&view=full${filter}`)).map(row => row.id as string).sort();
const idsOf = (...names: (keyof typeof o)[]) => names.map(name => o[name].id as string).sort();

/** A second branch with its own menu, day, shift, one order and its whole-order cancellation (all through the API). */
async function otherBranch() {
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  const dept = (await h.ok('OtherOwner', 'POST', '/api/pos/departments', { name: uniq('Grill') })).json().id;
  const category = (await h.ok('OtherOwner', 'POST', '/api/pos/menu/categories', { name: uniq('Cat') })).json().id;
  const item = (await h.ok('OtherOwner', 'POST', '/api/pos/menu/items', {
    kind: 'ITEM', name: uniq('Tikka'), category_id: category, department_id: dept, sizes: [{ name: 'Regular', price: '500' }],
  })).json();
  const counter = (await h.ok('OtherOwner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id;
  await h.ok('OtherOwner', 'POST', '/api/pos/days/start', {});
  await f.openShift('OtherOwner', counter, '0');
  const version = (await h.admin.query('SELECT version::text AS v FROM pos_menu_version WHERE branch_id = $1', [OTHER_BRANCH])).rows[0].v as string;
  const order = await f.send('OtherOwner', {
    pos_counter_id: counter, order_type: 'TAKEAWAY', menu_version: version, expected_total: '500.00', lines: [ITEM(item.sizes[0].id, 1, '500.00')],
    customer_name: 'Zeenat other',
  });
  await posted('OtherOwner', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '500' });
  return { orderId: order.id as string, itemId: item.id as string };
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  start = new Date(Date.now() - 60_000).toISOString();
  await f.openShift('Cashier', m.counter, '0');
  cashier2Shift = (await f.openShift('Cashier2', m.counter2, '0')).id;
  await f.openShift('Manager', m.counter3, '0');
  waiter = (await h.ok('Manager', 'POST', '/api/pos/waiters', { name: uniq('Ali') })).json().id;
  rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  area = await h.deliveryAreaFixture('150');

  // B: dine-in (table, waiter, 3 covers); the mango cancelled before Ready (no spare); 100 off the order.
  o.B = await f.send('Cashier', { ...f.dineIn([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.mango.size, 1, '300.00')], '1500.00'), waiter_id: waiter, covers: 3 });
  const mangoLine = o.B.lines.find((l: Json) => l.menu_item_size_id === m.mango.size);
  await posted('Manager', `/api/pos/orders/${o.B.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: mangoLine.id, quantity: 1 }], reason: 'Changed mind', expected_amount: '300' });
  await posted('Manager', `/api/pos/orders/${o.B.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '100', reason: 'Regular guest', expected_amount: '100' });
  // Tax from here (16 % exclusive; it cannot change while an order is out with a rider).
  await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, receipt_header: null, receipt_footer: null });
  // C: delivery (area charge 150) by Cashier2, handed to the rider unpaid (WITH_RIDER).
  o.C = await f.send('Cashier2', { ...f.delivery(f.burger(1), '850.00'), ...area.fields });
  await posted('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [o.C.id], confirm_not_ready: true });
  // D: 2 pizzas Ready, the whole order cancelled (a spare of 2), the spare wasted.
  o.D = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${o.D.tickets[0].id}/ready`, {}, 200);
  const whole = await posted('Manager', `/api/pos/orders/${o.D.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '2400' });
  await h.ok('Manager', 'POST', `/api/pos/spares/${whole.cancellation.lines[0].spare_id}/waste`, { reason: 'Went cold' }, 200);
  // E: pizza + Pepsi; the pizza Ready, its line cancelled (a spare of 1, used for G); the Pepsi stays (UNPAID).
  o.E = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.pepsi.size, 1, '100.00')], '1300.00'));
  const ePizza = o.E.lines.find((l: Json) => l.menu_item_size_id === m.pizza.medium);
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ePizza.ticket_id}/ready`, {}, 200);
  const line = await posted('Manager', `/api/pos/orders/${o.E.id}/cancellations`,
    { scope: 'LINES', lines: [{ line_id: ePizza.id, quantity: 1 }], reason: 'Wrong item', expected_amount: '1200' });
  o.G = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
  await h.ok('PizzaScreen', 'POST', `/api/kds/spares/${line.cancellation.lines[0].spare_id}/use`, { line_id: o.G.lines[0].id }, 200);
  const a = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00', m.counter,
    { customer_name: '=Zeenat, "VIP"', customer_phone: '0321 5550001', order_reference: 'LEA-7' }), f.payment('348.00', [f.cash('348.00')]));
  o.A = { ...a.order, bill: a.bill };
  await h.ok('Cashier', 'POST', `/api/pos/orders/${o.A.id}/done`, { confirm_not_ready: true }, 200);
  const fo = await f.paid('Cashier2', f.takeaway(f.burger(1), '850.00', m.counter2), f.payment('986.00', [f.card('986.00', '4321')]));
  o.F = { ...fo.order, bill: fo.bill };
  range = `from=${encodeURIComponent(start)}&to=${encodeURIComponent(new Date(Date.now() + 60 * 60_000).toISOString())}`;
  other = await otherBranch();
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('GET /api/pos/orders widened (contract 4)', () => {
  it('the board query is unchanged: state + default day, the same row keys; with from / to the state may be left out (newest first)', async () => {
    const board = (await h.ok('Cashier', 'GET', '/api/pos/orders?state=IN_KITCHEN&limit=200')).json() as Json[];
    expect(board.length).toBeGreaterThan(0);
    for (const row of board) expect(Object.keys(row)).toEqual(BOARD_KEYS);
    expect((await h.call('Cashier', 'GET', '/api/pos/orders')).statusCode).toBe(400);
    const all = await list('Cashier', range);
    expect(all.map(r => r.id).sort()).toEqual(idsOf('A', 'B', 'C', 'D', 'E', 'F', 'G'));
    for (const row of all) expect(Object.keys(row)).toEqual(BOARD_KEYS);
    const times = all.map(r => r.created_at as string);
    expect([...times].sort().reverse()).toEqual(times);
    // Paging without a state: 2 per page, the same orders once each.
    const seen: string[] = [];
    let cursor = '';
    for (let page = 0; page < 10; page += 1) {
      const response = await h.ok('Cashier', 'GET', `/api/pos/orders?${range}&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...response.json().map((r: Json) => r.id));
      cursor = (response.headers['x-next-cursor'] as string | undefined) ?? '';
      if (!cursor) break;
    }
    expect(seen).toEqual(all.map(r => r.id));
    // A range in the future: nothing. A range with a state and a day.
    const later = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    expect(await list('Cashier', `from=${encodeURIComponent(later)}&to=${encodeURIComponent(new Date(Date.now() + 3 * 60 * 60_000).toISOString())}`)).toEqual([]);
    const done = (await list('Cashier', `${range}&state=DONE&day_id=${o.A.business_day_id}`)).map(r => r.id).sort();
    expect(done).toEqual(all.filter(r => r.kitchen_status === 'DONE').map(r => r.id).sort());
    expect(done).toEqual(expect.arrayContaining(idsOf('A', 'D')));
    expect((await h.call('Cashier', 'GET', `/api/pos/orders?${range}&bogus=1`)).statusCode).toBe(400);
  });

  it('each filter group narrows to exactly the matching orders', async () => {
    const cases: [string, (keyof typeof o)[]][] = [
      ['', ['A', 'B', 'C', 'D', 'E', 'F', 'G']],
      ['&order_type=DELIVERY', ['C']],
      ['&order_type=DINE_IN&order_type=DELIVERY', ['B', 'C']],
      ['&payment_state=PAID', ['A', 'F']],
      ['&payment_state=WITH_RIDER', ['C']],
      ['&payment_state=CANCELLED', ['D']],
      ['&payment_state=UNPAID,APPROVAL_PENDING', ['B', 'E', 'G']],
      [`&method=${f.methods().card}`, ['F']],
      [`&method=${f.methods().cash}&payment_state=PAID`, ['A']],
      [`&shift_id=${cashier2Shift}`, ['F']],
      [`&received_by=${h.users.Cashier2!.id}`, ['F']],
      [`&placed_by=${h.users.Cashier2!.id}`, ['C', 'F']],
      ['&customer=zeen', ['A']],
      ['&customer=5550001', ['A']],
      [`&customer=${encodeURIComponent('0300-7654321')}`, ['C']],
      ['&customer=SARA', ['C']],
      [`&item_id=${m.mango.id}`, ['A', 'B']],
      [`&item_id=${m.pizza.id}`, ['B', 'D', 'E', 'G']],
      [`&table_id=${m.table}`, ['B']],
      [`&waiter_id=${waiter}`, ['B']],
      [`&rider_id=${rider}`, ['C']],
      [`&area_id=${area.id}`, ['C']],
      [`&token=${o.A.token_no}`, ['A']],
      [`&bill_no=${o.F.bill.bill_number}`, ['F']],
      [`&order_no=${o.D.order_number}`, ['D']],
      ['&reference=lea', ['A']],
      ['&search=ZEEN', ['A']],
      [`&item_id=${other.itemId}`, []],
    ];
    for (const [filter, expected] of cases) expect([filter, await ids(filter)]).toEqual([filter, idsOf(...expected)]);
  });

  it('view=full: the Done-orders columns; money as the order detail (bill, rider hand-over, money now with tax)', async () => {
    const rows = new Map((await list('Manager', `${range}&view=full`)).map(row => [row.id as string, row]));
    const a = rows.get(o.A.id)!;
    expect(a).toMatchObject({
      bill_id: o.A.bill.id, bill_number: o.A.bill.bill_number, received_by: h.users.Cashier!.id, received_by_name: 'Cashier Person',
      placed_by: h.users.Cashier!.id, placed_by_name: 'Cashier Person', payment_methods: ['Cash'], order_reference: 'LEA-7', payment_state: 'PAID',
      subtotal: '300.00', cancelled_total: '0.00', discount_total: '0.00', tax_amount: '48.00', delivery_charge: '0.00', grand_total: '348.00',
      paid: '348.00', due: '0.00', shift_id: expect.any(String), paid_at: expect.any(String),
    });
    expect(rows.get(o.F.id)).toMatchObject({ payment_methods: ['Card'], received_by_name: 'Cashier2 Person', grand_total: '986.00', paid: '986.00' });
    const b = rows.get(o.B.id)!;
    expect(b).toMatchObject({ pos_table_id: m.table, waiter_id: waiter, covers: 3, cancelled_total: '300.00', discount_total: '100.00',
      tax_amount: '176.00', grand_total: '1276.00', paid: '0.00', due: '1276.00', bill_id: null, payment_methods: [] });
    const c = rows.get(o.C.id)!;
    expect(c).toMatchObject({ rider_id: rider, rider_name: expect.stringContaining('Imran'), delivery_area_id: area.id, area_name: expect.any(String),
      delivery_charge: '150.00', payment_state: 'WITH_RIDER' });
    expect(rows.get(o.D.id)).toMatchObject({ payment_state: 'CANCELLED', due: '0.00' });
    for (const name of ['A', 'B', 'C', 'D', 'G'] as const) {
      const detail = (await h.ok('Manager', 'GET', `/api/pos/orders/${o[name].id}`)).json();
      const row = rows.get(o[name].id)!;
      expect([name, row.grand_total, row.cancelled_total, row.discount_total, row.tax_amount ?? null])
        .toEqual([name, detail.figures.bill_total, detail.figures.cancelled_total, detail.figures.discount_total, detail.figures.tax?.amount ?? '0.00']);
      const board = Object.fromEntries(BOARD_KEYS.map(k => [k, row[k]]));
      expect((await list('Manager', `${range}&order_no=${detail.order_number}`))[0]).toEqual(board);
    }
  });
});

describe('GET /api/pos/orders/summary', () => {
  it('count and money are the sums of exactly the listed rows, for several filters; strict; branch from the session', async () => {
    for (const filter of ['', '&payment_state=PAID', '&order_type=TAKEAWAY', `&placed_by=${h.users.Cashier!.id}`, '&payment_state=UNPAID,WITH_RIDER']) {
      const rows = await list('Manager', `${range}&view=full${filter}`);
      const summary = (await h.ok('Manager', 'GET', `/api/pos/orders/summary?${range}${filter}`)).json();
      expect(Object.keys(summary)).toEqual(['count', ...MONEY]);
      const sums = Object.fromEntries(MONEY.map(k => [k, (rows.reduce((n, r) => n + cents(r[k]), 0) / 100).toFixed(2)]));
      expect([filter, summary]).toEqual([filter, { count: rows.length, ...sums }]);
    }
    const all = (await h.ok('Manager', 'GET', `/api/pos/orders/summary?${range}`)).json();
    expect(all).toMatchObject({ count: 7, paid: '1334.00' });
    expect((await h.call('Manager', 'GET', `/api/pos/orders/summary?${range}&limit=5`)).statusCode).toBe(400);
    expect((await h.ok('OtherOwner', 'GET', `/api/pos/orders/summary?${range}`)).json()).toMatchObject({ count: 1, due: '0.00' });
  });
});

describe('GET /api/pos/orders/export.csv', () => {
  it('the day report CSV permission; header, one line per order, formula-safe and quoted cells, plain money', async () => {
    const refused = await h.call('Cashier', 'GET', `/api/pos/orders/export.csv?${range}`);
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    const response = await h.ok('Manager', 'GET', `/api/pos/orders/export.csv?${range}`);
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="orders.csv"');
    const lines = response.body.replace(/^\ufeff/, '').split('\r\n');
    expect(lines[0]).toBe('order_number,bill_number,token,order_type,reference,kitchen_status,payment_state,order_time,paid_time,counter,table,waiter,covers,'
      + 'customer,placed_by,received_by,payment_methods,rider,area,subtotal,cancelled,discount,tax,delivery_charge,grand_total,paid,due,bill_label');
    expect(lines).toHaveLength(1 + 7 + 1);
    const lineA = lines.find(l => l.startsWith(`${o.A.order_number},`))!;
    expect(lineA).toContain(`"'=Zeenat, ""VIP"""`);
    expect(lineA).toMatch(new RegExp(`,300.00,0.00,0.00,48.00,0.00,348.00,348.00,0.00,${lineA.split(',')[1]}$`)); // Mahir 11.3: + bill_label, last
    expect(response.body).not.toContain('0321 5550001');
    expect(response.body).not.toContain('Zeenat other');
    const narrow = await h.ok('Manager', 'GET', `/api/pos/orders/export.csv?${range}&payment_state=CANCELLED`);
    expect(narrow.body.split('\r\n').filter(Boolean)).toHaveLength(2);
    expect((await h.call('Manager', 'GET', '/api/pos/orders/export.csv?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z')).statusCode).toBe(400);
  });
});

describe('GET /api/pos/orders/cancellations (2.2)', () => {
  it('whole-order and line cancellations of the day: order, what, amount, reason, who, approver, spare state; newest first; paged', async () => {
    const rows = (await h.ok('Cashier', 'GET', '/api/pos/orders/cancellations')).json() as Json[];
    expect(rows.map(r => r.order_id)).toEqual([o.E.id, o.D.id, o.B.id]);
    const [e, d, b] = rows as [Json, Json, Json];
    expect(d).toMatchObject({ scope: 'ORDER', order_number: o.D.order_number, order_type: 'TAKEAWAY', token_no: o.D.token_no, amount: '2400.00',
      reason: 'Customer left', requested_by_name: 'Manager Person', approved_by_name: null, business_day_id: o.D.business_day_id, created_at: expect.any(String) });
    expect(d.lines).toEqual([expect.objectContaining({ quantity: 2, stage: 'AFTER_READY', spare_state: 'WASTED', label: expect.any(String) })]);
    expect(e).toMatchObject({ scope: 'LINES', amount: '1200.00', reason: 'Wrong item' });
    expect(e.lines).toEqual([expect.objectContaining({ quantity: 1, spare_state: 'USED' })]);
    expect(b.lines).toEqual([expect.objectContaining({ quantity: 1, stage: 'BEFORE_READY', spare_id: null, spare_state: 'NONE' })]);
    const first = await h.ok('Cashier', 'GET', '/api/pos/orders/cancellations?limit=2');
    expect(first.json().map((r: Json) => r.order_id)).toEqual([o.E.id, o.D.id]);
    const next = await h.ok('Cashier', 'GET', `/api/pos/orders/cancellations?limit=2&cursor=${first.headers['x-next-cursor']}`);
    expect(next.json().map((r: Json) => r.order_id)).toEqual([o.B.id]);
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/cancellations?${range}`)).json().map((r: Json) => r.order_id)).toEqual([o.E.id, o.D.id, o.B.id]);
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/cancellations?day_id=${o.D.business_day_id}`)).json()).toHaveLength(3);
    expect((await h.call('Cashier', 'GET', '/api/pos/orders/cancellations?order_id=x')).statusCode).toBe(400);
  });

  it('an open spare shows OPEN', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${order.tickets[0].id}/ready`, {}, 200);
    await posted('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1200' });
    const rows = (await h.ok('Cashier', 'GET', '/api/pos/orders/cancellations')).json() as Json[];
    expect(rows[0]).toMatchObject({ order_id: order.id, scope: 'ORDER', lines: [expect.objectContaining({ spare_state: 'OPEN' })] });
  });
});

describe('branch isolation and permissions', () => {
  it("another branch's orders and cancellations are never shown; each branch sees only its own", async () => {
    const mine = await list('Manager', `${range}&view=full`);
    expect(mine.map(r => r.id)).not.toContain(other.orderId);
    expect(await ids('&customer=other')).toEqual([]);
    const theirs = await list('OtherOwner', `${range}&view=full`);
    expect(theirs.map(r => r.id)).toEqual([other.orderId]);
    const theirCancels = (await h.ok('OtherOwner', 'GET', '/api/pos/orders/cancellations')).json() as Json[];
    expect(theirCancels.map(r => r.order_id)).toEqual([other.orderId]);
    const myCancels = (await h.ok('Manager', 'GET', `/api/pos/orders/cancellations?${range}`)).json() as Json[];
    expect(myCancels.map(r => r.order_id)).not.toContain(other.orderId);
    // Another branch's day id: nothing.
    expect((await h.ok('Manager', 'GET', `/api/pos/orders/cancellations?day_id=${theirs[0]!.business_day_id}`)).json()).toEqual([]);
    expect(await list('Manager', `state=DONE&day_id=${theirs[0]!.business_day_id}`)).toEqual([]);
    const csv = (await h.ok('OtherOwner', 'GET', `/api/pos/orders/export.csv?${range}`)).body.split('\r\n').filter(Boolean);
    expect(csv).toHaveLength(2);
  });

  it('a department screen (no pos.order.view) gets 403 on every list read', async () => {
    for (const url of [`/api/pos/orders?${range}`, `/api/pos/orders/summary?${range}`, '/api/pos/orders/cancellations', `/api/pos/orders/export.csv?${range}`]) {
      const response = await h.call('PizzaScreen', 'GET', url);
      expect([url, response.statusCode]).toEqual([url, 403]);
    }
  });
});

describe('the order-list money agrees with readOrderFigures (order-sql.ts ORDER_MONEY_FROM is a deliberate copy)', () => {
  it('for every listed order (bill, rider hand-over, money now; discount, cancellation, delivery charge, tax, refund) the figures are equal', async () => {
    // H: a delivery order (area charge 150) with 50 off, paid in cash to the Manager, then 100 of it refunded from his drawer.
    const h1 = await f.send('Cashier', { ...f.delivery(f.burger(1), '850.00'), ...area.fields });
    await posted('Manager', `/api/pos/orders/${h1.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Late delivery', expected_amount: '50' });
    const before = await readOrderFigures(h.runtime, h1.id);
    const pay = await f.payLater('Manager', h1.id, f.payment(before.bill_total, [f.cash(before.bill_total)]));
    if (pay.statusCode !== 201) throw new Error(`pay: ${pay.statusCode} ${pay.body}`);
    const bill = pay.json().bill;
    const cashPart = (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1', [bill.id])).rows[0].id;
    await posted('Manager', `/api/pos/bills/${bill.id}/refunds`,
      { parts: [{ payment_id: cashPart, amount: '100' }], reason: 'Cold food', expected_refundable: before.bill_total });

    const rows = await list('Manager', `${range}&view=full`);
    expect(rows.map(row => row.id)).toContain(h1.id);
    const seen = { bill: 0, handover: 0, now: 0, discount: 0, cancelled: 0, delivery: 0, tax: 0, refund: 0 };
    for (const row of rows) {
      const figures = await readOrderFigures(h.runtime, row.id);
      expect([row.order_number, row.subtotal, row.cancelled_total, row.discount_total, row.delivery_charge, row.tax_amount, row.grand_total])
        .toEqual([row.order_number, figures.items_total, figures.cancelled_total, figures.discount_total, figures.delivery_charge,
          figures.tax?.amount ?? '0.00', figures.bill_total]);
      expect([row.order_number, row.paid]).toEqual([row.order_number, row.bill_id === null ? '0.00' : figures.bill_total]);
      if (row.bill_id !== null) seen.bill += 1;
      else if (row.payment_state === 'WITH_RIDER') seen.handover += 1;
      else seen.now += 1;
      if (figures.discount_total !== '0.00') seen.discount += 1;
      if (figures.cancelled_total !== '0.00') seen.cancelled += 1;
      if (figures.delivery_charge !== '0.00') seen.delivery += 1;
      if ((figures.tax?.amount ?? '0.00') !== '0.00') seen.tax += 1;
      if (figures.refunded_total !== '0.00') seen.refund += 1;
    }
    // Every case is really covered (A, F, H billed; C with the rider; B a discount and a cancellation; H refunded).
    for (const [name, n] of Object.entries(seen)) expect([name, n > 0]).toEqual([name, true]);
    const hRow = rows.find(row => row.id === h1.id)!;
    expect(hRow).toMatchObject({ discount_total: '50.00', delivery_charge: '150.00', paid: before.bill_total, due: '0.00' });
  });
});
