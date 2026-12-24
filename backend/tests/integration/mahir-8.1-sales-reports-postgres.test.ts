import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';
import { addDays, addMoney, CASH_IN_PARTS, CASH_OUT_PARTS, subtractMoney } from '../../src/pos/domain/sales-report.js';

/**
 * Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md 5, AC-1 … AC-6): the Z-report, registers and daily pack
 * against the day report on real PostgreSQL. Three business days: day 1 and 2 closed (riders carried over the close,
 * tax from day 2), day 3 open with an unpaid order.
 */
const h = createHarness('mahir81');
const f = pos3(h);
let m: Menu;
let methods: Methods;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const DATES = [addDays(today, -2), addDays(today, -1), today];
const days: string[] = [];
const receiver = (who: string) => ({ username: h.users[who]!.username, password: 'pos2-integration-password-1' });
const post = (who: string, url: string, body: unknown, status = 201) => h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() });
const cancel = (order: string, body: Json) => post('Manager', `/api/pos/orders/${order}/cancellations`, body);
/** 2 000 and extra cheese on its pizza (150): the add-on is on the part's line. */
const DEAL = () => ({
  kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2150.00',
  parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }],
});
const get = async (url: string, who = 'Manager'): Promise<Json> => (await h.ok(who, 'GET', url)).json();
const z = (from: string, to = from, more = '') => get(`/api/pos/reports/z?from=${from}&to=${to}${more}`);
const registers = (from: string, to = from, more = '') => get(`/api/pos/reports/registers?from=${from}&to=${to}${more}`);
const dayReport = (index: number) => get(`/api/pos/reports/day?day_id=${days[index]}`);
const sum = (rows: Json[], field: string) => addMoney(rows.map(x => x[field] as string));

