import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness } from './helpers/pos2-harness.js';

/**
 * RCP-1 / PRD-0 speed (docs/engineering/rcp-1-prd-0-contract.md 13.4,
 * ADR-0021 D-03) over real localhost HTTP, runtime role, with the volume of
 * scripts/perf/rcp1-volume.sql: 300 stock items with packs, 20 000 purchase
 * records, 200 menu items x 3 sizes, 100 add-ons, 580 recipes x 3 versions x
 * 8 lines, 40 waiting changes. Prints the measurements; fails when a p95
 * reaches the target (200 ms; a save 300 ms).
 */
const h = createHarness('rcp1speed');
const RUNS = 60;
const WARM_UP = 10;
const quantile = (values: number[], q: number) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * q) - 1)]!;
const summary = (values: number[]) => ({ n: values.length, p50: +quantile(values, 0.5).toFixed(1), p95: +quantile(values, 0.95).toFixed(1) });
const results: Record<string, { n: number; p50: number; p95: number }> = {};
let items: string[] = [];
let wip = '';
let raw = '';
let kitchen = '';
let targets: string[] = [];
let keyNo = 0;

async function request(who: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const started = performance.now();
  const response = await fetch(`${h.baseUrl()}${url}`, {
    method, headers: { authorization: `Bearer ${h.users[who]!.token}`, 'accept-encoding': 'br', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  const ms = performance.now() - started;
  if (response.status >= 300) throw new Error(`${method} ${url}: ${response.status} ${text}`);
  return { ms, json: JSON.parse(text) as Record<string, unknown> & { version?: { id: string } } };
}
async function measure(name: string, run: (i: number) => Promise<number>) {
  const times: number[] = [];
  for (let i = 0; i < WARM_UP + RUNS; i += 1) {
    const ms = await run(i);
    if (i >= WARM_UP) times.push(ms);
  }
  results[name] = summary(times);
  return results[name]!;
}
const key = () => ({ 'idempotency-key': `speed-${Date.now()}-${(keyNo += 1)}` });
const lines = (i: number) => items.slice(0, 10).map((item, j) => ({ item_id: item, pack_variant_id: null, quantity: (0.1 + ((i + j) % 7) / 100).toFixed(2) }));

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  const loaded = performance.now();
  // One session for the whole script (temp tables); its parts one by one (the recipe part commits as it goes).
  const client = await h.admin.connect();
  try {
    for (const part of readFileSync(resolve('scripts/perf/rcp1-volume.sql'), 'utf8').split(/^-- @@$/m)) await client.query(part);
  } finally {
    client.release();
  }
  console.log(`RCP-1 volume loaded in ${Math.round(performance.now() - loaded)} ms`);
  items = (await h.admin.query(`SELECT id FROM item_master WHERE item_name LIKE 'Perf item %' AND primary_item_type = 'RAW_MATERIAL' ORDER BY item_name LIMIT 10`)).rows.map(r => r.id);
  wip = (await h.admin.query(`SELECT id FROM item_master WHERE item_name LIKE 'Perf item %' AND primary_item_type = 'WIP_SEMI_FINISHED' LIMIT 1`)).rows[0].id;
  raw = (await h.admin.query(`SELECT id FROM item_master WHERE item_name LIKE 'Perf item %' AND primary_item_type = 'RAW_MATERIAL' LIMIT 1`)).rows[0].id;
  kitchen = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: 'Speed kitchen', location_type: 'KITCHEN' })).json().id;
  targets = (await h.admin.query(`SELECT r.target_id FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE'
    WHERE NOT EXISTS (SELECT 1 FROM menu_recipe_version p WHERE p.recipe_id = r.id AND p.status = 'PENDING') ORDER BY r.target_id LIMIT 3`)).rows.map(r => r.target_id);
}, 300_000);
afterAll(async () => {
  process.stdout.write(`RCP-1 / PRD-0 speed (ms): ${JSON.stringify(results)}\n`);
  await h.tearDown();
});

