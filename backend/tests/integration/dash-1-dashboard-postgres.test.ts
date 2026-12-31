import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';
import { addDays, addMoney, subtractMoney } from '../../src/pos/domain/sales-report.js';
import { countDayCancellations } from '../../src/pos/persistence/dashboard-store.js';
import { runReportStatement } from '../../src/pos/persistence/report-store.js';
import { DASHBOARD_CONNECTIONS, DashboardService } from '../../src/dashboard/application/dashboard-service.js';
import { ALL_PERMISSION_CODES } from '../../src/identity/domain/permissions.js';
import type { Pool } from 'pg';

/**
 * DASH-1 (docs/engineering/dash-1-contract.md 8) on real PostgreSQL: a day a week ago, then a busy open day, then the
 * quiet state after it is closed. Every figure is compared with the screen that already shows it.
 */
const h = createHarness('dash1');
const f = pos3(h);
let m: Menu;
let methods: Methods;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const days: string[] = [];
let store = '';
const post = (who: string, url: string, body: unknown, status = 201) => h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() });
const get = async (url: string, who = 'Owner'): Promise<Json> => (await h.ok(who, 'GET', url)).json();
const board = (who = 'Owner') => get('/api/dashboard', who);
const trend = (period: string, who = 'Owner') => get(`/api/dashboard/trend?period=${period}`, who);
const sum = (rows: Json[], field: string) => addMoney(rows.map(x => x[field] as string));
const mango = (n = 1) => ITEM(m.mango.size, n, `${300 * n}.00`);

async function asOwner(work: (query: (sql: string, params?: unknown[]) => Promise<{ rows: Json[] }>) => Promise<void>) {
  const client = await h.admin.connect();
  try {
    await client.query('SET session_replication_role = replica');
    await work((sql, params) => client.query(sql, params));
  } finally {
    await client.query('SET session_replication_role = origin');
    client.release();
  }
}
/** Moves everything POS has written so far a week (and an hour) into the past. */
const ageAllOfPos = () => asOwner(async query => {
  const columns = (await query(`SELECT table_name, column_name FROM information_schema.columns c
    WHERE table_schema = current_schema() AND data_type = 'timestamp with time zone' AND table_name LIKE 'pos\\_%' AND is_updatable = 'YES'
      AND EXISTS (SELECT 1 FROM information_schema.tables t WHERE t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE')`)).rows;
  const tables = new Map<string, string[]>();
  for (const x of columns) tables.set(x.table_name, [...(tables.get(x.table_name) ?? []), `${x.column_name} = ${x.column_name} - interval '7 days 1 hour'`]);
  for (const [table, sets] of tables) await query(`UPDATE ${table} SET ${sets.join(', ')}`);
  await query('UPDATE pos_business_day SET business_date = $1', [addDays(today, -7)]);
});

