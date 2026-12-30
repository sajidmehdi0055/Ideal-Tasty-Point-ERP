import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uniq } from './helpers/pos2-harness.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';
import { CATEGORY_VIEWS, ITEM_VIEWS } from '../../src/pos/domain/item-sales.js';
import { CSV_COLUMNS } from '../../src/pos/domain/report-csv.js';
import { addMoney } from '../../src/pos/domain/sales-report.js';

/**
 * Fix "a later cancellation must not change a closed day's discounts" (docs/engineering/fix-closed-day-discount-contract.md
 * 8; PKQ-232) on real PostgreSQL through the API as the runtime role: discounted orders at the end of day 2
 * (helpers/sales-days.ts), out unpaid with riders over its close, and everything that can happen to them on day 3.
 */
const { h, f, DATES, days, get, post, asOwner, seed } = salesDays('fixcd');
let m: Menu;

interface Case { id: string; number: number; lines: Json[]; rider: string; slip: string; handover: string; due: string }
const cases: Record<string, Case> = {};
/** Every figure of day 2 at its close: the closed day's answers right after it, before any later event. */
let closed: Record<string, unknown>;
let paidBefore: Json;

const discount = (order: string, line: string | null, kind: 'AMOUNT' | 'PERCENT', value: string, expected: string, who = 'Manager', status = 201) =>
  h.ok(who, 'POST', `/api/pos/orders/${order}/discounts`, { line_id: line, kind, value, reason: 'Regular customer', expected_amount: expected }, status,
    { 'idempotency-key': key() });
const cancel = (order: string, body: Json, who = 'Manager') => h.call(who, 'POST', `/api/pos/orders/${order}/cancellations`, { reason: 'Customer refused', ...body },
  { 'idempotency-key': key() });
/** The Cashier asks, the Manager approves. */
async function approved(asked: Json) {
  await h.ok('Manager', 'POST', `/api/pos/approval-requests/${asked.approval_request.id}/decision`, { decision: 'APPROVE' }, 200);
}
const lineOf = (order: Json, size: string) => order.lines.find((l: Json) => l.menu_item_size_id === size).id as string;
const sent = (lines: unknown[], items: string) => f.send('Cashier', f.delivery(lines, items));
/** Handed out unpaid; every case has its own rider. */
async function out(name: string, order: Json): Promise<Case> {
  const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Rider'), phone: '0300 1112224' })).json().id as string;
  const slip = (await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], change_amount: '0', confirm_not_ready: true })).json().slip;
  cases[name] = { id: order.id, number: order.order_number, lines: order.lines, rider, slip: slip.id, handover: slip.handovers[0].id, due: slip.handovers[0].amount_due };
  return cases[name]!;
}

