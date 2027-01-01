import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { accountsDays } from './helpers/accounts-days.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, pos3 } from './helpers/pos3-fixtures.js';
import type { Json } from './helpers/sales-days.js';

/**
 * Mahir parity slice 10.3 (docs/engineering/mahir-10.3-counter-entries-contract.md 3, 4 and 11 points 1 to 3): examples A and B
 * of 10.1, every rule, its borders, and after every day the checks against the day report, all made through the POS API.
 * The business days are moved to the first four days of a month, day 0 to the day before (it is inside the opening entry): this
 * month, or on its first three days the month before, because a business day does not start on a date before the latest one.
 */
const h = createHarness('mahir103rules');
const f = pos3(h);
const days: string[] = [];
const a = accountsDays(h, f, index => days[index]!);
const { post, get, rows, asOwner, run, perAccount, entryLines } = a;
const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const start = `${addDays(today, -3).slice(0, 8)}01`;
const PASSWORD = 'pos2-integration-password-1';
let size: Record<'thousand' | 'fifteen' | 'nine' | 'five' | 'inside', string>;
let heads: Record<'gas' | 'repair' | 'chai', string>;
let methods: Record<'jazz' | 'bank', string>;
let areas: Record<'free' | 'hundred' | 'two', Record<string, string>>;
let rider = '';
let debtor = '';
const bills: Record<string, Json> = {};
const handovers: Record<string, string> = {};
let slipA = '';

/** Past the guard: the API refuses a tax change while riders are out. A rider's order is received under the tax it left with. */
const tax = (mode: string | null, rate: number | null) =>
  asOwner(q => q(`UPDATE pos_setting SET tax_mode = $1, tax_rate = $2, tax_label = $3 WHERE branch_id = 'branch-main'`, [mode, rate, mode ? 'GST' : null]));
const online = (id: string, amount: string) => ({ method_id: id, amount });
const entry = async (who: string, body: Json) => post(who, `/api/pos/shifts/${(await f.currentShift(who)).id}/cash-entries`, body);
const delivery = (who: string, item: string, n: number, each: number, area: Record<string, string>, counter?: string) =>
  f.send(who, { ...f.delivery([ITEM(item, n, `${n * each}.00`)], `${n * each}.00`, counter), ...area });
