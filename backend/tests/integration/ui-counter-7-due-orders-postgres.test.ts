import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { accountsDays } from './helpers/accounts-days.js';
import { sleep, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * UI Counter 7, the "Due" button (docs/engineering/ui-counter-7-due-order-contract.md 8) on real PostgreSQL through HTTP as
 * the runtime role: who may press it, what it refuses, the rider's bill, the day close over Due orders (PKQ-378), the
 * payment on a later day into the drawer of that day, and the reports and books over both days with every rupee once.
 */
const s = salesDays('uic7');
const { h, f, days } = s;
const a = accountsDays(h, f, index => days[index]!);
const today = s.today;
let m: Menu;
let area: { fields: Record<string, string> };
let rider: string;

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const takeaway = (extra: Record<string, unknown> = {}) => f.send('Cashier', f.takeaway(mango(), '300.00', m.counter, extra));
const delivery = () => f.send('Cashier', { ...f.delivery(mango(), '300.00'), ...area.fields });
const due = (who: string, order: Json, body: Json = {}) => h.call(who, 'POST', `/api/pos/orders/${order.id}/due`, body);
const out = (who: string, order: Json) => h.call(who, 'POST', `/api/pos/orders/${order.id}/due/remove`, {});
const answer = (r: { statusCode: number; json: () => Json }) => ({ status: r.statusCode, error: r.json().error as string | undefined });
async function putIn(order: Json, body: Json = {}, who = 'Cashier'): Promise<Json> {
  const r = await due(who, order, body);
  if (r.statusCode !== 200) throw new Error(`due: ${r.statusCode} ${r.body}`);
  return r.json().order;
}
const pay = (who: string, order: Json, total = '330.00') => f.payLater(who, order.id, f.payment(total, [f.cash(total)]));
const send = (who: string, url: string, body: Json) => h.call(who, 'POST', url, body, { 'idempotency-key': key() });
const cancelWhole = (order: Json, extra: Json = {}) =>
  send('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Never pays', expected_amount: '300', ...extra });