/** An answer without the clock of the answer itself. */
const still = (x: Json): Json => ({ ...x, server_time: null });
const dayReport = async (index: number) => still(await get(`/api/pos/reports/day?day_id=${days[index]}`));
const dayCsv = async (index: number) => {
  const texts: string[] = [];
  for (const section of Object.keys(CSV_COLUMNS)) texts.push((await h.ok('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${days[index]}&section=${section}`)).body);
  return texts.join('\n');
};
/** Section 4 of the contract: everything a closed day answers. */
async function everything(index: number): Promise<Record<string, unknown>> {
  const range = `from=${DATES[index]}&to=${DATES[index]}`;
  const urls = [
    `z?${range}`, `registers?${range}`, `pack?date=${DATES[index]}`, `bills?${range}`,
    ...['day', 'order_type', 'shift', 'cashier'].map(by => `sales?by=${by}&${range}`),
    ...ITEM_VIEWS.map(view => `items?view=${view}&${range}`), ...CATEGORY_VIEWS.map(view => `categories?view=${view}&${range}`),
  ];
  const answers: Record<string, unknown> = { day: await dayReport(index), 'day.csv': await dayCsv(index) };
  for (const url of urls) {
    answers[url] = still(await get(`/api/pos/reports/${url}`));
    answers[url.replace('?', '.csv?')] = (await h.ok('Manager', 'GET', `/api/pos/reports/${url.replace('?', '.csv?')}`)).body;
  }
  const trend = await get('/api/dashboard/trend?period=week', 'Owner');
  answers.trend = (trend.points as Json[]).filter(p => p.date === DATES[index]);
  expect((answers.trend as Json[]).length).toBe(1);
  return answers;
}
const rowsOf = (report: Json, c: { number: number }) =>
  (report.actions.discounts as Json[]).filter(d => d.order_number === c.number).map(d => [d.line_id === null ? 'ORDER' : 'LINE', d.status, d.counted_amount]);
/** What section 3 of day 2 says of an order, and its total (criteria 1, 2). */
const section3 = async (c: { number: number }) => {
  const report = await dayReport(1);
  return { rows: rowsOf(report, c), total: report.actions.totals.discounts as string };
};
const orderScreen = async (id: string) => {
  const x = await get(`/api/pos/orders/${id}`);
  return [x.figures.discount_total, (x.discounts as Json[]).map(d => [d.status, d.counted_amount])];
};

/** Criterion 6: the discounts of a day as every report has them. */
async function equalities(index: number) {
  const range = `from=${DATES[index]}&to=${DATES[index]}`;
  const report = await dayReport(index);
  return {
    section3: report.actions.totals.discounts as string, rows: addMoney((report.actions.discounts as Json[]).map(d => d.counted_amount)),
    section1: report.sales.total.discounts as string, z: (await get(`/api/pos/reports/z?${range}`)).total.discounts as string,
    sale: (await get(`/api/pos/reports/sales?by=day&${range}`)).total.discounts as string,
  };
}
const all = (total: string) => ({ section3: total, rows: total, section1: total, z: total, sale: total });
const TOTAL = '2906.00';

const RIGHT: Record<string, [string, string, string][]> = {
  first: [['ORDER', 'ACTIVE', '60.00']],
  mixed: [['ORDER', 'ACTIVE', '246.00'], ['LINE', 'ACTIVE', '240.00']],
  part: [['ORDER', 'ACTIVE', '115.00']],
  deal: [['LINE', 'ACTIVE', '215.00'], ['ORDER', 'ACTIVE', '100.00']],
  pays: [['ORDER', 'ACTIVE', '85.00']],
  lost: [['ORDER', 'ACTIVE', '170.00']],
  swapped: [['ORDER', 'REMOVED', '0.00'], ['ORDER', 'ACTIVE', '45.00']],
  relined: [['LINE', 'REMOVED', '0.00'], ['ORDER', 'ACTIVE', '1450.00']],
  ownDay: [['ORDER', 'ACTIVE', '0.00']],
};

beforeAll(async () => {
  await seed({
    endOfDay2: async menu => {
      m = menu;
      const [P, M, B] = [m.pizza.medium, m.mango.size, m.burger];
      // The contract's first row: 600 with 10 % of the order.
      const first = await sent([ITEM(M, 2, '600.00')], '600.00');
      await discount(first.id, null, 'PERCENT', '10', '60');
      await out('first', first);
      // 2 700: 10 % of the order (270), then 240 off the pizzas: the order discount counts 246.
      const mixed = await sent([ITEM(P, 2, '2400.00'), ITEM(M, 1, '300.00')], '2700.00');
      await discount(mixed.id, null, 'PERCENT', '10', '270');
      await discount(mixed.id, lineOf(mixed, P), 'AMOUNT', '240', '240');
      await out('mixed', mixed);
      // 2 000 with 10 %, one burger (850) cancelled before the close: 10 % of 1 150.
      const part = await sent([ITEM(B, 2, '1700.00'), ITEM(M, 1, '300.00')], '2000.00');
      await discount(part.id, null, 'PERCENT', '10', '200');
      expect((await cancel(part.id, { scope: 'LINES', lines: [{ line_id: lineOf(part, B), quantity: 1 }], expected_amount: '850' })).statusCode).toBe(201);
      await out('part', part);
      // A deal (2 000 + cheese 150) with 10 % + mango, 100 off the order: asked by the Cashier, approved by the Manager.
      const deal = await sent([{ kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2150.00',
        parts: [{ part_id: m.deal.pizzaPart, size_id: P, quantity: 1, addon_ids: [m.cheese] }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] },
      ITEM(M, 1, '300.00')], '2450.00');
      await approved((await discount(deal.id, deal.lines.find((l: Json) => l.kind === 'DEAL').id, 'PERCENT', '10', '215', 'Cashier', 202)).json());
      await approved((await discount(deal.id, null, 'AMOUNT', '100', '100', 'Cashier', 202)).json());
      await out('deal', deal);
      // The rider pays it on day 3 (then it is refunded whole).
      const pays = await sent([ITEM(B, 1, '850.00')], '850.00');
      await discount(pays.id, null, 'PERCENT', '10', '85');
      await out('pays', pays);
      // Written off on day 3.
      const lost = await sent([ITEM(B, 2, '1700.00')], '1700.00');
      await discount(lost.id, null, 'PERCENT', '10', '170');
      await out('lost', lost);
      // A discount changed before the close: the first one REMOVED, the second one counts.
      const swapped = await sent([ITEM(M, 1, '300.00')], '300.00');
      const removed = (await discount(swapped.id, null, 'PERCENT', '10', '30')).json().discount.id as string;
      await h.ok('Manager', 'POST', `/api/pos/discounts/${removed}/remove`, { reason: 'Wrong percent' }, 200);
      await discount(swapped.id, null, 'PERCENT', '15', '45');
      await out('swapped', swapped);
      // 1 450: 500 off the burger, removed before the close, then 100 % of the order: the removed one no longer lowers the base (not 950).
      const relined = await sent([ITEM(B, 1, '850.00'), ITEM(M, 2, '600.00')], '1450.00');
      const offLine = (await discount(relined.id, lineOf(relined, B), 'AMOUNT', '500', '500')).json().discount.id as string;
      await h.ok('Manager', 'POST', `/api/pos/discounts/${offLine}/remove`, { reason: 'Wrong item' }, 200);
      await discount(relined.id, null, 'PERCENT', '100', '1450');
      await out('relined', relined);
      // Criterion 5: cancelled whole on its own day, before the close.
      const ownDay = await sent([ITEM(M, 3, '900.00')], '900.00');
      await discount(ownDay.id, null, 'PERCENT', '10', '90');
      const gone = await out('ownDay', ownDay);
      const before = await get('/api/pos/reports/day');
      expect(rowsOf(before, gone)).toEqual([['ORDER', 'ACTIVE', '90.00']]);
      expect((await cancel(gone.id, { scope: 'ORDER', expected_amount: '900', food_came_back: true })).statusCode).toBe(201);
      expect(rowsOf(await get('/api/pos/reports/day'), gone)).toEqual(RIGHT.ownDay);
      // Paid before the close: 2 pizzas 2 400, 7.5 % 180; refunded whole on day 3.
      const paid = await f.send('Cashier', f.takeaway([ITEM(P, 2, '2400.00')], '2400.00'));
      await discount(paid.id, null, 'PERCENT', '7.5', '180');
      paidBefore = (await f.payLater('Cashier', paid.id, f.payment('2575.20', [f.card('2575.20', 'CD')]))).json().bill;
      paidBefore.order_number = paid.order_number;
      // Criterion 6 while the day is open: the dashboard too.
      const open = await get('/api/pos/reports/day');
      expect([open.actions.totals.discounts, open.sales.total.discounts]).toEqual([TOTAL, TOTAL]);
      expect((await get('/api/dashboard', 'Owner')).sales.discounts.amount).toBe(TOTAL);
    },
  });
  await f.openShift('Manager', m.counter3, '5000');
  closed = await everything(1);
}, 300_000);
afterAll(async () => { await h.tearDown(); });

describe('at the close (before any later event)', () => {
  it('section 3 = section 1 = Z-report = Sale report, every order as it stood', async () => {
    const report = closed.day as Json;
    for (const [name, rows] of Object.entries(RIGHT)) expect([name, rowsOf(report, cases[name]!)]).toEqual([name, rows]);
    expect(await equalities(1)).toEqual(all(TOTAL));
  });
});

/** Criteria 1, 2, 4, 6, 7: an order out unpaid at the close, cancelled whole on day 3. */
async function cancelledNextDay(name: string, expected: string, how: 'DIRECT' | 'APPROVED') {
  const c = cases[name]!;
  const [before, openBefore] = [await everything(1), (await dayReport(2)).actions];
  const body = { scope: 'ORDER', expected_amount: expected, food_came_back: true };
  if (how === 'DIRECT') expect((await cancel(c.id, body)).statusCode).toBe(201);
  else {
    const asked = await cancel(c.id, body, 'Cashier');
    expect(asked.statusCode).toBe(202);
    expect(await everything(1)).toEqual(before);
    await approved(asked.json());
  }
  expect(await section3(c)).toEqual({ rows: RIGHT[name], total: TOTAL });
  expect(await everything(1)).toEqual(before);
  expect(await equalities(1)).toEqual(all(TOTAL));
  // No double: nothing of it in the discounts of the day it was cancelled in.
  const open = (await dayReport(2)).actions;
  expect([open.discounts, open.totals.discounts]).toEqual([openBefore.discounts, openBefore.totals.discounts]);
  // The order screen keeps "now".
  const [total, rows] = await orderScreen(c.id);
  expect([total, (rows as string[][]).map(r => r[1])]).toEqual(['0.00', RIGHT[name]!.map(() => '0.00')]);
}

describe('criteria 1, 2, 4, 6, 7: out unpaid with a rider, the day closed, cancelled whole the next day', () => {
  it('criterion 1: 600 with 10 % — the row and the total stay (60.00)', () => cancelledNextDay('first', '600', 'DIRECT'));
  it('2 700 with 10 % of the order and 240 off a line — 246.00 + 240.00 stay (approved request)', () => cancelledNextDay('mixed', '2700', 'APPROVED'));
  it('2 000 with 10 %, one burger cancelled before the close — 115.00 stays', () => cancelledNextDay('part', '1150', 'DIRECT'));
  it('a deal with 10 % and 100 off the order, asked by the Cashier, approved by the Manager — 215.00 + 100.00 stay', () => cancelledNextDay('deal', '2450', 'APPROVED'));
});

describe('criterion 3: every other event of section 4 leaves the closed day as it was', () => {
  /** The closed day right before each test's own events. */
  let before: Record<string, unknown>;
  beforeEach(async () => { before = await everything(1); });
  const unchanged = async () => expect(await everything(1)).toEqual(before);

  it('what is refused while the order is out: part cancellation, discount given / removed, items, payment, area, delivery charge', async () => {
    const c = cases.pays!;
    const code = (r: { statusCode: number; json: () => Json }) => [r.statusCode, r.json().error];
    const order = await get(`/api/pos/orders/${c.id}`);
    const active = order.discounts[0].id as string;
    expect(code(await cancel(c.id, { scope: 'LINES', lines: [{ line_id: c.lines[0]!.id, quantity: 1 }], expected_amount: '850', food_came_back: true }))).toEqual([409, 'ORDER_WITH_RIDER']);
    const k = () => ({ 'idempotency-key': key() });
    expect(code(await h.call('Manager', 'POST', `/api/pos/orders/${c.id}/discounts`,
      { line_id: c.lines[0]!.id, kind: 'AMOUNT', value: '10', reason: 'Regular customer', expected_amount: '10' }, k()))).toEqual([409, 'ALREADY_HANDED_OVER']);
    expect(code(await h.call('Manager', 'POST', `/api/pos/discounts/${active}/remove`, { reason: 'Not wanted' }))).toEqual([409, 'ALREADY_HANDED_OVER']);
    expect(code(await h.call('Cashier', 'POST', `/api/pos/orders/${c.id}/lines`, { menu_version: '1', expected_batch_total: '300.00', lines: [ITEM(m.mango.size, 1, '300.00')] }, k())))
      .toEqual([409, 'ORDER_DONE']);
    expect(code(await f.payLater('Cashier', c.id, f.payment(c.due, [f.cash(c.due)])))).toEqual([409, 'ORDER_WITH_RIDER']);
    expect(code(await h.call('Manager', 'PUT', `/api/pos/orders/${c.id}/delivery-charge`, { delivery_charge: '50', expected_delivery_charge: order.delivery_charge ?? '0', reason: 'Far away' })))
      .toEqual([409, 'ALREADY_HANDED_OVER']);
    expect(code(await h.call('Manager', 'PUT', `/api/pos/orders/${c.id}/delivery`, { delivery_area_id: order.delivery_area_id ?? order.delivery_area?.id, delivery_address: 'House 2', reason: 'Wrong address',
      expected: { delivery_area_id: order.delivery_area_id ?? order.delivery_area?.id, delivery_address: 'House 1, Street 2', delivery_charge: '0' } }))).toEqual([409, 'ALREADY_HANDED_OVER']);
    await unchanged();
  });

  it('delivered; then the rider pays; then the whole order is refunded', async () => {
    const c = cases.pays!;
    await h.ok('Cashier', 'POST', `/api/pos/rider-handovers/${c.handover}/delivered`, {}, 200, { 'idempotency-key': key() });
    await unchanged();
    await post('Cashier', `/api/pos/riders/${c.rider}/receipts`, { handovers: [{ handover_id: c.handover }], change_slip_ids: [], expected_total: c.due });
    await unchanged();
    const bill = (await h.admin.query('SELECT b.id, p.id AS part, b.total::text AS total FROM pos_bill b JOIN pos_payment p ON p.bill_id = b.id WHERE b.order_id = $1', [c.id])).rows[0];
    await post('Manager', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: bill.part, amount: bill.total }], reason: 'Returned', expected_refundable: bill.total,
      cancel: { scope: 'ORDER', food_came_back: true } });
    await unchanged();
    expect(await section3(c)).toEqual({ rows: RIGHT.pays, total: TOTAL });
  });

  it('a write-off, the rider\'s debt paid; a cancellation after the write-off is refused', async () => {
    const c = cases.lost!;
    await post('Manager', `/api/pos/riders/${c.rider}/writeoffs`, { handover_ids: [c.handover], change_slip_ids: [], reason: 'Never came back', expected_total: c.due, before_due_confirmed: true });
    await unchanged();
    await post('Cashier', `/api/pos/riders/${c.rider}/debt-payments`, { amount: '200', expected_debt: c.due });
    await unchanged();
    const refused = await cancel(c.id, { scope: 'ORDER', expected_amount: '1700', food_came_back: true });
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'ORDER_WRITTEN_OFF']);
    await unchanged();
    expect(await section3(c)).toEqual({ rows: RIGHT.lost, total: TOTAL });
  });

  it('a refund with the whole order cancelled, of an order paid before the close', async () => {
    const part = (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1', [paidBefore.id])).rows[0].id;
    await post('Manager', `/api/pos/bills/${paidBefore.id}/refunds`, { parts: [{ payment_id: part, amount: '2575.20', reference: 'CDR' }], reason: 'Returned',
      expected_refundable: '2575.20', cancel: { scope: 'ORDER', food_came_back: true } });
    await unchanged();
    expect(await section3({ number: paidBefore.order_number })).toEqual({ rows: [['ORDER', 'ACTIVE', '180.00']], total: TOTAL });
  });

  it('a changed discount (one REMOVED, one ACTIVE), the order cancelled the next day; the one cancelled on its own day stays 0.00', async () => {
    await cancelledNextDay('swapped', '300', 'DIRECT');
    expect((await section3(cases.ownDay!)).rows).toEqual(RIGHT.ownDay);
  });

  it('after all of them: the whole closed day answers as right at its close; section 3 = section 1 = Z-report = Sale report, of both closed days', async () => {
    expect(await equalities(1)).toEqual(all(TOTAL));
    expect(await equalities(0)).toEqual(all('240.00'));
    await expect(everything(1)).resolves.toEqual(closed);
  });

  it('a rider renamed changes only the name shown; a shift reviewed after the close changes only the register report (contract 10, F-2)', async () => {
    const c = cases.deal!;
    const name = (await h.admin.query('SELECT name FROM pos_rider WHERE id = $1', [c.rider])).rows[0].name as string;
    // The same place in the list (ordered by name).
    await h.ok('Manager', 'PATCH', `/api/pos/riders/${c.rider}`, { name: `${name} new` });
    const renamed = await everything(1);
    expect(JSON.stringify(renamed)).toContain(`${name} new`);
    expect(JSON.parse(JSON.stringify(renamed).replaceAll(`${name} new`, name))).toEqual(JSON.parse(JSON.stringify(before)));
    const shift = (await h.admin.query('SELECT id FROM pos_shift WHERE business_day_id = $1 AND reviewed_at IS NULL ORDER BY opened_at LIMIT 1', [days[1]])).rows[0].id as string;
    await h.ok('Owner', 'POST', `/api/pos/shifts/${shift}/review`, { note: 'Seen' }, 200);
    const reviewed = await everything(1);
    for (const x of Object.keys(renamed).filter(url => !url.startsWith('registers'))) expect([x, reviewed[x]]).toEqual([x, renamed[x]]);
  });
});

