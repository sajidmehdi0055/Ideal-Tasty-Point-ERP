// Performance audit (ADR-0021 D-04 step 1): fills a disposable *_test / *_demo
// database with a bulk of realistic activity THROUGH THE API, so every row
// passes the same services, triggers and audit as real use.
//
//   API_URL=http://127.0.0.1:3917 PERF_USER=... PERF_PASSWORD=... \
//     node scripts/perf/seed-bulk.mjs [--receipts 600] [--pos 300] [--transfers 2000] [--demands 0] [--ledger 50000]
//
// --demands N (batch 2): N kitchen demands of 3 lines from a KITCHEN location, each
// sent from Main Store in two parts (2/3 now, the rest received later for every
// second demand), so demand-linked transfer lines exist for the S2 progress view.
//
// Load the demo data first (`npm run demo:load -- --owner <user>`). Needs an
// Owner login. No dependency beyond Node 24 (fetch). Never point it at
// erp_local: the API it talks to must run on a *_test / *_demo database.
// --ledger is the target total of stock_movement rows; positive adjustments
// fill the gap after receipts and transfers.

const API = process.env.API_URL ?? 'http://127.0.0.1:3917';
const USER = process.env.PERF_USER;
const PASSWORD = process.env.PERF_PASSWORD;
if (!USER || !PASSWORD) {
  console.error('Set PERF_USER and PERF_PASSWORD (an Owner of the test database).');
  process.exit(2);
}

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, value, i, all) => (value.startsWith('--') ? [...pairs, [value.slice(2), all[i + 1]]] : pairs), []),
);
const RECEIPTS = Number(args.receipts ?? 600);
const POS = Number(args.pos ?? 300);
const TRANSFERS = Number(args.transfers ?? 2000);
const LEDGER_TARGET = Number(args.ledger ?? 50000);
const DEMANDS = Number(args.demands ?? 0);
const CONCURRENCY = Number(args.concurrency ?? 4);

let token = '';
let tokenAt = 0;
async function login() {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  token = (await res.json()).access_token;
  tokenAt = Date.now();
}

