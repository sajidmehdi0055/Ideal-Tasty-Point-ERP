import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key as recipeKey, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * POS-6 speed (docs/engineering/pos-6-contract.md 12.4 with 17.8; ADR-0021
 * D-03) over real localhost HTTP as the runtime role.
 *
 * Volume (QA): the POS-1 menu (400 items), 10 Pizza sizes with 3-item
 * recipes and an add-on recipe; a ledger of 600 000 movements over 60 days
 * at 8 department locations x 5 stock items (540 000 SALE, 30 000
 * TRANSFER_IN, 30 000 ADJUSTMENT) and 20 000 consumptions (85 % DEDUCTED with
 * 3 linked SALE movements and a SIZE part, 10 % NO_RECIPE with a
 * missing-recipe part, 5 % NO_LOCATION). The history is bulk-loaded as the
 * schema owner with triggers off (session_replication_role = replica): order
 * line ids of the history are synthetic and the SALE rows beyond the
 * consumptions' links are unlinked filler. Everything measured runs through
 * the real routes with every trigger on.
 */
const h = createHarness('pos6sp');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const sizes: string[] = [];
let dayId = '';
const RUNS = 60;
const WARM_UP = 3;
/** KDS writes are spaced as the contract asks (each call >= 1.1 s apart). */
const KDS_SPACING_MS = 1100;

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const report = (label: string, values: number[]) => {
  const line = `${label}: n=${values.length} p50=${percentile(values, 50).toFixed(1)} ms p95=${percentile(values, 95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms`;
  process.stderr.write(`[pos6-speed] ${line}\n`);
  return { p50: percentile(values, 50), p95: percentile(values, 95) };
};
async function http(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${path}`, {
    method, headers: { authorization: `Bearer ${h.users[who]!.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, ms: performance.now() - started, text, json: () => JSON.parse(text) as Json };
}
const line = (item_id: string, quantity: string) => ({ item_id, pack_variant_id: null, quantity });
async function saveRecipe(target: string, lines: Json[]) {
  const response = await h.call('Owner', 'PUT', `/api/inventory/recipes/${target}`, { base_version_id: null, lines }, recipeKey());
  if (response.statusCode >= 300) throw new Error(`recipe: ${response.statusCode} ${response.body}`);
}
/** A 10-line ticket: 10 different sizes, quantity 2, one add-on each (12.4). */
async function tenLineOrder(): Promise<Json> {
  const response = await http('Cashier', 'POST', '/api/pos/orders', {
    pos_counter_id: f.menu.counter, order_type: 'TAKEAWAY', menu_version: await h.menuVersion(), expected_total: '23000.00',
    lines: sizes.map(size_id => ({ kind: 'ITEM', size_id, quantity: 2, addon_ids: [f.menu.cheese], expected_line_total: '2300.00' })),
  }, { 'idempotency-key': `k-${randomUUID()}` });
  if (response.status !== 201) throw new Error(`order: ${response.status} ${response.text}`);
  return response.json();
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('PizzaScreen', 'STATION', { department: f.menu.pizzaDept });
  // 8 department locations: Pizza and 7 more kitchens; Pizza linked before the day.
  const locations = [f.pizzaLoc.id];
  for (let i = 0; i < 7; i += 1) {
    locations.push((await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq(`Dept kitchen ${i}`), location_type: 'KITCHEN' }, 201)).json().id);
  }
  await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
  // 10 Pizza sizes with a 3-item recipe, each with the Extra cheese add-on (which has its own recipe).
  const group = (await h.admin.query('SELECT addon_group_id FROM menu_addon WHERE id = $1', [f.menu.cheese])).rows[0].addon_group_id as string;
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Speed') })).json().id;
  for (let i = 0; i < 10; i += 1) {
    const item = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq(`Speed pizza ${i}`), category_id: category,
      department_id: f.menu.pizzaDept, sizes: [{ name: 'Regular', price: '1000' }], addon_group_ids: [group] })).json();
    sizes.push(item.sizes[0].id);
    await saveRecipe(item.sizes[0].id, [line(f.dough.id, '1'), line(f.cheese.id, '0.15'), line(f.sauce.id, '0.1')]);
  }
  await saveRecipe(f.menu.cheese, [line(f.cheese.id, '0.05')]);
  // The POS-1 menu volume: 400 items in all.
  const existing = await h.count(`SELECT count(*) AS n FROM menu_item`);
  for (let i = existing; i < 400; i += 1) {
    await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: `Bulk item ${i} ${randomUUID().slice(0, 4)}`, category_id: category,
      department_id: f.menu.juiceDept, sizes: [{ name: 'Small', price: '200' }, { name: 'Large', price: '300' }] });
  }
  const bulkSizes = (await h.admin.query(`SELECT s.id FROM menu_item_size s JOIN menu_item i ON i.id = s.menu_item_id WHERE i.name LIKE 'Bulk item %' ORDER BY s.id`))
    .rows.map(r => r.id as string);
  const versions = (await h.admin.query(
    `SELECT r.target_id, v.id FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE' WHERE r.target_id = ANY($1::uuid[])`, [sizes])).rows;
  const versionOf = new Map(versions.map(r => [r.target_id as string, r.id as string]));

  // The history (ledger 600 000 movements, 20 000 consumptions), triggers off.
  const loaded = performance.now();
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(
      `CREATE TEMP TABLE vol ON COMMIT DROP AS
       SELECT g, gen_random_uuid() AS id, ($1::uuid[])[1 + g % 5] AS item_id, ($2::uuid[])[1 + (g / 5) % 8] AS location_id,
              CASE WHEN g % 20 = 0 THEN 'TRANSFER_IN' WHEN g % 20 = 1 THEN 'ADJUSTMENT' ELSE 'SALE' END AS movement_type,
              now() - interval '60 days' + g * (interval '60 days' - interval '1 hour') / 600000 AS created_at
       FROM generate_series(0, 599999) g`,
      [[f.dough.id, f.cheese.id, f.sauce.id, f.oil.id, f.chicken.id], locations]);
    await client.query('CREATE UNIQUE INDEX ON vol (g)');
    await client.query('ANALYZE vol');
    await client.query(
      `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at, ledger_seq)
       SELECT id, item_id, location_id, movement_type,
              CASE movement_type WHEN 'TRANSFER_IN' THEN 5 WHEN 'ADJUSTMENT' THEN -0.5 ELSE -0.15 END,
              CASE movement_type WHEN 'ADJUSTMENT' THEN 'Speed volume correction' END, created_at, nextval('stock_movement_ledger_seq')
       FROM (SELECT * FROM vol ORDER BY g) v`);
    // Consumption k uses block b = 6k + 1 of 5 movements (one location, 5 items, all SALE).
    await client.query(
      `CREATE TEMP TABLE con ON COMMIT DROP AS
       SELECT k, gen_random_uuid() AS id, 6 * k + 1 AS b,
              CASE WHEN k % 20 = 0 THEN 'NO_RECIPE' WHEN k % 20 = 1 THEN 'NO_LOCATION' ELSE 'DEDUCTED' END AS kind
       FROM generate_series(0, 19999) k`);
    await client.query(
      `INSERT INTO sale_consumption (id, branch_id, order_line_id, ready_seq, kind, cause, location_id, menu_item_size_id, quantity, movement_count,
                                    actor_id, actor_role, created_at)
       SELECT c.id, $1, gen_random_uuid(), 1, c.kind, 'READY', CASE WHEN c.kind = 'NO_LOCATION' THEN NULL ELSE v.location_id END,
              CASE WHEN c.kind = 'DEDUCTED' THEN ($2::uuid[])[1 + c.k % 10] ELSE ($3::uuid[])[1 + c.k % cardinality($3::uuid[])] END,
              1, CASE WHEN c.kind = 'DEDUCTED' THEN 3 ELSE 0 END, $4, 'OWNER', v.created_at
       FROM con c JOIN vol v ON v.g = c.b * 5`,
      [BRANCH, sizes, bulkSizes, h.users.Owner!.id]);
    await client.query(
      `INSERT INTO sale_consumption_part (consumption_id, part_no, target_kind, target_id, quantity, recipe_version_id)
       SELECT c.id, 1, 'SIZE', s.menu_item_size_id, 1,
              CASE WHEN c.kind = 'DEDUCTED' THEN (SELECT x.v FROM unnest($1::uuid[], $2::uuid[]) AS x(t, v) WHERE x.t = s.menu_item_size_id) END
       FROM con c JOIN sale_consumption s ON s.id = c.id WHERE c.kind IN ('DEDUCTED', 'NO_RECIPE')`,
      [sizes, sizes.map(s => versionOf.get(s)!)]);
    await client.query(
      `INSERT INTO sale_movement (movement_id, branch_id, consumption_id, direction, item_id, location_id, quantity_base)
       SELECT v.id, $1, c.id, 'SALE', v.item_id, v.location_id, 0.15
       FROM con c CROSS JOIN generate_series(0, 2) o JOIN vol v ON v.g = c.b * 5 + o WHERE c.kind = 'DEDUCTED'`, [BRANCH]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  for (const table of ['stock_movement', 'sale_consumption', 'sale_consumption_part', 'sale_movement']) await h.admin.query(`ANALYZE ${table}`);
  process.stderr.write(`[pos6-speed] history loaded in ${Math.round(performance.now() - loaded)} ms\n`);
  expect(await h.count(`SELECT count(*) AS n FROM stock_movement`)).toBeGreaterThanOrEqual(600_000);
  expect(await h.count(`SELECT count(*) AS n FROM stock_movement WHERE movement_type = 'SALE'`)).toBeGreaterThanOrEqual(540_000);
  expect(await h.count(`SELECT count(*) AS n FROM sale_consumption`)).toBe(20_000);
  expect(await h.count(`SELECT count(*) AS n FROM menu_item`)).toBeGreaterThanOrEqual(400);

  dayId = (await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201)).json().id;
  await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: f.menu.counter, opening_float: '0' }, 201);
}, 900_000);
afterAll(async () => { await h.tearDown(); });

