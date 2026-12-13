import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, key, RECEIVER_CODES } from './helpers/pur1-harness.js';
import { pur1 } from './helpers/pur1-flows.js';

/**
 * PUR-1 speed over real HTTP on localhost (docs/engineering/pur-1-contract.md
 * 14.4, ADR-0021 D-03). Data volume (the contract's DEFAULT): 3 purchasers,
 * 300 open POs (100 his) of 30 lines each, 20 000 purchaser purchases,
 * 200 000 purchase records and 300 000 stock movements; bulk-loaded as the
 * schema owner, then measured with fetch against the listening server. The
 * movements are spread over 300 items (1 000 each, in a store, its freezer
 * and a kitchen), 30 of which are on every PO: the contract gives the total,
 * not the spread (the worst case, all 300 000 on the PO's 30 items, is
 * reported in the build report).
 * Percentiles are printed for the report.
 */
const h = createHarness('pur1sp');
const f = pur1(h);
const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};
const report = (label: string, values: number[]) => {
  const line = `${label}: n=${values.length} p50=${percentile(values, 50).toFixed(1)} ms p95=${percentile(values, 95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms`;
  process.stderr.write(`[pur1-speed] ${line}\n`);
  return { p50: percentile(values, 50), p95: percentile(values, 95) };
};
async function http(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${path}`, {
    method, headers: { authorization: `Bearer ${h.users[who]!.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, ms: performance.now() - started, json: () => JSON.parse(text) };
}
const purchasers = ['Aslam', 'Bilal', 'Chand'];
let poIds: string[] = [];
let store = '';

