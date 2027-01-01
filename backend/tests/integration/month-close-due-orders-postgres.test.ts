import { afterAll, beforeAll, expect, it } from 'vitest';
import { money, paisa } from '../../src/platform/text/money.js';
import { accountsDays } from './helpers/accounts-days.js';
import { uniq } from './helpers/pos2-harness.js';
import { ITEM, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Due orders at the month close and in Checks (docs/engineering/month-close-due-orders-contract.md 2, 3, 4, 6: T-1 to T-9) on
 * real PostgreSQL through HTTP as the runtime role. The books start with last month; its days are made through the API and
 * moved to their date. Every order is 300 and 10 % tax (5 % digital): 330 in Due.
 */
const s = salesDays('mcdue');
const { h, f, days } = s;
const a = accountsDays(h, f, index => days[index]!);
const { API, addDays, rows } = a;
const thisMonth = `${s.today.slice(0, 8)}01`;
const lastDay = addDays(thisMonth, -1);
const start = `${lastDay.slice(0, 8)}01`;
const [d1, d2] = [addDays(start, 4), addDays(start, 5)];
const B = 'branch-main';
let m: Menu;
let area: Record<string, string>;
let rider: string;
const o: Record<string, Json> = {};

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const takeaway = (name: string) => f.send('Cashier', f.takeaway(mango(), '300.00', m.counter, { customer_name: name }));
const delivery = () => f.send('Cashier', { ...f.delivery(mango(), '300.00'), ...area });
const due = async (order: Json, body: Json = {}) => h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/due`, body, 200);
const inDue = async (name: string): Promise<Json> => { const order = await takeaway(name); await due(order); return order; };
async function pay(order: Json, part: Json, total = '330.00'): Promise<void> {
  const answer = await f.payLater('Cashier', order.id, f.payment(total, [part]));
  if (answer.statusCode !== 201) throw new Error(`pay: ${answer.statusCode} ${answer.body}`);
}
const cancelWhole = (order: Json) => s.post('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Never pays', expected_amount: '300', food_came_back: false });
const handOver = (orders: Json[]) => s.post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: orders.map(x => x.id), confirm_not_ready: true });
const startDay = async () => { days.push((await s.post('Owner', '/api/pos/days/start', {})).json().id); await f.openShift('Cashier', m.counter, '0'); };
const closeOn = async (date: string) => { await a.closeDay(days.at(-1)!, ['Cashier']); await a.moveDay(days.at(-1)!, date); };
const monthId = async (date: string, branch = B) => (await rows('SELECT id FROM acc_month WHERE branch_id = $1 AND start_date = $2::date', [branch, date]))[0]!.id as string;
const preview = async (date: string, who = 'Closer') => a.get(who, `${API}/months/${await monthId(date)}/close-preview`);
/** The Due screen's own orders, tab Orders. */
const screen = async () => ((await s.get('/api/pos/due-orders?group=customer', 'Owner')).rows as Json[]).flatMap(row => row.unpaid_orders as Json[]).filter(x => x.in_due_since !== null);
const sumOf = (list: Json[]) => money(list.reduce((sum, x) => sum + paisa(x.due), 0n));
const ids = (answer: Json) => (answer.due_orders.rows as Json[]).map(x => x.order_id);
const same = (amount: string) => ({ ledger: amount, source: amount, difference: '0.00' });
/** [date, due_orders] of each business day of the month; every other comparison must hold too. */
async function dueOf(date: string, all: Json = { differences: 0 }): Promise<[string, Json | null][]> {
  const checks = await a.checks(date);
  expect(checks).toMatchObject(all);
  return (checks.days as Json[]).map(day => [day.business_date, day.due_orders]);
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Closer', 'MANAGER', { overrides: [['accounts.period.lock', 'GRANT']] });
  await h.addUser('NoCustomers', 'MANAGER', { overrides: [['accounts.period.lock', 'GRANT'], ['customer.view', 'DENY']] });
  await h.addUser('NoOrders', 'MANAGER', { overrides: [['accounts.period.lock', 'GRANT'], ['pos.order.view', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m } = await f.setUpMenu());
  await h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '10', digital_rate: '5', label: 'GST' }, receipt_header: null, receipt_footer: null });
  area = (await h.deliveryAreaFixture('0')).fields;
  rider = (await s.post('Manager', '/api/pos/riders', { name: uniq('Rider'), phone: '0300 1112223' })).json().id;
  days.push((await s.get('/api/pos/start', 'Owner')).day.id);
  [o.x, o.y] = [await inDue('Customer X'), await inDue('Customer Y')];
  await a.closeDay(days[0]!, []);
  await a.moveDay(days[0]!, addDays(start, -1));
}, 180_000);
afterAll(async () => { await h.tearDown(); });

it('T-9: before the books begin the list is filled and there are no figures; a branch without Due orders has an empty one', async () => {
  for (const url of [`/months/${m.counter}/close-preview`, `/checks?month=${start.slice(0, 7)}`]) expect(await a.tried('Owner', 'GET', url)).toMatchObject({ status: 409, error: 'NOT_SET_UP' });
  for (const who of ['Owner', 'Other']) await s.post(who, `${API}/setup`, { start_date: start });
  const answer = await preview(start);
  expect(answer).toMatchObject({ figures: null, due_orders: { count: 2, total: '660.00' } });
  expect(ids(answer)).toEqual([o.x!.id, o.y!.id]);
  expect((await a.get('Other', `${API}/months/${await monthId(start, 'branch-two')}/close-preview`)).due_orders).toEqual({ count: 0, total: '0.00', rows: [] });
  // In July the payments of "next month" fall in the next financial year.
  if (thisMonth.slice(5, 7) === '07') await s.post('Owner', `${API}/years`, { start_date: thisMonth });
  await a.saveOpening({ 1110: '1000' });
});

it('T-4: account and source are equal on every date, through every way into and out of Due orders', async () => {
  await startDay();
  await pay(o.x!, f.card('315.00', 'A1'), '315.00');
  await cancelWhole(o.y!);
  for (const name of ['cash', 'card', 'credit', 'cancelled', 'between', 'open']) o[name] = await inDue(`Customer ${name}`);
  // Without a name of its own: what was typed at the Due button.
  o.typed = await f.send('Cashier', f.takeaway(mango(), '300.00', m.counter));
  await due(o.typed!, { customer_name: 'Customer T', customer_phone: '0300 0000001' });
  o.saved = await delivery();
  await due(o.saved!);
  // Taken out and put in again: two rows of history, one order in the list.
  await h.ok('Cashier', 'POST', `/api/pos/orders/${o.saved!.id}/due/remove`, {}, 200);
  await due(o.saved!);
  o.taken = await inDue('Customer O');
  await h.ok('Cashier', 'POST', `/api/pos/orders/${o.taken!.id}/due/remove`, {}, 200);
  await pay(o.taken!, f.cash('330.00'));
  [o.riderDue, o.riderLater, o.riderOut, o.paidOut] = [await delivery(), await delivery(), await delivery(), await delivery()];
  await handOver([o.riderDue!, o.riderLater!, o.riderOut!]);
  await due(o.riderDue!);
  await due(o.paidOut!);
  await pay(o.paidOut!, f.cash('330.00'));
  await handOver([o.paidOut!]);
  const customer = await f.customer({ credit_limit: '50000' });
  o.onCredit = await takeaway('Customer K');
  await pay(o.onCredit!, f.credit('330.00', customer.id));
  await closeOn(d1);
  // Closed and not written yet: nothing is compared.
  expect(await dueOf(d1)).toEqual([[d1, null]]);
  await cancelWhole(o.between!); // no day is open
  await a.run();
  // cash, card, credit, cancelled, between, open, typed, saved, riderDue
  expect(await dueOf(d1)).toEqual([[d1, same('2970.00')]]);

  await startDay();
  await pay(o.cash!, f.cash('330.00'));
  await pay(o.card!, f.card('315.00', 'A2'), '315.00');
  await pay(o.credit!, f.credit('330.00', customer.id));
  await cancelWhole(o.cancelled!);
  await due(o.riderLater!);
  await closeOn(d2);
  await a.run();
  // open, typed, saved, riderDue, riderLater
  expect(await dueOf(d1)).toEqual([[d1, same('2970.00')], [d2, same('1650.00')]]);

  // A second business day of the same date: the balance stands on the last one.
  await startDay();
  await pay(o.riderDue!, f.cash('330.00'));
  o.second = await inDue('Customer S');
  await closeOn(d2);
  await startDay();
  o.last = await inDue('Customer L');
  await closeOn(lastDay);
  await a.run();
  expect(await dueOf(d1)).toEqual([[d1, same('2970.00')], [d2, null], [d2, same('1650.00')], [lastDay, same('1980.00')]]);
}, 120_000);

it('T-1, T-2: the month and what is older, by day and number, with the names and amounts of the Due screen; nothing else unpaid', async () => {
  await startDay(); // today: the next month
  o.next = await inDue('Customer N');
  o.plain = await takeaway('Customer P');
  const answer = await preview(start);
  const expected = [[o.open, d1], [o.typed, d1], [o.saved, d1], [o.riderLater, d1], [o.second, d2], [o.last, lastDay]] as [Json, string][];
  expect(answer).toMatchObject({ status: 'OPEN', blocked_by: [], can_lock: true, due_orders: { count: 6, total: '1980.00' } });
  const shown = new Map((await screen()).map(x => [x.order_id ?? x.id, x]));
  expect(answer.due_orders.rows).toEqual(expected.map(([order, date]) => {
    const { customer_name, customer_phone, due_by_name, due: amount } = shown.get(order.id)!;
    return { order_id: order.id, order_number: order.order_number, business_date: date, customer_name, customer_phone, due_by_name, due: amount };
  }));
  expect(answer.due_orders.rows.slice(0, 3)).toMatchObject([{ customer_name: 'Customer open', customer_phone: null, due_by_name: 'Cashier Person', due: '330.00' },
    { customer_name: 'Customer T', customer_phone: '0300 0000001' }, { customer_phone: '0300 7654321' }]);
  // The running month is blocked and has the list as well, with the order of the day still open.
  const running = await preview(thisMonth);
  expect(running.blocked_by).toContain('MONTH_NOT_OVER');
  expect(running.due_orders).toMatchObject({ count: 7, total: '2310.00' });
  expect(ids(running)).toEqual([...expected.map(([order]) => order.id), o.next!.id]);
});

it('T-6: name and phone only with customer.view and pos.order.view together; the rest is the same', async () => {
  const { due_orders: full } = await preview(start);
  expect((full.rows as Json[]).every(x => x.customer_name !== null)).toBe(true);
  for (const who of ['NoCustomers', 'NoOrders']) {
    expect((await preview(start, who)).due_orders).toEqual({ ...full, rows: full.rows.map((x: Json) => ({ ...x, customer_name: null, customer_phone: null })) });
  }
});

it('T-7: another branch sees only its own, and no month of this one', async () => {
  const mine = [await preview(start), (await a.checks(start)).days];
  await a.asOwner(async q => {
    const clone = (table: string, id: string, change: string) =>
      q(`INSERT INTO ${table} SELECT (jsonb_populate_record(t, to_jsonb(t) || jsonb_build_object('branch_id', 'branch-two') || ${change})).* FROM ${table} t WHERE t.${id} = $1`, [table === 'pos_business_day' ? days[1] : o.open!.id]);
    await q('CREATE TEMP TABLE twin ON COMMIT DROP AS SELECT gen_random_uuid() AS day, gen_random_uuid() AS "order"');
    await clone('pos_business_day', 'id', `jsonb_build_object('id', (SELECT day FROM twin))`);
    await clone('pos_order', 'id', `jsonb_build_object('id', (SELECT "order" FROM twin), 'business_day_id', (SELECT day FROM twin), 'customer_name', 'Customer Two')`);
    await clone('pos_order_due', 'order_id', `jsonb_build_object('id', gen_random_uuid(), 'order_id', (SELECT "order" FROM twin), 'customer_name', 'Customer Two')`);
  });
  const again = await preview(start);
  expect([again, (await a.checks(start)).days]).toEqual(mine);
  const other = (await a.get('Other', `${API}/months/${await monthId(start, 'branch-two')}/close-preview`)).due_orders;
  expect(other).toMatchObject({ count: 1, rows: [{ customer_name: 'Customer Two', business_date: d1 }] });
  expect(await a.tried('Other', 'GET', `/months/${await monthId(start)}/close-preview`)).toMatchObject({ status: 404, error: 'MONTH_NOT_FOUND' });
});

it('T-3: the month closes over its Due orders without the Owner; a payment of the next month is in that month only', async () => {
  const id = await monthId(start);
  const before = ids(await preview(start));
  const locked = (await s.post('Closer', `${API}/months/${id}/lock`, {}, 200)).json();
  const closed = locked.months.find((x: Json) => x.id === id);
  expect(closed.status).toBe('LOCKED');
  // T-9: a locked month still answers.
  const after = await preview(start);
  expect(after).toMatchObject({ status: 'LOCKED', blocked_by: ['MONTH_LOCKED'], can_lock: false, due_orders: { count: 6, total: '1980.00' } });
  expect(ids(after)).toEqual(before);
  const linesOf = () => rows(`SELECT l.* FROM acc_entry_line l JOIN acc_entry e ON e.id = l.entry_id WHERE e.branch_id = $1 AND e.entry_date <= $2::date ORDER BY l.id`, [B, lastDay]);
  const lines = await linesOf();
  expect(lines.length).toBeGreaterThan(0);

  await pay(o.open!, f.cash('330.00'));
  await pay(o.plain!, f.cash('330.00'));
  await a.closeDay(days.at(-1)!, ['Cashier']);
  await a.run();
  expect((await a.perAccount(days.length - 1))['1240']).toEqual([330, 330]);
  expect(await linesOf()).toEqual(lines);
  expect((await a.get('Owner', `${API}/years`)).years.flatMap((x: Json) => x.months).find((x: Json) => x.id === id).close).toEqual(closed.close);
  expect(await dueOf(start)).toEqual([[d1, same('2970.00')], [d2, null], [d2, same('1650.00')], [lastDay, same('1980.00')]]);
  // T-4, at the end: account = the function = the preview = the Due screen.
  expect(await dueOf(thisMonth)).toEqual([[s.today, same('1980.00')]]);
  const { due_orders: now } = await preview(thisMonth);
  const listed = await screen();
  expect([now.total, sumOf(listed)]).toEqual(['1980.00', '1980.00']);
  expect(ids({ due_orders: now }).sort()).toEqual(listed.map(x => x.order_id ?? x.id).sort());
  expect(ids(await preview(start))).toEqual(before.filter((x: string) => x !== o.open!.id));
}, 60_000);

it('T-5: a Due line lost from the ledger is red on its day and every later one, also in the next month', async () => {
  const lost = (await a.entryLines(2)).find(x => x.code === '1240' && x.debit > 0)!;
  expect(lost.debit).toBe(330);
  await a.asOwner(q => q('DELETE FROM acc_entry_line WHERE id = $1', [lost.id]));
  const red = (ledger: string, source: string) => ({ ledger, source, difference: '-330.00' });
  expect(await dueOf(start, { all_equal: false })).toEqual([[d1, same('2970.00')], [d2, null], [d2, red('1320.00', '1650.00')], [lastDay, red('1650.00', '1980.00')]]);
  expect(await dueOf(thisMonth, { all_equal: false })).toEqual([[s.today, red('1650.00', '1980.00')]]);
});

it('T-8: 200 Due orders: every row, the exact total, under a second', async () => {
  await a.asOwner(async q => {
    await q(`INSERT INTO pos_order SELECT (jsonb_populate_record(t, to_jsonb(t) || jsonb_build_object('id', gen_random_uuid(), 'order_number', 900000 + g, 'token_no', 90000 + g, 'customer_id', NULL, 'items_total', 100 + g))).*
      FROM pos_order t, generate_series(1, 200) g WHERE t.id = $1`, [o.typed!.id]);
    await q(`INSERT INTO pos_order_due SELECT (jsonb_populate_record(t, to_jsonb(t) || jsonb_build_object('id', gen_random_uuid(), 'order_id', n.id))).*
      FROM pos_order_due t, pos_order n WHERE t.order_id = $1 AND n.order_number > 900000`, [o.typed!.id]);
  });
  const from = performance.now();
  const { due_orders: list } = await preview(start);
  expect(performance.now() - from).toBeLessThan(1000);
  // 101 … 300 and 10 %: 40,100 + 4,010; beside the five that were there (1,650).
  expect(list).toMatchObject({ count: 205, total: '45760.00' });
  expect(list.rows).toHaveLength(205);
  const many = (list.rows as Json[]).filter(x => x.order_number > 900000);
  expect(many.map(x => x.due)).toEqual(Array.from({ length: 200 }, (_, n) => money(BigInt(101 + n) * 110n)));
});