describe('the moment is the close itself, to the microsecond (contract 5)', () => {
  it('a cancellation or a removal at the close or 1 µs before it counts, 1 µs after it does not', async () => {
    const [gone, swapped] = [cases.ownDay!, cases.swapped!];
    const was = (await h.admin.query(`SELECT closed_at::text AS closed, (SELECT created_at::text FROM pos_cancellation WHERE order_id = $2) AS cancelled,
      (SELECT removed_at::text FROM pos_discount WHERE order_id = $3 AND status = 'REMOVED') AS removed FROM pos_business_day WHERE id = $1`, [days[1], gone.id, swapped.id])).rows[0];
    const day = (at: string) => asOwner('UPDATE pos_business_day SET closed_at = $2::timestamptz WHERE id = $1', [days[1], at]);
    const events = async (cancelled: string, removed: string) => {
      await asOwner('UPDATE pos_cancellation SET created_at = $2::timestamptz WHERE order_id = $1', [gone.id, cancelled]);
      await asOwner(`UPDATE pos_discount SET removed_at = $2::timestamptz WHERE order_id = $1 AND status = 'REMOVED'`, [swapped.id, removed]);
    };
    const at = (await h.admin.query(`SELECT (date_trunc('milliseconds', $1::timestamptz) + interval '457 microseconds')::text AS at`, [was.closed])).rows[0].at as string;
    await day(at);
    for (const [micro, cancelled, removed] of [[-1, '0.00', 'REMOVED'], [0, '0.00', 'REMOVED'], [1, '90.00', 'ACTIVE']] as const) {
      const moment = (await h.admin.query(`SELECT ($1::timestamptz + $2::int * interval '1 microsecond')::text AS at`, [at, micro])).rows[0].at as string;
      await events(moment, moment);
      const report = await dayReport(1);
      expect([micro, rowsOf(report, gone), rowsOf(report, swapped)[0]![1]]).toEqual([micro, [['ORDER', 'ACTIVE', cancelled]], removed]);
    }
    await events(was.cancelled, was.removed);
    await day(was.closed);
    expect(await equalities(1)).toEqual(all(TOTAL));
  });
});