beforeAll(async () => {
  await h.setUp();
  await f.init();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Keeper', 'STORE_KEEPER', { overrides: RECEIVER_CODES });
  for (const who of purchasers) await h.addUser(who, 'PURCHASER');
  const products = await f.products(30);
  const sup = await h.supplier();
  store = (await h.location('STORE')).id;
  const freezer = (await h.location('FREEZER', store)).id;
  const kitchen = (await h.location('KITCHEN')).id;
  const a = h.admin;
  await a.query('SET session_replication_role = replica');
  const items = products.map(p => p.item.id);
  const brands = products.map(p => p.brand.id);
  const packs = products.map(p => p.pack.id);
  // 300 open POs (100 per purchaser), 30 lines each.
  const users = purchasers.map(w => h.users[w]!.id);
  const pos = await a.query<{ id: string }>(
    `INSERT INTO purchase_order (id, po_number, branch_id, supplier_id, order_date, status, revision, assigned_purchaser_id, assigned_at, assigned_by)
     SELECT gen_random_uuid(), 'PO-' || lpad((900000 + g)::text, 6, '0'), 'branch-main', $1, (now() AT TIME ZONE 'Asia/Karachi')::date - (g % 20),
            'ISSUED', 1, ($2::uuid[])[1 + (g % 3)], now(), $3
     FROM generate_series(1, 300) g RETURNING id`,
    [sup.id, users, h.users.Manager!.id]);
  poIds = pos.rows.map(r => r.id);
  await a.query(
    `INSERT INTO purchase_order_line (id, purchase_order_id, revision, line_no, item_id, brand_id, pack_variant_id, ordered_quantity, rate)
     SELECT gen_random_uuid(), po.id, 1, n, ($2::uuid[])[n], ($3::uuid[])[n], ($4::uuid[])[n], 10 + n, 400 + n
     FROM unnest($1::uuid[]) AS po(id) CROSS JOIN generate_series(1, 30) n`,
    [poIds, items, brands, packs]);
  // 200 000 purchase records and 300 000 stock movements (store, its freezer and a kitchen).
  await a.query(
    `INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
     SELECT gen_random_uuid(), $1, ($2::uuid[])[1 + g % 30], ($3::uuid[])[1 + g % 30], ($4::uuid[])[1 + g % 30], 1, 400 + g % 97,
            (now() AT TIME ZONE 'Asia/Karachi')::date - (g % 700)
     FROM generate_series(1, 200000) g`,
    [sup.id, items, brands, packs]);
  const others = await a.query<{ id: string }>(
    `INSERT INTO item_master (id, item_code, branch_id, item_name, primary_item_type, base_uom_id, brand, active, needs_kitchen_approval)
     SELECT gen_random_uuid(), 'ITM-9' || lpad(g::text, 5, '0'), branch_id, item_name || ' ' || g, primary_item_type, base_uom_id, brand, true, false
     FROM item_master, generate_series(1, 270) g WHERE id = $1 RETURNING id`, [items[0]]);
  const allItems = [...items, ...others.rows.map(r => r.id)];
  await a.query(
    `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, ledger_seq)
     SELECT gen_random_uuid(), ($1::uuid[])[1 + g % 300], ($2::uuid[])[1 + (g / 300) % 3], 'ADJUSTMENT', 1 + g % 5, 'bulk', nextval('stock_movement_ledger_seq')
     FROM generate_series(1, 300000) g`,
    [allItems, [store, freezer, kitchen]]);
  // 20 000 submitted purchaser purchases with 2 lines each, on the POs of their purchaser.
  await a.query(
    `WITH p AS (
       SELECT g, gen_random_uuid() AS id, po.id AS po_id, po.assigned_purchaser_id AS purchaser
       FROM generate_series(1, 20000) g
       JOIN LATERAL (SELECT id, assigned_purchaser_id FROM purchase_order WHERE id = ($1::uuid[])[1 + g % 300]) po ON true
     ), ins AS (
       INSERT INTO purchaser_purchase (id, purchase_number, branch_id, purchase_order_id, purchaser_id, status, shop_name, purchased_on, no_bill,
                                       no_bill_reason, total, submitted_at, created_at, updated_at)
       SELECT id, 'PUR-' || lpad((800000 + g)::text, 6, '0'), 'branch-main', po_id, purchaser, 'SUBMITTED', 'Bazaar ' || (g % 50),
              (now() AT TIME ZONE 'Asia/Karachi')::date, g % 7 = 0, CASE WHEN g % 7 = 0 THEN 'no slip' END, 20,
              now() - make_interval(mins => g), now() - make_interval(mins => g), now() - make_interval(mins => g)
       FROM p RETURNING id, purchase_order_id
     )
     INSERT INTO purchaser_purchase_line (id, purchase_id, revision, line_no, purchase_order_line_id, pack_variant_id, quantity, rate, amount)
     SELECT gen_random_uuid(), ins.id, 1, l.line_no, l.id, l.pack_variant_id, 1, 10, 10
     FROM ins JOIN purchase_order_line l ON l.purchase_order_id = ins.purchase_order_id AND l.line_no IN (1, 2)`,
    [poIds]);
  await a.query('SET session_replication_role = origin');
  await a.query('ANALYZE');
}, 600_000);
afterAll(async () => { await h.tearDown(); }, 120_000);

