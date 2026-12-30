import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { CSV_COLUMNS } from '../../src/pos/domain/report-csv.js';

/**
 * Fix "a cancellation written while the business day closes" (docs/engineering/fix-cancel-at-day-close-contract.md; PKQ-356)
 * on real PostgreSQL through the API as the runtime role. A gate (a lock of the schema owner's own connection) holds one
 * request at a known statement, so both transactions are really open at the same time; the waits are read from PostgreSQL
 * (pg_blocking_pids), never guessed from a pause.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Answer = Awaited<ReturnType<typeof h.call>>;

const h = createHarness('canclose');
const f = pos3(h);
let m: Menu;
let dayId: string;

const post = (who: string, url: string, body: unknown) => h.call(who, 'POST', url, body, { 'idempotency-key': key() });
const get = async (url: string): Promise<Json> => (await h.ok('Manager', 'GET', url)).json();
async function made(who: string, url: string, body: unknown, status = 201): Promise<Json> {
  const answer = await post(who, url, body);
  if (answer.statusCode !== status) throw new Error(`${url}: ${answer.statusCode} ${answer.body}`);
  return answer.json();
}
const cancel = (order: string, body: Json, who = 'Manager') => post(who, `/api/pos/orders/${order}/cancellations`, { reason: 'Customer refused', ...body });
const wholeBody = (cameBack: boolean) => ({ scope: 'ORDER', expected_amount: '600', food_came_back: cameBack });

/** Two mangoes (600.00) out unpaid with a rider of its own. */
async function out(discounted = false): Promise<Json> {
  const order = await f.send('Cashier', f.delivery([ITEM(m.mango.size, 2, '600.00')], '600.00'));
  if (discounted) await made('Manager', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'PERCENT', value: '10', reason: 'Regular customer', expected_amount: '60' });
  const rider = await made('Manager', '/api/pos/riders', { name: uniq('Rider'), phone: '0300 1112224' });
  await made('Cashier', `/api/pos/riders/${rider.id}/handovers`, { order_ids: [order.id], change_amount: '0', confirm_not_ready: true });
  return { ...order, rider: rider.id };
}
/** A cooked item cancelled: the open day keeps one spare, so its close draws the live cursor (wasteDaySpares). */
async function spare() {
  const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 1, '300.00')], '300.00'));
  await h.ok('Owner', 'POST', `/api/kds/tickets/${order.tickets[0].id}/ready`, { line_ids: [order.lines[0].id] }, 200);
  expect((await cancel(order.id, { scope: 'ORDER', expected_amount: '300' })).statusCode).toBe(201);
}

const close = (confirm?: unknown) => h.call('Manager', 'POST', `/api/pos/days/${dayId}/close`, confirm ? { riders_out_confirm: confirm } : {});
/** The confirmation of what is out with riders now, as the close dialog shows it. */
async function confirmNow(): Promise<unknown> {
  const answer = await close();
  expect([answer.statusCode, answer.json().error]).toEqual([409, 'DAY_HAS_RIDERS_OUT']);
  return answer.json().blockers.riders_out.confirm;
}
/** The day report and its CSV, without the clock of the answer itself. */
async function answers(id = dayId): Promise<{ report: Json; csv: string }> {
  const texts: string[] = [];
  for (const section of Object.keys(CSV_COLUMNS)) texts.push((await h.ok('Manager', 'GET', `/api/pos/reports/day.csv?day_id=${id}&section=${section}`)).body);
  return { report: { ...await get(`/api/pos/reports/day?day_id=${id}`), server_time: null }, csv: texts.join('\n') };
}
/** created_at of the order's cancellation against closed_at of the day, by PostgreSQL to the microsecond. */
async function moment(orderId: string): Promise<string> {
  return (await h.admin.query(
    `SELECT CASE WHEN c.created_at <= d.closed_at THEN 'BEFORE THE CLOSE' ELSE 'AFTER THE CLOSE' END AS moment
     FROM pos_cancellation c, pos_business_day d WHERE c.order_id = $1 AND d.id = $2 ORDER BY c.created_at DESC LIMIT 1`, [orderId, dayId])).rows[0].moment;
}
const cancelledIn = (x: { report: Json }, order: Json) => (x.report.actions.cancellations as Json[]).some(c => c.order_number === order.order_number);

