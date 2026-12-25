import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Menu, Methods } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';
import { addDays, addMoney, subtractMoney } from '../../src/pos/domain/sales-report.js';
import { ORDER_TYPES } from '../../src/pos/domain/order-types.js';
import { BILL_AMOUNTS, monthEnd, SALE_FIGURES, SALE_MONEY } from '../../src/pos/domain/sales-list.js';
import { REPORT_SQL } from '../../src/pos/persistence/report-sql.js';
import { RANGE_SALES_SQL } from '../../src/pos/persistence/sales-list-store.js';

/**
 * Mahir 8.2 (docs/engineering/mahir-8.2-sale-report-contract.md 5, AC-1 to AC-5): the Sale report and Bill wise against
 * the day report and the Z-report on real PostgreSQL, over the three business days of helpers/sales-days.ts.
 */
const { h, DATES, today, days, get, asOwner, seed } = salesDays('mahir82');
let m: Menu;
let methods: Methods;
let customer: Json;
const month = today.slice(0, 7);
const sales = (by: string, from: string, to = from, more = '', who = 'Manager') => get(`/api/pos/reports/sales?by=${by}&from=${from}&to=${to}${more}`, who);
const bills = (from: string, to = from, more = '', who = 'Manager') => get(`/api/pos/reports/bills?from=${from}&to=${to}${more}`, who);
const zReport = (from: string, to = from) => get(`/api/pos/reports/z?from=${from}&to=${to}`);
const dayReport = (index: number) => get(`/api/pos/reports/day?day_id=${days[index]}`);
const sum = (rows: Json[], field: string) => addMoney(rows.map(x => x[field] as string));
const orders = (rows: Json[]) => rows.reduce((n: number, x) => n + x.orders, 0);
const RANGES: [number, number][] = [[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [0, 2]];
const refused = async (url: string, who = 'Manager') => { const x = await h.call(who, 'GET', url); return [x.statusCode, x.json().error]; };

/** S-2: the money is the sale; items − discount + delivery + tax on top = the sale and what is not paid yet. */
const addsUp = (x: Json) => {
  expect([x.key, addMoney(SALE_MONEY.map(key => x[key]))]).toEqual([x.key, x.sale]);
  expect([x.key, addMoney(ORDER_TYPES.map(type => x.by_type[type]))]).toEqual([x.key, x.sale]);
  expect([x.key, subtractMoney(addMoney([x.items, x.delivery_charges, x.tax]), x.discounts)]).toEqual([x.key, addMoney([x.sale, x.not_paid])]);
};

beforeAll(async () => { ({ m, methods, customer } = await seed()); }, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-1: by day, month, order type, shift, cashier', () => {
  it('every day line equals its day report; its money equals the Z-report of that day', async () => {
    const r = await sales('day', DATES[0]!, today);
    expect(r.lines.map((x: Json) => x.key)).toEqual(DATES);
    for (const [index, line] of (r.lines as Json[]).entries()) {
      const day = await dayReport(index);
      const { total, by_order_type } = day.sales;
      expect(line).toMatchObject({ orders: total.orders, items: subtractMoney(total.gross_items, total.cancelled), discounts: total.discounts,
        delivery_charges: total.delivery_charges, tax: total.tax, sale: total.sales_total, days: 1, open: index === 2 });
      for (const x of by_order_type) expect([x.order_type, line.by_type[x.order_type]]).toEqual([x.order_type, x.sales_total]);
      const received = (kinds: string[]) => sum(day.money.by_method.filter((x: Json) => kinds.includes(x.kind)), 'received');
      expect([line.cash, line.card, line.credit]).toEqual([received(['CASH']), received(['CARD', 'ONLINE', 'BANK']), received(['CREDIT'])]);
      expect(await sales('day', DATES[index]!)).toMatchObject({ lines: [line], total: { sale: line.sale, with_rider: line.with_rider } });
    }
    // Day 1: 3 orders with riders at the close, 1 written off; day 2 received yesterday's 450.
    expect(r.lines[0]).toMatchObject({ orders: 9, sale: '8960.00', average: '995.56', cash: '4660.00', card: '1000.00', credit: '1500.00', with_rider: '1350.00', written_off: '450.00' });
    expect(r.lines[1]).toMatchObject({ sale: '764.00', with_rider: '0.00', earlier_orders: '-450.00' });
    expect(r.lines[2]).toMatchObject({ sale: '232.00', items: '500.00', not_paid: '300.00' });
  });

  it.each(RANGES)('days %i to %i: the total is the Z-report, whichever way it is split', async (from, to) => {
    const [a, b] = [DATES[from]!, DATES[to]!];
    const z = await zReport(a, b);
    const z4 = (kind: string) => sum(z.payments.filter((x: Json) => x.kind === kind), 'amount');
    const byDay = await sales('day', a, b);
    expect(byDay.total).toMatchObject({ key: 'TOTAL', orders: z.total.orders, items: z.total.items, discounts: z.total.discounts, delivery_charges: z.total.delivery_charges,
      tax: z.total.tax, sale: z.total.sale, average: z.total.average, with_rider: z4('WITH_RIDER'), written_off: z4('WRITTEN_OFF'), cancelled_later: z4('CANCELLED_LATER'),
      earlier_orders: z4('EARLIER_ORDERS'), not_paid: z.not_paid?.amount ?? '0.00', days: to - from + 1 });
    for (const by of ['day', 'order_type', 'shift', 'cashier']) {
      const r = await sales(by, a, b);
      const { shifts, ...total } = r.total;
      expect(total).toEqual({ ...byDay.total, shifts: undefined });
      expect([by, shifts]).toEqual([by, ['shift', 'cashier'].includes(by) ? z.shift_count : null]);
      expect([by, orders(r.lines)]).toEqual([by, total.orders]);
      for (const key of SALE_FIGURES) expect([by, key, sum(r.lines, key)]).toEqual([by, key, total[key]]);
      for (const key of ['cash', 'card', 'credit', 'not_paid']) expect([by, key, sum(r.lines, key)]).toEqual([by, key, total[key]]);
      // A day's line stands for its own day; the other splits leave the rest of the money as it is over the range.
      if (by !== 'day') for (const key of SALE_MONEY) expect([by, key, sum(r.lines, key)]).toEqual([by, key, total[key]]);
      for (const line of [...r.lines, r.total]) addsUp(line);
    }
  });

  it('a month is the sum of its days; the daily average counts the days held; a month without days', async () => {
    const last = addDays(`${month}-01`, -1).slice(0, 7);
    const r = await sales('month', last, month);
    expect(r.lines.map((x: Json) => x.key)).toEqual([last, month]);
    for (const line of r.lines) {
      const inside = DATES.filter(date => date.startsWith(line.key));
      expect([line.key, line.days]).toEqual([line.key, inside.length]);
      addsUp(line);
      if (inside.length === 0) {
        expect(line).toMatchObject({ orders: 0, sale: '0.00', average: null, sale_per_day: null, open: false });
        continue;
      }
      const byDay = await sales('day', inside[0]!, inside.at(-1)!);
      for (const key of [...SALE_FIGURES, ...SALE_MONEY, 'not_paid', 'orders', 'average']) expect([line.key, key, line[key]]).toEqual([line.key, key, byDay.total[key]]);
      expect(Math.abs(Number(line.sale_per_day) - Number(line.sale) / inside.length)).toBeLessThanOrEqual(0.0051);
    }
    expect(r.total).toMatchObject({ days: 3, sale: '9956.00', sale_per_day: '3318.67', open: true });
  });

  it('month edges: the last day of a month and the first of the next are apart', async () => {
    const first = `${month}-01`;
    await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[0], addDays(first, -1)]);
    await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[1], first]);
    try {
      const before = addDays(first, -1).slice(0, 7);
      const r = await sales('month', before, month);
      expect(r.lines).toMatchObject([{ key: before, days: 1, sale: '8960.00', with_rider: '1350.00', open: false }, { key: month, sale: '996.00', earlier_orders: '-450.00', open: true }]);
      expect(r.total).toMatchObject({ sale: '9956.00', earlier_orders: '0.00' });
      expect((await sales('month', before)).lines).toMatchObject([{ sale: '8960.00' }]);
      expect((await sales('day', `${before}-01`, monthEnd(before))).total.sale).toBe('8960.00');
    } finally {
      for (const i of [0, 1]) await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[i], DATES[i]]);
    }
  });

  it('shift and cashier: the bills paid in the shift, as the Z-report of that shift; one line for no shift', async () => {
    const byShift = await sales('shift', DATES[0]!, today);
    expect(byShift.lines).toHaveLength(7);
    for (const x of byShift.lines.slice(0, 6)) {
      const z = await get(`/api/pos/reports/z?from=${DATES[0]}&to=${today}&shift_id=${x.key}`);
      expect(x).toMatchObject({ orders: z.total.orders, items: z.total.items, sale: z.total.sale, discounts: z.total.discounts, tax: z.total.tax, with_rider: '0.00', shifts: 1 });
      expect(x.shift.shift_id).toBe(x.key);
    }
    // E still out 450, C written off 450, D cancelled later 450; the open day's unpaid mango.
    expect(byShift.lines[6]).toMatchObject({ key: 'NO_SHIFT', orders: 3, sale: '1350.00', with_rider: '450.00', written_off: '450.00', cancelled_later: '450.00', cash: '0.00', not_paid: '300.00' });
    const byCashier = await sales('cashier', DATES[0]!, today);
    expect(byCashier.lines.map((x: Json) => [x.name, x.shifts])).toEqual([['Cashier Person', 3], ['Cashier2 Person', 1], ['Manager Person', 2], [null, null]]);
    expect(byCashier.lines[0].sale).toBe('5708.00');
    expect(byCashier.lines[3]).toEqual(byShift.lines[6]);
    // Day 2 alone: yesterday's rider money is in the shift, so it is taken off on the no-shift line.
    expect((await sales('shift', DATES[1]!)).lines.at(-1)).toMatchObject({ key: 'NO_SHIFT', orders: -1, sale: '-450.00', earlier_orders: '-450.00', average: null });
  });

  it('S-1: the many-days statement gives exactly the rows of R1_sales', async () => {
    const strip = ({ day_id: _d, pos_counter_id: _c, taken_by: _t, ...row }: Json) => { void [_d, _c, _t]; return row; };
    const all = (await h.admin.query(RANGE_SALES_SQL, ['branch-main', days])).rows as Json[];
    for (const day of days) {
      const one = (await h.admin.query(REPORT_SQL.R1_sales, [day])).rows.filter((x: Json) => x.order_type !== null).map(strip);
      const mine = all.filter(x => x.day_id === day).map(strip).sort((a, b) => a.order_type.localeCompare(b.order_type));
      expect(mine).toEqual(one.sort((a: Json, b: Json) => a.order_type.localeCompare(b.order_type)));
    }
    expect((await h.admin.query(RANGE_SALES_SQL, ['branch-two', days])).rows).toEqual([]);
  });
});