/** The schema owner, past the guards: moves a closed day to an earlier date (the API opens days only today). */
async function asOwner(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  try {
    await client.query('SET session_replication_role = replica');
    await client.query(sql, params);
  } finally {
    await client.query('SET session_replication_role = origin');
    client.release();
  }
}
async function closeDay(index: number, short: Record<string, number> = {}) {
  const open = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [days[index]])).rows;
  for (const { id } of open) await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
  for (const who of ['Cashier', 'Cashier2', 'Manager']) {
    const shift = await f.currentShift(who);
    if (!shift) continue;
    const expected = shift.figures.expected_cash as string;
    const counted = subtractMoney(expected, `${short[who] ?? 0}.00`);
    await h.ok(who, 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: counted, expected_cash: expected, ...(short[who] ? { note: '=Khulla dene mein ghalti' } : {}) }, 200);
  }
  const first = await h.call('Manager', 'POST', `/api/pos/days/${days[index]}/close`, {});
  if (first.statusCode !== 200) {
    const closed = await h.call('Manager', 'POST', `/api/pos/days/${days[index]}/close`, { riders_out_confirm: first.json().blockers?.riders_out?.confirm });
    if (closed.statusCode !== 200) throw new Error(`close: ${closed.body}`);
  }
  await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[index], DATES[index]]);
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('NoReport', 'MANAGER', { overrides: [['pos.report.view', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m, methods } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  const customer = await f.customer({ credit_limit: '50000' });
  const area = await h.deliveryAreaFixture('150');
  const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
  const gas = (await h.ok('Manager', 'POST', '/api/pos/expense-heads', { name: 'Gas' })).json().id as string;
  const riksha = (await h.ok('Manager', 'POST', '/api/pos/expense-heads', { name: 'Riksha' })).json().id as string;
  const entry = async (who: string, body: Json) => (await post(who, `/api/pos/shifts/${(await f.currentShift(who)).id}/cash-entries`, body)).json();
  const mango = (n = 1) => ITEM(m.mango.size, n, `${300 * n}.00`);
  const delivery = () => f.send('Cashier', { ...f.delivery([mango()], '300.00'), ...area.fields });
  const partOf = async (bill: string, kind: string) => (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1 AND method_kind = $2', [bill, kind])).rows[0].id as string;

  /* ----- day 1 ----- */
  days.push((await get('/api/pos/start', 'Owner')).day.id);
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Cashier2', m.counter2, '2000');
  await f.openShift('Manager', m.counter3, '1000');
  // A deal with an item; a discount and a split payment.
  await f.paid('Cashier', f.takeaway([DEAL(), mango()], '2450.00'), f.payment('2450.00', [f.cash('2450.00')]));
  const discounted = await f.send('Cashier', f.dineIn([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
  await post('Manager', `/api/pos/orders/${discounted.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '240' });
  await f.payLater('Cashier', discounted.id, f.payment('2160.00', [f.cash('1160.00'), f.card('1000.00', 'A1')]));
  // Part cancelled before and after Ready, the rest on credit.
  const part = await f.send('Cashier2', f.takeaway([ITEM(m.pizza.medium, 3, '3600.00'), mango()], '3900.00', m.counter2));
  const pizza = part.lines.find((l: Json) => l.menu_item_size_id === m.pizza.medium);
  await cancel(part.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Customer changed', expected_amount: '1200' });
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${part.tickets.find((t: Json) => t.department_id === m.pizzaDept).id}/ready`, { line_ids: [pizza.id] }, 200);
  await cancel(part.id, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Took too long', expected_amount: '1200' });
  await f.payLater('Cashier2', part.id, f.payment('1500.00', [f.credit('1500.00', customer.id)]));
  // A whole order cancelled before payment.
  const gone = await f.send('Cashier', f.takeaway([mango(2)], '600.00'));
  await cancel(gone.id, { scope: 'ORDER', reason: 'Customer left', expected_amount: '600' });
  // Riders: A received today, B received on day 2, C written off, D cancelled on day 2, E still out.
  const [a, b, c, d, e] = [await delivery(), await delivery(), await delivery(), await delivery(), await delivery()];
  const slip = (await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [a, b, c, d, e].map(x => x.id), change_amount: '500', confirm_not_ready: true })).json().slip;
  const handover = (order: Json) => slip.handovers.find((x: Json) => x.order_id === order.id || x.order?.id === order.id || x.order_number === order.order_number).id as string;
  await post('Cashier2', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover(a) }], change_slip_ids: [slip.id], expected_total: '950.00' });
  await post('Manager', `/api/pos/riders/${rider}/writeoffs`, { handover_ids: [handover(c)], change_slip_ids: [], reason: 'Never came back', expected_total: '450', before_due_confirmed: true });
  await post('Cashier', `/api/pos/riders/${rider}/debt-payments`, { amount: '200', expected_debt: '450' });
  // The drawer: an expense, a corrected expense, a handover, other in and out, credit recovered.
  await entry('Cashier', { kind: 'CASH_OUT', amount: '500', reason: 'Cylinder', expense_head_id: gas });
  const wrong = await entry('Cashier', { kind: 'CASH_OUT', amount: '80', reason: 'Riksha', expense_head_id: riksha });
  await post('Cashier', `/api/pos/shifts/${wrong.id}/cash-entries`, { kind: 'CASH_IN', amount: '80', reason: 'Ghalat likha', corrects_entry_id: wrong.entries[0].id });
  await entry('Cashier', { kind: 'CASH_OUT', amount: '1000', receiver: receiver('Manager') });
  await entry('Cashier', { kind: 'CASH_IN', amount: '100', reason: 'Khulla' });
  await entry('Cashier', { kind: 'CASH_OUT', amount: '50', reason: 'Chai' });
  await post('Cashier2', `/api/pos/customers/${customer.id}/collections`, { method_id: methods.cash, amount: '300', tendered: '300' });
  // A refund that also takes an item back: a refund, never a cancellation of the sale.
  const back = await f.paid('Manager', f.takeaway([mango(2)], '600.00', m.counter3), f.payment('600.00', [f.cash('600.00')]));
  await post('Manager', `/api/pos/bills/${back.bill.id}/refunds`, { parts: [{ payment_id: await partOf(back.bill.id, 'CASH'), amount: '300' }], reason: 'Not sweet',
    expected_refundable: '600', cancel: { scope: 'LINES', lines: [{ line_id: back.order.lines[0].id, quantity: 1 }] } });
  await closeDay(0, { Cashier2: 50 });

  /* ----- day 2: tax, yesterday's riders ----- */
  days.push((await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json().id);
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Manager', m.counter3, '0');
  await post('Cashier', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover(b) }], change_slip_ids: [], expected_total: '450.00' });
  await cancel(d.id, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '300', food_came_back: true });
  // A deal with an add-on cancelled out of an order, the rest paid.
  const dealGone = await f.send('Cashier', f.takeaway([DEAL(), mango()], '2450.00'));
  await cancel(dealGone.id, { scope: 'LINES', lines: [{ line_id: dealGone.lines.find((l: Json) => l.kind === 'DEAL').id, quantity: 1 }], reason: 'Wrong item', expected_amount: '2150' });
  await f.payLater('Cashier', dealGone.id, f.payment('300.00', [f.cash('300.00')]));
  // Past the guard: the API refuses a tax change while riders are out with unpaid orders.
  await asOwner(`UPDATE pos_setting SET tax_mode = 'EXCLUSIVE', tax_rate = 16, tax_label = 'GST' WHERE branch_id = 'branch-main'`, []);
  await f.paid('Cashier', f.takeaway([ITEM(m.pepsi.size, 1, '100.00')], '100.00'), f.payment('116.00', [f.cash('116.00')]));
  const card = await f.paid('Manager', f.takeaway([mango()], '300.00', m.counter3), f.payment('348.00', [f.card('348.00', 'B2')]));
  await post('Manager', `/api/pos/bills/${card.bill.id}/refunds`, { parts: [{ payment_id: await partOf(card.bill.id, 'CARD'), amount: '48' }], reason: 'Late', expected_refundable: '348' });
  await closeDay(1);

  /* ----- day 3, open ----- */
  days.push((await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json().id);
  await f.openShift('Cashier', m.counter, '1000');
  await f.paid('Cashier', f.takeaway([ITEM(m.pepsi.size, 2, '200.00')], '200.00'), f.payment('232.00', [f.cash('232.00')]));
  await f.send('Cashier', f.takeaway([mango()], '300.00'));
}, 180_000);
afterAll(async () => { await h.tearDown(); });

