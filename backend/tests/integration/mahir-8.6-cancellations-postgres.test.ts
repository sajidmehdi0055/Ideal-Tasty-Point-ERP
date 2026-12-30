import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, addMoney, subtractMoney } from '../../src/pos/domain/sales-report.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md 5, AC-1 to AC-3, AC-5, AC-6): the
 * Cancellations report on real PostgreSQL through the API, over the business days of helpers/sales-days.ts with more
 * cancellations and held orders on the open day.
 */
const { h, f, DATES, days, get, post, asOwner, closeDay, seed } = salesDays('m86c');
let m: Menu;
const late: Record<string, Json> = {};
const orders: Record<string, Json> = {};
const user = (who: string) => h.users[who]!.id;

const url = (view: string, from: string, to = from, more = '') => `/api/pos/reports/cancellations?view=${view}&from=${from}&to=${to}${more}`;
const still = (x: Json): Json => ({ ...x, server_time: null });
const summary = (from: string, to = from, more = '') => get(url('summary', from, to, more));
const items = (from: string, to = from, more = '') => get(url('items', from, to, more));
const drafts = (from: string, to = from, more = '') => get(url('drafts', from, to, more));
const cancel = (order: Json, body: Json, who = 'Manager', status = 201) =>
  h.ok(who, 'POST', `/api/pos/orders/${order.id}/cancellations`, body, status, { 'idempotency-key': key() });
const lineOf = (order: Json, size: string) => order.lines.find((l: Json) => l.menu_item_size_id === size).id as string;
const rowsByKey = (rows: Json[]) => Object.fromEntries(rows.map(x => [x.name ?? x.key, [x.orders, x.count, x.amount]]));
const csv = async (view: string, from: string, to = from) => (await h.ok('Manager', 'GET', url(view, from, to).replace('?', '.csv?'))).body;
/** Everything the closed day `date` answers. */
const everything = async (date: string) => [still(await summary(date)), still(await items(date)), still(await drafts(date)), await csv('summary', date), await csv('items', date), await csv('drafts', date)];
let dayTwoBefore: unknown[];

/** An order out with its own rider, unpaid over the close of day 2. */
async function out(name: string, quantity: number) {
  late[name] = await f.send('Cashier', f.delivery([ITEM(m.mango.size, quantity, `${300 * quantity}.00`)], `${300 * quantity}.00`));
  const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: `Rider ${name}`, phone: '0300 1112225' })).json().id as string;
  await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [late[name]!.id], change_amount: '0', confirm_not_ready: true });
}
const draftLine = (name: string, quantity: number, price: string, more: Json = {}) =>
  ({ line_kind: 'ITEM', menu_item_id: m.mango.id, menu_item_size_id: m.mango.size, item_name: name, size_name: 'Regular', quantity, unit_price: price, addons: [], ...more });
async function hold(who: string, lines: Json[], more: Json = {}) {
  return (await post(who, '/api/pos/drafts', { pos_counter_id: m.counter, order_type: 'TAKEAWAY', lines, ...more })).json().id as string;
}
const endDraft = (who: string, id: string, how: 'discard' | 'resume') => h.ok(who, 'POST', `/api/pos/drafts/${id}/${how}`, { pos_counter_id: m.counter }, 200);