describe('AC-2: the order type filter', () => {
  it.each(['day', 'month', 'order_type', 'shift', 'cashier'])('by %s: every line adds up, and the types together are everything', async by => {
    const [from, to] = by === 'month' ? [addDays(`${month}-01`, -1).slice(0, 7), month] : [DATES[0]!, today];
    const all = await sales(by, from, to);
    const each = [];
    for (const type of ORDER_TYPES) {
      const r = await sales(by, from, to, `&order_type=${type}`);
      for (const line of [...r.lines, r.total]) {
        addsUp(line);
        expect(line.by_type[type]).toBe(line.sale);
      }
      each.push(r.total);
    }
    for (const key of [...SALE_FIGURES, ...SALE_MONEY, 'not_paid']) expect([key, sum(each, key)]).toEqual([key, all.total[key]]);
    expect(orders(each)).toBe(all.total.orders);
  });
});

describe('AC-3: Bill wise', () => {
  const every = async (from: string, to: string) => (await bills(from, to)).rows as Json[];

  it('the bills of the business days, oldest first; the total is their sum and differs from the sale by the named rows', async () => {
    const r = await bills(DATES[0]!, today);
    expect(r.rows).toHaveLength(10); // 5 on day 1, 4 on day 2, 1 on day 3
    expect(r.total.bills).toBe(10);
    for (const key of BILL_AMOUNTS) expect([key, sum(r.rows, key)]).toEqual([key, r.total[key]]);
    for (const x of r.rows) {
      expect(sum(x.payments, 'amount')).toBe(x.total);
      expect(subtractMoney(addMoney([x.items, x.delivery_charges, x.tax]), x.discounts)).toBe(x.total);
    }
    expect(r.rows.map((x: Json) => x.paid_at)).toEqual([...r.rows.map((x: Json) => x.paid_at)].sort());
    for (const [a, b] of RANGES) {
      const { total } = await sales('day', DATES[a]!, DATES[b]!);
      const others = addMoney([total.with_rider, total.written_off, total.cancelled_later, total.earlier_orders]);
      expect((await bills(DATES[a]!, DATES[b]!)).total.total).toBe(subtractMoney(total.sale, others)); // S-7
    }
    const split = r.rows.find((x: Json) => x.payments.length === 2);
    expect(split).toMatchObject({ order_type: 'DINE_IN', cashier_name: 'Cashier Person', items: '2400.00', discounts: '240.00', total: '2160.00', business_date: DATES[0] });
    expect(split.payments.map((x: Json) => [x.kind, x.amount])).toEqual([['CASH', '1160.00'], ['CARD', '1000.00']]);
    // Cancelled items are off; the rider's order is on the day it was paid.
    expect(r.rows.find((x: Json) => x.payments[0].kind === 'CREDIT')).toMatchObject({ items: '1500.00', total: '1500.00' });
    expect((await every(DATES[1]!, DATES[1]!)).filter(x => x.order_type === 'DELIVERY')).toMatchObject([{ delivery_charges: '150.00', total: '450.00' }]);
  });

  it('the filters, alone and together', async () => {
    const all = await every(DATES[0]!, today);
    const range = [DATES[0]!, today] as const;
    const ids = (r: Json) => r.rows.map((x: Json) => x.id);
    const card = await bills(...range, `&method=${methods.card}`);
    expect(ids(card)).toEqual(all.filter(x => x.payments.some((part: Json) => part.kind === 'CARD')).map(x => x.id));
    expect(card.total).toMatchObject({ bills: 2, total: sum(card.rows, 'total') });
    const mine = await bills(...range, `&cashier_id=${h.users.Cashier!.id}`);
    expect(ids(mine)).toEqual(all.filter(x => x.cashier_name === 'Cashier Person').map(x => x.id));
    expect(mine.total.total).toBe('5708.00');
    expect(ids(await bills(...range, '&order_type=DELIVERY'))).toEqual(all.filter(x => x.order_type === 'DELIVERY').map(x => x.id));
    expect(ids(await bills(...range, `&order_type=DINE_IN&method=${methods.card}&cashier_id=${h.users.Cashier!.id}`))).toHaveLength(1);
    const one = all[3]!;
    const found = await bills(...range, `&number=${one.bill_number}`);
    expect(ids(found)).toEqual(all.filter(x => x.bill_number === one.bill_number || x.order_number === one.bill_number).map(x => x.id));
    expect(ids(await bills(...range, `&number=${one.order_number}`))).toContain(one.id);
    expect(await bills(...range, '&number=999999')).toMatchObject({ rows: [], total: { bills: 0, total: '0.00' }, next_cursor: null });
    expect(found.cashier_options.map((x: Json) => x.name)).toEqual(['Cashier Person', 'Cashier2 Person', 'Manager Person']);
    expect(found.method_options.map((x: Json) => x.id)).toContain(methods.card);
  });

  it('pages of 50 without gaps or doubles, also when bills have the same time; the total stays that of all pages', async () => {
    // 120 more bills of day 1, forty at each time (a microsecond apart): copies of one bill, past the guards.
    const source = (await every(DATES[0]!, DATES[0]!))[0]!;
    await asOwner(`WITH extra AS (SELECT gen_random_uuid() AS order_id, gen_random_uuid() AS bill_id, g FROM generate_series(1, 120) g),
      o AS (INSERT INTO pos_order SELECT (jsonb_populate_record(s, jsonb_build_object('id', e.order_id, 'order_number', 5000 + e.g, 'token_no', 5000 + e.g))).* FROM pos_order s, extra e WHERE s.id = $1),
      b AS (INSERT INTO pos_bill SELECT (jsonb_populate_record(s, jsonb_build_object('id', e.bill_id, 'order_id', e.order_id, 'bill_number', 5000 + e.g,
        'paid_at', s.paid_at + (e.g % 3) * interval '1 microsecond'))).* FROM pos_bill s, extra e WHERE s.id = $2)
      INSERT INTO pos_payment SELECT (jsonb_populate_record(s, jsonb_build_object('id', gen_random_uuid(), 'bill_id', e.bill_id))).* FROM pos_payment s, extra e WHERE s.bill_id = $2`,
    [source.order_id, source.id]);
    try {
      const seen: Json[] = [];
      const sizes: number[] = [];
      let cursor: string | null = null;
      let total: Json | null = null;
      do {
        const page: Json = await bills(DATES[0]!, today, cursor ? `&cursor=${cursor}` : '');
        total ??= page.total;
        expect(page.total).toEqual(total);
        sizes.push(page.rows.length);
        seen.push(...page.rows);
        cursor = page.next_cursor;
      } while (cursor);
      expect(sizes).toEqual([50, 50, 30]);
      expect(new Set(seen.map(x => x.id)).size).toBe(130);
      expect(total).toMatchObject({ bills: 130, total: sum(seen, 'total') });
      const csv = await h.ok('Manager', 'GET', `/api/pos/reports/bills.csv?from=${DATES[0]}&to=${today}`);
      expect(csv.body.trimEnd().split('\r\n')).toHaveLength(132);
    } finally {
      await asOwner(`DELETE FROM pos_payment WHERE bill_id IN (SELECT id FROM pos_bill WHERE bill_number > 5000)`, []);
      await asOwner(`DELETE FROM pos_bill WHERE bill_number > 5000`, []);
      await asOwner(`DELETE FROM pos_order WHERE order_number > 5000`, []);
    }
  });

  it('no customer data in any answer, the CSV included', async () => {
    const own = (await h.admin.query('SELECT customer_name, customer_phone, delivery_address FROM pos_order')).rows.flatMap(x => Object.values(x)).filter(Boolean) as string[];
    const texts = [];
    for (const url of [`bills?from=${DATES[0]}&to=${today}`, `bills.csv?from=${DATES[0]}&to=${today}`, `sales?by=day&from=${DATES[0]}&to=${today}`]) {
      texts.push((await h.ok('Owner', 'GET', `/api/pos/reports/${url}`)).body);
    }
    expect(own.length).toBeGreaterThan(0);
    for (const secret of [...own, customer.name, customer.phone].filter(Boolean)) expect(texts.some(x => x.includes(secret))).toBe(false);
    expect(texts.join()).not.toMatch(/customer|phone|address/);
  });
});

