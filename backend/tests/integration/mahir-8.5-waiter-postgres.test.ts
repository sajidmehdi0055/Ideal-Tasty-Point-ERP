import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMoney } from '../../src/pos/domain/sales-report.js';
import { WAITER_NOTE } from '../../src/pos/domain/waiter-sales.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md 5, AC-1, AC-5, AC-8): the Waiter report against the
 * Sale report's dine-in row, and Item sale by waiter, on real PostgreSQL over the business days of
 * helpers/sales-days.ts with dine-in orders of three waiters added to the open day.
 */
const { h, f, DATES, get, asOwner, seed } = salesDays('mahir85w');
let m: Menu;
const RANGES: [number, number][] = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]];
const waiters = (from: string, to = from, who = 'Manager') => get(`/api/pos/reports/waiters?from=${from}&to=${to}`, who);
const sales = (from: string, to = from) => get(`/api/pos/reports/sales?by=order_type&from=${from}&to=${to}&order_type=DINE_IN`);
const items = (from: string, to = from, more = '') => get(`/api/pos/reports/items?view=item&from=${from}&to=${to}${more}`);
const post = (who: string, url: string, body: unknown) => h.ok(who, 'POST', url, body, 201, { 'idempotency-key': key() });
const waiter: Record<string, string> = {};

