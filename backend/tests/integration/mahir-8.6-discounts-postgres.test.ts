import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORDER_TYPES } from '../../src/pos/domain/order-types.js';
import { addMoney } from '../../src/pos/domain/sales-report.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md 5, AC-4 to AC-6): the Discounts report
 * against the Sale report's Discount (D-1), and by hand, on real PostgreSQL through the API over the business days of
 * helpers/sales-days.ts with more discounts at the end of day 2 and on the open day.
 */
const { h, f, DATES, get, post, asOwner, seed } = salesDays('m86d');
let m: Menu;
const RANGES: [number, number][] = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]];
const orders: Record<string, Json> = {};
const user = (who: string) => h.users[who]!.id;
const url = (view: string, from: string, to = from, more = '') => `/api/pos/reports/discounts?view=${view}&from=${from}&to=${to}${more}`;
const summary = (from: string, to = from, more = '') => get(url('summary', from, to, more));
const list = (from: string, to = from, more = '') => get(url('orders', from, to, more));
const csv = async (view: string, from: string, to = from) => (await h.ok('Manager', 'GET', url(view, from, to).replace('?', '.csv?'))).body;
const still = (x: Json): Json => ({ ...x, server_time: null });
const everything = async (date: string) => [still(await summary(date)), still(await list(date)), await csv('summary', date), await csv('orders', date)];

const discount = async (order: Json, line: string | null, kind: 'AMOUNT' | 'PERCENT', value: string, expected: string, reason = 'Regular customer', who = 'Manager', approver = '') => {
  const answer = (await h.ok(who, 'POST', `/api/pos/orders/${order.id}/discounts`, { line_id: line, kind, value, reason, expected_amount: expected }, approver ? 202 : 201, { 'idempotency-key': key() })).json();
  if (approver) await h.ok(approver, 'POST', `/api/pos/approval-requests/${answer.approval_request.id}/decision`, { decision: 'APPROVE' }, 200);
  return answer;
};
const cancel = (order: Json, body: Json) => post('Manager', `/api/pos/orders/${order.id}/cancellations`, { reason: 'Customer refused', ...body });
const lineOf = (order: Json, size: string) => order.lines.find((l: Json) => l.menu_item_size_id === size).id as string;
const pay = async (order: Json, total: string) => { expect((await f.payLater('Cashier', order.id, f.payment(total, [f.cash(total)]))).statusCode).toBe(201); };
let rider: string;
const out = (list_: Json[]) => post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: list_.map(x => x.id), change_amount: '0', confirm_not_ready: true });
let dayTwoBefore: unknown[];

