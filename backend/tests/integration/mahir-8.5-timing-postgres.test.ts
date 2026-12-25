import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LATE_NOTE, LIMITS_NOTE, MINUTES_NOTE } from '../../src/pos/domain/order-times.js';
import { timingReport } from '../../src/pos/persistence/order-times-store.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md 5, AC-2 to AC-6, AC-8): "Kitchen aur delivery ka
 * waqt" and the two limits on real PostgreSQL. The orders are made through the API on one open business day; their
 * stored times are then set to known moments (the API cannot write a time), and every figure is compared with a model
 * worked out here from those same moments.
 */
const h = createHarness('mahir85t');
const f = pos3(h);
let m: Menu;
const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const ONE = `from=${today}&to=${today}`;
const get = async (url: string, who = 'Manager'): Promise<Json> => (await h.ok(who, 'GET', url)).json();
const timing = (view: string, more = '', who = 'Manager') => get(`/api/pos/reports/timing?view=${view}&${ONE}${more}`, who);
const post = (who: string, url: string, body: unknown, status = 201) => h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() });

/** The schema owner, past the guards: the API writes "now" only. */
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

/* ---------- the model ---------- */

/** Seconds after the day's midnight (Asia/Karachi); 24 h and more = after its midnight. */
const clock = (text: string) => { const [hours, minutes, seconds = '0'] = text.split(':'); return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds); };
interface Spec {
  name: string; type: 'TAKEAWAY' | 'DINE_IN' | 'DELIVERY'; written: string; ready?: string; given?: string; door?: string;
  area?: 'near' | 'far'; rider?: 'one' | 'two'; cancelled?: boolean;
  /** department -> [arrived, ready] of its ticket; without it every ticket has the order's own times. */
  tickets?: Record<string, [string, string | null]>;
}
interface Made extends Spec { id: string; number: number; ticketList: { department: string; taken: number | null; readyAt: number | null }[] }
const made: Made[] = [];
const between = (from: string | undefined, to: string | undefined) => (from !== undefined && to !== undefined && clock(to) >= clock(from) ? clock(to) - clock(from) : null);
const stages = (x: Spec) => ({
  kitchen: between(x.written, x.ready), wait: between(x.ready, x.given), road: between(x.given, x.door),
  total: x.type === 'DELIVERY' ? between(x.written, x.door) : between(x.written, x.given),
});
const floorMinutes = (seconds: number) => Math.floor(seconds / 60);
const timed = (list: (number | null)[]) => list.filter((x): x is number => x !== null);
const averageOf = (list: (number | null)[]) => { const t = timed(list); return t.length === 0 ? null : floorMinutes(t.reduce((a, b) => a + b, 0) / t.length); };
const longestOf = (list: (number | null)[]) => { const t = timed(list); return t.length === 0 ? null : floorMinutes(Math.max(...t)); };
const bandOf = (seconds: number) => { const index = [10, 20, 30, 40, 50].findIndex(edge => floorMinutes(seconds) <= edge); return index === -1 ? 5 : index; };
const bandsOf = (list: (number | null)[]) => Array.from({ length: 6 }, (_, band) => timed(list).filter(x => bandOf(x) === band).length);
const percent = (part: number, whole: number) => (whole === 0 ? null : (Math.round((part * 1000) / whole) / 10).toFixed(1));
const counted = (type?: string) => made.filter(x => !x.cancelled && (type === undefined || x.type === type));

/* ---------- the orders ---------- */

const SPECS: Spec[] = [
  // T-2, T-4: 10 min 59 s is 10 minutes and in the first band; 11 min 00 s is in the second.
  { name: 'T1', type: 'TAKEAWAY', written: '12:00:00', ready: '12:10:59', given: '12:13:58' },
  { name: 'T2', type: 'TAKEAWAY', written: '12:00:00', ready: '12:11:00', given: '12:12:59' },
  // Ready never pressed (the order is still in the kitchen); and a Ready before the order was written: no kitchen time.
  { name: 'T3', type: 'TAKEAWAY', written: '12:00:00' },
  { name: 'T4', type: 'TAKEAWAY', written: '12:00:00', ready: '11:59:00' },
  { name: 'T5', type: 'TAKEAWAY', written: '12:00:00', ready: '12:40:00', given: '12:45:00', cancelled: true },
  // One of its two lines is cancelled: nothing changes.
  { name: 'T6', type: 'TAKEAWAY', written: '14:00:00', ready: '14:51:00', given: '14:53:59' },
  // T-5: one second under the kitchen limit (15) is within, the limit reached is late. D2 was given before ready: no wait.
  { name: 'D1', type: 'DINE_IN', written: '13:00:00', ready: '13:14:59', given: '13:19:58' },
  { name: 'D2', type: 'DINE_IN', written: '13:00:00', ready: '13:15:00', given: '13:10:00' },
  // A later batch: the order's own times count, each batch's ticket is its own.
  { name: 'D3', type: 'DINE_IN', written: '15:00:00', ready: '15:30:00', given: '15:31:59', tickets: { pizza: ['15:00:00', '15:12:00'], drinks: ['15:20:00', '15:30:00'] } },
  // T-5: one second under the delivery limit (40) is within; the limit reached (40 min 00 s) is late.
  { name: 'V1', type: 'DELIVERY', written: '20:00:00', ready: '20:10:00', given: '20:15:00', door: '20:39:59', area: 'near', rider: 'one' },
  { name: 'V2', type: 'DELIVERY', written: '20:00:00', ready: '20:20:00', given: '20:30:00', door: '20:40:00', area: 'near', rider: 'one' },
  // Written before midnight, delivered after it.
  { name: 'V3', type: 'DELIVERY', written: '23:50:00', ready: '24:05:00', given: '24:10:00', door: '24:50:00', area: 'far', rider: 'two' },
  // The rider's money was received (settled, at 19:30) but Delivered was never pressed: no time to the door.
  { name: 'V4', type: 'DELIVERY', written: '19:00:00', ready: '19:10:00', given: '19:12:00', area: 'far', rider: 'two' },
  // Not handed to a rider yet.
  { name: 'V5', type: 'DELIVERY', written: '19:00:00', ready: '19:05:00', area: 'far' },
  // Delivered before "given" was written: no road time, the time to the door stands.
  { name: 'V6', type: 'DELIVERY', written: '18:00:00', ready: '18:10:00', given: '18:30:00', door: '18:20:00', area: 'near', rider: 'two' },
];
/** 55 more, for the pages: 20 to 24 minutes in the kitchen, many of them the same to the second. */
const BULK: Spec[] = Array.from({ length: 55 }, (_, i) => ({ name: `B${i}`, type: 'TAKEAWAY', written: '16:00:00', ready: `16:${20 + (i % 5)}:00` }));