beforeAll(async () => {
  ({ m } = await seed());
  for (const name of ['Aslam', 'Bashir', 'Chand']) waiter[name] = (await h.ok('Manager', 'POST', '/api/pos/waiters', { name: `${name} test` })).json().id;
  const mango = (n = 1) => ITEM(m.mango.size, n, `${300 * n}.00`);
  const pizza = (n = 1) => ITEM(m.pizza.medium, n, `${1200 * n}.00`);
  const deal = { kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2150.00',
    parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] };
  const dineIn = (lines: unknown[], total: string, more: Json) => f.send('Cashier', { ...f.dineIn(lines, total), ...more });
  /** The open day has 16% tax on top; a table takes one open order, so each is paid or closed before the next. */
  const pay = async (order: Json, total: string) => { expect((await f.payLater('Cashier', order.id, f.payment(total, [f.cash(total)]))).statusCode).toBe(201); };
  const close = (order: Json) => h.ok('Owner', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);

  // Aslam: a deal with an add-on and an item, 4 guests; then a discounted order, 2 guests.
  await pay(await dineIn([deal, mango()], '2450.00', { waiter_id: waiter.Aslam, covers: 4 }), '2842.00');
  const discounted = await dineIn([pizza(2)], '2400.00', { waiter_id: waiter.Aslam, covers: 2 });
  await post('Manager', `/api/pos/orders/${discounted.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '240' });
  await pay(discounted, '2505.60');
  // Bashir: one pizza of three cancelled, 3 guests; then an order cancelled whole, 2 guests.
  const part = await dineIn([pizza(3), mango()], '3900.00', { waiter_id: waiter.Bashir, covers: 3 });
  await post('Manager', `/api/pos/orders/${part.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: part.lines.find((l: Json) => l.menu_item_size_id === m.pizza.medium).id, quantity: 1 }], reason: 'Customer changed', expected_amount: '1200' });
  await pay(part, '3132.00');
  const gone = await dineIn([mango(2)], '600.00', { waiter_id: waiter.Bashir, covers: 2 });
  await post('Manager', `/api/pos/orders/${gone.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '600' });
  // Chand, who is closed afterwards: no guests written, an item with an add-on.
  await pay(await dineIn([{ ...ITEM(m.pizza.large, 1, '1750.00'), addon_ids: [m.cheese] }], '1750.00', { waiter_id: waiter.Chand }), '2030.00');
  await h.ok('Manager', 'PATCH', `/api/pos/waiters/${waiter.Chand}`, { active: false }, 200);
  // No waiter, 5 guests.
  await pay(await dineIn([mango()], '300.00', { covers: 5 }), '348.00');
  // Aslam again: still unpaid, 6 guests. Not in the sale yet (8.2 S-1).
  await close(await dineIn([mango()], '300.00', { waiter_id: waiter.Aslam, covers: 6 }));
}, 240_000);
afterAll(async () => { await h.tearDown(); });

const sum = (rows: Json[], field: string) => rows.reduce((total: number, x) => total + x[field], 0);

describe('AC-1: the waiters add up to the Sale report\'s dine-in (T-7)', () => {
  it.each(RANGES)('days %i to %i: orders, sale and discount are the dine-in row\'s; the rows add up to the total', async (from, to) => {
    const [a, b] = [DATES[from]!, DATES[to]!];
    const [r, sale] = [await waiters(a, b), await sales(a, b)];
    const line = sale.lines.find((x: Json) => x.key === 'DINE_IN');
    expect([r.total.orders, r.total.sale, r.total.discounts]).toEqual([line.orders, line.sale, line.discounts]);
    expect([r.total.orders, r.total.sale, r.total.discounts]).toEqual([sale.total.orders, sale.total.sale, sale.total.discounts]);
    expect(r.total.per_order).toBe(line.average);
    for (const field of ['orders', 'guests']) expect([field, sum(r.rows, field)]).toEqual([field, r.total[field]]);
    for (const field of ['sale', 'discounts', 'cancelled']) expect([field, addMoney(r.rows.map((x: Json) => x[field]))]).toEqual([field, r.total[field]]);
    expect([r.days, r.open, r.from, r.to]).toEqual([to - from + 1, to === 2, a, b]);
    expect(r.total.share).toBe(r.total.sale === '0.00' ? null : '100.0');
  });

  it('the open day by hand: a deal, an add-on, a discount, cancellations, an unpaid order, a closed waiter, no waiter, no guests', async () => {
    const r = await waiters(DATES[2]!);
    const rows = Object.fromEntries(r.rows.map((x: Json) => [x.name ?? 'NONE', x]));
    // Most sale first; the orders without a waiter last.
    expect(r.rows.map((x: Json) => x.name)).toEqual(['Aslam test', 'Bashir test', 'Chand test', null]);
    // 2 842.00 + 2 505.60 (2 400 less 10%, plus 16%); the unpaid order with its 6 guests is not in it yet.
    expect(rows['Aslam test']).toEqual({ waiter_id: waiter.Aslam, name: 'Aslam test', active: true, orders: 2, guests: 6, sale: '5347.60', share: '49.3', per_order: '2673.80', per_guest: '891.27', discounts: '240.00', cancelled: '0.00' });
    // One pizza (1 200) cancelled out of the order, and an order of 600 cancelled whole: its guests and its order do not count.
    expect(rows['Bashir test']).toEqual({ waiter_id: waiter.Bashir, name: 'Bashir test', active: true, orders: 1, guests: 3, sale: '3132.00', share: '28.8', per_order: '3132.00', per_guest: '1044.00', discounts: '0.00', cancelled: '1800.00' });
    // A closed waiter keeps his name; no guests written: "—".
    expect(rows['Chand test']).toEqual({ waiter_id: waiter.Chand, name: 'Chand test', active: false, orders: 1, guests: 0, sale: '2030.00', share: '18.7', per_order: '2030.00', per_guest: null, discounts: '0.00', cancelled: '0.00' });
    expect(rows.NONE).toEqual({ waiter_id: null, name: null, active: null, orders: 1, guests: 5, sale: '348.00', share: '3.2', per_order: '348.00', per_guest: '69.60', discounts: '0.00', cancelled: '0.00' });
    expect(r.total).toEqual({ orders: 5, guests: 14, sale: '10857.60', share: '100.0', per_order: '2171.52', per_guest: '775.54', discounts: '240.00', cancelled: '1800.00' });
  });

  it('a waiter written on an older order moves it out of "Waiter nahi likha"; a range sums the days', async () => {
    const first = await waiters(DATES[0]!);
    expect(first.rows).toEqual([expect.objectContaining({ waiter_id: null, orders: 1, guests: 0, sale: '2160.00', discounts: '240.00', per_guest: null })]);
    const order = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = (SELECT id FROM pos_business_day WHERE business_date = $1 AND branch_id = 'branch-main') AND order_type = 'DINE_IN'`, [DATES[0]])).rows[0].id;
    await asOwner('UPDATE pos_order SET waiter_id = $2, covers = 3 WHERE id = $1', [order, waiter.Chand]);
    try {
      expect((await waiters(DATES[0]!)).rows).toEqual([expect.objectContaining({ waiter_id: waiter.Chand, name: 'Chand test', active: false, orders: 1, guests: 3, sale: '2160.00', discounts: '240.00', per_guest: '720.00' })]);
      const all = await waiters(DATES[0]!, DATES[2]!);
      expect(all.rows.find((x: Json) => x.waiter_id === waiter.Chand)).toMatchObject({ orders: 2, guests: 3, sale: '4190.00', discounts: '240.00' });
      expect(all.total).toMatchObject({ orders: 6, guests: 17, sale: '13017.60', discounts: '480.00' });
      const sale = await sales(DATES[0]!, DATES[2]!);
      expect([all.total.orders, all.total.sale, all.total.discounts]).toEqual([sale.total.orders, sale.total.sale, sale.total.discounts]);
    } finally {
      await asOwner('UPDATE pos_order SET waiter_id = NULL, covers = NULL WHERE id = $1', [order]);
    }
  });

  it.each(RANGES)('days %i to %i: Item sale by waiter, summed over every waiter and "none", is Item sale for dine-in', async (from, to) => {
    const [a, b] = [DATES[from]!, DATES[to]!];
    const whole = await items(a, b, '&order_type=DINE_IN');
    const parts = [];
    for (const id of [...Object.values(waiter), 'none']) parts.push(await items(a, b, `&waiter_id=${id}`));
    expect(addMoney(parts.map(x => x.total.amount))).toBe(whole.total.amount);
    for (const field of ['quantity', 'orders', 'addon_quantity']) expect([field, parts.reduce((total, x) => total + x.total[field], 0)]).toEqual([field, whole.total[field]]);
    // Every row of the whole is the sum of the same row of the parts.
    const flat = (r: Json) => r.groups.flatMap((g: Json) => g.rows.map((x: Json) => ({ key: `${g.category_id}:${x.kind}:${x.key}`, quantity: x.quantity, amount: x.amount })));
    const summed = new Map<string, { quantity: number; amount: string }>();
    for (const x of parts.flatMap(flat)) summed.set(x.key, { quantity: (summed.get(x.key)?.quantity ?? 0) + x.quantity, amount: addMoney([summed.get(x.key)?.amount ?? '0.00', x.amount]) });
    expect([...summed].sort()).toEqual(flat(whole).map((x: Json) => [x.key, { quantity: x.quantity, amount: x.amount }]).sort());
    // The same with the order type said too; another order type with a waiter is nothing.
    expect((await items(a, b, `&waiter_id=${waiter.Aslam}&order_type=DINE_IN`)).total).toEqual(parts[0]!.total);
    expect((await items(a, b, `&waiter_id=${waiter.Aslam}&order_type=TAKEAWAY`)).total).toMatchObject({ amount: '0.00', quantity: 0, orders: 0 });
  });

  it('Item sale: one waiter\'s items by hand; without the filter every figure is as before', async () => {
    const plain = await items(DATES[2]!);
    expect(plain.waiter).toBeNull();
    const own = await items(DATES[2]!, DATES[2]!, `&waiter_id=${waiter.Bashir}`);
    expect(own.waiter).toEqual({ id: waiter.Bashir, name: 'Bashir test' });
    // Two of three pizzas and a mango; the order cancelled whole leaves nothing.
    expect(own.total).toMatchObject({ amount: '2700.00', quantity: 3, orders: 1 });
    expect((await items(DATES[2]!, DATES[2]!, '&waiter_id=none')).waiter).toEqual({ id: null, name: null });
    // The unpaid order's item is in Item sale (as in 8.3): Aslam's deal, mango, two pizzas and the unpaid mango.
    expect((await items(DATES[2]!, DATES[2]!, `&waiter_id=${waiter.Aslam}`)).total).toMatchObject({ amount: '5150.00', orders: 3 });
    for (const view of ['size', 'order_type', 'day']) {
      const r = await get(`/api/pos/reports/items?view=${view}&from=${DATES[2]}&to=${DATES[2]}&waiter_id=${waiter.Bashir}`);
      expect([view, r.total.amount, r.total.quantity]).toEqual([view, '2700.00', 3]);
    }
    const csv = (await h.ok('Manager', 'GET', `/api/pos/reports/items.csv?view=item&from=${DATES[2]}&to=${DATES[2]}&waiter_id=${waiter.Bashir}`)).body;
    expect(csv).toMatch(/^TOTAL,,,,,3,/m);
  });
});