beforeAll(async () => {
  await seed({ endOfDay2: async menu => { m = menu; await out('next', 2); await out('gap', 1); } });
  dayTwoBefore = await everything(DATES[1]!);

  // An order of day 2 (600), cancelled whole on day 3: asked by the Cashier, approved by the Manager.
  const asked = (await cancel(late.next!, { scope: 'ORDER', reason: 'customer   REFUSED', expected_amount: '600', food_came_back: true }, 'Cashier', 202)).json();
  await h.ok('Manager', 'POST', `/api/pos/approval-requests/${asked.approval_request.id}/decision`, { decision: 'APPROVE' }, 200);
  // Three pizzas and a mango: one pizza cancelled, the others made Ready, then the whole order.
  const both = await f.send('Cashier', f.takeaway([ITEM(m.pizza.medium, 3, '3600.00'), ITEM(m.mango.size, 1, '300.00')], '3900.00'));
  orders.both = both;
  await cancel(both, { scope: 'LINES', lines: [{ line_id: lineOf(both, m.pizza.medium), quantity: 1 }], reason: 'Customer refused', expected_amount: '1200' });
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${both.tickets.find((t: Json) => t.department_id === m.pizzaDept).id}/ready`, { line_ids: [lineOf(both, m.pizza.medium)] }, 200);
  await cancel(both, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '2700' });
  // An item with an add-on (1 750 with the cheese), at a table.
  orders.addon = await f.send('Cashier', f.dineIn([{ ...ITEM(m.pizza.large, 1, '1750.00'), addon_ids: [m.cheese] }], '1750.00'));
  await cancel(orders.addon!, { scope: 'ORDER', reason: 'Wrong table', expected_amount: '1750' });

  // Held orders: a deal with an add-on and an extra amount, held and deleted by the Cashier; one deleted by somebody else; one resumed; one left.
  const deal = [
    { line_kind: 'DEAL', menu_item_id: m.deal.id, item_name: 'Pizza Deal', quantity: 2, unit_price: '1500' },
    { line_kind: 'DEAL_PART', menu_item_id: m.pizza.id, menu_item_size_id: m.pizza.medium, deal_part_id: m.deal.pizzaPart, item_name: 'Pizza', size_name: 'Medium', quantity: 2, unit_price: '50',
      addons: [{ addon_id: m.cheese, name: 'Cheese', unit_price: '100' }] },
    { line_kind: 'DEAL_PART', menu_item_id: m.pepsi.id, menu_item_size_id: m.pepsi.size, deal_part_id: m.deal.drinkPart, item_name: 'Pepsi', quantity: 4, unit_price: '0' },
  ];
  await endDraft('Cashier', await hold('Cashier', [...deal, draftLine('Mango', 3, '300', { addons: [{ addon_id: m.cheese, name: 'Cheese', unit_price: '20.50' }] })],
    { order_type: 'DINE_IN', pos_table_id: m.table, customer_name: 'Secret Sara', customer_phone: '0300 9998887', kitchen_remark: 'Secret remark' }), 'discard');
  await endDraft('Cashier2', await hold('Cashier', [draftLine('Mango', 1, '300', { size_name: '' })]), 'discard');
  await endDraft('Cashier', await hold('Cashier', [draftLine('Resumed', 1, '300')]), 'resume');
  await hold('Cashier', [draftLine('Left', 1, '300')]);
}, 300_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-2: the figures', () => {
  it('the open day by hand: part and whole on one order, an add-on, an order of an earlier day', async () => {
    const r = await summary(DATES[2]!);
    // 600 + (1 200 + 2 400 + 300) + 1 750; 2 + 4 + 1 items; the order with both kinds counts once, as whole.
    expect(r.total).toEqual({ orders: 3, count: 7, amount: '6250.00', share: '100.0', per_order: '2083.33' });
    expect([r.whole_orders, r.part_orders]).toEqual([3, 0]);
    expect(r.made).toEqual({ amount: '3000.00', share: '48.0' });
    // Written on day 3: the paid Pepsi and the unpaid mango of the seed, and the two here. The late order is not one of them.
    expect([r.written_orders, r.written_share]).toEqual([4, '75.0']);
    expect(r.late).toEqual({ orders: 1, amount: '600.00', dates: [DATES[1]] });
    expect(r.pending).toBeNull();
    expect(rowsByKey(r.by_person)).toEqual({ 'Manager Person': [2, 5, '5650.00'], 'Cashier Person': [1, 2, '600.00'] });
    // One reason in three spellings; the one used in two cancellations is shown (its three lines do not count three times).
    expect(rowsByKey(r.by_reason)).toEqual({ 'Customer refused': [2, 6, '4500.00'], 'Wrong table': [1, 1, '1750.00'] });
    // The order with both is in both rows: 2 + 2 is more than the 3 orders.
    expect(r.by_made.map((x: Json) => [x.key, x.orders, x.count, x.amount])).toEqual([['yes', 2, 4, '3000.00'], ['no', 2, 3, '3250.00']]);
    expect(rowsByKey(r.by_type)).toEqual({ TAKEAWAY: [1, 4, '3900.00'], DINE_IN: [1, 1, '1750.00'], DELIVERY: [1, 2, '600.00'] });
  });

  it('the list: a line per cancelled item, newest first, with who, "Khud", whole or item, made, late', async () => {
    const r = await items(DATES[2]!);
    const name = (x: Json) => x.item.split(' ')[0];
    expect(r.rows.map((x: Json) => [name(x), x.size, x.quantity, x.amount, x.whole, x.made, x.by, x.approved_by, x.reason, x.late, x.refunded])).toEqual([
      ['Pizza', 'Large', 1, '1750.00', true, false, 'Manager Person', null, 'Wrong table', false, false],
      ['Pizza', 'Medium', 2, '2400.00', true, true, 'Manager Person', null, 'Customer refused', false, false],
      ['Mango', 'Regular', 1, '300.00', true, false, 'Manager Person', null, 'Customer refused', false, false],
      ['Pizza', 'Medium', 1, '1200.00', false, false, 'Manager Person', null, 'Customer refused', false, false],
      ['Mango', 'Regular', 2, '600.00', true, true, 'Cashier Person', 'Manager Person', 'customer   REFUSED', true, false],
    ]);
    expect(r.total).toEqual({ lines: 5, orders: 3, items: 7, amount: '6250.00' });
    expect(r.rows[0]).toMatchObject({ order_id: orders.addon!.id, order_number: orders.addon!.order_number, order_type: 'DINE_IN' });
  });

  it('a deal is one line with its add-on (2 150), its parts are none; a refund is marked and is not late', async () => {
    const two = (await items(DATES[1]!)).rows as Json[];
    expect(two.map(x => [x.quantity, x.amount, x.whole, x.late])).toEqual([[1, '2150.00', false, false], [1, '300.00', true, true]]);
    const one = (await items(DATES[0]!)).rows as Json[];
    expect(one.map(x => [x.amount, x.made, x.refunded, x.late])).toEqual([['300.00', false, true, false], ['600.00', false, false, false], ['1200.00', true, false, false], ['1200.00', false, false, false]]);
    // Without the refund's: the Z-report's cancelled value of the day.
    const z = await get(`/api/pos/reports/z?from=${DATES[0]}&to=${DATES[0]}`);
    expect(subtractMoney((await summary(DATES[0]!)).total.amount, '300.00')).toBe(z.cancelled.total.total);
  });

  it('every table adds up to the total, a range to its days, and the list to the summary, with every filter and their combinations', async () => {
    const all: string[] = [];
    for (const type of ['', 'TAKEAWAY', 'DINE_IN', 'DELIVERY']) for (const scope of ['', 'whole', 'items']) for (const made of ['', 'yes', 'no']) for (const by of ['', user('Manager'), user('Cashier')]) {
      all.push(Object.entries({ order_type: type, scope, made, by }).filter(([, value]) => value).map(([name, value]) => `&${name}=${value}`).join(''));
    }
    let withRows = 0;
    for (const more of all) {
      const [r, list] = [await summary(DATES[0]!, DATES[2]!, more), await items(DATES[0]!, DATES[2]!, more)];
      for (const table of ['by_person', 'by_reason', 'by_made', 'by_type']) {
        expect([more, table, addMoney(r[table].map((x: Json) => x.amount)), r[table].reduce((sum: number, x: Json) => sum + x.count, 0)]).toEqual([more, table, r.total.amount, r.total.count]);
      }
      expect([more, list.total]).toEqual([more, { lines: list.rows.length, orders: r.total.orders, items: r.total.count, amount: r.total.amount }]);
      expect([more, addMoney(list.rows.map((x: Json) => x.amount))]).toEqual([more, r.total.amount]);
      expect(r.whole_orders + r.part_orders).toBe(r.total.orders);
      expect(r.people.map((x: Json) => x.name)).toEqual(['Cashier Person', 'Manager Person']);
      if (list.rows.length > 0) withRows += 1;
    }
    expect(withRows).toBeGreaterThan(20);
    const [whole, ...parts] = [await summary(DATES[0]!, DATES[2]!), await summary(DATES[0]!), await summary(DATES[1]!), await summary(DATES[2]!)];
    expect(addMoney(parts.map(x => x.total.amount))).toBe(whole!.total.amount);
    expect(whole!.total).toMatchObject({ amount: '12000.00', count: 14 });
  });

  it('each filter by hand', async () => {
    const amount = async (more: string) => { const r = await summary(DATES[2]!, DATES[2]!, more); return [r.total.orders, r.total.amount, r.whole_orders, r.part_orders]; };
    expect(await amount('&scope=whole')).toEqual([3, '5050.00', 3, 0]);
    expect(await amount('&scope=items')).toEqual([1, '1200.00', 0, 1]);
    expect(await amount('&made=yes')).toEqual([2, '3000.00', 2, 0]);
    expect(await amount('&made=no&scope=whole')).toEqual([2, '2050.00', 2, 0]);
    expect(await amount(`&by=${user('Cashier')}`)).toEqual([1, '600.00', 1, 0]);
    // The order type is in the orders written too, the other filters are not.
    const type = await summary(DATES[2]!, DATES[2]!, '&order_type=DINE_IN&made=no');
    expect([type.written_orders, type.written_share]).toEqual([1, '100.0']);
    expect((await summary(DATES[2]!, DATES[2]!, '&made=yes')).written_orders).toBe(4);
  });

  it('C-5: whole minutes, rounded down', async () => {
    const was = (await h.admin.query('SELECT created_at::text AS at FROM pos_order WHERE id = $1', [orders.addon!.id])).rows[0].at;
    for (const [before, minutes] of [['10 minutes 59.999999 seconds', 10], ['11 minutes', 11], ['59.9 seconds', 0], ['62 minutes 1 second', 62]] as const) {
      await asOwner('UPDATE pos_order SET created_at = (SELECT created_at FROM pos_cancellation WHERE order_id = $1) - $2::interval WHERE id = $1', [orders.addon!.id, before]);
      expect([before, (await items(DATES[2]!)).rows[0].minutes]).toEqual([before, minutes]);
    }
    await asOwner('UPDATE pos_order SET created_at = $2::timestamptz WHERE id = $1', [orders.addon!.id, was]);
  });
});

describe('AC-1: the day of a cancellation', () => {
  it('an order of the closed day cancelled the next day: the closed day answers as before, to the byte', async () => {
    expect(await everything(DATES[1]!)).toEqual(dayTwoBefore);
  });

  it('at the close it is the closed day\'s, from 1 µs after it the next day\'s, whether that was open yet or not; always in one day', async () => {
    const id = late.next!.id as string;
    const day = async (index: number) => (await h.admin.query('SELECT opened_at::text AS opened, closed_at::text AS closed FROM pos_business_day WHERE id = $1', [days[index]])).rows[0];
    const was = (await h.admin.query('SELECT created_at::text AS at FROM pos_cancellation WHERE order_id = $1', [id])).rows[0].at;
    const [two, three] = [await day(1), await day(2)];
    const cases: [string, number, number, boolean][] = [[two.opened, 0, 1, false], [two.closed, -1, 1, false], [two.closed, 0, 1, false], [two.closed, 1, 2, true], [three.opened, -1, 2, true], [three.opened, 0, 2, true],
      [three.opened, 1, 2, true]];
    for (const [moment, micro, index, isLate] of cases) {
      await asOwner(`UPDATE pos_cancellation SET created_at = $2::timestamptz + $3::int * interval '1 microsecond' WHERE order_id = $1`, [id, moment, micro]);
      const found: number[] = [];
      for (const [at, date] of DATES.entries()) for (const x of (await items(date)).rows.filter((row: Json) => row.order_id === id)) { found.push(at); expect([moment, micro, x.late]).toEqual([moment, micro, isLate]); }
      expect([moment, micro, found]).toEqual([moment, micro, [index]]);
      expect((await items(DATES[0]!, DATES[2]!)).rows.filter((x: Json) => x.order_id === id)).toHaveLength(1);
    }
    // Two days that touch: the moment both have is the earlier day's only.
    await asOwner('UPDATE pos_business_day SET opened_at = $2::timestamptz WHERE id = $1', [days[2], two.closed]);
    await asOwner('UPDATE pos_cancellation SET created_at = $2::timestamptz WHERE order_id = $1', [id, two.closed]);
    expect([(await items(DATES[1]!)).rows, (await items(DATES[2]!)).rows].map(rows => rows.filter((x: Json) => x.order_id === id).length)).toEqual([1, 0]);
    await asOwner('UPDATE pos_business_day SET opened_at = $2::timestamptz WHERE id = $1', [days[2], three.opened]);
    await asOwner('UPDATE pos_cancellation SET created_at = $2::timestamptz WHERE order_id = $1', [id, was]);
    expect((await summary(DATES[2]!)).total.amount).toBe('6250.00');
  });

  it('refunding an earlier day\'s order is the day of the refund\'s, "paisa wapas" and not late', async () => {
    const before = await everything(DATES[1]!);
    const bill = (await h.admin.query(`SELECT b.id, b.order_id, p.id AS part, b.total::text AS total FROM pos_bill b JOIN pos_payment p ON p.bill_id = b.id JOIN pos_order o ON o.id = b.order_id
      WHERE b.business_day_id = $1 AND o.business_day_id = $1 AND b.total = 116`, [days[1]])).rows[0];
    await post('Cashier', `/api/pos/shifts/${(await f.currentShift('Cashier')).id}/cash-entries`, { kind: 'CASH_IN', amount: '500', reason: 'Khulla' });
    await f.openShift('Manager', m.counter3, '5000');
    await post('Manager', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: bill.part, amount: bill.total }], reason: 'Returned', expected_refundable: bill.total, cancel: { scope: 'ORDER', food_came_back: true } });
    const row = (await items(DATES[2]!)).rows[0];
    expect(row).toMatchObject({ order_id: bill.order_id, amount: '100.00', refunded: true, late: false, whole: true });
    expect((await summary(DATES[2]!)).late.orders).toBe(1);
    expect(await everything(DATES[1]!)).toEqual(before);
  });
});

describe('AC-3: deleted drafts', () => {
  it('deleted by the same and by another person; resumed and still held ones are not in it; the stored price with a deal, extras and add-ons', async () => {
    const r = await drafts(DATES[2]!);
    const shown = (x: Json) => [x.items, x.amount, x.order_type, x.held_by, x.deleted_by, x.other_person, x.minutes];
    expect(r.rows.map(shown)).toEqual([
      [[{ quantity: 1, name: 'Mango', size: null }], '300.00', 'TAKEAWAY', 'Cashier Person', 'Cashier2 Person', true, 0],
      // 2 x 1 500 + 2 x (50 + 100) + 4 x 0 + 3 x (300 + 20.50).
      [[{ quantity: 2, name: 'Pizza Deal', size: null }, { quantity: 3, name: 'Mango', size: 'Regular' }], '4261.50', 'DINE_IN', 'Cashier Person', 'Cashier Person', false, 0],
    ]);
    expect(r.rows.map((x: Json) => x.table === null)).toEqual([true, false]);
    expect([r.total, r.other_person]).toEqual([{ drafts: 2, amount: '4561.50' }, 1]);
    expect(r.people.map((x: Json) => x.name)).toEqual(['Cashier Person', 'Cashier2 Person']);
    const own = await drafts(DATES[2]!, DATES[2]!, `&by=${user('Cashier2')}`);
    expect([own.total, own.most, own.people]).toEqual([{ drafts: 1, amount: '300.00' }, { name: 'Cashier2 Person', drafts: 1 }, r.people]);
    // In no cancel figure and no earlier day.
    expect((await drafts(DATES[0]!, DATES[1]!)).total).toEqual({ drafts: 0, amount: '0.00' });
  });
});

describe('AC-3: a held order at the limits of what the Counter may hold', () => {
  it('two of the largest carts, held and deleted: list, cards and CSV answer with the exact amount', async () => {
    const before = await drafts(DATES[2]!);
    // 50 lines of 99 and 150 deal parts of 999, each at the highest price with nine add-ons at the highest price: 200 lines, near the 256 KB a cart may have.
    const top = '99999999999.99';
    const addons = Array.from({ length: 9 }, () => ({ addon_id: m.cheese, name: 'Cheese', unit_price: top }));
    const lines = [...Array.from({ length: 49 }, () => draftLine('Mango', 99, top, { addons })), { ...draftLine('Deal', 99, top, { addons }), line_kind: 'DEAL', menu_item_size_id: null },
      ...Array.from({ length: 150 }, () => draftLine('Part', 999, top, { addons, line_kind: 'DEAL_PART', deal_part_id: m.deal.pizzaPart }))];
    for (let n = 0; n < 2; n += 1) await endDraft('Cashier', await hold('Cashier', lines), 'discard');
    // (50 x 99 + 150 x 999) x 10 x 99 999 999 999.99.
    const paisa = (50n * 99n + 150n * 999n) * 10n * 9_999_999_999_999n;
    const rupees = (value: bigint) => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
    const r = await drafts(DATES[2]!);
    expect(r.rows.slice(0, 2).map((x: Json) => x.amount)).toEqual([rupees(paisa), rupees(paisa)]);
    expect(r.total).toEqual({ drafts: before.total.drafts + 2, amount: addMoney([before.total.amount, rupees(2n * paisa)]) });
    expect((await drafts(DATES[0]!, DATES[2]!)).total).toEqual(r.total);
    const file = await csv('drafts', DATES[2]!);
    expect(file.split(rupees(paisa))).toHaveLength(3);
    expect(file).toContain(`TOTAL,,,,,,${r.total.amount},,,,`);
    await asOwner(`DELETE FROM pos_order_draft WHERE status = 'DISCARDED' AND octet_length(snapshot::text) > $1`, [20_000]);
    expect((await drafts(DATES[2]!)).total).toEqual(before.total);
  });
});

describe('AC-5: privacy, permission, branch', () => {
  it('P-1: no customer name, phone, address or remark anywhere', async () => {
    const texts = [JSON.stringify([await summary(DATES[0]!, DATES[2]!), await items(DATES[0]!, DATES[2]!), await drafts(DATES[0]!, DATES[2]!)])];
    for (const view of ['summary', 'items', 'drafts']) texts.push(await csv(view, DATES[0]!, DATES[2]!));
    for (const text of texts) {
      for (const secret of ['Sara', '0300 ', '7654321', '9998887', 'House 1', 'remark', 'customer_', 'phone', 'address']) expect([secret, text.includes(secret)]).toEqual([secret, false]);
    }
  });

  it('401, 403; the Accountant and a custom role read it; another branch sees nothing of it, people included', async () => {
    await h.addUser('Accountant', 'ACCOUNTANT');
    await h.addUser('Special', 'STORE_KEEPER');
    const role = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name: 'Hisaab', base_role: 'STORE_KEEPER', permissions: ['pos.report.view'] })).json().role_list.find((x: Json) => x.name === 'Hisaab');
    await h.ok('Owner', 'PATCH', `/api/users/${h.users.Special!.id}`, { custom_role_id: role.key }, 200);
    await h.login('Special', h.users.Special!.username);
    for (const view of ['summary', 'items', 'drafts']) for (const at of [url(view, DATES[2]!), url(view, DATES[2]!).replace('?', '.csv?')]) {
      for (const who of ['Cashier', 'NoReport']) expect([at, who, (await h.call(who, 'GET', at)).statusCode]).toEqual([at, who, 403]);
      expect((await h.app.inject({ method: 'GET', url: at })).statusCode).toBe(401);
      for (const who of ['Accountant', 'Special']) expect([at, who, (await h.call(who, 'GET', at)).statusCode]).toEqual([at, who, 200]);
      const other = await get(url(view, DATES[0]!, DATES[2]!, `&by=${user('Manager')}`), 'Other');
      expect([other.days, other.people, other.total.amount, other.rows ?? []]).toEqual([0, [], '0.00', []]);
    }
    expect((await get(url('summary', DATES[0]!, DATES[2]!), 'Other')).written_orders).toBe(0);
    // A person of another branch chosen here: an empty report, no error.
    const r = await summary(DATES[0]!, DATES[2]!, `&by=${user('Other')}`);
    expect([r.total.orders, r.by_person]).toEqual([0, []]);
  });
});

describe('AC-5: two branches with cancellations and deleted drafts at the same moments', () => {
  it('each sees its own only', async () => {
    // Day 3 with its orders, cancellations and held orders copied into branch-two, past the guards.
    const before = [still(await summary(DATES[0]!, DATES[2]!)), still(await items(DATES[0]!, DATES[2]!)), still(await drafts(DATES[0]!, DATES[2]!))];
    const id = (text: string) => `md5('two' || ${text})::uuid`;
    const copy = async (table: string, where: string, set: Record<string, string>) => {
      const columns = (await h.admin.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND is_generated = 'NEVER' ORDER BY ordinal_position`, [table])).rows.map(x => x.column_name as string);
      const changes: Record<string, string> = { id: id('s.id'), branch_id: `'branch-two'`, ...set };
      await asOwner(`INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map(c => changes[c] ?? `s.${c}`).join(', ')} FROM ${table} s WHERE ${where}`, [days[2]]);
    };
    const dayThree = 'IN (SELECT o.id FROM pos_order o WHERE o.business_day_id = $1)';
    await copy('pos_business_day', 's.id = $1', {});
    // And a closed day opened just before main's day 3 and closed after its cancellations: no part of main's days.
    await copy('pos_business_day', 's.id = $1', { id: 'gen_random_uuid()', business_date: `DATE '2020-01-01'`, status: `'CLOSED'`, closed_by: 's.opened_by', opened_at: `s.opened_at - interval '1 microsecond'`, closed_at: `s.opened_at + interval '1 hour'` });
    await copy('pos_order', 's.business_day_id = $1', { business_day_id: id('s.business_day_id') });
    await copy('pos_order_line', `s.order_id ${dayThree}`, { order_id: id('s.order_id'), parent_line_id: id('s.parent_line_id') });
    await copy('pos_cancellation', `s.order_id ${dayThree}`, { order_id: id('s.order_id') });
    await copy('pos_cancellation_line', `s.cancellation_id IN (SELECT c.id FROM pos_cancellation c WHERE c.order_id ${dayThree})`, { cancellation_id: id('s.cancellation_id'), line_id: id('s.line_id') });
    await copy('pos_order_draft', 's.business_day_id = $1', { business_day_id: id('s.business_day_id') });
    expect([still(await summary(DATES[0]!, DATES[2]!)), still(await items(DATES[0]!, DATES[2]!)), still(await drafts(DATES[0]!, DATES[2]!))]).toEqual(before);
    await asOwner(`DELETE FROM pos_business_day WHERE branch_id = $1 AND status = 'CLOSED'`, ['branch-two']);
    const two = await get(url('summary', DATES[0]!, DATES[2]!), 'Other');
    // The three orders of day 3 itself, less the one of day 2 cancelled that day and the refund.
    expect([two.days, two.total.amount, two.total.orders]).toEqual([1, '5650.00', 2]);
    expect((await get(url('drafts', DATES[0]!, DATES[2]!), 'Other')).total).toEqual({ drafts: 2, amount: '4561.50' });
    // Gone again: the copied lines name day 3's own kitchen tickets.
    for (const table of ['pos_order_draft', 'pos_cancellation_line', 'pos_cancellation', 'pos_order_line', 'pos_order', 'pos_business_day']) await asOwner(`DELETE FROM ${table} WHERE branch_id = $1`, ['branch-two']);
  });
});