const giveRider = async (who: string, orders: Json[], change?: string) => {
  const { slip } = await post(who, `/api/pos/riders/${rider}/handovers`, { order_ids: orders.map(x => x.id), ...(change ? { change_amount: change } : {}), confirm_not_ready: true });
  for (const x of slip.handovers) handovers[orders.find(o => o.id === x.order_id || o.order_number === x.order_number)!.id] = x.id;
  return slip;
};
const paymentOf = async (bill: string, kind: string) => (await rows('SELECT id FROM pos_payment WHERE bill_id = $1 AND method_kind = $2', [bill, kind]))[0]!.id as string;
/** POS refunds only bills of the last 7 days (PKQ-67): the bill's day stands on today while the refund is made. */
const refund = async (index: number, bill: string, body: Json) => {
  const date = (await rows(`SELECT to_char(business_date, 'YYYY-MM-DD') AS date FROM pos_business_day WHERE id = $1`, [days[index]]))[0]!.date as string;
  await a.moveDay(days[index]!, today);
  await post('Manager', `/api/pos/bills/${bill}/refunds`, body);
  await a.moveDay(days[index]!, date);
};
const startDay = async () => { days.push((await post('Owner', '/api/pos/days/start', {})).id); };
const report = async (index: number) => ({ ...await get('Owner', `/api/pos/reports/day?day_id=${days[index]}`), server_time: null });
/** Contract 7: nothing differs, every closed day is posted. */
async function allEqual(): Promise<Json> {
  const checks = await a.checks(start);
  expect({ differences: checks.differences, all_equal: checks.all_equal, days: checks.differences ? checks.days : [] }).toEqual({ differences: 0, all_equal: true, days: [] });
  return checks;
}
async function finish(index: number, date: string, cashiers: string[], short: Record<string, number> = {}): Promise<Json> {
  await a.closeDay(days[index]!, cashiers, short);
  await a.moveDay(days[index]!, date);
  return run();
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  const { m } = await f.setUpMenu();
  days.push((await rows(`SELECT id FROM pos_business_day`))[0]!.id);
  const category = (await post('Owner', '/api/pos/menu/categories', { name: uniq('Thaal') })).id as string;
  const item = async (price: string) => (await post('Owner', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Thaal'), category_id: category, department_id: m.pizzaDept, sizes: [{ name: 'Regular', price }] })).sizes[0].id as string;
  size = { thousand: await item('1000'), fifteen: await item('1500'), nine: await item('900'), five: await item('500'), inside: await item('1160') };
  const head = async (name: string) => (await post('Manager', '/api/pos/expense-heads', { name })).id as string;
  heads = { gas: await head('Gas'), repair: await head('Repair'), chai: await head('Chai pani') };
  methods = {
    jazz: (await post('Owner', '/api/pos/payment-methods', { name: 'Wallet A', kind: 'ONLINE', reference_required: false, sort_order: 5 })).id,
    bank: (await post('Owner', '/api/pos/payment-methods', { name: 'Bank A', kind: 'BANK', account_no: '12345678', reference_required: false, sort_order: 6 })).id,
  };
  areas = { free: (await h.deliveryAreaFixture('0')).fields, hundred: (await h.deliveryAreaFixture('100')).fields, two: (await h.deliveryAreaFixture('200')).fields };
  rider = (await post('Manager', '/api/pos/riders', { name: uniq('Rider'), phone: '0300 1112223' })).id;
  debtor = (await f.customer({ credit_limit: '50000' })).id;

  /* Day 0, before the books: count 45,000, a debt of 1,000, a rider with 900 and a debt of 500, a card bill of 525. */
  await f.openShift('Manager', m.counter, '45000');
  await f.paid('Manager', f.takeaway([ITEM(size.thousand, 1, '1000.00')], '1000.00'), f.payment('1000.00', [f.credit('1000.00', debtor)]));
  const [yesterday, lost] = [await delivery('Manager', size.nine, 1, 900, areas.free), await delivery('Manager', size.five, 1, 500, areas.free)];
  await giveRider('Manager', [yesterday, lost]);
  handovers.yesterday = handovers[yesterday.id]!;
  await post('Manager', `/api/pos/riders/${rider}/writeoffs`, { handover_ids: [handovers[lost.id]], change_slip_ids: [], reason: 'Gum', expected_total: '500', before_due_confirmed: true });
  await tax('EXCLUSIVE', 5);
  bills.card = (await f.paid('Manager', f.takeaway([ITEM(size.five, 1, '500.00')], '500.00'), f.payment('525.00', [f.card('525.00', 'A1')]))).bill;
  await a.closeDay(days[0]!, ['Manager']);
  await a.moveDay(days[0]!, addDays(start, -1));

  await post('Owner', '/api/accounts/setup', { start_date: start });
  await a.saveOpening();
  for (const [url, code] of [[`heads/${heads.gas}`, '6040'], [`heads/${heads.repair}`, '6060'], [`methods/${methods.jazz}`, '1120']] as const) {
    await h.ok('Owner', 'PUT', `/api/accounts/links/${url}`, { account_id: await a.accountId(code) });
  }
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('example A (10.1, 6.4): one day through the POS API', () => {
  it('24,190 on both sides, account by account; counter cash 6,000 in, 10,875 out; the checks agree', async () => {
    const m = f.m();
    expect(await run()).toMatchObject({ posted: 0, pending: [] });
    await startDay();
    await f.openShift('Manager', m.counter, '40000');
    // The bill: 10,000 less 1,000 cancelled, discount 500, delivery 200, tax 435, in four ways.
    const order = await delivery('Manager', size.thousand, 10, 1000, areas.two);
    await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: order.lines[0].id, quantity: 1 }], reason: 'Kam kiya', expected_amount: '1000' });
    await post('Manager', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '500', reason: 'Purana customer', expected_amount: '500' });
    const paid = await f.payLater('Manager', order.id, f.payment('9135.00', [f.cash('4000.00'), online(methods.jazz, '2000.00'), f.card('2000.00', 'B1'), f.credit('1135.00', debtor)]));
    if (paid.statusCode !== 201) throw new Error(paid.body);
    bills.example = paid.json().bill;
    // Out with the rider, with change; yesterday's order and part of his debt come in.
    const out = await delivery('Manager', size.fifteen, 1, 1500, areas.hundred);
    slipA = (await giveRider('Manager', [out], '500')).id;
    handovers.out = handovers[out.id]!;
    handovers.outOrder = out.id;
    await tax(null, null);
    await post('Manager', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handovers.yesterday }], change_slip_ids: [], expected_total: '900.00' });
    await tax('EXCLUSIVE', 5);
    await post('Manager', `/api/pos/riders/${rider}/debt-payments`, { amount: '200', expected_debt: '500' });
    await post('Manager', `/api/pos/customers/${debtor}/collections`, { method_id: f.methods().cash, amount: '600', tendered: '600' });
    await refund(0, bills.card!.id, { parts: [{ payment_id: await paymentOf(bills.card!.id, 'CARD'), amount: '525', payout_kind: 'CASH' }], reason: 'Late', expected_refundable: '525' });
    await entry('Manager', { kind: 'CASH_OUT', amount: '800', reason: 'Cylinder', expense_head_id: heads.gas });
    const wrong = await entry('Manager', { kind: 'CASH_OUT', amount: '300', reason: 'Fridge', expense_head_id: heads.repair });
    await entry('Manager', { kind: 'CASH_IN', amount: '300', reason: 'Ghalat likha', corrects_entry_id: wrong.entries[0].id });
    await entry('Manager', { kind: 'CASH_OUT', amount: '3000', receiver: { username: h.users.Owner!.username, password: PASSWORD } });
    await entry('Manager', { kind: 'CASH_OUT', amount: '700', reason: 'Doodh' });
    expect(await finish(1, start, ['Manager'], { Manager: 50 })).toMatchObject({ posted: 1, pending: [] });

    const total = await perAccount(1);
    expect(total).toEqual({
      1010: [6000, 10875], 1020: [3000, 0], 1120: [2000, 0], 1130: [2000, 0], 1140: [2180, 900], 1210: [1135, 600], 1220: [0, 200], 1910: [5700, 0], 2110: [25, 515],
      4010: [0, 10500], 4020: [0, 300], 4030: [500, 0], 4040: [500, 0], 6040: [800, 0], 6060: [300, 300], 6110: [50, 0],
    });
    const sides = Object.values(total).reduce(([d, c], [debit, credit]) => [d + debit, c + credit], [0, 0]);
    expect(sides).toEqual([24190, 24190]);
    const lines = await entryLines(1);
    expect([...new Set(lines.map(x => x.rule))]).toEqual(['C1', 'C2', 'C3', 'C5', 'C7', 'C8', 'C9', 'C10', 'C11', 'C13', 'C14', 'C15']);
    expect(lines.filter(x => x.code === '1910').map(x => [x.rule, x.debit])).toEqual([['C10', 700], ['C14', 5000]]);
    expect(lines.find(x => x.rule === 'C10' && x.code === '1910')!.remark).toBe('Doodh');
    expect(lines.find(x => x.code === '1020')!.remark).toContain('Owner Person');
    expect(lines.filter(x => x.code === '1140').every(x => x.rider_id === rider)).toBe(true);
    expect(lines.filter(x => x.code === '1210').every(x => x.customer_id === debtor)).toBe(true);
    const checks = await allEqual();
    expect(checks.days).toHaveLength(1);
    expect(checks.days[0]).toMatchObject({ day_id: days[1], business_date: start, state: 'POSTED', sales: { ledger: '10815.00' }, counter_cash: { ledger: '40125.00' }, rider_cash: { ledger: '2180.00' }, rider_debt: { ledger: '300.00' }, customers: { ledger: '1535.00' } });
  }, 60_000);
});