describe('AC-5, AC-8: permission, branch, bad input, the CSV', () => {
  it('401, 403; the Accountant and a custom role read it', async () => {
    await h.addUser('Accountant', 'ACCOUNTANT');
    await h.addUser('Special', 'STORE_KEEPER');
    const role = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name: 'Hisaab', base_role: 'STORE_KEEPER', permissions: ['pos.report.view'] })).json()
      .role_list.find((x: Json) => x.name === 'Hisaab');
    await h.ok('Owner', 'PATCH', `/api/users/${h.users.Special!.id}`, { custom_role_id: role.key }, 200);
    await h.login('Special', h.users.Special!.username);
    for (const path of ['waiters', 'waiters.csv', `items?view=item&waiter_id=${waiter.Aslam}`]) {
      const url = `/api/pos/reports/${path}${path.includes('?') ? '&' : '?'}from=${DATES[2]}&to=${DATES[2]}`;
      for (const who of ['Cashier', 'NoReport']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 403]);
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      for (const who of ['Accountant', 'Special']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 200]);
    }
    expect((await h.call('Owner', 'POST', '/api/pos/reports/waiters', {})).statusCode).toBe(404);
  });

  it('another branch sees nothing, also with this branch\'s waiter', async () => {
    const r = await waiters(DATES[0]!, DATES[2]!, 'Other');
    expect(r).toMatchObject({ days: 0, open: false, rows: [], total: { orders: 0, guests: 0, sale: '0.00', share: null, per_order: null, per_guest: null, discounts: '0.00', cancelled: '0.00' } });
    const theirs = await get(`/api/pos/reports/items?view=item&from=${DATES[2]}&to=${DATES[2]}&waiter_id=${waiter.Aslam}`, 'Other');
    expect(theirs).toMatchObject({ days: 0, groups: [], waiter: { id: waiter.Aslam, name: null } });
    expect(JSON.stringify([r, theirs])).not.toMatch(/Aslam|Bashir|Chand/);
    // An id that is no waiter: an empty report.
    expect(await items(DATES[2]!, DATES[2]!, '&waiter_id=00000000-0000-4000-8000-000000000000')).toMatchObject({ groups: [], days: 1, waiter: { name: null }, total: { amount: '0.00', orders: 0 } });
  });

  it('400 with the reason; a range without a business day', async () => {
    const status = async (url: string) => { const x = await h.call('Manager', 'GET', `/api/pos/reports/${url}`); return [x.statusCode, x.statusCode === 400 ? x.json().issues?.[0]?.message : null]; };
    for (const path of ['waiters', 'waiters.csv']) {
      expect(await status(`${path}?from=2026-12-01&to=2027-01-01`)).toEqual([400, 'at most 31 days']);
      expect(await status(`${path}?from=2026-12-02&to=2026-12-01`)).toEqual([400, 'to must not be before from']);
      expect((await status(`${path}?from=2026-12-01&to=2026-12-31`))[0]).toBe(200);
    }
    const one = `from=${DATES[2]}&to=${DATES[2]}`;
    for (const url of ['waiters', `waiters?${one}&order_type=TAKEAWAY`, `waiters?${one}&waiter_id=${waiter.Aslam}`, `waiters?${one}&branch_id=branch-two`, `items?view=item&${one}&waiter_id=1`,
      `items?view=item&${one}&waiter_id=NONE`, `items?view=item&${one}&waiter_id=`, `categories?view=category&${one}&waiter_id=${waiter.Aslam}`, `hours?view=item&${one}&waiter_id=${waiter.Aslam}`]) {
      expect([url, (await status(url))[0]]).toEqual([url, 400]);
    }
    expect(await waiters('2020-01-01', '2020-01-31')).toMatchObject({ days: 0, rows: [], total: { orders: 0, sale: '0.00' } });
  });

  it('the CSV: the rows, the total and the note; no customer', async () => {
    const x = await h.ok('Manager', 'GET', `/api/pos/reports/waiters.csv?from=${DATES[2]}&to=${DATES[2]}`);
    expect(String(x.headers['content-disposition'])).toContain(`waiters-${DATES[2]}-${DATES[2]}.csv`);
    const lines = x.body.replace(/^\ufeff/, '').trim().split(/\r?\n/);
    expect(lines).toEqual([
      'line,waiter,orders,guests,sale,sale_percent,per_order,per_guest,discount,cancelled_items',
      'WAITER,Aslam test,2,6,5347.60,49.3,2673.80,891.27,240.00,0.00', 'WAITER,Bashir test,1,3,3132.00,28.8,3132.00,1044.00,0.00,1800.00',
      'WAITER,Chand test,1,0,2030.00,18.7,2030.00,,0.00,0.00', 'NO_WAITER,,1,5,348.00,3.2,348.00,69.60,0.00,0.00', 'TOTAL,,5,14,10857.60,100.0,2171.52,775.54,240.00,1800.00',
      `NOTE,${WAITER_NOTE.includes(',') ? `"${WAITER_NOTE}"` : WAITER_NOTE},,,,,,,,`,
    ]);
    expect(JSON.stringify(await waiters(DATES[0]!, DATES[2]!))).not.toMatch(/customer|phone|address/i);
  });
});