const handOver = async (orders: Json[]) => (await s.post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: orders.map(x => x.id), confirm_not_ready: true })).json().slip as Json;
const handoverOf = (slip: Json, order: Json) => slip.handovers.find((x: Json) => x.order_id === order.id).id as string;
const receipt = (who: string, ids: string[], total: string) => send(who, `/api/pos/riders/${rider}/receipts`, { handovers: ids.map(id => ({ handover_id: id })), change_slip_ids: [], expected_total: total });
const riderRow = async () => ((await s.get('/api/pos/riders/outstanding')).riders as Json[]).find(x => x.id === rider)!;
const drawer = async (who: string) => (await f.currentShift(who)).figures.expected_cash as string;
/** The unpaid orders of Due orders, by id. */
const listed = async () => new Map(((await s.get('/api/pos/due-orders?group=customer')).rows as Json[]).flatMap(row => (row.unpaid_orders as Json[]).map(x => [x.id as string, x])));
const auditOf = (order: Json) => a.rows(`SELECT action, after_data FROM pos_money_audit WHERE entity_type = 'DUE_ORDER' AND after_data ->> 'order_id' = $1 ORDER BY occurred_at`, [order.id]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('NoPay', 'CASHIER', { overrides: [['pos.payment.take', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m } = await f.setUpMenu());
  days.push((await s.get('/api/pos/start', 'Owner')).day.id);
  await f.openShift('Cashier', m.counter, '0');
  await f.openShift('Cashier2', m.counter2, '0');
  await h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '10', label: 'GST' }, receipt_header: null, receipt_footer: null });
  area = await h.deliveryAreaFixture('0');
  rider = (await s.post('Manager', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('the button', () => {
  it('who: a cashier who takes payments; not without that right, not for another branch; an unknown field is refused', async () => {
    const order = await takeaway({ customer_name: 'Hina Shah' });
    expect(answer(await due('NoPay', order))).toMatchObject({ status: 403 });
    expect(answer(await out('NoPay', order))).toMatchObject({ status: 403 });
    expect(answer(await due('Other', order))).toEqual({ status: 404, error: 'POS_ORDER_NOT_FOUND' });
    expect(answer(await due('Cashier', order, { amount: '1' }))).toMatchObject({ status: 400 });
    expect((await putIn(order)).in_due_since).toMatch(/^20/);
    expect(answer(await out('Other', order))).toEqual({ status: 404, error: 'POS_ORDER_NOT_FOUND' });
    expect((await pay('Cashier2', order)).statusCode).toBe(201);
  });

  it('a name is required: the order\'s own stands, a typed one goes with the phone; the list shows who, when and how much', async () => {
    const nameless = await takeaway();
    expect(answer(await due('Cashier', nameless))).toMatchObject({ status: 400 });
    expect(answer(await due('Cashier', nameless, { customer_name: '   ' }))).toMatchObject({ status: 400 });
    expect(await auditOf(nameless)).toEqual([]);
    const row = await putIn(nameless, { customer_name: ' Farhan Ali ', customer_phone: '0312 0001064' });
    expect(row).toMatchObject({ customer_name: 'Farhan Ali', payment_state: 'UNPAID', grand_total: '330.00', in_due_since: expect.any(String) });
    expect((await listed()).get(nameless.id)).toMatchObject({ customer_name: 'Farhan Ali', customer_phone: '0312 0001064', due: '330.00', in_due_since: row.in_due_since,
      due_by_name: 'Cashier Person', order_number: nameless.order_number, token_no: nameless.token_no });
    // Pressed again, with another name: the same answer, nothing written.
    expect(await putIn(nameless, { customer_name: 'Somebody' }, 'Cashier2')).toMatchObject({ customer_name: 'Farhan Ali', in_due_since: row.in_due_since });
    expect(await auditOf(nameless)).toMatchObject([{ action: 'CREATE', after_data: { customer_name: 'Farhan Ali', amount_due: '330.00' } }]);
    const named = await takeaway({ customer_name: 'Hina Shah' });
    expect((await putIn(named, { customer_name: 'Somebody' })).customer_name).toBe('Hina Shah');
    for (const order of [nameless, named]) expect((await pay('Cashier', order)).statusCode).toBe(201);
    expect((await listed()).has(nameless.id)).toBe(false);
  });

  it('refused: paid, cancelled, waiting for approval, nothing to pay', async () => {
    const paid = await takeaway({ customer_name: 'A' });
    await pay('Cashier', paid);
    expect(answer(await due('Cashier', paid))).toEqual({ status: 409, error: 'ORDER_ALREADY_PAID' });
    const gone = await takeaway({ customer_name: 'A' });
    expect((await cancelWhole(gone)).statusCode).toBe(201);
    expect(answer(await due('Cashier', gone))).toEqual({ status: 409, error: 'ORDER_CANCELLED' });
    const waiting = await takeaway({ customer_name: 'A' });
    const asked = await send('Cashier', `/api/pos/orders/${waiting.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '10', reason: 'Asked', expected_amount: '10' });
    expect(asked.statusCode).toBe(202);
    expect(answer(await due('Cashier', waiting))).toEqual({ status: 409, error: 'APPROVAL_PENDING' });
    await h.ok('Cashier', 'POST', `/api/pos/approval-requests/${asked.json().approval_request.id}/withdraw`, {}, 200);
    await s.post('Manager', `/api/pos/orders/${waiting.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '300', reason: 'Free', expected_amount: '300' });
    expect(answer(await due('Cashier', waiting))).toEqual({ status: 409, error: 'NOTHING_DUE' });
    expect((await f.payLater('Cashier', waiting.id, f.payment('0', []))).statusCode).toBe(201);
  });

  it('while in Due the amount stays: no items, discount, charge, part cancellation, hand-over or tax change; out of Due they go again', async () => {
    const order = await delivery();
    const line = order.lines[0].id;
    await putIn(order);
    const refused = { status: 409, error: 'ORDER_IS_DUE' };
    const discount = { line_id: null, kind: 'AMOUNT', value: '30', reason: 'Regular', expected_amount: '30' };
    expect(answer(await send('Manager', `/api/pos/orders/${order.id}/discounts`, discount))).toEqual(refused);
    expect(answer(await send('Cashier', `/api/pos/orders/${order.id}/lines`, { menu_version: await h.menuVersion(), expected_batch_total: '300.00', lines: mango() }))).toEqual(refused);
    expect(answer(await h.call('Manager', 'PUT', `/api/pos/orders/${order.id}/delivery-charge`, { delivery_charge: '0', expected_delivery_charge: '0', reason: 'Regular customer' }))).toEqual(refused);
    expect(answer(await send('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], confirm_not_ready: true }))).toEqual(refused);
    const two = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00', m.counter, { customer_name: 'B' }));
    await putIn(two);
    expect(answer(await send('Manager', `/api/pos/orders/${two.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: two.lines[0].id, quantity: 1 }], reason: 'Too much', expected_amount: '300' }))).toEqual(refused);
    expect(answer(await h.call('Owner', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null }))).toEqual({ status: 409, error: 'TAX_LOCKED_DUE_ORDERS' });
    const other = await h.deliveryAreaFixture('0');
    expect(answer(await h.call('Cashier', 'PUT', `/api/pos/orders/${order.id}/delivery`, {
      delivery_area_id: other.id, delivery_address: 'House 9', reason: 'Ghalat area', expected_new_area_charge: '0',
      expected: { delivery_area_id: order.delivery_area.id, delivery_address: order.delivery_address, delivery_charge: '0' },
    }))).toEqual(refused);
    // The database keeps the same rules by itself.
    await expect(h.admin.query(`UPDATE pos_setting SET tax_rate = 12 WHERE branch_id = 'branch-main'`)).rejects.toThrow();
    await expect(h.admin.query(`INSERT INTO pos_order_delivery_correction (id, branch_id, order_id, old_area_id, new_area_id, old_area_charge, new_area_charge,
      old_delivery_charge, old_address, new_address, reason, corrected_by) VALUES (gen_random_uuid(), 'branch-main', $1, $2, $3, 0, 0, 0, $4, 'House 9', 'Ghalat area', $5)`,
    [order.id, order.delivery_area.id, other.id, order.delivery_address, h.users.Cashier!.id])).rejects.toThrow(/ORDER_IS_DUE/);
    await expect(h.runtime.query('UPDATE pos_order_due SET removed_by = marked_by, amount_due = 1 WHERE order_id = $1', [order.id])).rejects.toThrow(/permission denied/);
    await expect(h.admin.query('DELETE FROM pos_order_due WHERE order_id = $1', [order.id])).rejects.toThrow();
    await expect(h.admin.query(`UPDATE pos_order SET last_batch_no = last_batch_no + 1, items_total = items_total + 300 WHERE id = $1`, [order.id])).rejects.toThrow(/ORDER_IS_DUE/);

    expect((await out('Cashier2', order)).json().order).toMatchObject({ in_due_since: null, payment_state: 'UNPAID' });
    expect((await out('Cashier2', order)).statusCode).toBe(200);
    expect((await auditOf(order)).map(x => x.action)).toEqual(['CREATE', 'UPDATE']);
    expect((await send('Manager', `/api/pos/orders/${order.id}/discounts`, discount)).statusCode).toBe(201);
    expect((await putIn(order)).grand_total).toBe('297.00');
    expect((await pay('Cashier', order, '297.00')).statusCode).toBe(201);
    expect(line).toBeTruthy();
    const history = (await s.get(`/api/pos/orders/${order.id}/history`)).events.map((x: Json) => x.kind);
    expect(history.filter((x: string) => x.startsWith('DUE_'))).toEqual(['DUE_MARKED', 'DUE_REMOVED', 'DUE_MARKED']);
    expect((await cancelWhole(two, { expected_amount: '600' })).statusCode).toBe(201);
    expect((await listed()).has(two.id)).toBe(false);
  });

  it('a Done dine-in order in Due frees its table', async () => {
    const order = await f.send('Cashier', f.dineIn(mango(), '300.00'));
    const state = async () => ((await s.get('/api/pos/floor')).tables as Json[]).find(t => t.id === m.table)!.state;
    await putIn(order, { customer_name: 'Table guest' });
    expect(await state()).toBe('ORDER');
    await h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    expect(await state()).toBe('FREE');
    expect((await pay('Cashier', order)).statusCode).toBe(201);
  });

  it('out with a rider: Due takes the bill off him, his receipt with it is refused whole, the customer pays at the counter', async () => {
    const [x, y] = [await delivery(), await delivery()];
    const slip = await handOver([x, y]);
    expect(await riderRow()).toMatchObject({ outstanding: '660.00' });
    const row = await putIn(x);
    expect(row).toMatchObject({ payment_state: 'UNPAID', rider_id: rider, in_due_since: expect.any(String) });
    expect(await riderRow()).toMatchObject({ outstanding: '330.00' });
    // The Delivery table: `due_at` is the rider slip's own time; only the Due order is "in Due".
    const from = encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString());
    const table = (await s.get(`/api/pos/orders?view=delivery&from=${from}&to=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)) as unknown as Json[];
    expect(table.find(t => t.id === x.id)).toMatchObject({ in_due_since: row.in_due_since, handover_status: 'DUE', due: '330.00' });
    expect(table.find(t => t.id === y.id)).toMatchObject({ in_due_since: null, handover_status: 'OUT', due_at: expect.any(String) });
    const before = await drawer('Cashier2');
    expect(answer(await receipt('Cashier2', [handoverOf(slip, x), handoverOf(slip, y)], '660.00'))).toEqual({ status: 409, error: 'HANDOVER_NOT_OUT' });
    expect(await drawer('Cashier2')).toBe(before);
    expect((await out('Cashier', x)).json().order.payment_state).toBe('UNPAID');
    expect(await riderRow()).toMatchObject({ outstanding: '330.00' });
    await putIn(x);
    expect((await pay('Cashier', x)).statusCode).toBe(201);
    expect((await receipt('Cashier2', [handoverOf(slip, y)], '330.00')).statusCode).toBe(201);
    expect(await riderRow()).toMatchObject({ outstanding: '0.00' });
    const history = (await s.get(`/api/pos/orders/${x.id}/history`)).events.map((e: Json) => e.kind);
    expect(history).not.toContain('RIDER_HANDOVER_CANCELLED');
  });

  it('paid out of Due, then out with a rider: the sale is counted once', async () => {
    const sale = async () => { const t = (await s.get(`/api/pos/reports/day?day_id=${days[0]}`)).sales.total; return [t.orders, t.sales_total, t.due_unpaid]; };
    const [orders, total] = await sale();
    const order = await delivery();
    await putIn(order);
    const once = [orders + 1, (Number(total) + 330).toFixed(2)];
    expect(await sale()).toEqual([...once, '330.00']);
    expect((await pay('Cashier', order)).statusCode).toBe(201);
    expect(await sale()).toEqual([...once, '0.00']);
    const slip = await handOver([order]);
    expect(await sale()).toEqual([...once, '0.00']);
    expect((await receipt('Cashier', [handoverOf(slip, order)], '0.00')).statusCode).toBe(201);
    expect(await sale()).toEqual([...once, '0.00']);
  });

  it('an order that was just put in Due while another action waited for it: a clean 409; one that just went with a rider: Due still works', async () => {
    const held = async (sql: string, params: unknown[], act: () => Promise<{ statusCode: number; json: () => Json }>) => {
      const client = await h.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql, params);
        const waiting = act();
        await sleep(400);
        await client.query('COMMIT');
        return answer(await waiting);
      } finally { client.release(); }
    };
    const mark = `WITH o AS (SELECT id FROM pos_order WHERE id = $1 FOR UPDATE)
      INSERT INTO pos_order_due (id, branch_id, order_id, customer_name, marked_by) SELECT gen_random_uuid(), 'branch-main', o.id, 'X', $2 FROM o`;
    const by = h.users.Cashier!.id;
    const refused = { status: 409, error: 'ORDER_IS_DUE' };
    const [x, y, z] = [await delivery(), await delivery(), await delivery()];
    expect(await held(mark, [x.id, by], () => send('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [x.id], confirm_not_ready: true }))).toEqual(refused);
    const version = await h.menuVersion();
    expect(await held(mark, [y.id, by], () => send('Cashier', `/api/pos/orders/${y.id}/lines`, { menu_version: version, expected_batch_total: '300.00', lines: mango() }))).toEqual(refused);
    expect(await held(mark, [z.id, by], () => h.call('Manager', 'PUT', `/api/pos/orders/${z.id}/delivery-charge`, { delivery_charge: '0', expected_delivery_charge: '0', reason: 'Regular customer' }))).toEqual(refused);
    for (const order of [x, y, z]) expect((await pay('Cashier', order)).statusCode).toBe(201);
    for (let i = 0; i < 6; i += 1) {
      const order = await delivery();
      const [out1, d] = await Promise.all([send('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], confirm_not_ready: true }), due('Cashier2', order)]);
      expect([[201, 200], [409, 200]]).toContainEqual([out1.statusCode, d.statusCode]);
      expect((await pay('Cashier', order)).statusCode).toBe(201);
    }
    expect(await riderRow()).toMatchObject({ outstanding: '0.00' });
  });

  it('races: Due against payment, against the rider\'s receipt and against a second press end in one clean state', async () => {
    for (let i = 0; i < 4; i += 1) {
      const order = await takeaway({ customer_name: 'Race' });
      const [d, p] = await Promise.all([due('Cashier', order), pay('Cashier2', order)]);
      expect(p.statusCode).toBe(201);
      expect([200, 409]).toContain(d.statusCode);
      const twice = await takeaway({ customer_name: 'Race' });
      const both = await Promise.all([due('Cashier', twice), due('Cashier2', twice)]);
      expect(both.map(r => r.statusCode)).toEqual([200, 200]);
      expect(await auditOf(twice)).toHaveLength(1);
      await pay('Cashier', twice);
      const out1 = await delivery();
      const slip = await handOver([out1]);
      const [r, q] = await Promise.all([receipt('Cashier', [handoverOf(slip, out1)], '330.00'), due('Cashier2', out1)]);
      expect([r.statusCode, q.statusCode].sort()).toEqual([r.statusCode === 201 ? 201 : 200, 409].sort());
      if (q.statusCode === 200) await pay('Cashier', out1);
    }
    expect(await riderRow()).toMatchObject({ outstanding: '0.00' });
  });
});

describe('over the day close (PKQ-378)', () => {
  const o = {} as Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', Json>;
  let slip: Json;
  const close = (id: string, confirm?: Json) => h.call('Manager', 'POST', `/api/pos/days/${id}/close`, confirm ? { riders_out_confirm: confirm } : {});
  const reports = async (id: string) => (await s.get(`/api/pos/reports/day?day_id=${id}`)).sales.total as Json;
  const zOf = async (from: string, to = from) => Object.fromEntries(((await s.get(`/api/pos/reports/z?from=${from}&to=${to}`)).payments as Json[]).map(x => [x.kind === 'METHOD' ? x.method_kind : x.kind, x.amount]));
  let dayOne: Json;

  it('an unpaid order still blocks the close, a Due order does not; it must be Done', async () => {
    o.A = await takeaway({ customer_name: 'Hina Shah' });
    o.B = await delivery();
    o.C = await delivery();
    o.D = await takeaway({ customer_name: 'Pak Traders' });
    o.E = await delivery();
    o.F = await takeaway({ customer_name: 'Rana Store' });
    await putIn(o.F);
    slip = await handOver([o.B, o.C, o.E]);
    await putIn(o.A);
    await putIn(o.B);
    const day = days[0]!;
    const unfinished = await close(day);
    expect(answer(unfinished)).toEqual({ status: 409, error: 'DAY_HAS_OPEN_ORDERS' });
    for (const x of await a.rows(`SELECT id FROM pos_order WHERE business_day_id = $1 AND kitchen_status <> 'DONE'`, [day])) {
      await h.ok('Owner', 'POST', `/api/pos/orders/${x.id}/done`, { confirm_not_ready: true }, 200);
    }
    const confirm = (await s.get('/api/pos/start')).day_close?.riders_out?.confirm ?? (await close(day)).json().blockers.riders_out.confirm;
    const blocked = await close(day, confirm);
    expect(answer(blocked)).toEqual({ status: 409, error: 'DAY_HAS_UNPAID_ORDERS' });
    expect(blocked.json().blockers.unpaid_orders.orders.map((x: Json) => x.id)).toEqual([o.D.id]);
    expect(blocked.json().blockers.due_orders).toEqual({ count: 3, amount: '990.00' });
    await putIn(o.D);
    for (const who of ['Cashier', 'Cashier2']) await a.closeShift(who);
    // The guard says the same without the API: with D taken out of Due by SQL the day does not close.
    await a.asOwner(async q => {
      await q('SET LOCAL session_replication_role = origin');
      await q(`UPDATE pos_order_due SET removed_by = marked_by WHERE order_id = $1`, [o.D.id]);
      await expect(q(`UPDATE pos_business_day SET status = 'CLOSED', closed_by = opened_by WHERE id = $1`, [day])).rejects.toThrow(/unpaid orders/);
    }, false);
    expect((await close(day, confirm)).statusCode).toBe(200);
    await a.moveDay(day, addDays(today, -2));
    dayOne = await reports(day);
    expect(dayOne).toMatchObject({ due_unpaid: '1320.00', with_rider_unpaid: '660.00' });
    expect(await zOf(addDays(today, -2))).toMatchObject({ DUE: '1320.00', WITH_RIDER: '660.00' });
    expect((await listed()).size).toBe(6);
  });

  it('day 2: paid into the drawer of whoever takes it; cancelled; the rider\'s old bill put in Due; no way out of Due', async () => {
    // No day open: neither pay nor take out.
    expect(answer(await out('Cashier', o.A))).toEqual({ status: 409, error: 'ORDER_DAY_CLOSED' });
    expect((await pay('Cashier2', o.A)).statusCode).toBe(409);
    days.push((await s.post('Owner', '/api/pos/days/start', {})).json().id);
    await f.openShift('Cashier2', m.counter2, '100');
    expect(answer(await out('Cashier', o.A))).toEqual({ status: 409, error: 'ORDER_DAY_CLOSED' });
    const same = key();
    const paid = await f.payLater('Cashier2', o.A.id, f.payment('330.00', [f.cash('330.00', '500.00')]), same);
    expect(paid.statusCode).toBe(201);
    expect((await f.payLater('Cashier2', o.A.id, f.payment('330.00', [f.cash('330.00', '500.00')]), same)).json().bill.id).toBe(paid.json().bill.id);
    expect(answer(await pay('Cashier2', o.A))).toEqual({ status: 409, error: 'ORDER_ALREADY_PAID' });
    expect((await pay('Cashier2', o.B)).statusCode).toBe(201);
    expect(await drawer('Cashier2')).toBe('760.00');
    expect((await cancelWhole(o.D, { food_came_back: false })).statusCode).toBe(201);
    const c = await putIn(o.C, {}, 'Cashier2');
    expect(c.payment_state).toBe('UNPAID');
    expect(await riderRow()).toMatchObject({ outstanding: '330.00' });
    expect(answer(await out('Cashier2', o.C))).toEqual({ status: 409, error: 'ORDER_DAY_CLOSED' });
    expect((await listed()).get(o.C.id)).toMatchObject({ due: '330.00', due_by_name: 'Cashier2 Person' });
    // Of a closed day also by SQL.
    await expect(h.runtime.query('UPDATE pos_order_due SET removed_by = $2 WHERE order_id = $1', [o.F.id, h.users.Cashier!.id])).rejects.toThrow(/ORDER_DAY_CLOSED/);
    // On credit over the limit, with a Manager's approval.
    const debtor = await f.customer({ credit_limit: '100' });
    const asked = await f.payLater('Cashier2', o.F.id, f.payment('330.00', [f.credit('330.00', debtor.id)], { credit_over_limit: 'REQUEST_APPROVAL' }));
    expect(asked.statusCode).toBe(202);
    await h.ok('Manager', 'POST', `/api/pos/credit-requests/${asked.json().credit_request.id}/decision`, { decision: 'APPROVE' }, 200);
    expect((await listed()).has(o.F.id)).toBe(false);
    expect((await f.customerRow(debtor.id)).outstanding).toBe('330.00');
    const day = days[1]!;
    await a.closeDay(day, ['Cashier2']);
    await a.moveDay(day, addDays(today, -1));
    expect(await reports(day)).toMatchObject({ orders: 0, sales_total: '0.00', due_unpaid: '0.00' });
    // Day 1 reads the same after day 2: the sale is counted once, in the order's day.
    expect(await reports(days[0]!)).toEqual(dayOne);
    expect(await zOf(addDays(today, -1))).toMatchObject({ CASH: '660.00', CREDIT: '330.00', EARLIER_ORDERS: '-990.00' });
    // Both days together: received, cancelled later, still due, still with the rider.
    const z = await zOf(addDays(today, -2), addDays(today, -1));
    expect(z).toMatchObject({ DUE: '330.00', WITH_RIDER: '330.00', CANCELLED_LATER: '330.00' });
    expect(z).not.toHaveProperty('EARLIER_ORDERS');
    const sum = (Object.values(z) as string[]).reduce((n, x) => n + Number(x), 0);
    expect(sum).toBeCloseTo(Number(dayOne.sales_total), 2);
    for (const by of ['day', 'order_type']) {
      const list = await s.get(`/api/pos/reports/sales?from=${addDays(today, -2)}&to=${addDays(today, -1)}&by=${by}`);
      expect(list.total ?? list.totals).toMatchObject({ due: '330.00' });
    }
  });

  it('a third day: the payment still goes to that day\'s shift', async () => {
    days.push((await s.post('Owner', '/api/pos/days/start', {})).json().id);
    await f.openShift('Cashier', m.counter, '0');
    expect((await pay('Cashier', o.C)).statusCode).toBe(201);
    expect((await receipt('Cashier', [handoverOf(slip, o.E)], '330.00')).statusCode).toBe(201);
    expect(await drawer('Cashier')).toBe('660.00');
    expect((await listed()).size).toBe(0);
    await a.closeDay(days[2]!, ['Cashier']);
  });

  it('the books: both days post balanced, the customer (not the rider) owes a Due order, nothing is left after its payment', async () => {
    const start = `${addDays(`${addDays(today, -2).slice(0, 8)}01`, -1).slice(0, 8)}01`;
    await s.post('Owner', '/api/accounts/setup', { start_date: start });
    await a.saveOpening({ 1110: '1000' });
    expect(await a.run()).toMatchObject({ posted: 3 });
    const one = await a.perAccount(0);
    expect(one['1240']).toEqual([1320, 0]);
    expect(one['1140']![0] - one['1140']![1]).toBe(660);
    const two = await a.perAccount(1);
    // A and B paid (660), F on credit (330), C from the rider to Due (330), D cancelled (330).
    expect(two['1240']).toEqual([330, 1320]);
    expect(two['1210']).toEqual([330, 0]);
    expect(two['1140']).toEqual([0, 330]);
    expect(two['1010']![0]).toBeGreaterThanOrEqual(660);
    expect((await a.perAccount(2))['1240']).toEqual([0, 330]);
    for (const index of [0, 1, 2]) {
      const lines = await a.entryLines(index);
      expect(lines.reduce((sum, x) => sum + Math.round((x.debit - x.credit) * 100), 0)).toBe(0);
    }
    for (const date of new Set([addDays(today, -2), addDays(today, -1), today].map(x => x.slice(0, 7)))) {
      expect((await a.checks(`${date}-01`))).toMatchObject({ differences: 0 });
    }
    // Joined with Mahir 10.4b (month close): the days with Due orders count as posted and leave nothing waiting; only the calendar holds the lock.
    const months = (await h.admin.query<{ id: string }>(`SELECT id FROM acc_month WHERE branch_id = 'branch-main' AND start_date <= $2::date AND end_date >= $1::date ORDER BY start_date`,
      [addDays(today, -2), today])).rows;
    expect(months.length).toBeGreaterThan(0);
    for (const month of months) {
      const preview = await s.get(`/api/accounts/months/${month.id}/close-preview`, 'Owner');
      expect(preview).toMatchObject({ waiting_entries: 0, unposted_days: [], unposted_events: [] });
      expect((preview.blocked_by as string[]).filter(x => !['MONTH_NOT_OVER', 'EARLIER_MONTH_OPEN'].includes(x))).toEqual([]);
    }
  });
});

describe('the opening balances take the Due orders over', () => {
  const s2 = salesDays('uic7b');
  const b = accountsDays(s2.h, s2.f, index => s2.days[index]!);
  afterAll(async () => { await s2.h.tearDown(); });

  it('a Due order of before the books: its own line, and 0 after it is paid', async () => {
    await s2.h.setUp();
    await s2.h.addUser('Manager', 'MANAGER');
    await s2.h.addUser('Cashier', 'CASHIER');
    const { m: menu } = await s2.f.setUpMenu();
    s2.days.push((await s2.get('/api/pos/start', 'Owner')).day.id);
    const order = await s2.f.send('Cashier', s2.f.takeaway([ITEM(menu.mango.size, 1, '300.00')], '300.00', menu.counter, { customer_name: 'Hina Shah' }));
    await s2.h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/due`, {}, 200);
    await b.closeDay(s2.days[0]!, []);
    const start = `${today.slice(0, 8)}01`;
    await b.moveDay(s2.days[0]!, addDays(start, -1));
    // The cut-off is the last close before the start day.
    await s2.post('Owner', '/api/accounts/setup', { start_date: start });
    const preview = await s2.get('/api/accounts/opening-balances/preview', 'Owner');
    expect(preview.software_rows.find((x: Json) => x.account.code === '1240')).toMatchObject({ debit: '300.00', credit: '0.00', parts: [] });
    expect(preview.typed_accounts.some((x: Json) => x.code === '1240')).toBe(false);
    await b.saveOpening();
    s2.days.push((await s2.post('Owner', '/api/pos/days/start', {})).json().id);
    await s2.f.openShift('Cashier', menu.counter, '0');
    expect((await s2.f.payLater('Cashier', order.id, s2.f.payment('300.00', [s2.f.cash('300.00')]))).statusCode).toBe(201);
    await b.closeDay(s2.days[1]!, ['Cashier']);
    await b.run();
    expect((await b.perAccount(1))['1240']).toEqual([0, 300]);
    expect(await b.checks(start)).toMatchObject({ differences: 0 });
  }, 120_000);
});

it('a TEMP table of the same name does not hide a Due order from the guards', async () => {
  const names = await a.rows(`SELECT proname FROM pg_proc WHERE pronamespace = (SELECT relnamespace FROM pg_class WHERE oid = 'pos_order_due'::regclass)
    AND proname IN ('pos_order_is_due', 'pos_guard_order_due', 'pos_guard_handover_to_due', 'pos_order_due_ends_handover', 'pos_guard_order_not_due')
    AND EXISTS (SELECT 1 FROM unnest(proconfig) c WHERE c LIKE 'search_path=%, pg_temp')`);
  expect(names).toHaveLength(5);
});

describe('two tax rates (Mahir 11.3)', () => {
  const s3 = salesDays('uic7c');
  const c = accountsDays(s3.h, s3.f, index => s3.days[index]!);
  afterAll(async () => { await s3.h.tearDown(); });

  it('put in Due at the cash total, paid by card on a later day at the digital rate: every rupee once in the report and the books', async () => {
    const { h: h3, f: f3 } = s3;
    await h3.setUp();
    await h3.addUser('Manager', 'MANAGER');
    await h3.addUser('Cashier', 'CASHIER');
    const { m: menu } = await f3.setUpMenu();
    s3.days.push((await s3.get('/api/pos/start', 'Owner')).day.id);
    const tax = (digital_rate: string) => ({ tax: { mode: 'EXCLUSIVE', rate: '10', digital_rate, label: 'GST' }, receipt_header: null, receipt_footer: null });
    await h3.ok('Owner', 'PUT', '/api/pos/bill-settings', tax('5'));
    const sent = () => f3.send('Cashier', f3.takeaway([ITEM(menu.mango.size, 1, '300.00')], '300.00', menu.counter, { customer_name: 'Hina Shah' }));
    const [card, cash] = [await sent(), await sent()];
    for (const order of [card, cash]) await h3.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/due`, {}, 200);
    // Neither rate moves, nor which payment carries which.
    const locked = await h3.call('Owner', 'PUT', '/api/pos/bill-settings', tax('6'));
    expect(answer(locked)).toEqual({ status: 409, error: 'TAX_LOCKED_DUE_ORDERS' });
    const method = f3.card('1').method_id;
    expect(answer(await h3.call('Owner', 'PUT', '/api/pos/bill-settings', { ...tax('5'), method_groups: [{ method_id: method, tax_group: 'CASH' }] }))).toEqual({ status: 409, error: 'TAX_LOCKED_DUE_ORDERS' });
    await expect(h3.admin.query(`UPDATE pos_payment_method SET tax_group = 'CASH' WHERE id = $1`, [method])).rejects.toThrow(/tax setting cannot change/);
    // The dashboard of the open day names it, and its lines add up to the sale.
    const { sales } = await s3.get('/api/dashboard', 'Owner');
    expect(sales.payments.find((x: Json) => x.kind === 'DUE')).toMatchObject({ amount: '660.00' });
    expect(sales.payments.reduce((n: number, x: Json) => n + Number(x.amount), 0)).toBe(Number(sales.total));
    await c.closeDay(s3.days[0]!, []);
    await c.moveDay(s3.days[0]!, addDays(today, -1));

    s3.days.push((await s3.post('Owner', '/api/pos/days/start', {})).json().id);
    await f3.openShift('Cashier', menu.counter, '0');
    // The card takes the digital total only; cash the other.
    expect((await f3.payLater('Cashier', card.id, f3.payment('330.00', [f3.card('330.00', 'A1')]))).statusCode).toBe(409);
    expect((await f3.payLater('Cashier', card.id, f3.payment('315.00', [f3.card('315.00', 'A1')]))).statusCode).toBe(201);
    expect((await f3.payLater('Cashier', cash.id, f3.payment('330.00', [f3.cash('330.00')]))).statusCode).toBe(201);
    await c.closeDay(s3.days[1]!, ['Cashier']);

    const z = await s3.get(`/api/pos/reports/z?from=${addDays(today, -1)}&to=${today}`);
    const money = Object.fromEntries((z.payments as Json[]).map(x => [x.kind === 'METHOD' ? x.method_kind : x.kind, x.amount]));
    expect(money).toMatchObject({ CARD: '315.00', CASH: '330.00', TAX_DIFFERENCE: '15.00' });
    expect(z.total).toMatchObject({ sale: '660.00', tax: '60.00' });
    expect(z.slip_tax_difference).toBe('15.00');
    expect((Object.values(money) as string[]).reduce((n, x) => n + Number(x), 0)).toBe(660);

    const start = `${addDays(`${today.slice(0, 8)}01`, -1).slice(0, 8)}01`;
    await s3.post('Owner', '/api/accounts/setup', { start_date: start });
    await c.saveOpening({ 1110: '1000' });
    await c.run();
    expect((await c.perAccount(0))['1240']).toEqual([660, 0]);
    const two = await c.perAccount(1);
    expect(two['1240']![1] - two['1240']![0]).toBe(660);
    for (const month of new Set([addDays(today, -1), today].map(x => x.slice(0, 7)))) expect(await c.checks(`${month}-01`)).toMatchObject({ differences: 0 });
  }, 120_000);
});
