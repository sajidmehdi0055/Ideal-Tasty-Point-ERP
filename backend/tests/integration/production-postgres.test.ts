import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mapLinkRace } from '../../src/pos/persistence/setup-store.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * Mahir 5.4 production through the API on real PostgreSQL (docs/engineering/mahir-5.4-production-contract.md 7),
 * replacing the PRD-0 batch entry tests (rcp-1-prd-0-contract.md 13.2 items 13 – 15, 17, 23: same rules, new routes),
 * and the department stock locations (13.2 items 11, 12, 21).
 */
const h = createHarness('prd54');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let box = '';
let brand = '';

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  box = (await h.ok('Owner', 'POST', '/api/inventory/uoms', { name: uniq('BOX'), unit_type: 'PACKAGING' })).json().id;
  brand = f.brand.id;
  await h.addUser('Plain', 'MANAGER', { overrides: [['purchase.view', 'DENY'], ['stock.view', 'DENY']] });
}, 180_000);
afterAll(() => h.tearDown());

const P = '/api/inventory/productions';
const balance = async (itemId: string, locationId: string) => Number((await h.admin.query(
  'SELECT COALESCE(sum(quantity_delta), 0) AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [itemId, locationId])).rows[0].b);
const create = (who: string, body: Json, headers: Record<string, string> = key()) => h.call(who, 'POST', P, body, headers);
const edit = (who: string, id: string, body: Json) => h.call(who, 'PUT', `${P}/${id}`, body);
const finalize = (who: string, id: string, revision: number, headers: Record<string, string> = key()) =>
  h.call(who, 'POST', `${P}/${id}/finalize`, { revision }, headers);
const cancel = (who: string, id: string, revision: number) => h.call(who, 'POST', `${P}/${id}/cancel`, { revision });
const reverse = (who: string, id: string, reason = 'Wrong count entered', headers = key()) => h.call(who, 'POST', `${P}/${id}/reverse`, { reason }, headers);
const get = async (who: string, id: string) => (await h.ok(who, 'GET', `${P}/${id}`)).json() as Json;
const err = (response: { statusCode: number; json: () => Json }) => [response.statusCode, response.json().error];

/** A stock item of the branch; `rate`: its last purchase per kg (a BOX of 1 kg). */
async function item(name: string, type: 'RAW_MATERIAL' | 'WIP_SEMI_FINISHED' | 'FINISHED_SELLING_PRODUCT', rate: string | null = null, needs = false) {
  const made = (await h.ok('Owner', 'POST', '/api/inventory/items', { item_name: uniq(name), primary_item_type: type, base_uom: f.kg.name, brand: 'House',
    needs_kitchen_approval: needs })).json() as { id: string };
  if (rate !== null) {
    const pack = (await h.ok('Owner', 'POST', '/api/inventory/pack-variants', { item_id: made.id, brand_id: brand, pack_uom_id: box, conversion_factor: '1' })).json().id;
    const supplier = randomUUID();
    await h.admin.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, $2, 'CASH')`, [supplier, uniq('Supplier')]);
    await h.admin.query(`INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date)
      VALUES ($1, $2, $3, $4, $5, 1, $6, DATE '2026-12-01')`, [randomUUID(), supplier, made.id, brand, pack, rate]);
  }
  return made.id;
}
const manual = (outputs: Json[], lines: Json[], extra: Json = {}) => ({ mode: 'MANUAL', outputs, lines, ...extra });
/** Moves a production to yesterday (test-only: the schema owner bypasses the guard triggers in this disposable schema). */
async function makeYesterday(batchId: string) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query('UPDATE production_batch SET business_date = business_date - 1 WHERE id = $1', [batchId]);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}
/** A PRD-0-shaped row (mode null) as PRD-0's route wrote it: its movement and row, as the runtime role in one transaction. */
async function prd0Batch(itemId: string, quantity: string, by = 'Upper', locationId = f.upper.id): Promise<string> {
  const client = await h.runtime.connect();
  const id = randomUUID();
  try {
    await client.query('BEGIN');
    const movement = randomUUID();
    await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta) VALUES ($1, $2, $3, 'PRODUCTION_OUTPUT', $4)`,
      [movement, itemId, locationId, quantity]);
    await client.query(`INSERT INTO production_batch (id, branch_id, kind, location_id, item_id, quantity, stock_movement_id, request_key, request_hash, recorded_by)
      VALUES ($1, 'branch-main', 'BATCH', $2, $3, $4, $5, $6, $7, $8)`, [id, locationId, itemId, quantity, movement, `k-${randomUUID()}`, 'a'.repeat(64), h.users[by]!.id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return id;
}

describe('RECIPE production (contract 1.2 – 1.5, 3.4)', () => {
  it('plan 40 kg of a 20 kg recipe -> draft by the Kitchen login -> edit (revision 1) -> finalize: stock and costs; idempotent; stale', async () => {
    const rice = await item('Rice', 'RAW_MATERIAL', '100');
    const onion = await item('Onion', 'RAW_MATERIAL', '50');
    const base = await item('Biryani base', 'WIP_SEMI_FINISHED');
    const saved = await h.call('Owner', 'PUT', `/api/inventory/batch-recipes/${base}`, { base_version_id: null, output_quantity: '20', extra_cost: '500',
      lines: [{ item_id: rice, pack_variant_id: null, quantity: '8', waste_pct: '2' }, { item_id: onion, pack_variant_id: null, quantity: '3' }] }, key());
    expect(saved.statusCode).toBe(200);
    expect(err(await h.call('Upper', 'GET', `/api/inventory/production-plan?item_id=${rice}&make_quantity=40`))).toEqual([409, 'BATCH_ITEM_NOT_WIP']);
    expect(err(await h.call('Upper', 'GET', `/api/inventory/production-plan?item_id=${f.dough.id}&make_quantity=40`))).toEqual([409, 'PRODUCTION_NO_RECIPE']);
    const plan = (await h.ok('Upper', 'GET', `/api/inventory/production-plan?item_id=${base}&make_quantity=40`)).json();
    expect(plan).toMatchObject({ output_quantity: '20', scale: '2', lines: [
      { recipe_line_no: 1, item: { id: rice, is_wip: false }, planned_quantity_base: '16.32' }, { recipe_line_no: 2, item: { id: onion }, planned_quantity_base: '6' }] });
    expect(plan).not.toHaveProperty('extra_cost');
    expect(plan.lines[0]).not.toHaveProperty('rate');
    const owners = (await h.ok('Owner', 'GET', `/api/inventory/production-plan?item_id=${base}&make_quantity=40&location_id=${f.upper.id}`)).json();
    expect(owners).toMatchObject({ extra_cost: '1000.00', lines: [{ rate: '100', line_cost: '1632.00', stock_now: '0' }, { rate: '50', line_cost: '300.00' }] });
    const items = (await h.ok('Upper', 'GET', '/api/inventory/production-items?mode=RECIPE')).json() as Json[];
    expect(items.find(i => i.item_id === base)).toMatchObject({ recipe: { version_id: plan.version_id, output_quantity: '20' }, recent_make: [] });
    expect(items.map(i => i.item_id)).not.toContain(f.dough.id);
    expect((await h.ok('Upper', 'GET', '/api/inventory/production-items?mode=MANUAL')).json().map((i: Json) => i.item_id)).toEqual(expect.arrayContaining([rice, f.dough.id]));

    const body = { mode: 'RECIPE', recipe_version_id: plan.version_id, make_quantity: '40', outputs: [{ item_id: base }],
      lines: [{ item_id: rice, quantity: '16.32', recipe_line_no: 1 }, { item_id: onion, quantity: '6', recipe_line_no: 2 }] };
    expect(err(await create('Upper', { ...body, lines: [body.lines[0]] }))).toEqual([400, 'PRODUCTION_RECIPE_LINES_MISMATCH']);
    expect(err(await create('Upper', { ...body, lines: [body.lines[0], { ...body.lines[1], recipe_line_no: 1 }] }))).toEqual([400, 'PRODUCTION_RECIPE_LINES_MISMATCH']);
    expect(err(await create('Upper', { ...body, recipe_version_id: randomUUID() }))).toEqual([409, 'PRODUCTION_RECIPE_NOT_IN_FORCE']);
    expect(err(await create('Upper', { ...body, outputs: [{ item_id: rice }], lines: [body.lines[1]] }))).toEqual([409, 'BATCH_ITEM_NOT_WIP']);
    const draft = await create('Upper', body);
    expect(draft.statusCode).toBe(201);
    const d = draft.json();
    expect(d).toMatchObject({ batch_number: expect.stringMatching(/^PB-\d{6,}$/), kind: 'BATCH', mode: 'RECIPE', status: 'DRAFT', revision: 0,
      location: { id: f.upper.id }, make_quantity_base: '40', quantity: null, recipe: { version_id: plan.version_id, output_quantity: '20', scale: '2' },
      outputs: [{ output_no: 1, item: { id: base }, quantity: null, share_pct: '100' }], can_edit: true, can_finalize: true, can_reverse: false,
      lines: [{ line_no: 1, recipe_line_no: 1, planned_quantity_base: '16.32', quantity: '16.32' }, { line_no: 2, recipe_line_no: 2, planned_quantity_base: '6' }] });
    expect(d).not.toHaveProperty('costs');
    expect(d.lines[0]).not.toHaveProperty('stock_now');
    expect(await balance(rice, f.upper.id)).toBe(0);
    expect(err(await finalize('Upper', d.id, 0))).toEqual([409, 'PRODUCTION_OUTPUT_REQUIRED']);

    const edited = await edit('Upper', d.id, { revision: 0, make_quantity: '40', outputs: [{ item_id: base, quantity: '39.5' }],
      lines: [{ item_id: rice, quantity: '16.5', recipe_line_no: 1 }, { item_id: onion, quantity: '6.6', recipe_line_no: 2 }] });
    expect(edited.statusCode).toBe(200);
    expect(edited.json()).toMatchObject({ revision: 1, quantity: '39.5', lines: [{ quantity: '16.5' }, { quantity: '6.6' }] });
    const same = await edit('Upper', d.id, { revision: 1, make_quantity: '40.000', outputs: [{ item_id: base, quantity: '39.50' }],
      lines: [{ item_id: rice, quantity: '16.5', recipe_line_no: 1 }, { item_id: onion, quantity: '6.6', recipe_line_no: 2 }] });
    expect([same.statusCode, same.json().revision]).toEqual([200, 1]);
    expect(await h.count('SELECT count(*) AS n FROM production_audit WHERE batch_id = $1', [d.id])).toBe(2);
    const stale = await edit('Upper', d.id, { revision: 0, outputs: [{ item_id: base, quantity: '1' }], lines: body.lines });
    expect([stale.statusCode, stale.json().error, stale.json().current.revision]).toEqual([409, 'PRODUCTION_CHANGED', 1]);
    expect(err(await edit('Upper', d.id, { revision: 1, outputs: [{ item_id: onion, quantity: '1' }], lines: [body.lines[0]] }))).toEqual([400, 'PRODUCTION_OUTPUT_FIXED']);
    expect(err(await finalize('Upper', d.id, 0))).toEqual([409, 'PRODUCTION_CHANGED']);

    const headers = key();
    const done = await finalize('Upper', d.id, 1, headers);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'FINALIZED', finalized_by: { id: h.users.Upper!.id, role: 'KITCHEN' }, business_date: d.business_date,
      can_edit: false, can_reverse: true });
    expect(done.json().finalized_at).not.toBeNull();
    expect([await balance(base, f.upper.id), await balance(rice, f.upper.id), await balance(onion, f.upper.id)]).toEqual([39.5, -16.5, -6.6]);
    const replay = await finalize('Upper', d.id, 1, headers);
    expect([replay.statusCode, replay.headers['idempotent-replay'], replay.json().id]).toEqual([200, 'true', d.id]);
    expect(err(await finalize('Upper', d.id, 0, headers))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect(err(await finalize('Upper', d.id, 1))).toEqual([409, 'PRODUCTION_NOT_DRAFT']);
    expect(err(await edit('Upper', d.id, { revision: 1, outputs: [{ item_id: base, quantity: '1' }], lines: body.lines }))).toEqual([409, 'PRODUCTION_NOT_DRAFT']);
    expect(await balance(base, f.upper.id)).toBe(39.5);
    // Costs (purchase.view): rice 16.5 × 100 + onion 6.6 × 50 = 1980.00; extra 500 × 2 = 1000.00; total 2980.00; unit = 2980 / 39.5.
    const seen = await get('Owner', d.id);
    expect(seen).toMatchObject({ total_cost: '2980.00', costs: { input_cost: '1980.00', extra_cost: '1000.00', total_cost: '2980.00', unpriced_lines: 0 },
      outputs: [{ cost: '2980.00', unit_cost: '75.443038', share_pct: '100' }],
      lines: [{ rate: '100', rate_source: 'PURCHASE', cost: '1650.00' }, { rate: '50', cost: '330.00' }] });
    const plain = await get('Plain', d.id);
    for (const field of ['total_cost', 'costs']) expect(plain).not.toHaveProperty(field);
    expect(plain.outputs[0]).not.toHaveProperty('cost');
    expect(plain.lines[0]).not.toHaveProperty('rate');
    const audits = (await h.admin.query('SELECT action, actor_role FROM production_audit WHERE batch_id = $1 ORDER BY occurred_at', [d.id])).rows;
    expect(audits).toEqual([{ action: 'RECORD', actor_role: 'KITCHEN' }, { action: 'EDIT', actor_role: 'KITCHEN' }, { action: 'FINALIZE', actor_role: 'KITCHEN' }]);
    expect((await h.admin.query(`SELECT after_data FROM production_audit WHERE batch_id = $1 AND action = 'FINALIZE'`, [d.id])).rows[0].after_data)
      .toMatchObject({ status: 'FINALIZED', costs: { total_cost: '2980.00' }, lines: [{ rate: '100' }, { rate: '50' }] });
    expect((await h.ok('Upper', 'GET', '/api/inventory/production-items?mode=RECIPE')).json().find((i: Json) => i.item_id === base).recent_make).toEqual(['40']);
    // A WIP input priced from its batch recipe in force (5.3: (8.16 × 100 + 3 × 50 + 500) / 20 = 73.3), one unpriced input.
    const sauceBase = await item('Sauce base', 'WIP_SEMI_FINISHED');
    const unpriced = await item('Salt', 'RAW_MATERIAL');
    const wip = await create('Owner', manual([{ item_id: sauceBase, quantity: '5' }], [{ item_id: base, quantity: '2' }, { item_id: unpriced, quantity: '1' }],
      { location_id: f.upper.id, finalize: true }));
    expect(wip.statusCode).toBe(201);
    expect(wip.json()).toMatchObject({ status: 'FINALIZED', total_cost: null, costs: { unpriced_lines: 1, total_cost: null, extra_cost: '0.00' },
      outputs: [{ cost: null, unit_cost: null }], lines: [{ rate_source: 'BATCH_RECIPE', rate: '73.3', cost: '146.60' }, { rate: null, cost: null }] });
  });
});

describe('MANUAL production with several outputs (PKQ-121) and below zero (PKQ-122)', () => {
  it('whole chicken 10 kg at 333.33 -> boneless 6 kg (70 %) + haddi 3 kg (30 %): costs split, remainder on output 1; reversal takes back every output', async () => {
    const whole = await item('Whole chicken', 'RAW_MATERIAL', '333.33');
    const boneless = await item('Boneless', 'RAW_MATERIAL');
    const haddi = await item('Haddi', 'RAW_MATERIAL');
    const stock = await item('Chicken stock', 'WIP_SEMI_FINISHED');
    const outputs = (a: string | undefined, b: string | undefined) => [{ item_id: boneless, quantity: '6', ...(a ? { share_pct: a } : {}) },
      { item_id: haddi, quantity: '3', ...(b ? { share_pct: b } : {}) }];
    const lines = [{ item_id: whole, quantity: '10' }];
    expect(err(await create('Owner', manual(outputs('70', '29'), lines, { location_id: f.upper.id })))).toEqual([400, 'PRODUCTION_SHARES_NOT_100']);
    expect(err(await create('Owner', manual(outputs('70', undefined), lines, { location_id: f.upper.id, finalize: true })))).toEqual([400, 'PRODUCTION_SHARES_NOT_100']);
    expect(err(await create('Owner', manual([...outputs('70', '30'), { item_id: boneless }], lines, { location_id: f.upper.id })))).toEqual([400, 'DUPLICATE_PRODUCTION_ITEM']);
    expect(err(await create('Owner', manual(outputs('70', '30'), [...lines, { item_id: haddi, quantity: '1' }], { location_id: f.upper.id }))))
      .toEqual([409, 'PRODUCTION_INPUT_IS_OUTPUT']);
    expect(err(await create('Owner', manual([{ item_id: f.menu.pizza.large }], lines, { location_id: f.upper.id })))).toEqual([404, 'ITEM_NOT_FOUND']);
    const finished = await item('Packed meal', 'FINISHED_SELLING_PRODUCT');
    expect(err(await create('Owner', manual([{ item_id: finished }], lines, { location_id: f.upper.id })))).toEqual([409, 'PRODUCTION_OUTPUT_TYPE_INVALID']);
    // A draft with a share missing is saved; its Finalize is refused (409), as is one with no input used.
    const partial = (await create('Owner', manual(outputs('70', undefined), lines, { location_id: f.upper.id }))).json();
    expect(partial.outputs.map((o: Json) => o.share_pct)).toEqual(['70', null]);
    expect(err(await finalize('Owner', partial.id, 0))).toEqual([409, 'PRODUCTION_SHARES_NOT_100']);
    const unused = (await create('Owner', manual(outputs('70', '30'), [{ item_id: whole, quantity: '0' }], { location_id: f.upper.id }))).json();
    expect(err(await finalize('Owner', unused.id, 0))).toEqual([409, 'PRODUCTION_INPUT_REQUIRED']);
    expect((await cancel('Owner', unused.id, 0)).json().status).toBe('CANCELLED');

    const made = await create('Owner', manual(outputs('70', '30'), lines, { location_id: f.upper.id, finalize: true }));
    expect(made.statusCode).toBe(201);
    const p = made.json();
    expect(p).toMatchObject({ status: 'FINALIZED', total_cost: '3333.30', costs: { input_cost: '3333.30', extra_cost: '0.00', total_cost: '3333.30' },
      outputs: [{ output_no: 1, item: { id: boneless }, share_pct: '70', cost: '2333.31', unit_cost: '388.885' },
        { output_no: 2, item: { id: haddi }, quantity: '3', share_pct: '30', cost: '999.99', unit_cost: '333.33' }] });
    expect([await balance(whole, f.upper.id), await balance(boneless, f.upper.id), await balance(haddi, f.upper.id)]).toEqual([-10, 6, 3]);
    // Ledger: the new types with the PB number, also for output 2 and the input; list filter by output 2.
    const ledger = (await h.ok('Owner', 'GET', `/api/inventory/stock/movements?movement_type=PRODUCTION_INPUT,PRODUCTION_OUTPUT&location_id=${f.upper.id}&limit=500`))
      .json() as Json[];
    expect(ledger.filter(r => [whole, haddi, boneless].includes(r.item_id)).map(r => [r.movement_type, r.batch_number]).sort())
      .toEqual([['PRODUCTION_INPUT', p.batch_number], ['PRODUCTION_OUTPUT', p.batch_number], ['PRODUCTION_OUTPUT', p.batch_number]]);
    expect((await h.ok('Owner', 'GET', `${P}?item_id=${haddi}&status=FINALIZED`)).json().map((r: Json) => r.id)).toEqual([p.id]);
    expect((await h.ok('Owner', 'GET', `${P}?status=DRAFT`)).json().map((r: Json) => r.id)).toContain(partial.id);
    expect((await h.ok('Owner', 'GET', `${P}?status=CANCELLED`)).json().map((r: Json) => r.id)).toContain(unused.id);

    // Another production uses 2 of the 3 kg haddi -> taking the first one back would leave haddi below zero.
    const used = (await create('Owner', manual([{ item_id: stock, quantity: '4' }], [{ item_id: haddi, quantity: '2' }], { location_id: f.upper.id, finalize: true }))).json();
    const short = await reverse('Owner', p.id);
    expect(short.json()).toMatchObject({ error: 'REVERSAL_WOULD_GO_NEGATIVE', item_id: haddi, available: '1', quantity_base: '3' });
    expect((await reverse('Plain', p.id)).json()).not.toHaveProperty('available');
    expect([await balance(whole, f.upper.id), await balance(boneless, f.upper.id), await balance(haddi, f.upper.id)]).toEqual([-10, 6, 1]);
    expect((await reverse('Owner', used.id)).statusCode).toBe(201);
    const back = await reverse('Owner', p.id);
    expect(back.statusCode).toBe(201);
    expect(back.json()).toMatchObject({ kind: 'REVERSAL', mode: 'MANUAL', status: 'FINALIZED', reversal_of: { id: p.id },
      outputs: [{ item: { id: boneless }, quantity: '6', share_pct: '70', cost: '2333.31' }, { item: { id: haddi }, quantity: '3', share_pct: '30', cost: '999.99' }],
      lines: [{ item: { id: whole }, quantity: '10', rate: '333.33', cost: '3333.30' }] });
    expect([await balance(whole, f.upper.id), await balance(boneless, f.upper.id), await balance(haddi, f.upper.id)]).toEqual([0, 0, 0]);
    const reversals = (await h.ok('Owner', 'GET', `/api/inventory/stock/movements?movement_type=PRODUCTION_INPUT_REVERSAL&item_id=${whole}`)).json() as Json[];
    expect(reversals.map(r => [r.quantity_delta, r.batch_number])).toEqual([['10.000000', back.json().batch_number]]);
    expect((await get('Owner', p.id)).reversed_by).toMatchObject({ batch_number: back.json().batch_number });
    expect((await h.ok('Owner', 'GET', `${P}?status=REVERSED&item_id=${boneless}`)).json().map((r: Json) => r.id)).toEqual([p.id]);
    expect(err(await reverse('Owner', p.id))).toEqual([409, 'BATCH_ALREADY_REVERSED']);
    expect(err(await reverse('Owner', back.json().id))).toEqual([409, 'BATCH_IS_REVERSAL']);
    expect(err(await reverse('Owner', partial.id))).toEqual([409, 'PRODUCTION_NOT_FINALIZED']);
  });

  it('guard: a cost too small to split leaves output 1 below 0 -> 409 PRODUCTION_OUTPUT_COST_NEGATIVE, nothing written', async () => {
    const penny = await item('Penny item', 'RAW_MATERIAL', '0.05');
    const outs = await Promise.all(Array.from({ length: 10 }, (_, i) => item(`Part ${i}`, 'RAW_MATERIAL')));
    const before = await h.count('SELECT count(*) AS n FROM stock_movement');
    const body = manual(outs.map((id, i) => ({ item_id: id, quantity: '1', share_pct: i === 0 ? '0.01' : '11.11' })), [{ item_id: penny, quantity: '1' }],
      { location_id: f.upper.id, finalize: true });
    expect(err(await create('Owner', body))).toEqual([409, 'PRODUCTION_OUTPUT_COST_NEGATIVE']);
    expect(await h.count('SELECT count(*) AS n FROM stock_movement')).toBe(before);
  });
});

describe('who may record where (contract 2)', () => {
  it('Kitchen login: own kitchen only (Store, freezer, other kitchen 404); others: any Store / Kitchen, location required; freezer refused', async () => {
    const out = await item('Paste', 'WIP_SEMI_FINISHED');
    const input = await item('Garlic', 'RAW_MATERIAL');
    const body = (extra: Json = {}) => manual([{ item_id: out, quantity: '1' }], [{ item_id: input, quantity: '1' }], extra);
    expect((await create('UpperNoGrant', body())).statusCode).toBe(403);
    for (const location of [f.store.id, f.freezer.id, f.lower.id]) expect(err(await create('Upper', body({ location_id: location })))).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(err(await create('Manager', body()))).toEqual([400, 'LOCATION_REQUIRED']);
    expect(err(await create('Manager', body({ location_id: f.freezer.id })))).toEqual([409, 'PRODUCTION_LOCATION_INVALID']);
    expect(err(await create('Manager', body({ location_id: randomUUID() })))).toEqual([404, 'LOCATION_NOT_FOUND']);
    const own = await create('Upper', body({ finalize: true }));
    expect([own.statusCode, own.json().location.id]).toEqual([201, f.upper.id]);
    const store = await create('Keeper', body({ location_id: f.store.id, finalize: true }));
    expect([store.statusCode, store.json().finalized_by.role]).toEqual([201, 'STORE_KEEPER']);
    expect([await balance(out, f.store.id), await balance(input, f.store.id)]).toEqual([1, -1]);
    // Lists and detail: the Kitchen login sees its own kitchen only.
    const list = (await h.ok('Upper', 'GET', P)).json() as Json[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.every(r => r.location.id === f.upper.id)).toBe(true);
    expect((await h.ok('Upper', 'GET', `${P}?location_id=${f.store.id}`)).json()).toEqual([]);
    expect((await h.call('Upper', 'GET', `${P}/${store.json().id}`)).statusCode).toBe(404);
    expect((await h.call('Pizza', 'GET', `${P}/${own.json().id}`)).statusCode).toBe(404);
    expect(err(await reverse('Upper', store.json().id))).toEqual([404, 'BATCH_NOT_FOUND']);
    expect((await h.ok('Manager', 'GET', `${P}?limit=1`)).headers['x-next-cursor']).toBeTruthy();
    // A Store draft is edited and finalized by anyone who may record there, not by the Kitchen login.
    const draft = (await create('Keeper', body({ location_id: f.store.id }))).json();
    expect(err(await finalize('Upper', draft.id, 0))).toEqual([404, 'BATCH_NOT_FOUND']);
    expect((await finalize('Manager', draft.id, 0)).statusCode).toBe(200);
  });

  it('Q-046: an output needing kitchen approval (output 1 or 2) at a kitchen only by Owner / Manager; at the Store no limit', async () => {
    const input = await item('Spice', 'RAW_MATERIAL');
    const plain = await item('Plain mix', 'RAW_MATERIAL');
    const first = (await create('Upper', manual([{ item_id: f.chicken.id, quantity: '2' }], [{ item_id: input, quantity: '1' }]))).json();
    expect(err(await finalize('Upper', first.id, 0))).toEqual([403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY']);
    const second = (await create('Upper', manual([{ item_id: plain, quantity: '1', share_pct: '50' }, { item_id: f.chicken.id, quantity: '1', share_pct: '50' }],
      [{ item_id: input, quantity: '1' }]))).json();
    expect(err(await finalize('Upper', second.id, 0))).toEqual([403, 'APPROVAL_ITEM_KITCHEN_OWNER_MANAGER_ONLY']);
    const done = await finalize('Manager', second.id, 0);
    expect(done.statusCode).toBe(200);
    expect(done.json().can_reverse).toBe(true);
    expect((await get('Upper', second.id)).can_reverse).toBe(false);
    expect(err(await reverse('Upper', second.id))).toEqual([403, 'BATCH_REVERSAL_OWNER_MANAGER_ONLY']);
    expect((await create('Keeper', manual([{ item_id: f.chicken.id, quantity: '1' }], [{ item_id: input, quantity: '1' }],
      { location_id: f.store.id, finalize: true }))).statusCode).toBe(201);
  });
});

describe('reversal rules (PRD-0 7.3, PKQ-76, MINOR-6; contract 1.6)', () => {
  it('Kitchen same day OK; an earlier day or one an Owner / Manager finalized only by Owner / Manager; a reason is required', async () => {
    const out = await item('Dough mix', 'WIP_SEMI_FINISHED');
    const input = await item('Flour', 'RAW_MATERIAL');
    const make = async (who: string) => (await create(who, manual([{ item_id: out, quantity: '2' }], [{ item_id: input, quantity: '1' }],
      { location_id: f.upper.id, finalize: true }))).json();
    const own = await make('Upper');
    expect(err(await h.call('Upper', 'POST', `${P}/${own.id}/reverse`, {}, key()))).toEqual([400, 'REASON_REQUIRED']);
    const back = await reverse('Upper', own.id);
    expect([back.statusCode, back.json().can_reverse]).toEqual([201, false]);
    const old = await make('Upper');
    await makeYesterday(old.id);
    expect((await get('Upper', old.id)).can_reverse).toBe(false);
    expect((await get('Manager', old.id)).can_reverse).toBe(true);
    expect(err(await reverse('Upper', old.id))).toEqual([403, 'BATCH_REVERSAL_DAY_PASSED']);
    expect((await reverse('Manager', old.id)).statusCode).toBe(201);
    // Recorded as a draft by the Kitchen login, finalized by the Manager: the finalizer's role counts.
    const draft = (await create('Upper', manual([{ item_id: out, quantity: '2' }], [{ item_id: input, quantity: '1' }]))).json();
    expect((await finalize('Manager', draft.id, 0)).statusCode).toBe(200);
    expect(err(await reverse('Upper', draft.id))).toEqual([403, 'BATCH_REVERSAL_OWNER_MANAGER_ONLY']);
    expect((await reverse('Owner', draft.id)).statusCode).toBe(201);
    expect([await balance(out, f.upper.id), await balance(input, f.upper.id)]).toEqual([0, 0]);
  });

  it('two reversals at once -> one REVERSAL, the other 409; two finalizes at once -> one; two edits of one revision -> one, the other PRODUCTION_CHANGED', async () => {
    const out = await item('Gravy', 'WIP_SEMI_FINISHED');
    const input = await item('Tomato', 'RAW_MATERIAL');
    const body = manual([{ item_id: out, quantity: '2' }], [{ item_id: input, quantity: '1' }], { location_id: f.upper.id });
    const draft = (await create('Owner', body)).json();
    const edits = await Promise.all(['Owner', 'Manager'].map(who => edit(who, draft.id, { revision: 0, outputs: [{ item_id: out, quantity: '3' }], lines: body.lines })));
    expect(edits.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(edits.find(r => r.statusCode === 409)!.json().error).toBe('PRODUCTION_CHANGED');
    const fins = await Promise.all(['Owner', 'Manager'].map(who => finalize(who, draft.id, 1)));
    expect(fins.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(fins.find(r => r.statusCode === 409)!.json().error).toBe('PRODUCTION_NOT_DRAFT');
    expect(await balance(out, f.upper.id)).toBe(3);
    const revs = await Promise.all(['Owner', 'Manager'].map(who => reverse(who, draft.id)));
    expect(revs.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect(revs.find(r => r.statusCode === 409)!.json().error).toBe('BATCH_ALREADY_REVERSED');
    expect([await balance(out, f.upper.id), await balance(input, f.upper.id)]).toEqual([0, 0]);
    // A cancelled draft: repeat -> 200 as it is; not finalized afterwards.
    const other = (await create('Owner', body)).json();
    expect((await cancel('Owner', other.id, 0)).json().status).toBe('CANCELLED');
    expect((await cancel('Owner', other.id, 0)).statusCode).toBe(200);
    expect(err(await finalize('Owner', other.id, 0))).toEqual([409, 'PRODUCTION_NOT_DRAFT']);
    expect(err(await edit('Owner', other.id, { revision: 0, outputs: [{ item_id: out, quantity: '3' }], lines: body.lines }))).toEqual([409, 'PRODUCTION_NOT_DRAFT']);
  });
});

describe('PRD-0 rows (contract 1.1): listed in the same list, readable, reversible under their old rules', () => {
  it('a PRD-0 batch: mode null, one output without a share, no lines; the Kitchen login reverses it the same day; negative after a transfer', async () => {
    const id = await prd0Batch(f.dough.id, '20');
    const row = ((await h.ok('Upper', 'GET', `${P}?item_id=${f.dough.id}`)).json() as Json[]).find(r => r.id === id)!;
    expect(row).toMatchObject({ mode: null, status: 'FINALIZED', kind: 'BATCH', quantity: '20', revision: 0, finalized_by: null,
      outputs: [{ output_no: 1, item: { id: f.dough.id }, share_pct: null }], can_reverse: true, can_edit: false });
    expect(await get('Owner', id)).toMatchObject({ lines: [], recipe: null, costs: null, total_cost: null });
    expect(err(await finalize('Upper', id, 0))).toEqual([409, 'PRODUCTION_NOT_DRAFT']);
    const before = await balance(f.dough.id, f.upper.id);
    const back = await reverse('Upper', id);
    expect(back.statusCode).toBe(201);
    expect(back.json()).toMatchObject({ kind: 'REVERSAL', mode: null, reversal_of: { id }, quantity_base: '20' });
    expect(await balance(f.dough.id, f.upper.id)).toBe(before - 20);
    // After 20 were sent to Pizza the reversal of another old batch would go below zero (no figures without stock.view).
    const old = await prd0Batch(f.dough.id, '20');
    const upperBefore = await balance(f.dough.id, f.upper.id);
    const sent = await h.call('Upper', 'POST', '/api/inventory/transfers', { from_location_id: f.upper.id, to_location_id: f.pizzaLoc.id,
      lines: [{ item_id: f.dough.id, quantity: String(upperBefore) }] });
    expect(sent.statusCode).toBe(201);
    const transfer = sent.json();
    expect((await h.call('Pizza', 'POST', `/api/inventory/transfers/${transfer.id}/receive`,
      { lines: transfer.lines.map((l: Json) => ({ line_id: l.id, received_quantity: l.sent_quantity })) })).statusCode).toBe(200);
    const blind = await reverse('Upper', old);
    expect([blind.statusCode, blind.json().error]).toEqual([409, 'REVERSAL_WOULD_GO_NEGATIVE']);
    expect(blind.json()).not.toHaveProperty('balance');
    expect((await reverse('Owner', old)).json()).toMatchObject({ error: 'REVERSAL_WOULD_GO_NEGATIVE', balance: '0', quantity_base: '20' });
    // An old batch of a Manager, or of an approval item: only Owner / Manager.
    const managers = await prd0Batch(f.sauce.id, '2', 'Manager');
    expect(err(await reverse('Upper', managers))).toEqual([403, 'BATCH_REVERSAL_OWNER_MANAGER_ONLY']);
    expect((await reverse('Owner', managers)).statusCode).toBe(201);
    // The ledger keeps PB numbers on every production row and none elsewhere.
    const all = (await h.ok('Owner', 'GET', '/api/inventory/stock/movements?limit=500')).json() as Json[];
    expect(all.filter(r => r.movement_type.startsWith('PRODUCTION_')).every(r => /^PB-\d{6,}$/.test(r.batch_number ?? ''))).toBe(true);
    expect(all.filter(r => !r.movement_type.startsWith('PRODUCTION_')).every(r => r.batch_number === null)).toBe(true);
  });
});

describe('department stock locations (13.2 items 11, 12, 21)', () => {
  const patch = (who: string, body: Record<string, unknown>, dept = f.menu.pizzaDept) => h.call(who, 'PATCH', `/api/pos/departments/${dept}`, body);

  it('11. link Pizza to its KITCHEN location (menu version raised, menu_audit); refusals', async () => {
    const version = await h.menuVersion();
    const linked = await patch('Manager', { stock_location_id: f.pizzaLoc.id });
    expect(linked.statusCode).toBe(200);
    expect(linked.json()).toMatchObject({ id: f.menu.pizzaDept, stock_location_id: f.pizzaLoc.id });
    expect(BigInt(await h.menuVersion())).toBeGreaterThan(BigInt(version));
    const audit = (await h.admin.query(`SELECT before_data, after_data FROM menu_audit WHERE entity_id = $1 AND action = 'UPDATE' ORDER BY occurred_at DESC LIMIT 1`,
      [f.menu.pizzaDept])).rows[0];
    expect([audit.before_data.stock_location_id, audit.after_data.stock_location_id]).toEqual([null, f.pizzaLoc.id]);
    const list = (await h.ok('Manager', 'GET', '/api/pos/departments')).json() as { id: string; stock_location_id: string | null }[];
    expect(list.find(d => d.id === f.menu.pizzaDept)!.stock_location_id).toBe(f.pizzaLoc.id);
    expect((await patch('Manager', { stock_location_id: f.store.id }, f.menu.juiceDept)).json().error).toBe('DEPARTMENT_LOCATION_NOT_KITCHEN');
    const taken = await patch('Manager', { stock_location_id: f.pizzaLoc.id }, f.menu.juiceDept);
    expect(taken.json()).toMatchObject({ error: 'DEPARTMENT_LOCATION_TAKEN', department_name: expect.stringContaining('Pizza') });
    expect((await patch('Manager', { stock_location_id: '00000000-0000-4000-8000-000000000001' }, f.menu.juiceDept)).json().error).toBe('LOCATION_NOT_FOUND');
    const off = await h.call('Owner', 'PATCH', `/api/inventory/locations/${f.pizzaLoc.id}`, { active: false });
    expect(off.json()).toMatchObject({ error: 'LOCATION_LINKED_TO_DEPARTMENT', department_name: expect.stringContaining('Pizza') });
    expect((await patch('Upper', { stock_location_id: f.biryaniLoc.id }, f.menu.juiceDept)).statusCode).toBe(403);
  });

  it('build review MINOR-1: an inactive department is checked too (STORE / FREEZER 409, unknown / other branch 404, taken 409, never 500)', async () => {
    const closed = (await h.ok('Owner', 'POST', '/api/pos/departments', { name: uniq('Closed') }, 201)).json().id as string;
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${closed}`, { active: false }, 200);
    const otherBranch = randomUUID();
    await h.admin.query(`INSERT INTO stock_location (id, branch_id, name, location_type) VALUES ($1, 'branch-other', $2, 'KITCHEN')`, [otherBranch, uniq('Other kitchen')]);
    const cases: [string, number, string][] = [
      [f.store.id, 409, 'DEPARTMENT_LOCATION_NOT_KITCHEN'],
      [f.freezer.id, 409, 'DEPARTMENT_LOCATION_NOT_KITCHEN'],
      ['00000000-0000-4000-8000-000000000002', 404, 'LOCATION_NOT_FOUND'],
      [otherBranch, 404, 'LOCATION_NOT_FOUND'],
      [f.pizzaLoc.id, 409, 'DEPARTMENT_LOCATION_TAKEN'],
    ];
    for (const [location, status, error] of cases) {
      const answer = await patch('Manager', { stock_location_id: location }, closed);
      expect([answer.statusCode, answer.json().error]).toEqual([status, error]);
      // The same with the department switched on in the same PATCH.
      const both = await patch('Manager', { stock_location_id: location, active: true }, closed);
      expect([both.statusCode, both.json().error]).toEqual([status, error]);
    }
    // An inactive department may hold a switched-off KITCHEN location; switching the department on then needs it active.
    const old = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Old kitchen'), location_type: 'KITCHEN' }, 201)).json().id as string;
    await h.ok('Owner', 'PATCH', `/api/inventory/locations/${old}`, { active: false }, 200);
    expect((await patch('Manager', { stock_location_id: old, active: true }, closed)).json().error).toBe('LOCATION_INACTIVE');
    expect((await patch('Manager', { stock_location_id: old }, closed)).json()).toMatchObject({ active: false, stock_location_id: old });
    expect((await patch('Manager', { active: true }, closed)).json().error).toBe('LOCATION_INACTIVE');
    expect((await patch('Manager', { stock_location_id: null }, closed)).json().stock_location_id).toBeNull();
    // The trigger (2.2) checks the type with the department inactive; the (location, branch) key refuses another branch -> mapped to 404.
    await expect(h.admin.query('UPDATE pos_department SET stock_location_id = $2 WHERE id = $1', [closed, f.freezer.id])).rejects.toThrow(/DEPARTMENT_LOCATION_NOT_KITCHEN/);
    const fk = await h.admin.query('UPDATE pos_department SET stock_location_id = $2 WHERE id = $1', [closed, otherBranch]).then(() => null, (error: unknown) => error);
    expect(fk).toMatchObject({ code: '23503', constraint: 'pos_department_stock_location' });
    expect(mapLinkRace(fk)).toMatchObject({ status: 404, code: 'LOCATION_NOT_FOUND' });
  });

  it('build review Nit-2: the link in a department PATCH needs location.view (403); other fields do not', async () => {
    await h.addUser('SetupOnly', 'MANAGER', { overrides: [['location.view', 'DENY']] });
    const linked = await patch('SetupOnly', { stock_location_id: f.biryaniLoc.id }, f.menu.drinksDept);
    expect([linked.statusCode, linked.json().error]).toEqual([403, 'FORBIDDEN']);
    expect((await patch('SetupOnly', { stock_location_id: null }, f.menu.drinksDept)).statusCode).toBe(403);
    expect((await patch('SetupOnly', { sort_order: 7 }, f.menu.drinksDept)).statusCode).toBe(200);
  });

  it('21. m-6: a change or clear while a day is open -> DEPARTMENT_LOCATION_DAY_OPEN; a first link -> 200; after the close a change is allowed', async () => {
    const day = (await h.ok('Manager', 'POST', '/api/pos/days/start', {})).json();
    expect((await patch('Manager', { stock_location_id: f.biryaniLoc.id })).json().error).toBe('DEPARTMENT_LOCATION_DAY_OPEN');
    expect((await patch('Manager', { stock_location_id: null })).json().error).toBe('DEPARTMENT_LOCATION_DAY_OPEN');
    expect((await patch('Manager', { name: 'Pizza renamed while open' })).statusCode).toBe(200);
    const first = await patch('Manager', { stock_location_id: f.biryaniLoc.id }, f.menu.juiceDept);
    expect([first.statusCode, first.json().stock_location_id]).toEqual([200, f.biryaniLoc.id]);
    await h.ok('Manager', 'POST', `/api/pos/days/${day.id}/close`, {}, 200);
    expect((await patch('Manager', { stock_location_id: null }, f.menu.juiceDept)).json().stock_location_id).toBeNull();
  });

  it('12. one Kitchen login per department location: the Pizza login raises demands for Pizza only and receives there (unchanged Kitchen scope)', async () => {
    const own = await h.call('Pizza', 'POST', '/api/inventory/requisitions', { lines: [{ item_id: f.cheese.id, quantity: '2' }] });
    expect([own.statusCode, own.json().kitchen_location_id]).toEqual([201, f.pizzaLoc.id]);
    const other = await h.call('Pizza', 'POST', '/api/inventory/requisitions', { kitchen_location_id: f.upper.id, lines: [{ item_id: f.cheese.id, quantity: '2' }] });
    expect([other.statusCode, other.json().error]).toEqual([403, 'NOT_YOUR_KITCHEN']);
  });
});

describe('Mahir 5.6 expiry label fields of the detail (mahir-5.6-expiry-label-contract.md 1.4, 1.5, 4, 7)', () => {
  const ms = (iso: string) => new Date(iso).getTime();
  const HOUR = 3_600_000;

  it('use_before = finalized_at + 8 h / + 2 days by the item\'s shelf life now; null without one, on a DRAFT and on the REVERSAL row; made_at', async () => {
    const whole = await item('Label chicken', 'RAW_MATERIAL', '100');
    const tikka = await item('Label tikka', 'RAW_MATERIAL');
    const gravy = await item('Label gravy', 'RAW_MATERIAL');
    const bones = await item('Label bones', 'RAW_MATERIAL');
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${tikka}`, { shelf_life_value: 8, shelf_life_unit: 'HOURS' });
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${gravy}`, { shelf_life_value: 2, shelf_life_unit: 'DAYS' });
    const made = await create('Owner', manual([{ item_id: tikka, quantity: '5', share_pct: '50' }, { item_id: gravy, quantity: '3', share_pct: '30' },
      { item_id: bones, quantity: '1', share_pct: '20' }], [{ item_id: whole, quantity: '10' }], { location_id: f.upper.id, finalize: true }));
    expect(made.statusCode).toBe(201);
    const p = await get('Upper', made.json().id);
    expect(p.made_at).toBe(p.finalized_at);
    expect(p.outputs.map((o: Json) => o.shelf_life)).toEqual([{ value: 8, unit: 'HOURS' }, { value: 2, unit: 'DAYS' }, null]);
    expect(ms(p.outputs[0].use_before) - ms(p.finalized_at)).toBe(8 * HOUR);
    expect(ms(p.outputs[1].use_before) - ms(p.finalized_at)).toBe(48 * HOUR);
    expect(p.outputs[2].use_before).toBeNull();
    // Read at read time from the item's shelf life now (D-4): a later change shows on a reprint of this production.
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${tikka}`, { shelf_life_value: 12, shelf_life_unit: 'HOURS' });
    expect(ms((await get('Owner', p.id)).outputs[0].use_before) - ms(p.finalized_at)).toBe(12 * HOUR);
    // The list row is unchanged (detail only).
    const listed = ((await h.ok('Owner', 'GET', `${P}?item_id=${tikka}`)).json() as Json[]).find(r => r.id === p.id)!;
    expect(listed).not.toHaveProperty('made_at');
    expect(listed.outputs[0]).not.toHaveProperty('use_before');

    const draft = (await create('Owner', manual([{ item_id: tikka, quantity: '1', share_pct: '100' }], [{ item_id: whole, quantity: '1' }],
      { location_id: f.upper.id }))).json();
    expect((await get('Owner', draft.id)).outputs[0]).toMatchObject({ shelf_life: { value: 12, unit: 'HOURS' }, use_before: null });
    expect((await get('Owner', draft.id)).made_at).toBe(draft.created_at);

    const back = await reverse('Owner', p.id);
    expect(back.statusCode).toBe(201);
    const reversal = await get('Owner', back.json().id);
    expect(reversal.outputs.map((o: Json) => o.use_before)).toEqual([null, null, null]);
    // The reversed production itself still answers its use-before (the screen offers no label for it).
    expect((await get('Owner', p.id)).outputs[0].use_before).not.toBeNull();

    // A PRD-0 row: made at = created_at (no finalized_at); use before from it.
    const base = await item('Label base', 'WIP_SEMI_FINISHED');
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${base}`, { shelf_life_value: 12, shelf_life_unit: 'HOURS' });
    const old = await prd0Batch(base, '2');
    const prd0 = await get('Upper', old);
    expect([prd0.finalized_at, prd0.made_at]).toEqual([null, prd0.created_at]);
    expect(ms(prd0.outputs[0].use_before) - ms(prd0.created_at)).toBe(12 * HOUR);
    // Kitchen scope unchanged: another kitchen's login cannot read the detail.
    expect(err(await h.call('Pizza', 'GET', `${P}/${p.id}`))).toEqual([404, 'BATCH_NOT_FOUND']);
  });

  it('5.4 review: purchase.view DENY (Plain) -> no cost / unit_cost on output 1 and outputs 2 …, no costs; the label fields stay', async () => {
    const whole = await item('Plain chicken', 'RAW_MATERIAL', '333.33');
    const boneless = await item('Plain boneless', 'RAW_MATERIAL');
    const haddi = await item('Plain haddi', 'RAW_MATERIAL');
    const made = await create('Owner', manual([{ item_id: boneless, quantity: '6', share_pct: '70' }, { item_id: haddi, quantity: '3', share_pct: '30' }],
      [{ item_id: whole, quantity: '10' }], { location_id: f.upper.id, finalize: true }));
    expect(made.statusCode).toBe(201);
    expect(made.json().outputs[1]).toMatchObject({ cost: '999.99', unit_cost: '333.33' });
    const plain = await get('Plain', made.json().id);
    expect(plain.outputs).toHaveLength(2);
    for (const output of plain.outputs as Json[]) {
      expect(output).not.toHaveProperty('cost');
      expect(output).not.toHaveProperty('unit_cost');
      expect(output).toMatchObject({ shelf_life: null, use_before: null });
    }
    expect(plain).not.toHaveProperty('costs');
    expect(plain).not.toHaveProperty('total_cost');
    expect(plain.lines[0]).not.toHaveProperty('cost');
  });
});