/** The backend that waits for `pid`, or null when `until` settles first. */
async function waiterOf(pid: number, until: Promise<unknown> = new Promise(() => undefined)): Promise<number | null> {
  let settled = false;
  void until.then(() => { settled = true; }, () => { settled = true; });
  for (let i = 0; i < 4000 && !settled; i += 1) {
    const found = (await h.admin.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) ORDER BY pid LIMIT 1', [pid])).rows[0];
    if (found) return found.pid as number;
    await sleep(3);
  }
  if (!settled) throw new Error(`nobody waits for ${pid}`);
  return null;
}
/** A lock of the schema owner: the request that needs it stops there. */
async function gate(sql: string, params: unknown[] = []) {
  const client = await h.admin.connect();
  await client.query('BEGIN');
  await client.query(sql, params);
  const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
  return { pid, open: async () => { await client.query('COMMIT'); client.release(); } };
}
/** The live cursor: a cancellation draws it last, after every row it writes (created_at stamped, nothing committed). */
const CURSOR = `SELECT 1 FROM data_change_cursor WHERE branch_id = 'branch-main' FOR UPDATE`;

/** The request held just before its commit; the day closed meanwhile. `first`: what the close did while it was held. */
async function heldAcrossClose(request: () => Promise<Answer>, confirm?: unknown) {
  const held = await gate(CURSOR);
  const asking = request();
  const pid = (await waiterOf(held.pid, asking))!;
  expect(pid).not.toBeNull();
  const closing = close(confirm).then(async answer => ({ answer, atClose: answer.statusCode === 200 ? await answers() : null }));
  const first = await waiterOf(pid, closing) === null ? 'ANSWERED' : 'WAITED';
  await held.open();
  const [asked, { answer, atClose }] = await Promise.all([asking, closing]);
  return { first, asked, closed: answer, atClose, after: await answers() };
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  dayId = (await get('/api/pos/start')).day.id;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

/** Every test starts in an open day of its own, with nothing left of the one before. */
beforeEach(async () => {
  const open = (await get('/api/pos/start')).day;
  if (open) {
    dayId = open.id;
    const first = await close();
    if (first.statusCode !== 200) expect((await close(first.json().blockers.riders_out.confirm)).statusCode).toBe(200);
  }
  dayId = (await made('Owner', '/api/pos/days/start', {})).id;
});

describe('AC-1: a cancellation held open across the day close', () => {
  /** The cancellation commits first and the close counts it; from the close on the day answers the same, byte for byte. */
  function counted(x: Awaited<ReturnType<typeof heldAcrossClose>>, status: number) {
    expect([x.asked.statusCode, x.closed.statusCode]).toEqual([status, 200]);
    expect(x.after).toEqual(x.atClose);
    expect(x.first).toBe('WAITED');
  }

  it('the whole order out with a rider, with a discount', async () => {
    const order = await out(true);
    const x = await heldAcrossClose(() => cancel(order.id, wholeBody(false)), await confirmNow());
    counted(x, 201);
    expect([await moment(order.id), cancelledIn(x.after, order), x.after.report.actions.totals.discounts]).toEqual(['BEFORE THE CLOSE', true, '0.00']);
  });

  it('a line: the last one left of an order', async () => {
    const order = await f.send('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'));
    const line = (quantity: number) => ({ scope: 'LINES', lines: [{ line_id: order.lines[0].id, quantity }], expected_amount: `${300 * quantity}` });
    expect((await cancel(order.id, line(1))).statusCode).toBe(201);
    const x = await heldAcrossClose(() => cancel(order.id, line(1)));
    counted(x, 201);
    expect([await moment(order.id), cancelledIn(x.after, order)]).toEqual(['BEFORE THE CLOSE', true]);
  });

  it('by approval: asked by the Cashier, the Manager approves', async () => {
    const order = await out();
    const confirm = await confirmNow();
    const asked = (await cancel(order.id, wholeBody(false), 'Cashier')).json();
    const x = await heldAcrossClose(() => post('Manager', `/api/pos/approval-requests/${asked.approval_request.id}/decision`, { decision: 'APPROVE' }), confirm);
    counted(x, 200);
    expect([await moment(order.id), cancelledIn(x.after, order)]).toEqual(['BEFORE THE CLOSE', true]);
  });

  it('with a refund of a paid order', async () => {
    await f.openShift('Cashier', m.counter, '0');
    const { bill, order } = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'), f.payment('600.00', [f.card('600.00', 'A1')]));
    await h.ok('Owner', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    await f.closeOwnShift('Cashier');
    const part = (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1', [bill.id])).rows[0].id as string;
    const x = await heldAcrossClose(() => post('Manager', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: part, amount: '600', reference: 'R1' }],
      reason: 'Returned', expected_refundable: '600', cancel: { scope: 'ORDER', food_came_back: false } }));
    counted(x, 201);
    expect([await moment(order.id), x.after.report.actions.refunds.length]).toEqual(['BEFORE THE CLOSE', 1]);
  });
});

