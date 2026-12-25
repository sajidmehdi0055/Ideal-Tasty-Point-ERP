import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ITEM, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';
import { CSV_COLUMNS } from '../../src/pos/domain/report-csv.js';
import { addMoney } from '../../src/pos/domain/sales-report.js';

/**
 * Fix "a refund must not change what a discount counts" (docs/engineering/fix-day-report-refund-discount-contract.md
 * 7, criteria 1 to 5) on real PostgreSQL: the three business days of helpers/sales-days.ts, with paid discounted orders
 * at the end of the closed day 2 (tax 16 %) and their refunds on day 3.
 */
const { h, f, DATES, days, get, post, seed } = salesDays('fixrd');
let m: Menu;

interface Case { order: string; bill: string; card: string; lines: Json[] }
const cases: Record<string, Case> = {};
const discount = (order: string, line: string | null, kind: 'AMOUNT' | 'PERCENT', value: string, expected: string) =>
  post('Manager', `/api/pos/orders/${order}/discounts`, { line_id: line, kind, value, reason: 'Regular customer', expected_amount: expected });
const lineOf = (c: Case, size: string) => c.lines.find(l => l.menu_item_size_id === size)!.id as string;
const dealOf = (c: Case) => c.lines.find(l => l.kind === 'DEAL')!.id as string;

