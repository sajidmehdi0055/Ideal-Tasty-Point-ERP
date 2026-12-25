import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { addDays } from '../../src/pos/domain/sales-report.js';

/**
 * Mahir 9.3 (docs/engineering/mahir-9.3-rider-hub-contract.md 5): the rider hub's reads on real PostgreSQL (real login,
 * the shipped runtime grants). Two business days: day 1 closed with one order still out, day 2 open.
 */
const h = createHarness('mahir93');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OTHER = 'branch-other';
const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const yesterday = addDays(today, -1);
const post = async (who: string, url: string, body: unknown, status = 201): Promise<Json> =>
  (await h.ok(who, 'POST', url, body, status, { 'idempotency-key': key() })).json();
const performance = async (from: string, to: string, who = 'Manager'): Promise<Json> =>
  (await h.ok(who, 'GET', `/api/pos/rider-hub/performance?from=${from}&to=${to}`)).json();
const returned = async (from: string, to: string, who = 'Manager'): Promise<Json> =>
  (await h.ok(who, 'GET', `/api/pos/rider-hub/returned?from=${from}&to=${to}`)).json();

/** The schema owner past the guards: test set-up only. */
async function asOwner(...statements: [string, unknown[]][]) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    for (const [sql, values] of statements) await client.query(sql, values);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
/** Due 45 minutes after the hand-over; back `seconds` after it. */
const settledAfter = (handover: string, seconds: number) => asOwner(
  [`UPDATE pos_rider_handover h SET due_at = sl.handed_at + interval '45 minutes', settled_at = sl.handed_at + make_interval(secs => $2)
    FROM pos_rider_slip sl WHERE sl.id = h.slip_id AND h.id = $1`, [handover, seconds]]);

let area: { id: string; fields: Record<string, string> };
const riders = {} as Record<'imran' | 'asif' | 'formula' | 'other' | 'idle', string>;
const names = {} as Record<keyof typeof riders, string>;
let carried: Json;
let refused: Json;