describe('AC-2: the close is first, the cancellation comes while it is open', () => {
  /** The close held at `sql`; the cancellation comes; the gate opens once it waits for the close or has answered. */
  async function comesDuringClose(sql: string, request: () => Promise<Answer>) {
    const confirm = await confirmNow();
    const held = await gate(sql);
    const closing = close(confirm);
    const pid = (await waiterOf(held.pid, closing))!;
    expect(pid).not.toBeNull();
    const asking = request();
    const first = await waiterOf(pid, asking) === null ? 'ANSWERED' : 'WAITED';
    await held.open();
    const [closed, asked] = await Promise.all([closing, asking]);
    expect(closed.statusCode).toBe(200);
    return { first, asked };
  }

  it.each([['did not come back', false], ['came back', true]])('the close holds the day and has not stamped closed_at yet (the food %s): the cancellation is after it', async (_, cameBack) => {
    await spare();
    const order = await out(true);
    const x = await comesDuringClose(CURSOR, () => cancel(order.id, wholeBody(cameBack)));
    expect(x.asked.statusCode).toBe(201);
    const after = await answers();
    expect([await moment(order.id), cancelledIn(after, order)]).toEqual(['AFTER THE CLOSE', false]);
    expect([after.report.sales.total.discounts, after.report.actions.totals.discounts]).toEqual(['60.00', '60.00']);
    // No day is open any more: no spare is kept (as today for a day already closed).
    expect(await h.count(`SELECT count(*)::int AS n FROM pos_spare s JOIN pos_cancellation_line l ON l.id = s.cancellation_line_id
      JOIN pos_cancellation c ON c.id = l.cancellation_id WHERE c.order_id = $1`, [order.id])).toBe(0);
  });

  it('the close has stamped closed_at and is not committed: the same', async () => {
    const order = await out();
    const x = await comesDuringClose('LOCK TABLE pos_order_audit IN SHARE MODE', () => cancel(order.id, wholeBody(false)));
    expect([x.asked.statusCode, await moment(order.id), cancelledIn(await answers(), order)]).toEqual([201, 'AFTER THE CLOSE', false]);
    expect(x.first).toBe('WAITED');
  });

  it('a refund with a cancellation gets the answer of a closed day (409 NO_OPEN_DAY)', async () => {
    await f.openShift('Cashier', m.counter, '0');
    const { bill, order } = await f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00'), f.payment('600.00', [f.card('600.00', 'A1')]));
    await h.ok('Owner', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
    await f.closeOwnShift('Cashier');
    await out();
    const part = (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1', [bill.id])).rows[0].id as string;
    const x = await comesDuringClose('LOCK TABLE pos_order_audit IN SHARE MODE', () => post('Manager', `/api/pos/bills/${bill.id}/refunds`, {
      parts: [{ payment_id: part, amount: '600', reference: 'R1' }], reason: 'Returned', expected_refundable: '600', cancel: { scope: 'ORDER', food_came_back: false } }));
    expect([x.asked.statusCode, x.asked.json().error]).toEqual([409, 'NO_OPEN_DAY']);
  });
});

describe('AC-4: no day is open', () => {
  it('an unpaid order of the closed day, out with a rider, is cancelled as before; no spare, the closed day stays as it was', async () => {
    const [first, second] = [await out(), await out()];
    expect((await close(await confirmNow())).statusCode).toBe(200);
    const before = await answers();
    expect((await cancel(first.id, wholeBody(true))).json().cancellation).toMatchObject({ scope: 'ORDER', amount: '600.00' });
    expect((await cancel(second.id, wholeBody(false))).statusCode).toBe(201);
    expect(await h.count('SELECT count(*)::int AS n FROM pos_spare WHERE business_day_id = $1', [dayId])).toBe(0);
    expect(await answers()).toEqual(before);
  });
});

describe('two cancellations at once', () => {
  it('the day is shared: one held with the day in its hands (it waits for its rider) does not stop another', async () => {
    const [slow, quick] = [await out(), await out()];
    const held = await gate('SELECT 1 FROM pos_rider WHERE id = $1 FOR UPDATE', [slow.rider]);
    const asking = cancel(slow.id, wholeBody(false));
    expect(await waiterOf(held.pid, asking)).not.toBeNull();
    expect((await cancel(quick.id, wholeBody(true))).statusCode).toBe(201);
    await held.open();
    expect((await asking).statusCode).toBe(201);
  });
});
