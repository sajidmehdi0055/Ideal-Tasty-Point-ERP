import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness } from './helpers/pos2-harness.js';

/**
 * Mahir 6.5 speed (docs/engineering/mahir-6.5-food-cost-contract.md 8) over real localhost HTTP as the runtime role: 1 200 sizes with
 * 10 recipe lines each, 400 ingredients (300 with an average, all with a default price), 40 batch items (2 levels), one year of purchases
 * (a bill line every second day for 350 of them, 64 050; 50 never purchased) and a price group. Bulk-loaded as the schema owner with the triggers off in a
 * disposable schema. Then the 5 000-row limit. The limits asserted are the contract's; the figures go to stderr.
 */
const h = createHarness('mahir65sp');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const REPORT = '/api/inventory/reports/food-cost';
let big = '';

async function http(path: string) {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${path}`, { headers: { authorization: `Bearer ${h.users.Owner!.token}` } });
  const text = await response.text();
  return { status: response.status, ms: performance.now() - started, bytes: text.length, json: () => JSON.parse(text) as Json };
}
async function median(label: string, path: string, limit: number) {
  await http(path);
  const runs = [];
  let last = await http(path);
  for (let n = 0; n < 7; n += 1) { last = await http(path); runs.push(last.ms); }
  runs.sort((a, b) => a - b);
  process.stderr.write(`[food-cost-speed] ${label}: median ${runs[3]!.toFixed(0)} ms, max ${runs[6]!.toFixed(0)} ms, ${(last.bytes / 1024).toFixed(0)} KB\n`);
  expect(last.status).toBe(200);
  expect(runs[3]!).toBeLessThan(limit);
  return last;
}

beforeAll(async () => {
  await h.setUp();
  const post = async (url: string, body: Json) => (await h.ok('Owner', 'POST', url, body)).json();
  const dept = (await post('/api/pos/departments', { name: 'Speed' })).id;
  big = (await post('/api/pos/departments', { name: 'Many' })).id;
  const cat = (await post('/api/pos/menu/categories', { name: 'Speed' })).id;
  const group = (await post('/api/pos/menu/price-groups', { name: 'App', order_types: ['DELIVERY'] })).id;
  const uom = (await post('/api/inventory/uoms', { name: 'SpeedKg', unit_type: 'WEIGHT' })).id;
  const brand = (await post('/api/inventory/brands', { name: 'SpeedHouse' })).id;
  const supplier = randomUUID();
  const owner = h.users.Owner!.id;
  const client = await h.admin.connect();
  const run = (sql: string, ...params: unknown[]) => client.query(sql, params);
  // Repeatable ids: md5 of a label is a uuid.
  try {
    await run('BEGIN');
    await run('SET LOCAL session_replication_role = replica');
    await run(`INSERT INTO supplier_master (id, name, type) VALUES ($1, 'Speed', 'CASH')`, supplier);
    await run(`INSERT INTO item_master (id, item_code, branch_id, item_name, primary_item_type, brand, base_uom_id, default_price)
      SELECT md5('raw' || n)::uuid, 'R' || n, $1, 'Raw ' || n, 'RAW_MATERIAL', 'House', $2::uuid, 10 + n FROM generate_series(1, 400) n
      UNION ALL SELECT md5('wip' || n)::uuid, 'W' || n, $1, 'Batch ' || n, 'WIP_SEMI_FINISHED', 'House', $2::uuid, NULL FROM generate_series(1, 40) n`, BRANCH, uom);
    await run(`INSERT INTO item_cost (item_id, branch_id, avg_cost, last_history_id)
      SELECT md5('raw' || n)::uuid, $1, 10 + n * 1.01, gen_random_uuid() FROM generate_series(1, 300) n`, BRANCH);
    await run(`INSERT INTO pack_variant (id, item_id, brand_id, pack_uom_id, conversion_factor)
      SELECT md5('pack' || n)::uuid, md5('raw' || n)::uuid, $1, $2, 2 FROM generate_series(1, 400) n`, brand, uom);
    await run(`INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
      SELECT md5('buy' || n || '-' || d)::uuid, $1, md5('raw' || n)::uuid, $2, md5('pack' || n)::uuid, 5, 20 + n + d % 7, current_date - d * 2
      FROM generate_series(1, 350) n, generate_series(0, 182) d`, supplier, brand);
    await run(`INSERT INTO goods_receipt_line (id, goods_receipt_id, line_no, item_id, brand_id, pack_variant_id, pack_quantity, conversion_factor, base_quantity, rate, purchase_record_id, stock_movement_id)
      SELECT gen_random_uuid(), md5('gr' || d)::uuid, n, md5('raw' || n)::uuid, $1, md5('pack' || n)::uuid, 5, 2, 10, 20 + n + d % 7, md5('buy' || n || '-' || d)::uuid, gen_random_uuid()
      FROM generate_series(1, 350) n, generate_series(0, 182) d`, brand);
    await run(`INSERT INTO menu_item (id, branch_id, category_id, name, kind, department_id)
      SELECT md5('item' || n)::uuid, $1, $2::uuid, 'Dish ' || n, 'ITEM', $3::uuid FROM generate_series(1, 400) n
      UNION ALL SELECT md5('many' || n)::uuid, $1, $2::uuid, 'Many ' || n, 'ITEM', $4::uuid FROM generate_series(1, 5001) n`, BRANCH, cat, dept, big);
    // The 5 001 rows of the limit test stay off the menu while the speed is measured.
    await run(`INSERT INTO menu_item_size (id, branch_id, menu_item_id, item_kind, name, price, sort_order, active)
      SELECT md5('size' || n || '-' || s)::uuid, $1, md5('item' || n)::uuid, 'ITEM', 'Size ' || s, 500 + n + s * 100, s, true FROM generate_series(1, 400) n, generate_series(1, 3) s
      UNION ALL SELECT md5('msize' || n)::uuid, $1, md5('many' || n)::uuid, 'ITEM', 'Regular', 100, 0, false FROM generate_series(1, 5001) n`, BRANCH);
    await run(`INSERT INTO menu_price_group_price (id, branch_id, price_group_id, menu_item_size_id, price)
      SELECT gen_random_uuid(), $1, $2, md5('size' || n || '-1')::uuid, 700 + n FROM generate_series(1, 400) n`, BRANCH, group);
    await run(`INSERT INTO menu_recipe (id, branch_id, target_kind, menu_item_size_id, wip_item_id)
      SELECT md5('rs' || n || '-' || s)::uuid, $1, 'SIZE', md5('size' || n || '-' || s)::uuid, NULL FROM generate_series(1, 400) n, generate_series(1, 3) s
      UNION ALL SELECT md5('rw' || n)::uuid, $1, 'BATCH', NULL, md5('wip' || n)::uuid FROM generate_series(1, 40) n`, BRANCH);
    // An old and a current version of every recipe.
    await run(`INSERT INTO menu_recipe_version (id, branch_id, recipe_id, version_no, status, line_count, proposed_by, proposed_role, needs_approval, output_quantity, output_uom_id, extra_cost,
        effective_from, effective_to, base_version_id, change_note)
      SELECT md5('v' || v || r.id)::uuid, $1, r.id, v, CASE v WHEN 1 THEN 'REPLACED' ELSE 'ACTIVE' END, 10, $2, 'OWNER', false,
             CASE r.target_kind WHEN 'BATCH' THEN 5 END, CASE r.target_kind WHEN 'BATCH' THEN $3::uuid END, CASE r.target_kind WHEN 'BATCH' THEN 25 END,
             now() - interval '10 days' * (3 - v), CASE v WHEN 1 THEN now() - interval '10 days' END, CASE v WHEN 2 THEN md5('v1' || r.id)::uuid END, CASE v WHEN 2 THEN 'Changed' END
      FROM menu_recipe r, generate_series(1, 2) v`, BRANCH, owner, uom);
    // A dish: 8 raw items and 2 batches; batches 1–20: 9 raw items and one of the batches 21–40; those: 10 raw items.
    await run(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, quantity, conversion_factor, quantity_base, base_uom_id, order_types)
      SELECT gen_random_uuid(), $1, md5('v' || v || md5('rs' || n || '-' || s)::uuid)::uuid, l,
             CASE WHEN l <= 8 THEN md5('raw' || (n * 7 + s * 13 + l * 41) % 400 + 1)::uuid ELSE md5('wip' || (n + l * 3) % 20 + 1)::uuid END,
             0.1 * l, 1, 0.1 * l, $2, CASE WHEN l = 8 THEN ARRAY['DELIVERY'] END
      FROM generate_series(1, 400) n, generate_series(1, 3) s, generate_series(1, 10) l, generate_series(1, 2) v`, BRANCH, uom);
    await run(`INSERT INTO menu_recipe_line (id, branch_id, version_id, line_no, item_id, quantity, conversion_factor, quantity_base, base_uom_id, waste_pct)
      SELECT gen_random_uuid(), $1, md5('v' || v || md5('rw' || n)::uuid)::uuid, l,
             CASE WHEN l = 10 AND n <= 20 THEN md5('wip' || n + 20)::uuid ELSE md5('raw' || (n * 17 + l * 31) % 400 + 1)::uuid END, 0.5, 1, 0.5, $2, 5
      FROM generate_series(1, 40) n, generate_series(1, 10) l, generate_series(1, 2) v`, BRANCH, uom);
    await run('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  await h.admin.query('ANALYZE');
}, 240_000);
afterAll(() => h.tearDown());

