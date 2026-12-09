// Live data L1 acceptance 6 (design 8.4): server time of every transfer and
// demand write route, p50 / p95 over N calls, end to end over HTTP incl. COMMIT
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
if (process.env.PERF_JSON) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(process.env.PERF_JSON, JSON.stringify(results, null, 2));
}