describe('after the close, tax inside the price, two shifts, a new counter (3; 11 points 1 to 3)', () => {
  let before: { report: Json; lines: Json[] };
  it('a refund, a cancellation, a write-off and a payment of the rider fall on the open day; the posted day and its report stay', async () => {
    const m = f.m();
    before = { report: await report(1), lines: await entryLines(1) };
    // Day 2: tax inside. The counter's float equals its last count; a new counter; a second shift 100 short of the count before.
    await startDay();
    await tax('INCLUSIVE', 16);
    await f.openShift('Manager', m.counter, '40125');
    await f.openShift('Cashier', m.counter2, '2000');
    // C1 and example B: 1,160 with 16 % inside.
    await f.paid('Cashier', f.takeaway([ITEM(size.inside, 1, '1160.00')], '1160.00', m.counter2), f.payment('1160.00', [f.cash('1160.00')]));
    // C4: yesterday's order comes back whole; C5: the change comes back.
    await post('Manager', `/api/pos/orders/${handovers.outOrder}/cancellations`, { scope: 'ORDER', reason: 'Nahi liya', expected_amount: '1500', food_came_back: true });
    await post('Manager', `/api/pos/riders/${rider}/receipts`, { handovers: [], change_slip_ids: [slipA], expected_total: '500.00' });
    // C13: part of yesterday's bill, by its own wallet, on credit and in cash.
    const parts = { parts: [{ payment_id: await paymentOf(bills.example!.id, 'ONLINE'), amount: '210' }, { payment_id: await paymentOf(bills.example!.id, 'CREDIT'), amount: '105' },
      { payment_id: await paymentOf(bills.example!.id, 'CASH'), amount: '105' }], reason: 'Thanda', expected_refundable: '9135' };
    await refund(1, bills.example!.id, parts);
    // C12: an old balance typed now, after the cut-off; C11: another customer pays in advance by bank.
    const old = await f.customer();
    await post('Manager', `/api/pos/customers/${old.id}/opening-balance`, { amount: '650', note: 'Purana khata' });
    await post('Manager', `/api/pos/customers/${debtor}/collections`, { method_id: methods.bank, amount: '2000' });
    // C2 and C6 on one day: an order out whose rider never came back, with his change; one stays out over the close.
    const [lost, stays] = [await delivery('Manager', size.inside, 1, 1160, areas.hundred), await delivery('Manager', size.nine, 1, 900, areas.free)];
    const lostSlip = (await giveRider('Manager', [lost, stays], '300')).id as string;
    handovers.stays = handovers[stays.id]!;
    await post('Manager', `/api/pos/riders/${rider}/writeoffs`, { handover_ids: [handovers[lost.id]], change_slip_ids: [lostSlip], reason: 'Gaya', expected_total: '1560', before_due_confirmed: true });
    // C8 without a link; C10 in.
    const chai = await entry('Cashier', { kind: 'CASH_OUT', amount: '90', reason: 'Ghalat', expense_head_id: heads.chai });
    await entry('Cashier', { kind: 'CASH_IN', amount: '90', reason: 'Wapas', corrects_entry_id: chai.entries[0].id });
    await entry('Cashier', { kind: 'CASH_OUT', amount: '60', reason: 'Mehman', expense_head_id: heads.chai });
    await entry('Cashier', { kind: 'CASH_IN', amount: '500', reason: 'Office se khulla' });
    await a.closeShift('Manager');
    const counted = (await rows(`SELECT counted_cash::float AS n FROM pos_shift WHERE pos_counter_id = $1 ORDER BY opened_at DESC LIMIT 1`, [m.counter]))[0]!.n as number;
    await f.openShift('Cashier2', m.counter, String(counted - 100));
    expect(await finish(2, addDays(start, 1), ['Cashier', 'Cashier2'])).toMatchObject({ posted: 1, pending: [] });

    const lines = await entryLines(2);
    const of = (rule: string) => lines.filter(x => x.rule === rule).map(x => [x.code, x.debit, x.credit]);
    expect(of('C1')).toEqual([['1010', 1160, 0], ['2110', 0, 160], ['4010', 0, 1000]]);
    // 1,160 + 100 and 900, both with the tax inside: the goods carry it.
    const slips = (await rows(`SELECT sum(amount_due)::float AS due, sum(tax_amount)::float AS tax FROM pos_rider_handover h JOIN pos_order o ON o.id = h.order_id WHERE o.business_day_id = $1`, [days[2]]))[0]!;
    expect(slips.due).toBe(2160);
    expect(of('C2')).toEqual([['1140', 2160, 0], ['2110', 0, slips.tax], ['4010', 0, Number((2060 - slips.tax).toFixed(2))], ['4020', 0, 100]]);
    expect(of('C4')).toEqual([['2110', 80, 0], ['4010', 1500, 0], ['4020', 100, 0], ['1140', 0, 1680]]);
    expect(of('C5')).toEqual([['1010', 500, 0], ['1140', 300, 0], ['1010', 0, 300], ['1140', 0, 500]]);
    expect(of('C6')).toEqual([['1220', 1560, 0], ['1140', 0, 1560]]);
    expect(of('C8')).toEqual([['1910', 60, 0], ['1010', 0, 60]]);
    expect(lines.find(x => x.rule === 'C8' && x.code === '1910')!.remark).toBe('Chai pani: Mehman');
    expect(of('C10')).toEqual([['1010', 500, 0], ['1910', 0, 500]]);
    expect(of('C11')).toEqual([['1920', 2000, 0], ['1210', 0, 2000]]);
    expect(of('C12')).toEqual([['1210', 650, 0], ['3010', 0, 650]]);
    expect(of('C13').filter(x => !['2110', '4040'].includes(x[0]))).toEqual([['1010', 0, 105], ['1120', 0, 210], ['1210', 0, 105]]);
    expect(of('C13').reduce((sum, x) => sum + (x[1] as number), 0)).toBeCloseTo(420, 2);
    // The new counter: its whole float; the first shift no line; the second one 100 less than the count.
    expect(of('C14')).toEqual([['1010', 2000, 0], ['1910', 100, 0], ['1010', 0, 100], ['1910', 0, 2000]]);
    expect(of('C15')).toEqual([]);
    const checks = await allEqual();
    expect(checks.days[1]).toMatchObject({ sales: { cancelled_later: '1680.00' } });
    expect({ report: await report(1), lines: await entryLines(1) }).toEqual(before);
  }, 60_000);

  it('two business days on one date; the rider pays the order of the day before (C3, C1 for his own day); tax off; an empty day is skipped', async () => {
    const m = f.m();
    await startDay();
    await f.openShift('Manager', m.counter3, '0');
    await post('Manager', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handovers.stays }], change_slip_ids: [], expected_total: '900.00' });
    await tax(null, null);
    // Out and paid on the same day: a bill of the day (C1), nothing on the rider. Out, then cancelled the same day: nothing at all.
    const [same, gone] = [await delivery('Manager', size.nine, 1, 900, areas.hundred), await delivery('Manager', size.nine, 1, 900, areas.free)];
    await giveRider('Manager', [same, gone]);
    await post('Manager', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handovers[same.id] }], change_slip_ids: [], expected_total: '1000.00' });
    await post('Manager', `/api/pos/orders/${gone.id}/cancellations`, { scope: 'ORDER', reason: 'Wapas', expected_amount: '900', food_came_back: false });
    expect(await finish(3, addDays(start, 2), ['Manager'], { Manager: 0 })).toMatchObject({ posted: 1 });
    expect(await perAccount(3)).toEqual({ 1010: [1900, 0], 1140: [0, 900], 4010: [0, 900], 4020: [0, 100] });
    await allEqual();

    await startDay();
    await f.openShift('Manager', m.counter3, '1900');
    await f.paid('Manager', f.takeaway([ITEM(size.five, 1, '500.00')], '500.00', m.counter3), f.payment('500.00', [online(methods.bank, '300.00'), f.cash('200.00')]));
    expect(await finish(4, addDays(start, 2), ['Manager'])).toMatchObject({ posted: 1 });
    const checks = await allEqual();
    const two = checks.days.filter((x: Json) => x.business_date === addDays(start, 2));
    expect(two.map((x: Json) => [x.day_id, x.sales.ledger, x.counter_cash === null])).toEqual([[days[3], '1000.00', true], [days[4], '500.00', false]]);

    await startDay();
    expect(await finish(5, addDays(start, 3), [])).toMatchObject({ posted: 0, nothing: 1, pending: [] });
    expect(await rows('SELECT reason, created_by FROM acc_source_skip WHERE source_id = $1', [days[5]])).toEqual([{ reason: 'Nothing to post', created_by: null }]);
    expect((await allEqual()).days.at(-1)).toMatchObject({ day_id: days[5], state: 'NOTHING_TO_POST', entry: null, sales: { ledger: '0.00' } });
  }, 60_000);
});