describe('AC-6: limits, bad input, pages', () => {
  it('31 days pass, 32 are refused; bad view, scope, made, by and cursor; an empty range', async () => {
    const bad = async (at: string) => { const r = await h.call('Manager', 'GET', at); return [at, r.statusCode, r.json().error]; };
    expect((await h.call('Manager', 'GET', url('summary', '2026-12-01', '2026-12-31'))).statusCode).toBe(200);
    for (const at of [url('summary', '2026-12-01', '2027-01-01'), url('all', DATES[2]!), url('summary', DATES[2]!, DATES[0]!), ...['&scope=part', '&made=true', '&by=me', '&cursor=x', '&order_type=ALL', '&customer=1'].map(x => url('items', DATES[2]!, DATES[2]!, x)),
      ...['&scope=whole', '&made=yes', '&order_type=DELIVERY'].map(x => url('drafts', DATES[2]!, DATES[2]!, x)), url('summary', DATES[2]!, DATES[2]!, '&cursor=x')]) {
      expect(await bad(at)).toEqual([at, 400, 'VALIDATION_ERROR']);
    }
    const r = await summary('2020-01-01', '2020-01-05');
    expect([r.days, r.total.orders, r.total.share, r.written_share, r.pending]).toEqual([0, 0, null, null, null]);
    expect((await items('2020-01-01', '2020-01-05')).rows).toEqual([]);
  });

  it('pages of 50 without a gap or a repeat, equal times and lines of one cancellation included; the CSV is the whole list', async () => {
    // 60 copies of the order with two lines in one cancellation: all at two moments, past the guards.
    const at = (await h.admin.query('SELECT max(created_at)::text AS at FROM pos_cancellation')).rows[0].at;
    const ids = Array.from({ length: 60 }, () => crypto.randomUUID());
    const source = (await h.admin.query(`SELECT id FROM pos_cancellation WHERE order_id = $1 AND scope = 'ORDER'`, [orders.both!.id])).rows[0].id;
    await asOwner(`INSERT INTO pos_cancellation (id, branch_id, order_id, scope, reason, requested_by, amount, created_at)
      SELECT x.id, c.branch_id, c.order_id, 'LINES', c.reason, c.requested_by, c.amount, $3::timestamptz + (x.n % 2) * interval '1 microsecond' FROM pos_cancellation c, unnest($2::uuid[]) WITH ORDINALITY x (id, n) WHERE c.id = $1`, [source, ids, at]);
    await asOwner(`INSERT INTO pos_cancellation_line (id, branch_id, cancellation_id, line_id, quantity, amount, stage, ready_seq)
      SELECT gen_random_uuid(), l.branch_id, x.id, l.line_id, l.quantity, l.amount, l.stage, l.ready_seq FROM pos_cancellation_line l, unnest($2::uuid[]) x (id) WHERE l.cancellation_id = $1`, [source, ids]);
    try {
      const pages: Json[] = [];
      for (let cursor: string | null = ''; cursor !== null; cursor = pages.at(-1)!.next_cursor) pages.push(await items(DATES[2]!, DATES[2]!, cursor && `&cursor=${cursor}`));
      expect(pages.map(x => x.rows.length)).toEqual([50, 50, 26]);
      const seen = pages.flatMap(x => x.rows as Json[]);
      expect(new Set(seen.map(x => x.id)).size).toBe(126);
      expect(pages.map(x => x.total)).toEqual(pages.map(() => pages[0]!.total));
      expect(addMoney(seen.map(x => x.amount))).toBe(pages[0]!.total.amount);
      const times = seen.map(x => x.cancelled_at);
      expect(times).toEqual([...times].sort().reverse());
      expect((await csv('items', DATES[2]!)).split('\r\n').filter(x => x.startsWith('ITEM,'))).toHaveLength(126);
      expect((await h.call('Manager', 'GET', `${url('items', DATES[2]!).replace('?', '.csv?')}&cursor=${pages[0]!.next_cursor}`)).statusCode).toBe(400);
    } finally {
      await asOwner('DELETE FROM pos_cancellation_line WHERE cancellation_id = ANY($1::uuid[])', [ids]);
      await asOwner('DELETE FROM pos_cancellation WHERE id = ANY($1::uuid[])', [ids]);
    }
  });
});