const ids: Record<string, string> = {};
const AT = `($2::date::timestamp + $3::interval) AT TIME ZONE 'Asia/Karachi'`;
const moment = (text: string | undefined | null) => text ?? null;

async function make(spec: Spec): Promise<void> {
  const mango = ITEM(m.mango.size, 1, '300.00');
  const pizza = ITEM(m.pizza.medium, 1, '1200.00');
  let order: Json;
  if (spec.type === 'DELIVERY') order = await f.send('Cashier', { ...f.delivery([pizza], '1200.00'), delivery_area_id: ids[spec.area!], expected_delivery_charge: '0.00' });
  else if (spec.type === 'DINE_IN') order = await f.send('Cashier', f.dineIn([pizza], '1200.00'));
  else order = await f.send('Cashier', f.takeaway(spec.name === 'T6' ? [pizza, mango] : [spec.name.startsWith('B') ? mango : pizza], spec.name === 'T6' ? '1500.00' : spec.name.startsWith('B') ? '300.00' : '1200.00'));
  if (spec.name === 'D3') {
    await post('Cashier', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '100.00', lines: [ITEM(m.pepsi.size, 1, '100.00')] });
  }
  if (spec.name === 'T6') {
    await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: order.lines.find((l: Json) => l.menu_item_size_id === m.mango.size).id, quantity: 1 }], reason: 'Customer changed', expected_amount: '300' });
  }
  if (spec.cancelled) await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1200' });
  let handover: string | null = null;
  if (spec.rider) {
    const slip = (await post('Cashier', `/api/pos/riders/${ids[spec.rider]}/handovers`, { order_ids: [order.id], confirm_not_ready: true })).json().slip;
    handover = slip.handovers[0].id as string;
    if (spec.door) await h.ok('Cashier', 'POST', `/api/pos/rider-handovers/${handover}/delivered`, {}, 200, { 'idempotency-key': key() });
    if (spec.name === 'V4') await post('Cashier', `/api/pos/riders/${ids[spec.rider]}/receipts`, { handovers: [{ handover_id: handover }], change_slip_ids: [], expected_total: '1200.00' });
  }
  // A dine-in table takes one open order: the order is closed before the next one.
  if (spec.type === 'DINE_IN') await h.ok('Owner', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);

  /* The known moments. */
  const status = spec.given ? 'DONE' : spec.ready ? 'READY' : 'IN_KITCHEN';
  await asOwner(`UPDATE pos_order SET created_at = ${AT}, ready_at = ($2::date::timestamp + $4::interval) AT TIME ZONE 'Asia/Karachi',
      done_at = ($2::date::timestamp + $5::interval) AT TIME ZONE 'Asia/Karachi', kitchen_status = $6, done_by = CASE WHEN $5::interval IS NULL THEN NULL ELSE $7::uuid END
    WHERE id = $1`, [order.id, today, spec.written, moment(spec.ready), moment(spec.given), status, h.users.Cashier!.id]);
  if (handover) {
    // Handed over ten minutes after it was written; the hand-over's own guard wants Delivered after that.
    await asOwner(`UPDATE pos_rider_handover SET due_at = ${AT} + make_interval(mins => return_minutes + 10),
      delivered_at = ($2::date::timestamp + $4::interval) AT TIME ZONE 'Asia/Karachi',
      settled_at = CASE WHEN settled_at IS NOT NULL THEN ${AT} + interval '30 minutes' END, closed_at = CASE WHEN closed_at IS NOT NULL THEN ${AT} + interval '30 minutes' END
      WHERE id = $1`, [handover, today, spec.written, moment(spec.door)]);
  }
  const tickets = (await h.admin.query(`SELECT k.id, d.name FROM kds_ticket k JOIN pos_department d ON d.id = k.department_id WHERE k.order_id = $1 ORDER BY k.batch_no, k.id`, [order.id])).rows;
  const ticketList: Made['ticketList'] = [];
  for (const ticket of tickets) {
    const department = String(ticket.name);
    const whole = (await h.admin.query(`SELECT status FROM kds_ticket WHERE id = $1`, [ticket.id])).rows[0].status === 'CANCELLED';
    const own = spec.tickets?.[department.startsWith('Pizza') ? 'pizza' : 'drinks'];
    const [arrived, ready] = own ?? [spec.written, between(spec.written, spec.ready) === null ? null : spec.ready!];
    if (whole) continue;
    await asOwner(`UPDATE kds_ticket SET created_at = ${AT}, ready_at = ($2::date::timestamp + $4::interval) AT TIME ZONE 'Asia/Karachi',
        status = CASE WHEN $4::interval IS NULL THEN 'NEW' ELSE 'READY' END, ready_by = CASE WHEN $4::interval IS NULL THEN NULL ELSE $5::uuid END WHERE id = $1`,
    [ticket.id, today, arrived, ready, h.users.Cashier!.id]);
    ticketList.push({ department, taken: between(arrived, ready ?? undefined), readyAt: ready === null ? null : clock(ready) });
  }
  made.push({ ...spec, id: order.id, number: order.order_number, ticketList });
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoReport', 'MANAGER', { overrides: [['pos.report.view', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '5000');
  ids.near = (await h.deliveryAreaFixture('0')).id;
  ids.far = (await h.deliveryAreaFixture('0')).id;
  ids.one = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Rider Aleph'), phone: '0300 1112223' })).json().id;
  ids.two = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Rider Beth'), phone: '0300 1112224' })).json().id;
  for (const spec of [...SPECS, ...BULK]) await make(spec);
}, 300_000);
afterAll(async () => { await h.tearDown(); });

