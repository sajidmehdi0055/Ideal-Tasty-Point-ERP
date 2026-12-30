import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness } from './helpers/pos2-harness.js';

/**
 * Mahir 6.6 speed (docs/engineering/mahir-6.6-daily-variance-contract.md 5.5) over real localhost HTTP as the runtime role: 1 000 000 ledger
 * rows (MAHIR66_SPEED_ROWS to change) over 365 days, 1 000 items at 5 places, and a posted daily count of all items at one place on each of
 * the last 60 days, bulk-loaded with the history triggers off. Runs only with MAHIR66_SPEED=1.
 */
const ROWS = Number(process.env.MAHIR66_SPEED_ROWS ?? 1_000_000);
const RUNS = 30;
const h = createHarness('mahir66sp');
const KG = 'a0000000-0000-4000-8000-000000000001';
const places = Array.from({ length: 5 }, () => randomUUID());
let today = ''; let itemId = '';
const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

/** p95 in ms of `url`, and the number of rows it answers. */
async function timed(label: string, url: string): Promise<{ p95: number; rows: number }> {
  const values: number[] = [];
  let rows = 0;
  for (let i = -3; i < RUNS; i += 1) {
    const started = performance.now();
    const response = await fetch(`${h.baseUrl()}${url}`, { headers: { authorization: `Bearer ${h.users.Owner!.token}` } });
    const body = await response.json() as { rows: unknown[] };
    if (i >= 0) values.push(performance.now() - started);
    expect(response.status).toBe(200);
    rows = body.rows.length;
  }
  values.sort((a, b) => a - b);
  const p95 = values[Math.ceil(0.95 * values.length) - 1]!;
  process.stderr.write(`[mahir66-speed] ${label}: rows=${rows} p50=${values[Math.floor(values.length / 2)]!.toFixed(1)} ms p95=${p95.toFixed(1)} ms max=${values.at(-1)!.toFixed(1)} ms\n`);
  return { p95, rows };
}

