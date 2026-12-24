import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildStockSnapshot, rebuildStockSnapshot, verifyStockSnapshot } from '../../src/inventory/persistence/stock-snapshot.js';

/**
 * Mahir slice 6.3 (docs/engineering/mahir-6.3-daily-movement-contract.md 7, tests 1-8), on real PostgreSQL through the
 * real login and HTTP as the runtime role of runtime-grants.sql: the day-end snapshot equals the ledger (random data,
 * 6.2 Stock report as the oracle), back-dated rows (G-2, G-3), the settle rule (G-1), the lock fallback, two refreshes at
 * once, grants, branch and Kitchen scope, rows and Rs, limits, CSV = JSON. Past days are written as the schema owner
 * with chosen created_at (disposable test schema only).
 */
const h = createHarness('mahir63');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const KG = 'a0000000-0000-4000-8000-000000000001';
const TIN = 'a0000000-0000-4000-8000-000000000009';
const DAILY = '/api/inventory/reports/daily-movement';
const DAY = '/api/inventory/reports/day-movement';
const STOCK = '/api/inventory/reports/stock-report';
const COLUMNS = ['opening', 'purchase', 'production', 'transfer_in', 'adjust_in', 'purchase_return', 'transfer_out', 'production_used', 'sold', 'wasted', 'adjust_out', 'closing'];
const ZERO = Object.fromEntries(COLUMNS.map(c => [c, '0.000000']));
const DAYS = 40;
const SEED = Number(process.env.MAHIR63_SEED ?? 6301);
let supplierId = '';
let store = '';
let kitchen = '';
let freezer = '';
let today = '';
let category = '';
const items: Json[] = [];

const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number, time: string) => `${day(offset)}T${time}+05:00`;

/** A small seeded random generator (mulberry32), so a failure can be replayed with MAHIR63_SEED. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Row = [item: string, location: string, type: string, delta: string, createdAt: string];
/** Ledger rows as the schema owner with chosen times (triggers off; ledger_seq from its sequence, as the trigger would). */
async function insertRows(rows: Row[], seq: number | null = null) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    for (const [item, location, type, delta, createdAt] of rows) {
      await client.query(
        `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at, ledger_seq)
         VALUES ($1, $2, $3, $4, $5, $6, $7, COALESCE($8, nextval('stock_movement_ledger_seq')))`,
        [randomUUID(), item, location, type, delta, type === 'ADJUSTMENT' ? 'Ginti' : null, createdAt, seq],
      );
    }
    await client.query('COMMIT');
  } finally { client.release(); }
}
async function raw(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(sql, params);
    await client.query('COMMIT');
  } finally { client.release(); }
}
const refresh = async (branch: string, days = 366, pool = h.admin) =>
  (await pool.query(`SELECT to_char(built_through, 'YYYY-MM-DD') AS built_through, built_days, to_char(rebuilt_from, 'YYYY-MM-DD') AS rebuilt_from
                     FROM inventory_stock_snapshot_refresh($1, $2)`, [branch, days])).rows[0] as Json;
/** Builds as far as it can; older transactions of other sessions on the server may delay the settle rule for a moment. */
async function buildAll(branch: string) {
  expect(await buildStockSnapshot(h.admin, { branch, log: () => undefined, attempts: 60 })).toBe(true);
}
const builtThrough = async (branch: string) =>
  (await h.admin.query(`SELECT to_char(max(business_day), 'YYYY-MM-DD') AS d FROM stock_snapshot_day WHERE branch_id = $1`, [branch])).rows[0].d as string | null;

