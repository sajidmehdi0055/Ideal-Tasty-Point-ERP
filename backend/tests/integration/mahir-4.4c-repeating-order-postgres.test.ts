import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir parity slice 4.4 Part C (docs/engineering/mahir-4.4c-repeating-order-contract.md 7), on real PostgreSQL through
 * the real login and HTTP as the runtime role: rights, versions (create, change, stop), stale version, one running order
 * per supplier, retry, the day's draft made once by parallel reads, not due / stopped / inactive cases, no back-fill, the
 * draft rate (agreed vs typed, no agreed rate without supplier.price.view), confirm through the PO create path (one PO for
 * a double confirm), skip, stop → LAPSED and the other branch.
 */
const h = createHarness('mahir44c');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const TIN = 'a0000000-0000-4000-8000-000000000009';
const BASE = '/api/inventory/repeating-orders';
const POS = '/api/inventory/purchase-orders';
const NOWHERE = '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10';
let today = '';
let dow = 0;
let otherDay = 0;
let keyNo = 0;
const key = () => ({ 'idempotency-key': `k44c-${keyNo += 1}` });

const post = async (who: string, url: string, body: unknown, status = 201, headers: Record<string, string> = key()) =>
  (await h.ok(who, 'POST', url, body, status, headers)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const tried = async (who: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown, headers: Record<string, string> = key()) => {
  const response = await h.call(who, method, url, body, method === 'GET' ? {} : headers);
  const json = response.json() as Json;
  return { status: response.statusCode, error: json.error as string | undefined, body: json };
};
const count = (table: string, where = 'true', params: unknown[] = []) => h.count(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, params);
const keysOf = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(keysOf)
  : value !== null && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]) : [];
const supplier = async (name = 'Supplier', who = 'Owner'): Promise<string> =>
  (await post(who, '/api/inventory/suppliers', { name: uniq(name), contact: '0300-7654321', type: 'CREDIT' })).id;