/** One slip of `count` unpaid deliveries (850 + 100 each): the slip with its hand-overs, in the order of the orders. */
async function handOver(rider: keyof typeof riders, count: number): Promise<{ orders: Json[]; ids: string[] }> {
  const orders: Json[] = [];
  for (let i = 0; i < count; i += 1) orders.push(await f.send('Cashier', { ...f.delivery(f.burger(1), '850.00'), ...area.fields }));
  const { slip } = await post('Cashier', `/api/pos/riders/${riders[rider]}/handovers`, { order_ids: orders.map(x => x.id), confirm_not_ready: true });
  return { orders, ids: orders.map(x => slip.handovers.find((y: Json) => y.order_id === x.id).id as string) };
}
const receive = (rider: keyof typeof riders, ids: string[]) => post('Cashier', `/api/pos/riders/${riders[rider]}/receipts`,
  { handovers: ids.map(id => ({ handover_id: id })), change_slip_ids: [], expected_total: `${950 * ids.length}.00` });

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoRider', 'CASHIER', { overrides: [['pos.rider.view', 'DENY'], ['pos.delivery.handover', 'DENY'], ['pos.rider.receive', 'DENY']] });
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER });
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  area = await h.deliveryAreaFixture('100', 45);
  for (const [name, label] of [['imran', 'Imran'], ['asif', 'Asif'], ['formula', '=Formula'], ['other', 'Other'], ['idle', 'Idle']] as const) {
    names[name] = uniq(label);
    riders[name] = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: names[name], phone: '0300 1112223' })).json().id;
  }

  /* ----- day 1 (yesterday): Imran one on time, one still out over the close ----- */
  await f.openShift('Cashier', m.counter, '0');
  const first = await handOver('imran', 2);
  await receive('imran', [first.ids[0]!]);
  await settledAfter(first.ids[0]!, 30 * 60);
  carried = { ...first.orders[1], handover_id: first.ids[1] };
  const day1 = (await h.ok('Manager', 'GET', '/api/pos/dispatcher')).json().business_day_id as string;
  for (const order of first.orders) await h.ok('Owner', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true }, 200);
  await f.closeOwnShift('Cashier');
  const asked = await h.call('Manager', 'POST', `/api/pos/days/${day1}/close`, {});
  if (asked.statusCode !== 200) await h.ok('Manager', 'POST', `/api/pos/days/${day1}/close`, { riders_out_confirm: asked.json().blockers.riders_out.confirm }, 200);
  await asOwner(['UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [day1, yesterday]]);

  /* ----- day 2 (today) ----- */
  await h.ok('Owner', 'POST', '/api/pos/days/start', {});
  await f.openShift('Cashier', m.counter, '0');
  await f.openShift('Manager', m.counter2, '0');
  // Asif: back exactly at due_at, one second later, one written off, one cancelled, one still out.
  const asif = await handOver('asif', 5);
  await receive('asif', asif.ids.slice(0, 2));
  await settledAfter(asif.ids[0]!, 45 * 60);
  await settledAfter(asif.ids[1]!, 45 * 60 + 1);
  await post('Manager', `/api/pos/riders/${riders.asif}/writeoffs`, { handover_ids: [asif.ids[2]], change_slip_ids: [], reason: 'Never came back',
    expected_total: '950', before_due_confirmed: true });
  refused = { ...asif.orders[3], handover_id: asif.ids[3] };
  await post('Manager', `/api/pos/orders/${refused.id}/cancellations`, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '850', food_came_back: false });
  // Formula: only a cancelled one. Other: moved to another branch below. Idle: nothing.
  const formula = await handOver('formula', 1);
  await post('Manager', `/api/pos/orders/${formula.orders[0]!.id}/cancellations`, { scope: 'ORDER', reason: 'Wrong order', expected_amount: '850', food_came_back: true });
  const other = await handOver('other', 1);
  await receive('other', other.ids);
  const otherDay = '00000000-0000-4000-8000-0000000000d2';
  await asOwner(
    [`INSERT INTO pos_business_day SELECT (jsonb_populate_record(d, jsonb_build_object('id', $1::text, 'branch_id', $2::text))).* FROM pos_business_day d WHERE d.status = 'OPEN' AND d.branch_id = 'branch-main'`, [otherDay, OTHER]],
    ['UPDATE pos_rider_handover SET branch_id = $2, business_day_id = $3 WHERE id = $1', [other.ids[0], OTHER, otherDay]],
  );
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('performance (AC-3)', () => {
  it('today: exactly at due_at is on time, one second later is late; written off, cancelled and out are not settled', async () => {
    const answer = await performance(today, today);
    expect(answer).toEqual({ from: today, to: today, riders: [
      { rider_id: riders.asif, name: names.asif, active: true, settled: 2, on_time: 1, late: 1, on_time_percent: '50.0', returned: 1, avg_round_trip_minutes: 45 },
      { rider_id: riders.formula, name: names.formula, active: true, settled: 0, on_time: 0, late: 0, on_time_percent: null, returned: 1, avg_round_trip_minutes: null },
    ] });
  });

  it('the period is the hand-over\'s business day; the average is rounded to the nearest minute, as on the Dispatcher', async () => {
    const imran = { rider_id: riders.imran, name: names.imran, active: true, settled: 1, on_time: 1, late: 0, on_time_percent: '100.0', returned: 0, avg_round_trip_minutes: 30 };
    expect((await performance(yesterday, yesterday)).riders).toEqual([imran]);
    expect((await performance(yesterday, today)).riders.map((x: Json) => x.rider_id)).toEqual([riders.imran, riders.asif, riders.formula]);
    expect((await performance(addDays(today, -40), addDays(today, -30))).riders).toEqual([]);
    const one = (await h.admin.query(`SELECT id FROM pos_rider_handover WHERE rider_id = $1 AND status = 'SETTLED'`, [riders.imran])).rows[0].id as string;
    for (const [seconds, minutes] of [[30 * 60 + 29, 30], [30 * 60 + 30, 31]] as const) {
      await settledAfter(one, seconds);
      expect((await performance(yesterday, yesterday)).riders[0].avg_round_trip_minutes).toBe(minutes);
    }
  });

  it('CSV: the same rows, a formula name guarded', async () => {
    const response = await h.ok('Cashier', 'GET', `/api/pos/rider-hub/performance.csv?from=${today}&to=${today}`);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toBe('attachment; filename="rider-performance.csv"');
    expect(response.body).toBe(`\ufeffrider,active,settled,on_time,late,on_time_percent,returned,avg_round_trip_minutes\r\n${names.asif},yes,2,1,1,50.0,1,45\r\n'${names.formula},yes,0,0,0,,1,\r\n`);
  });
});

describe('returned (R-6)', () => {
  it('only orders cancelled after they left, newest first, with who and why', async () => {
    const answer = await returned(today, today);
    expect(answer).toMatchObject({ from: today, to: today, truncated: false });
    expect(answer.items.map((x: Json) => x.rider_name)).toEqual([names.formula, names.asif]);
    const row = answer.items[1];
    expect(row).toEqual({ handover_id: refused.handover_id, order_id: refused.id, order_number: refused.order_number, rider_id: riders.asif, rider_name: names.asif,
      area_name: expect.stringContaining('Area'), handed_at: expect.any(String), cancelled_at: expect.any(String), reason: 'Customer refused',
      cancelled_by_name: 'Manager Person' });
    expect(row.cancelled_at > row.handed_at).toBe(true);
    expect((await returned(yesterday, yesterday)).items).toEqual([]);
  });

  it('at most 500, and it says so', async () => {
    // 499 copies of one cancelled hand-over (keys checked off), then gone again.
    const copy = `INSERT INTO pos_rider_handover SELECT (jsonb_populate_record(h, jsonb_build_object('id', gen_random_uuid(), 'order_id', o.id))).*
                  FROM pos_rider_handover h CROSS JOIN LATERAL (SELECT gen_random_uuid() AS id FROM generate_series(1, 499)) o WHERE h.id = $1`;
    const orders = `INSERT INTO pos_order SELECT (jsonb_populate_record(o, jsonb_build_object('id', h.order_id, 'order_number', 100000 + row_number() OVER (), 'token_no', 400 + row_number() OVER (), 'request_key', gen_random_uuid()::text))).*
                    FROM pos_rider_handover h CROSS JOIN pos_order o WHERE o.id = $1 AND NOT EXISTS (SELECT 1 FROM pos_order x WHERE x.id = h.order_id)`;
    await asOwner([copy, [refused.handover_id]], [orders, [refused.id]]);
    try {
      const answer = await returned(today, today);
      expect([answer.items.length, answer.truncated]).toEqual([500, true]);
    } finally {
      await asOwner(['DELETE FROM pos_rider_handover WHERE order_id IN (SELECT id FROM pos_order WHERE order_number > 100000)', []], ['DELETE FROM pos_order WHERE order_number > 100000', []]);
    }
    expect((await returned(today, today)).items).toHaveLength(2);
  });
});

describe('who, what and where (AC-1, AC-2, AC-5, AC-6)', () => {
  const URLS = ['performance', 'performance.csv', 'returned'].map(x => `/api/pos/rider-hub/${x}`);
  const period = `?from=${today}&to=${today}`;

  it('Cashier, Manager, Owner 200; without pos.rider.view and STATION 403; no session 401', async () => {
    for (const url of URLS) {
      for (const who of ['Cashier', 'Manager', 'Owner']) expect([who, (await h.call(who, 'GET', url + period)).statusCode]).toEqual([who, 200]);
      for (const who of ['NoRider', 'PizzaScreen']) expect([who, (await h.call(who, 'GET', url + period)).statusCode]).toEqual([who, 403]);
      expect((await h.app.inject({ method: 'GET', url: url + period })).statusCode).toBe(401);
    }
  });

  it('dates required, a strict query, at most 92 days: 400 VALIDATION_ERROR; 403 comes first', async () => {
    for (const url of URLS) {
      for (const query of ['', `?from=${today}`, `?from=${today}&to=${yesterday}`, `?from=${addDays(today, -92)}&to=${today}`, `${period}&branch_id=${OTHER}`, `?from=x&to=${today}`]) {
        const response = await h.call('Manager', 'GET', url + query);
        expect([query, response.statusCode, response.json().error]).toEqual([query, 400, 'VALIDATION_ERROR']);
      }
      expect((await h.call('Manager', 'GET', `${url}?from=${addDays(today, -91)}&to=${today}`)).statusCode).toBe(200);
      expect((await h.call('NoRider', 'GET', url)).statusCode).toBe(403);
    }
  });

  it('another branch\'s hand-overs show nowhere, in both directions', async () => {
    const ours = await performance(yesterday, today);
    expect(ours.riders.map((x: Json) => x.rider_id)).not.toContain(riders.other);
    expect((await performance(yesterday, today, 'OtherOwner')).riders.map((x: Json) => [x.rider_id, x.settled])).toEqual([[riders.other, 1]]);
    expect((await returned(yesterday, today, 'OtherOwner')).items).toEqual([]);
    expect((await h.ok('OtherOwner', 'GET', `/api/pos/rider-hub/performance.csv${period}`)).body).not.toContain(names.asif);
  });

  it('no amount and no customer contact in the answers', async () => {
    for (const url of URLS) {
      const { body } = await h.ok('Owner', 'GET', `${url}?from=${yesterday}&to=${today}`);
      for (const secret of ['Sara', '0300 ', '7654321', 'House 1', '950.00', '850.00', 'amount', 'total', 'customer_', 'phone', 'address']) expect([url, secret, body.includes(secret)]).toEqual([url, secret, false]);
    }
  });

  it('an order carried from yesterday is on the Dispatcher read the Abhi tab uses (AC-4)', async () => {
    const answer = (await h.ok('Cashier', 'GET', '/api/pos/dispatcher')).json();
    const imran = answer.riders.find((x: Json) => x.rider.id === riders.imran);
    expect(imran.orders.map((x: Json) => [x.handover_id, x.status, x.carried])).toEqual([[carried.handover_id, 'OUT', true]]);
  });

  it('the reads write nothing', async () => {
    const state = async () => (await h.admin.query(`SELECT (SELECT md5(string_agg(h::text, '|' ORDER BY h.id)) FROM pos_rider_handover h) AS handovers,
      (SELECT count(*) FROM data_change) AS changes, (SELECT count(*) FROM pos_money_audit) AS audit, (SELECT md5(string_agg(o::text, '|' ORDER BY o.id)) FROM pos_order o) AS orders`)).rows[0];
    const before = await state();
    for (const url of URLS) await h.ok('Owner', 'GET', url + period);
    expect(await state()).toEqual(before);
    for (const url of URLS) for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) expect((await h.call('Owner', method, url + period, {})).statusCode).toBe(404);
  });
});