describe('the CSV files', () => {
  it('the lines and the total of the screen; a split names each part', async () => {
    const csv = await h.ok('Manager', 'GET', `/api/pos/reports/sales.csv?by=cashier&from=${DATES[0]}&to=${today}`);
    expect(csv.headers['content-disposition']).toBe(`attachment; filename="sale-by-cashier-${DATES[0]}-${today}.csv"`);
    const rows = csv.body.trimEnd().split('\r\n');
    expect(rows).toHaveLength(6);
    expect(rows[1]).toMatch(/^Cashier Person,,Cashier Person,,3,/);
    expect(rows.at(-1)).toMatch(/^TOTAL,,,3,6,/);
    const list = await h.ok('Manager', 'GET', `/api/pos/reports/bills.csv?from=${DATES[0]}&to=${DATES[0]}`);
    expect(list.headers['content-disposition']).toBe(`attachment; filename="bills-${DATES[0]}-${DATES[0]}.csv"`);
    expect(list.body).toMatch(/Cash 1160\.00 \+ [^,]+ 1000\.00,2400\.00,240\.00,/);
  });
});

describe('AC-4: permission and branch', () => {
  const urls = ['sales', 'sales.csv'].map(x => `/api/pos/reports/${x}?by=day&from=${DATES[0]}&to=${today}`).concat(['bills', 'bills.csv'].map(x => `/api/pos/reports/${x}?from=${DATES[0]}&to=${today}`));
  it('403 without pos.report.view, 401 without a login, no other method; the Accountant and a custom role read both', async () => {
    await h.addUser('Accountant', 'ACCOUNTANT');
    await h.addUser('Special', 'STORE_KEEPER');
    const role = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name: 'Hisaab', base_role: 'STORE_KEEPER', permissions: ['pos.report.view'] })).json()
      .role_list.find((x: Json) => x.name === 'Hisaab');
    await h.ok('Owner', 'PATCH', `/api/users/${h.users.Special!.id}`, { custom_role_id: role.key }, 200);
    for (const url of urls) {
      for (const who of ['Cashier', 'NoReport']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 403]);
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect((await h.call('Owner', 'POST', url, {})).statusCode).toBe(404);
    }
    await h.login('Special', h.users.Special!.username);
    for (const who of ['Accountant', 'Special']) {
      expect((await sales('day', DATES[0]!, today, '', who)).total.sale).toBe('9956.00');
      expect((await bills(DATES[0]!, today, '', who)).total.bills).toBe(10);
    }
  });

  it('another branch sees nothing of this one, and its ids are not found', async () => {
    for (const by of ['day', 'order_type', 'shift', 'cashier']) expect((await sales(by, DATES[0]!, today, '', 'Other')).total).toMatchObject({ orders: 0, sale: '0.00', average: null });
    expect((await sales('month', month, month, '', 'Other')).lines).toMatchObject([{ key: month, days: 0, sale: '0.00' }]);
    expect(await bills(DATES[0]!, today, '', 'Other')).toMatchObject({ rows: [], cashier_options: [], total: { bills: 0, total: '0.00' } });
    const range = `from=${DATES[0]}&to=${today}`;
    expect(await refused(`/api/pos/reports/bills?${range}&cashier_id=${h.users.Cashier!.id}`, 'Other')).toEqual([404, 'USER_NOT_FOUND']);
    expect(await refused(`/api/pos/reports/bills?${range}&method=${methods.card}`, 'Other')).toEqual([404, 'PAYMENT_METHOD_NOT_FOUND']);
    // A cursor of this branch shows nothing there either.
    const cursor = Buffer.from(JSON.stringify(['2020-01-01 00:00:00+00', m.mango.id])).toString('base64url');
    expect((await bills(DATES[0]!, today, `&cursor=${cursor}`, 'Other')).rows).toEqual([]);
  });
});