beforeAll(async () => {
  await h.setUp();
  supplierId = (await post('Owner', '/api/inventory/suppliers', { name: uniq('Supplier'), type: 'CREDIT' })).id;
  store = (await post('Owner', '/api/inventory/locations', { name: 'Main Store', location_type: 'STORE' })).id;
  kitchen = (await post('Owner', '/api/inventory/locations', { name: 'Pizza', location_type: 'KITCHEN' })).id;
  freezer = (await post('Owner', '/api/inventory/locations', { name: 'Pizza Freezer', location_type: 'FREEZER', parent_id: kitchen })).id;
  category = (await post('Owner', '/api/inventory/item-categories', { name: uniq('Random') })).id;
  await h.addUser('StockOnly', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('CostOnly', 'STORE_KEEPER', { overrides: [['item.cost.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('Cook', 'KITCHEN', { kitchen, overrides: [['stock.view', 'GRANT'], ['item.cost.view', 'GRANT'], ['item.view', 'GRANT']] });
  await h.addUser('Elsewhere', 'OWNER', { branch: 'branch-two' });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
  for (let i = 0; i < 5; i += 1) {
    const item = await post('Owner', '/api/inventory/items', { item_name: `Random ${i} ${randomUUID().slice(0, 6)}`, primary_item_type: 'RAW_MATERIAL', base_uom: 'KG',
      brand: 'Generic / No Brand', ...(i % 2 === 0 ? { default_price: String(10 + i) } : {}) });
    await raw('UPDATE item_master SET category_id = $2 WHERE id = $1', [item.id, category]);
    items.push(item);
  }
}, 120_000);
afterAll(async () => { await h.tearDown(); });

/** 6.2 is the oracle: the Stock report of one day, item view, for a location or all, idle items included. */
async function oracle(d: string, location: string | null, who = 'Owner'): Promise<Map<string, Json>> {
  const r = await get(who, `${STOCK}?date_from=${d}&date_to=${d}&include_idle=true&category_id=${category}${location ? `&location_id=${location}` : ''}`);
  return new Map(r.rows.map((row: Json) => [row.item_id, row]));
}

describe('snapshot = ledger on random data (test 1, 4)', () => {
  it('seeds every ledger type over 40 days; without a snapshot (lock held) and with one the reports equal 6.2 for every day', async () => {
    const next = random(SEED);
    process.stderr.write(`[mahir63] random seed ${SEED}\n`);
    const positive = ['RECEIPT', 'TRANSFER_IN', 'TRANSFER_RETURN', 'PRODUCTION_OUTPUT', 'SALE_REVERSAL', 'PRODUCTION_INPUT_REVERSAL'];
    const negative = ['TRANSFER_OUT', 'TRANSFER_EXCESS_OUT', 'PRODUCTION_REVERSAL', 'SALE', 'PURCHASE_RETURN', 'PRODUCTION_INPUT', 'WASTAGE'];
    const rows: Row[] = [];
    const locations = [store, kitchen, freezer];
    const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)]!;
    const amount = () => (1 + Math.floor(next() * 50000) / 1000).toFixed(3);
    const seconds = (Date.now() - Date.parse(`${today}T00:00:00+05:00`)) / 1000;
    for (const item of items) for (const location of locations) rows.push([item.id, location, 'OPENING', amount(), at(-DAYS - 2, '09:00:00')]);
    for (let offset = -DAYS; offset <= 0; offset += 1) {
      for (let n = Math.floor(next() * 8); n > 0; n -= 1) {
        const sign = next();
        const type = sign < 0.45 ? pick(positive) : sign < 0.9 ? pick(negative) : 'ADJUSTMENT';
        const delta = (type === 'ADJUSTMENT' ? (next() < 0.5 ? '-' : '') : negative.includes(type) ? '-' : '') + amount();
        // Calendar borders: exactly 00:00:00, and the last microsecond of the day (today: before now).
        const time = offset === 0
          ? new Date(Date.parse(`${today}T00:00:00+05:00`) + Math.floor(next() * Math.max(1, seconds - 5)) * 1000).toISOString()
          : n === 1 ? at(offset, '00:00:00') : n === 2 ? at(offset, '23:59:59.999999') : at(offset, `${String(Math.floor(next() * 24)).padStart(2, '0')}:30:00`);
        rows.push([pick(items).id, pick(locations), type, delta, time]);
      }
    }
    await insertRows(rows);

    const compareDay = async (d: string, who = 'Owner', places: (string | null)[] = [null, store, kitchen, freezer]) => {
      for (const location of places) {
        const expected = await oracle(d, location, who);
        const view = await get(who, `${DAY}?day=${d}&category_id=${category}${location ? `&location_id=${location}` : ''}`);
        expect(view.state).toBe(d === today ? 'TODAY' : 'CLOSED');
        expect(view.rows.map((r: Json) => r.item_id)).toEqual([...expected.keys()]);
        for (const r of view.rows) {
          const o = expected.get(r.item_id)!;
          expect([d, location, r.quantity, r.unit_cost, r.cost_source, r.closing_value]).toEqual([d, location, o.quantity, o.unit_cost, o.cost_source, o.value?.closing ?? null]);
        }
      }
    };
    const compareItems = async (from: number, to: number, who = 'Owner', places: (string | null)[] = [null, store, kitchen, freezer]) => {
      for (const location of places) {
        const oracles = new Map<string, Map<string, Json>>();
        for (let offset = from; offset <= to; offset += 1) oracles.set(day(offset), await oracle(day(offset), location, who));
        for (const item of items) {
          const r = await get(who, `${DAILY}?item_id=${item.id}&date_from=${day(from)}&date_to=${day(to)}${location ? `&location_id=${location}` : ''}`);
          expect(r.rows).toHaveLength(to - from + 1);
          for (const row of r.rows) {
            const o = oracles.get(row.period_start)!.get(item.id);
            expect([row.period_start, location, row.quantity]).toEqual([row.period_start, location, o?.quantity ?? ZERO]);
            if (o) expect([row.unit_cost, row.closing_value]).toEqual([o.unit_cost, o.value?.closing ?? null]);
            expect(row.state).toBe(row.period_start === today ? 'TODAY' : 'CLOSED');
          }
        }
      }
    };

    // Test 4: another session holds the branch's lock: the refresh returns at once, builds nothing, the answer is the ledger's.
    const holder = await h.admin.connect();
    try {
      await holder.query(`SELECT pg_advisory_lock(hashtextextended('stock_snapshot:' || $1, 0))`, [BRANCH]);
      const started = Date.now();
      expect(await refresh(BRANCH, 7, h.runtime)).toEqual({ built_through: null, built_days: 0, rebuilt_from: null });
      expect(Date.now() - started).toBeLessThan(2000);
      await compareItems(-6, 0, 'Owner', [null, store]);
      await compareDay(day(-3), 'Owner', [null, kitchen]);
      expect(await h.count('SELECT count(*) AS n FROM stock_snapshot_day')).toBe(0);
    } finally {
      await holder.query(`SELECT pg_advisory_unlock(hashtextextended('stock_snapshot:' || $1, 0))`, [BRANCH]);
      holder.release();
    }

    // Test 1: build every day, the proof finds no difference, and every day of every view equals 6.2.
    await buildAll(BRANCH);
    expect((await builtThrough(BRANCH) ?? '') >= day(-2)).toBe(true);
    expect((await builtThrough(BRANCH) ?? '9999') < today).toBe(true);
    expect(await verifyStockSnapshot(h.admin, { branch: BRANCH })).toEqual([]);
    await compareItems(-DAYS, 0);
    for (let offset = -DAYS; offset <= 0; offset += 1) await compareDay(day(offset));
  }, 600_000);

  it('a back-dated row (G-2) and a late row below built_seq in the last two days (G-3) rebuild from their day (test 2)', async () => {
    const [item] = items;
    const before = (await oracle(day(-20), store)).get(item!.id)!.quantity.closing;
    await insertRows([[item!.id, store, 'ADJUSTMENT', '7.5', at(-20, '10:00:00')]]);
    const g2 = await refresh(BRANCH);
    expect(g2.rebuilt_from).toBe(day(-20));
    expect(await verifyStockSnapshot(h.admin, { branch: BRANCH })).toEqual([]);
    const after = (await get('Owner', `${DAILY}?item_id=${item!.id}&location_id=${store}&date_from=${day(-21)}&date_to=${day(-19)}`)).rows;
    expect(Number(after[1].quantity.closing)).toBeCloseTo(Number(before) + 7.5, 6);
    expect(after[1].quantity.adjust_in).not.toBe('0.000000');
    for (const row of after) expect(row.quantity).toEqual((await oracle(row.period_start, store)).get(item!.id)?.quantity ?? ZERO);

    await buildAll(BRANCH);
    const last = (await builtThrough(BRANCH))!;
    const offset = Math.round((Date.parse(last) - Date.parse(today)) / 86_400_000);
    // ledger_seq below every built_seq: invisible to G-2, caught by the recount of the last two built days.
    await insertRows([[item!.id, kitchen, 'WASTAGE', '-1.25', at(offset, '18:00:00')]], -1000);
    expect((await refresh(BRANCH, 0)).rebuilt_from).toBe(last);
    expect(await verifyStockSnapshot(h.admin, { branch: BRANCH })).toEqual([]);
    const row = (await get('Owner', `${DAILY}?item_id=${item!.id}&location_id=${kitchen}&date_from=${last}&date_to=${last}`)).rows[0];
    expect(row.quantity).toEqual((await oracle(last, kitchen)).get(item!.id)!.quantity);
    await buildAll(BRANCH);
    expect(await verifyStockSnapshot(h.admin, { branch: BRANCH })).toEqual([]);
  }, 300_000);
});

describe('settle rule, concurrency, grants (tests 3, 5, 6, 7)', () => {
  async function otherBranch(branch: string, days: number[]) {
    const location = randomUUID();
    const item = randomUUID();
    await h.admin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, $2, 'Store', 'STORE')`, [location, branch]);
    await h.admin.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand) VALUES ($1, $2, $3, 'RAW_MATERIAL', $4, 'Generic')`,
      [item, branch, uniq('Oil'), KG]);
    await insertRows(days.map(offset => [item, location, 'RECEIPT', '2', at(offset, '12:00:00')] as Row));
    return { location, item };
  }

  it('an older open transaction stops new days; after its commit they are built; a day is settled 10 minutes after its end', async () => {
    await otherBranch('branch-settle', [-3, -1]);
    const older = await h.admin.connect();
    try {
      await older.query('BEGIN');
      await older.query('SELECT pg_current_xact_id()');
      expect(await refresh('branch-settle')).toEqual({ built_through: null, built_days: 0, rebuilt_from: null });
      await older.query('COMMIT');
    } finally { older.release(); }
    let built = 0;
    for (let attempt = 0; attempt < 60 && built === 0; attempt += 1) {
      built = (await refresh('branch-settle')).built_days;
      if (built === 0) await sleep(500);
    }
    expect(built).toBeGreaterThanOrEqual(2);
    expect((await builtThrough('branch-settle') ?? '9999') < today).toBe(true);
    const settled = async (d: string, time: string) => (await h.admin.query(`SELECT inventory_stock_snapshot_settled($1, $2) AS s`, [d, time])).rows[0].s;
    expect(await settled('2026-12-20', '2026-12-20T23:59:59+05:00')).toBe(false);
    expect(await settled('2026-12-20', '2026-12-21T00:09:59.999+05:00')).toBe(false);
    expect(await settled('2026-12-20', '2026-12-21T00:10:00+05:00')).toBe(true);
  }, 120_000);

  it('owner writes the guards cannot see: no ledger_seq is a tripwire; an explicit low ledger_seq is found by verify and repaired by rebuild --from', async () => {
    const { location, item } = await otherBranch('branch-repair', [-10, -9, -8, -2]);
    await buildAll('branch-repair');
    expect(await verifyStockSnapshot(h.admin, { branch: 'branch-repair' })).toEqual([]);
    // Triggers off, no ledger_seq: the marker's count of such rows changes, the next refresh rebuilds from that day.
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) VALUES ($1, $2, $3, 'RECEIPT', 3, $4)`,
        [randomUUID(), item, location, at(-9, '08:00:00')]);
      await client.query('COMMIT');
    } finally { client.release(); }
    expect((await refresh('branch-repair')).rebuilt_from).toBe(day(-9));
    await buildAll('branch-repair');
    expect(await verifyStockSnapshot(h.admin, { branch: 'branch-repair' })).toEqual([]);
    // QA note 3: a new row without a ledger_seq dated today (not built yet) rebuilds nothing, although an older one (day -9) exists.
    const today2 = await h.admin.connect();
    try {
      await today2.query('BEGIN');
      await today2.query('SET LOCAL session_replication_role = replica');
      await today2.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'RECEIPT', 1)`, [randomUUID(), item, location]);
      await today2.query('COMMIT');
    } finally { today2.release(); }
    expect((await refresh('branch-repair')).rebuilt_from).toBeNull();
    // A new row without a ledger_seq dated before the first built day: every built day is stale, rebuilt from that day.
    const firstDay = async () => (await h.admin.query(`SELECT to_char(min(business_day), 'YYYY-MM-DD') AS d FROM stock_snapshot_day WHERE branch_id = 'branch-repair'`)).rows[0].d;
    expect(await firstDay()).toBe(day(-10));
    const early = await h.admin.connect();
    try {
      await early.query('BEGIN');
      await early.query('SET LOCAL session_replication_role = replica');
      await early.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, created_at) VALUES ($1, $2, $3, 'RECEIPT', 4, $4)`,
        [randomUUID(), item, location, at(-12, '10:00:00')]);
      await early.query('COMMIT');
    } finally { early.release(); }
    expect((await refresh('branch-repair', 0)).rebuilt_from).toBe(day(-12));
    expect(await h.count(`SELECT count(*) AS n FROM stock_snapshot_day WHERE branch_id = 'branch-repair'`)).toBe(0);
    await buildAll('branch-repair');
    expect(await firstDay()).toBe(day(-12));
    expect(await verifyStockSnapshot(h.admin, { branch: 'branch-repair' })).toEqual([]);
    // Triggers off, an explicit ledger_seq below built_seq, more than two built days back: no guard sees it.
    await insertRows([[item, location, 'RECEIPT', '5', at(-8, '09:00:00')]], -7000);
    expect((await refresh('branch-repair')).rebuilt_from).toBeNull();
    const differences = await verifyStockSnapshot(h.admin, { branch: 'branch-repair' });
    expect(differences.length).toBeGreaterThan(0);
    expect(differences.map(d => d.business_day).sort()[0]).toBe(day(-8));
    expect(await rebuildStockSnapshot(h.admin, { branch: 'branch-repair', from: day(-8), log: () => undefined, attempts: 60 })).toBe(true);
    expect(await verifyStockSnapshot(h.admin, { branch: 'branch-repair' })).toEqual([]);
    expect((await builtThrough('branch-repair') ?? '') >= day(-2)).toBe(true);
  }, 120_000);

  it('the command refuses a database it was not told to use, without printing the connection', async () => {
    const run = promisify(execFile);
    const result = await run(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/stock-snapshot.ts', 'verify', '--database-name', `not-${randomUUID()}`],
      { env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL! } }).then(() => null, (error: { code: number; stdout: string; stderr: string }) => error);
    expect(result?.code).toBe(65);
    expect(`${result?.stdout}${result?.stderr}`).toMatch(/not the one named with --database-name; nothing was done/);
    expect(`${result?.stdout}${result?.stderr}`).not.toContain(process.env.TEST_DATABASE_URL!);
  }, 60_000);

  it('two refreshes at once: one builds, no duplicate, no error; refreshing one branch writes nothing of another', async () => {
    const { location } = await otherBranch('branch-two', [-5, -4, -2]);
    expect(await h.count('SELECT count(*) AS n FROM stock_day_snapshot WHERE location_id = $1', [location])).toBe(0);
    let results: Json[] = [];
    for (let attempt = 0; attempt < 60; attempt += 1) {
      results = await Promise.all([refresh('branch-two', 7, h.runtime), refresh('branch-two', 7, h.runtime)]);
      if (results.some(r => r.built_days > 0)) break;
      await sleep(500);
    }
    expect(results.filter(r => r.built_days > 0)).toHaveLength(1);
    const markers = await h.count(`SELECT count(*) AS n FROM stock_snapshot_day WHERE branch_id = 'branch-two'`);
    expect(markers).toBe(await h.count(`SELECT count(DISTINCT business_day) AS n FROM stock_snapshot_day WHERE branch_id = 'branch-two'`));
    expect(markers).toBeGreaterThanOrEqual(4);
    expect(await verifyStockSnapshot(h.admin, { branch: 'branch-two' })).toEqual([]);
    // Every snapshot row belongs to a built day of its own location's branch.
    expect(await h.count(`SELECT count(*) AS n FROM stock_day_snapshot s JOIN stock_location l ON l.id = s.location_id
      WHERE NOT EXISTS (SELECT 1 FROM stock_snapshot_day d WHERE d.branch_id = l.branch_id AND d.business_day = s.business_day)`)).toBe(0);
  }, 120_000);

  it('the runtime role reads the snapshot and runs the refresh only; PUBLIC has nothing; owner and search_path as 3.1', async () => {
    const runtime = await h.runtime.connect();
    const refused = async (sql: string) => {
      await runtime.query('SAVEPOINT s');
      const error = await runtime.query(sql).then(() => null, (e: { code?: string }) => e);
      await runtime.query('ROLLBACK TO SAVEPOINT s');
      return error?.code;
    };
    try {
      await runtime.query('BEGIN');
      await runtime.query('SELECT * FROM stock_snapshot_day LIMIT 1');
      await runtime.query('SELECT * FROM stock_day_snapshot LIMIT 1');
      const row = (await h.admin.query('SELECT business_day, location_id, item_id FROM stock_day_snapshot LIMIT 1')).rows[0];
      for (const sql of [
        `INSERT INTO stock_snapshot_day (branch_id, business_day, ledger_rows, built_seq) VALUES ('x', '2026-01-01', 0, 0)`,
        `INSERT INTO stock_day_snapshot (business_day, location_id, item_id, closing) VALUES ('2026-01-01', '${row.location_id}', '${row.item_id}', 1)`,
        `UPDATE stock_snapshot_day SET ledger_rows = 0`, `UPDATE stock_day_snapshot SET closing = 1`,
        `DELETE FROM stock_snapshot_day`, `DELETE FROM stock_day_snapshot`, 'TRUNCATE stock_snapshot_day', 'TRUNCATE stock_day_snapshot',
        `SELECT * FROM inventory_stock_snapshot_diff('${BRANCH}', '2026-01-01', '2026-12-31')`,
        `SELECT inventory_stock_snapshot_settled('2026-01-01', now())`,
        `SELECT inventory_stock_snapshot_rebuild_from('${BRANCH}', '2026-01-01')`,
      ]) expect([sql, await refused(sql)]).toEqual([sql, '42501']);
      await runtime.query(`SELECT * FROM inventory_stock_snapshot_refresh($1, 0)`, [BRANCH]);
      await runtime.query('ROLLBACK');
    } finally { runtime.release(); }
    const functions = (await h.admin.query(`SELECT p.proname, p.prosecdef, pg_get_userbyid(p.proowner) AS owner, p.proconfig, p.proacl::text AS acl
      FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.proname LIKE 'inventory_stock_snapshot%' ORDER BY 1`, [h.schema])).rows;
    const owner = (await h.admin.query('SELECT current_user AS u')).rows[0].u;
    expect(functions.map(f => [f.proname, f.prosecdef, f.owner, f.proconfig])).toEqual([
      ['inventory_stock_snapshot_diff', true, owner, [`search_path=${h.schema}, pg_temp`]],
      ['inventory_stock_snapshot_rebuild_from', false, owner, [`search_path=${h.schema}, pg_temp`]],
      ['inventory_stock_snapshot_refresh', true, owner, [`search_path=${h.schema}, pg_temp`]],
      ['inventory_stock_snapshot_settled', false, owner, [`search_path=${h.schema}, pg_temp`]],
    ]);
    // No PUBLIC entry ("=X/owner") on any of them; EXECUTE for the runtime role on the refresh only.
    for (const f of functions) expect(f.acl).not.toMatch(/[{,]=/);
    expect(functions.filter(f => (f.acl as string).includes(h.role)).map(f => f.proname)).toEqual(['inventory_stock_snapshot_refresh']);
    const tables = (await h.admin.query(`SELECT c.relname, c.relacl::text AS acl FROM pg_class c WHERE c.relnamespace = $1::regnamespace
      AND c.relname IN ('stock_snapshot_day', 'stock_day_snapshot') ORDER BY 1`, [h.schema])).rows;
    for (const t of tables) {
      expect(t.acl).not.toMatch(/[{,]=/);
      expect(t.acl).toContain(`${h.role}=r/`);
    }
  });
});

describe('the API (tests 7, 8)', () => {
  async function product(extra: Json = {}) {
    const item = await post('Owner', '/api/inventory/items', { item_name: uniq('Ghee'), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...extra });
    const brand = await post('Owner', '/api/inventory/brands', { name: uniq('Brand') });
    const pack = await post('Owner', '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
    const receive = (quantity: string, rate: string) => post('Owner', '/api/inventory/receipts', { supplier_id: supplierId, location_id: store, receipt_date: today,
      lines: [{ item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, pack_quantity: quantity, rate }] });
    return { item, receive };
  }
  /** Moves the newest receipt's movement and cost history row of the item to `time`. */
  async function backDate(itemId: string, time: string) {
    await raw(`UPDATE stock_movement SET created_at = $2 WHERE id = (SELECT id FROM stock_movement WHERE item_id = $1 AND movement_type = 'RECEIPT' ORDER BY ledger_seq DESC LIMIT 1)`, [itemId, time]);
    await raw(`UPDATE item_cost_history SET created_at = $2 WHERE id = (SELECT id FROM item_cost_history WHERE item_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1)`, [itemId, time]);
  }

  it('per-day rate (default price, then each average at the day end), week from Monday and month cut at the range ends, netting, today', async () => {
    const { item, receive } = await product({ default_price: '10' });
    await receive('10', '20');
    await backDate(item.id, at(-6, '12:00:00'));
    await receive('10', '40');
    await backDate(item.id, at(-2, '00:00:00'));
    const r = await get('Owner', `${DAILY}?item_id=${item.id}&date_from=${day(-8)}&date_to=${today}`);
    expect(r).toMatchObject({ item: { id: item.id, item_code: item.item_code, base_uom: 'KG' }, location_id: null, date_from: day(-8), date_to: today, group: 'DAY' });
    expect(r.rows.map((x: Json) => [x.period_start, x.period_end, x.quantity.opening, x.quantity.purchase, x.quantity.closing, Number(x.unit_cost), x.cost_source, x.closing_value, x.state]))
      .toEqual(Array.from({ length: 9 }, (_, i) => {
        const offset = i - 8;
        const closing = offset < -6 ? 0 : offset < -2 ? 10 : 20;
        const opening = offset <= -6 ? 0 : offset <= -2 ? 10 : 20;
        const rate = offset < -6 ? 10 : offset < -2 ? 20 : 30;
        return [day(offset), day(offset), `${opening}.000000`, offset === -6 || offset === -2 ? '10.000000' : '0.000000', `${closing}.000000`,
          rate, offset < -6 ? 'DEFAULT' : 'AVERAGE', (closing * rate).toFixed(2), offset === 0 ? 'TODAY' : 'CLOSED'];
      }));
    // Netting: a transfer store -> kitchen shows at the store, nets out over all locations.
    const sent = await post('Owner', '/api/inventory/transfers', { from_location_id: store, to_location_id: kitchen, confirmNegative: true, lines: [{ item_id: item.id, quantity: '4' }] });
    await post('Owner', `/api/inventory/transfers/${sent.id}/receive`, { confirmNegative: true, lines: [{ line_id: sent.lines[0].id, received_quantity: '4' }] }, 200);
    const all = (await get('Owner', `${DAILY}?item_id=${item.id}&date_from=${today}&date_to=${today}`)).rows[0];
    expect([all.quantity.transfer_in, all.quantity.transfer_out, all.quantity.closing]).toEqual(['0.000000', '0.000000', '20.000000']);
    const atStore = (await get('Owner', `${DAILY}?item_id=${item.id}&location_id=${store}&date_from=${today}&date_to=${today}`)).rows[0];
    expect([atStore.quantity.transfer_out, atStore.quantity.closing]).toEqual(['4.000000', '16.000000']);
    expect(atStore.location_id).toBeUndefined();

    // Week (Monday) and month: opening of the first day, Σ columns, closing of the last day; cut at the range ends.
    const from = day(-45);
    const days = (await get('Owner', `${DAILY}?item_id=${items[1]!.id}&date_from=${from}&date_to=${today}`)).rows as Json[];
    for (const group of ['WEEK', 'MONTH']) {
      const periods = (await get('Owner', `${DAILY}?item_id=${items[1]!.id}&date_from=${from}&date_to=${today}&group=${group}`)).rows as Json[];
      expect(periods[0]!.period_start).toBe(from);
      expect(periods.at(-1)!.period_end).toBe(today);
      expect(periods.at(-1)!.state).toBe('TODAY');
      for (const p of periods) {
        const inside = days.filter(d => d.period_start >= p.period_start && d.period_start <= p.period_end);
        if (p.period_start !== from) {
          const start = new Date(`${p.period_start}T00:00:00Z`);
          expect(group === 'WEEK' ? start.getUTCDay() : start.getUTCDate()).toBe(1);
        }
        expect(p.quantity.opening).toBe(inside[0]!.quantity.opening);
        expect(p.quantity.closing).toBe(inside.at(-1)!.quantity.closing);
        expect(p.closing_value).toBe(inside.at(-1)!.closing_value);
        for (const c of COLUMNS.slice(1, -1).filter(c => !c.startsWith('transfer'))) {
          expect(Number(p.quantity[c])).toBeCloseTo(inside.reduce((s, d) => s + Number(d.quantity[c]), 0), 6);
        }
      }
      expect(periods.reduce((n, p) => n + 1 + (Date.parse(p.period_end) - Date.parse(p.period_start)) / 86_400_000, 0)).toBe(days.length);
    }
  }, 120_000);

  it('branch and Kitchen scope; strict query, limits, permissions; CSV = JSON', async () => {
    const [item] = items;
    // Another branch: its owner sees nothing of ours (404), and our location is unknown to it.
    expect((await h.call('Elsewhere', 'GET', `${DAILY}?item_id=${item!.id}&date_from=${today}&date_to=${today}`)).json().error).toBe('ITEM_NOT_FOUND');
    expect((await h.call('Elsewhere', 'GET', `${DAY}?day=${today}&location_id=${store}`)).json().error).toBe('LOCATION_NOT_FOUND');
    expect((await get('Elsewhere', `${DAY}?day=${today}`)).rows.every((r: Json) => !items.some(i => i.id === r.item_id))).toBe(true);
    // Kitchen: its set only; "all" = kitchen + freezer, netting inside the set, as 6.2 for the same login.
    expect((await h.call('Cook', 'GET', `${DAILY}?item_id=${item!.id}&location_id=${store}&date_from=${today}&date_to=${today}`)).statusCode).toBe(404);
    expect((await h.call('Cook', 'GET', `${DAY}?day=${today}&location_id=${store}`)).statusCode).toBe(404);
    for (const offset of [-10, -1, 0]) {
      const expected = await oracle(day(offset), null, 'Cook');
      const view = await get('Cook', `${DAY}?day=${day(offset)}&category_id=${category}`);
      expect(view.rows.map((r: Json) => [r.item_id, r.quantity])).toEqual([...expected.values()].map(o => [o.item_id, o.quantity]));
      const one = (await get('Cook', `${DAILY}?item_id=${item!.id}&date_from=${day(offset)}&date_to=${day(offset)}`)).rows[0];
      expect(one.quantity).toEqual(expected.get(item!.id)?.quantity ?? ZERO);
    }
    // Strict query and limits.
    const q = `item_id=${item!.id}&date_from=${day(-3)}&date_to=${today}`;
    for (const bad of [`${DAILY}?${q}&x=1`, `${DAILY}?${q}&group=YEAR`, `${DAILY}?item_id=${item!.id}&date_from=${today}&date_to=${day(1)}`,
      `${DAILY}?item_id=${item!.id}&date_from=${day(-366)}&date_to=${today}`, `${DAILY}?date_from=${today}&date_to=${today}`, `${DAILY}?item_id=x&date_from=${today}&date_to=${today}`,
      `${DAILY}?item_id=${item!.id}&date_from=${today}&date_to=${day(-1)}`, `${DAY}?day=${day(1)}`, `${DAY}`, `${DAY}?day=${today}&x=1`]) {
      expect([bad, (await h.call('Owner', 'GET', bad)).statusCode]).toEqual([bad, 400]);
    }
    // A future day is refused on the field the caller sent.
    expect((await h.call('Owner', 'GET', `${DAY}?day=${day(1)}`)).json().issues).toEqual([{ path: ['day'], message: 'day must not be in the future' }]);
    expect((await h.call('Owner', 'GET', `${DAILY}?item_id=${item!.id}&date_from=${today}&date_to=${day(1)}`)).json().issues)
      .toEqual([{ path: ['date_to'], message: 'date_to must not be in the future' }]);
    expect((await get('Owner', `${DAILY}?item_id=${item!.id}&date_from=${day(-365)}&date_to=${today}`)).rows).toHaveLength(366);
    expect((await h.call('Owner', 'GET', `${DAILY}?item_id=${randomUUID()}&date_from=${today}&date_to=${today}`)).statusCode).toBe(404);
    for (const who of ['StockOnly', 'CostOnly']) {
      for (const url of [`${DAILY}?${q}`, `${DAILY}/export.csv?${q}`, `${DAY}?day=${today}`, `${DAY}/export.csv?day=${today}`]) {
        expect([who, url, (await h.call(who, 'GET', url)).statusCode]).toEqual([who, url, 403]);
      }
    }
    // CSV = JSON: every row, every column (adjust in and out separately).
    const json = await get('Owner', `${DAILY}?${q}`);
    const csv = (await h.ok('Owner', 'GET', `${DAILY}/export.csv?${q}`)).body.replace(/^\ufeff/, '').split('\r\n');
    expect(csv[0]).toBe(['period_start', 'period_end', 'state', 'item_code', 'item_name', 'unit', ...COLUMNS, 'rate', 'rate_source', 'closing_rs'].join(','));
    expect(csv.slice(1, -1)).toEqual(json.rows.map((r: Json) => [r.period_start, r.period_end, r.state, json.item.item_code, json.item.item_name, 'KG',
      ...COLUMNS.map(c => r.quantity[c]), r.unit_cost ?? '', r.cost_source ?? '', r.closing_value ?? ''].join(',')));
    const dayJson = await get('Owner', `${DAY}?day=${day(-1)}&category_id=${category}`);
    const dayCsv = (await h.ok('Owner', 'GET', `${DAY}/export.csv?day=${day(-1)}&category_id=${category}`)).body.replace(/^\ufeff/, '').split('\r\n');
    expect(dayCsv.slice(1, -1)).toEqual(dayJson.rows.map((r: Json) => [r.item_code, r.item_name, r.category_name, r.base_uom,
      ...COLUMNS.map(c => r.quantity[c]), r.unit_cost ?? '', r.cost_source ?? '', r.closing_value ?? ''].join(',')));
    const totals = dayJson.rows.filter((r: Json) => r.closing_value !== null).reduce((s: number, r: Json) => s + Math.round(Number(r.closing_value) * 100), 0);
    expect(dayJson.totals).toEqual({ closing_value: (totals / 100).toFixed(2), no_rate_rows: dayJson.rows.filter((r: Json) => r.closing_value === null).length });
  }, 120_000);

  it('more than 5 000 rows in the day view: 400 STOCK_REPORT_TOO_LARGE (run last: adds 5 001 items)', async () => {
    const bulk = await post('Owner', '/api/inventory/item-categories', { name: uniq('Bulk') });
    await h.admin.query(`INSERT INTO item_master (id, branch_id, item_name, primary_item_type, base_uom_id, brand, category_id)
      SELECT gen_random_uuid(), $1, 'Bulk ' || n, 'RAW_MATERIAL', $2, 'Generic', $3 FROM generate_series(1, 5001) n`, [BRANCH, KG, bulk.id]);
    await raw(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, ledger_seq)
      SELECT gen_random_uuid(), id, $2, 'RECEIPT', 1, nextval('stock_movement_ledger_seq') FROM item_master WHERE category_id = $1`, [bulk.id, store]);
    const response = await h.call('Owner', 'GET', `${DAY}?day=${today}&category_id=${bulk.id}`);
    expect([response.statusCode, response.json().error]).toEqual([400, 'STOCK_REPORT_TOO_LARGE']);
    expect((await h.call('Owner', 'GET', `${DAY}/export.csv?day=${today}&category_id=${bulk.id}`)).statusCode).toBe(400);
  }, 120_000);
});
