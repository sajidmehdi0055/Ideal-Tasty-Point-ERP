import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { pos3, type Menu, type Methods } from './helpers/pos3-fixtures.js';

/**
 * POS-3 speed over real HTTP on localhost (docs/engineering/pos-3-contract.md
 * 14.4, ADR-0021 D-03). Data volume: the POS-1 menu volume (400 items + 20
 * deals), 1 500 orders in the day (1 300 paid: 600 in the measured cashier's
 * shift, 700 in four other shifts; 200 unpaid), 5 shifts, 2 000 customers with
 * 20 ledger entries each. Measured with fetch against the listening server;
 * percentiles printed for the report.
 */
const h = createHarness('pos3sp');
const f = pos3(h);
let m: Menu;
let methods: Methods;

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const report = (label: string, values: number[]) => {
  const line = `${label}: n=${values.length} p50=${percentile(values, 50).toFixed(1)} ms p95=${percentile(values, 95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms`;
  process.stderr.write(`[pos3-speed] ${line}\n`);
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
const key = () => ({ 'idempotency-key': `k-${randomUUID()}` });
/** A 10-line order on 3 departments, 6 600.00 (POS-2's 13.5 order). */
const tenLines = (counter: string) => ({
  pos_counter_id: counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '6600.00',
  lines: [
    ...Array.from({ length: 4 }, () => ({ kind: 'ITEM', size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese], instruction: 'No onion', expected_line_total: '1350.00' })),
    ...Array.from({ length: 3 }, () => ({ kind: 'ITEM', size_id: m.pepsi.size, quantity: 1, expected_line_total: '100.00' })),
    ...Array.from({ length: 3 }, () => ({ kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' })),
  ],
});
const cashCard = () => ({ expected_bill_total: '6600.00', parts: [{ method_id: methods.card, amount: '2600.00', reference: '4321' },
  { method_id: methods.cash, amount: '4000.00', tendered: '5000.00' }] });
const small = (counter: string) => ({ pos_counter_id: counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: '300.00',
  lines: [{ kind: 'ITEM', size_id: m.mango.size, quantity: 1, expected_line_total: '300.00' }] });
const cash300 = () => ({ expected_bill_total: '300.00', parts: [{ method_id: methods.cash, amount: '300.00', tendered: '500.00' }] });
const counters: string[] = [];
const cashiers = ['Cashier', 'Cashier2', 'Cashier3', 'Cashier4', 'Cashier5'];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  for (const who of cashiers) await h.addUser(who, 'CASHIER');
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
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  counters.push(m.counter, m.counter2, m.counter3);
  for (let i = 0; i < 2; i += 1) counters.push((await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id);
  for (const [i, who] of cashiers.entries()) await f.openShift(who, counters[i]!, '5000');
  // 600 bills (and 600 SALE entries) in the measured shift; 700 in the four others; 200 unpaid.
  for (let batch = 0; batch < 600; batch += 20) {
    const made = await Promise.all(Array.from({ length: 20 }, () => http('Cashier', 'POST', '/api/pos/orders/pay-and-send', { ...small(m.counter), payment: cash300() }, key())));
    expect(made.every(r => r.status === 201)).toBe(true);
  }
  for (let batch = 0; batch < 700; batch += 20) {
    const made = await Promise.all(Array.from({ length: 20 }, (_x, i) => {
      const who = cashiers[1 + ((batch + i) % 4)]!;
      return http(who, 'POST', '/api/pos/orders/pay-and-send', { ...small(counters[cashiers.indexOf(who)]!), payment: cash300() }, key());
    }));
    expect(made.every(r => r.status === 201)).toBe(true);
  }
  for (let batch = 0; batch < 200; batch += 20) {
    const made = await Promise.all(Array.from({ length: 20 }, () => http('Cashier2', 'POST', '/api/pos/orders', small(m.counter2), key())));
    expect(made.every(r => r.status === 201)).toBe(true);
  }
  expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(1500);
  expect(await h.count('SELECT count(*) AS n FROM pos_bill')).toBe(1300);
  // 2 000 customers with 20 ledger entries each (volume only; written as the schema owner past the guards).
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(`INSERT INTO pos_customer (id, branch_id, name, phone, credit_allowed, credit_limit, created_by)
                        SELECT gen_random_uuid(), 'branch-main', 'Bulk customer ' || g, '0333' || lpad(g::text, 7, '0'), true, 5000, $1
                        FROM generate_series(1, 2000) g`, [h.users.Owner!.id]);
    await client.query(`INSERT INTO pos_customer_ledger (id, branch_id, customer_id, entry_no, kind, amount, balance_after, note, collection_id, created_by)
                        SELECT gen_random_uuid(), 'branch-main', c.id, e, CASE WHEN e = 1 THEN 'OPENING' ELSE 'COLLECTION' END,
                               CASE WHEN e = 1 THEN 1000 ELSE -10 END, 1000 - 10 * (e - 1), CASE WHEN e = 1 THEN 'opening' END,
                               CASE WHEN e = 1 THEN NULL ELSE gen_random_uuid() END, $1
                        FROM pos_customer c CROSS JOIN generate_series(1, 20) e WHERE c.name LIKE 'Bulk customer %'`, [h.users.Owner!.id]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  await h.admin.query('ANALYZE');
}, 900_000);
afterAll(async () => { await h.tearDown(); });

const SPEED_TEST_TIMEOUT_MS = 120_000;

describe('POS-3 speed (14.4)', () => {
  it('Pay & Send, 10 lines on 3 departments, cash + card: p95 < 200 ms over HTTP (50 sends)', async () => {
    const times: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const response = await http('Cashier', 'POST', '/api/pos/orders/pay-and-send', { ...tenLines(m.counter), payment: cashCard() }, key());
      expect(response.status).toBe(201);
      times.push(response.ms);
    }
    expect(report('POST /api/pos/orders/pay-and-send (10 lines, cash + card)', times).p95).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);

  it('Pay & Send -> KDS_TICKET on a department screen\'s stream: p95 < 1 s (20 sends)', async () => {
    const stream = await h.openStream(h.users.PizzaScreen!.token, 'KDS_TICKET');
    await stream.waitFor(e => e.event === 'hello');
    const latencies: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const started = performance.now();
      const response = await http('Cashier', 'POST', '/api/pos/orders/pay-and-send', { ...tenLines(m.counter), payment: cashCard() }, key());
      expect(response.status).toBe(201);
      const ticket = response.json().order.tickets.find((t: { department_id: string }) => t.department_id === m.pizzaDept).id;
      const event = await stream.waitFor(e => e.event === 'data' && e.data.id === ticket, 2000);
      latencies.push(event.at - started);
    }
    stream.close();
    expect(report('Pay & Send -> KDS_TICKET event on the station stream', latencies).p95).toBeLessThan(1000);
  }, SPEED_TEST_TIMEOUT_MS);

  it('GET /api/pos/orders/unpaid with 200 unpaid orders, GET /api/pos/start and GET /api/kds/board: p95 < 200 ms', async () => {
    const unpaid: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const response = await http('Cashier', 'GET', '/api/pos/orders/unpaid?limit=200');
      expect([response.status, response.json().length]).toEqual([200, 200]);
      unpaid.push(response.ms);
    }
    expect(report('GET /api/pos/orders/unpaid (200 unpaid of 1 500)', unpaid).p95).toBeLessThan(200);
    const start: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const response = await http('Cashier', 'GET', '/api/pos/start');
      expect(response.status).toBe(200);
      start.push(response.ms);
    }
    expect(report('GET /api/pos/start (shift, methods, settings, counts, board)', start).p95).toBeLessThan(200);
    const board: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const response = await http('PizzaScreen', 'GET', '/api/kds/board');
      expect(response.status).toBe(200);
      board.push(response.ms);
    }
    expect(report('GET /api/kds/board (STATION)', board).p95).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);

  it('pay later (40 payments): p95 < 200 ms', async () => {
    const orders = (await http('Cashier2', 'GET', '/api/pos/orders/unpaid?limit=40')).json() as { id: string }[];
    const times: number[] = [];
    for (const order of orders) {
      const response = await http('Cashier2', 'POST', `/api/pos/orders/${order.id}/payments`, cash300(), key());
      expect(response.status).toBe(201);
      times.push(response.ms);
    }
    expect(times.length).toBe(40);
    expect(report('POST /api/pos/orders/:id/payments (cash)', times).p95).toBeLessThan(200);
  }, SPEED_TEST_TIMEOUT_MS);

  it('GET /api/pos/shifts/current with 600+ entries and 600+ bills in the shift: p95 < 200 ms, one request', async () => {
    const times: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const response = await http('Cashier', 'GET', '/api/pos/shifts/current');
      expect(response.status).toBe(200);
      const shift = response.json().shift;
      expect(shift.figures.bill_count).toBeGreaterThanOrEqual(600);
      expect([shift.entries.length, shift.entries_truncated]).toEqual([300, true]);
      times.push(response.ms);
    }
    expect(report('GET /api/pos/shifts/current (670 bills, 671 entries)', times).p95).toBeLessThan(200);
    const customers: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const response = await http('Cashier', 'GET', `/api/pos/customers?search=03330000${String(i).padStart(2, '0')}`);
      expect(response.status).toBe(200);
      customers.push(response.ms);
    }
    report('GET /api/pos/customers?search=<phone> (2 000 customers, 40 000 ledger rows)', customers);
  }, SPEED_TEST_TIMEOUT_MS);

  it('Approve -> POS_ORDER PAID on the cashier\'s stream: < 1 s (10 approvals)', async () => {
    const stream = await h.openStream(h.users.Cashier3!.token, 'POS_ORDER');
    await stream.waitFor(e => e.event === 'hello');
    const latencies: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const c = await f.customer({ credit_limit: '0' });
      const response = await http('Cashier3', 'POST', '/api/pos/orders/pay-and-send', {
        ...small(counters[2]!), payment: { expected_bill_total: '300.00', parts: [{ method_id: methods.credit, amount: '300.00', customer_id: c.id }],
          credit_over_limit: 'REQUEST_APPROVAL' },
      }, key());
      expect(response.status).toBe(201);
      const request = response.json().credit_request;
      const started = performance.now();
      const approved = await http('Manager', 'POST', `/api/pos/credit-requests/${request.id}/decision`, { decision: 'APPROVE' });
      expect(approved.status).toBe(200);
      const event = await stream.waitFor(e => e.event === 'data' && e.data.id === request.order_id && (e.data.fields as { payment_state: string }).payment_state === 'PAID', 2000);
      latencies.push(event.at - started);
    }
    stream.close();
    expect(report('Approve -> POS_ORDER PAID on the cashier stream', latencies).p95).toBeLessThan(1000);
  }, SPEED_TEST_TIMEOUT_MS);
});