describe('PUR-1 speed (14.4)', () => {
  it('GET /orders and GET /orders/:id with stock and prices: one request, under 200 ms (95 %)', async () => {
    const lists: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const r = await http('Aslam', 'GET', '/api/purchaser/orders');
      expect(r.status).toBe(200);
      if (i === 0) expect(r.json()).toHaveLength(100);
      lists.push(r.ms);
    }
    const mine = (await http('Aslam', 'GET', '/api/purchaser/orders')).json().map((o: { purchase_order_id: string }) => o.purchase_order_id);
    const details: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const r = await http('Aslam', 'GET', `/api/purchaser/orders/${mine[i % mine.length]}`);
      expect(r.status).toBe(200);
      const body = r.json();
      expect(body.lines).toHaveLength(30);
      expect(body.lines[0].prices.last).toHaveLength(2);
      expect(body.lines[0].stock.stores.length).toBe(1);
      details.push(r.ms);
    }
    expect(report('GET /orders (100 of 300 POs)', lists).p95).toBeLessThan(200);
    expect(report('GET /orders/:id (30 lines, stock + prices)', details).p95).toBeLessThan(200);
  });

  it('save purchase (4 lines, 2 photos already uploaded) under 300 ms; Manager list page (50) with summary under 200 ms (95 %)', async () => {
    const mine = (await http('Aslam', 'GET', '/api/purchaser/orders')).json().map((o: { purchase_order_id: string }) => o.purchase_order_id);
    const saves: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const order = (await http('Aslam', 'GET', `/api/purchaser/orders/${mine[i]}`)).json();
      const photos = [await f.photo('Aslam'), await f.photo('Aslam')];
      const body = f.body({ id: order.purchase_order_id }, order.lines.slice(0, 4).map((l: { purchase_order_line_id: string }) => [l.purchase_order_line_id, '2', '450']),
        { photo_ids: photos });
      const r = await http('Aslam', 'POST', '/api/purchaser/purchases', body, { 'idempotency-key': key() });
      expect(r.status).toBe(201);
      saves.push(r.ms);
    }
    expect(report('POST /purchases (submit, 4 lines, 2 photos)', saves).p95).toBeLessThan(300);
    const pages: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      const r = await http('Manager', 'GET', '/api/purchaser/purchases?scope=all&summary=true&limit=50');
      expect(r.status).toBe(200);
      expect(r.json()).toHaveLength(50);
      pages.push(r.ms);
    }
    expect(report('GET /purchases?scope=all&summary=true (50 of 20 000)', pages).p95).toBeLessThan(200);
    const uploads: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const bytes = Buffer.concat([f.photoBytes().subarray(0, -2), Buffer.from(randomUUID().repeat(16_000), 'latin1').subarray(0, 600_000).map(b => (b === 0xff ? 0x7f : b)), Buffer.from([0xff, 0xd9])]);
      const started = performance.now();
      const r = await f.upload('Bilal', bytes);
      expect(r.statusCode).toBe(201);
      uploads.push(performance.now() - started);
    }
    report('POST /photos 600 KB (localhost, informative)', uploads);
  });

  it('a receipt with 5 linked purchases costs at most 30 ms more than without', async () => {
    const order = (await http('Chand', 'GET', '/api/purchaser/orders')).json()[0];
    const detail = (await h.ok('Manager', 'GET', `/api/inventory/purchase-orders/${order.purchase_order_id}`)).json();
    const receive = async (ids: string[]) => {
      const started = performance.now();
      const r = await f.receive(detail, store, detail.lines.map(() => '0.1'), ids);
      expect(r.statusCode).toBe(201);
      return performance.now() - started;
    };
    // Pairs measured back to back (without, then with 5 links); the median of the pairwise differences
    // is the overhead, so load from other processes on the machine affects both halves of a pair alike.
    const plain: number[] = [];
    const linked: number[] = [];
    const overhead: number[] = [];
    for (let round = 0; round < 12; round += 1) {
      const ids: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        ids.push((await f.recorded('Chand', f.body({ id: detail.id }, [[detail.lines[0].id, '1', '10']], { no_bill: true, no_bill_reason: 'no slip' }))).id);
      }
      const without = await receive([]);
      const withLinks = await receive(ids);
      plain.push(without);
      linked.push(withLinks);
      overhead.push(withLinks - without);
    }
    report('receipt (30 lines) without links', plain);
    report('receipt (30 lines) with 5 linked purchases', linked);
    const median = percentile(overhead, 50);
    process.stderr.write(`[pur1-speed] receipt link overhead (median of 12 pairwise differences) = ${median.toFixed(1)} ms\n`);
    expect(median).toBeLessThanOrEqual(30);
  });
});
