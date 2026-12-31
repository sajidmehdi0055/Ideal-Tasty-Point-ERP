import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '../../src/pos/domain/bill-math.js';
import { addDays, addMoney } from '../../src/pos/domain/sales-report.js';
import { paisa } from '../../src/pos/domain/schemas.js';
import { accountsDays } from './helpers/accounts-days.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';
import type { Json } from './helpers/sales-days.js';

/**
 * Mahir 11.3 pass A (docs/engineering/mahir-11.3-tax-bill-number-contract.md 5, 6, 8, 9): riders with two rates through the API, on
 * the same day and over the day close; the books of 10.3 after every day; the Z-report and the sale report over several days.
 * The business days are moved to the first seven days of a month, day 0 to the day before (inside the opening entry): this month,
 * or on its first six days the month before, because a business day does not start on a date before the latest one.
 */
const h = createHarness('mahir113riders');
const f = pos3(h);
const days: string[] = [];
const a = accountsDays(h, f, index => days[index]!);
const { get, post, rows, run } = a;
const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const start = `${addDays(today, -6).slice(0, 8)}01`;
const dateOf = (index: number) => addDays(start, index - 1);
let m: Menu;
let methods: Methods;
let rider = '';

const tax = (mode: string, rate = '15', digital_rate = '8') => ({ mode, rate, digital_rate, label: 'GST' });
const put = (body: Json) => h.call('Owner', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null, ...body });
const set = async (body: Json) => { const r = await put(body); if (r.statusCode !== 200) throw new Error(r.body); return r.json() as Json; };
/** 1,000 of food for a rider. */
const order = () => f.send('Cashier', f.delivery([ITEM(m.pepsi.size, 10, '1000.00')], '1000.00'));
const handOver = async (orders: Json[], change?: string): Promise<Json> => post('Cashier', `/api/pos/riders/${rider}/handovers`,
  { order_ids: orders.map(x => x.id), ...(change ? { change_amount: change } : {}), confirm_not_ready: true });
const of = (slip: Json, sent: Json): Json => slip.handovers.find((x: Json) => x.order_id === sent.id);
const receive = (list: [Json, string?][], expected: string, slips: string[] = [], k = key()) => h.call('Cashier', 'POST', `/api/pos/riders/${rider}/receipts`,
  { handovers: list.map(([x, method]) => ({ handover_id: x.id, ...(method ? { method_id: method } : {}) })), change_slip_ids: slips, expected_total: expected }, { 'idempotency-key': k });