const KITCHEN = 15;
const setLimits = (body: Json, who = 'Manager') => h.ok(who, 'PATCH', '/api/pos/settings', body, 200);
const byName = (name: string) => made.find(x => x.name === name)!;
const rowOf = (rows: Json[], name: string): Json | undefined => rows.find(x => x.id === byName(name).id);
/** Every page of a list. */
async function everyPage(more: string): Promise<Json[]> {
  const rows: Json[] = [];
  let cursor: string | null = null;
  do {
    const page: Json = await timing('orders', `${more}${cursor ? `&cursor=${cursor}` : ''}`);
    rows.push(...page.rows);
    cursor = page.next_cursor;
  } while (cursor !== null && rows.length < 500);
  return rows;
}

describe('AC-3, AC-6: the two limits are settings (T-5, T-9)', () => {
  const audits = async () => (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit WHERE entity_type = 'SETTING' AND action = 'UPDATE' AND branch_id = 'branch-main' ORDER BY occurred_at, id`)).rows;

  it('before anyone saves a setting: the delivery limit is 40 and the kitchen limit 15 (PKQ-229); wait and road have no limit', async () => {
    expect(await get('/api/pos/settings')).toEqual({ late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 });
    const summary = await timing('summary');
    expect(summary.limits).toEqual({ kitchen_minutes: 15, delivery_minutes: 40 });
    expect(summary.door).toMatchObject({ within: 2, over: 2, orders: 4 });
    expect(await timing('orders')).toMatchObject({ stage: 'total', over: 40, listed: 2 });
    expect(await timing('orders', '&stage=kitchen')).toMatchObject({ over: 15 });
    for (const stage of ['wait', 'road']) expect(await timing('orders', `&stage=${stage}`)).toMatchObject({ over: null, rows: [], next_cursor: null, listed: 0, longest: null, slowest: null });
  });

  it('what the setting takes: 5 to 240; empty, 4, 241, 2.5, text and an unknown key are refused; the kitchen limit as before', async () => {
    const refused = async (body: unknown) => { const x = await h.call('Manager', 'PATCH', '/api/pos/settings', body); return [x.statusCode, x.json().error]; };
    for (const body of [{ delivery_limit_minutes: null }, { delivery_limit_minutes: 4 }, { delivery_limit_minutes: 241 }, { delivery_limit_minutes: 2.5 }, { delivery_limit_minutes: '40' }, { delivery_limit_minutes: 'chalees' },
      { delivery_limit_minutes: 40, delivery_minutes: 40 }, { limit: 40 }, {}, { late_after_minutes: 0 }, { late_after_minutes: 241 }, { late_after_minutes: null }, { late_after_minutes: 2.5 }]) {
      expect([body, ...(await refused(body))]).toEqual([body, 400, 'VALIDATION_ERROR']);
    }
    // The start value sent again changes nothing: no row, no audit.
    expect((await setLimits({ delivery_limit_minutes: 40 })).json()).toEqual({ late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 });
    expect(await audits()).toEqual([]);
    expect((await setLimits({ delivery_limit_minutes: 5 })).json()).toEqual({ late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 5 });
    expect((await setLimits({ delivery_limit_minutes: 240 })).json().delivery_limit_minutes).toBe(240);
    // Nothing changed: no write, no audit row.
    expect((await setLimits({ delivery_limit_minutes: 240 })).json().delivery_limit_minutes).toBe(240);
    expect((await setLimits({ late_after_minutes: 15 })).json().late_after_minutes).toBe(15);
    expect(await audits()).toEqual([
      { before_data: { delivery_limit_minutes: 40 }, after_data: { delivery_limit_minutes: 5 } },
      { before_data: { delivery_limit_minutes: 5 }, after_data: { delivery_limit_minutes: 240 } },
    ]);
    // Two keys at once: one audit row with both; the Car Service switch as it was.
    expect((await setLimits({ late_after_minutes: 1, delivery_limit_minutes: 40 })).json()).toEqual({ late_after_minutes: 1, car_service_enabled: false, delivery_limit_minutes: 40 });
    expect((await setLimits({ car_service_enabled: true })).json()).toEqual({ late_after_minutes: 1, car_service_enabled: true, delivery_limit_minutes: 40 });
    expect((await setLimits({ late_after_minutes: 240, car_service_enabled: false })).json()).toEqual({ late_after_minutes: 240, car_service_enabled: false, delivery_limit_minutes: 40 });
    expect((await audits()).slice(2)).toEqual([
      { before_data: { late_after_minutes: 15, delivery_limit_minutes: 240 }, after_data: { late_after_minutes: 1, delivery_limit_minutes: 40 } },
      { before_data: { car_service_enabled: false }, after_data: { car_service_enabled: true } },
      { before_data: { late_after_minutes: 1, car_service_enabled: true }, after_data: { late_after_minutes: 240, car_service_enabled: false } },
    ]);
    expect(await get('/api/pos/settings')).toEqual({ late_after_minutes: 240, car_service_enabled: false, delivery_limit_minutes: 40 });
  });

  it('the database refuses a limit outside 5 to 240 and an empty one, also from the application\'s own role', async () => {
    await expect(h.runtime.query(`UPDATE pos_setting SET delivery_limit_minutes = NULL WHERE branch_id = 'branch-main'`)).rejects.toThrow(/null value in column "delivery_limit_minutes"/);
    for (const value of [4, 241, 0, -1]) {
      await expect(h.runtime.query(`UPDATE pos_setting SET delivery_limit_minutes = $1 WHERE branch_id = 'branch-main'`, [value])).rejects.toThrow(/pos_setting_delivery_limit_minutes/);
    }
    expect((await h.admin.query(`SELECT delivery_limit_minutes FROM pos_setting WHERE branch_id = 'branch-main'`)).rows[0].delivery_limit_minutes).toBe(40);
  });

  it('a changed limit: the report and the kitchen screens follow at once, for every day of the range', async () => {
    await setLimits({ late_after_minutes: 20, delivery_limit_minutes: 41 });
    expect((await timing('summary')).limits).toEqual({ kitchen_minutes: 20, delivery_minutes: 41 });
    expect((await get('/api/kds/board', 'Owner')).late_after_minutes).toBe(20);
    expect((await get('/api/pos/start', 'Cashier')).late_after_minutes).toBe(20);
    // The kitchen screens and the Counter do not carry the delivery limit.
    expect(Object.keys(await get('/api/pos/start', 'Cashier'))).not.toContain('delivery_limit_minutes');
    expect(Object.keys(await get('/api/kds/board', 'Owner'))).not.toContain('delivery_limit_minutes');
    // V2 took exactly 40 minutes: late at a limit of 40, within at 41.
    expect((await timing('summary')).door).toMatchObject({ within: 3, over: 1 });
    expect((await timing('orders', '&stage=kitchen')).over).toBe(20);
    await setLimits({ late_after_minutes: KITCHEN, delivery_limit_minutes: 40 });
    expect((await timing('summary')).door).toMatchObject({ within: 2, over: 2 });
    expect((await timing('orders', '&stage=total')).over).toBe(40);
  });
});

describe('AC-2: the times of an order (T-1 to T-4)', () => {
  it('whole minutes rounded down, the edges of a band, what has no time', async () => {
    const rows = [...await everyPage('&stage=kitchen&over=0'), ...await everyPage('&stage=total&over=0')];
    const times = (name: string) => { const x = rowOf(rows, name); return x && [x.kitchen, x.wait, x.road, x.total]; };
    expect(times('T1')).toEqual([10, 2, null, 13]);
    expect(times('T2')).toEqual([11, 1, null, 12]);
    expect(times('D1')).toEqual([14, 4, null, 19]);
    // Given before ready: no wait; the total stands.
    expect(times('D2')).toEqual([15, null, null, 10]);
    expect(times('D3')).toEqual([30, 1, null, 31]);
    expect(times('T6')).toEqual([51, 2, null, 53]);
    expect(times('V1')).toEqual([10, 5, 24, 39]);
    expect(times('V2')).toEqual([20, 10, 10, 40]);
    // Written at 23:50, at the door at 00:50.
    expect(times('V3')).toEqual([15, 5, 40, 60]);
    expect(times('V6')).toEqual([10, 20, null, 20]);
    expect([rowOf(rows, 'V4'), rowOf(rows, 'V5')]).toMatchObject([{ kitchen: 10, wait: 2, road: null, total: null, rider: expect.stringContaining('Rider Beth') }, { kitchen: 5, wait: null, total: null, rider: null }]);
    // No kitchen time, and T5 is cancelled whole: in no list.
    for (const name of ['T3', 'T4', 'T5']) expect([name, rowOf(rows, name)]).toEqual([name, undefined]);
    // F-1: by the total time the list holds delivery orders only, those with a time to the door.
    const total = await everyPage('&stage=total&over=0');
    expect(total.map(x => x.id).sort()).toEqual(['V1', 'V2', 'V3', 'V6'].map(name => byName(name).id).sort());
    expect((await timing('orders', '&stage=total&over=0&order_type=TAKEAWAY'))).toMatchObject({ rows: [], listed: 0, timed: 0 });
  });

  it('late starts when the limit is reached, as the kitchen screen turns red; minutes typed agree with the cards (T-5)', async () => {
    // Delivery, limit 40: V1 took 39 min 59 s (within), V2 40 min 00 s (late), V3 60 min, V6 20 min.
    const summary = await timing('summary', '&order_type=DELIVERY');
    expect(summary.door).toMatchObject({ orders: 4, within: 2, over: 2 });
    const late = await timing('orders', '&stage=total');
    expect(late.rows.map((x: Json) => x.id)).toEqual([byName('V3').id, byName('V2').id]);
    expect([late.listed, late.timed, late.share]).toEqual([summary.door.over, summary.door.orders, '50.0']);
    const typed = await timing('orders', '&stage=total&over=40');
    expect([typed.over, typed.listed, typed.rows]).toEqual([40, late.listed, late.rows]);
    expect((await timing('orders', '&stage=total&over=39')).rows.map((x: Json) => x.id)).toEqual([byName('V3').id, byName('V2').id, byName('V1').id]);
    // Kitchen, limit 15: D1 took 14 min 59 s (within), D2 15 min 00 s (late), D3 30 min.
    const dineIn = await timing('orders', '&stage=kitchen&order_type=DINE_IN');
    expect(dineIn.rows.map((x: Json) => [x.id, x.kitchen])).toEqual([[byName('D3').id, 30], [byName('D2').id, 15]]);
    expect((await timing('orders', '&stage=kitchen&order_type=DINE_IN&over=15')).rows).toEqual(dineIn.rows);
    // The department's "over the limit" is the same rule: the pizza tickets of D2 and D3's first batch (12 min) and D1.
    const groups = await timing('groups', '&order_type=DINE_IN');
    expect(groups.departments.find((x: Json) => String(x.name).startsWith('Pizza'))).toMatchObject({ tickets: 3, timed: 3, over: 1, share: '33.3' });
    expect(groups.delivery_total).toMatchObject({ orders: 0, within: 0, share: null });
    const delivery = await timing('groups', '&order_type=DELIVERY');
    expect([delivery.delivery_total.within, delivery.delivery_total.delivered, delivery.delivery_total.share]).toEqual([2, 4, '50.0']);
  });

  it('settled_at never stands in for Delivered', async () => {
    // V4 was written at 19:00, given at 19:12 and its money received at 19:30: were the settlement read as the door, it would have a road of 18 and a total of 30 minutes.
    const row = (await h.admin.query(`SELECT h.status, h.delivered_at, round(EXTRACT(EPOCH FROM h.settled_at - o.created_at)) AS after_written, round(EXTRACT(EPOCH FROM h.settled_at - o.done_at)) AS after_given
      FROM pos_rider_handover h JOIN pos_order o ON o.id = h.order_id WHERE o.id = $1`, [byName('V4').id])).rows[0];
    expect(row).toEqual({ status: 'SETTLED', delivered_at: null, after_written: '1800', after_given: '1080' });
    const listed = rowOf(await everyPage('&stage=kitchen&over=0&order_type=DELIVERY'), 'V4');
    expect(listed).toMatchObject({ kitchen: 10, wait: 2, road: null, total: null });
    for (const stage of ['road', 'total']) expect([stage, rowOf(await everyPage(`&stage=${stage}&over=0`), 'V4')]).toEqual([stage, undefined]);
    const summary = await timing('summary', '&order_type=DELIVERY');
    expect(summary.not_delivered).toEqual({ orders: 2, of: 6 });
    // To the door: 2 399 s, 2 400 s, 3 600 s and 1 200 s; a fifth order of 1 800 s would make the average 36 and the count 5.
    expect(summary.door).toMatchObject({ orders: 4, average: 39, longest: 60 });
    expect(summary.by_type[0]).toMatchObject({ road: 24 });
    const far = (await timing('groups')).areas.find((x: Json) => x.id === ids.far);
    expect(far).toMatchObject({ orders: 3, delivered: 1, road: 40, door: 60 });
  });

  it('the summary is the model\'s, for every order type: averages of the seconds, bands, the two lines, the limits', async () => {
    for (const type of [undefined, 'TAKEAWAY', 'DINE_IN', 'DELIVERY', 'CAR_SERVICE']) {
      const list = counted(type).map(x => ({ ...x, ...stages(x) }));
      const delivery = list.filter(x => x.type === 'DELIVERY');
      const door = timed(delivery.map(x => x.total));
      const within = door.filter(x => x < 40 * 60).length;
      const r = await timing('summary', type ? `&order_type=${type}` : '');
      const where = type ?? 'all';
      expect([where, r.orders, r.days, r.order_type]).toEqual([where, list.length, 1, type ?? null]);
      expect([where, r.not_ready]).toEqual([where, { orders: list.filter(x => x.kitchen === null).length, of: list.length }]);
      expect([where, r.not_delivered]).toEqual([where, { orders: delivery.length - door.length, of: delivery.length }]);
      expect([where, r.kitchen]).toEqual([where, { average: averageOf(list.map(x => x.kitchen)), orders: timed(list.map(x => x.kitchen)).length }]);
      expect([where, r.door]).toEqual([where, { average: averageOf(door), orders: door.length, within, over: door.length - within, longest: longestOf(door) }]);
      expect([where, r.bands]).toEqual([where, { kitchen: bandsOf(list.map(x => x.kitchen)), door: bandsOf(door) }]);
      expect([where, r.total]).toEqual([where, { orders: list.length, kitchen: averageOf(list.map(x => x.kitchen)), wait: averageOf(list.map(x => x.wait)), road: averageOf(list.map(x => x.road)), longest: longestOf(list.map(x => x.total)) }]);
      expect([where, r.by_type]).toEqual([where, ['DINE_IN', 'TAKEAWAY', 'DELIVERY'].filter(t => list.some(x => x.type === t)).map(t => {
        const own = list.filter(x => x.type === t);
        return { order_type: t, orders: own.length, kitchen: averageOf(own.map(x => x.kitchen)), wait: averageOf(own.map(x => x.wait)), road: averageOf(own.map(x => x.road)), total: averageOf(own.map(x => x.total)), longest: longestOf(own.map(x => x.total)) };
      })]);
      // The bands hold every timed order once.
      expect(r.bands.kitchen.reduce((a: number, b: number) => a + b, 0)).toBe(r.kitchen.orders);
      expect(r.bands.door.reduce((a: number, b: number) => a + b, 0)).toBe(r.door.orders);
    }
  });

  it('known figures by hand', async () => {
    // Dine-in kitchen: 899 s, 900 s and 1 800 s = 1 199.67 s = 19 minutes; waits 299 s and 119 s = 209 s = 3 minutes (the minutes 4 and 1 would average 2).
    expect((await timing('summary', '&order_type=DINE_IN')).by_type).toEqual([{ order_type: 'DINE_IN', orders: 3, kitchen: 19, wait: 3, road: null, total: 20, longest: 31 }]);
    const delivery = await timing('summary', '&order_type=DELIVERY');
    // To the door: 2 399 s, 2 400 s, 3 600 s and 1 200 s = 2 399.75 s = 39 minutes; 39 and 40 minutes are both in the band 31–40.
    expect(delivery.door).toEqual({ average: 39, orders: 4, within: 2, over: 2, longest: 60 });
    expect(delivery.bands).toEqual({ kitchen: [4, 2, 0, 0, 0, 0], door: [0, 1, 0, 2, 0, 1] });
    expect(delivery.not_ready).toEqual({ orders: 0, of: 6 });
    const takeaway = await timing('summary', '&order_type=TAKEAWAY');
    // T1 10 min 59 s in 0–10, T2 11 min in 11–20, the 55 at 20 to 24 minutes, T6 over 50; T3 and T4 have no kitchen time.
    expect(takeaway.bands.kitchen).toEqual([1, 12, 44, 0, 0, 1]);
    expect(takeaway.not_ready).toEqual({ orders: 2, of: 60 });
    // Waits 179, 119 and 179 s = 159 s = 2 minutes (the minutes 2, 1, 2 would average 1).
    expect(takeaway.total.wait).toBe(2);
  });

  it('a server or session clock in another time zone changes nothing', async () => {
    const auth = await h.contextOf(h.users.Manager!.id);
    const answers = [];
    for (const zone of ['UTC', 'America/New_York', 'Pacific/Kiritimati']) {
      const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${h.schema} -c TimeZone=${zone}`, max: 1 });
      try {
        expect((await pool.query('SHOW TimeZone')).rows[0].TimeZone).toBe(zone);
        const reports = [];
        for (const view of ['summary', 'groups', 'orders'] as const) reports.push(await timingReport(pool, auth, { view, from: today, to: today, ...(view === 'orders' ? { over: 0 } : {}) }));
        answers.push(reports.map(({ server_time: _time, ...rest }) => { expect(_time).toMatch(/Z$/); return rest; }));
      } finally {
        await pool.end();
      }
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    // 23:50 in Karachi, as UTC.
    const written = rowOf((await timing('orders', '&stage=total&over=0')).rows, 'V3')!.written_at;
    expect(written).toBe(`${today}T18:50:00.000000Z`);
  });

  it('an order made and moved only through the API has its times', async () => {
    const before = await timing('summary', '&order_type=DELIVERY');
    const order = await f.send('Cashier', { ...f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'), delivery_area_id: ids.near, expected_delivery_charge: '0.00' });
    for (const ticket of order.tickets) await h.ok('Owner', 'POST', `/api/kds/tickets/${ticket.id}/ready`, {}, 200);
    const slip = (await post('Cashier', `/api/pos/riders/${ids.one}/handovers`, { order_ids: [order.id] })).json().slip;
    await h.ok('Cashier', 'POST', `/api/pos/rider-handovers/${slip.handovers[0].id}/delivered`, {}, 200, { 'idempotency-key': key() });
    // Every stage took under a minute: one more order in the first band of both, none without a time.
    const after = await timing('summary', '&order_type=DELIVERY');
    expect([after.orders, after.kitchen.orders, after.door.orders, after.bands.kitchen[0], after.bands.door[0], after.not_ready, after.not_delivered])
      .toEqual([before.orders + 1, before.kitchen.orders + 1, before.door.orders + 1, before.bands.kitchen[0] + 1, before.bands.door[0] + 1, { orders: 0, of: 7 }, { orders: 2, of: 7 }]);
    const stored = (await h.admin.query(`SELECT o.ready_at >= o.created_at AS ready, o.done_at >= o.ready_at AS given, h.delivered_at >= o.done_at AS door
      FROM pos_order o JOIN pos_rider_handover h ON h.order_id = o.id WHERE o.id = $1`, [order.id])).rows[0];
    expect(stored).toEqual({ ready: true, given: true, door: true });
    // Out of the way of the other tests: an order cancelled whole is in no figure.
    await post('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Test order', expected_amount: '1200', food_came_back: true });
    const { server_time: _a, ...gone } = await timing('summary', '&order_type=DELIVERY');
    const { server_time: _b, ...was } = before;
    expect([_a, _b].every(Boolean)).toBe(true);
    expect(gone).toEqual(was);
  });
});