interface Pack { item_id: string; brand_id: string; pack_variant_id: string }
async function newPack(name = 'Rice', who = 'Owner'): Promise<Pack> {
  const item = await post(who, '/api/inventory/items', { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand' });
  const brand = await post(who, '/api/inventory/brands', { name: uniq('Brand') });
  const pack = await post(who, '/api/inventory/pack-variants', { item_id: item.id, brand_id: brand.id, pack_uom_id: TIN, conversion_factor: '1' });
  return { item_id: item.id, brand_id: brand.id, pack_variant_id: pack.id };
}
const line = (pack: Pack, quantity: string, rate?: string) => ({ pack_variant_id: pack.pack_variant_id, quantity, ...(rate ? { rate } : {}) });
const create = (who: string, supplierId: string, days: number[], lines: Json[], headers = key()) =>
  post(who, BASE, { supplier_id: supplierId, days, lines }, 201, headers);
const poBody = (supplierId: string, draft: Json, extra: Json = {}) => ({
  supplier_id: supplierId, order_date: today, repeat_draft_id: draft.id,
  lines: draft.lines.filter((l: Json) => l.skip_reason === null).map((l: Json) => ({
    item_id: l.item.id, brand_id: l.pack.brand.id, pack_variant_id: l.pack.id, ordered_quantity: l.quantity, ...(l.rate ? { rate: l.rate } : {}),
  })),
  ...extra,
});
/** An order written straight in the database (no read through the API yet, so no draft made). */
async function rawOrder(supplierId: string, pack: Pack, days: number[]): Promise<string> {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    const order = (await client.query(`INSERT INTO repeat_order (id, branch_id, supplier_id, created_by) VALUES (gen_random_uuid(), 'branch-main', $1, $2) RETURNING id`,
      [supplierId, h.users.Owner!.id])).rows[0].id as string;
    const version = (await client.query(`INSERT INTO repeat_order_version (id, repeat_order_id, branch_id, version_no, days_mask, created_by, request_key, request_hash)
      VALUES (gen_random_uuid(), $1, 'branch-main', 1, $2, $3, $4, repeat('a', 64)) RETURNING id`,
    [order, days.reduce((m, d) => m | (1 << (d - 1)), 0), h.users.Owner!.id, `raw-${order}`])).rows[0].id as string;
    await client.query(`INSERT INTO repeat_order_line (id, version_id, branch_id, line_no, pack_variant_id, quantity) VALUES (gen_random_uuid(), $1, 'branch-main', 1, $2, 3)`,
      [version, pack.pack_variant_id]);
    await client.query('COMMIT');
    return order;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
const draftsOf = (orderId: string) => count('repeat_order_draft', 'repeat_order_id = $1', [orderId]);

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Accountant', 'ACCOUNTANT');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('NoPrice', 'MANAGER', { overrides: [['supplier.price.view', 'DENY']] });
  await h.addUser('ViewOnly', 'MANAGER', { overrides: [['po.manage', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  const row = (await h.admin.query(`SELECT to_char(d, 'YYYY-MM-DD') AS d, extract(isodow FROM d)::int AS dow
    FROM (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS d) t`)).rows[0];
  [today, dow] = [row.d, row.dow];
  otherDay = dow === 7 ? 1 : dow + 1;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('1. rights (contract 6)', () => {
  it('Owner and Manager manage; po.view without po.manage only reads; Accountant, Cashier and Store Keeper nothing', async () => {
    const s = await supplier();
    const p = await newPack();
    const body = { supplier_id: s, days: [otherDay], lines: [line(p, '2')] };
    for (const who of ['Accountant', 'Cashier', 'Keeper', 'ViewOnly']) {
      expect({ who, ...(({ status, error }) => ({ status, error }))(await tried(who, 'POST', BASE, body)) }).toEqual({ who, status: 403, error: 'FORBIDDEN' });
    }
    const order = await create('Manager', s, [otherDay], [line(p, '2')]);
    expect(order.created).toMatchObject({ name: 'Manager Person', role: 'MANAGER' });
    for (const who of ['Accountant', 'Cashier', 'Keeper']) {
      for (const url of [BASE, `${BASE}/open-count`, `${BASE}/${order.id}`, `${BASE}/drafts/${NOWHERE}`]) {
        expect({ who, url, status: (await tried(who, 'GET', url)).status }).toEqual({ who, url, status: 403 });
      }
      expect((await tried(who, 'PUT', `${BASE}/${order.id}`, { expected_version: 1, days: [1], lines: [line(p, '1')] })).status).toBe(403);
      expect((await tried(who, 'POST', `${BASE}/${order.id}/stop`, { expected_version: 1 })).status).toBe(403);
      expect((await tried(who, 'POST', `${BASE}/drafts/${NOWHERE}/skip`, {})).status).toBe(403);
    }
    expect((await get('ViewOnly', `${BASE}/${order.id}`)).id).toBe(order.id);
    expect((await tried('ViewOnly', 'POST', `${BASE}/${order.id}/stop`, { expected_version: 1 })).status).toBe(403);
    expect((await post('Owner', `${BASE}/${order.id}/stop`, { expected_version: 1 }, 200)).stopped).toBe(true);
  });
});

describe('2. versions (D-6, D-7)', () => {
  it('create, change, stop; old versions stay; one audit row each; stale version; one running order per supplier', async () => {
    const s = await supplier();
    const [p1, p2] = [await newPack('Oil'), await newPack('Salt')];
    const first = await create('Owner', s, [otherDay], [line(p1, '5', '100'), line(p2, '1.5')]);
    expect(first).toMatchObject({
      supplier: { id: s, active: true }, version_no: 1, stopped: false, stop_reason: null, days: [otherDay], estimate: '500.000000',
      today: { state: 'NOT_DUE', block_reason: null, draft_id: null },
    });
    expect(first.lines).toEqual([
      expect.objectContaining({ line_no: 1, item: expect.objectContaining({ id: p1.item_id }), pack: expect.objectContaining({ id: p1.pack_variant_id, brand: expect.objectContaining({ id: p1.brand_id }) }), quantity: '5.000000', rate: '100.000000' }),
      expect.objectContaining({ line_no: 2, quantity: '1.500000', rate: null }),
    ]);
    expect(await tried('Manager', 'POST', BASE, { supplier_id: s, days: [1], lines: [line(p1, '1')] })).toMatchObject({ status: 409, error: 'REPEAT_ORDER_EXISTS', body: { repeat_order_id: first.id } });
    const changed = await h.ok('Manager', 'PUT', `${BASE}/${first.id}`, { expected_version: 1, days: [1, 3, 5], lines: [line(p2, '4', '20.5')] }, 200, key());
    expect(changed.json()).toMatchObject({ version_no: 2, days: [1, 3, 5], estimate: '82.000000', changed: { role: 'MANAGER' }, created: { role: 'OWNER' } });
    expect(await tried('Owner', 'PUT', `${BASE}/${first.id}`, { expected_version: 1, days: [2], lines: [line(p1, '1')] }))
      .toMatchObject({ status: 409, error: 'REPEAT_ORDER_CHANGED', body: { current_version: 2 } });
    const stopped = await post('Owner', `${BASE}/${first.id}/stop`, { expected_version: 2, reason: 'Supplier closed' }, 200);
    expect(stopped).toMatchObject({ version_no: 3, stopped: true, stop_reason: 'Supplier closed', days: [], lines: [] });
    expect(await tried('Owner', 'POST', `${BASE}/${first.id}/stop`, { expected_version: 3 })).toMatchObject({ status: 409, error: 'REPEAT_ORDER_STOPPED' });
    expect(await tried('Owner', 'PUT', `${BASE}/${first.id}`, { expected_version: 3, days: [2], lines: [line(p1, '1')] })).toMatchObject({ status: 409, error: 'REPEAT_ORDER_STOPPED' });
    const detail = await get('Manager', `${BASE}/${first.id}`);
    expect(detail.versions.map((v: Json) => [v.version_no, v.stopped, v.days, v.reason, v.lines.length, v.created.role])).toEqual([
      [3, true, [], 'Supplier closed', 0, 'OWNER'], [2, false, [1, 3, 5], null, 1, 'MANAGER'], [1, false, [otherDay], null, 2, 'OWNER'],
    ]);
    const audit = (await h.admin.query(`SELECT action, before_data->>'version_no' AS before, after_data->>'version_no' AS after, jsonb_array_length(after_data->'lines') AS lines
      FROM repeat_order_audit WHERE repeat_order_id = $1 ORDER BY occurred_at`, [first.id])).rows;
    expect(audit).toEqual([
      { action: 'REPEAT_CREATE', before: null, after: '1', lines: 2 }, { action: 'REPEAT_CHANGE', before: '1', after: '2', lines: 1 },
      { action: 'REPEAT_STOP', before: '2', after: '3', lines: 0 },
    ]);
    // Stop is final: a new order for the same supplier is allowed.
    expect((await create('Owner', s, [otherDay], [line(p1, '1')])).id).not.toBe(first.id);
    // Lists by status.
    expect((await get('Owner', `${BASE}?status=STOPPED`)).orders.map((o: Json) => o.id)).toContain(first.id);
    expect((await get('Owner', BASE)).orders.map((o: Json) => o.id)).not.toContain(first.id);
  });

  it('refuses bad bodies, unknown or inactive supplier and packs, other branch packs', async () => {
    const s = await supplier();
    const p = await newPack();
    const theirs = await newPack('Theirs', 'Other');
    const reason = async (body: Json) => { const r = await tried('Owner', 'POST', BASE, body); return [r.status, r.error, r.body.line_no]; };
    const ok = { supplier_id: s, days: [1], lines: [line(p, '1')] };
    for (const bad of [{ ...ok, days: [] }, { ...ok, days: [3, 1] }, { ...ok, days: [1, 1] }, { ...ok, days: [8] }, { ...ok, lines: [] },
      { ...ok, lines: [line(p, '1'), line(p, '2')] }, { ...ok, lines: [line(p, '0')] }, { ...ok, lines: [line(p, '1', '0')] }, { ...ok, extra: 1 }]) {
      expect(await reason(bad)).toEqual([400, 'VALIDATION_ERROR', undefined]);
    }
    expect(await reason({ ...ok, supplier_id: NOWHERE })).toEqual([404, 'SUPPLIER_NOT_FOUND', undefined]);
    expect(await reason({ ...ok, lines: [line(p, '1'), line(theirs, '1')] })).toEqual([404, 'PACK_VARIANT_NOT_FOUND', 2]);
    const off = await newPack('Off');
    await h.ok('Owner', 'PATCH', `/api/inventory/pack-variants/${off.pack_variant_id}`, { active: false }, 200);
    expect(await reason({ ...ok, lines: [line(p, '1'), line(off, '1')] })).toEqual([409, 'PACK_INACTIVE', 2]);
    expect(await tried('Owner', 'POST', BASE, ok, {})).toMatchObject({ status: 400, error: 'INVALID_IDEMPOTENCY_KEY' });
    const s2 = await supplier();
    await h.ok('Owner', 'PATCH', `/api/inventory/suppliers/${s2}`, { active: false }, 200);
    expect(await reason({ ...ok, supplier_id: s2 })).toEqual([409, 'SUPPLIER_INACTIVE', undefined]);
    expect(await count('repeat_order', 'supplier_id = ANY($1::uuid[])', [[s, s2]])).toBe(0);
  });

  it('a retry with the same key is one record; another body under it 409; parallel creates for one supplier: one wins', async () => {
    const s = await supplier();
    const p = await newPack();
    const headers = key();
    const answers = await Promise.all([1, 2, 3].map(() => create('Manager', s, [otherDay], [line(p, '2')], headers)));
    expect(new Set(answers.map(a => a.id)).size).toBe(1);
    expect(await tried('Manager', 'POST', BASE, { supplier_id: s, days: [otherDay], lines: [line(p, '3')] }, headers)).toMatchObject({ status: 409, error: 'IDEMPOTENCY_CONFLICT' });
    expect(await count('repeat_order', 'supplier_id = $1', [s])).toBe(1);
    expect(await count('repeat_order_audit', 'repeat_order_id = $1', [answers[0]!.id])).toBe(1);
    const stopKey = key();
    const stops = await Promise.all([1, 2].map(() => post('Owner', `${BASE}/${answers[0]!.id}/stop`, { expected_version: 1 }, 200, stopKey)));
    expect(stops.map(o => o.version_no)).toEqual([2, 2]);
    const s2 = await supplier();
    const results = await Promise.all(['Owner', 'Manager', 'Owner', 'Manager'].map(who => tried(who, 'POST', BASE, { supplier_id: s2, days: [1], lines: [line(p, '1')] })));
    expect(results.map(r => r.status < 300 ? 'ok' : r.error).sort()).toEqual(['REPEAT_ORDER_EXISTS', 'REPEAT_ORDER_EXISTS', 'REPEAT_ORDER_EXISTS', 'ok']);
    const parallel = await Promise.all(['Owner', 'Manager', 'Owner'].map(who => tried(who, 'PUT', `${BASE}/${results.find(r => r.status === 201)!.body.id}`,
      { expected_version: 1, days: [2], lines: [line(p, '9')] })));
    expect(parallel.map(r => r.status < 300 ? 'ok' : r.error).sort()).toEqual(['REPEAT_ORDER_CHANGED', 'REPEAT_ORDER_CHANGED', 'ok']);
  });
});

describe('3. the day\'s draft (D-1, D-2, D-3, D-5)', () => {
  it('parallel first reads make exactly one draft; not due / stopped make none; the count banner', async () => {
    const s = await supplier('Due');
    const p = await newPack();
    const order = await rawOrder(s, p, [dow]);
    const notDue = await rawOrder(await supplier('Later'), p, [otherDay]);
    expect(await draftsOf(order)).toBe(0);
    const urls = [BASE, `${BASE}/open-count`, `${BASE}/${order}`, BASE, `${BASE}/open-count`, `${BASE}/${order}`, BASE, `${BASE}/${notDue}`];
    const reads = await Promise.all(urls.map((url, i) => get(i % 2 === 0 ? 'Owner' : 'Manager', url)));
    expect(await draftsOf(order)).toBe(1);
    expect(await draftsOf(notDue)).toBe(0);
    const made = (await h.admin.query('SELECT id, version_id, to_char(business_date, \'YYYY-MM-DD\') AS d FROM repeat_order_draft WHERE repeat_order_id = $1', [order])).rows[0];
    expect(made.d).toBe(today);
    expect(reads[2].today).toEqual({ state: 'OPEN', block_reason: null, draft_id: made.id });
    expect(reads[7].today).toEqual({ state: 'NOT_DUE', block_reason: null, draft_id: null });
    expect(reads[1]).toEqual({ today, open: expect.any(Number) });
    const board = await get('Manager', BASE);
    expect(board.today).toBe(today);
    const draft = board.drafts.find((d: Json) => d.id === made.id);
    expect(draft).toMatchObject({ repeat_order_id: order, supplier: { id: s }, business_date: today, state: 'OPEN', item_count: 1, estimate: null, decision: null });
    expect(draft.lines).toBeUndefined();
    expect(board.drafts[0].state).toBe('OPEN');
    const open = (await get('Owner', `${BASE}/open-count`)).open;
    await post('Owner', `${BASE}/${order}/stop`, { expected_version: 1 }, 200);
    expect((await get('Owner', `${BASE}/open-count`)).open).toBe(open - 1);
    expect((await get('Owner', `${BASE}/drafts/${made.id}`)).state).toBe('LAPSED');
    expect((await get('Owner', `${BASE}/${order}`)).today).toEqual({ state: 'LAPSED', block_reason: null, draft_id: made.id });
    expect(await draftsOf(order)).toBe(1);
  });

  it('inactive supplier / no active line: no draft, reason shown; an inactive line is greyed and not counted', async () => {
    const [s1, s2, s3] = [await supplier(), await supplier(), await supplier()];
    const [p1, p2] = [await newPack(), await newPack()];
    const o1 = await rawOrder(s1, p1, [dow]);
    const o2 = await rawOrder(s2, p2, [dow]);
    await h.ok('Owner', 'PATCH', `/api/inventory/suppliers/${s1}`, { active: false }, 200);
    await h.ok('Owner', 'PATCH', `/api/inventory/pack-variants/${p2.pack_variant_id}`, { active: false }, 200);
    const orders = (await get('Owner', `${BASE}?status=ALL`)).orders as Json[];
    expect(orders.find(o => o.id === o1)).toMatchObject({ supplier: { active: false }, today: { state: 'BLOCKED', block_reason: 'SUPPLIER_INACTIVE', draft_id: null } });
    expect(orders.find(o => o.id === o2)!.today).toEqual({ state: 'BLOCKED', block_reason: 'NO_ACTIVE_LINE', draft_id: null });
    expect(await draftsOf(o1) + await draftsOf(o2)).toBe(0);
    // Change refused for an inactive supplier; stop allowed.
    expect(await tried('Owner', 'PUT', `${BASE}/${o1}`, { expected_version: 1, days: [dow], lines: [line(p1, '1')] })).toMatchObject({ status: 409, error: 'SUPPLIER_INACTIVE' });
    expect((await post('Owner', `${BASE}/${o1}/stop`, { expected_version: 1 }, 200)).stopped).toBe(true);
    // One of two lines inactive after the draft was made: greyed with its reason, not counted.
    const p3 = await newPack();
    const o3 = await create('Owner', s3, [dow], [line(p1, '2', '10'), line(p3, '1', '7')]);
    expect(o3.today.state).toBe('OPEN');
    await h.ok('Owner', 'PATCH', `/api/inventory/pack-variants/${p3.pack_variant_id}`, { active: false }, 200);
    const d = await get('Owner', `${BASE}/drafts/${o3.today.draft_id}`);
    expect(d).toMatchObject({ item_count: 1, estimate: '20.000000' });
    expect(d.lines.map((l: Json) => [l.line_no, l.skip_reason])).toEqual([[1, null], [2, 'PACK_INACTIVE']]);
  });

  it('no back-fill: an earlier day\'s undecided draft lapses and no draft is made for missed days', async () => {
    const s = await supplier();
    const p = await newPack();
    const order = await rawOrder(s, p, [1, 2, 3, 4, 5, 6, 7]);
    const client = await h.admin.connect();
    let old = '';
    try {
      await client.query("SET session_replication_role = 'replica'");
      old = (await client.query(`INSERT INTO repeat_order_draft (id, branch_id, repeat_order_id, version_id, business_date, created_at)
        SELECT gen_random_uuid(), 'branch-main', $1, v.id, $2::date - 3, now() - interval '3 days' FROM repeat_order_version v WHERE v.repeat_order_id = $1
        RETURNING id`, [order, today])).rows[0].id;
    } finally {
      await client.query("SET session_replication_role = 'origin'");
      client.release();
    }
    await get('Owner', BASE);
    expect((await h.admin.query(`SELECT to_char(business_date, 'YYYY-MM-DD') AS d FROM repeat_order_draft WHERE repeat_order_id = $1 ORDER BY business_date`, [order]))
      .rows.map(r => r.d)).toEqual([(await h.admin.query(`SELECT to_char($1::date - 3, 'YYYY-MM-DD') AS d`, [today])).rows[0].d, today]);
    expect((await get('Owner', `${BASE}/drafts/${old}`)).state).toBe('LAPSED');
    expect(await tried('Owner', 'POST', `${BASE}/drafts/${old}/skip`, {})).toMatchObject({ status: 409, error: 'REPEAT_DRAFT_NOT_OPEN' });
    const lapsed = await get('Owner', `${BASE}/drafts/${old}`);
    expect(await tried('Owner', 'POST', POS, poBody(s, lapsed))).toMatchObject({ status: 409, error: 'REPEAT_DRAFT_NOT_OPEN' });
    expect(await count('purchase_order', 'supplier_id = $1', [s])).toBe(0);
  });
});

describe('4. draft rates (D-4)', () => {
  it('agreed rate wins on its day, else typed, else none; without supplier.price.view no agreed rate is sent', async () => {
    const s = await supplier();
    const [p1, p2, p3] = [await newPack('Agreed'), await newPack('Typed'), await newPack('None')];
    await post('Owner', '/api/inventory/supplier-prices', { supplier_id: s, pack_variant_id: p1.pack_variant_id, rate: '90', start_date: today, expected_version: 0 });
    await post('Owner', '/api/inventory/supplier-prices', { supplier_id: s, pack_variant_id: p3.pack_variant_id, rate: '33', start_date: today, expected_version: 0 });
    const order = await create('Owner', s, [dow], [line(p1, '2', '100'), line(p2, '3', '10'), line(p3, '1')]);
    const id = order.today.draft_id as string;
    const owner = await get('Owner', `${BASE}/drafts/${id}`);
    expect(owner.lines.map((l: Json) => [l.rate, l.rate_source])).toEqual([['90.000000', 'AGREED'], ['10.000000', 'TYPED'], ['33.000000', 'AGREED']]);
    expect(owner.estimate).toBe('243.000000');
    const plain = await get('NoPrice', `${BASE}/drafts/${id}`);
    expect(plain.lines.map((l: Json) => [l.rate, l.rate_source])).toEqual([['100.000000', 'TYPED'], ['10.000000', 'TYPED'], [null, 'NONE']]);
    expect(plain.estimate).toBe('230.000000');
    expect(JSON.stringify(plain)).not.toMatch(/"90\.000000"|"33\.000000"/);
    expect(keysOf(plain)).not.toContain('agreed_rate');
    const board = await get('NoPrice', BASE);
    expect(board.drafts.find((d: Json) => d.id === id).estimate).toBe('230.000000');
    expect(JSON.stringify(board)).not.toMatch(/"33\.000000"/);
  });
});

describe('5. confirm and skip (D-3, D-8)', () => {
  it('confirm makes a normal PO with edited quantities and the decision; a double confirm makes one PO', async () => {
    const s = await supplier();
    const [p1, p2] = [await newPack(), await newPack()];
    const order = await create('Owner', s, [dow], [line(p1, '2', '50'), line(p2, '4')]);
    const draft = await get('Manager', `${BASE}/drafts/${order.today.draft_id}`);
    const body = poBody(s, draft);
    body.lines[0].ordered_quantity = '7';
    const results = await Promise.all(['Owner', 'Manager', 'Owner'].map(who => tried(who, 'POST', POS, body)));
    const won = results.filter(r => r.status === 201);
    expect(won).toHaveLength(1);
    const po = won[0]!.body;
    expect(po).toMatchObject({ supplier_id: s, status: 'ISSUED', order_date: today });
    expect(po.lines.map((l: Json) => [l.pack_variant_id, l.ordered_quantity, l.rate])).toEqual([[p1.pack_variant_id, '7.000000', '50.000000'], [p2.pack_variant_id, '4.000000', null]]);
    for (const r of results.filter(x => x.status !== 201)) expect(r).toMatchObject({ status: 409, error: 'REPEAT_DRAFT_DECIDED', body: { purchase_order_id: po.id } });
    expect(await count('purchase_order', 'supplier_id = $1', [s])).toBe(1);
    const decided = await get('Owner', `${BASE}/drafts/${draft.id}`);
    expect(decided).toMatchObject({ state: 'CONFIRMED', decision: { decision: 'CONFIRMED', reason: null, purchase_order: { id: po.id, po_number: po.po_number } } });
    expect(await tried('Owner', 'POST', `${BASE}/drafts/${draft.id}/skip`, {})).toMatchObject({ status: 409, error: 'REPEAT_DRAFT_DECIDED', body: { decision: 'CONFIRMED', purchase_order_id: po.id } });
    expect((await get('Owner', `${BASE}/${order.id}`)).today).toEqual({ state: 'CONFIRMED', block_reason: null, draft_id: draft.id });
    expect((await h.admin.query(`SELECT action FROM repeat_order_audit WHERE entity_id = $1`, [draft.id])).rows).toEqual([{ action: 'DRAFT_CONFIRM' }]);
  });

  it('refuses a wrong supplier, demand lines, an unknown or skipped draft, and saves no PO', async () => {
    const [s, wrong] = [await supplier(), await supplier()];
    const p = await newPack();
    const order = await create('Owner', s, [dow], [line(p, '1')]);
    const draft = await get('Owner', `${BASE}/drafts/${order.today.draft_id}`);
    expect(await tried('Owner', 'POST', POS, poBody(wrong, draft))).toMatchObject({ status: 400, error: 'REPEAT_DRAFT_SUPPLIER_MISMATCH' });
    const withDemand = poBody(s, draft);
    withDemand.lines[0].demand_line_ids = [NOWHERE];
    expect(await tried('Owner', 'POST', POS, withDemand)).toMatchObject({ status: 400, error: 'INVALID_PURCHASE_ORDER' });
    expect(await tried('Owner', 'POST', POS, { ...poBody(s, draft), repeat_draft_id: NOWHERE })).toMatchObject({ status: 404, error: 'REPEAT_DRAFT_NOT_FOUND' });
    // Skip once; the same user and reason again = the same answer; another reason or user = 409.
    const skipped = await post('Manager', `${BASE}/drafts/${draft.id}/skip`, { reason: 'Stock enough' }, 200);
    expect(skipped).toMatchObject({ state: 'SKIPPED', decision: { decision: 'SKIPPED', reason: 'Stock enough', purchase_order: null, by: { role: 'MANAGER' } } });
    expect(skipped.lines).toHaveLength(1);
    expect(await post('Manager', `${BASE}/drafts/${draft.id}/skip`, { reason: 'Stock enough' }, 200)).toEqual(skipped);
    expect(await tried('Manager', 'POST', `${BASE}/drafts/${draft.id}/skip`, { reason: 'Other' })).toMatchObject({ status: 409, error: 'REPEAT_DRAFT_DECIDED', body: { decision: 'SKIPPED', purchase_order_id: null } });
    expect(await tried('Owner', 'POST', `${BASE}/drafts/${draft.id}/skip`, { reason: 'Stock enough' })).toMatchObject({ status: 409, error: 'REPEAT_DRAFT_DECIDED' });
    expect(await tried('Owner', 'POST', POS, poBody(s, draft))).toMatchObject({ status: 409, error: 'REPEAT_DRAFT_DECIDED', body: { purchase_order_id: null } });
    expect(await count('purchase_order', 'supplier_id = ANY($1::uuid[])', [[s, wrong]])).toBe(0);
    expect(await count('repeat_order_audit', 'entity_id = $1', [draft.id])).toBe(1);
    expect(await tried('Owner', 'POST', `${BASE}/drafts/${NOWHERE}/skip`, {})).toMatchObject({ status: 404, error: 'REPEAT_DRAFT_NOT_FOUND' });
  });
});

describe('6. other branch', () => {
  it('orders and drafts of another branch are 404 / absent everywhere; the maker never touches another branch', async () => {
    const s = await supplier();
    const p = await newPack();
    const order = await create('Owner', s, [dow], [line(p, '1')]);
    const draftId = order.today.draft_id as string;
    const before = await count('repeat_order_draft', "branch_id = 'branch-other'");
    const theirs = await get('Other', BASE);
    expect(theirs.orders.map((o: Json) => o.id)).not.toContain(order.id);
    expect(theirs.drafts.map((d: Json) => d.id)).not.toContain(draftId);
    expect(await tried('Other', 'GET', `${BASE}/${order.id}`)).toMatchObject({ status: 404, error: 'REPEAT_ORDER_NOT_FOUND' });
    expect(await tried('Other', 'GET', `${BASE}/drafts/${draftId}`)).toMatchObject({ status: 404, error: 'REPEAT_DRAFT_NOT_FOUND' });
    expect(await tried('Other', 'POST', `${BASE}/drafts/${draftId}/skip`, {})).toMatchObject({ status: 404, error: 'REPEAT_DRAFT_NOT_FOUND' });
    expect(await tried('Other', 'PUT', `${BASE}/${order.id}`, { expected_version: 1, days: [1], lines: [line(p, '1')] })).toMatchObject({ status: 404, error: 'REPEAT_ORDER_NOT_FOUND' });
    expect(await tried('Other', 'POST', `${BASE}/${order.id}/stop`, { expected_version: 1 })).toMatchObject({ status: 404, error: 'REPEAT_ORDER_NOT_FOUND' });
    const theirPack = await newPack('Theirs', 'Other');
    const confirm = { supplier_id: s, order_date: today, repeat_draft_id: draftId,
      lines: [{ item_id: theirPack.item_id, brand_id: theirPack.brand_id, pack_variant_id: theirPack.pack_variant_id, ordered_quantity: '1' }] };
    expect(await tried('Other', 'POST', POS, confirm)).toMatchObject({ status: 404, error: 'REPEAT_DRAFT_NOT_FOUND' });
    expect((await get('Other', `${BASE}/open-count`)).open).toBe(0);
    expect(await count('repeat_order_draft', "branch_id = 'branch-other'")).toBe(before);
    expect((await get('Owner', `${BASE}/drafts/${draftId}`)).state).toBe('OPEN');
  });
});