const owes = async () => (await get('Cashier', `/api/pos/riders/${rider}/outstanding`)).rider.outstanding as string;
const billOf = async (sent: Json): Promise<Json> => (await get('Manager', `/api/pos/orders/${sent.id}/bill`)).bill;
const startDay = async () => { days.push((await post('Owner', '/api/pos/days/start', {})).id); await f.openShift('Cashier', m.counter, '5000'); };
async function finish(index: number): Promise<void> {
  await a.closeDay(days[index]!, ['Cashier']);
  await a.moveDay(days[index]!, dateOf(index));
}
const report = async (index: number): Promise<Json> => ({ ...await get('Owner', `/api/pos/reports/day?day_id=${days[index]}`), server_time: null });
/** The sale and where its money is, of the days `from` … `to`: they meet. */
async function z(from: number, to = from): Promise<Json> {
  const query = `from=${dateOf(from)}&to=${dateOf(to)}`;
  const answer = await get('Owner', `/api/pos/reports/z?${query}`);
  expect(addMoney(answer.payments.map((x: Json) => x.amount))).toBe(answer.total.sale);
  for (const by of ['day', 'order_type', 'shift', 'cashier']) {
    const sale = await get('Owner', `/api/pos/reports/sales?${query}&by=${by}`);
    for (const line of [...sale.lines, sale.total]) {
      expect([by, line.key, addMoney(['cash', 'card', 'credit', 'with_rider', 'written_off', 'cancelled_later', 'earlier_orders', 'tax_difference'].map(k => line[k]))]).toEqual([by, line.key, line.sale]);
    }
    expect(sale.total.sale).toBe(answer.total.sale);
  }
  return answer;
}
const difference = (answer: Json) => answer.payments.find((x: Json) => x.kind === 'TAX_DIFFERENCE') as Json | undefined;
/** Every posted entry balances, nothing differs from the day report, no rider owes the books more than POS says. */
async function booksMeet(riderOwes = '0'): Promise<void> {
  expect(await rows(`SELECT e.id FROM acc_entry e JOIN acc_entry_line l ON l.entry_id = e.id GROUP BY e.id HAVING sum(l.debit) <> sum(l.credit)`)).toEqual([]);
  const checks = await a.checks(start);
  expect({ differences: checks.differences, all_equal: checks.all_equal }).toEqual({ differences: 0, all_equal: true });
  const [balance] = await rows(`SELECT COALESCE(sum(l.debit - l.credit), 0)::float AS n FROM acc_entry_line l JOIN acc_account x ON x.id = l.account_id WHERE x.system_key = 'RIDER_CASH'`);
  expect(balance!.n).toBe(Number(riderOwes));
}
const salesTax = async () => -(await rows(`SELECT COALESCE(sum(l.debit - l.credit), 0)::float AS n FROM acc_entry_line l JOIN acc_account x ON x.id = l.account_id WHERE x.system_key = 'SALES_TAX'`))[0]!.n;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m, methods } = await f.setUpMenu());
  days.push((await rows('SELECT id FROM pos_business_day'))[0]!.id);
  rider = (await post('Manager', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).id;
  await f.openShift('Cashier', m.counter, '5000');
  await post('Owner', `${a.API}/setup`, { start_date: start });
  await a.closeDay(days[0]!, ['Cashier']);
  await a.moveDay(days[0]!, addDays(start, -1));
  await a.saveOpening();
  await set({ tax: tax('EXCLUSIVE') });
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('received on the same day (day 1)', () => {
  it('slip, customer bill and list show both totals; he owes the cash total; two orders with two methods in one receipt; nothing is owed after it (acceptance 4)', async () => {
    await startDay();
    const [first, second] = [await order(), await order()];
    await h.ok('Owner', 'POST', `/api/pos/orders/${first.id}/done`, { confirm_not_ready: true }, 200);
    expect((await h.ok('Cashier', 'GET', '/api/pos/orders/handover-candidates')).json()).toMatchObject([{ id: first.id, grand_total: '1150.00', digital_total: '1080.00' }]);
    const answer = await handOver([first, second], '500');
    expect(answer.slip).toMatchObject({ orders_due: '2300.00', bring_back: '2800.00' });
    expect(answer.slip.handovers.map((x: Json) => [x.amount_due, x.digital_total, x.tax.amount])).toEqual([['1150.00', '1080.00', '150.00'], ['1150.00', '1080.00', '150.00']]);
    expect(answer.customer_bills[0]).toMatchObject({ kind: 'UNPAID_BILL', total: '1150.00', digital_total: '1080.00', digital_rate: '8.00', tax_lines: [{ tax_group: 'CASH', amount: '150.00' }] });
    const detail = await get('Cashier', `/api/pos/orders/${first.id}`);
    expect(detail.figures).toMatchObject({ bill_total: '1150.00', digital_total: '1080.00' });
    expect(detail.rider_handover).toMatchObject({ amount_due: '1150.00', digital_total: '1080.00' });
    expect(await owes()).toBe('2800.00');

    const [cash, card] = [of(answer.slip, first), of(answer.slip, second)];
    // Neither the cash total for a card payment nor the digital one for cash.
    expect((await receive([[cash], [card, methods.card]], '2800', [answer.slip.id])).json()).toMatchObject({ error: 'RIDER_TOTAL_CHANGED', outstanding: { rider: { outstanding: '2800.00' } } });
    expect((await receive([[cash]], '1080')).json().error).toBe('RIDER_TOTAL_CHANGED');
    const again = key();
    const done = await receive([[cash], [card, methods.card]], '2730', [answer.slip.id], again);
    expect(done.statusCode).toBe(201);
    const { receipt } = done.json();
    expect(receipt).toMatchObject({ orders_total: '2230.00', change_total: '500.00', cash_total: '1650.00', non_cash_total: '1080.00' });
    expect(receipt.lines.map((x: Json) => [x.method_kind, x.amount, x.received])).toEqual([['CASH', '1150.00', '1150.00'], ['CARD', '1150.00', '1080.00']]);
    expect(receipt.lines.map((x: Json) => x.bill_label)).toEqual(receipt.lines.map((x: Json) => String(x.bill_number)));
    expect(await owes()).toBe('0.00');
    expect((await billOf(first))).toMatchObject({ total: '1150.00', tax_lines: [{ tax_group: 'CASH', rate: '15.00', base: '1000.00', amount: '150.00' }] });
    expect((await billOf(second))).toMatchObject({ total: '1080.00', tax_lines: [{ tax_group: 'DIGITAL', rate: '8.00', base: '1000.00', amount: '80.00' }] });
    const history = (await get('Owner', `/api/pos/orders/${second.id}/history`)).events as Json[];
    expect(history.find(x => x.kind === 'RIDER_HANDOVER')!.details.amount_due).toBe('1150.00');
    expect(history.find(x => x.kind === 'RIDER_RECEIVED')!.details.amount).toBe('1080.00');
    const log = ((await h.ok('Owner', 'GET', '/api/activity?section=all&limit=1')).json() as Json[])[0]!;
    expect(log.changes.map((x: Json) => x.after)).toEqual(expect.arrayContaining(['Rs 2,230', 'Rs 1,150', 'Slip Rs 1,150, liye Rs 1,080, Card']));
    // Less than the slip is Khaas kaam (pos-riders-postgres: a receipt that brought the slip's amount is not).
    const important = (await h.ok('Owner', 'GET', '/api/activity?section=important&limit=20')).json() as Json[];
    expect([log.important, important.map(x => x.id)]).toEqual([true, expect.arrayContaining([log.id])]);
    // The same receipt again answers the stored one.
    expect((await receive([[cash], [card, methods.card]], '2730', [answer.slip.id], again)).json().receipt).toEqual(receipt);
  });

  it('while he is out: no other rate and no other group (409); the mark may change, and the bill takes the one of the receipt', async () => {
    const sent = await order();
    const { slip } = await handOver([sent]);
    for (const body of [{ tax: tax('EXCLUSIVE', '15', '9') }, { tax: tax('EXCLUSIVE', '16') }, { tax: null }, { tax: tax('EXCLUSIVE'), method_groups: [{ method_id: methods.card, tax_group: 'CASH' }] }]) {
      expect([(await put(body)).statusCode, (await put(body)).json()]).toEqual([409, expect.objectContaining({ error: 'TAX_LOCKED_RIDERS_OUT', count: 1 })]);
    }
    await set({ tax: tax('EXCLUSIVE'), bill_mark: 'ITP' });
    const { receipt } = (await receive([[of(slip, sent), methods.card]], '1080')).json();
    expect((await billOf(sent)).bill_label).toMatch(/^ITP-\d+$/);
    expect(receipt.lines[0]).toMatchObject({ bill_label: (await billOf(sent)).bill_label });
    expect((await get('Cashier', `/api/pos/rider-receipts/${receipt.id}`)).lines).toEqual(receipt.lines);
  });

  it('a write-off is the cash total; an order discounted to nothing is received with no part, also "by card"', async () => {
    const [lost, free] = [await order(), await order()];
    await post('Manager', `/api/pos/orders/${free.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '100', reason: 'Owner guest', expected_amount: '1000' });
    const { slip } = await handOver([lost, free]);
    expect(of(slip, free)).toMatchObject({ amount_due: '0.00', digital_total: '0.00' });
    const off = await post('Manager', `/api/pos/riders/${rider}/writeoffs`, { handover_ids: [of(slip, lost).id], change_slip_ids: [], reason: 'Never came back', expected_total: '1150', before_due_confirmed: true });
    expect(off.writeoff.total).toBe('1150.00');
    expect((await receive([[of(slip, free), methods.card]], '0')).statusCode).toBe(201);
    expect(await billOf(free)).toMatchObject({ total: '0.00', payments: [], tax_lines: [{ tax_group: 'CASH', amount: '0.00' }] });
    await post('Cashier', `/api/pos/riders/${rider}/debt-payments`, { amount: '1150', expected_debt: '1150' });
  });

  it('the day closes: report, books and Z-report meet; no tax difference on one day', async () => {
    await finish(1);
    await run();
    await booksMeet();
    expect(difference(await z(1))).toBeUndefined();
    const { money: cash } = await report(1);
    expect(cash.tax_by_rate).toEqual([{ tax_group: 'CASH', rate: '15.00', sale_before_tax: '1000.00', tax: '150.00' }, { tax_group: 'DIGITAL', rate: '8.00', sale_before_tax: '2000.00', tax: '160.00' }]);
    expect(cash.tax_collected).toBe('310.00');
    // The report is as at the close: a bill stamped after it is in neither figure.
    const [late] = await rows(`SELECT b.id, b.paid_at::text AS at FROM pos_bill b WHERE b.business_day_id = $1 AND b.tax_group = 'CASH' AND b.tax_amount = 150`, [days[1]]);
    const stamp = (at: string) => a.asOwner(q => q('UPDATE pos_bill SET paid_at = $2::timestamptz WHERE id = $1', [late!.id, at]));
    await stamp((await rows(`SELECT (closed_at + interval '1 second')::text AS at FROM pos_business_day WHERE id = $1`, [days[1]]))[0]!.at);
    expect((await report(1)).money).toMatchObject({ tax_by_rate: [{ tax_group: 'DIGITAL', tax: '160.00' }], tax_collected: '160.00' });
    await stamp(late!.at);
    expect((await report(1)).money.tax_by_rate).toEqual(cash.tax_by_rate);
  });
});

describe('received on a later day', () => {
  /** Two orders go out on day `index`; the next day one is received in cash, one by card. */
  async function overTheClose(index: number, body: Json): Promise<{ card: string; taxes: [string, string]; closed: Json }> {
    await startDay();
    await set(body);
    const [cash, card] = [await order(), await order()];
    const { slip } = await handOver([cash, card]);
    const due = of(slip, cash).amount_due as string;
    const digital = (of(slip, card).digital_total ?? due) as string;
    await finish(index);
    await run();
    await booksMeet(money(2n * paisa(due)));
    const closed = await report(index);
    const posted = await rows('SELECT * FROM acc_entry_line ORDER BY entry_id, line_no');

    await startDay();
    const received = await receive([[of(slip, cash)], [of(slip, card), methods.card]], addMoney([due, digital]));
    expect(received.statusCode).toBe(201);
    expect(await owes()).toBe('0.00');
    const bills = [await billOf(cash), await billOf(card)];
    expect(bills.map(x => x.total)).toEqual([due, digital]);
    await finish(index + 1);
    await run();
    await booksMeet();
    // Acceptance 11: the closed day and its entry are what they were.
    expect(await report(index)).toEqual(closed);
    expect((await rows('SELECT * FROM acc_entry_line ORDER BY entry_id, line_no')).filter(x => posted.some(p => p.id === x.id))).toEqual(posted);
    return { card: digital, taxes: [bills[0]!.tax.amount, bills[1]!.tax.amount], closed };
  }

  it('tax added (days 2 and 3): his account ends at 0, the sales tax is that of the bills, and over both days the sale meets the money by the row TAX_DIFFERENCE', async () => {
    const before = await salesTax();
    expect(await overTheClose(2, { tax: tax('EXCLUSIVE') })).toMatchObject({ card: '1080.00', taxes: ['150.00', '80.00'] });
    expect(await salesTax()).toBe(before + 230);
    const both = await z(2, 3);
    expect(both.total.sale).toBe('2300.00');
    expect(difference(both)).toEqual({ kind: 'TAX_DIFFERENCE', name: null, method_kind: null, count: 1, amount: '70.00' });
    // The Tax line keeps the slips' tax (300); the bills have 230: the difference is said, each day alone has none.
    expect([both.total.tax, both.slip_tax_difference]).toEqual(['300.00', '70.00']);
    expect([(await z(2)).slip_tax_difference, (await z(3)).slip_tax_difference]).toEqual(['0.00', '0.00']);
    expect((await h.ok('Owner', 'GET', `/api/pos/reports/z.csv?from=${dateOf(2)}&to=${dateOf(3)}`)).body).toContain('PAYMENT,TAX_DIFFERENCE,1,,,,,70.00');
    // Each day of its own: the first with the rider, the second an earlier order.
    expect(difference(await z(2))).toBeUndefined();
    expect(difference(await z(3))).toBeUndefined();
    const sales = await get('Owner', `/api/pos/reports/sales?from=${dateOf(2)}&to=${dateOf(3)}&by=order_type`);
    expect(sales.total.tax_difference).toBe('70.00');
    const csv = (await h.ok('Owner', 'GET', `/api/pos/reports/sales.csv?from=${dateOf(2)}&to=${dateOf(3)}&by=day`)).body.trim().split('\r\n');
    expect([csv[0]!.split(',').at(-1), csv.at(-1)!.split(',').at(-1)]).toEqual(['tax_difference', '70.00']);
    expect((await report(3)).money).toMatchObject({ tax_collected: '230.00', tax_by_rate: [{ tax_group: 'CASH', tax: '150.00' }, { tax_group: 'DIGITAL', tax: '80.00' }] });
  });

  it('tax included (days 4 and 5): the customer pays the same, the tax difference moves from sales tax to sale; no difference row', async () => {
    const before = await salesTax();
    expect(await overTheClose(4, { tax: tax('INCLUSIVE') })).toMatchObject({ card: '1000.00', taxes: ['130.43', '74.07'] });
    expect(await salesTax()).toBeCloseTo(before + 204.5, 6);
    const both = await z(4, 5);
    expect([both.total.sale, difference(both)]).toEqual(['2000.00', undefined]);
    expect([both.total.tax, both.slip_tax_difference]).toEqual(['260.86', '56.36']);
    expect((await get('Owner', `/api/pos/reports/z?from=${dateOf(4)}&to=${dateOf(5)}&cashier_id=${h.users.Cashier!.id}`)).slip_tax_difference).toBe('0.00');
  });

  it('one rate (days 6 and 7): as before, no second total, no difference', async () => {
    expect(await overTheClose(6, { tax: tax('EXCLUSIVE', '16', '16') })).toMatchObject({ card: '1160.00', taxes: ['160.00', '160.00'] });
    expect((await rows('SELECT digital_due FROM pos_rider_handover ORDER BY due_at DESC LIMIT 2')).map(x => x.digital_due)).toEqual([null, null]);
    const both = await z(6, 7);
    expect([both.total.sale, difference(both)]).toEqual(['2320.00', undefined]);
    expect(both.slip_tax_difference).toBe('0.00');
    // The whole range: one difference, everything meets.
    expect(difference(await z(1, 7))).toMatchObject({ count: 1, amount: '70.00' });
  });
});

describe('two business days on one date', () => {
  it('the dashboard has the row TAX_DIFFERENCE of the Z-report, and its payments add up to the sale', async () => {
    const zToday = () => get('Owner', `/api/pos/reports/z?from=${today}&to=${today}`);
    await startDay();
    await set({ tax: tax('EXCLUSIVE') });
    const before = difference(await zToday())?.amount ?? '0.00';
    const card = await order();
    const { slip } = await handOver([card]);
    await a.closeDay(days[8]!, ['Cashier']);
    await startDay();
    expect((await receive([[of(slip, card), methods.card]], '1080')).statusCode).toBe(201);
    const board = await get('Owner', '/api/dashboard');
    const row = board.sales.payments.find((x: Json) => x.kind === 'TAX_DIFFERENCE');
    expect([row.amount, difference(await zToday())!.amount]).toEqual([addMoney([before, '70.00']), row.amount]);
    expect(addMoney(board.sales.payments.map((x: Json) => x.amount))).toBe((await zToday()).total.sale);
  });
});