const cashNames: Record<string, string> = { cash_sales: 'cash_sales', collections: 'cash_collections', refunds: 'cash_refunds', opening: 'opening_float', expected: 'expected_cash',
  handover: 'cash_out_handover', other_out: 'cash_out_other', rider_change_out: 'rider_change_out', rider_change_back: 'rider_change_back', rider_debt: 'rider_debt_received' };

describe('AC-1: a range is the sum of its day reports, to the paisa', () => {
  it.each([[0, 0], [1, 1], [2, 2], [0, 1], [0, 2]])('days %i to %i', async (from, to) => {
    const reports = [];
    for (let i = from; i <= to; i += 1) reports.push(await dayReport(i));
    const report = await z(DATES[from]!, DATES[to]!);
    const total = reports.map(x => x.sales.total);
    expect(report.days.map((x: Json) => x.id)).toEqual(days.slice(from, to + 1));
    expect(report.total).toMatchObject({ orders: total.reduce((n, x) => n + x.orders, 0), items_sent: sum(total, 'gross_items'), cancelled: sum(total, 'cancelled'),
      discounts: sum(total, 'discounts'), delivery_charges: sum(total, 'delivery_charges'), tax: sum(total, 'tax'), sale: sum(total, 'sales_total') });
    for (const row of report.by_order_type) {
      const rows = reports.flatMap(x => x.sales.by_order_type).filter((x: Json) => x.order_type === row.order_type);
      expect([row.order_type, row.orders, row.sale]).toEqual([row.order_type, rows.reduce((n: number, x: Json) => n + x.orders, 0), sum(rows, 'sales_total')]);
    }
    expect(report.refunds).toBe(addMoney(reports.map(x => x.sales.refunds_today)));
    const byMethod = reports.flatMap(x => x.money.by_method);
    for (const row of report.payments.filter((x: Json) => x.kind === 'METHOD')) {
      expect([row.name, row.amount]).toEqual([row.name, sum(byMethod.filter((x: Json) => x.method_name === row.name), 'received')]);
    }
    expect(sum(report.payments.filter((x: Json) => x.kind === 'METHOD'), 'amount')).toBe(sum(byMethod, 'received'));
    const shifts = reports.flatMap(x => x.money.shifts);
    expect(report.shift_count).toBe(shifts.length);
    for (const [ours, theirs] of Object.entries(cashNames)) expect([ours, report.cash[ours]]).toEqual([ours, sum(shifts, theirs)]);
    expect(report.cash.expenses).toBe(sum(reports.flatMap(x => x.money.expenses_by_head), 'net'));
    expect(sum(report.cash.expenses_by_head, 'net')).toBe(report.cash.expenses);
    expect(report.cash.expected).toBe(addMoney(reports.map(x => x.money.cash_total.expected)));
  });
});

