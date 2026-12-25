import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOUR_NOTE } from '../../src/pos/domain/hour-sales.js';
import { ADDON_NOTE, CATEGORY_NOTE, DEALS } from '../../src/pos/domain/item-sales.js';
import { ORDER_TYPES } from '../../src/pos/domain/order-types.js';
import { addDays, addMoney, subtractMoney } from '../../src/pos/domain/sales-report.js';
import { hoursReport } from '../../src/pos/persistence/hour-sales-store.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md 5, AC-1 to AC-5): the sale by hour against the Sale
 * report and Item sale on real PostgreSQL, over the business days of helpers/sales-days.ts, their orders moved to known times.
 */
const { h, f, DATES, today, days, get, asOwner, seed } = salesDays('mahir84');
let m: Menu;
const VIEWS = ['order_type', 'usual', 'category', 'item', 'day'];
const RANGES: [number, number][] = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2]];
const hours = (view: string, from: string, to = from, more = '', who = 'Manager') => get(`/api/pos/reports/hours?view=${view}&from=${from}&to=${to}${more}`, who);
const sales = (from: string, to = from, more = '') => get(`/api/pos/reports/sales?by=day&from=${from}&to=${to}${more}`);
const items = (from: string, to = from, more = '') => get(`/api/pos/reports/items?view=item&from=${from}&to=${to}${more}`);
const sumOrders = (rows: Json[]) => rows.reduce((sum: number, x) => sum + x.orders, 0);
const column = (rows: Json[], key_: string, index: number) => rows.map(x => x[key_][index]);
const range24 = (from: number, count: number) => Array.from({ length: count }, (_, i) => (from + i) % 24);
/** The orders of a day by number, moved to these Karachi times of the day (24 and more: after its midnight). */
async function write(day: number, times: string[], date = DATES[day]!) {
  const orders = (await h.admin.query('SELECT id FROM pos_order WHERE business_day_id = $1 ORDER BY order_number', [days[day]])).rows;
  expect(orders).toHaveLength(times.length);
  for (const [index, { id }] of orders.entries()) {
    await asOwner(`UPDATE pos_order SET created_at = ($2::date::timestamp + $3::interval) AT TIME ZONE 'Asia/Karachi' WHERE id = $1`, [id, date, times[index]]);
  }
  return orders.map(x => x.id as string);
}
const DAY1 = ['09:59:59.999999', '10:00', '23:59:59.999999', '08:00', '24:00', '24:30', '13:00', '13:10', '25:15', '10:30'];
let day2: string[];
let added: string;