describe('AC-1: no day open', () => {
  it('cancelled after the newest day closed: one line outside the totals until the next day is opened, then that day\'s; the held order that ended with its day is no deleted draft', async () => {
    const [beforeTwo, draftsBefore] = [await everything(DATES[1]!), (await drafts(DATES[2]!)).total];
    const unpaid = (await h.admin.query(`SELECT o.id FROM pos_order o WHERE o.business_day_id = $1 AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = o.id)
      AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')`, [days[2]])).rows;
    for (const { id } of unpaid) expect((await f.payLater('Cashier', id, f.payment('348.00', [f.cash('348.00')]))).statusCode).toBe(201);
    await closeDay(2);
    const closed = [await summary(DATES[2]!), await items(DATES[2]!)];
    expect(closed.map(x => x.pending)).toEqual([null, null]);
    expect((await drafts(DATES[2]!)).total).toEqual(draftsBefore);
    await cancel(late.gap!, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '300', food_came_back: true });
    const waiting = { orders: 1, amount: '300.00' };
    const now = [await summary(DATES[2]!), await items(DATES[2]!)];
    // Only the line is new: every figure is as at the close.
    expect(now.map(still)).toEqual(closed.map(x => ({ ...still(x), pending: waiting })));
    expect((await summary(addDays(DATES[2]!, 1))).pending).toEqual(waiting);
    expect((await summary(DATES[2]!, DATES[2]!, '&order_type=DINE_IN')).pending).toBeNull();
    expect(await csv('summary', DATES[2]!)).toMatch(/^NEXT_DAY,,1,,300\.00,,$/m);
    expect(await everything(DATES[1]!)).toEqual(beforeTwo);

    // The next day is opened (the days before it one date back: the API opens days only today).
    await asOwner('UPDATE pos_business_day SET business_date = business_date - 1 WHERE id = ANY($1::uuid[])', [days]);
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    const next = await summary(DATES[2]!);
    expect([next.total.amount, next.pending, next.late]).toEqual(['300.00', null, { orders: 1, amount: '300.00', dates: [addDays(DATES[1]!, -1)] }]);
    const moved = (x: Json) => ({ ...still(x), from: null, to: null, late: null });
    expect(moved(await summary(DATES[1]!))).toEqual(moved(closed[0]!));
  });
});