describe('AC-4: department, area, rider and the list (T-6)', () => {
  it('departments: tickets, average, longest, over the kitchen limit; a later batch is its own ticket', async () => {
    const r = await timing('groups');
    const tickets = counted().flatMap(x => x.ticketList);
    const model = (list: typeof tickets) => {
      const taken = timed(list.map(x => x.taken));
      const over = taken.filter(x => x >= KITCHEN * 60).length;
      return { tickets: list.length, timed: taken.length, average: averageOf(taken), longest: longestOf(taken), over, share: percent(over, taken.length) };
    };
    const names = [...new Set(tickets.map(x => x.department))];
    expect(r.departments.map((x: Json) => x.name).sort()).toEqual([...names].sort());
    for (const row of r.departments) {
      const { department_id: id, name, ...figures } = row;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect([name, figures]).toEqual([name, model(tickets.filter(x => x.department === name))]);
    }
    const { department_id, name, ...total } = r.departments_total;
    expect([department_id, name, total]).toEqual([null, null, model(tickets)]);
    expect(r.departments.reduce((sum: number, x: Json) => sum + x.tickets, 0)).toBe(total.tickets);
    // D3: the pizza ticket took 12 minutes, the drinks ticket of the later batch 10; the order itself 30.
    const drinks = r.departments.find((x: Json) => String(x.name).startsWith('Cold drinks'));
    expect(drinks).toMatchObject({ tickets: 1, timed: 1, average: 10, longest: 10, over: 0, share: '0.0' });
  });

  it('areas and riders add up to the summary; no rider money', async () => {
    const r = await timing('groups');
    const summary = await timing('summary');
    const delivery = counted('DELIVERY').map(x => ({ ...x, ...stages(x) }));
    const model = (list: typeof delivery) => {
      const door = timed(list.map(x => x.total));
      const within = door.filter(x => x < 40 * 60).length;
      return {
        orders: list.length, delivered: door.length, kitchen: averageOf(list.map(x => x.kitchen)), wait: averageOf(list.map(x => x.wait)), road: averageOf(list.map(x => x.road)),
        door: averageOf(door), within, share: percent(within, door.length),
      };
    };
    const figures = (row: Json) => Object.fromEntries(Object.entries(row).filter(([field]) => field !== 'id' && field !== 'name'));
    const byId = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0]));
    expect(r.areas.map((x: Json) => [x.id, figures(x)]).sort(byId)).toEqual(['near', 'far'].map(area => [ids[area], model(delivery.filter(x => x.area === area))]).sort(byId));
    // The riders by name, then the orders no rider has.
    expect(r.riders.map((x: Json) => [x.id, figures(x)])).toEqual([[ids.one, model(delivery.filter(x => x.rider === 'one'))], [ids.two, model(delivery.filter(x => x.rider === 'two'))], [null, model(delivery.filter(x => !x.rider))]]);
    expect(r.riders[2].name).toBeNull();
    expect([r.delivery_total.id, figures(r.delivery_total)]).toEqual([null, model(delivery)]);
    for (const rows of [r.areas, r.riders]) {
      for (const field of ['orders', 'delivered', 'within']) expect(rows.reduce((sum: number, x: Json) => sum + x[field], 0)).toBe(r.delivery_total[field]);
    }
    expect([r.delivery_total.delivered, r.delivery_total.within, r.delivery_total.door]).toEqual([summary.door.orders, summary.door.within, summary.door.average]);
    expect([r.delivery_total.orders, r.not_delivered, r.not_ready, r.limits, r.orders]).toEqual([summary.not_delivered.of, summary.not_delivered, summary.not_ready, summary.limits, summary.orders]);
    expect(JSON.stringify(r)).not.toMatch(/amount|change|debt|settle|due|back_on_time|return/i);
  });

  it('the list: longest first, pages of 50 with no order missing or twice, the cards', async () => {
    const expected = counted().map(x => ({ id: x.id, seconds: stages(x).kitchen })).filter((x): x is { id: string; seconds: number } => x.seconds !== null && x.seconds >= 15 * 60)
      .sort((a, b) => b.seconds - a.seconds || (a.id < b.id ? -1 : 1));
    expect(expected.length).toBeGreaterThan(50);
    const pages: Json[] = [];
    let cursor: string | null = null;
    do {
      const page: Json = await timing('orders', `&stage=kitchen${cursor ? `&cursor=${cursor}` : ''}`);
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor !== null && pages.length < 5);
    expect(pages.map(x => x.rows.length)).toEqual([50, expected.length - 50]);
    expect(pages.flatMap(x => x.rows.map((row: Json) => row.id))).toEqual(expected.map(x => x.id));
    const all = counted().map(stages);
    for (const page of pages) {
      expect(page).toMatchObject({ stage: 'kitchen', over: 15, listed: expected.length, timed: timed(all.map(x => x.kitchen)).length, share: percent(expected.length, timed(all.map(x => x.kitchen)).length) });
      // The cards are of the whole list on every page: T6 waited 51 minutes in the kitchen.
      expect(page.longest).toEqual({ minutes: 51, order_number: byName('T6').number, token_no: expect.any(Number), area: null });
      // V3 was longest on the road (40 minutes against 15 in the kitchen).
      expect(page.slowest).toEqual({ stage: 'kitchen', orders: expected.length - 1 });
    }
    // 40 minutes or more to the door: V3 (60) and V2 (40). T6 took 53 minutes to its customer: no delivery order, not in this list.
    const late = await timing('orders', '&stage=total');
    expect(late.rows.map((x: Json) => [x.id, x.total])).toEqual([[byName('V3').id, 60], [byName('V2').id, 40]]);
    expect(late).toMatchObject({ listed: 2, timed: 4, next_cursor: null, longest: { minutes: 60, order_number: byName('V3').number, area: expect.stringContaining('Area') } });
    // The longest stage: V3 the road (40), V2 the kitchen (20): a tie, the earlier stage.
    expect(late.slowest).toEqual({ stage: 'kitchen', orders: 1 });
    expect(rowOf(late.rows, 'V3')).toMatchObject({ order_type: 'DELIVERY', rider: expect.stringContaining('Rider Beth'), late_department: expect.stringContaining('Pizza'), token_no: expect.any(Number) });
    expect(Object.keys(late.rows[0]).sort()).toEqual(['area', 'id', 'kitchen', 'late_department', 'order_number', 'order_type', 'rider', 'road', 'token_no', 'total', 'wait', 'written_at']);
    // D3: the department that was ready last is the later batch's.
    expect(rowOf((await timing('orders', '&stage=kitchen&order_type=DINE_IN')).rows, 'D3')!.late_department).toMatch(/^Cold drinks/);
    expect((await timing('orders', '&stage=road&over=24')).rows.map((x: Json) => [x.id, x.road])).toEqual([[byName('V3').id, 40], [byName('V1').id, 24]]);
    // 10 minutes typed lists the wait of exactly 10 minutes too.
    expect((await timing('orders', '&stage=wait&over=10')).rows.map((x: Json) => [x.id, x.wait])).toEqual([[byName('V6').id, 20], [byName('V2').id, 10]]);
    expect((await timing('orders', '&stage=total&over=1440')).rows).toEqual([]);
  });

  it('the CSV has the whole list; no customer name, phone or address in any answer', async () => {
    const csv = async (more: string) => { const x = await h.ok('Manager', 'GET', `/api/pos/reports/timing.csv?${ONE}${more}`); return { body: x.body, name: String(x.headers['content-disposition']) }; };
    const list = await csv('&view=orders&stage=kitchen');
    expect(list.name).toContain(`timing-orders-${today}-${today}.csv`);
    const lines = list.body.trim().split(/\r?\n/);
    expect(lines[0]).toBe('line,order_number,token,order_type,written_at,kitchen,wait,road,total,area,rider,late_department');
    const listed = (await timing('orders', '&stage=kitchen')).listed;
    expect(listed).toBeGreaterThan(50);
    expect(lines.filter(x => x.startsWith('ORDER,'))).toHaveLength(listed);
    expect(lines.find(x => x.startsWith('ORDER,'))).toContain(`ORDER,${byName('T6').number},`);
    expect(list.body).toContain(MINUTES_NOTE);
    expect(list.body).toContain(LIMITS_NOTE);
    expect(list.body).toContain(LATE_NOTE.replaceAll('"', '""'));
    expect((await h.call('Manager', 'GET', `/api/pos/reports/timing.csv?${ONE}&view=orders&stage=kitchen&cursor=abc`)).statusCode).toBe(400);
    const texts = [list.body, (await csv('&view=summary')).body, (await csv('&view=groups')).body, (await csv('&view=orders&stage=total&over=0')).body];
    for (const view of ['summary', 'groups']) texts.push(JSON.stringify(await timing(view)));
    for (const stage of ['kitchen', 'wait', 'road', 'total']) texts.push(JSON.stringify(await timing('orders', `&stage=${stage}&over=0`)));
    const customer = (await h.admin.query(`SELECT customer_name, customer_phone, delivery_address FROM pos_order WHERE id = $1`, [byName('V1').id])).rows[0];
    expect(customer).toEqual({ customer_name: 'Sara', customer_phone: expect.stringMatching(/7654321/), delivery_address: 'House 1, Street 2' });
    for (const text of texts) {
      expect(text).not.toMatch(/Sara|7654321|House 1|Street 2|customer|phone|address/i);
    }
    expect((await csv('&view=summary')).body).toMatch(/^LIMIT,kitchen_minutes,15,/m);
    expect((await csv('&view=summary')).body).toMatch(/^LIMIT,delivery_minutes,40,/m);
    expect((await csv('&view=groups')).body).toMatch(/^DELIVERY_TOTAL,,6,,4,/m);
  });
});