beforeAll(async () => {
  await seed({
    endOfDay2: async menu => {
      m = menu;
      const [P, M, B] = [m.pizza.medium, m.mango.size, m.burger];
      rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: 'Rider D', phone: '0300 1112226' })).json().id;
      const sent = async (name: string, lines: unknown[], total: string) => { orders[name] = await f.send('Cashier', f.delivery(lines, total)); return orders[name]!; };
      // 2 700: 10 % of the order, then 240 off the pizzas: 246 + 240.
      const mixed = await sent('mixed', [ITEM(P, 2, '2400.00'), ITEM(M, 1, '300.00')], '2700.00');
      await discount(mixed, null, 'PERCENT', '10', '270');
      await discount(mixed, lineOf(mixed, P), 'AMOUNT', '240', '240', 'Khana der se mila');
      // 1 150 free by two discounts: the burger's whole price and 100 % of the rest; asked by the Cashier, approved by the Owner and the Manager.
      const twice = await sent('twice', [ITEM(B, 1, '850.00'), ITEM(M, 1, '300.00')], '1150.00');
      await discount(twice, lineOf(twice, B), 'AMOUNT', '850', '850', 'Staff ka khana', 'Cashier', 'Owner');
      await discount(twice, null, 'PERCENT', '100', '300', 'staff  KA khana', 'Cashier', 'Manager');
      // 1 700 with 100 %, one burger cancelled: 850 of 850.
      const rest = await sent('rest', [ITEM(B, 2, '1700.00')], '1700.00');
      await discount(rest, null, 'PERCENT', '100', '1700', 'Staff ka khana');
      await cancel(rest, { scope: 'LINES', lines: [{ line_id: lineOf(rest, B), quantity: 1 }], expected_amount: '850' });
      // Changed: 10 % removed, 15 % given.
      const changed = await sent('changed', [ITEM(M, 1, '300.00')], '300.00');
      const removed = await discount(changed, null, 'PERCENT', '10', '30');
      await h.ok('Manager', 'POST', `/api/pos/discounts/${removed.discount.id}/remove`, { reason: 'Wrong percent' }, 200);
      await discount(changed, null, 'PERCENT', '15', '45');
      await out([mixed, twice, rest, changed]);
      // 100 %, then cancelled whole on its own day: 0 items left, nothing counts, not free.
      const gone = await sent('gone', [ITEM(M, 1, '300.00')], '300.00');
      await discount(gone, null, 'PERCENT', '100', '300');
      await cancel(gone, { scope: 'ORDER', expected_amount: '300' });
      // The discounted line cancelled, the rest paid (300 and 16 % tax).
      const line = orders.line = await f.send('Cashier', f.takeaway([ITEM(B, 1, '850.00'), ITEM(M, 1, '300.00')], '1150.00'));
      await discount(line, lineOf(line, B), 'AMOUNT', '100', '100');
      await cancel(line, { scope: 'LINES', lines: [{ line_id: lineOf(line, B), quantity: 1 }], expected_amount: '850' });
      await pay(line, '348.00');
      // Paid, refunded whole on day 3.
      const paid = orders.paid = await f.send('Cashier', f.takeaway([ITEM(P, 2, '2400.00')], '2400.00'));
      await discount(paid, null, 'PERCENT', '7.5', '180');
      orders.bill = (await f.payLater('Cashier', paid.id, f.payment('2575.20', [f.card('2575.20', 'CD')]))).json().bill;
    },
  });
  dayTwoBefore = await everything(DATES[1]!);
  // The open day: a paid discount on an item, and an unpaid order with one (not in the sale yet).
  const open = orders.open = await f.send('Cashier', f.dineIn([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
  await discount(open, lineOf(open, m.pizza.medium), 'PERCENT', '10', '120', 'Khana der se mila');
  await pay(open, '1252.80');
  orders.unpaid = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
  await discount(orders.unpaid!, null, 'PERCENT', '50', '150');
}, 300_000);
afterAll(async () => { await h.tearDown(); });

/** D-1, D-2 against the Sale report, for a range: whole, by order type, by day. */
async function equal(from: string, to: string) {
  for (const type of ['', ...ORDER_TYPES]) {
    const more = type && `&order_type=${type}`;
    const [r, rows, sale] = [await summary(from, to, more), await list(from, to, more), await get(`/api/pos/reports/sales?by=day&from=${from}&to=${to}${more}`)];
    expect([from, to, type, r.total.amount, r.sale_items]).toEqual([from, to, type, sale.total.discounts, sale.total.items]);
    expect([from, to, type, rows.total.amount, addMoney(rows.rows.map((x: Json) => x.amount))]).toEqual([from, to, type, sale.total.discounts, sale.total.discounts]);
    const byDay = new Map(r.by_day.map((x: Json) => [x.key, x.amount]));
    for (const line of sale.lines) expect([type, line.key, byDay.get(line.key) ?? '0.00']).toEqual([type, line.key, line.discounts]);
    for (const table of ['by_giver', 'by_approver', 'by_reason', 'by_type', 'by_day']) {
      expect([type, table, addMoney(r[table].map((x: Json) => x.amount)), r[table].reduce((sum: number, x: Json) => sum + x.count, 0)]).toEqual([type, table, r.total.amount, r.total.count]);
    }
  }
  const [r, byType] = [await summary(from, to), await get(`/api/pos/reports/sales?by=order_type&from=${from}&to=${to}`)];
  const mine = new Map(r.by_type.map((x: Json) => [x.key, x.amount]));
  for (const line of byType.lines) expect([line.key, mine.get(line.key) ?? '0.00']).toEqual([line.key, line.discounts]);
}

describe('AC-4: D-1, the Sale report\'s Discount', () => {
  it.each(RANGES)('days %i to %i: the total, by day and by order type; the items before discount', async (from, to) => { await equal(DATES[from]!, DATES[to]!); });

  it('day 2 by hand: every table; the removed one, the cancelled line and the cancelled order do not count', async () => {
    const r = await summary(DATES[1]!);
    // 246 + 240, 850 + 300, 850, 45, 180.
    expect(r.total).toEqual({ orders: 5, count: 7, amount: '2711.00', share: '100.0', per_order: '542.20' });
    const rows = (table: string) => r[table].map((x: Json) => [x.name ?? x.key, x.orders, x.amount, x.share, x.per_order]);
    expect(rows('by_giver')).toEqual([['Manager Person', 4, '1561.00', '57.6', '390.25'], ['Cashier Person', 1, '1150.00', '42.4', '1150.00']]);
    expect(rows('by_approver')).toEqual([['self', 4, '1561.00', '57.6', '390.25'], [expect.stringMatching(/^Owner/), 1, '850.00', '31.4', '850.00'], ['Manager Person', 1, '300.00', '11.1', '300.00']]);
    expect(rows('by_reason')).toEqual([['Staff ka khana', 2, '2000.00', '73.8', '1000.00'], ['Regular customer', 3, '471.00', '17.4', '157.00'], ['Khana der se mila', 1, '240.00', '8.9', '240.00']]);
    expect(rows('by_type')).toEqual([['DELIVERY', 4, '2531.00', '93.4', '632.75'], ['TAKEAWAY', 1, '180.00', '6.6', '180.00']]);
    expect(rows('by_day')).toEqual([[DATES[1], 5, '2711.00', '100.0', '542.20']]);
    // D-3: the one made free by two discounts, and the one whose rest is free.
    expect(r.free).toEqual({ orders: 2, amount: '2000.00' });
    expect(r.sale_share).toBe((271100 / Number(r.sale_items)).toFixed(2));
  });

  it('the list by hand: a row per discount, on the bill or the item, what it is counted on, given and counted, free, who and "Khud"', async () => {
    const row = (x: Json) => [Object.keys(orders).find(name => orders[name]!.id === x.order_id), x.item === null ? null : x.item.split(' ')[0], x.base, x.kind, x.value, x.amount, x.free, x.by, x.approved_by?.split(' ')[0] ?? null];
    const r = await list(DATES[1]!);
    expect(r.rows.map(row)).toEqual([
      ['paid', null, '2400.00', 'PERCENT', '7.50', '180.00', false, 'Manager Person', null],
      ['changed', null, '300.00', 'PERCENT', '15.00', '45.00', false, 'Manager Person', null],
      ['rest', null, '850.00', 'PERCENT', '100.00', '850.00', true, 'Manager Person', null],
      ['twice', null, '300.00', 'PERCENT', '100.00', '300.00', true, 'Cashier Person', 'Manager'],
      ['twice', 'Burger', '850.00', 'AMOUNT', '850.00', '850.00', true, 'Cashier Person', 'Owner'],
      ['mixed', 'Pizza', '2400.00', 'AMOUNT', '240.00', '240.00', false, 'Manager Person', null],
      ['mixed', null, '2460.00', 'PERCENT', '10.00', '246.00', false, 'Manager Person', null],
    ]);
    expect(r.total).toEqual({ discounts: 7, orders: 5, amount: '2711.00' });
  });

  it('the open day: the paid one counts, the unpaid order\'s does not yet, as in the Sale report', async () => {
    const r = await list(DATES[2]!);
    expect(r.rows.map((x: Json) => [x.order_id, x.amount, x.base])).toEqual([[orders.open!.id, '120.00', '1200.00']]);
    // Its item is in the Sale report's Items already.
    expect((await summary(DATES[2]!)).sale_items).toBe('2000.00');
  });

  it('the filters and their combinations: list = summary; the people and the sale do not change with the person', async () => {
    const all = await summary(DATES[0]!, DATES[2]!);
    expect([all.givers.map((x: Json) => x.name), all.approvers.map((x: Json) => x.name.split(' ')[0])]).toEqual([['Cashier Person', 'Manager Person'], ['Manager', 'Owner']]);
    for (const free of ['', '&free=yes']) for (const by of ['', `&by=${user('Manager')}`, `&by=${user('Cashier')}`]) for (const who of ['', '&approved_by=self', `&approved_by=${user('Manager')}`, `&approved_by=${user('Owner')}`]) {
      const more = free + by + who;
      const [r, rows] = [await summary(DATES[0]!, DATES[2]!, more), await list(DATES[0]!, DATES[2]!, more)];
      expect([more, rows.total]).toEqual([more, { discounts: r.total.count, orders: r.total.orders, amount: r.total.amount }]);
      expect([more, addMoney(rows.rows.map((x: Json) => x.amount))]).toEqual([more, r.total.amount]);
      expect([r.givers, r.approvers, r.sale_items]).toEqual([all.givers, all.approvers, all.sale_items]);
      if (free) expect(r.total.amount).toBe(r.free.amount);
    }
    // Only a total that is the Sale report's is called so: in the answer and in the CSV of both views.
    const equalNote = 'Total Sale report ke';
    for (const [more, same] of [['', true], ['&order_type=DELIVERY', true], ['&free=yes', false], [`&by=${user('Manager')}`, false], ['&approved_by=self', false]] as const) {
      for (const view of ['summary', 'orders']) {
        const at = url(view, DATES[0]!, DATES[2]!, more);
        expect([at, (await get(at)).is_sale_total, (await h.ok('Manager', 'GET', at.replace('?', '.csv?'))).body.includes(equalNote)]).toEqual([at, same, same]);
      }
    }
    const amount = async (more: string) => (await summary(DATES[0]!, DATES[2]!, more)).total.amount;
    expect(await amount('&free=yes')).toBe('2000.00');
    expect(await amount(`&approved_by=${user('Owner')}`)).toBe('850.00');
    expect(await amount(`&free=yes&by=${user('Manager')}`)).toBe('850.00');
    // 240 + 2 711 + 120 less what the Cashier gave.
    expect(await amount('&approved_by=self')).toBe('1921.00');
  });

  it('a closed day stays, to the byte, and equal, after next-day events: a rider\'s unpaid order cancelled, one received, a whole refund', async () => {
    await cancel(orders.mixed!, { scope: 'ORDER', expected_amount: '2700', food_came_back: true });
    await cancel(orders.twice!, { scope: 'ORDER', expected_amount: '1150', food_came_back: true });
    const handover = (await h.admin.query('SELECT id, amount_due::text AS due FROM pos_rider_handover WHERE order_id = $1', [orders.changed!.id])).rows[0];
    await post('Cashier', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover.id }], change_slip_ids: [], expected_total: handover.due });
    const part = (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1', [orders.bill!.id])).rows[0].id;
    await f.openShift('Manager', m.counter3, '5000');
    await post('Manager', `/api/pos/bills/${orders.bill!.id}/refunds`, { parts: [{ payment_id: part, amount: '2575.20', reference: 'CDR' }], reason: 'Returned', expected_refundable: '2575.20', cancel: { scope: 'ORDER', food_came_back: true } });
    expect(await everything(DATES[1]!)).toEqual(dayTwoBefore);
    for (const [from, to] of RANGES) await equal(DATES[from]!, DATES[to]!);
  }, 60_000);
});