beforeAll(async () => {
  ({ m } = await seed());
  // On the open day: an order whose second line is added later; one more with a deal and an add-on; the last stays unpaid.
  const mango = (n = 1) => ITEM(m.mango.size, n, `${300 * n}.00`);
  const first = await f.send('Cashier', f.dineIn([mango()], '300.00'));
  added = first.id;
  await h.ok('Cashier', 'POST', `/api/pos/orders/${first.id}/lines`, { menu_version: '1', expected_batch_total: '100.00', lines: [ITEM(m.pepsi.size, 1, '100.00')] }, 201, { 'idempotency-key': key() });
  await f.payLater('Cashier', first.id, f.payment('464.00', [f.cash('464.00')]));
  await f.paid('Cashier', f.takeaway([{ ...ITEM(m.pizza.large, 1, '1750.00'), addon_ids: [m.cheese] }], '1750.00'), f.payment('2030.00', [f.cash('2030.00')]));
  await write(0, DAY1);
  const second = (await h.admin.query('SELECT count(*)::int AS n FROM pos_order WHERE business_day_id = $1', [days[1]])).rows[0].n as number;
  day2 = await write(1, Array.from({ length: second }, (_, i) => `${11 + i}:20`));
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-1: the hours add up (H-3, H-4)', () => {
  it.each(RANGES)('days %i to %i: orders and sale are the Sale report\'s, for every order type and each day', async (from, to) => {
    const [a, b] = [DATES[from]!, DATES[to]!];
    for (const more of ['', ...ORDER_TYPES.map(type => `&order_type=${type}`)]) {
      const sale = await sales(a, b, more);
      for (const view of ['order_type', 'day']) {
        const r = await hours(view, a, b, more);
        const where = [view, more];
        expect([...where, sumOrders(r.rows), addMoney(r.rows.map((x: Json) => x.sale))]).toEqual([...where, sale.total.orders, sale.total.sale]);
        expect(r.total).toMatchObject({ orders: sale.total.orders, sale: sale.total.sale, average: sale.total.average });
        for (const x of [...r.rows, r.total]) expect(addMoney(x.amounts)).toBe(x.sale);
        const lines = view === 'day' ? sale.lines.map((x: Json) => [x.key, x.sale]) : ORDER_TYPES.map(type => [type, sale.total.by_type[type]]);
        expect(r.columns.map((x: Json, i: number) => [x.key, addMoney(column(r.rows, 'amounts', i))])).toEqual(lines);
        expect(r.days).toBe(to - from + 1);
      }
      // The usual view's day side is the same sale.
      if (from === to) expect((await hours('usual', a, b, more)).total).toMatchObject({ orders: sale.total.orders, sale: sale.total.sale });
    }
  });

  it.each(RANGES)('days %i to %i: categories and items are Item sale\'s, with every filter', async (from, to) => {
    const [a, b] = [DATES[from]!, DATES[to]!];
    const category = (await items(a, b)).groups[0].category_id;
    for (const more of ['', `&department_id=${DEALS}`, `&department_id=${m.pizzaDept}`, '&order_type=TAKEAWAY', `&category_id=${category}`, `&category_id=${category}&department_id=${m.drinksDept}&order_type=TAKEAWAY`]) {
      const sold = await items(a, b, more);
      for (const view of ['category', 'item']) {
        const r = await hours(view, a, b, more);
        const { quantities, amounts, ...total } = r.total;
        const { quantities: _q, amounts: _a, ...expected } = sold.total;
        expect([_q, _a]).toEqual([[], []]);
        expect([view, more, total]).toEqual([view, more, expected]);
        expect([addMoney(amounts), quantities.reduce((x: number, y: number) => x + y, 0)]).toEqual([total.amount, total.quantity]);
        const figures = (x: Json) => [x.key, x.kind ?? 'CATEGORY', x.quantity, x.amount];
        const rows = view === 'item' ? sold.groups.flatMap((g: Json) => g.rows.map(figures)) : sold.groups.map((g: Json) => [g.category_id, 'CATEGORY', g.quantity, g.amount]);
        const byKey = (x: unknown[][]) => x.map(y => JSON.stringify(y)).sort();
        expect(byKey(r.rows.map(figures))).toEqual(byKey(rows));
        for (const x of r.rows) expect([x.name, addMoney(x.amounts), x.quantities.reduce((p: number, q: number) => p + q, 0)]).toEqual([x.name, x.amount, x.quantity]);
        r.hours.forEach((_: number, i: number) => {
          expect(addMoney(column(r.rows, 'amounts', i))).toBe(amounts[i]);
          expect(column(r.rows.filter((x: Json) => x.kind !== 'ADDON'), 'quantities', i).reduce((x: number, y: number) => x + y, 0)).toBe(quantities[i]);
        });
      }
    }
  });
});