/** Every movement, following X-Next-Cursor pages (ADR-0021 paging; an older unpaged API answers in one go). */
async function countMovements() {
  let count = 0;
  let cursor = '';
  for (;;) {
    if (Date.now() - tokenAt > 8 * 60 * 1000) await login();
    const res = await fetch(`${API}/api/inventory/stock/movements?limit=500${cursor ? `&cursor=${cursor}` : ''}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`movements -> ${res.status}`);
    count += (await res.json()).length;
    cursor = res.headers.get('x-next-cursor') ?? '';
    if (!cursor) return count;
  }
}

async function call(method, path, body) {
  if (Date.now() - tokenAt > 8 * 60 * 1000) await login();
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** Deterministic pseudo-random numbers, so two runs build the same shape. */
let seed = 20261209;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = list => list[Math.floor(rand() * list.length)];
const pickSome = (list, n) => [...list].sort(() => rand() - 0.5).slice(0, n);

async function pool(count, worker) {
  let next = 0;
  let done = 0;
  const runners = Array.from({ length: CONCURRENCY }, async () => {
    while (next < count) {
      const i = next++;
      await worker(i);
      done++;
      if (done % 500 === 0) console.log(`  ${done}/${count}`);
    }
  });
  await Promise.all(runners);
}

function businessDate(daysAgo) {
  const d = new Date(Date.now() + 5 * 3600 * 1000 - daysAgo * 86400 * 1000); // Asia/Karachi, UTC+5
  return d.toISOString().slice(0, 10);
}

await login();
const locations = await call('GET', '/api/inventory/locations');
const suppliers = (await call('GET', '/api/inventory/suppliers')).filter(s => s.active);
const packs = (await call('GET', '/api/inventory/pack-variants')).filter(p => p.active);
const byName = name => locations.find(l => l.name === name);
const mainStore = byName('Main Store');
const kitchens = locations.filter(l => l.active && l.location_type !== 'STORE' && l.id !== mainStore.id);
if (!mainStore || packs.length === 0) throw new Error('Load the demo data first.');
const receivableItems = [...new Set(packs.map(p => p.item_id))];
console.log(`${locations.length} locations, ${suppliers.length} suppliers, ${packs.length} pack variants, ${receivableItems.length} items with packs`);

console.log(`Purchase orders: ${POS}`);
await pool(POS, async i => {
  const lines = pickSome(packs.filter((p, idx, all) => all.findIndex(q => q.item_id === p.item_id) === idx), 3).map(p => ({
    item_id: p.item_id, brand_id: p.brand_id, pack_variant_id: p.id, ordered_quantity: String(1 + Math.floor(rand() * 20)),
  }));
  await call('POST', '/api/inventory/purchase-orders', { supplier_id: pick(suppliers).id, order_date: businessDate(i % 300), lines });
});

console.log(`Goods receipts into Main Store: ${RECEIPTS} x 4 lines`);
await pool(RECEIPTS, async () => {
  const chosen = pickSome(packs.filter((p, idx, all) => all.findIndex(q => q.item_id === p.item_id) === idx), 4);
  await call('POST', '/api/inventory/receipts', {
    supplier_id: pick(suppliers).id, location_id: mainStore.id, receipt_date: businessDate(0), // demo opening stock is dated today; earlier dates are refused
    lines: chosen.map(p => ({
      item_id: p.item_id, brand_id: p.brand_id, pack_variant_id: p.id,
      pack_quantity: String(20 + Math.floor(rand() * 80)), rate: String(100 + Math.floor(rand() * 4000)),
    })),
  });
});

console.log(`Transfers Main Store -> kitchens / freezers: ${TRANSFERS} x 3 lines (90% received, 5% cancelled, 5% left in transit)`);
await pool(TRANSFERS, async i => {
  const items = pickSome(receivableItems, 3);
  const transfer = await call('POST', '/api/inventory/transfers', {
    from_location_id: mainStore.id, to_location_id: pick(kitchens).id, confirmNegative: true,
    lines: items.map(item_id => ({ item_id, quantity: String(1 + Math.floor(rand() * 3)) })),
  });
  const r = i % 20;
  if (r === 0) {
    await call('POST', `/api/inventory/transfers/${transfer.id}/cancel`, { reason: 'Sent by mistake' });
  } else if (r !== 1) {
    await call('POST', `/api/inventory/transfers/${transfer.id}/receive`, {
      confirmNegative: true,
      lines: transfer.lines.map(line => ({ line_id: line.id, received_quantity: line.sent_quantity })),
    });
  }
});

const kitchenLocations = locations.filter(l => l.active && l.location_type === 'KITCHEN');
console.log(`Kitchen demands: ${DEMANDS} x 3 lines (each sent in two parts)`);
if (DEMANDS > 0 && kitchenLocations.length === 0) throw new Error('No KITCHEN location for demands.');
await pool(DEMANDS, async i => {
  const items = pickSome(receivableItems, 3);
  const demand = await call('POST', '/api/inventory/requisitions', {
    kitchen_location_id: pick(kitchenLocations).id,
    lines: items.map(item_id => ({ item_id, quantity: '3' })),
  });
  const first = await call('POST', `/api/inventory/requisitions/${demand.id}/send`, {
    from_location_id: mainStore.id, confirmNegative: true, lines: demand.lines.map(line => ({ line_id: line.id, quantity: '2' })),
  });
  await call('POST', `/api/inventory/transfers/${first.transfer.id}/receive`, {
    confirmNegative: true, lines: first.transfer.lines.map(line => ({ line_id: line.id, received_quantity: line.sent_quantity })),
  });
  if (i % 2 === 0) {
    await call('POST', `/api/inventory/requisitions/${demand.id}/send`, {
      from_location_id: mainStore.id, confirmNegative: true, lines: demand.lines.map(line => ({ line_id: line.id, quantity: '1' })),
    });
  }
});

const balances = await call('GET', '/api/inventory/stock/balances');
const pairs = balances.map(b => ({ item_id: b.item_id, location_id: b.location_id }));
const movementCount = await countMovements();
const gap = Math.max(0, LEDGER_TARGET - movementCount);
console.log(`Ledger has ${movementCount} movements over ${pairs.length} item/location pairs; adding ${gap} positive adjustments`);
await pool(gap, async () => {
  const pair = pick(pairs);
  await call('POST', '/api/inventory/stock/adjustments', {
    item_id: pair.item_id, location_id: pair.location_id, quantity_delta: String(1 + Math.floor(rand() * 5)), reason: 'Perf audit filler',
  });
});
console.log('Done.');