describe.runIf(process.env.MAHIR66_SPEED === '1')('6.6 speed with a large ledger', () => {
  beforeAll(async () => {
    await h.setUp();
    today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      for (const [i, id] of places.entries()) await client.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, $2, $3, 'KITCHEN')`, [id, BRANCH, `Place ${i}`]);
      await client.query(`INSERT INTO item_master (id, branch_id, item_code, item_name, primary_item_type, base_uom_id, brand, default_price)
        SELECT gen_random_uuid(), $1, 'ITM-' || lpad(n::text, 6, '0'), 'Speed item ' || n, 'RAW_MATERIAL', $2, 'Generic', 100 + n % 50 FROM generate_series(1, 1000) n`, [BRANCH, KG]);
      await client.query('CREATE TEMP TABLE speed_item ON COMMIT DROP AS SELECT row_number() OVER (ORDER BY id) - 1 AS n, id FROM item_master WHERE branch_id = $1', [BRANCH]);
      await client.query('CREATE TEMP TABLE speed_place ON COMMIT DROP AS SELECT n - 1 AS n, id FROM unnest($1::uuid[]) WITH ORDINALITY AS t(id, n)', [places]);
      await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at, ledger_seq)
        SELECT gen_random_uuid(), i.id, p.id, t.type, CASE WHEN t.positive THEN 4 ELSE -1 END, CASE WHEN t.type = 'ADJUSTMENT' THEN 'x' END, x.at, nextval('stock_movement_ledger_seq')
        FROM (SELECT g, now() - make_interval(secs => (365 * 86400.0) * ($1::bigint - g) / $1::bigint) AS at FROM generate_series(1, $1::bigint) g) x
        JOIN speed_item i ON i.n = (x.g * 7919) % 1000 JOIN speed_place p ON p.n = (x.g / 7) % 5
        CROSS JOIN LATERAL (SELECT (ARRAY['RECEIPT', 'SALE', 'SALE', 'SALE', 'SALE', 'TRANSFER_OUT', 'TRANSFER_IN', 'WASTAGE', 'ADJUSTMENT', 'PRODUCTION_INPUT'])[1 + (x.g / 3) % 10] AS type,
                                   (1 + (x.g / 3) % 10) IN (1, 7, 9) AS positive) t ORDER BY x.at`, [ROWS]);
      await client.query('ANALYZE stock_movement');
      // 60 daily counts at 23:00 of each day before today, every item, one short, posted.
      await client.query(`CREATE TEMP TABLE speed_count ON COMMIT DROP AS SELECT gen_random_uuid() AS id, d, ($1::date - d) AS day, (($1::date - d)::timestamp + time '23:00') AT TIME ZONE 'Asia/Karachi' AS at
        FROM generate_series(1, 60) d`, [today]);
      await client.query(`INSERT INTO stock_count (id, count_number, location_id, scope, status, started_by, submitted_by, submitted_at, finalised_by, finalised_at, created_at, updated_at, count_type, business_date)
        SELECT id, 'CNT-S' || d, $1, 'ALL', 'FINALISED', 'x', 'x', at, 'x', at, at, at, 'DAILY', day FROM speed_count`, [places[0]]);
      await client.query(`CREATE TEMP TABLE speed_line ON COMMIT DROP AS
        SELECT gen_random_uuid() AS id, gen_random_uuid() AS mv, c.id AS count_id, c.at, i.id AS item_id, i.n, COALESCE(s.book, 0) + 1000 AS book, COALESCE(s.seq, 0) AS seq
        FROM speed_count c CROSS JOIN speed_item i CROSS JOIN LATERAL (SELECT sum(quantity_delta) AS book, max(ledger_seq) AS seq FROM stock_movement
          WHERE item_id = i.id AND location_id = $1 AND created_at < c.at) s`, [places[0]]);
      await client.query(`INSERT INTO stock_count_line (id, stock_count_id, line_no, item_id, counted_quantity, book_at_count, ledger_seq_at_count, counted_at, counted_by, created_at, updated_at)
        SELECT id, count_id, n + 1, item_id, book - 1, book, seq, at, 'x', at, at FROM speed_line`);
      await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at, ledger_seq)
        SELECT mv, item_id, $1, 'ADJUSTMENT', -1, 'count', at, nextval('stock_movement_ledger_seq') FROM speed_line ORDER BY at`, [places[0]]);
      await client.query(`INSERT INTO stock_count_result (id, stock_count_line_id, counted_quantity, book_at_count, ledger_seq_at_count, book_at_finalise, difference_quantity, adjustment_movement_id)
        SELECT gen_random_uuid(), id, book - 1, book, seq, book, -1, mv FROM speed_line`);
      await client.query('COMMIT');
    } finally { client.release(); }
    await h.admin.query('ANALYZE');
    itemId = (await h.admin.query(`SELECT id FROM item_master WHERE item_code = 'ITM-000007' AND branch_id = $1`, [BRANCH])).rows[0].id;
    process.stderr.write(`[mahir66-speed] ledger rows ${await h.count('SELECT count(*) AS n FROM stock_movement')}, count lines ${await h.count('SELECT count(*) AS n FROM stock_count_line')}\n`);
  }, 3_600_000);
  afterAll(async () => { await h.tearDown(); }, 600_000);

  it('a counted day ≤ 500 ms and one item over 31 days ≤ 200 ms (p95); the accepted limitations within their own limits', async () => {
    const url = (d: string, extra = '') => `/api/inventory/reports/daily-variance?day=${d}${extra}`;
    const one = await timed('day, one place, yesterday (1 000 counted items)', url(day(-1), `&location_id=${places[0]}&count_type=DAILY`));
    const old = await timed('day, one place, 60 days ago (first counts)', url(day(-60), `&location_id=${places[0]}&count_type=DAILY`));
    const all = await timed('day, all places (counted, and nahi gina at four places without a list)', url(day(-1)));
    const now = await timed('day, all places, today (nothing counted)', url(day(0)));
    const longAgo = await timed('day, one place, 200 days ago (nahi gina)', url(day(-200), `&location_id=${places[1]}`));
    const item = await timed('one item, 31 days', `/api/inventory/reports/item-variance?item_id=${itemId}&location_id=${places[0]}&date_from=${day(-30)}&date_to=${today}`);
    expect(one.rows).toBe(1000);
    expect(item.rows).toBe(30);
    expect(one.p95).toBeLessThanOrEqual(500);
    // Accepted limitations (contract, Build record): items never counted before, and all places at once.
    for (const answer of [old, longAgo]) expect(answer.p95).toBeLessThanOrEqual(750);
    for (const answer of [all, now]) expect(answer.p95).toBeLessThanOrEqual(2000);
    expect(item.p95).toBeLessThanOrEqual(200);
  }, 600_000);
});