describe('POS-6 speed (12.4, 600 000 movements)', () => {
  it('STATION Ready of a 10-line ticket with deduction, recall of 10 lines, Done-with-hand-over of 10 lines: p95 < 200 ms', async () => {
    const orders: Json[] = [];
    for (let i = 0; i < RUNS + WARM_UP; i += 1) orders.push(await tenLineOrder());
    const readyMs: number[] = [];
    const recallMs: number[] = [];
    const doneMs: number[] = [];
    for (const [i, order] of orders.entries()) {
      const ticket = order.tickets.find((t: Json) => t.department_id === f.menu.pizzaDept).id as string;
      const ready = await http('PizzaScreen', 'POST', `/api/kds/tickets/${ticket}/ready`, {});
      expect(ready.status, ready.text).toBe(200);
      await sleep(KDS_SPACING_MS);
      const back = await http('PizzaScreen', 'POST', `/api/kds/tickets/${ticket}/recall`, {});
      expect(back.status, back.text).toBe(200);
      const done = await http('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true });
      expect(done.status, done.text).toBe(200);
      if (i >= WARM_UP) { readyMs.push(ready.ms); recallMs.push(back.ms); doneMs.push(done.ms); }
      await sleep(KDS_SPACING_MS);
    }
    // Every line: one READY consumption taken back, one HANDOVER consumption open; 30 SALE + 30 reversals + 30 SALE per order.
    const lineIds = orders.flatMap(o => o.lines.map((l: Json) => l.id as string));
    const kinds = (await h.admin.query(
      `SELECT cause, kind, reversed_at IS NULL AS open, count(*)::int AS n, sum(movement_count)::int AS moves
       FROM sale_consumption WHERE order_line_id = ANY($1::uuid[]) GROUP BY 1, 2, 3 ORDER BY 1`, [lineIds])).rows;
    expect(kinds).toEqual([
      { cause: 'HANDOVER', kind: 'DEDUCTED', open: true, n: lineIds.length, moves: lineIds.length * 3 },
      { cause: 'READY', kind: 'DEDUCTED', open: false, n: lineIds.length, moves: lineIds.length * 3 },
    ]);
    const ready = report('POST /api/kds/tickets/:id/ready (STATION, 10 lines x 3 items + add-on, deduction)', readyMs);
    const recall = report('POST /api/kds/tickets/:id/recall (10 lines, take-back)', recallMs);
    const done = report('POST /api/pos/orders/:id/done (confirm_not_ready, 10 lines HANDOVER deduction)', doneMs);
    expect(ready.p95).toBeLessThan(200);
    expect(recall.p95).toBeLessThan(200);
    expect(done.p95).toBeLessThan(200);
  }, 600_000);

  it('7.1, 7.2 (one day, all locations), 7.3: p95 < 200 ms; the minus list figure is reported', async () => {
    const measure = async (label: string, who: string, path: string, assertP95: boolean) => {
      const times: number[] = [];
      for (let i = 0; i < 30 + WARM_UP; i += 1) {
        const response = await http(who, 'GET', path);
        expect(response.status, response.text).toBe(200);
        if (i >= WARM_UP) times.push(response.ms);
      }
      const result = report(label, times);
      if (assertP95) expect(result.p95).toBeLessThan(200);
      return result;
    };
    const day = (from: Date) => `from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(new Date(from.getTime() + 86_400_000).toISOString())}`;
    const missing = await http('Owner', 'GET', '/api/inventory/sales-without-recipe');
    expect(missing.json().rows.length).toBeGreaterThan(0);
    await measure('GET /api/inventory/sales-without-recipe (default 7 days)', 'Owner', '/api/inventory/sales-without-recipe', true);
    const month = `from=${encodeURIComponent(new Date(Date.now() - 31 * 86_400_000 + 60_000).toISOString())}&to=${encodeURIComponent(new Date().toISOString())}`;
    await measure('GET /api/inventory/sales-without-recipe (31 days, include_fixed)', 'Owner', `/api/inventory/sales-without-recipe?${month}&include_fixed=true`, true);
    const pastDay = day(new Date(Date.now() - 30 * 86_400_000));
    const usage = await http('Owner', 'GET', `/api/inventory/sales-usage?${pastDay}`);
    expect(usage.json().locations.length).toBeGreaterThanOrEqual(4);
    await measure('GET /api/inventory/sales-usage (one day, all locations)', 'Owner', `/api/inventory/sales-usage?${pastDay}`, true);
    await measure('GET /api/inventory/sales-usage (today, all locations)', 'Owner', '/api/inventory/sales-usage', true);
    await measure('GET /api/pos/days/:id/department-counts', 'Owner', `/api/pos/days/${dayId}/department-counts`, true);
    const minus = await measure('GET /api/stock/negative-balances (minus list, 600 000 movements)', 'Owner', '/api/stock/negative-balances', false);
    process.stderr.write(`[pos6-speed] minus list p95 ${minus.p95.toFixed(1)} ms (ADR-0021 list target 200 ms; contract 2.5 risk)\n`);
  }, 300_000);
});
