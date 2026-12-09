// Performance audit (ADR-0021 D-03 "a save showing on screen"): times the
// server part of the main saves (p50 / p95 over N calls). WRITES DATA: run it
// only against an API on a disposable *_test / *_demo database that already
// holds the demo data (and ideally scripts/perf/seed-bulk.mjs).
//
//   API_URL=http://127.0.0.1:3917 PERF_USER=... PERF_PASSWORD=... node scripts/perf/time-saves.mjs [--runs 20]

const API = process.env.API_URL ?? 'http://127.0.0.1:3917';
const USER = process.env.PERF_USER;
const PASSWORD = process.env.PERF_PASSWORD;
if (!USER || !PASSWORD) {
  console.error('Set PERF_USER and PERF_PASSWORD.');
  process.exit(2);
}
const argv = process.argv.slice(2);
const RUNS = Number(argv.includes('--runs') ? argv[argv.indexOf('--runs') + 1] : 20);

const login = await fetch(`${API}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASSWORD }),
});
const token = (await login.json()).access_token;
async function call(method, path, body) {
  const started = performance.now();
  const res = await fetch(`${API}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return { ms: performance.now() - started, data: text ? JSON.parse(text) : null };
}

const locations = (await call('GET', '/api/inventory/locations')).data;
const suppliers = (await call('GET', '/api/inventory/suppliers')).data.filter(s => s.active);
const packs = (await call('GET', '/api/inventory/pack-variants')).data.filter(p => p.active);
const balances = (await call('GET', '/api/inventory/stock/balances')).data;
const main = locations.find(l => l.name === 'Main Store');
const kitchen = locations.find(l => l.name === 'Upper Kitchen');
const onePackPerItem = packs.filter((p, i, all) => all.findIndex(q => q.item_id === p.item_id) === i);
const mainItems = [...new Set(balances.filter(b => b.location_id === main.id).map(b => b.item_id))];
const today = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
async function measure(name, action) {
  await action();
  const times = [];
  for (let i = 0; i < RUNS; i++) times.push(await action());
  times.sort((a, b) => a - b);
  console.log(`| ${name} | ${pct(times, 50).toFixed(1)} | ${pct(times, 95).toFixed(1)} | ${times.at(-1).toFixed(1)} |`);
}

console.log('| Save (server time incl. HTTP on localhost) | p50 ms | p95 ms | max ms |');
console.log('|---|---:|---:|---:|');
await measure('Stock adjustment (1 movement)', async () => (await call('POST', '/api/inventory/stock/adjustments', {
  item_id: mainItems[0], location_id: main.id, quantity_delta: '1', reason: 'Perf audit save timing',
})).ms);
for (const n of [3, 30]) {
  const items = mainItems.slice(0, n);
  const sends = [];
  await measure(`Transfer send, ${n} lines`, async () => {
    const r = await call('POST', '/api/inventory/transfers', {
      from_location_id: main.id, to_location_id: kitchen.id, confirmNegative: true, lines: items.map(item_id => ({ item_id, quantity: '1' })),
    });
    sends.push(r.data);
    return r.ms;
  });
  await measure(`Transfer receive, ${n} lines`, async () => {
    const t = sends.pop();
    return (await call('POST', `/api/inventory/transfers/${t.id}/receive`, {
      confirmNegative: true, lines: t.lines.map(l => ({ line_id: l.id, received_quantity: l.sent_quantity })),
    })).ms;
  });
}
for (const n of [4, 30]) {
  const chosen = onePackPerItem.slice(0, Math.min(n, onePackPerItem.length));
  await measure(`Goods receipt, ${chosen.length} lines`, async () => (await call('POST', '/api/inventory/receipts', {
    supplier_id: suppliers[0].id, location_id: main.id, receipt_date: today,
    lines: chosen.map(p => ({ item_id: p.item_id, brand_id: p.brand_id, pack_variant_id: p.id, pack_quantity: '5', rate: '250' })),
  })).ms);
}