describe('AC-5: limits', () => {
  it('400 with the reason: over 31 days, over 12 months, upside down, a day where a month belongs, unknown values', async () => {
    const reason = async (query: string, path = 'sales') => {
      const x = await h.call('Manager', 'GET', `/api/pos/reports/${path}?${query}`);
      return [x.statusCode, x.json().error, x.json().issues?.[0]?.message];
    };
    expect(await reason('by=day&from=2026-12-01&to=2027-01-01')).toEqual([400, 'VALIDATION_ERROR', 'at most 31 days']);
    expect(await reason('from=2026-12-01&to=2027-01-01', 'bills')).toEqual([400, 'VALIDATION_ERROR', 'at most 31 days']);
    expect(await reason('by=month&from=2025-12&to=2026-12')).toEqual([400, 'VALIDATION_ERROR', 'at most 12 months']);
    expect(await reason('by=month&from=2026-12&to=2026-11')).toEqual([400, 'VALIDATION_ERROR', 'to must not be before from']);
    for (const query of ['by=month&from=2026-12-01&to=2026-12-31', 'by=day&from=2026-12&to=2026-12', 'by=month&from=2026-13&to=2026-13', 'by=month&from=0000-01&to=0000-01', 'by=year&from=2026-01&to=2026-02',
      `from=${today}&to=${today}`, `by=day&from=${today}&to=${today}&order_type=ALL`, `by=day&from=${today}&to=${today}&branch_id=branch-two`]) {
      expect([query, (await reason(query))[0]]).toEqual([query, 400]);
    }
    for (const query of ['number=abc', 'number=99999999999999999999', 'cursor=x', 'method=1', 'cashier_id=1', 'customer=Ali']) {
      expect([query, (await reason(`from=${today}&to=${today}&${query}`, 'bills'))[0]]).toEqual([query, 400]);
    }
    expect((await sales('month', '2026-01', '2026-12')).lines).toHaveLength(12);
    expect((await sales('day', '2020-01-01', '2020-01-31')).lines).toEqual([]);
  });

  it('two business days on one date are one line', async () => {
    await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[0], DATES[1]]);
    try {
      const r = await sales('day', DATES[1]!);
      expect(r.lines).toMatchObject([{ key: DATES[1], days: 1, sale: '9724.00', earlier_orders: '0.00' }]);
      addsUp(r.lines[0]);
    } finally {
      await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[0], DATES[0]]);
    }
  });
});
