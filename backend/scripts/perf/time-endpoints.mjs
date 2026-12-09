// Performance audit (ADR-0021 D-03): times every list / detail GET endpoint of
// a running API (p50 / p95 / max over N sequential calls after 2 warm-up calls)
// and records the response size, plain and gzip / brotli, and whether the
// server compressed it.
//
//   API_URL=http://127.0.0.1:3917 PERF_USER=... PERF_PASSWORD=... \
//     node scripts/perf/time-endpoints.mjs [--runs 30] [--json out.json]
//
// Point it only at an API running on a disposable *_test / *_demo database.
// No dependency beyond Node 24 (fetch, zlib).

import { brotliCompressSync, gzipSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const API = process.env.API_URL ?? 'http://127.0.0.1:3917';
const USER = process.env.PERF_USER;
const PASSWORD = process.env.PERF_PASSWORD;
if (!USER || !PASSWORD) {
  console.error('Set PERF_USER and PERF_PASSWORD.');
  process.exit(2);
}
const argv = process.argv.slice(2);
const opt = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const RUNS = Number(opt('runs', 30));
const JSON_OUT = opt('json', null);

const login = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASSWORD }),
});
if (!login.ok) throw new Error(`login failed ${login.status}`);
const token = (await login.json()).access_token;

async function get(path) {
  const started = performance.now();
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}`, 'accept-encoding': 'gzip, br' } });
  const body = Buffer.from(await res.arrayBuffer());
  return { ms: performance.now() - started, status: res.status, body, encoding: res.headers.get('content-encoding'), etag: res.headers.get('etag'), cache: res.headers.get('cache-control') };
}
const json = async path => JSON.parse((await get(path)).body.toString());

// Ids for the detail endpoints, taken from the lists.
const transfers = await json('/api/inventory/transfers');
const receipts = await json('/api/inventory/receipts');
const orders = await json('/api/inventory/purchase-orders');
const items = await json('/api/inventory/items?limit=1');
const locations = await json('/api/inventory/locations');
const counts = await json('/api/inventory/counts');
const biggestTransfer = transfers.find(t => t.status === 'RECEIVED') ?? transfers[0];
const mainStore = locations.find(l => l.name === 'Main Store') ?? locations[0];
const packs = await json('/api/inventory/pack-variants');
const pack = packs[0];

const endpoints = [
  ['auth/me (auth overhead only)', '/api/auth/me'],
  ['items (default limit)', '/api/inventory/items'],
  ['items search "ri"', '/api/inventory/items?search=ri&active=true&limit=20'],
  ['items limit 500 (lookup hook)', '/api/inventory/items?limit=500'],
  ['item detail', items[0] && `/api/inventory/items/${items[0].id}`],
  ['uoms', '/api/inventory/uoms'],
  ['brands', '/api/inventory/brands'],
  ['pack-variants', '/api/inventory/pack-variants'],
  ['suppliers', '/api/inventory/suppliers'],
  ['locations', '/api/inventory/locations'],
  ['stock balances (all)', '/api/inventory/stock/balances'],
  ['stock balances (Main Store)', mainStore && `/api/inventory/stock/balances?location_id=${mainStore.id}`],
  ['stock movements (all, unpaged)', '/api/inventory/stock/movements'],
  ['stock movements (Main Store)', mainStore && `/api/inventory/stock/movements?location_id=${mainStore.id}`],
  ['stock movements (one item)', items[0] && `/api/inventory/stock/movements?item_id=${items[0].id}`],
  ['negative balances', '/api/stock/negative-balances'],
  ['transfers (all, unpaged)', '/api/inventory/transfers'],
  ['transfers SENT', '/api/inventory/transfers?status=SENT'],
  ['transfer detail', biggestTransfer && `/api/inventory/transfers/${biggestTransfer.id}`],
  ['receipts (all, unpaged)', '/api/inventory/receipts'],
  ['receipt detail', receipts[0] && `/api/inventory/receipts/${receipts[0].id}`],
  ['purchases (all, unpaged)', '/api/inventory/purchases'],
  ['rate comparison', pack && `/api/inventory/purchases/rate-comparison?item_id=${pack.item_id}&brand_id=${pack.brand_id}&pack_variant_id=${pack.id}`],
  ['purchase orders (all)', '/api/inventory/purchase-orders'],
  ['purchase order detail', orders[0] && `/api/inventory/purchase-orders/${orders[0].id}`],
  ['counts', '/api/inventory/counts'],
  ['count detail', counts[0] && `/api/inventory/counts/${counts[0].id}`],
  ['users', '/api/users'],
  ['permissions matrix', '/api/permissions'],
].filter(([, path]) => path);

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const rows = [];
for (const [name, path] of endpoints) {
  await get(path);
  await get(path);
  const times = [];
  let last;
  for (let i = 0; i < RUNS; i++) {
    last = await get(path);
    times.push(last.ms);
  }
  times.sort((a, b) => a - b);
  const parsed = (() => { try { return JSON.parse(last.body.toString()); } catch { return null; } })();
  rows.push({
    name, path, status: last.status,
    rows: Array.isArray(parsed) ? parsed.length : parsed?.lines?.length ?? null,
    p50: +pct(times, 50).toFixed(1), p95: +pct(times, 95).toFixed(1), max: +times.at(-1).toFixed(1),
    bytes: last.body.length, gzip: gzipSync(last.body).length, br: brotliCompressSync(last.body).length,
    encoding: last.encoding ?? 'none', etag: last.etag ?? '-', cache: last.cache ?? '-',
  });
}

const kb = n => (n / 1024).toFixed(1);
console.log(`| Endpoint | Rows | p50 ms | p95 ms | max ms | Size KB | gzip KB | br KB | Sent encoding | ETag |`);
console.log(`|---|---:|---:|---:|---:|---:|---:|---:|---|---|`);
for (const r of rows) {
  console.log(`| ${r.name} | ${r.rows ?? '-'} | ${r.p50} | ${r.p95} | ${r.max} | ${kb(r.bytes)} | ${kb(r.gzip)} | ${kb(r.br)} | ${r.encoding} | ${r.etag === '-' ? 'no' : 'yes'} |`);
}
if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(rows, null, 2));