/** An order sent, discounted (an order discount first, then a line discount: section 2) and paid by card. */
async function paidCase(name: string, who: string, counter: string, lines: unknown[], items: string, total: string,
  discounts: (order: Json) => [string | null, 'AMOUNT' | 'PERCENT', string, string][]) {
  const order = await f.send(who, f.takeaway(lines, items, counter));
  for (const [line, kind, value, expected] of discounts(order)) await discount(order.id, line, kind, value, expected);
  const paid = await f.payLater(who, order.id, f.payment(total, [f.card(total, 'FIX')]));
  if (paid.statusCode !== 201) throw new Error(`pay ${name}: ${paid.body}`);
  const bill = paid.json().bill.id as string;
  const card = (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1', [bill])).rows[0].id as string;
  cases[name] = { order: order.id, bill, card, lines: order.lines };
  return cases[name]!;
}
const byLine = (order: Json, size: string) => order.lines.find((l: Json) => l.menu_item_size_id === size).id as string;

/** What the discounts of an order count, read every way the contract names (section 2). */
async function counted(c: Case) {
  const order = (await get(`/api/pos/orders/${c.order}`)).order ?? await get(`/api/pos/orders/${c.order}`);
  const bill = (await get(`/api/pos/bills/${c.bill}`)).bill;
  const row = (await h.admin.query(
    `SELECT pos_order_discount_total($1)::numeric(14,2)::text AS fn, (SELECT discount_total::text FROM pos_bill WHERE order_id = $1) AS bill`, [c.order])).rows[0];
  return {
    fn: row.fn as string, bill_total: row.bill as string,
    order: (order.discounts as Json[]).map(d => [d.line_id === null ? 'ORDER' : 'LINE', d.status, d.counted_amount]),
    order_sum: addMoney((order.discounts as Json[]).map(d => d.counted_amount)),
    figures_discount: order.figures.discount_total as string,
    bill_discount_total: bill.discount_total as string, bill_lines: bill.discounts as Json[],
    bill_lines_sum: addMoney((bill.discounts as Json[]).map(d => d.amount)),
  };
}
const refund = (c: Case, amount: string, refundable: string, cancel?: Json) => post('Manager', `/api/pos/bills/${c.bill}/refunds`, {
  parts: [{ payment_id: c.card, amount, reference: 'FIXR' }], reason: 'Returned', expected_refundable: refundable, ...(cancel ? { cancel } : {}) });
/** The whole answer of the day report, without the clock of the answer itself. */
const dayReport = async (index: number) => ({ ...await get(`/api/pos/reports/day?day_id=${days[index]}`), server_time: null });
/** Every section of the day report's CSV (the discounts of section 3 among them). */
const dayCsv = async (index: number) => {
  const texts: string[] = [];
  for (const section of Object.keys(CSV_COLUMNS)) texts.push((await h.ok('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${days[index]}&section=${section}`)).body);
  return texts.join('\n');
};
const discountRows = (report: Json, orderNumber: number) =>
  (report.actions.discounts as Json[]).filter(d => d.order_number === orderNumber).map(d => [d.line_id === null ? 'ORDER' : 'LINE', d.counted_amount]);
const numberOf = async (c: Case) => (await h.admin.query('SELECT order_number::int AS n FROM pos_order WHERE id = $1', [c.order])).rows[0].n as number;

/** Criterion 5: the discount of the day read from every report, and from the bills and unpaid hand-overs themselves. */
async function dayDiscounts(index: number) {
  const date = DATES[index]!;
  const report = await dayReport(index);
  const z = await get(`/api/pos/reports/z?from=${date}&to=${date}`);
  const sale = await get(`/api/pos/reports/sales?by=day&from=${date}&to=${date}`);
  const stored = (await h.admin.query(
    `SELECT (COALESCE((SELECT sum(b.discount_total) FROM pos_bill b JOIN pos_order o ON o.id = b.order_id WHERE o.business_day_id = $1), 0)
           + COALESCE((SELECT sum(x.discount_total) FROM pos_rider_handover x JOIN pos_order o ON o.id = x.order_id
                        WHERE o.business_day_id = $1 AND x.status = 'OUT' AND NOT x.paid_before), 0))::numeric(14,2)::text AS total`, [days[index]])).rows[0].total as string;
  // Section 3 of the day report: the ACTIVE discounts of paid orders against their bills.
  const paid = (await h.admin.query(
    `SELECT d.id FROM pos_discount d JOIN pos_bill b ON b.order_id = d.order_id WHERE d.status = 'ACTIVE'`)).rows as { id: string }[];
  const rows = (report.actions.discounts as Json[]).filter(d => paid.some(x => x.id === d.id));
  const section3 = addMoney(rows.map(d => d.counted_amount));
  const bills = (await h.admin.query(
    `SELECT COALESCE(sum(b.discount_total), 0)::numeric(14,2)::text AS total FROM pos_bill b
      WHERE b.order_id IN (SELECT d.order_id FROM pos_discount d WHERE d.id = ANY($1::uuid[]))`, [rows.map(d => d.id)])).rows[0].total as string;
  return { report: report.sales.total.discounts as string, z: z.total.discounts as string, sale: sale.total.discounts as string, stored, section3, bills,
    section3_total: report.actions.totals.discounts as string };
}

beforeAll(async () => {
  await seed({
    endOfDay2: async menu => {
      m = menu;
      const [P, M, B, X] = [m.pizza.medium, m.mango.size, m.burger, m.pepsi.size];
      const C = m.counter;
      // Section 2: 2 pizzas 2 400 + mango 300; 10 % of the order (270), then 240 off the pizzas: the order discount counts 246.
      await paidCase('section2', 'Cashier', C, [ITEM(P, 2, '2400.00'), ITEM(M, 1, '300.00')], '2700.00', '2568.24',
        o => [[null, 'PERCENT', '10', '270'], [byLine(o, P), 'AMOUNT', '240', '240']]);
      // A refund of money only: 2 burgers 1 700, 100 off the line, 10 % of 1 600.
      await paidCase('money', 'Cashier', C, [ITEM(B, 2, '1700.00')], '1700.00', '1670.40', o => [[byLine(o, B), 'AMOUNT', '100', '100'], [null, 'PERCENT', '10', '160']]);
      // Part of a line without a discount: 3 pizzas + mango (30 off the mango), 10 % of 3 870.
      await paidCase('part', 'Cashier', C, [ITEM(P, 3, '3600.00'), ITEM(M, 1, '300.00')], '3900.00', '4040.28',
        o => [[byLine(o, M), 'AMOUNT', '30', '30'], [null, 'PERCENT', '10', '387']]);
      // A whole line without a discount: 2 pepsi + burger (50 off the burger), 10 % of 1 000.
      await paidCase('whole', 'Cashier', C, [ITEM(X, 2, '200.00'), ITEM(B, 1, '850.00')], '1050.00', '1044.00',
        o => [[byLine(o, B), 'AMOUNT', '50', '50'], [null, 'PERCENT', '10', '100']]);
      // A deal (2 000 + cheese 150 on its pizza) with 10 % off the deal (215) + mango; 100 off the order.
      await paidCase('deal', 'Cashier', C, [{ kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2150.00',
        parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] },
      ITEM(M, 1, '300.00')], '2450.00', '2476.60', o => [[o.lines.find((l: Json) => l.kind === 'DEAL').id, 'PERCENT', '10', '215'], [null, 'AMOUNT', '100', '100']]);
      // The whole order: 2 mango (60 off) + pepsi, 10 % of 640.
      await paidCase('all', 'Cashier', C, [ITEM(M, 2, '600.00'), ITEM(X, 1, '100.00')], '700.00', '668.16',
        o => [[byLine(o, M), 'AMOUNT', '60', '60'], [null, 'PERCENT', '10', '64']]);
    },
  });
  await f.openShift('Manager', m.counter3, '0');
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('criterion 1: the case of section 2 — paid, the day closed, the whole discounted line refunded the next day, then the rest', () => {
  const RIGHT = {
    fn: '486.00', bill_total: '486.00', order: [['ORDER', 'ACTIVE', '246.00'], ['LINE', 'ACTIVE', '240.00']], order_sum: '486.00', figures_discount: '486.00',
    bill_discount_total: '486.00', bill_lines_sum: '486.00',
  };
  const LINES = [{ label: 'Discount 10 %', amount: '246.00' }, { label: expect.stringMatching(/^Discount · /), amount: '240.00' }];
  let before: Json;
  let csvBefore: string;

  it('before the refund: 486.00 = 240.00 + 246.00 everywhere', async () => {
    const c = cases.section2!;
    expect(await counted(c)).toMatchObject({ ...RIGHT, bill_lines: LINES });
    before = await dayReport(1);
    csvBefore = await dayCsv(1);
    expect(discountRows(before, await numberOf(c))).toEqual([['ORDER', '246.00'], ['LINE', '240.00']]);
  });

  it('the two pizzas refunded on day 3 (refund with the line taken back): nothing the discounts count changes; the closed day is the same', async () => {
    const c = cases.section2!;
    const allBefore = addMoney((before.actions.discounts as Json[]).map(d => d.counted_amount));
    expect(before.actions.totals.discounts).toBe(allBefore);
    // 2 400 − 240 − 10 % = 1 944, + 16 % = 2 255.04.
    const done = (await refund(c, '2255.04', '2568.24', { scope: 'LINES', lines: [{ line_id: lineOf(c, m.pizza.medium), quantity: 2 }], food_came_back: true })).json();
    expect(done.refund).toMatchObject({ amount: '2255.04', refundable: '313.20' });
    expect(await counted(c)).toMatchObject({ ...RIGHT, bill_lines: LINES });
    const after = await dayReport(1);
    expect(discountRows(after, await numberOf(c))).toEqual([['ORDER', '246.00'], ['LINE', '240.00']]);
    expect(after.actions.totals.discounts).toBe(allBefore);
    expect(after).toEqual(before);
    expect(await dayCsv(1)).toBe(csvBefore);
    // The order's lines still say what came back (pos_line_cancelled_quantity is not changed).
    const order = await get(`/api/pos/orders/${c.order}`);
    expect((order.order ?? order).lines.map((l: Json) => [l.cancelled_quantity, l.left_quantity])).toEqual([[2, 0], [0, 1]]);
  });

  it('a second refund, of the mango (300 − its share 30, + 16 %): still 486.00, the closed day still the same', async () => {
    const c = cases.section2!;
    const done = (await refund(c, '313.20', '313.20', { scope: 'LINES', lines: [{ line_id: lineOf(c, m.mango.size), quantity: 1 }], food_came_back: false })).json();
    expect(done.refund).toMatchObject({ amount: '313.20', refundable: '0.00' });
    expect(await counted(c)).toMatchObject({ ...RIGHT, bill_lines: LINES });
    expect(await dayReport(1)).toEqual(before);
    expect(await dayCsv(1)).toBe(csvBefore);
  });
});

describe('criteria 2 and 4: for every paid order the function = the bill = Σ counted, before and after its refund; the closed day never changes', () => {
  const REFUNDS: [string, string, string, string, (c: Case) => Json | undefined][] = [
    ['money', 'money only', '100', '1670.40', () => undefined],
    ['part', 'part of a line without a discount', '1252.80', '4040.28', c => ({ scope: 'LINES', lines: [{ line_id: lineOf(c, m.pizza.medium), quantity: 1 }], food_came_back: true })],
    ['whole', 'a whole line without a discount', '208.80', '1044.00', c => ({ scope: 'LINES', lines: [{ line_id: lineOf(c, m.pepsi.size), quantity: 2 }], food_came_back: false })],
    ['deal', 'a deal line with a discount, with its parts and add-on', '2100.00', '2476.60', c => ({ scope: 'LINES', lines: [{ line_id: dealOf(c), quantity: 1 }], food_came_back: true })],
    ['all', 'the whole order', '668.16', '668.16', () => ({ scope: 'ORDER', food_came_back: true })],
  ];
  const TOTALS: Record<string, string> = { money: '260.00', part: '417.00', whole: '150.00', deal: '315.00', all: '124.00' };

  it.each(REFUNDS)('%s: a refund of %s', async (name, _what, amount, refundable, cancel) => {
    const c = cases[name]!;
    const before = await counted(c);
    const total = TOTALS[name]!;
    expect(before).toMatchObject({ fn: total, bill_total: total, order_sum: total, figures_discount: total, bill_discount_total: total, bill_lines_sum: total });
    const report = await dayReport(1);
    const csv = await dayCsv(1);
    const rows = discountRows(report, await numberOf(c));
    expect(addMoney(rows.map(x => x[1] as string))).toBe(total);
    await refund(c, amount, refundable, cancel(c));
    expect(await counted(c)).toEqual(before);
    const after = await dayReport(1);
    expect(discountRows(after, await numberOf(c))).toEqual(rows);
    expect(after).toEqual(report);
    expect(await dayCsv(1)).toBe(csv);
  });

  it('no paid order has a discount other than its bill\'s (function, Σ counted of the order screen)', async () => {
    const rows = (await h.admin.query(
      `SELECT b.order_id AS id, b.discount_total::text AS bill, pos_order_discount_total(b.order_id)::numeric(14,2)::text AS fn FROM pos_bill b`)).rows;
    expect(rows.filter(x => x.bill !== x.fn)).toEqual([]);
    for (const x of rows.filter(r => r.bill !== '0.00')) {
      const order = await get(`/api/pos/orders/${x.id}`);
      expect([x.id, addMoney(((order.order ?? order).discounts as Json[]).map(d => d.counted_amount))]).toEqual([x.id, x.bill]);
    }
  });
});

describe('criterion 3: a cancellation before payment is unchanged', () => {
  it('a discounted line cancelled whole: its discount REMOVED, counts 0.00; a part cancellation lowers a percent order discount (340 → 255 → 85)', async () => {
    const [P, B] = [m.pizza.medium, m.burger];
    // 2 burgers 1 700 + pizza 1 200 + 5 pepsi 500 = 3 400 (the POS-5 2.6 figures: 340, 255, 85).
    const order = await f.send('Cashier', f.takeaway([ITEM(B, 2, '1700.00'), ITEM(P, 1, '1200.00'), ITEM(m.pepsi.size, 5, '500.00')], '3400.00'));
    await discount(order.id, null, 'PERCENT', '10', '340');
    const now = async () => {
      const o = await get(`/api/pos/orders/${order.id}`);
      const x = o.order ?? o;
      return [x.figures.discount_total, (x.discounts as Json[]).map(d => [d.line_id === null ? 'ORDER' : 'LINE', d.status, d.counted_amount])];
    };
    const cancel = (body: Json) => post('Manager', `/api/pos/orders/${order.id}/cancellations`, body);
    await cancel({ scope: 'LINES', lines: [{ line_id: byLine(order, B), quantity: 1 }], reason: 'Changed', expected_amount: '850' });
    expect(await now()).toEqual(['255.00', [['ORDER', 'ACTIVE', '255.00']]]);
    await cancel({ scope: 'LINES', lines: [{ line_id: byLine(order, P), quantity: 1 }, { line_id: byLine(order, m.pepsi.size), quantity: 5 }], reason: 'Changed', expected_amount: '1700' });
    expect(await now()).toEqual(['85.00', [['ORDER', 'ACTIVE', '85.00']]]);
    // A line discount on what is left, then the line cancelled whole... a second order: the discounted line goes, another stays.
    const second = await f.send('Cashier', f.takeaway([ITEM(P, 1, '1200.00'), ITEM(m.mango.size, 1, '300.00')], '1500.00'));
    await discount(second.id, byLine(second, P), 'AMOUNT', '120', '120');
    await post('Manager', `/api/pos/orders/${second.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: byLine(second, P), quantity: 1 }], reason: 'Changed', expected_amount: '1200' });
    const o = await get(`/api/pos/orders/${second.id}`);
    const x = o.order ?? o;
    expect([x.figures.discount_total, (x.discounts as Json[]).map(d => [d.status, d.counted_amount])]).toEqual(['0.00', [['REMOVED', '0.00']]]);
    expect((await h.admin.query('SELECT pos_order_discount_total($1)::numeric(14,2)::text AS fn', [second.id])).rows[0].fn).toBe('0.00');
  });
});

describe('criterion 5: the equalities, before and after a refund on the same open day', () => {
  it('day report = Z-report = Sale report = dashboard = the bills and unpaid hand-overs; section 3 of paid orders = their bills', async () => {
    const [P, M] = [m.pizza.medium, m.mango.size];
    // Pizza 1 200 (120 off) + 2 mango 600; 10 % of 1 680 = 168; + 16 %.
    const c = await paidCase('today', 'Cashier', m.counter, [ITEM(P, 1, '1200.00'), ITEM(M, 2, '600.00')], '1800.00', '1753.92',
      o => [[byLine(o, P), 'AMOUNT', '120', '120'], [null, 'PERCENT', '10', '168']]);
    const check = async () => {
      for (const index of [0, 1, 2]) {
        const d = await dayDiscounts(index);
        expect([index, d.z, d.sale, d.stored]).toEqual([index, d.report, d.report, d.report]);
        expect([index, d.section3]).toEqual([index, d.bills]);
      }
      const board = await get('/api/dashboard', 'Owner');
      const today = await dayDiscounts(2);
      expect(board.sales.discounts.amount).toBe(today.report);
      return { board: board.sales.discounts, days: [await dayDiscounts(0), await dayDiscounts(1), today] };
    };
    const before = await check();
    expect(await counted(c)).toMatchObject({ fn: '288.00', bill_total: '288.00', order_sum: '288.00', bill_lines_sum: '288.00' });
    // The pizza back: 1 200 − 120 − 10 % = 972, + 16 % = 1 127.52.
    await refund(c, '1127.52', '1753.92', { scope: 'LINES', lines: [{ line_id: lineOf(c, P), quantity: 1 }] });
    expect(await counted(c)).toMatchObject({ fn: '288.00', bill_total: '288.00', order_sum: '288.00', bill_lines_sum: '288.00',
      order: [['LINE', 'ACTIVE', '120.00'], ['ORDER', 'ACTIVE', '168.00']] });
    expect(await check()).toEqual(before);
  });
});