describe('the borders of the records without a day (C4, C12)', () => {
  /** The rule's lines of a day after its record was moved to a moment; everything is rolled back. */
  const moved = (table: string, where: string, rule: string, from: string, shift: string) => asOwner(async q => {
    await q(`UPDATE ${table} SET created_at = (SELECT closed_at FROM pos_business_day WHERE id = $1) + $2::interval WHERE ${where}`, [from, shift]);
    const result: boolean[] = [];
    for (const index of [1, 2, 3]) {
      const found = await q(`SELECT 1 FROM acc_counter_day_lines('branch-main', $1, (SELECT cut_off_at FROM acc_books_start('branch-main'))) WHERE rule = $2`, [days[index], rule]);
      result.push(found.length > 0);
    }
    return result;
  }, false);
  const MOMENT = '1 microsecond';

  it('on the moment of the close it is that day\'s, a moment later the next one\'s', async () => {
    const opening = `kind = 'OPENING' AND amount = 650`;
    for (const [table, where, rule] of [['pos_customer_ledger', opening, 'C12'], ['pos_cancellation', `order_id = '${handovers.outOrder}'`, 'C4']] as const) {
      const at = (day: number, shift: string) => moved(table, where, rule, days[day]!, shift);
      // The cancelled order is of day 1: on day 1 itself it would not be "of an earlier day".
      expect([rule, await at(1, '0'), await at(1, MOMENT), await at(2, '0'), await at(2, MOMENT)]).toEqual(
        [rule, [rule === 'C12', false, false], [false, true, false], [false, true, false], [false, false, true]]);
    }
  });

  it('C12: written up to the cut-off it is inside the opening entry, a moment later it is posted', async () => {
    const lines = (shift: string) => asOwner(async q => {
      await q(`UPDATE pos_customer_ledger SET created_at = (SELECT cut_off_at FROM acc_books_start('branch-main')) + $1::interval WHERE kind = 'OPENING' AND amount = 650`, [shift]);
      return (await q(`SELECT 1 FROM acc_counter_day_lines('branch-main', $1, (SELECT cut_off_at FROM acc_books_start('branch-main'))) WHERE rule = 'C12'`, [days[1]])).length;
    }, false);
    expect([await lines('0'), await lines(MOMENT)]).toEqual([0, 2]);
  });
});