describe('AC-2: the tables add up', () => {
  it.each([[0, 0], [1, 1], [2, 2], [0, 1], [1, 2], [0, 2]])('days %i to %i', async (from, to) => {
    const r = await z(DATES[from]!, DATES[to]!);
    expect(sum(r.payments, 'amount')).toBe(r.total.sale); // D-4
    expect(r.cancelled.total.total).toBe(r.total.cancelled); // D-5
    expect(addMoney([r.cancelled.total.made, r.cancelled.total.not_made])).toBe(r.total.cancelled);
    expect(sum(r.departments, 'amount')).toBe(r.total.items); // D-6
    expect(r.departments_total.amount).toBe(r.total.items);
    // Items − discount + delivery + tax = sale + what is not paid yet (tax on top here).
    expect(subtractMoney(addMoney([r.total.items, r.total.delivery_charges, r.total.tax]), r.total.discounts)).toBe(addMoney([r.total.sale, r.not_paid?.amount ?? '0.00']));
    expect(subtractMoney(addMoney(CASH_IN_PARTS.map(k => r.cash[k])), addMoney(CASH_OUT_PARTS.map(k => r.cash[k])))).toBe(r.cash.expected);
    expect(sum(r.by_order_type, 'sale')).toBe(r.total.sale);
  });

  it('day 1: every figure by hand', async () => {
    const r = await z(DATES[0]!);
    // 2 450 + 2 160 + 1 500 + 600 paid at the counter + 5 deliveries of 450.
    expect(r.total).toMatchObject({ orders: 9, items_sent: '11450.00', cancelled: '3000.00', items: '8450.00', discounts: '240.00', delivery_charges: '750.00', tax: '0.00',
      sale: '8960.00', average: '995.56' });
    expect(r.payments).toEqual([
      expect.objectContaining({ kind: 'METHOD', method_kind: 'CASH', count: 4, amount: '4660.00' }), expect.objectContaining({ method_kind: 'CARD', count: 1, amount: '1000.00' }),
      expect.objectContaining({ method_kind: 'CREDIT', count: 1, amount: '1500.00' }), expect.objectContaining({ kind: 'WITH_RIDER', count: 3, amount: '1350.00' }),
      expect.objectContaining({ kind: 'WRITTEN_OFF', count: 1, amount: '450.00' })]);
    expect(r.cancelled).toEqual({ whole: { orders: 1, made: '0.00', not_made: '600.00', total: '600.00' }, part: { orders: 1, made: '1200.00', not_made: '1200.00', total: '2400.00' },
      total: { orders: 2, made: '1200.00', not_made: '1800.00', total: '3000.00' } });
    expect(r.departments.map((x: Json) => [x.department_id, x.quantity, x.amount])).toEqual([
      [m.pizzaDept, 3, '3600.00'], [m.juiceDept, 9, '2700.00'], [null, 1, '2150.00']]);
    expect(r).toMatchObject({ refunds: '300.00', not_paid: null, chosen: false, shift_count: 3 });
    expect(r.cash).toMatchObject({ opening: '8000.00', cash_sales: '4660.00', collections: '300.00', refunds: '300.00', expenses: '500.00', handover: '1000.00', other_in: '100.00',
      other_out: '50.00', rider_change_out: '500.00', rider_change_back: '500.00', rider_debt: '200.00', expected: '11410.00', counted: '11360.00', difference: '-50.00', open_shifts: 0 });
    expect(r.cash.expenses_by_head.map((x: Json) => [x.head_name, x.net])).toEqual([['Gas', '500.00']]);
  });

  it('a rider paying on a later day: day 2 alone takes yesterday\'s order off; over both days he no longer owes it', async () => {
    const second = await z(DATES[1]!);
    expect(second.payments.find((x: Json) => x.kind === 'EARLIER_ORDERS')).toEqual({ kind: 'EARLIER_ORDERS', name: null, method_kind: null, count: 1, amount: '-450.00' });
    expect(second.total.sale).toBe('764.00');
    // The cancelled deal takes its add-on with it: nothing of it is left in the deals.
    expect(second.cancelled.part).toMatchObject({ orders: 1, total: '2150.00' });
    expect(second.departments.some((x: Json) => x.department_id === null)).toBe(false);
    const both = await z(DATES[0]!, DATES[1]!);
    const by = (kind: string) => both.payments.find((x: Json) => x.kind === kind);
    expect([by('WITH_RIDER').amount, by('WRITTEN_OFF').amount, by('CANCELLED_LATER').amount, by('EARLIER_ORDERS')]).toEqual(['450.00', '450.00', '450.00', undefined]);
  });

  it('the open day: the unpaid order apart, counted cash waits', async () => {
    const r = await z(today);
    expect(r).toMatchObject({ not_paid: { orders: 1, amount: '300.00' }, total: { orders: 1, sale: '232.00', items: '500.00' } });
    expect(r.days[0].status).toBe('OPEN');
    expect(r.cash).toMatchObject({ counted: null, difference: null, closed_difference: null, open_shifts: 1 });
    expect((await z(DATES[0]!, today)).cash).toMatchObject({ counted: null, difference: null, closed_difference: '-50.00', open_shifts: 1 });
  });

  it('an item moved to another department later changes nothing (D-6)', async () => {
    const before = (await z(DATES[0]!)).departments;
    await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${m.mango.id}`, { department_id: m.drinksDept });
    expect((await z(DATES[0]!)).departments).toEqual(before);
  });
});

describe('AC-3: shifts and cashiers chosen', () => {
  it('the three shifts one by one = all shifts, less what belongs to no shift', async () => {
    const all = await z(DATES[0]!);
    const each: Json[] = [];
    for (const x of all.shift_options) each.push(await z(DATES[0]!, DATES[0]!, `&shift_id=${x.shift_id}`));
    expect(each).toHaveLength(3);
    const outside = all.payments.filter((x: Json) => x.kind !== 'METHOD');
    expect(addMoney([...each.map(x => x.total.sale), sum(outside, 'amount')])).toBe(all.total.sale);
    expect(each.reduce((n, x) => n + x.total.orders, 0) + outside.reduce((n: number, x: Json) => n + x.count, 0)).toBe(all.total.orders);
    expect(addMoney([...each.map(x => x.cancelled.total.total), all.cancelled.whole.total])).toBe(all.cancelled.total.total);
    expect(addMoney(each.map(x => x.total.discounts))).toBe(all.total.discounts);
    expect(addMoney(each.map(x => x.refunds))).toBe(all.refunds);
    for (const part of [...CASH_IN_PARTS, ...CASH_OUT_PARTS, 'expected', 'counted', 'difference']) expect([part, addMoney(each.map(x => x.cash[part]))]).toEqual([part, all.cash[part]]);
    for (const x of each) {
      expect(sum(x.payments, 'amount')).toBe(x.total.sale);
      expect(x.departments_total.amount).toBe(x.total.items);
      expect(x.cancelled.total.total).toBe(x.total.cancelled);
      expect(x).toMatchObject({ chosen: true, shift_count: 1, not_paid: null });
      expect(x.shift_options).toHaveLength(3);
    }
  });

  it('a cashier: his shifts of every day; with another\'s shift nothing', async () => {
    const mine = await z(DATES[0]!, today, `&cashier_id=${h.users.Cashier!.id}`);
    expect(mine.shift_count).toBe(3);
    // 4 610 on day 1; 300, 116 and yesterday's 450 on day 2; 232 on day 3.
    expect(mine.total.sale).toBe('5708.00');
    const other = mine.shift_options.find((x: Json) => x.cashier_id === h.users.Cashier2!.id).shift_id;
    expect(await z(DATES[0]!, today, `&cashier_id=${h.users.Cashier!.id}&shift_id=${other}`)).toMatchObject({ shift_count: 0, total: { orders: 0, sale: '0.00', average: null } });
  });
});

describe('AC-4: registers', () => {
  it('every row adds up, totals equal the rows, the sale is what the shifts were paid', async () => {
    const r = await registers(DATES[0]!, today);
    expect(r.rows).toHaveLength(6);
    for (const x of r.rows) {
      expect(subtractMoney(addMoney(CASH_IN_PARTS.map(k => x[k])), addMoney(CASH_OUT_PARTS.map(k => x[k])))).toBe(x.expected);
      expect(addMoney([x.sale_cash, x.sale_card, x.sale_credit])).toBe(x.sale);
      expect(x.sale_cash).toBe(x.cash_sales);
      if (x.counted !== null) expect(subtractMoney(x.counted, x.expected)).toBe(x.difference);
      const alone = await z(DATES[0]!, today, `&shift_id=${x.shift_id}`);
      expect([alone.total.sale, alone.cash.expected]).toEqual([x.sale, x.expected]);
    }
    for (const field of ['sale_cash', 'sale_card', 'sale_credit', 'sale', 'expected', ...CASH_IN_PARTS, ...CASH_OUT_PARTS]) expect([field, r.totals[field]]).toEqual([field, sum(r.rows, field)]);
    expect(r.totals.difference).toBe('-50.00');
    expect(r.totals.counted).toBe(sum(r.rows.filter((x: Json) => x.counted !== null), 'counted'));
    expect(r.with_rider).toEqual({ orders: 1, amount: '450.00' });
    expect((await registers(DATES[0]!)).with_rider).toEqual({ orders: 3, amount: '1350.00' });
  });

  it('the filters; the difference with its reason and the review of now; the CSV guards the reason', async () => {
    const short = await registers(DATES[0]!, today, '&only_difference=true');
    expect(short.rows).toHaveLength(1);
    expect(short.rows[0]).toMatchObject({ cashier_name: 'Cashier2 Person', difference: '-50.00', close_note: '=Khulla dene mein ghalti', reviewed_by_name: null, closed_by_name: 'Cashier2 Person' });
    expect(short.totals.sale).toBe(short.rows[0].sale);
    expect((await registers(DATES[0]!, today, '&status=OPEN')).rows.map((x: Json) => x.business_date)).toEqual([today]);
    expect((await registers(DATES[0]!, today, `&counter_id=${m.counter3}`)).rows).toHaveLength(2);
    expect((await registers(DATES[0]!, today, `&cashier_id=${h.users.Cashier!.id}&status=CLOSED`)).rows).toHaveLength(2);
    await h.ok('Manager', 'POST', `/api/pos/shifts/${short.rows[0].shift_id}/review`, { note: 'Dekh liya' }, 200);
    expect((await registers(DATES[0]!, today, '&only_difference=true')).rows[0]).toMatchObject({ reviewed_by_name: 'Manager Person', review_note: 'Dekh liya' });
    const csv = await h.ok('Manager', 'GET', `/api/pos/reports/registers.csv?from=${DATES[0]}&to=${today}`);
    expect(csv.headers['content-disposition']).toBe(`attachment; filename="registers-${DATES[0]}-${today}.csv"`);
    expect(csv.body).toContain(",'=Khulla dene mein ghalti,");
    expect(csv.body.trimEnd().split('\r\n')).toHaveLength(8);
  });
});

describe('AC-5: daily pack', () => {
  it('compares business days; a missing day is null; the month so far is the sum of its days', async () => {
    const pack = await get(`/api/pos/reports/pack?date=${DATES[1]}`);
    const report = await dayReport(1);
    expect(pack).toMatchObject({ date: DATES[1], status: 'CLOSED', week: null, last_year: null, week_date: addDays(DATES[1]!, -7) });
    expect(pack.day).toMatchObject({ sale: report.sales.total.sales_total, orders: report.sales.total.orders, by_type: { TAKEAWAY: 3, DELIVERY: 0 } });
    expect(pack.changes.every((x: Json) => x.week === null)).toBe(true);
    const inMonth = [0, 1].filter(i => DATES[i]!.slice(0, 7) === DATES[1]!.slice(0, 7));
    const sales = [];
    for (const i of inMonth) sales.push((await dayReport(i)).sales.total);
    expect(pack.month_to_date).toMatchObject({ days: inMonth.length, sale: sum(sales, 'sales_total'), orders: sales.reduce((n, x) => n + x.orders, 0) });
  });

  it('with a day a week before: the change; without a date the open day; a date without a business day', async () => {
    await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[0], addDays(today, -7)]);
    try {
      const pack = await get('/api/pos/reports/pack');
      expect(pack).toMatchObject({ date: today, status: 'OPEN', day: { sale: '232.00', orders: 1 }, week: { sale: '8960.00', orders: 9 } });
      expect(pack.changes.find((x: Json) => x.key === 'sale').week).toBe('-97.4');
      expect(pack.changes.find((x: Json) => x.key === 'CAR_SERVICE').week).toBe('0.0');
      expect(pack.changes.find((x: Json) => x.key === 'DINE_IN').week).toBe('-100.0');
    } finally {
      await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[0], DATES[0]]);
    }
    expect(await get('/api/pos/reports/pack?date=2026-03-31')).toMatchObject({ day: null, week: null, month: null, month_date: null, status: null });
    expect((await h.ok('Manager', 'GET', '/api/pos/reports/pack.csv')).headers['content-disposition']).toBe(`attachment; filename="day-pack-${today}.csv"`);
  });
});

describe('AC-6: permission and branch', () => {
  const urls = ['z', 'registers', 'pack'].flatMap(name => [`/api/pos/reports/${name}`, `/api/pos/reports/${name}.csv`])
    .map(url => (url.includes('pack') ? url : `${url}?from=${DATES[0]}&to=${today}`));
  it('403 without pos.report.view; 401 without a login; no other method', async () => {
    for (const url of urls) {
      for (const who of ['Cashier', 'NoReport']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 403]);
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect((await h.call('Owner', 'POST', url, {})).statusCode).toBe(404);
    }
  });

  it('another branch sees nothing of this one, and its ids are not found', async () => {
    const range = `from=${DATES[0]}&to=${today}`;
    const shift = (await registers(DATES[0]!)).rows[0];
    expect(await get(`/api/pos/reports/z?${range}`, 'Other')).toMatchObject({ days: [], shift_options: [], total: { orders: 0, sale: '0.00' }, payments: [], departments: [], refunds: '0.00' });
    expect(await get(`/api/pos/reports/registers?${range}`, 'Other')).toMatchObject({ days: [], rows: [], shift_options: [], totals: { sale: '0.00' } });
    expect((await h.call('Other', 'GET', '/api/pos/reports/pack')).statusCode).toBe(404);
    expect(await get(`/api/pos/reports/pack?date=${today}`, 'Other')).toMatchObject({ day: null, month_to_date: { days: 0, sale: '0.00' } });
    const refused = async (url: string) => { const x = await h.call('Other', 'GET', url); return [x.statusCode, x.json().error]; };
    expect(await refused(`/api/pos/reports/z?${range}&shift_id=${shift.shift_id}`)).toEqual([404, 'POS_SHIFT_NOT_FOUND']);
    expect(await refused(`/api/pos/reports/z?${range}&cashier_id=${shift.cashier_id}`)).toEqual([404, 'USER_NOT_FOUND']);
    expect(await refused(`/api/pos/reports/registers?${range}&cashier_id=${shift.cashier_id}`)).toEqual([404, 'USER_NOT_FOUND']);
    expect(await refused(`/api/pos/reports/registers?${range}&counter_id=${shift.counter_id}`)).toEqual([404, 'POS_COUNTER_NOT_FOUND']);
  });

  it('400: 32 days, a bad id, an unknown parameter', async () => {
    for (const query of ['from=2026-12-01&to=2027-01-01', `from=${today}&to=${today}&shift_id=1`, `from=${today}&to=${today}&branch_id=branch-two`, `from=${today}`]) {
      expect([query, (await h.call('Manager', 'GET', `/api/pos/reports/z?${query}`)).statusCode]).toEqual([query, 400]);
    }
  });
});