describe('AC-5: permission and branch', () => {
  it('401, 403; the Accountant and a custom role read every view and see the limits, without pos.setup', async () => {
    await h.addUser('Accountant', 'ACCOUNTANT');
    await h.addUser('Special', 'STORE_KEEPER');
    const role = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name: 'Hisaab', base_role: 'STORE_KEEPER', permissions: ['pos.report.view'] })).json()
      .role_list.find((x: Json) => x.name === 'Hisaab');
    await h.ok('Owner', 'PATCH', `/api/users/${h.users.Special!.id}`, { custom_role_id: role.key }, 200);
    await h.login('Special', h.users.Special!.username);
    for (const path of ['timing', 'timing.csv']) {
      for (const view of ['summary', 'groups', 'orders']) {
        const url = `/api/pos/reports/${path}?view=${view}&${ONE}`;
        for (const who of ['Cashier', 'NoReport']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 403]);
        expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
        for (const who of ['Accountant', 'Special']) expect([url, who, (await h.call(who, 'GET', url)).statusCode]).toEqual([url, who, 200]);
      }
    }
    for (const who of ['Accountant', 'Special']) {
      expect((await timing('summary', '', who)).limits).toEqual({ kitchen_minutes: 15, delivery_minutes: 40 });
      expect([who, (await h.call(who, 'GET', '/api/pos/settings')).statusCode, (await h.call(who, 'PATCH', '/api/pos/settings', { delivery_limit_minutes: 30 })).statusCode]).toEqual([who, 403, 403]);
    }
    expect([(await h.call('Cashier', 'GET', '/api/pos/settings')).statusCode, (await h.call('Cashier', 'PATCH', '/api/pos/settings', { delivery_limit_minutes: 30 })).statusCode]).toEqual([403, 403]);
    expect((await h.app.inject({ method: 'GET', url: '/api/pos/settings' })).statusCode).toBe(401);
    expect((await h.app.inject({ method: 'PATCH', url: '/api/pos/settings', payload: { delivery_limit_minutes: 30 } })).statusCode).toBe(401);
    expect((await h.call('Owner', 'POST', '/api/pos/reports/timing', {})).statusCode).toBe(404);
    expect((await get('/api/pos/settings')).delivery_limit_minutes).toBe(40);
  });

  it('another branch: its own limits, none of these orders; its write does not touch this branch', async () => {
    expect(await get('/api/pos/settings', 'Other')).toEqual({ late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 });
    for (const view of ['summary', 'groups', 'orders']) {
      const r = await timing(view, view === 'orders' ? '&over=0' : '', 'Other');
      expect(r).toMatchObject({ days: 0, orders: 0, limits: { kitchen_minutes: 15, delivery_minutes: 40 }, not_ready: { orders: 0, of: 0 }, not_delivered: { orders: 0, of: 0 } });
      expect(JSON.stringify(r)).not.toMatch(/Pizza|Rider|Area/);
    }
    expect((await h.ok('Other', 'PATCH', '/api/pos/settings', { delivery_limit_minutes: 90, late_after_minutes: 7 }, 200)).json()).toEqual({ late_after_minutes: 7, car_service_enabled: false, delivery_limit_minutes: 90 });
    expect((await timing('summary', '', 'Other')).limits).toEqual({ kitchen_minutes: 7, delivery_minutes: 90 });
    expect(await get('/api/pos/settings')).toMatchObject({ late_after_minutes: 15, delivery_limit_minutes: 40 });
    expect((await timing('summary')).limits).toEqual({ kitchen_minutes: 15, delivery_minutes: 40 });
  });
});