describe('AC-5, AC-6: privacy, permission, branch, limits, pages', () => {
  it('P-1; 401, 403; the Accountant reads it; another branch sees nothing, people included', async () => {
    await h.addUser('Accountant', 'ACCOUNTANT');
    for (const view of ['summary', 'orders']) {
      const texts = [JSON.stringify(await get(url(view, DATES[0]!, DATES[2]!))), await csv(view, DATES[0]!, DATES[2]!)];
      for (const text of texts) for (const secret of ['Sara', '0300 ', '7654321', '9998887', 'House 1', 'phone', 'address', 'customer_']) expect([secret, text.includes(secret)]).toEqual([secret, false]);
      for (const at of [url(view, DATES[2]!), url(view, DATES[2]!).replace('?', '.csv?')]) {
        for (const who of ['Cashier', 'NoReport']) expect([at, who, (await h.call(who, 'GET', at)).statusCode]).toEqual([at, who, 403]);
        expect((await h.app.inject({ method: 'GET', url: at })).statusCode).toBe(401);
        expect((await h.call('Accountant', 'GET', at)).statusCode).toBe(200);
      }
      const other = await get(url(view, DATES[0]!, DATES[2]!), 'Other');
      expect([other.days, other.givers, other.approvers, other.total.amount]).toEqual([0, [], [], '0.00']);
    }
    expect(await summary(DATES[0]!, DATES[2]!, `&by=${user('Other')}`)).toMatchObject({ total: { orders: 0, amount: '0.00' }, by_giver: [] });
  });

  it('31 days pass, 32 are refused; bad view, free, people, cursor; an empty range', async () => {
    expect((await h.call('Manager', 'GET', url('summary', '2026-12-01', '2026-12-31'))).statusCode).toBe(200);
    for (const at of [url('summary', '2026-12-01', '2027-01-01'), url('items', DATES[2]!), url('summary', DATES[2]!, DATES[2]!, '&cursor=x'),
      ...['&free=no', '&by=self', '&approved_by=me', '&cursor=x', '&order_type=ALL', '&customer=1'].map(x => url('orders', DATES[2]!, DATES[2]!, x))]) {
      const r = await h.call('Manager', 'GET', at);
      expect([at, r.statusCode, r.json().error]).toEqual([at, 400, 'VALIDATION_ERROR']);
    }
    expect(await summary('2020-01-01', '2020-01-05')).toMatchObject({ days: 0, total: { orders: 0, amount: '0.00', share: null, per_order: null }, sale_items: '0.00', sale_share: null });
  });

  it('pages of 50 without a gap or a repeat, equal times included; the CSV is the whole list', async () => {
    // 120 paid copies of a discounted order, past the guards, all given at one of two moments.
    const source = orders.paid!.id as string;
    const copy = async (table: string, set: string) => {
      const columns = (await h.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [table])).rows.map(x => x.column_name as string);
      const changes: Record<string, string> = Object.fromEntries(set.split('; ').map(x => x.split(' = ') as [string, string]));
      await asOwner(`INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map(c => changes[c] ?? `s.${c}`).join(', ')} FROM ${table} s CROSS JOIN generate_series(1, 120) n WHERE s.${table === 'pos_order' ? 'id' : 'order_id'} = $1`, [source]);
    };
    // A version 4 id made of a text, as the cursor takes only real ids.
    const uuid = (text: string) => `overlay(overlay(md5(${text}) placing '4' from 13) placing '8' from 17)::uuid`;
    const id = uuid('n::text');
    await copy('pos_order', `id = ${id}; order_number = 100000 + n; token_no = 5000 + n; request_key = 'copy' || n`);
    await copy('pos_bill', `id = ${uuid(`'b' || n`)}; order_id = ${id}; bill_number = 100000 + n; request_key = 'copy' || n`);
    await copy('pos_discount', `id = ${uuid(`'d' || n`)}; order_id = ${id}; created_at = s.created_at + (n % 2) * interval '1 microsecond'`);
    const pages: Json[] = [];
    for (let cursor: string | null = ''; cursor !== null; cursor = pages.at(-1)!.next_cursor) pages.push(await list(DATES[1]!, DATES[1]!, cursor && `&cursor=${cursor}`));
    expect(pages.map(x => x.rows.length)).toEqual([50, 50, 27]);
    const seen = pages.flatMap(x => x.rows as Json[]);
    expect(new Set(seen.map(x => x.id)).size).toBe(127);
    expect(pages.map(x => x.total)).toEqual(pages.map(() => ({ discounts: 127, orders: 125, amount: addMoney(seen.map(x => x.amount)) })));
    expect((await csv('orders', DATES[1]!)).split('\r\n').filter(x => x.startsWith('DISCOUNT,'))).toHaveLength(127);
    expect((await h.call('Manager', 'GET', `${url('orders', DATES[1]!).replace('?', '.csv?')}&cursor=${pages[0]!.next_cursor}`)).statusCode).toBe(400);
  });
});