describe('RCP-1 / PRD-0 speed with the contract volume (real PostgreSQL, localhost HTTP)', () => {
  it('volume as in 13.4', async () => {
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe')).toBe(580);
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe_version')).toBe(580 * 3 + 40);
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe_line')).toBe((580 * 3 + 40) * 8);
    expect(await h.count('SELECT count(*) AS n FROM purchase_record')).toBe(20_000);
    expect(await h.count(`SELECT count(*) AS n FROM pos_menu_recipe_target WHERE target_kind = 'SIZE'`)).toBe(600);
    expect(await h.count(`SELECT count(*) AS n FROM pos_menu_recipe_target WHERE target_kind = 'ADDON'`)).toBe(100);
  });

  it('reads: list page, search + missing, header counts, detail with cost, history, approval queue, review', async () => {
    expect((await measure('list first page (50)', async () => (await request('Owner', 'GET', '/api/inventory/recipes?limit=50')).ms)).p95).toBeLessThan(200);
    expect((await measure('list search + MISSING', async () => (await request('Owner', 'GET', '/api/inventory/recipes?state=MISSING&search=pizza%201')).ms)).p95)
      .toBeLessThan(200);
    expect((await measure('header counts', async () => (await request('Owner', 'GET', '/api/inventory/recipes/summary')).ms)).p95).toBeLessThan(200);
    expect((await measure('detail with cost', async i => (await request('Owner', 'GET', `/api/inventory/recipes/${targets[i % targets.length]}`)).ms)).p95)
      .toBeLessThan(200);
    expect((await measure('history', async i => (await request('Owner', 'GET', `/api/inventory/recipes/${targets[i % targets.length]}/versions`)).ms)).p95)
      .toBeLessThan(200);
    expect((await measure('approval queue (40 waiting)', async () => (await request('Owner', 'GET', '/api/inventory/recipe-changes?limit=50')).ms)).p95)
      .toBeLessThan(200);
  }, 300_000);

  it('writes: an Owner\'s direct change of 10 lines; a Manager\'s proposal of 10 lines; an approval', async () => {
    const target = targets[0]!;
    let base = (await request('Owner', 'GET', `/api/inventory/recipes/${target}`)).json.active as { id: string };
    let baseId = base.id;
    expect((await measure('Owner direct change (10 lines)', async i => {
      const saved = await request('Owner', 'PUT', `/api/inventory/recipes/${target}`, { base_version_id: baseId, lines: lines(i), change_note: `Speed change ${i}` }, key());
      baseId = saved.json.version!.id;
      return saved.ms;
    })).p95).toBeLessThan(300);
    const proposalTimes: number[] = [];
    const approvalTimes: number[] = [];
    const other = targets[1]!;
    base = (await request('Owner', 'GET', `/api/inventory/recipes/${other}`)).json.active as { id: string };
    baseId = base.id;
    for (let i = 0; i < WARM_UP + RUNS; i += 1) {
      const proposed = await request('Manager', 'PUT', `/api/inventory/recipes/${other}`,
        { base_version_id: baseId, lines: lines(i + 1), change_note: `Speed proposal ${i}` }, key());
      const approved = await request('Owner', 'POST', `/api/inventory/recipe-versions/${proposed.json.version!.id}/decision`, { decision: 'APPROVE' });
      baseId = proposed.json.version!.id;
      if (i >= WARM_UP) {
        proposalTimes.push(proposed.ms);
        approvalTimes.push(approved.ms);
      }
    }
    results['Manager proposal (10 lines, with outbox event)'] = summary(proposalTimes);
    results['Owner approval'] = summary(approvalTimes);
    expect(results['Manager proposal (10 lines, with outbox event)']!.p95).toBeLessThan(300);
    expect(results['Owner approval']!.p95).toBeLessThan(300);
  }, 300_000);

  it('production (Mahir 5.4, replacing PRD-0 batch entry): one-call finalize and today\'s list at one kitchen', async () => {
    expect((await measure('production finalize (one output, one input)', async () => (await request('Manager', 'POST', '/api/inventory/productions',
      { location_id: kitchen, mode: 'MANUAL', outputs: [{ item_id: wip, quantity: '20' }], lines: [{ item_id: raw, quantity: '1' }], finalize: true },
      key())).ms)).p95).toBeLessThan(200);
    expect((await measure('production list (today, one kitchen)', async () => (await request('Manager', 'GET',
      `/api/inventory/productions?location_id=${kitchen}`)).ms)).p95).toBeLessThan(200);
  }, 300_000);
});
