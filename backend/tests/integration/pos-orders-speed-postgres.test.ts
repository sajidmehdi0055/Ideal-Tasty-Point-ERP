import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * POS-2 speed over real HTTP on localhost (docs/engineering/pos-2-contract.md
 * 13.5, ADR-0021 D-03). Data volume: the POS-1 menu volume (400 items + 20
 * deals), 1 500 orders in the day, 200 open tickets in one department and 600
 * open in the branch. Measured with fetch against the listening server (JSON,
 * compression as a browser asks for it); percentiles printed for the report.
 */
const h = createHarness('pos2sp');
type Menu = Awaited<ReturnType<typeof h.menuFixtures>>;
let m: Menu;
const ADDON_NAME = 'اضافی پنیر';

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const report = (label: string, values: number[]) => {
  const line = `${label}: n=${values.length} p50=${percentile(values, 50).toFixed(1)} ms p95=${percentile(values, 95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms`;
  process.stderr.write(`[pos2-speed] ${line}\n`);
  return { p50: percentile(values, 50), p95: percentile(values, 95) };
};
async function http(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${path}`, {
    method, headers: { authorization: `Bearer ${h.users[who]!.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, ms: performance.now() - started, json: () => JSON.parse(text), bytes: text.length };
}
/** A 3-line Pizza ticket with Urdu names, an add-on and an instruction, plus a drink and a juice (3 tickets). */
const bigOrder = () => ({
  pos_counter_id: m.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '4700.00',
  lines: [
    { kind: 'ITEM', size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese], instruction: 'Extra crispy, no onion', expected_line_total: '1350.00' },
    { kind: 'ITEM', size_id: m.pizza.large, quantity: 1, addon_ids: [m.cheese], instruction: 'کم مرچ', expected_line_total: '1750.00' },
    { kind: 'ITEM', size_id: m.pizza.medium, quantity: 1, instruction: 'Cut in 8', expected_line_total: '1200.00' },
    { kind: 'ITEM', size_id: m.pepsi.size, quantity: 1, expected_line_total: '100.00' },
    { kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' },
  ],
});
const smallOrder = () => ({
  pos_counter_id: m.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '300.00',
  lines: [{ kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' }],
});
/** A 10-line order on 3 departments (the 13.5 create check). */
const tenLines = () => ({
  pos_counter_id: m.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '6600.00',
  lines: [
    ...Array.from({ length: 4 }, () => ({ kind: 'ITEM', size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese], instruction: 'No onion', expected_line_total: '1350.00' })),
    ...Array.from({ length: 3 }, () => ({ kind: 'ITEM', size_id: m.pepsi.size, quantity: 1, expected_line_total: '100.00' })),
    ...Array.from({ length: 3 }, () => ({ kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' })),
  ],
});
const create = (who: string, body: unknown) => http(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': `k-${randomUUID()}` });

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Manager', 'MANAGER');
  m = await h.menuFixtures();
  // POS-1 menu volume: 400 items and 20 deals in all.
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Bulk') })).json().id;
  for (let i = 0; i < 395; i += 1) {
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
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  await h.ok('Cashier', 'POST', '/api/pos/days/start', {});
  // 1 300 orders handed over, then 200 open orders of 3 tickets each (200 open in Pizza, 600 in the branch): 1 500 in the day.
  for (let batch = 0; batch < 1300; batch += 20) {
    const made = await Promise.all(Array.from({ length: 20 }, () => create('Cashier', smallOrder())));
    await Promise.all(made.map(order => http('Cashier', 'POST', `/api/pos/orders/${order.json().id}/done`, { confirm_not_ready: true })));
  }
  for (let batch = 0; batch < 200; batch += 20) {
    const made = await Promise.all(Array.from({ length: 20 }, () => create('Cashier', bigOrder())));
    expect(made.every(order => order.status === 201)).toBe(true);
  }
  expect(await h.count(`SELECT count(*) AS n FROM pos_order`)).toBe(1500);
  expect(await h.count(`SELECT count(*) AS n FROM kds_ticket WHERE status = 'NEW' AND department_id = $1`, [m.pizzaDept])).toBe(200);
}, 600_000);
afterAll(async () => { await h.tearDown(); });

/** A busy machine must not fail a speed test by the runner's clock; the p95 assertions stay (POS-1 re-check). */
const SPEED_TEST_TIMEOUT_MS = 90_000;

describe('POS-2 speed (13.5)', () => {
  it('send order -> KDS_TICKET on a department screen\'s stream: p95 < 1 s (20 sends)', async () => {
    const stream = await h.openStream(h.users.PizzaScreen!.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    const latencies: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const started = performance.now();
      const order = await create('Cashier', tenLines());
      expect(order.status).toBe(201);
      const ticket = order.json().tickets.find((t: { department_id: string }) => t.department_id === m.pizzaDept).id;
      const event = await stream.waitFor(e => e.event === 'data' && e.data.id === ticket, 2000);
      latencies.push(event.at - started);
    }
    stream.close();
    expect(report('send order -> KDS_TICKET event on the station stream', latencies).p95).toBeLessThan(1000);
  }, SPEED_TEST_TIMEOUT_MS);

  it('create a 10-line order on 3 departments: p95 < 200 ms over HTTP (50 sends)', async () => {
    const times: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const response = await create('Cashier', tenLines());
      expect(response.status).toBe(201);
      times.push(response.ms);
    }
    expect(report('POST /api/pos/orders (10 lines, 3 departments)', times).p95).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);

  it('department board with 200+ open tickets (one department) and the all-departments board: p95 < 200 ms', async () => {
    const station: number[] = [];
    let size = 0;
    for (let i = 0; i < 30; i += 1) {
      const response = await http('PizzaScreen', 'GET', '/api/kds/board');
      expect(response.status).toBe(200);
      const board = response.json();
      expect(board.open.length).toBeGreaterThanOrEqual(200);
      expect(JSON.stringify(board)).toContain(ADDON_NAME);
      size = response.bytes;
      station.push(response.ms);
    }
    process.stderr.write(`[pos2-speed] department board JSON: ${(size / 1024).toFixed(0)} KB before compression\n`);
    expect(report('GET /api/kds/board (STATION, 200+ open tickets)', station).p95).toBeLessThan(200);
    const all: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const response = await http('Manager', 'GET', '/api/kds/board');
      expect(response.json().open.length).toBe(500);
      all.push(response.ms);
    }
    expect(report('GET /api/kds/board (all departments, 500 of 600+ open)', all).p95).toBeLessThan(400);
  }, SPEED_TEST_TIMEOUT_MS);

  it('Ready of a ticket: p95 < 300 ms; GET /api/pos/start with the open board: p95 < 200 ms', async () => {
    const board = (await http('PizzaScreen', 'GET', '/api/kds/board')).json();
    // POS-3 21 (QA flaky watch): the first Readies warm the prepared statements, the pool and the JIT and are
    // not counted; 80 measured samples (was 40 with no warm-up) so one slow outlier of a busy runner does not
    // decide the p95. The 300 ms target is unchanged, so a real regression still fails.
    const WARM_UP = 5;
    const SAMPLES = 80;
    expect(board.open.length).toBeGreaterThanOrEqual(WARM_UP + SAMPLES);
    const times: number[] = [];
    for (const [index, ticket] of board.open.slice(0, WARM_UP + SAMPLES).entries()) {
      const response = await http('PizzaScreen', 'POST', `/api/kds/tickets/${ticket.id}/ready`, {});
      expect(response.status).toBe(200);
      if (index >= WARM_UP) times.push(response.ms);
      await new Promise(resolve => setTimeout(resolve, 110)); // under the 10-per-second write limit
    }
    expect(times).toHaveLength(SAMPLES);
    expect(report('POST /api/kds/tickets/:id/ready (3-line ticket)', times).p95).toBeLessThan(300);
    const start: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const response = await http('Cashier', 'GET', '/api/pos/start');
      expect(response.status).toBe(200);
      start.push(response.ms);
    }
    expect(report('GET /api/pos/start (200+ open orders)', start).p95).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);
});
