// Live data acceptance (L1 6, L2; design 8.4): server time of every transfer,
// demand, count and stock write route, p50 / p95 over N calls, end to end over HTTP incl. COMMIT
// and the deferred checks. Run it against the build before and after L1, each
// on its own fresh disposable *_test / *_demo database with the demo data, and
// compare p95 per route (budget: + 5 ms). WRITES DATA.
//
//   API_URL=http://127.0.0.1:3917 PERF_USER=... PERF_PASSWORD=... node scripts/perf/time-live-saves.mjs [--runs 30] [--only close]

const API = process.env.API_URL ?? 'http://127.0.0.1:3917';
const USER = process.env.PERF_USER;
const PASSWORD = process.env.PERF_PASSWORD;
if (!USER || !PASSWORD) {
  console.error('Set PERF_USER and PERF_PASSWORD.');
  process.exit(2);
}
const argv = process.argv.slice(2);
const RUNS = Number(argv.includes('--runs') ? argv[argv.indexOf('--runs') + 1] : 30);
/** `--only close` measures only the routes whose name contains the text. */
const ONLY = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].toLowerCase() : null;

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
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return { ms: performance.now() - started, data: text ? JSON.parse(text) : null };
}

const locations = (await call('GET', '/api/inventory/locations')).data;
const main = locations.find(l => l.name === 'Main Store');
const kitchen = locations.find(l => l.name === 'Upper Kitchen');
// Items with stock at the Main Store (a send needs a stock record there).
const stocked = new Set((await call('GET', '/api/inventory/stock/balances')).data.filter(b => b.location_id === main.id).map(b => b.item_id));
const items = (await call('GET', '/api/inventory/items?active=true&limit=500')).data.filter(i => stocked.has(i.id));
let approvalItem = items.find(i => i.needs_kitchen_approval);
if (!approvalItem) {
  approvalItem = (await call('PATCH', `/api/inventory/items/${items[0].id}`, { needs_kitchen_approval: true })).data;
}
const plain = items.filter(i => !i.needs_kitchen_approval && i.id !== approvalItem.id).slice(0, 2);

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const results = [];
async function measure(name, action) {
  if (ONLY && !name.toLowerCase().includes(ONLY)) return;
  await action();
  const times = [];
  for (let i = 0; i < RUNS; i++) times.push(await action());
  times.sort((a, b) => a - b);
  results.push({ name, p50: pct(times, 50), p95: pct(times, 95), max: times.at(-1) });
  console.log(`| ${name} | ${pct(times, 50).toFixed(1)} | ${pct(times, 95).toFixed(1)} | ${times.at(-1).toFixed(1)} |`);
}

const transferBody = () => ({
  from_location_id: main.id, to_location_id: kitchen.id, confirmNegative: true,
  lines: plain.map(item => ({ item_id: item.id, quantity: '1' })),
});
const demandBody = () => ({
  kitchen_location_id: kitchen.id, note: 'Perf audit',
  lines: [approvalItem, ...plain].map(item => ({ item_id: item.id, quantity: '2' })),
});
const createDemand = async () => (await call('POST', '/api/inventory/requisitions', demandBody())).data;
const waiting = demand => demand.lines.filter(l => l.approval_state === 'WAITING');
const approve = async demand => (await call('POST', `/api/inventory/requisitions/${demand.id}/decisions`, {
  lines: waiting(demand).map(l => ({ line_id: l.id, decision: 'APPROVE' })),
}));
const sendable = demand => demand.lines.filter(l => Number(l.can_send_quantity) > 0);