describe('AC-8: limits of the range, bad input, an empty range', () => {
  it('400 with the reason', async () => {
    const status = async (url: string) => { const x = await h.call('Manager', 'GET', `/api/pos/reports/${url}`); return [x.statusCode, x.statusCode === 400 ? x.json().issues?.[0]?.message : null]; };
    for (const path of ['timing', 'timing.csv']) {
      expect(await status(`${path}?view=summary&from=2026-12-01&to=2027-01-01`)).toEqual([400, 'at most 31 days']);
      expect(await status(`${path}?view=summary&from=2026-12-02&to=2026-12-01`)).toEqual([400, 'to must not be before from']);
      expect((await status(`${path}?view=summary&from=2026-12-01&to=2026-12-31`))[0]).toBe(200);
      expect(await status(`${path}?view=summary&${ONE}&stage=kitchen`)).toEqual([400, 'stage goes with view=orders only']);
      expect(await status(`${path}?view=groups&${ONE}&over=10`)).toEqual([400, 'over goes with view=orders only']);
    }
    const good = (await timing('orders', '&stage=kitchen')).next_cursor as string;
    expect(good).toMatch(/^[A-Za-z0-9_-]+$/);
    for (const url of [`timing?${ONE}`, `timing?view=month&${ONE}`, `timing?view=orders&${ONE}&stage=door`, `timing?view=orders&${ONE}&over=-1`, `timing?view=orders&${ONE}&over=1441`,
      `timing?view=orders&${ONE}&over=2.5`, `timing?view=orders&${ONE}&over=ten`, `timing?view=orders&${ONE}&cursor=abc`, `timing?view=orders&${ONE}&cursor=${Buffer.from('["x","y"]').toString('base64url')}`,
      `timing?view=orders&${ONE}&cursor=${Buffer.from(`["1.5","1' OR 1=1"]`).toString('base64url')}`, `timing?view=summary&${ONE}&cursor=${good}`,
      `timing?view=summary&${ONE}&order_type=ALL`, `timing?view=summary&${ONE}&branch_id=branch-two`, `timing?view=summary&${ONE}&rider_id=${ids.one}`, 'timing?view=summary&from=2026-02-30&to=2026-03-01']) {
      expect([url, (await status(url))[0]]).toEqual([url, 400]);
    }
    expect((await status(`timing?view=orders&${ONE}&stage=kitchen&over=0&cursor=${good}`))[0]).toBe(200);
  });

  it('a range without a business day', async () => {
    const empty = { days: 0, orders: 0, not_ready: { orders: 0, of: 0 }, not_delivered: { orders: 0, of: 0 }, limits: { kitchen_minutes: 15, delivery_minutes: 40 } };
    expect(await get('/api/pos/reports/timing?view=summary&from=2020-01-01&to=2020-01-31')).toMatchObject({
      ...empty, kitchen: { average: null, orders: 0 }, door: { average: null, orders: 0, within: 0, over: 0, longest: null }, bands: { kitchen: [0, 0, 0, 0, 0, 0], door: [0, 0, 0, 0, 0, 0] },
      by_type: [], total: { orders: 0, kitchen: null, wait: null, road: null, longest: null },
    });
    expect(await get('/api/pos/reports/timing?view=groups&from=2020-01-01&to=2020-01-31')).toMatchObject({
      ...empty, departments: [], areas: [], riders: [], departments_total: { tickets: 0, average: null, share: null }, delivery_total: { orders: 0, delivered: 0, door: null, within: 0, share: null },
    });
    expect(await get('/api/pos/reports/timing?view=orders&from=2020-01-01&to=2020-01-31')).toMatchObject({ ...empty, over: 40, rows: [], next_cursor: null, listed: 0, timed: 0, share: null, longest: null, slowest: null });
    expect((await h.ok('Manager', 'GET', '/api/pos/reports/timing.csv?view=orders&from=2020-01-01&to=2020-01-31')).body).toContain('LISTED,total: minutes reached');
  });
});