describe('Food cost speed and size', () => {
  it('the whole menu within 1 s, with ingredients within 1.5 s', async () => {
    const all = (await median('report', REPORT, 1000)).json();
    expect(all.summary).toMatchObject({ items: 1200, no_recipe: 0, no_rate: 0 });
    expect(all.rows.every((row: Json) => row.recipe_cost !== null && row.last_cost !== null)).toBe(true);
    const full = (await median('with ingredients', `${REPORT}?with_ingredients=true&price_type=DELIVERY`, 1500)).json();
    expect(full.rows.every((row: Json) => row.ingredients.length === 10)).toBe(true);
    await median('CSV with ingredients', `${REPORT}/export.csv?with_ingredients=true`, 1500);
    await median('targets', '/api/inventory/food-cost/targets', 1000);
  }, 120_000);

  it('more than 5 000 rows: 400, never a cut list; a narrower filter works', async () => {
    await h.admin.query(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE menu_item_size SET active = true WHERE NOT active; COMMIT`);
    const refused = await http(REPORT);
    expect([refused.status, refused.json()]).toEqual([400, expect.objectContaining({ error: 'STOCK_REPORT_TOO_LARGE', max_rows: 5000 })]);
    expect((await http(`${REPORT}?department_id=${big}`)).status).toBe(400);
    expect((await http(`${REPORT}?department_id=${big}&search=Many+1`)).status).toBe(200);
    expect((await http(`${REPORT}?search=Dish`)).json().rows).toHaveLength(1200);
  }, 60_000);
});
