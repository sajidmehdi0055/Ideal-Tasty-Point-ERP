import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { notificationRuntimeOf } from '../../src/app.js';
import { NotificationWorkerRunner } from '../../src/notifications/application/worker-runner.js';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * POS-4 speed over real HTTP on localhost (docs/engineering/pos-4-contract.md
 * 15.4, ADR-0021 D-03). Data volume: the POS-3 volume (400 items + 20 deals,
 * 1 500 takeaway orders in the day: 1 300 paid, 200 unpaid) + 30 delivery
 * areas, 30 riders and 2 000 hand-overs in the same day (1 560 paid before
 * hand-over and received; 400 unpaid handed and received in the measured
 * runs; 40 OUT at the end), 3 500 + bills. Measured with fetch against the
 * listening server; percentiles printed for the report.
 */
const h = createHarness('pos4sp');
const f = pos3(h);
let m: Menu;
let methods: Methods;
const areas: { id: string; delivery_charge: string }[] = [];
const riders: string[] = [];

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const report = (label: string, values: number[]) => {
  const line = `${label}: n=${values.length} p50=${percentile(values, 50).toFixed(1)} ms p95=${percentile(values, 95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms`;
  process.stderr.write(`[pos4-speed] ${line}\n`);
  return { p50: percentile(values, 50), p95: percentile(values, 95) };
};
async function http(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${path}`, {
    method, headers: { authorization: `Bearer ${h.users[who]!.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, ms: performance.now() - started, json: () => JSON.parse(text), text };
}
const key = () => ({ 'idempotency-key': `k-${randomUUID()}` });
const small = (counter: string) => ({ pos_counter_id: counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '300.00',
  lines: [{ kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' }] });
const cash = (total: string) => ({ expected_bill_total: total, parts: [{ method_id: methods.cash, amount: total, tendered: total }] });
/** A delivery order (one mango 300 + the area's charge 100 = 400). */
const delivery = (i: number) => ({
  pos_counter_id: m.counter, order_type: 'DELIVERY', menu_version: '1', expected_total: '300.00',
  lines: [{ kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' }],
  customer_id: f.deliveryCustomer(), delivery_address: `House ${i}, Street 2`,
  delivery_area_id: areas[i % areas.length]!.id, expected_delivery_charge: '100',
});
async function inBatches<T>(count: number, size: number, make: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (let start = 0; start < count; start += size) {
    out.push(...await Promise.all(Array.from({ length: Math.min(size, count - start) }, (_x, j) => make(start + j))));
  }
  return out;
}
async function sendUnpaid(n: number): Promise<string[]> {
  const made = await inBatches(n, 20, i => http('Cashier', 'POST', '/api/pos/orders', delivery(i), key()));
  expect(made.every(r => r.status === 201)).toBe(true);
  return made.map(r => r.json().id as string);
}
const handover = (rider: string, orderIds: string[]) =>
  http('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: orderIds, confirm_not_ready: true }, key());
const outOf = async (rider: string) => (await http('Cashier', 'GET', `/api/pos/riders/${rider}/outstanding`)).json() as {
  handovers: { id: string; amount_due: string }[];
};

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  ({ m, methods } = await f.setUpMenu());
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Bulk') })).json().id;
  for (let i = 0; i < 394; i += 1) {
    await h.ok('Owner', 'POST', '/api/pos/menu/items', {
      kind: 'ITEM', name: `Bulk item ${i} ${randomUUID().slice(0, 4)}`, name_ur: 'آئٹم', category_id: category, department_id: m.juiceDept,
      sizes: [{ name: 'Small', price: '200' }, { name: 'Large', price: '300' }],
    });
  }
  for (let i = 0; i < 19; i += 1) {
    await h.ok('Owner', 'POST', '/api/pos/menu/items', {
      kind: 'DEAL', name: `Bulk deal ${i} ${randomUUID().slice(0, 4)}`, category_id: category, price: '999',
      parts: [{ label: 'Drink', quantity: 1, kind: 'CHOICE', option_size_ids: [m.pepsi.size, m.sevenUp.size] }],
    });
  }
  for (let i = 0; i < 30; i += 1) {
    areas.push((await h.ok('Manager', 'POST', '/api/pos/delivery-areas', { name: `Area ${i} ${randomUUID().slice(0, 4)}`, delivery_charge: '100', return_minutes: 45 })).json());
    riders.push((await h.ok('Manager', 'POST', '/api/pos/riders', { name: `Rider ${i} ${randomUUID().slice(0, 4)}`, phone: '0300 1112223' })).json().id);
  }
  await f.openShift('Cashier', m.counter, '100000');
  await f.openShift('Cashier2', m.counter2, '5000');
  // POS-3 volume: 1 300 paid takeaway orders and 200 unpaid.
  expect((await inBatches(1300, 20, () => http('Cashier2', 'POST', '/api/pos/orders/pay-and-send', { ...small(m.counter2), payment: cash('300.00') }, key())))
    .every(r => r.status === 201)).toBe(true);
  expect((await inBatches(200, 20, () => http('Cashier2', 'POST', '/api/pos/orders', small(m.counter2), key()))).every(r => r.status === 201)).toBe(true);
  // 1 560 delivery orders paid before hand-over, handed in slips of 4 and received in receipts of 4 (nothing due).
  const paid = await inBatches(1560, 20, i => http('Cashier', 'POST', '/api/pos/orders/pay-and-send', { ...delivery(i), payment: cash('400.00') }, key()));
  expect(paid.every(r => r.status === 201)).toBe(true);
  const paidIds = paid.map(r => r.json().order.id as string);
  const slips = await inBatches(390, 10, i => handover(riders[i % 30]!, paidIds.slice(i * 4, i * 4 + 4)));
  expect(slips.every(r => r.status === 201)).toBe(true);
  const received = await inBatches(390, 10, i => {
    const slip = slips[i]!.json().slip;
    return http('Cashier', 'POST', `/api/pos/riders/${slip.rider.id}/receipts`, {
      handovers: slip.handovers.map((x: { id: string }) => ({ handover_id: x.id })), change_slip_ids: [], expected_total: '0',
    }, key());
  });
  expect(received.every(r => r.status === 201)).toBe(true);
  await h.admin.query('ANALYZE');
}, 900_000);
afterAll(async () => { await h.tearDown(); });

const SPEED_TEST_TIMEOUT_MS = 180_000;

describe('POS-4 speed (15.4)', () => {
  it('hand-over of 1 and of 4 orders (40 runs each): p95 < 200 ms; POS_RIDER and POS_ORDER on another POS stream p95 < 1 s', async () => {
    const orders = await sendUnpaid(200);
    await sleep(1500);
    const stream = await h.openStream(h.users.Cashier2!.token, 'POS_RIDER,POS_ORDER');
    await stream.waitFor(e => e.event === 'hello');
    const one: number[] = [];
    const four: number[] = [];
    const riderLatency: number[] = [];
    const orderLatency: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const started = performance.now();
      const response = await handover(riders[i % 20]!, [orders[i]!]);
      expect(response.status).toBe(201);
      one.push(response.ms);
      if (i < 20) {
        const version = response.json().rider.live_version;
        riderLatency.push((await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_RIDER' && (e.data.fields as { live_version: string }).live_version === version, 2000)).at - started);
        orderLatency.push((await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_ORDER' && e.data.id === orders[i], 2000)).at - started);
      }
    }
    for (let i = 0; i < 40; i += 1) {
      const response = await handover(riders[i % 20]!, orders.slice(40 + i * 4, 44 + i * 4));
      expect(response.status).toBe(201);
      four.push(response.ms);
    }
    stream.close();
    expect(report('POST /api/pos/riders/:id/handovers (1 order)', one).p95).toBeLessThan(200);
    expect(report('POST /api/pos/riders/:id/handovers (4 orders)', four).p95).toBeLessThan(200);
    expect(report('hand-over -> POS_RIDER on another POS stream', riderLatency).p95).toBeLessThan(1000);
    expect(report('hand-over -> POS_ORDER on another POS stream', orderLatency).p95).toBeLessThan(1000);
  }, SPEED_TEST_TIMEOUT_MS);

  it('receipt of 10 orders, one request (40 runs): p95 < 200 ms; POS_RIDER on another POS stream p95 < 1 s', async () => {
    // Top up: every one of the 20 riders holds 20 unpaid OUT orders (400 in all).
    for (let r = 0; r < 20; r += 1) {
      let out = (await outOf(riders[r]!)).handovers.length;
      while (out < 20) {
        const take = Math.min(4, 20 - out);
        const ids = await sendUnpaid(take);
        expect((await handover(riders[r]!, ids)).status).toBe(201);
        out += take;
      }
    }
    expect(await h.count(`SELECT count(*) AS n FROM pos_rider_handover WHERE status = 'OUT'`)).toBe(400);
    await sleep(1500);
    const stream = await h.openStream(h.users.Cashier2!.token, 'POS_RIDER');
    await stream.waitFor(e => e.event === 'hello');
    const times: number[] = [];
    const latency: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const rider = riders[i % 20]!;
      const ten = (await outOf(rider)).handovers.slice(0, 10);
      const started = performance.now();
      const response = await http('Cashier', 'POST', `/api/pos/riders/${rider}/receipts`, {
        handovers: ten.map(x => ({ handover_id: x.id })), change_slip_ids: [], expected_total: '4000.00',
      }, key());
      expect([response.status, response.json().receipt?.lines.length]).toEqual([201, 10]);
      times.push(response.ms);
      if (i < 20) {
        const version = response.json().rider.live_version;
        latency.push((await stream.waitFor(e => e.event === 'data' && e.data.type === 'POS_RIDER' && (e.data.fields as { live_version: string }).live_version === version, 2000)).at - started);
      }
    }
    stream.close();
    expect(report('POST /api/pos/riders/:id/receipts (10 orders, cash)', times).p95).toBeLessThan(200);
    expect(report('receipt -> POS_RIDER on another POS stream', latency).p95).toBeLessThan(1000);
  }, SPEED_TEST_TIMEOUT_MS);

  it('reads with 30 riders, 40 OUT and 2 000 hand-overs in the day: outstanding list, one rider (10 OUT), start: p95 < 200 ms', async () => {
    const ids = await sendUnpaid(40);
    for (let i = 0; i < 10; i += 1) expect((await handover(riders[i < 3 ? 0 : i]!, ids.slice(i * 4, i * 4 + 4))).status).toBe(201);
    expect(await h.count(`SELECT count(*) AS n FROM pos_rider_handover WHERE status = 'OUT'`)).toBe(40);
    expect(await h.count(`SELECT count(*) AS n FROM pos_rider_handover`)).toBe(2000);
    const list: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const response = await http('Cashier', 'GET', '/api/pos/riders/outstanding');
      expect([response.status, response.json().riders.length]).toEqual([200, 30]);
      list.push(response.ms);
    }
    expect(report('GET /api/pos/riders/outstanding (30 riders, 40 OUT, 2 000 hand-overs)', list).p95).toBeLessThan(200);
    const one: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const response = await http('Cashier', 'GET', `/api/pos/riders/${riders[0]}/outstanding`);
      expect([response.status, response.json().handovers.length]).toEqual([200, 12]);
      one.push(response.ms);
    }
    expect(report('GET /api/pos/riders/:id/outstanding (12 OUT)', one).p95).toBeLessThan(200);
    const start: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const response = await http('Cashier', 'GET', '/api/pos/start');
      // 30 areas + the fixture area of the POS-3 fixtures.
      expect([response.status, response.json().delivery_areas.length, response.json().riders.length]).toEqual([200, 31, 30]);
      start.push(response.ms);
    }
    expect(report('GET /api/pos/start (with 30 areas and 30 riders)', start).p95).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);

  it('"rider late" after the due time, by the worker polling every 5 s as in production (no wake-up): within one poll (≤ 5 s, target ≤ 1 minute)', async () => {
    const runtime = notificationRuntimeOf(h.app)!;
    while (await runtime.processor.processOne()) { /* drain what is due */ }
    // The first rider left three times: the returns of his earlier trips are written (UI Counter 8), so they give no alert.
    const out = (await h.admin.query(`SELECT id FROM pos_rider_handover WHERE status = 'OUT' AND returned_at IS NULL ORDER BY id LIMIT 5`)).rows.map(r => r.id as string);
    const runner = new NotificationWorkerRunner(runtime.processor, { error: () => undefined }, 5000);
    runner.start();
    await sleep(100);
    const due = Date.now() + 1000;
    await h.admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() + interval '1 second'
                         WHERE event_type = 'pos.rider_overdue' AND entity_id = ANY($1::uuid[])`, [out]);
    const latencies: number[] = [];
    const seen = new Set<string>();
    while (seen.size < out.length && Date.now() - due < 15_000) {
      await sleep(50);
      const rows = (await h.admin.query(`SELECT DISTINCT entity_id::text AS id FROM notification WHERE event_type = 'pos.rider_overdue' AND entity_id = ANY($1::uuid[])`,
        [out])).rows;
      for (const row of rows) if (!seen.has(row.id)) { seen.add(row.id); latencies.push(Date.now() - due); }
    }
    await runner.stop();
    expect(seen.size).toBe(out.length);
    expect(report('"rider late" notification after the due time (worker poll 5 s)', latencies).p95).toBeLessThan(60_000);
  }, SPEED_TEST_TIMEOUT_MS);
});