async function closeDay(dayId: string, short: Record<string, number> = {}) {
  const open = (await h.admin.query(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [dayId])).rows;
  for (const { id } of open) await h.ok('Owner', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
  for (const who of ['Cashier', 'Cashier2', 'Manager']) {
    const shift = await f.currentShift(who);
    if (!shift) continue;
    const expected = shift.figures.expected_cash as string;
    const counted = subtractMoney(expected, `${short[who] ?? 0}.00`);
    await h.ok(who, 'POST', `/api/pos/shifts/${shift.id}/close`, { counted_cash: counted, expected_cash: expected, ...(short[who] ? { note: 'Short' } : {}) }, 200);
  }
  const first = await h.call('Manager', 'POST', `/api/pos/days/${dayId}/close`, {});
  if (first.statusCode !== 200) {
    const closed = await h.call('Manager', 'POST', `/api/pos/days/${dayId}/close`, { riders_out_confirm: first.json().blockers?.riders_out?.confirm });
    if (closed.statusCode !== 200) throw new Error(`close: ${closed.body}`);
  }
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('NoReport', 'MANAGER', { overrides: [['pos.report.view', 'DENY']] });
  await h.addUser('Blocked', 'MANAGER', { overrides: [['dashboard.view', 'DENY']] });
  await h.addUser('Lent', 'CASHIER', { overrides: [['dashboard.view', 'GRANT']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m, methods } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  const customer = await f.customer({ credit_limit: '50000' });
  const area = await h.deliveryAreaFixture('150');
  const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
  const delivery = () => f.send('Cashier', { ...f.delivery([mango()], '300.00'), ...area.fields });
  const partOf = async (bill: string, kind: string) => (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1 AND method_kind = $2', [bill, kind])).rows[0].id as string;

  /* ----- a week ago: two paid orders, one shift Rs 50 short ----- */
  days.push((await get('/api/pos/start')).day.id);
  await f.openShift('Cashier', m.counter, '1000');
  await f.paid('Cashier', f.takeaway([mango(3)], '900.00'), f.payment('900.00', [f.cash('900.00')]));
  await f.paid('Cashier', f.takeaway([ITEM(m.pepsi.size, 1, '100.00')], '100.00'), f.payment('100.00', [f.cash('100.00')]));
  await closeDay(days[0]!, { Cashier: 50 });
  await ageAllOfPos();

  /* ----- today, open ----- */
  days.push((await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json().id);
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Cashier2', m.counter2, '2000');
  await f.openShift('Manager', m.counter3, '1000');
  await f.paid('Cashier', f.takeaway([{ kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2000.00',
    parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1 }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] }, mango()], '2300.00'),
  f.payment('2300.00', [f.cash('2300.00')]));
  const discounted = await f.send('Cashier', f.dineIn([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00'));
  await post('Manager', `/api/pos/orders/${discounted.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '240' });
  await f.payLater('Cashier', discounted.id, f.payment('2160.00', [f.cash('1160.00'), f.card('1000.00', 'A1')]));
  const part = await f.send('Cashier2', f.takeaway([ITEM(m.pizza.medium, 2, '2400.00'), mango()], '2700.00', m.counter2));
  const pizza = part.lines.find((l: Json) => l.menu_item_size_id === m.pizza.medium);
  await post('Manager', `/api/pos/orders/${part.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: pizza.id, quantity: 1 }], reason: 'Changed', expected_amount: '1200' });
  await f.payLater('Cashier2', part.id, f.payment('1500.00', [f.credit('1500.00', customer.id)]));
  const gone = await f.send('Cashier', f.takeaway([mango(2)], '600.00'));
  await post('Manager', `/api/pos/orders/${gone.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '600' });
  const [a, c, e] = [await delivery(), await delivery(), await delivery()];
  const slip = (await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [a, c, e].map(x => x.id), change_amount: '500', confirm_not_ready: true })).json().slip;
  const handover = (order: Json) => slip.handovers.find((x: Json) => x.order_id === order.id || x.order?.id === order.id || x.order_number === order.order_number).id as string;
  await post('Cashier2', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover(a) }], change_slip_ids: [slip.id], expected_total: '950.00' });
  await post('Manager', `/api/pos/riders/${rider}/writeoffs`, { handover_ids: [handover(c)], change_slip_ids: [], reason: 'Never came back', expected_total: '450', before_due_confirmed: true });
  await post('Cashier2', `/api/pos/customers/${customer.id}/collections`, { method_id: methods.cash, amount: '300', tendered: '300' });
  const back = await f.paid('Manager', f.takeaway([mango(2)], '600.00', m.counter3), f.payment('600.00', [f.cash('600.00')]));
  await post('Manager', `/api/pos/bills/${back.bill.id}/refunds`, { parts: [{ payment_id: await partOf(back.bill.id, 'CASH'), amount: '300' }], reason: 'Not sweet',
    expected_refundable: '600', cancel: { scope: 'LINES', lines: [{ line_id: back.order.lines[0].id, quantity: 1 }] } });
  // Unpaid, still in the kitchen.
  await f.send('Cashier', f.takeaway([mango()], '300.00'));

  /* ----- approvals waiting ----- */
  const ask = await f.send('Cashier', f.takeaway(f.seventeen(), '1700.00'));
  await post('Cashier2', `/api/pos/orders/${ask.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular', expected_amount: '170' }, 202);
  const limited = await f.customer({ credit_limit: '100' });
  const over = await f.send('Cashier', f.takeaway([mango()], '300.00'));
  const credit = await f.payLater('Cashier', over.id, f.payment('300.00', [f.credit('300.00', limited.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
  if (credit.statusCode !== 202) throw new Error(`credit request: ${credit.body}`);
  const supplier = randomUUID();
  await h.admin.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, $2, 'CREDIT')`, [supplier, uniq('Supplier')]);
  await post('Accountant', '/api/inventory/supplier-payments', { direction: 'FROM_SUPPLIER', supplier_id: supplier, amount: '85000', parts: [{ amount: '85000', method: 'CASH', cash_from: 'OFFICE' }] });
  await post('Manager', '/api/inventory/supplier-payments', { direction: 'TO_SUPPLIER', supplier_id: supplier, amount: '500', parts: [{ amount: '500', method: 'CASH', cash_from: 'COUNTER' }] });

  /* ----- stock: one item below its minimum, one below zero ----- */
  const location = async (type: string) => (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq(type), location_type: type })).json().id as string;
  store = await location('STORE');
  const kitchen = await location('KITCHEN');
  const item = async (extra: Json = {}) => (await h.ok('Owner', 'POST', '/api/inventory/items',
    { item_name: uniq('Rice'), primary_item_type: 'RAW_MATERIAL', base_uom: 'kg', brand: 'Generic / No Brand', ...extra })).json().id as string;
  const low = await item({ alert_qty: '10' });
  await h.ok('Owner', 'POST', '/api/inventory/stock/opening', { item_id: low, location_id: store, quantity: '2' });
  const minus = await item();
  await h.ok('Owner', 'POST', '/api/inventory/stock/opening', { item_id: minus, location_id: store, quantity: '1' });
  await h.ok('Owner', 'POST', '/api/inventory/transfers', { from_location_id: store, to_location_id: kitchen, confirmNegative: true, lines: [{ item_id: minus, quantity: '5' }] });
}, 180_000);
afterAll(async () => { await h.tearDown(); });

const KEYS = ['approvals', 'business_date', 'day', 'drawers', 'low_stock', 'orders_open', 'riders', 'sales', 'server_time', 'supplier'];

describe('who sees what (AC-1, AC-2)', () => {
  it('Owner everything; Manager without the supplier card, chip and line; Accountant only those', async () => {
    const owner = await board();
    expect(Object.keys(owner).sort()).toEqual(KEYS);
    const manager = await board('Manager');
    expect(Object.keys(manager).sort()).toEqual(KEYS.filter(x => x !== 'supplier'));
    expect(manager.approvals.map((x: Json) => x.type)).not.toContain('SUPPLIER_PAYMENT');
    const accountant = await board('Accountant');
    expect(Object.keys(accountant).sort()).toEqual(['approvals', 'business_date', 'day', 'server_time', 'supplier']);
    expect(accountant.approvals.map((x: Json) => x.type)).toEqual(['SUPPLIER_PAYMENT']);
  });
  it('everyone else is refused; a Block removes a part; a Grant opens only what the person may see anyway', async () => {
    for (const who of ['Cashier', 'Keeper', 'PizzaScreen', 'Blocked']) expect([who, (await h.call(who, 'GET', '/api/dashboard')).statusCode]).toEqual([who, 403]);
    expect((await h.app.inject({ method: 'GET', url: '/api/dashboard' })).statusCode).toBe(401);
    const noReport = await board('NoReport');
    expect(noReport.sales).toBeUndefined();
    expect((await h.call('NoReport', 'GET', '/api/dashboard/trend?period=week')).statusCode).toBe(403);
    expect((await h.call('Accountant', 'GET', '/api/dashboard/trend?period=week')).statusCode).toBe(403);
    const lent = await board('Lent');
    expect([lent.sales, lent.riders === undefined, lent.supplier]).toEqual([undefined, false, undefined]);
    expect(lent.drawers).toBeUndefined();
  });
  it('stock alerts: dashboard view AND the minus-stock view', async () => {
    for (const who of ['Cashier', 'Keeper', 'PizzaScreen', 'Blocked', 'Accountant', 'Lent']) {
      expect([who, (await h.call(who, 'GET', '/api/dashboard/stock-alerts')).statusCode]).toEqual([who, 403]);
    }
    expect((await h.app.inject({ method: 'GET', url: '/api/dashboard/stock-alerts' })).statusCode).toBe(401);
    const answer = await h.call('Manager', 'GET', '/api/dashboard/stock-alerts');
    expect([answer.statusCode, answer.headers['cache-control']]).toEqual([200, 'no-store']);
    expect((await h.call('Owner', 'GET', '/api/dashboard/stock-alerts?x=1')).statusCode).toBe(400);
  });
  it('many overviews at once (more than the pool has connections for) all answer the same figures', async () => {
    const all = await Promise.all(Array.from({ length: 40 }, () => board()));
    for (const one of all) expect({ ...one, server_time: '', riders: undefined }).toEqual({ ...all[0], server_time: '', riders: undefined });
  });
  it('the migration seeds the two starting holders', async () => {
    const rows = await h.admin.query(`SELECT role, permission_code FROM role_permission WHERE permission_code LIKE 'dashboard.%' ORDER BY 1`);
    expect(rows.rows).toEqual([{ role: 'ACCOUNTANT', permission_code: 'dashboard.supplier.view' }, { role: 'MANAGER', permission_code: 'dashboard.view' }]);
  });
  it('wrong query keys and periods are refused; nothing is cached by the browser', async () => {
    for (const url of ['/api/dashboard?date=2026-01-01', '/api/dashboard/trend', '/api/dashboard/trend?period=year', '/api/dashboard/trend?period=week&x=1']) {
      expect([url, (await h.call('Owner', 'GET', url)).statusCode]).toEqual([url, 400]);
    }
    expect((await h.call('Owner', 'GET', '/api/dashboard')).headers['cache-control']).toBe('no-store');
  });
});

describe('figures equal the screens that already show them (AC-3, AC-4)', () => {
  it('the Z-report of today: sale, order types, payments, not paid, discounts, cancellations, refunds', async () => {
    const { sales } = await board();
    const z = await get(`/api/pos/reports/z?from=${today}&to=${today}`);
    expect([sales.total, sales.orders, sales.average]).toEqual([z.total.sale, z.total.orders, z.total.average]);
    expect(sales.by_order_type.map((x: Json) => [x.order_type, x.orders, x.amount])).toEqual(z.by_order_type.map((x: Json) => [x.order_type, x.orders, x.sale]));
    expect([sales.discounts.amount, sales.cancellations.amount, sales.refunds.amount]).toEqual([z.total.discounts, z.total.cancelled, z.refunds]);
    expect(sales.not_paid).toEqual({ count: z.not_paid.orders, amount: z.not_paid.amount });
    const of = (...kinds: string[]) => sum(z.payments.filter((x: Json) => x.kind === 'METHOD' && kinds.includes(x.method_kind)), 'amount');
    const byKind = Object.fromEntries(sales.payments.map((x: Json) => [x.kind, x.amount]));
    expect([byKind.CASH, byKind.CARD, byKind.BANK, byKind.CREDIT]).toEqual([of('CASH'), of('CARD'), of('ONLINE', 'BANK'), of('CREDIT')]);
    expect(byKind.WITH_RIDER).toBe(sum(z.payments.filter((x: Json) => x.kind === 'WITH_RIDER'), 'amount'));
    expect(sum(sales.payments, 'amount')).toBe(sales.total);
    expect(sum(sales.by_order_type, 'amount')).toBe(sales.total);
    expect(sum(sales.hours, 'amount')).toBe(sales.total);
    expect([sales.discounts.count, sales.cancellations.count, sales.refunds.count]).toEqual([1, 2, 1]);
  });
  it('the day report: top items without deal parts, credit', async () => {
    const { sales } = await board();
    const report = await get(`/api/pos/reports/day?day_id=${days[1]}`);
    const items = report.items.lines.filter((x: Json) => x.kind !== 'DEAL_PART' && x.net_quantity > 0).slice(0, 10);
    expect(sales.top_items.map((x: Json) => [x.name, x.quantity, x.amount])).toEqual(items.map((x: Json) => [x.item_name, x.net_quantity, x.net_value]));
    expect(sales.credit).toEqual({ outstanding: report.outstanding.credit.outstanding, given_today: '1500.00', received_today: '300.00' });
  });
  it('each open shift view, and the Riders page', async () => {
    const { drawers, riders } = await board();
    expect(drawers.shifts).toHaveLength(3);
    for (const row of drawers.shifts) {
      const view = await get(`/api/pos/shifts/${row.shift_id}`);
      expect([row.sales, row.opening, row.expected]).toEqual([view.figures.sales_total, view.figures.opening_float, view.figures.expected_cash]);
      expect(subtractMoney(addMoney([row.opening, row.cash_in]), row.cash_out)).toBe(row.expected);
    }
    expect(drawers.totals.expected).toBe(sum(drawers.shifts, 'expected'));
    expect(drawers.collections).toBe('300.00');
    expect(drawers.closed_today).toEqual({ count: 0, difference: '0.00' });
    const list = (await get('/api/pos/riders/outstanding')) as unknown as Json[];
    const rows: Json[] = Array.isArray(list) ? list : (list as Json).riders;
    expect(riders.total_out).toBe(sum(rows, 'outstanding'));
    expect(riders.total_debt).toBe(sum(rows, 'debt'));
    expect(riders.total).toBe(addMoney([riders.total_out, riders.total_debt]));
    expect(riders.out.map((x: Json) => [x.out_orders, x.outstanding])).toEqual([[1, expect.any(String)]]);
  });
  it('supplier balances, and every chip and alert equals the list it opens', async () => {
    const all = await board();
    const balances = await get('/api/inventory/supplier-balances');
    expect(all.supplier.we_owe).toBe(balances.totals.we_owe);
    expect(balances.totals.waiting).toEqual(all.supplier.waiting);
    expect(all.supplier.waiting).toEqual({ count: 2, amount: '85500.00' });
    expect(all.approvals).toEqual([{ type: 'DISCOUNT', count: 1 }, { type: 'CREDIT', count: 1 }, { type: 'SUPPLIER_PAYMENT', count: 2 }]);
    expect((await get('/api/pos/approval-requests?status=PENDING') as unknown as Json[]).length).toBe(1);
    expect((await get('/api/pos/credit-requests?status=PENDING') as unknown as Json[]).length).toBe(1);
    const alerts = await get('/api/dashboard/stock-alerts');
    expect(alerts).toEqual({ minus_stock: (await get('/api/stock/negative-balances') as unknown as Json[]).length });
    expect(alerts.minus_stock).toBe(1);
    const reorder = await get('/api/inventory/reorder-list');
    const rows: Json[] = Array.isArray(reorder) ? reorder as Json[] : reorder.rows;
    expect(all.low_stock).toBe(rows.filter(x => x.alert_qty !== null && Number(x.store_stock) < Number(x.alert_qty)).length);
    expect(all.low_stock).toBe(1);
  });
  it('orders in progress', async () => {
    const counts = (await board()).orders_open;
    const rows = (await h.admin.query(`SELECT kitchen_status, count(*)::int AS n FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE' GROUP BY 1`, [days[1]])).rows;
    expect(counts.kitchen + counts.ready).toBe(rows.reduce((n, x) => n + x.n, 0));
    expect(counts.with_rider).toBe(1);
  });
});

describe('comparison, hours, week and month (AC-5)', () => {
  it('the same weekday a week ago, as at this time', async () => {
    const { sales } = await board();
    expect(sales.previous).toEqual({ total: '1000.00', orders: 2, average: '500.00' });
    expect(sales.change.total).not.toBeNull();
    expect(sum(sales.hours, 'previous')).toBe('1000.00');
  });
  it('week and month: a date without a business day has no bar; totals are the sums of the bars', async () => {
    for (const period of ['week', 'month']) {
      const answer = await trend(period);
      expect(answer.points.at(-1).date).toBe(today);
      expect(answer.points.at(-1).amount).toBe((await board()).sales.total);
      expect(answer.total).toBe(addMoney(answer.points.map((x: Json) => x.amount ?? '0.00')));
      expect(answer.previous_total).toBe(addMoney(answer.points.map((x: Json) => x.previous ?? '0.00')));
      for (const point of answer.points.slice(0, -1)) {
        if (point.date !== addDays(today, -7)) expect(point.amount).toBeNull();
      }
    }
    const week = await trend('week');
    expect(new Date(`${week.points[0].date}T00:00:00Z`).getUTCDay()).toBe(1);
    expect([week.points.at(-1).previous_date, week.points.at(-1).previous]).toEqual([addDays(today, -7), '1000.00']);
    // Asked again: the closed day now comes from memory and says the same.
    expect((await trend('week')).points).toEqual(week.points);
    expect((await trend('month')).points[0].date).toBe(`${today.slice(0, 7)}-01`);
  });
});

describe('what the figures are built from', () => {
  it('the cancellation count is the number of day report rows that are not a refund\'s', async () => {
    const client = await h.admin.connect();
    try {
      let refunds = 0;
      let others = 0;
      for (const day of days) {
        const rows = await runReportStatement(client, 'R3_cancellations', day);
        refunds += rows.filter(x => x.refund_id !== null).length;
        others += rows.filter(x => x.refund_id === null).length;
        expect(await countDayCancellations(client, day)).toBe(rows.filter(x => x.refund_id === null).length);
      }
      // Mixed data: both kinds are there.
      expect([refunds > 0, others > 0]).toEqual([true, true]);
    } finally {
      client.release();
    }
  });
  it('last week is cut at the same time of day', async () => {
    const pepsi = `(SELECT b.id FROM pos_bill b WHERE b.business_day_id = $1 ORDER BY b.total LIMIT 1)`;
    const saved = (await h.admin.query(`SELECT d.closed_at, b.paid_at, b.id FROM pos_business_day d JOIN pos_bill b ON b.id = ${pepsi} WHERE d.id = $1`, [days[0]])).rows[0];
    // The Rs 100 bill of a week ago, paid one hour later in the day than it is now.
    await asOwner(async query => {
      await query(`UPDATE pos_business_day SET closed_at = now() - interval '7 days' + interval '2 hours' WHERE id = $1`, [days[0]]);
      await query(`UPDATE pos_bill SET paid_at = now() - interval '7 days' + interval '1 hour' WHERE id = $1`, [saved.id]);
    });
    try {
      const { sales } = await board();
      expect([sales.previous.total, sales.previous.orders, sum(sales.hours, 'previous')]).toEqual(['900.00', 1, '900.00']);
    } finally {
      await asOwner(async query => {
        await query('UPDATE pos_business_day SET closed_at = $2 WHERE id = $1', [days[0], saved.closed_at]);
        await query('UPDATE pos_bill SET paid_at = $2 WHERE id = $1', [saved.id, saved.paid_at]);
      });
    }
  });
  it('a delivery counts in the hour it was handed to the rider, not the hour its bill was paid', async () => {
    const handover = (await h.admin.query(`SELECT h.id, h.due_at, h.return_minutes, b.total::text AS total FROM pos_rider_handover h
      JOIN pos_bill b ON b.order_id = h.order_id WHERE h.status <> 'OUT' LIMIT 1`)).rows[0];
    const hour = Number(new Date(Date.now() - 5 * 3_600_000 + 5 * 3_600_000).toISOString().slice(11, 13));
    const at = async () => (await board()).sales.hours.find((x: Json) => x.hour === hour)?.amount ?? '0.00';
    expect(await at()).toBe('0.00');
    await asOwner(async query => {
      await query(`UPDATE pos_rider_handover SET due_at = now() - interval '5 hours' + make_interval(mins => return_minutes) WHERE id = $1`, [handover.id]);
    });
    try {
      expect(await at()).toBe(handover.total);
    } finally {
      await asOwner(async query => { await query('UPDATE pos_rider_handover SET due_at = $2 WHERE id = $1', [handover.id, handover.due_at]); });
    }
  });
  it('Bank counts the online methods as well', async () => {
    const payment = (await h.admin.query(`SELECT id, amount::text FROM pos_payment WHERE method_kind = 'CARD' LIMIT 1`)).rows[0];
    const kind = (value: string) => asOwner(async query => { await query('UPDATE pos_payment SET method_kind = $2 WHERE id = $1', [payment.id, value]); });
    const of = async (name: string) => (await board()).sales.payments.find((x: Json) => x.kind === name).amount;
    expect(await of('BANK')).toBe('0.00');
    await kind('ONLINE');
    try {
      expect([await of('BANK'), await of('CARD')]).toEqual([payment.amount, '0.00']);
    } finally {
      await kind('CARD');
    }
  });
  it('the Kitchen role never gets low stock, whatever it is granted', async () => {
    const kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('K'), location_type: 'KITCHEN' })).json().id as string;
    const granted = ['dashboard.view', 'stock.view', 'location.view', 'supplier.view', 'item.view', 'brand.view', 'uom.view', 'pack_variant.view', 'po.view'];
    const cook = await h.addUser('Cook', 'KITCHEN', { kitchen, overrides: granted.map(code => [code, 'GRANT'] as [string, 'GRANT']) });
    // The person does hold both permissions; only the role keeps the figure away, as it keeps the Reorder list menu away.
    const me = await h.app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${cook.token}` } });
    expect(me.json().permissions ?? me.json().user.permissions).toEqual(expect.arrayContaining(['stock.view', 'po.view']));
    const answer = await board('Cook');
    expect(Object.keys(answer)).not.toContain('low_stock');
  });
});

describe('the dashboard and the pool (contract 7.1)', () => {
  const owner = () => ({
    userId: h.users.Owner!.id, role: 'OWNER', branchId: 'branch-main', kitchenLocationId: null, posDepartmentId: null,
    permissions: new Set(ALL_PERMISSION_CODES),
  });
  /** The real pool, counting what is held; `refuse` says which connect calls fail. */
  function watched(refuse: (call: number) => boolean = () => false) {
    const seen = { calls: 0, held: 0, most: 0 };
    const pool = {
      waitingCount: 0,
      connect: async () => {
        if (refuse(++seen.calls)) throw new Error('no connection');
        const client = await h.admin.connect();
        seen.most = Math.max(seen.most, ++seen.held);
        return {
          query: client.query.bind(client), on: client.on.bind(client), off: client.off.bind(client),
          release: (broken?: boolean) => { seen.held--; client.release(broken); },
        };
      },
    };
    return { seen, service: new DashboardService(pool as unknown as Pool) };
  }
  const steady = (x: unknown) => ({ ...(x as Json), server_time: '', riders: undefined });

  it('all three reads together hold at most the budget and give everything back', async () => {
    const { seen, service } = watched();
    const answers = await Promise.all(Array.from({ length: 6 }, () => [
      service.overview({}, owner()), service.stockAlerts({}, owner()), service.trend({ period: 'week' }, owner()),
    ]).flat());
    expect(steady(answers[0])).toEqual(steady(answers[3]));
    expect([seen.most, seen.held]).toEqual([DASHBOARD_CONNECTIONS, 0]);
  });
  it('an extra connection that cannot be opened: the figures are read on the one already held', async () => {
    const whole = steady(await watched().service.overview({}, owner()));
    const { seen, service } = watched(call => call > 1);
    expect(steady(await service.overview({}, owner()))).toEqual(whole);
    expect([seen.most, seen.held]).toEqual([1, 0]);
  });
  it('a failed read gives its place back', async () => {
    const { seen, service } = watched(call => call <= DASHBOARD_CONNECTIONS + 2);
    for (let i = 0; i < DASHBOARD_CONNECTIONS + 2; i++) await expect(service.stockAlerts({}, owner())).rejects.toThrow('no connection');
    expect(await service.stockAlerts({}, owner())).toEqual({ minus_stock: 1 });
    expect(seen.held).toBe(0);
  });
});

describe('the screen hears of new figures (AC-8)', () => {
  it('a new order, a payment and a rider hand-over each publish a live row', async () => {
    const stream = await h.openStream(h.users.Owner!.token, 'POS_ORDER,POS_RIDER');
    await stream.waitFor(e => e.event === 'hello');
    const seen = async (type: string, work: () => Promise<unknown>) => {
      const before = stream.data(type).length;
      await work();
      await stream.waitFor(() => stream.data(type).length > before);
    };
    let order: Json = {};
    await seen('POS_ORDER', async () => { order = await f.send('Cashier', f.takeaway([mango()], '300.00')); });
    await seen('POS_ORDER', () => f.payLater('Cashier', order.id, f.payment('300.00', [f.cash('300.00')])));
    const area = await h.deliveryAreaFixture('150');
    const delivery = await f.send('Cashier', { ...f.delivery([mango()], '300.00'), ...area.fields });
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Bilal'), phone: '0300 1112224' })).json().id as string;
    await seen('POS_RIDER', () => post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [delivery.id], change_amount: '0', confirm_not_ready: true }));
    stream.close();
  });
});

describe('branch isolation and the quiet state (AC-6, AC-7)', () => {
  it('another branch sees none of it', async () => {
    const other = await board('Other');
    expect(other.day).toBeNull();
    expect([other.sales.total, other.sales.orders, other.sales.credit.outstanding, other.sales.previous_day]).toEqual(['0.00', 0, '0.00', null]);
    expect([other.orders_open, other.low_stock]).toEqual([{ kitchen: 0, ready: 0, with_rider: 0 }, 0]);
    expect(await get('/api/dashboard/stock-alerts', 'Other')).toEqual({ minus_stock: 0 });
    expect([other.approvals, other.drawers.shifts, other.riders.total, other.supplier.we_owe]).toEqual([[], [], '0.00', '0.00']);
    const week = await trend('week', 'Other');
    expect([week.total, week.previous_total, week.change]).toEqual(['0.00', '0.00', null]);
  });
  it('after the day is closed: Rs 0, no hours, the previous day with its shift difference', async () => {
    for (const x of (await get('/api/pos/approval-requests?status=PENDING') as unknown as Json[])) {
      await h.ok('Cashier2', 'POST', `/api/pos/approval-requests/${x.id}/withdraw`, {}, 200);
    }
    for (const x of (await get('/api/pos/credit-requests?status=PENDING') as unknown as Json[])) {
      await h.ok('Cashier', 'POST', `/api/pos/credit-requests/${x.id}/withdraw`, {}, 200);
    }
    // A day does not close with unpaid orders.
    const unpaid = (await h.admin.query(`SELECT o.id FROM pos_order o WHERE o.business_day_id = $1
      AND NOT EXISTS (SELECT 1 FROM pos_bill b WHERE b.order_id = o.id) AND NOT EXISTS (SELECT 1 FROM pos_rider_handover r WHERE r.order_id = o.id)`, [days[1]])).rows;
    for (const { id } of unpaid) {
      const order = await get(`/api/pos/orders/${id}`);
      if (Number(order.items_total) === 0) continue;
      await h.call('Manager', 'POST', `/api/pos/orders/${id}/cancellations`, { scope: 'ORDER', reason: 'Closing', expected_amount: order.items_total }, { 'idempotency-key': key() });
    }
    const cancelled = await board();
    await closeDay(days[1]!, { Cashier2: 350 });
    const quiet = await board();
    expect(quiet.day).toBeNull();
    expect(quiet.business_date).toBe(today);
    expect(quiet.sales).toMatchObject({ total: '0.00', orders: 0, average: null, previous: null, change: { total: null, orders: null, average: null }, hours: [], top_items: [] });
    expect(quiet.sales.previous_day).toMatchObject({ business_date: today, total: cancelled.sales.total, orders: cancelled.sales.orders, cash_difference: '-350.00' });
    expect(quiet.drawers.shifts).toEqual([]);
    expect(quiet.sales.credit.given_today).toBe('0.00');
    // An open day without an order (the closed one moved to yesterday): Rs 0 and no sale in any bar.
    await asOwner(async query => { await query('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[1], addDays(today, -1)]); });
    await h.ok('Owner', 'POST', '/api/pos/days/start', {});
    const fresh = await board();
    expect([fresh.day === null, fresh.sales.total, fresh.sales.orders, sum(fresh.sales.hours, 'amount')]).toEqual([false, '0.00', 0, '0.00']);
  });
});
