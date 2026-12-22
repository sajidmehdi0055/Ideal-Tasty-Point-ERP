import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 7), on real PostgreSQL through the
 * real login and HTTP as the runtime role: rights, versions (set, change, correction, stop), stale version, retry,
 * parallel writes, the rate in force by day, the list views with the last bill (D-5), the rate comparison (dates, agreed
 * rate, order), the other branch and the CSV files.
 */
const h = createHarness('mahir44b');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
const PRICES = '/api/inventory/supplier-prices';
const COMPARE = '/api/inventory/purchases/rate-comparison';
const NOWHERE = '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10';
let today = '';
let keyNo = 0;
const key = () => ({ 'idempotency-key': `k44b-${keyNo += 1}` });
const day = async (ahead: number) => (await h.admin.query(`SELECT to_char($1::date + $2::int, 'YYYY-MM-DD') AS d`, [today, ahead])).rows[0].d as string;

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = key()) =>
  (await h.ok(who, 'POST', url, body, status, headers)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const tried = async (who: string, method: 'GET' | 'POST', url: string, body?: unknown, headers: Record<string, string> = key()) => {
  const response = await h.call(who, method, url, body, method === 'GET' ? {} : headers);
  let json: Json = {};
  try { json = response.json(); } catch { /* a CSV */ }
  return { status: response.statusCode, error: json.error as string | undefined, body: json };
};
const supplier = async (name = 'Supplier', who = 'Owner'): Promise<string> =>
  (await post(who, '/api/inventory/suppliers', { name: uniq(name), contact: '0300-7654321', type: 'CREDIT' })).id;
interface Pack { item_id: string; brand_id: string; pack_variant_id: string; item_name: string }
async function newPack(name = 'Chicken', who = 'Owner'): Promise<Pack> {
  const item = await post(who, '/api/inventory/items', { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post(who, '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post(who, '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
  return { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id, item_name: item.item_name };
}
const price = (supplierId: string, pack: Pack, rate: string | null, start: string, expected: number, extra: Json = {}): Json =>
  ({ supplier_id: supplierId, pack_variant_id: pack.pack_variant_id, rate, start_date: start, expected_version: expected, ...extra });
const bought = (supplierId: string, pack: Pack, rate: string, date: string) => post('Owner', '/api/inventory/purchases', {
  supplier_id: supplierId, item_id: pack.item_id, brand_id: pack.brand_id, pack_variant_id: pack.pack_variant_id, quantity: '1', rate, purchase_date: date,
});
const inForce = async (supplierId: string, packs: string[], date?: string, who = 'Owner') =>
  get(who, `${PRICES}/in-force?supplier_id=${supplierId}&pack_variant_id=${packs.join(',')}${date ? `&date=${date}` : ''}`);
const list = async (query: string, who = 'Owner') => (await get(who, `${PRICES}?${query}`)).rows as Json[];
const count = (table: string, where = 'true', params: unknown[] = []) => h.count(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, params);
const keysOf = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(keysOf)
  : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]) : [];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('NoPrice', 'MANAGER', { overrides: [['supplier.price.view', 'DENY']] });
  await h.addUser('AccGrant', 'ACCOUNTANT', { overrides: [['supplier.price.manage', 'GRANT']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('1. rights (contract 6)', () => {
  it('Owner and Manager write; Accountant only sees; Cashier and Store Keeper nothing; .manage never for an Accountant', async () => {
    const s = await supplier();
    const p = await newPack();
    const q = `supplier_id=${s}&pack_variant_id=${p.pack_variant_id}`;
    for (const who of ['Accountant', 'Cashier', 'Keeper', 'AccGrant', 'NoPrice']) {
      expect({ who, ...(({ status, error }) => ({ status, error }))(await tried(who, 'POST', PRICES, price(s, p, '10', today, 0))) })
        .toEqual({ who, status: 403, error: 'FORBIDDEN' });
    }
    for (const who of ['Cashier', 'Keeper', 'NoPrice']) {
      for (const url of [PRICES, `${PRICES}/export.csv`, `${PRICES}/history?${q}`, `${PRICES}/in-force?${q}`]) {
        expect({ who, url, status: (await tried(who, 'GET', url)).status }).toEqual({ who, url, status: 403 });
      }
    }
    expect(await count('supplier_price')).toBe(0);
    const saved = await post('Manager', PRICES, price(s, p, '10', today, 0));
    expect(saved.versions[0].created).toMatchObject({ name: 'Manager Person', role: 'MANAGER' });
    for (const who of ['Accountant', 'AccGrant']) {
      expect((await get(who, `${PRICES}/history?${q}`)).current_version).toBe(1);
      expect((await inForce(s, [p.pack_variant_id], undefined, who)).rates).toHaveLength(1);
    }
  });
});

describe('2. versions (D-1 – D-4)', () => {
  it('set, change from a new date, correct the same date, stop; old versions stay; one audit row each', async () => {
    const s = await supplier();
    const p = await newPack();
    const [d10, d20] = [await day(10), await day(20)];
    const first = await post('Manager', PRICES, price(s, p, '100', today, 0, { note: 'Annual deal' }));
    expect(first).toMatchObject({
      supplier: { id: s, active: true }, item: { id: p.item_id, name: p.item_name }, pack: { id: p.pack_variant_id, brand: { id: p.brand_id }, conversion_factor: '1.000000' },
      current_version: 1, in_force_today: { rate: '100.000000', start_date: today },
    });
    expect(first.versions).toEqual([expect.objectContaining({
      version_no: 1, current_version: 1, kind: 'RATE', rate: '100.000000', start_date: today, end_date: null, state: 'IN_FORCE', upcoming: null,
      last_bill: null, difference: null, note: 'Annual deal', created: expect.objectContaining({ name: 'Manager Person', role: 'MANAGER' }),
    })]);
    await post('Owner', PRICES, price(s, p, '120', d10, 1));
    await post('Manager', PRICES, price(s, p, '125.5', d10, 2));
    const stopped = await post('Owner', PRICES, price(s, p, null, d20, 3));
    expect(stopped.current_version).toBe(4);
    expect(stopped.in_force_today).toEqual({ rate: '100.000000', start_date: today });
    expect(stopped.versions.map((v: Json) => [v.version_no, v.kind, v.rate, v.start_date, v.end_date, v.state, v.created.role])).toEqual([
      [4, 'STOP', null, d20, null, 'UPCOMING', 'OWNER'],
      [3, 'RATE', '125.500000', d10, d20, 'UPCOMING', 'MANAGER'],
      [2, 'RATE', '120.000000', d10, null, 'REPLACED', 'OWNER'],
      [1, 'RATE', '100.000000', today, d10, 'IN_FORCE', 'MANAGER'],
    ]);
    const audit = (await h.admin.query(`SELECT action, before_data->>'version_no' AS before, after_data->>'version_no' AS after, actor_role
      FROM supplier_price_audit WHERE supplier_id = $1 ORDER BY occurred_at`, [s])).rows;
    expect(audit).toEqual([
      { action: 'PRICE_SET', before: null, after: '1', actor_role: 'MANAGER' }, { action: 'PRICE_CHANGE', before: '1', after: '2', actor_role: 'OWNER' },
      { action: 'PRICE_CHANGE', before: '2', after: '3', actor_role: 'MANAGER' }, { action: 'PRICE_STOP', before: '3', after: '4', actor_role: 'OWNER' },
    ]);
    // A stale screen.
    expect(await tried('Manager', 'POST', PRICES, price(s, p, '130', d10, 2))).toMatchObject({ status: 409, error: 'SUPPLIER_PRICE_CHANGED', body: { current_version: 4 } });
    expect(await count('supplier_price', 'supplier_id = $1', [s])).toBe(4);
  });

  it('refuses a past or too far date, a first stop, a stop with nothing in force, an inactive supplier or pack (a stop is still allowed)', async () => {
    const s = await supplier();
    const p = await newPack();
    const reason = async (body: Json) => { const r = await tried('Owner', 'POST', PRICES, body); return [r.status, r.error, r.body.reason]; };
    expect(await reason(price(s, p, '10', await day(-1), 0))).toEqual([400, 'INVALID_SUPPLIER_PRICE', 'DATE_IN_PAST']);
    expect(await reason(price(s, p, '10', await day(367), 0))).toEqual([400, 'INVALID_SUPPLIER_PRICE', 'DATE_TOO_FAR']);
    expect(await reason(price(s, p, null, today, 0))).toEqual([409, 'SUPPLIER_PRICE_NOT_IN_FORCE', undefined]);
    expect(await reason(price(s, p, '0', today, 0))).toEqual([400, 'VALIDATION_ERROR', undefined]);
    expect(await reason({ ...price(s, p, '10', today, 0), item_id: p.item_id })).toEqual([400, 'VALIDATION_ERROR', undefined]);
    expect(await reason(price(NOWHERE, p, '10', today, 0))).toEqual([404, 'SUPPLIER_NOT_FOUND', undefined]);
    expect(await reason({ ...price(s, p, '10', today, 0), pack_variant_id: NOWHERE })).toEqual([404, 'PACK_VARIANT_NOT_FOUND', undefined]);
    await post('Owner', PRICES, price(s, p, '10', await day(366), 0));
    expect(await reason(price(s, p, null, today, 1))).toEqual([409, 'SUPPLIER_PRICE_NOT_IN_FORCE', undefined]);
    await post('Owner', PRICES, price(s, p, '9', today, 1));
    await h.ok('Owner', 'PATCH', `/api/inventory/suppliers/${s}`, { active: false }, 200);
    expect(await reason(price(s, p, '8', await day(1), 2))).toEqual([409, 'SUPPLIER_INACTIVE', undefined]);
    await post('Owner', PRICES, price(s, p, null, await day(1), 2));
    const s2 = await supplier();
    await post('Owner', PRICES, price(s2, p, '7', today, 0));
    await h.ok('Owner', 'PATCH', `/api/inventory/pack-variants/${p.pack_variant_id}`, { active: false }, 200);
    expect(await reason(price(s2, p, '8', await day(1), 1))).toEqual([409, 'PACK_INACTIVE', undefined]);
    expect((await post('Manager', PRICES, price(s2, p, null, await day(1), 1))).current_version).toBe(2);
  });

  it('a retry with the same key is one record; another body under it 409; no key 400', async () => {
    const s = await supplier();
    const p = await newPack();
    const headers = key();
    const answers = await Promise.all([1, 2, 3].map(() => post('Manager', PRICES, price(s, p, '50', today, 0), 201, headers)));
    expect(answers.map(a => a.current_version)).toEqual([1, 1, 1]);
    expect(await post('Manager', PRICES, price(s, p, '50', today, 0), 201, headers)).toEqual(answers[0]);
    expect(await tried('Manager', 'POST', PRICES, price(s, p, '51', today, 0), headers)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    expect(await tried('Manager', 'POST', PRICES, price(s, p, '51', today, 1), {})).toMatchObject({ status: 400, error: 'INVALID_IDEMPOTENCY_KEY' });
    expect(await count('supplier_price', 'supplier_id = $1', [s])).toBe(1);
    expect(await count('supplier_price_audit', 'supplier_id = $1', [s])).toBe(1);
  });

  it('parallel writes of the same version: exactly one wins', async () => {
    const s = await supplier();
    const p = await newPack();
    const results = await Promise.all(['Owner', 'Manager', 'Owner', 'Manager', 'Owner'].map((who, i) =>
      tried(who, 'POST', PRICES, price(s, p, `${60 + i}`, today, 0))));
    expect(results.map(r => r.status < 300 ? 'ok' : r.error).sort()).toEqual(['SUPPLIER_PRICE_CHANGED', 'SUPPLIER_PRICE_CHANGED', 'SUPPLIER_PRICE_CHANGED', 'SUPPLIER_PRICE_CHANGED', 'ok']);
    expect(await count('supplier_price', 'supplier_id = $1', [s])).toBe(1);
  });
});

describe('3. the rate in force by day (D-1, one view)', () => {
  it('in-force follows start dates, the correction and the stop; unknown and bad ids', async () => {
    const s = await supplier();
    const [p, other] = [await newPack(), await newPack()];
    const [d10, d20] = [await day(10), await day(20)];
    await post('Owner', PRICES, price(s, p, '100', today, 0));
    await post('Owner', PRICES, price(s, p, '120', d10, 1));
    await post('Owner', PRICES, price(s, p, '125', d10, 2));
    await post('Owner', PRICES, price(s, p, null, d20, 3));
    const ids = [p.pack_variant_id, other.pack_variant_id, NOWHERE];
    expect(await inForce(s, ids)).toEqual({ date: today, rates: [{ pack_variant_id: p.pack_variant_id, rate: '100.000000', start_date: today }] });
    const rateOn = async (d: string) => (await inForce(s, ids, d)).rates.map((r: Json) => r.rate);
    expect(await rateOn(await day(-1))).toEqual([]);
    expect(await rateOn(await day(9))).toEqual(['100.000000']);
    expect(await rateOn(d10)).toEqual(['125.000000']);
    expect(await rateOn(await day(19))).toEqual(['125.000000']);
    expect(await rateOn(d20)).toEqual([]);
    expect(await rateOn(await day(400))).toEqual([]);
    for (const bad of [`supplier_id=${s}&pack_variant_id=x`, `supplier_id=${s}`, `supplier_id=${s}&pack_variant_id=${Array(101).fill(0).map(() => randomUUID()).join(',')}`,
      `supplier_id=${s}&pack_variant_id=${p.pack_variant_id}&date=2026-02-30`]) {
      expect((await tried('Owner', 'GET', `${PRICES}/in-force?${bad}`)).error).toBe('VALIDATION_ERROR');
    }
  });
});

describe('4. price list views and the last bill (D-5)', () => {
  it('TODAY, ALL, DIFFERENT; last bill within the row\'s own period; upcoming; stop hidden; filters; CSV equals the screen', async () => {
    const [s1, s2] = [await supplier('Alpha'), await supplier('Beta')];
    const p = await newPack('Aaa Oil');
    await post('Owner', PRICES, price(s1, p, '100', today, 0));
    let rows = await list(`item_id=${p.item_id}`);
    expect(rows).toEqual([expect.objectContaining({ supplier: expect.objectContaining({ id: s1 }), state: 'IN_FORCE', last_bill: null, difference: null, upcoming: null })]);
    await bought(s1, p, '90', await day(-1));
    expect((await list(`item_id=${p.item_id}`))[0]!.last_bill).toBeNull();
    await bought(s1, p, '135', today);
    await bought(s1, p, '140', today);
    await post('Owner', PRICES, price(s1, p, '110', await day(5), 1));
    await post('Owner', PRICES, price(s2, p, '80', today, 0));
    await bought(s2, p, '80', today);
    rows = await list(`item_id=${p.item_id}`);
    expect(rows.map(r => [r.supplier.id, r.version_no, r.rate, r.state, r.last_bill, r.difference, r.upcoming])).toEqual([
      [s1, 1, '100.000000', 'IN_FORCE', { rate: '140.000000', date: today }, '40.000000', { rate: '110.000000', start_date: await day(5) }],
      [s2, 1, '80.000000', 'IN_FORCE', { rate: '80.000000', date: today }, '0.000000', null],
    ]);
    expect((await list(`view=DIFFERENT&item_id=${p.item_id}`)).map(r => r.supplier.id)).toEqual([s1]);
    expect((await list(`supplier_id=${s2}`)).map(r => r.version_no)).toEqual([1]);
    const all = await list(`view=ALL&item_id=${p.item_id}`);
    expect(all.map(r => [r.supplier.id, r.version_no, r.state, r.last_bill?.rate ?? null, r.upcoming])).toEqual([
      [s1, 2, 'UPCOMING', null, null], [s1, 1, 'IN_FORCE', '140.000000', null], [s2, 1, 'IN_FORCE', '80.000000', null],
    ]);
    // Only an upcoming rate: shown in TODAY; a stop in force today: hidden in TODAY, shown in ALL.
    const [p2, p3] = [await newPack('Bbb Rice'), await newPack('Ccc Salt')];
    await post('Owner', PRICES, price(s1, p2, '70', await day(3), 0));
    await post('Owner', PRICES, price(s1, p3, '30', today, 0));
    await post('Owner', PRICES, price(s1, p3, null, today, 1));
    expect((await list(`supplier_id=${s1}`)).map(r => [r.item.id, r.state])).toEqual([[p.item_id, 'IN_FORCE'], [p2.item_id, 'UPCOMING']]);
    expect((await list(`view=ALL&item_id=${p3.item_id}`)).map(r => [r.version_no, r.kind, r.state])).toEqual([[2, 'STOP', 'IN_FORCE'], [1, 'RATE', 'REPLACED']]);
    // CSV = the screen.
    const csv = await h.call('Owner', 'GET', `${PRICES}/export.csv?view=ALL&supplier_id=${s1}`);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    const screen = await list(`view=ALL&supplier_id=${s1}`);
    const lines = csv.body.replace(/^\ufeff/, '').trimEnd().split('\r\n');
    expect(lines[0]).toBe('Item code,Item,Supplier,Brand,Pack,Pack size,Agreed rate,From,Last bill date,Last bill rate,Difference,State,Version,Note');
    expect(lines).toHaveLength(screen.length + 1);
    expect(lines[2]).toContain(`,140.000000,40.000000,In force,1,`);
    expect(lines[lines.length - 2]).toContain(',Stopped,');
    expect((await tried('Cashier', 'GET', `${PRICES}/export.csv`)).status).toBe(403);
  });

  it('OLD rows keep the last bill of their own period (versions written in the past by the schema owner)', async () => {
    const s = await supplier();
    const p = await newPack();
    const [m10, m3, m5, m1] = [await day(-10), await day(-3), await day(-5), await day(-1)];
    const client = await h.admin.connect();
    try {
      await client.query("SET session_replication_role = 'replica'");
      for (const [v, rate, start] of [[1, '50', m10], [2, '60', m3]] as const) {
        await client.query(`INSERT INTO supplier_price (id, branch_id, supplier_id, item_id, pack_variant_id, version_no, rate, start_date, created_by, created_role,
          request_key, request_hash) VALUES (gen_random_uuid(), 'branch-main', $1, $2, $3, $4, $5, $6, $7, 'OWNER', $8, repeat('a', 64))`,
        [s, p.item_id, p.pack_variant_id, v, rate, start, h.users.Owner!.id, `old-${v}-${s}`]);
      }
    } finally {
      await client.query("SET session_replication_role = 'origin'");
      client.release();
    }
    await bought(s, p, '55', m5);
    await bought(s, p, '65', m1);
    expect((await list(`view=ALL&supplier_id=${s}`)).map(r => [r.version_no, r.state, r.end_date, r.last_bill, r.difference])).toEqual([
      [2, 'IN_FORCE', null, { rate: '65.000000', date: m1 }, '5.000000'],
      [1, 'OLD', m3, { rate: '55.000000', date: m5 }, '5.000000'],
    ]);
    expect((await inForce(s, [p.pack_variant_id], await day(-4))).rates[0].rate).toBe('50.000000');
  });
});

describe('5. rate comparison (D-7, D-8)', () => {
  it('dates filter the breakdown only; agreed rate and extra suppliers only with the code; cheapest first; CSV', async () => {
    const [a, b, c] = [await supplier('Zed'), await supplier('Yak'), await supplier('Xen')];
    const p = await newPack();
    await bought(a, p, '30', await day(-20));
    await bought(a, p, '20', await day(-2));
    await bought(b, p, '25', await day(-1));
    await post('Owner', PRICES, price(c, p, '22', today, 0));
    await post('Owner', PRICES, price(a, p, '21', await day(3), 0));
    const q = `item_id=${p.item_id}&brand_id=${p.brand_id}&pack_variant_id=${p.pack_variant_id}`;
    const owner = await get('Owner', `${COMPARE}?${q}`);
    expect(owner).toMatchObject({ records_considered: 3, current_rate: '25.000000' });
    expect(owner.supplier_breakdown).toEqual([
      { supplier_id: a, supplier_name: expect.stringContaining('Zed'), purchase_count: 2, latest_rate: '20.000000', average_rate: '25.000000',
        min_rate: '20.000000', max_rate: '30.000000', last_purchase_date: await day(-2), agreed_rate: null },
      { supplier_id: b, supplier_name: expect.stringContaining('Yak'), purchase_count: 1, latest_rate: '25.000000', average_rate: '25.000000',
        min_rate: '25.000000', max_rate: '25.000000', last_purchase_date: await day(-1), agreed_rate: null },
      { supplier_id: c, supplier_name: expect.stringContaining('Xen'), purchase_count: 0, latest_rate: null, average_rate: null,
        min_rate: null, max_rate: null, last_purchase_date: null, agreed_rate: '22.000000' },
    ]);
    const ranged = await get('Accountant', `${COMPARE}?${q}&date_from=${await day(-19)}&date_to=${await day(-2)}`);
    expect(ranged).toMatchObject({ records_considered: 3, current_rate: '25.000000' });
    expect(ranged.supplier_breakdown.map((e: Json) => [e.supplier_id, e.purchase_count, e.max_rate, e.agreed_rate])).toEqual([[a, 1, '20.000000', null], [c, 0, null, '22.000000']]);
    const plain = await get('NoPrice', `${COMPARE}?${q}`);
    expect(plain.supplier_breakdown.map((e: Json) => e.supplier_id)).toEqual([a, b]);
    expect(keysOf(plain)).not.toContain('agreed_rate');
    expect(await tried('Owner', 'GET', `${COMPARE}?${q}&date_from=${today}&date_to=${await day(-1)}`)).toMatchObject({ status: 400, error: 'INVALID_DATE_RANGE' });
    const csv = async (who: string) => (await h.ok(who, 'GET', `${COMPARE}/export.csv?${q}`)).body.replace(/^\ufeff/, '').trimEnd().split('\r\n');
    const ownerCsv = await csv('Owner');
    expect(ownerCsv[0]).toBe('Supplier,Agreed rate,Last rate,Lowest rate,Highest rate,Average rate,Purchases,Last purchase');
    expect(ownerCsv[3]).toMatch(/^Xen [0-9a-f]{8},22\.000000,,,,,0,$/);
    const plainCsv = await csv('NoPrice');
    expect(plainCsv[0]).toBe('Supplier,Last rate,Lowest rate,Highest rate,Average rate,Purchases,Last purchase');
    expect(plainCsv).toHaveLength(3);
    expect((await tried('Cashier', 'GET', `${COMPARE}/export.csv?${q}`)).status).toBe(403);
  });
});

describe('6. other branch', () => {
  it('a pack of another branch is 404 / absent everywhere; its rates never show here', async () => {
    const s = await supplier();
    const p = await newPack();
    await post('Owner', PRICES, price(s, p, '100', today, 0));
    const q = `supplier_id=${s}&pack_variant_id=${p.pack_variant_id}`;
    expect(await tried('Other', 'GET', `${PRICES}/history?${q}`)).toMatchObject({ status: 404, error: 'PACK_VARIANT_NOT_FOUND' });
    expect(await tried('Other', 'POST', PRICES, price(s, p, '1', today, 1))).toMatchObject({ status: 404, error: 'PACK_VARIANT_NOT_FOUND' });
    expect((await inForce(s, [p.pack_variant_id], undefined, 'Other')).rates).toEqual([]);
    expect((await list(`view=ALL&supplier_id=${s}`, 'Other'))).toEqual([]);
    expect(await tried('Other', 'GET', `${COMPARE}?item_id=${p.item_id}&brand_id=${p.brand_id}&pack_variant_id=${p.pack_variant_id}`))
      .toMatchObject({ status: 404, error: 'ITEM_NOT_FOUND' });
    const theirs = await newPack('Theirs', 'Other');
    await post('Other', PRICES, price(s, theirs, '5', today, 0));
    expect(await tried('Owner', 'GET', `${PRICES}/history?supplier_id=${s}&pack_variant_id=${theirs.pack_variant_id}`)).toMatchObject({ status: 404 });
    expect((await inForce(s, [theirs.pack_variant_id])).rates).toEqual([]);
    expect((await list(`view=ALL&supplier_id=${s}`)).map(r => r.pack.id)).toEqual([p.pack_variant_id]);
    expect(await count('supplier_price', 'supplier_id = $1', [s])).toBe(2);
  });
});