console.log('| Save (server time incl. HTTP and COMMIT, localhost) | p50 ms | p95 ms | max ms |');
console.log('|---|---:|---:|---:|');
const sent = [];
await measure('Transfer send, 2 lines', async () => {
  const r = await call('POST', '/api/inventory/transfers', transferBody());
  sent.push(r.data);
  return r.ms;
});
await measure('Transfer receive, 2 lines', async () => {
  const t = sent.pop();
  return (await call('POST', `/api/inventory/transfers/${t.id}/receive`, {
    confirmNegative: true, lines: t.lines.map(l => ({ line_id: l.id, received_quantity: l.sent_quantity })),
  })).ms;
});
await measure('Transfer cancel', async () => {
  const t = (await call('POST', '/api/inventory/transfers', transferBody())).data;
  return (await call('POST', `/api/inventory/transfers/${t.id}/cancel`, { reason: 'Perf audit' })).ms;
});
await measure('Demand create, 3 lines', async () => (await call('POST', '/api/inventory/requisitions', demandBody())).ms);
await measure('Demand decide (approve 1 line)', async () => (await approve(await createDemand())).ms);
await measure('Demand send, 3 lines', async () => {
  const demand = (await approve(await createDemand())).data;
  return (await call('POST', `/api/inventory/requisitions/${demand.id}/send`, {
    from_location_id: main.id, confirmNegative: true, lines: sendable(demand).map(l => ({ line_id: l.id, quantity: l.can_send_quantity })),
  })).ms;
});
await measure('Demand close lines, 3 lines', async () => {
  const demand = await createDemand();
  return (await call('POST', `/api/inventory/requisitions/${demand.id}/close-lines`, {
    lines: demand.lines.map(l => ({ line_id: l.id, reason: 'Perf audit' })),
  })).ms;
});
await measure('Demand cancel', async () => {
  const demand = await createDemand();
  return (await call('POST', `/api/inventory/requisitions/${demand.id}/cancel`, { reason: 'Perf audit' })).ms;
});
// ---- L2: stock writes (STOCK_POSITION) and counts (COUNT, finalise also STOCK_POSITION) ----
const balancesNow = (await call('GET', '/api/inventory/stock/balances')).data;
const suppliers = (await call('GET', '/api/inventory/suppliers')).data.filter(x => x.active);
const packs = (await call('GET', '/api/inventory/pack-variants')).data.filter(x => x.active);
const today = new Date(Date.now() + 5 * 3600 * 1000).toISOString().slice(0, 10);
await measure('Stock adjustment', async () => (await call('POST', '/api/inventory/stock/adjustments', {
  item_id: plain[0].id, location_id: main.id, quantity_delta: '1', reason: 'Perf audit',
})).ms);
const fresh = (await call('GET', '/api/inventory/items?active=true&limit=500')).data.filter(i => !balancesNow.some(b => b.item_id === i.id && b.location_id === kitchen.id) && !i.needs_kitchen_approval);
let freshIndex = 0;
await measure('Opening stock', async () => {
  // A pair without history (opening must come first): items not yet stocked at the kitchen, then other locations.
  const others = locations.filter(l => l.active && l.id !== main.id);
  for (;;) {
    const item = fresh[freshIndex % fresh.length];
    const location = others[Math.floor(freshIndex / fresh.length) % others.length];
    freshIndex += 1;
    try {
      return (await call('POST', '/api/inventory/stock/opening', { item_id: item.id, location_id: location.id, quantity: '5' })).ms;
    } catch (error) {
      if (!String(error).includes('409')) throw error;
    }
  }
});
const twoPacks = packs.filter((x, i, all) => all.findIndex(y => y.item_id === x.item_id) === i).slice(0, 2);
await measure('Goods receipt, 2 lines', async () => (await call('POST', '/api/inventory/receipts', {
  supplier_id: suppliers[0].id, location_id: main.id, receipt_date: today,
  lines: twoPacks.map(x => ({ item_id: x.item_id, brand_id: x.brand_id, pack_variant_id: x.id, pack_quantity: '2', rate: '100' })),
})).ms);
// Counts at the store with the most stocked items other than the Main Store (one open count per location).
const countAt = locations.filter(l => l.active && l.id !== main.id)
  .map(l => ({ l, items: balancesNow.filter(b => b.location_id === l.id).map(b => b.item_id) }))
  .sort((a, b) => b.items.length - a.items.length)[0];
const countItems = countAt.items.slice(0, 3);
const startCount = async () => (await call('POST', '/api/inventory/counts', { location_id: countAt.l.id, item_ids: countItems }));
const enter = (c, quantity) => call('PUT', `/api/inventory/counts/${c.id}/entries`, { entries: c.lines.map(l => ({ line_id: l.id, counted_quantity: quantity })) });
await measure('Count start, 3 lines', async () => {
  const r = await startCount();
  await call('POST', `/api/inventory/counts/${r.data.id}/cancel`, { reason: 'Perf audit' });
  return r.ms;
});
await measure('Count save entries, 3 lines', async () => {
  const c = (await startCount()).data;
  const r = await enter(c, '7');
  await call('POST', `/api/inventory/counts/${c.id}/cancel`, { reason: 'Perf audit' });
  return r.ms;
});
await measure('Count submit', async () => {
  const c = (await startCount()).data;
  await enter(c, '7');
  const r = await call('POST', `/api/inventory/counts/${c.id}/submit`, {});
  await call('POST', `/api/inventory/counts/${c.id}/cancel`, { reason: 'Perf audit' });
  return r.ms;
});
await measure('Count send back, 1 line', async () => {
  const c = (await startCount()).data;
  await enter(c, '7');
  await call('POST', `/api/inventory/counts/${c.id}/submit`, {});
  const r = await call('POST', `/api/inventory/counts/${c.id}/send-back`, { reason: 'Perf audit', line_ids: [c.lines[0].id] });
  await call('POST', `/api/inventory/counts/${c.id}/cancel`, { reason: 'Perf audit' });
  return r.ms;
});
let flip = 0;
await measure('Count finalise, 3 adjusted lines', async () => {
  const c = (await startCount()).data;
  flip += 1;
  await enter(c, String(1000 + flip));
  await call('POST', `/api/inventory/counts/${c.id}/submit`, {});
  return (await call('POST', `/api/inventory/counts/${c.id}/finalise`, { round: 1 })).ms;
});
await measure('Count cancel', async () => {
  const c = (await startCount()).data;
  return (await call('POST', `/api/inventory/counts/${c.id}/cancel`, { reason: 'Perf audit' })).ms;
});

if (process.env.PERF_JSON) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(process.env.PERF_JSON, JSON.stringify(results, null, 2));
}