describe('AC-2: the hour an order was written (H-1, H-2)', () => {
  it('the edges of an hour, midnight, after midnight; a cancelled order starts no row; the cards', async () => {
    const r = await hours('order_type', DATES[0]!);
    // 9 AM (one microsecond before 10) to 1 AM; the order cancelled whole at 8 AM is none.
    expect(r.rows.map((x: Json) => x.hour)).toEqual(range24(9, 17));
    const filled = r.rows.filter((x: Json) => x.orders > 0).map((x: Json) => [x.hour, x.orders, x.sale]);
    expect(filled).toEqual([[9, 1, '2450.00'], [10, 2, '2760.00'], [13, 2, '900.00'], [23, 1, '1500.00'], [0, 2, '900.00'], [1, 1, '450.00']]);
    expect(r.rows[2]).toMatchObject({ hour: 11, orders: 0, sale: '0.00', share: '0.0', average: null, amounts: ORDER_TYPES.map(() => '0.00') });
    expect(r.busiest).toMatchObject({ hour: 10, sale: '2760.00', orders: 2, average: '1380.00' });
    expect(r.quietest).toMatchObject({ hour: 1, sale: '450.00' });
    // 9, 10, 11, 12 = 5 210; 10 to 13 = 3 660.
    expect(r.rush).toEqual({ first: 9, last: 12, sale: '5210.00', share: '58.1' });
    expect(r.total.sale).toBe('8960.00');
    // The items stand in the same hours.
    for (const view of ['category', 'item']) expect((await hours(view, DATES[0]!)).hours).toEqual(range24(9, 17));
    expect((await hours('category', DATES[0]!)).total.amounts[14]).toBe('1500.00');
  });

  it('an order after midnight at an hour before the first stands at the end; equal hours: the earlier', async () => {
    const times = [...DAY1];
    times[8] = '32:59'; // 8:59 the next morning
    await write(0, times);
    try {
      const r = await hours('order_type', DATES[0]!);
      expect(r.rows.map((x: Json) => x.hour)).toEqual(range24(9, 24));
      expect(r.rows.at(-1)).toMatchObject({ hour: 8, orders: 1, sale: '450.00' });
      const riders = await hours('order_type', DATES[0]!, DATES[0]!, '&order_type=DELIVERY');
      expect(riders.rows.map((x: Json) => x.hour)).toEqual(range24(13, 20));
      expect([riders.busiest.hour, riders.quietest.hour, riders.rush]).toEqual([13, 8, null]);
    } finally {
      await write(0, DAY1);
    }
  });

  it('a line added in a later hour, and the payment, stand in the hour the order was written', async () => {
    const at = async (id: string, table: 'pos_order' | 'pos_order_line', column_: string, hour: string) =>
      asOwner(`UPDATE ${table} SET created_at = ($2::date::timestamp + $3::interval) AT TIME ZONE 'Asia/Karachi' WHERE ${column_} = $1`, [id, addDays(today, -1), hour]);
    const before = (await h.admin.query('SELECT created_at FROM pos_order WHERE id = $1', [added])).rows[0].created_at;
    await at(added, 'pos_order', 'id', '03:00');
    try {
      const paid = (await h.admin.query('SELECT paid_at FROM pos_bill WHERE order_id = $1', [added])).rows[0].paid_at as Date;
      expect(paid.getTime()).toBeGreaterThan(Date.now() - 600_000);
      const sale = await hours('order_type', today, today, '&order_type=DINE_IN');
      expect(sale.rows).toMatchObject([{ hour: 3, orders: 1, sale: '464.00' }]);
      const r = await hours('item', today, today, '&order_type=DINE_IN');
      expect(r.hours).toEqual([3]);
      expect(r.rows.map((x: Json) => x.amounts)).toEqual([['300.00'], ['100.00']]);
    } finally {
      await asOwner('UPDATE pos_order SET created_at = $2 WHERE id = $1', [added, before]);
    }
  });

  it('the server\'s and the session\'s time zone change nothing', async () => {
    const auth = await h.contextOf(h.users.Manager!.id);
    const answers = [];
    for (const zone of ['UTC', 'America/New_York', 'Pacific/Kiritimati']) {
      const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${h.schema} -c TimeZone=${zone}`, max: 1 });
      try {
        expect((await pool.query('SHOW TimeZone')).rows[0].TimeZone).toBe(zone);
        const reports = await Promise.all((['order_type', 'item', 'day'] as const).map(view => hoursReport(pool, auth, { view, from: DATES[0]!, to: DATES[1]! })));
        answers.push(reports.map(({ server_time: _time, ...rest }) => { expect(_time).toMatch(/Z$/); return rest; }));
      } finally {
        await pool.end();
      }
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(answers[0]![0]).toMatchObject({ rows: (await hours('order_type', DATES[0]!, DATES[1]!)).rows });
  });

  it('each day its own column, days held only, with the daily average and the best day', async () => {
    const r = await hours('day', addDays(DATES[0]!, -5), DATES[1]!);
    expect(r).toMatchObject({ days: 2, columns: [{ key: DATES[0], open: false }, { key: DATES[1], open: false }], best_day: { date: DATES[0], sale: '8960.00' } });
    const second = (await sales(DATES[1]!)).total.sale as string;
    expect(r.total).toMatchObject({ amounts: ['8960.00', second], per_day: (Number(addMoney(['8960.00', second])) / 2).toFixed(2) });
    expect(r.rows[0]).toMatchObject({ hour: 9, amounts: ['2450.00', '0.00'], per_day: '1225.00' });
  });
});

describe('AC-3: against a usual day (H-5)', () => {
  const move = (day: number, date: string) => asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[day], date]);
  const emptyDay = (date: string) => asOwner(`INSERT INTO pos_business_day (id, branch_id, business_date, status, opened_by, opened_at, closed_by, closed_at)
    SELECT gen_random_uuid(), branch_id, $2, 'CLOSED', opened_by, opened_at, closed_by, closed_at FROM pos_business_day WHERE id = $1`, [days[1], date]);

  it('no, one, two and four earlier days; a week not held is not a 0; an hour missing on a day held is', async () => {
    const date = DATES[1]!;
    const own = (await sales(date)).total;
    const none = await hours('usual', date);
    expect(none).toMatchObject({ usual_dates: [], best: null, worst: null, open: false, current_hour: null, total: { orders: own.orders, sale: own.sale, usual_orders: null, usual_sale: null, difference: null, change: null, orders_change: null } });
    expect(none.rows.every((x: Json) => x.usual_sale === null && x.usual_so_far === null && x.so_far_change === null)).toBe(true);
    const weeks = [7, 14, 21, 28].map(x => addDays(date, -x));
    await move(0, weeks[2]!); // three weeks before; its orders keep their clock hours but none is on its own date
    try {
      await write(0, DAY1, weeks[2]);
      const one = await hours('usual', date);
      expect(one.usual_dates).toEqual([weeks[2]]);
      expect(one.total).toMatchObject({ usual_orders: '9.0', usual_sale: '8960.00', difference: subtractMoney(own.sale, '8960.00') });
      expect(one.rows.map((x: Json) => x.hour)).toEqual(range24(9, 17));
      await emptyDay(weeks[0]!);
      const two = await hours('usual', date);
      expect(two.usual_dates).toEqual([weeks[2], weeks[0]]);
      expect(two.total).toMatchObject({ usual_orders: '4.5', usual_sale: '4480.00' });
      expect(two.rows[0]).toMatchObject({ hour: 9, sale: '0.00', usual_sale: '1225.00', difference: '-1225.00', change: '-100.0', so_far: '0.00', usual_so_far: '1225.00' });
      expect(two.rows[1]).toMatchObject({ hour: 10, usual_sale: '1380.00', usual_so_far: '2605.00' });
      // 12 o'clock: nothing is usual then.
      expect(two.rows.find((x: Json) => x.hour === 12)).toMatchObject({ usual_sale: '0.00', change: null });
      expect(two.worst).toMatchObject({ hour: 10 });
      await emptyDay(weeks[1]!);
      await emptyDay(weeks[3]!);
      const four = await hours('usual', date);
      expect(four.usual_dates).toEqual([...weeks].reverse());
      expect(four.total).toMatchObject({ usual_orders: '2.3', usual_sale: '2240.00' });
      // The order type on both sides; five deliveries of 450.
      const riders = await hours('usual', date, date, '&order_type=DELIVERY');
      expect(riders.total).toMatchObject({ orders: 0, sale: '0.00', usual_orders: '1.3', usual_sale: '562.50', change: '-100.0' });
      // Another weekday has nothing to do with it.
      expect((await hours('usual', addDays(date, 1))).usual_dates).toEqual([]);
    } finally {
      await asOwner(`DELETE FROM pos_business_day WHERE business_date = ANY($1::date[]) AND NOT EXISTS (SELECT 1 FROM pos_order o WHERE o.business_day_id = pos_business_day.id)`, [weeks]);
      await move(0, DATES[0]!);
      await write(0, DAY1);
    }
  });

  it('an open day: to the current hour, the usual only after it', async () => {
    const week = addDays(today, -7);
    const clock = (await h.admin.query(`SELECT EXTRACT(HOUR FROM clock_timestamp() AT TIME ZONE 'Asia/Karachi')::int AS hour`)).rows[0].hour as number;
    await move(1, week);
    try {
      // The usual day: all in the hour of now but the last, one hour later.
      await write(1, day2.map((_, i) => `${clock + (i === day2.length - 1 ? 1 : 0)}:00`), week);
      const r = await hours('usual', today);
      expect(r).toMatchObject({ open: true, days: 1, usual_dates: [week], current_hour: clock });
      const at = r.rows.findIndex((x: Json) => x.hour === clock);
      expect(r.rows).toHaveLength(at + 2);
      const [now, later] = r.rows.slice(at);
      expect(now.so_far).toBe(r.total.sale);
      expect(r.so_far).toMatchObject({ sale: r.total.sale, usual_sale: now.usual_so_far, change: now.so_far_change });
      expect(later).toMatchObject({ orders: null, sale: null, difference: null, change: null, so_far: null, so_far_change: null });
      expect(Number(later.usual_sale)).toBeGreaterThan(0);
      expect(later.usual_so_far).toBe(r.total.usual_sale);
    } finally {
      await move(1, DATES[1]!);
      await write(1, day2.map((_, i) => `${11 + i}:20`));
    }
  });
});

describe('AC-4: permission and branch', () => {
  it('401, 403; the Accountant and a custom role read every view', async () => {
    await h.addUser('Accountant', 'ACCOUNTANT');
    await h.addUser('Special', 'STORE_KEEPER');
    const role = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name: 'Hisaab', base_role: 'STORE_KEEPER', permissions: ['pos.report.view'] })).json()
      .role_list.find((x: Json) => x.name === 'Hisaab');
    await h.ok('Owner', 'PATCH', `/api/users/${h.users.Special!.id}`, { custom_role_id: role.key }, 200);
    await h.login('Special', h.users.Special!.username);
    for (const path of ['hours', 'hours.csv']) {
      for (const view of VIEWS) {
        const url = `/api/pos/reports/${path}?view=${view}&from=${DATES[0]}&to=${DATES[0]}`;
        for (const who of ['Cashier', 'NoReport']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 403]);
        expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
        for (const who of ['Accountant', 'Special']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 200]);
      }
    }
    expect((await h.call('Owner', 'POST', '/api/pos/reports/hours', {})).statusCode).toBe(404);
  });

  it('another branch sees nothing, also with this branch\'s ids', async () => {
    const category = (await items(DATES[0]!)).groups[0].category_id;
    for (const view of VIEWS) {
      for (const more of view === 'category' || view === 'item' ? ['', `&category_id=${category}`, `&department_id=${m.pizzaDept}`] : ['']) {
        const r = await hours(view, DATES[0]!, DATES[0]!, more, 'Other');
        expect(r).toMatchObject({ days: 0, rows: [], open: false });
        expect(JSON.stringify(r)).not.toMatch(/Pizza|Mango|Deal/);
      }
    }
    expect(await hours('item', DATES[0]!, DATES[0]!, '&category_id=00000000-0000-4000-8000-000000000000')).toMatchObject({ rows: [], hours: [], top: null, busiest: null, days: 1 });
  });
});

describe('AC-5: limits, an empty range, the CSV', () => {
  it('400 with the reason', async () => {
    const status = async (url: string) => { const x = await h.call('Manager', 'GET', `/api/pos/reports/${url}`); return [x.statusCode, x.statusCode === 400 ? x.json().issues?.[0]?.message : null]; };
    for (const path of ['hours', 'hours.csv']) {
      expect(await status(`${path}?view=day&from=2026-12-01&to=2027-01-01`)).toEqual([400, 'at most 31 days']);
      expect(await status(`${path}?view=day&from=2026-12-02&to=2026-12-01`)).toEqual([400, 'to must not be before from']);
      expect(await status(`${path}?view=usual&from=2026-12-01&to=2026-12-02`)).toEqual([400, 'view=usual takes one day']);
      expect((await status(`${path}?view=day&from=2026-12-01&to=2026-12-31`))[0]).toBe(200);
    }
    const one = `from=${today}&to=${today}`;
    for (const url of [`hours?${one}`, `hours?view=month&${one}`, `hours?view=item&${one}&category_id=1`, `hours?view=item&${one}&department_id=DEALS`, `hours?view=item&${one}&measure=rs`,
      `hours?view=day&${one}&measure=amount`, `hours?view=order_type&${one}&order_type=ALL`, `hours?view=order_type&${one}&branch_id=branch-two`]) {
      expect([url, (await status(url))[0]]).toEqual([url, 400]);
    }
  });

  it('a range without a business day', async () => {
    expect(await hours('day', '2020-01-01', '2020-01-31')).toMatchObject({ days: 0, rows: [], columns: [], busiest: null, quietest: null, rush: null, best_day: null, total: { orders: 0, sale: '0.00', average: null, share: null, per_day: null } });
    expect(await hours('usual', '2020-01-01')).toMatchObject({ days: 0, rows: [], usual_dates: [], total: { sale: '0.00', usual_sale: null } });
    expect(await hours('category', '2020-01-01')).toMatchObject({ days: 0, rows: [], hours: [], total: { amount: '0.00', orders: 0 } });
  });

  it('quantity as the measure orders the rows and picks the cards; the add-ons stand last', async () => {
    const r = await hours('item', DATES[0]!, today, '&measure=quantity');
    const dishes = r.rows.filter((x: Json) => x.kind !== 'ADDON');
    expect(dishes.map((x: Json) => x.quantity)).toEqual(dishes.map((x: Json) => x.quantity).sort((a: number, b: number) => b - a));
    expect(r.rows.slice(dishes.length).every((x: Json) => x.kind === 'ADDON')).toBe(true);
    expect(r.rows.length).toBeGreaterThan(dishes.length);
    expect(r.top).toMatchObject({ name: dishes[0].name, quantity: dishes[0].quantity });
    expect(r.busiest.quantity).toBe(Math.max(...r.total.quantities));
    const rupees = await hours('item', DATES[0]!, today);
    expect([rupees.measure, rupees.busiest.amount]).toEqual(['amount', Math.max(...rupees.total.amounts.map(Number)).toFixed(2)]);
  });

  it('the CSV of every view: the page\'s rows, the total and the notes', async () => {
    const csv = async (view: string, more = '') => {
      const response = await h.ok('Manager', 'GET', `/api/pos/reports/hours.csv?view=${view}&from=${DATES[0]}&to=${DATES[0]}${more}`);
      expect(response.headers['content-disposition']).toBe(`attachment; filename="hours-by-${view.replace('_', '-')}-${DATES[0]}-${DATES[0]}.csv"`);
      return response.body.replace(/^\ufeff/, '').trimEnd().split('\r\n');
    };
    const type = await csv('order_type');
    expect(type[0]).toBe('hour,sale_dine_in,sale_takeaway,sale_delivery,sale_market_delivery,sale_car_service,sale,sale_percent,orders,average');
    expect(type[2]).toBe('10–11 AM,2160.00,600.00,0.00,0.00,0.00,2760.00,30.8,2,1380.00');
    expect(type.at(-2)).toMatch(/^TOTAL,.*,8960\.00,100\.0,9,995\.56$/);
    expect(type.at(-1)).toContain(HOUR_NOTE);
    expect((await csv('day'))[1]).toBe('9–10 AM,2450.00,2450.00,27.3,1,2450.00,2450.00');
    const usual = await csv('usual');
    expect(usual[1]).toBe('9–10 AM,1,,2450.00,,,,2450.00,,');
    expect(usual.at(-2)).toContain('aam din ka hisaab nahi');
    const item = await csv('item', '&measure=quantity');
    expect(item[0]).toMatch(/^line,name,category,department,quantity 9–10 AM,.*,quantity 1–2 AM,quantity,amount$/);
    expect([item.at(-3), item.at(-2), item.at(-1)].map((x, i) => x!.includes([HOUR_NOTE, CATEGORY_NOTE, ADDON_NOTE][i]!))).toEqual([true, true, true]);
    expect((await csv('category')).some(x => x.startsWith('CATEGORY,'))).toBe(true);
  });
});