describe('criterion 5: an open day is still live', () => {
  it('a part cancellation lowers a percent order discount at once (340 → 255 → 85), a whole one counts 0.00; a removed discount is REMOVED, 0.00', async () => {
    const [P, B, X] = [m.pizza.medium, m.burger, m.pepsi.size];
    const order = await f.send('Cashier', f.takeaway([ITEM(B, 2, '1700.00'), ITEM(P, 1, '1200.00'), ITEM(X, 5, '500.00')], '3400.00'));
    const given = (await discount(order.id, null, 'PERCENT', '10', '340')).json().discount.id as string;
    const c = { number: order.order_number as number };
    const open = async () => rowsOf(await dayReport(2), c);
    expect(await open()).toEqual([['ORDER', 'ACTIVE', '340.00']]);
    expect((await cancel(order.id, { scope: 'LINES', lines: [{ line_id: lineOf(order, B), quantity: 1 }], expected_amount: '850' })).statusCode).toBe(201);
    expect(await open()).toEqual([['ORDER', 'ACTIVE', '255.00']]);
    expect((await cancel(order.id, { scope: 'LINES', lines: [{ line_id: lineOf(order, P), quantity: 1 }, { line_id: lineOf(order, X), quantity: 5 }], expected_amount: '1700' })).statusCode).toBe(201);
    expect(await open()).toEqual([['ORDER', 'ACTIVE', '85.00']]);
    await h.ok('Manager', 'POST', `/api/pos/discounts/${given}/remove`, { reason: 'Not wanted' }, 200);
    expect(await open()).toEqual([['ORDER', 'REMOVED', '0.00']]);
    await discount(order.id, null, 'PERCENT', '20', '170');
    expect(await open()).toEqual([['ORDER', 'REMOVED', '0.00'], ['ORDER', 'ACTIVE', '170.00']]);
    expect((await cancel(order.id, { scope: 'ORDER', expected_amount: '850' })).statusCode).toBe(201);
    expect((await open()).map(x => x[2])).toEqual(['0.00', '0.00']);
  });

  it('out with a rider on the open day: counted; cancelled whole the same day: 0.00; section 3 = section 1 = Z = Sale = dashboard', async () => {
    const order = await sent([ITEM(m.mango.size, 2, '600.00')], '600.00');
    await discount(order.id, null, 'PERCENT', '10', '60');
    const c = await out('today', order);
    const check = async (total: string) => {
      expect(await equalities(2)).toEqual(all(total));
      expect((await get('/api/dashboard', 'Owner')).sales.discounts.amount).toBe(total);
    };
    expect(rowsOf(await dayReport(2), c)).toEqual([['ORDER', 'ACTIVE', '60.00']]);
    await check('60.00');
    expect((await cancel(c.id, { scope: 'ORDER', expected_amount: '600', food_came_back: true })).statusCode).toBe(201);
    expect(rowsOf(await dayReport(2), c)).toEqual([['ORDER', 'ACTIVE', '0.00']]);
    await check('0.00');
  });
});
