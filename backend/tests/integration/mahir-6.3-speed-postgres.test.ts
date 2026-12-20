import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness } from './helpers/pos2-harness.js';
import { buildStockSnapshot, verifyStockSnapshot } from '../../src/inventory/persistence/stock-snapshot.js';

/**
 * Mahir 6.3 speed (docs/engineering/mahir-6.3-daily-movement-contract.md 6; ADR-0021) over real localhost HTTP as the
 * runtime role. Volume (default 1 000 000, MAHIR63_SPEED_ROWS to change): 1 500 items with a default price and a
 * monthly average history, 6 locations, ledger rows of every common type spread over the last 365 days. The history is
 * bulk-loaded as the schema owner with triggers off (session_replication_role = replica; synthetic purchase record ids);
 * everything measured runs through the real routes. Runs only with MAHIR63_SPEED=1 (minutes of seeding on a small
 * machine); the numbers are printed and checked against the contract's targets.
 */
const ROWS = Number(process.env.MAHIR63_SPEED_ROWS ?? 1_000_000);
const RUNS = 30;
const h = createHarness('mahir63sp');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KG = 'a0000000-0000-4000-8000-000000000001';
let today = '';
let itemId = '';
let locations: string[] = [];

const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil((p / 100) * values.length) - 1)]!;
const report = (label: string, values: number[]) => {
  process.stderr.write(`[mahir63-speed] ${label}: n=${values.length} p50=${percentile(values, 50).toFixed(1)} ms p95=${percentile(values, 95).toFixed(1)} ms max=${Math.max(...values).toFixed(1)} ms\n`);
  return percentile(values, 95);
};
async function http(path: string): Promise<{ ms: number; status: number; json: Json }> {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${path}`, { headers: { authorization: `Bearer ${h.users.Owner!.token}` } });
  const text = await response.text();
  return { ms: performance.now() - started, status: response.status, json: JSON.parse(text) as Json };
}
async function timed(label: string, path: string): Promise<number> {
  for (let i = 0; i < 3; i += 1) expect((await http(path)).status).toBe(200);
  const values: number[] = [];
  for (let i = 0; i < RUNS; i += 1) values.push((await http(path)).ms);
  return report(label, values);
}
const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

describe.runIf(process.env.MAHIR63_SPEED === '1')('6.3 speed with a large ledger', () => {
  beforeAll(async () => {
    await h.setUp();
    today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const started = performance.now();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      locations = Array.from({ length: 6 }, () => randomUUID());
      for (const [i, id] of locations.entries()) {
        await client.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, $2, $3, $4)`, [id, BRANCH, `Place ${i}`, i === 0 ? 'STORE' : 'KITCHEN']);
      }
      await client.query(`INSERT INTO item_master (id, branch_id, item_code, item_name, primary_item_type, base_uom_id, brand, default_price)
        SELECT gen_random_uuid(), $1, 'ITM-' || lpad(n::text, 6, '0'), 'Speed item ' || n, 'RAW_MATERIAL', $2, 'Generic', 100 + n % 50 FROM generate_series(1, 1500) n`, [BRANCH, KG]);
      await client.query(`CREATE TEMP TABLE speed_item ON COMMIT DROP AS SELECT row_number() OVER (ORDER BY id) - 1 AS n, id FROM item_master WHERE branch_id = $1`, [BRANCH]);
      await client.query(`CREATE TEMP TABLE speed_loc ON COMMIT DROP AS SELECT row_number() OVER (ORDER BY id) - 1 AS n, id FROM stock_location WHERE id = ANY($1::uuid[])`, [locations]);
      await client.query(`INSERT INTO item_cost_history (id, branch_id, item_id, source, purchase_record_id, avg_after, created_at)
        SELECT gen_random_uuid(), $1, i.id, 'START', gen_random_uuid(), 50 + (i.n + m) % 40, now() - make_interval(days => 30 * m + 1)
        FROM speed_item i CROSS JOIN generate_series(0, 11) m`, [BRANCH]);
      // Every common type; the sign each type's CHECK wants; spread evenly over 365 days, ledger_seq in time order.
      await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at, ledger_seq)
        SELECT gen_random_uuid(), i.id, l.id, t.type, CASE WHEN t.positive THEN 1 ELSE -1 END * (1 + g % 7), CASE WHEN t.type = 'ADJUSTMENT' THEN 'Ginti' END,
               x.at, nextval('stock_movement_ledger_seq')
        FROM (SELECT g, now() - make_interval(secs => (365 * 86400.0) * ($1::bigint - g) / $1::bigint) AS at FROM generate_series(1, $1::bigint) g) x
        CROSS JOIN LATERAL (SELECT (x.g * 7919) % 1500 AS item_n, (x.g * 31) % 6 AS loc_n) k
        JOIN speed_item i ON i.n = k.item_n JOIN speed_loc l ON l.n = k.loc_n
        CROSS JOIN LATERAL (SELECT (ARRAY['RECEIPT', 'SALE', 'SALE', 'SALE', 'SALE', 'TRANSFER_OUT', 'TRANSFER_IN', 'WASTAGE', 'ADJUSTMENT', 'PRODUCTION_INPUT'])[1 + x.g % 10] AS type,
                                   (1 + x.g % 10) IN (1, 7, 9) AS positive) t
        ORDER BY x.at`, [ROWS]);
      await client.query('COMMIT');
    } finally { client.release(); }
    await h.admin.query('ANALYZE');
    itemId = (await h.admin.query(`SELECT id FROM item_master WHERE item_code = 'ITM-000007' AND branch_id = $1`, [BRANCH])).rows[0].id;
    process.stderr.write(`[mahir63-speed] seeded ${ROWS} ledger rows in ${((performance.now() - started) / 1000).toFixed(1)} s\n`);
  }, 3_600_000);
  afterAll(async () => { await h.tearDown(); }, 600_000);

  it('build a year, then the refresh of one day, a read with 7 days to build, both endpoints, and the 6.1 / 6.2 / minus list timings', async () => {
    // The 6.2 / 6.1 / minus list numbers before any snapshot exists (they never read it).
    const before = {
      stockReport: await timed('6.2 stock report, one month, before the snapshot', `/api/inventory/reports/stock-report?date_from=${day(-30)}&date_to=${today}`),
      stockValue: await timed('6.1 stock value, before the snapshot', '/api/inventory/reports/stock-value'),
      minus: await timed('minus list, before the snapshot', '/api/stock/negative-balances'),
    };
    let started = performance.now();
    expect(await buildStockSnapshot(h.admin, { branch: BRANCH, log: line => process.stderr.write(`[mahir63-speed] ${line}\n`), attempts: 120 })).toBe(true);
    const buildSeconds = (performance.now() - started) / 1000;
    process.stderr.write(`[mahir63-speed] stock:snapshot build of the year: ${buildSeconds.toFixed(1)} s; snapshot rows ${await h.count('SELECT count(*) AS n FROM stock_day_snapshot')}\n`);
    started = performance.now();
    expect(await verifyStockSnapshot(h.admin, { branch: BRANCH, from: day(-40) })).toEqual([]);
    process.stderr.write(`[mahir63-speed] verify of the last 40 days: ${((performance.now() - started) / 1000).toFixed(1)} s, no difference\n`);

    const dropFrom = async (from: string) => {
      await h.admin.query(`DELETE FROM stock_day_snapshot WHERE business_day >= $1`, [from]);
      await h.admin.query(`DELETE FROM stock_snapshot_day WHERE business_day >= $1`, [from]);
    };
    const oneDay: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      await dropFrom(day(-1));
      // Another session's older transaction on the server may hold the settle rule for a moment: time the call that builds.
      for (let attempt = 0; ; attempt += 1) {
        started = performance.now();
        const r = (await h.runtime.query('SELECT built_days FROM inventory_stock_snapshot_refresh($1, 7)', [BRANCH])).rows[0];
        if (r.built_days === 1) break;
        expect(attempt).toBeLessThan(60);
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      oneDay.push(performance.now() - started);
    }
    const refreshP95 = report('refresh building one new day', oneDay);
    await dropFrom(day(-7));
    const catchUp = await http(`/api/inventory/reports/day-movement?day=${day(-1)}`);
    expect(catchUp.status).toBe(200);
    process.stderr.write(`[mahir63-speed] day view read with 7 days to build first: ${catchUp.ms.toFixed(1)} ms (${catchUp.json.rows.length} rows)\n`);

    const itemYear = await timed('item view, one item, all locations, 366 days', `/api/inventory/reports/daily-movement?item_id=${itemId}&date_from=${day(-365)}&date_to=${today}`);
    const itemMonth = await timed('item view, one item, one location, a month', `/api/inventory/reports/daily-movement?item_id=${itemId}&location_id=${locations[0]}&date_from=${day(-30)}&date_to=${today}`);
    const itemWeeks = await timed('item view, one item, all locations, 366 days by week', `/api/inventory/reports/daily-movement?item_id=${itemId}&date_from=${day(-365)}&date_to=${today}&group=WEEK`);
    const dayAll = await timed('day view, yesterday, all locations, every item', `/api/inventory/reports/day-movement?day=${day(-1)}`);
    const dayOne = await timed('day view, 100 days ago, one location', `/api/inventory/reports/day-movement?day=${day(-100)}&location_id=${locations[0]}`);
    const dayToday = await timed('day view, today, all locations', `/api/inventory/reports/day-movement?day=${today}`);
    const after = {
      stockReport: await timed('6.2 stock report, one month, after the snapshot', `/api/inventory/reports/stock-report?date_from=${day(-30)}&date_to=${today}`),
      stockValue: await timed('6.1 stock value, after the snapshot', '/api/inventory/reports/stock-value'),
      minus: await timed('minus list, after the snapshot', '/api/stock/negative-balances'),
    };
    process.stderr.write(`[mahir63-speed] summary ${JSON.stringify({ ROWS, buildSeconds, refreshP95, catchUp: catchUp.ms, itemYear, itemMonth, itemWeeks, dayAll, dayOne, dayToday, before, after })}\n`);
    expect(Math.max(itemYear, itemMonth, itemWeeks, dayAll, dayOne, dayToday)).toBeLessThanOrEqual(200);
    expect(refreshP95).toBeLessThanOrEqual(300);
    expect(catchUp.ms).toBeLessThanOrEqual(1500);
  }, 3_600_000);
});
