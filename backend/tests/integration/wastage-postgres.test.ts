import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { countErrorReasons } from './helpers/count-reasons.js';

/**
 * Mahir parity slice 5.5, wastage (docs/engineering/mahir-5.5-wastage-contract.md 7) through the real routes on a
 * real PostgreSQL schema as the runtime role: the 3.4 scenarios, idempotent create / decide, concurrent decisions,
 * Kitchen scope, Store Keeper, Owner / Manager self-approval, decider rules, the FOOD order-type filter and a recipe
 * change before approval, the count cover, below zero (Q-2 default), costs and what is hidden without purchase.view /
 * stock.view, notifications, live rows, the ledger, lists, summary and export.
 */
const h = createHarness('wst55');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let chicken: { id: string }; let rice: { id: string }; let box: { id: string }; let raita: { id: string };

const create = (who: string, body: Json, headers: Record<string, string> = key()) => h.call(who, 'POST', '/api/inventory/wastage', body, headers);
const decide = (who: string, id: string, body: Json, headers: Record<string, string> = key()) =>
  h.call(who, 'POST', `/api/inventory/wastage/${id}/decision`, body, headers);
async function created(who: string, body: Json): Promise<Json> {
  const response = await create(who, body);
  if (response.statusCode !== 201) throw new Error(`create: ${response.statusCode} ${response.body}`);
  return response.json();
}
async function approved(who: string, id: string): Promise<Json> {
  const response = await decide(who, id, { decision: 'APPROVE' });
  if (response.statusCode !== 200) throw new Error(`approve: ${response.statusCode} ${response.body}`);
  return response.json();
}
const balance = async (itemId: string, locationId: string) => (await h.admin.query(
  'SELECT trim_scale(COALESCE(sum(quantity_delta), 0))::text AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [itemId, locationId])).rows[0].b as string;
const outbox = async (type: string, id: string) => h.count('SELECT count(*) AS n FROM outbox_event WHERE event_type = $1 AND entity_id = $2', [type, id]);
const raw = (name: string, base = f.kg) => h.ok('Owner', 'POST', '/api/inventory/items',
  { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: base.name, brand: 'House' }).then(r => r.json() as { id: string });
const opening = (itemId: string, locationId: string, quantity: string) =>
  h.ok('Owner', 'POST', '/api/inventory/stock/opening', { item_id: itemId, location_id: locationId, quantity });
let bag: { id: string };
let supplier: string;
/** The last purchase of `itemId`: one pack of factor 1 at `rate` (Rs per base unit). */
async function priced(itemId: string, rate: string) {
  const pack = (await h.ok('Owner', 'POST', '/api/inventory/pack-variants',
    { item_id: itemId, brand_id: f.brand.id, pack_uom_id: bag.id, conversion_factor: '1' })).json().id as string;
  await h.admin.query(
    `INSERT INTO purchase_record (id, supplier_id, item_id, brand_id, pack_variant_id, quantity, rate, purchase_date) VALUES ($1, $2, $3, $4, $5, 1, $6, DATE '2026-12-01')`,
    [randomUUID(), supplier, itemId, f.brand.id, pack, rate]);
}
const recipeLine = (item_id: string, quantity: string, order_types?: string[]) => ({ item_id, pack_variant_id: null, quantity, ...(order_types ? { order_types } : {}) });
async function saveRecipe(sizeId: string, lines: Json[]) {
  const current = (await h.ok('Owner', 'GET', `/api/inventory/recipes/${sizeId}`)).json().active?.id ?? null;
  const response = await h.call('Owner', 'PUT', `/api/inventory/recipes/${sizeId}`,
    { base_version_id: current, lines, ...(current ? { change_note: 'Wastage test change' } : {}) }, key());
  if (response.statusCode !== 200) throw new Error(`recipe: ${response.statusCode} ${response.body}`);
  return response.json();
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  bag = (await h.ok('Owner', 'POST', '/api/inventory/uoms', { name: uniq('BAG'), unit_type: 'PACKAGING' })).json();
  supplier = randomUUID();
  await h.admin.query(`INSERT INTO supplier_master (id, name, type) VALUES ($1, $2, 'CASH')`, [supplier, uniq('Supplier')]);
  chicken = await raw('Chicken');
  rice = await raw('Rice');
  box = await raw('Box', f.pcs);
  raita = (await h.ok('Owner', 'POST', '/api/inventory/items',
    { item_name: uniq('Raita'), primary_item_type: 'WIP_SEMI_FINISHED', base_uom: f.kg.name, brand: 'House' })).json();
  await priced(chicken.id, '100');
  await priced(box.id, '0.5');
  for (const [item, qty] of [[chicken.id, '10'], [rice.id, '10'], [box.id, '50']] as const) await opening(item, f.upper.id, qty);
  await opening(raita.id, f.freezer.id, '5');
  await opening(f.cheese.id, f.store.id, '20');
  await opening(f.sauce.id, f.upper.id, '5');
  await opening(rice.id, f.store.id, '8.5');
  // Pizza Large: chicken 0.18 kg, rice 0.25 kg, a box only for Takeaway / Delivery (5.1).
  await saveRecipe(f.menu.pizza.large, [recipeLine(chicken.id, '0.18'), recipeLine(rice.id, '0.25'), recipeLine(box.id, '1', ['DELIVERY', 'TAKEAWAY'])]);
  // Pizza sauce (WIP) batch recipe: 10 kg from 5 kg cheese (Rs 1 450 / kg) -> unit cost Rs 725 / kg (5.3).
  const batch = await h.call('Owner', 'PUT', `/api/inventory/batch-recipes/${f.sauce.id}`,
    { base_version_id: null, output_quantity: '10', lines: [recipeLine(f.cheese.id, '5')] }, key());
  if (batch.statusCode !== 200) throw new Error(`batch recipe: ${batch.statusCode} ${batch.body}`);
  await h.addUser('UpperBoss', 'KITCHEN', { kitchen: f.upper.id, overrides: [['wastage.approve', 'GRANT']] });
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('ManagerNoApprove', 'MANAGER', { overrides: [['wastage.approve', 'DENY']] });
}, 180_000);
afterAll(() => h.tearDown());

describe('write: kinds, locations, rules (contract 1, 2)', () => {
  it('a Kitchen login writes raw chicken at its kitchen (default): PENDING, stock unchanged, RECORD audit, NEED event, live row', async () => {
    const response = await create('Upper', { kind: 'RAW', item_id: chicken.id, quantity: '2', reason: 'SPOILED' });
    expect(response.statusCode).toBe(201);
    const row = response.json();
    expect(row).toMatchObject({
      source: 'ENTRY', wastage_number: expect.stringMatching(/^WST-\d{6,}$/), kind: 'RAW', status: 'PENDING', location: { id: f.upper.id },
      item: { id: chicken.id, base_uom: f.kg.name }, quantity: '2', quantity_base: '2', reason: 'SPOILED', note: null,
      recorded_by: { id: h.users.Upper!.id, role: 'KITCHEN' }, decided_by: null, can_decide: false, recipe: null,
      lines: [{ line_no: 1, item: { id: chicken.id }, quantity_base: '2', covered_by_count: null }],
    });
    // The Kitchen login has neither purchase.view nor stock.view: no figures.
    expect(row).not.toHaveProperty('value');
    expect(row.lines[0]).not.toHaveProperty('rate');
    expect(row.lines[0]).not.toHaveProperty('stock_now');
    expect(await balance(chicken.id, f.upper.id)).toBe('10');
    const audit = (await h.admin.query('SELECT action, actor_role FROM wastage_audit WHERE wastage_id = $1', [row.id])).rows;
    expect(audit).toEqual([{ action: 'RECORD', actor_role: 'KITCHEN' }]);
    expect(await outbox('wastage.approval_needed', row.id)).toBe(1);
    const facts = (await h.admin.query(`SELECT facts, location_id FROM outbox_event WHERE event_type = 'wastage.approval_needed' AND entity_id = $1`, [row.id])).rows[0];
    expect(facts.location_id).toBe(f.upper.id);
    expect(Object.keys(facts.facts).sort()).toEqual(['item_name', 'kind', 'location_name', 'quantity', 'reason', 'recorded_by_name', 'size_name', 'unit',
      'wastage_id', 'wastage_number'].sort());
    const live = (await h.admin.query(`SELECT location_ids, view_permission, fields FROM data_change WHERE entity_type = 'WASTAGE' AND entity_key = $1`, [row.id])).rows[0];
    expect(live).toMatchObject({ location_ids: [f.upper.id], view_permission: 'wastage.view', fields: { id: row.id, status: 'PENDING', location_ids: [f.upper.id] } });
    expect(Object.keys(live.fields).sort()).toEqual(['id', 'live_version', 'location_ids', 'status']);
    // The Manager (approver) sees it with the Rs estimate and the stock now.
    const seen = (await h.ok('Manager', 'GET', `/api/inventory/wastage/${row.id}`)).json();
    expect(seen).toMatchObject({ can_decide: true, value: '200.00', value_is_estimate: true, unpriced_lines: 0,
      lines: [{ quantity_base: '2', stock_now: '10', rate: '100.00', rate_source: 'PURCHASE', cost: '200.00' }] });
  });

  it('WIP at its freezer; a pack; refusals: other kitchen / Store (404), kinds (409), note, plates, food locations, no location', async () => {
    const wip = await create('Upper', { kind: 'WIP', location_id: f.freezer.id, item_id: raita.id, quantity: '0.5', reason: 'EXPIRED' });
    expect([wip.statusCode, wip.json().location.id, wip.json().status]).toEqual([201, f.freezer.id, 'PENDING']);
    const packed = await created('Manager', { kind: 'RAW', location_id: f.store.id, item_id: f.cheese.id, pack_variant_id: f.cheeseBlock, quantity: '1',
      reason: 'DROPPED' });
    expect(packed).toMatchObject({ quantity: '1', quantity_base: '2', pack_label: expect.stringMatching(/ of 2 /), status: 'APPROVED' });
    const refusals: [string, Json, number, string][] = [
      ['Upper', { kind: 'RAW', location_id: f.store.id, item_id: chicken.id, quantity: '1', reason: 'SPOILED' }, 404, 'LOCATION_NOT_FOUND'],
      ['Upper', { kind: 'RAW', location_id: f.pizzaLoc.id, item_id: chicken.id, quantity: '1', reason: 'SPOILED' }, 404, 'LOCATION_NOT_FOUND'],
      ['Upper', { kind: 'WIP', item_id: chicken.id, quantity: '1', reason: 'SPOILED' }, 409, 'WASTAGE_ITEM_KIND'],
      ['Upper', { kind: 'RAW', item_id: raita.id, quantity: '1', reason: 'SPOILED' }, 409, 'WASTAGE_ITEM_KIND'],
      ['Upper', { kind: 'RAW', item_id: chicken.id, quantity: '1', reason: 'OTHER' }, 400, 'WASTAGE_NOTE_REQUIRED'],
      ['Upper', { kind: 'RAW', item_id: chicken.id, quantity: '1', reason: 'OTHER', note: '   ' }, 400, 'WASTAGE_NOTE_REQUIRED'],
      ['Upper', { kind: 'FOOD', menu_item_size_id: f.menu.pizza.large, quantity: '1.5', reason: 'BURNT' }, 400, 'VALIDATION_ERROR'],
      ['Upper', { kind: 'FOOD', menu_item_size_id: f.menu.pizza.large, quantity: '1001', reason: 'BURNT' }, 400, 'VALIDATION_ERROR'],
      ['Upper', { kind: 'FOOD', item_id: chicken.id, menu_item_size_id: f.menu.pizza.large, quantity: '1', reason: 'BURNT' }, 400, 'VALIDATION_ERROR'],
      ['Upper', { kind: 'RAW', item_id: chicken.id, order_type: 'DINE_IN', quantity: '1', reason: 'BURNT' }, 400, 'VALIDATION_ERROR'],
      ['Upper', { kind: 'RAW', item_id: chicken.id, quantity: '1', reason: 'SPOILED', extra: 1 }, 400, 'VALIDATION_ERROR'],
      ['Upper', { kind: 'FOOD', location_id: f.freezer.id, menu_item_size_id: f.menu.pizza.large, quantity: '1', reason: 'BURNT' }, 409, 'WASTAGE_LOCATION_INVALID'],
      ['Keeper', { kind: 'FOOD', location_id: f.store.id, menu_item_size_id: f.menu.pizza.large, quantity: '1', reason: 'BURNT' }, 409, 'WASTAGE_LOCATION_INVALID'],
      ['Keeper', { kind: 'RAW', item_id: rice.id, quantity: '1', reason: 'SPOILED' }, 400, 'LOCATION_REQUIRED'],
      ['Upper', { kind: 'FOOD', menu_item_size_id: f.menu.pizza.medium, quantity: '1', reason: 'BURNT' }, 409, 'WASTAGE_NO_RECIPE'],
      ['Upper', { kind: 'FOOD', menu_item_size_id: f.menu.deal.size, quantity: '1', reason: 'BURNT' }, 404, 'WASTAGE_SIZE_NOT_FOUND'],
      ['Upper', { kind: 'RAW', item_id: randomUUID(), quantity: '1', reason: 'SPOILED' }, 404, 'ITEM_NOT_FOUND'],
      ['Upper', { kind: 'RAW', item_id: f.retired.id, quantity: '1', reason: 'SPOILED' }, 409, 'ITEM_INACTIVE'],
      ['Upper', { kind: 'RAW', item_id: chicken.id, pack_variant_id: f.cheeseBlock, quantity: '1', reason: 'SPOILED' }, 409, 'BATCH_PACK_INVALID'],
      ['Upper', { kind: 'RAW', item_id: chicken.id, quantity: '1', reason: 'SPOILED', note: `x ${String.fromCodePoint(0x2067)} y` }, 400, 'VALIDATION_ERROR'],
      ['Cashier', { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '1', reason: 'SPOILED' }, 403, 'FORBIDDEN'],
    ];
    for (const [who, body, status, error] of refusals) {
      const response = await create(who, body);
      expect({ body, status: response.statusCode, error: response.json().error }).toEqual({ body, status, error });
    }
    expect((await create('Upper', { kind: 'RAW', item_id: chicken.id, quantity: '1', reason: 'SPOILED' }, {})).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const other = await created('Upper', { kind: 'RAW', item_id: chicken.id, quantity: '1', reason: 'OTHER', note: 'Bijli gayi' });
    expect(other).toMatchObject({ reason: 'OTHER', note: 'Bijli gayi', status: 'PENDING' });
  });

  it('the Store Keeper writes raw at the Store (PENDING); create replay and conflict', async () => {
    const headers = key();
    const body = { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '0.5', reason: 'SPOILED' };
    const first = await create('Keeper', body, headers);
    expect([first.statusCode, first.json().status, first.json().recorded_by.role]).toEqual([201, 'PENDING', 'STORE_KEEPER']);
    const again = await create('Keeper', body, headers);
    expect([again.statusCode, again.headers['idempotent-replay'], again.json().id]).toEqual([201, 'true', first.json().id]);
    const conflict = await create('Keeper', { ...body, quantity: '0.6' }, headers);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect(await h.count('SELECT count(*) AS n FROM wastage_entry WHERE request_key = $1', [headers['idempotency-key']])).toBe(1);
  });
});

describe('decide (contract 1.2, 1.3, 2)', () => {
  it('the Manager approves: one WASTAGE movement, cost stored, APPROVE audit, resolve event, live rows; replay; second decision refused', async () => {
    const entry = await created('Upper', { kind: 'RAW', item_id: chicken.id, quantity: '2', reason: 'SPOILED' });
    const before = await balance(chicken.id, f.upper.id);
    const headers = key();
    const response = await decide('Manager', entry.id, { decision: 'APPROVE' }, headers);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'APPROVED', decided_by: { id: h.users.Manager!.id, role: 'MANAGER' }, value: '200.00', value_is_estimate: false, unpriced_lines: 0,
      can_decide: false, lines: [{ line_no: 1, quantity_base: '2', rate: '100.00', rate_source: 'PURCHASE', cost: '200.00', covered_by_count: null }],
    });
    expect(response.json().lines[0]).not.toHaveProperty('stock_now');
    expect(Number(await balance(chicken.id, f.upper.id))).toBe(Number(before) - 2);
    const stored = (await h.admin.query('SELECT total_cost::text AS t, unpriced_lines, decided_role FROM wastage_entry WHERE id = $1', [entry.id])).rows[0];
    expect(stored).toEqual({ t: '200.00', unpriced_lines: 0, decided_role: 'MANAGER' });
    const audit = (await h.admin.query('SELECT action, actor_role FROM wastage_audit WHERE wastage_id = $1 ORDER BY occurred_at', [entry.id])).rows;
    expect(audit).toEqual([{ action: 'RECORD', actor_role: 'KITCHEN' }, { action: 'APPROVE', actor_role: 'MANAGER' }]);
    const movement = (await h.admin.query(
      `SELECT sm.movement_type, sm.quantity_delta::text AS d, a.actor_id, a.actor_role FROM wastage_line l JOIN stock_movement sm ON sm.id = l.stock_movement_id
       JOIN stock_movement_audit a ON a.stock_movement_id = sm.id WHERE l.wastage_id = $1`, [entry.id])).rows[0];
    expect(movement).toEqual({ movement_type: 'WASTAGE', d: '-2.000000', actor_id: h.users.Manager!.id, actor_role: 'MANAGER' });
    expect(await outbox('wastage.approval_resolved', entry.id)).toBe(1);
    expect(await h.count(`SELECT count(*) AS n FROM data_change WHERE entity_type = 'STOCK_POSITION' AND entity_key = $1`, [`${chicken.id}:${f.upper.id}`])).toBe(1);
    expect((await h.admin.query(`SELECT fields->>'status' AS s FROM data_change WHERE entity_type = 'WASTAGE' AND entity_key = $1`, [entry.id])).rows[0].s).toBe('APPROVED');
    // The ledger shows the type and the number.
    const ledger = (await h.ok('Owner', 'GET', `/api/inventory/stock/movements?movement_type=WASTAGE&item_id=${chicken.id}`)).json();
    expect(ledger.find((r: Json) => r.wastage_number === entry.wastage_number)).toMatchObject({ movement_type: 'WASTAGE', quantity_delta: '-2.000000' });
    // Same key, same body: the stored result; another body: 409; a second decision: 409 with the current entry.
    const again = await decide('Manager', entry.id, { decision: 'APPROVE' }, headers);
    expect([again.statusCode, again.headers['idempotent-replay'], again.json().status]).toEqual([200, 'true', 'APPROVED']);
    expect((await decide('Manager', entry.id, { decision: 'REJECT', note: 'Changed mind' }, headers)).json().error).toBe('IDEMPOTENCY_CONFLICT');
    const second = await decide('Owner', entry.id, { decision: 'REJECT', note: 'Too late' });
    expect([second.statusCode, second.json().error, second.json().current.status]).toEqual([409, 'WASTAGE_NOT_PENDING', 'APPROVED']);
    expect(Number(await balance(chicken.id, f.upper.id))).toBe(Number(before) - 2);
  });

  it('reject needs a note; rejected moves nothing; deciders: Kitchen (403 FORBIDDEN), Kitchen granted the code (403 WASTAGE_DECIDER_NOT_MANAGER)', async () => {
    const entry = await created('Upper', { kind: 'RAW', item_id: rice.id, quantity: '1', reason: 'DROPPED' });
    expect((await decide('Upper', entry.id, { decision: 'APPROVE' })).json().error).toBe('FORBIDDEN');
    const boss = await decide('UpperBoss', entry.id, { decision: 'APPROVE' });
    expect([boss.statusCode, boss.json().error]).toEqual([403, 'WASTAGE_DECIDER_NOT_MANAGER']);
    expect((await decide('ManagerNoApprove', entry.id, { decision: 'APPROVE' })).json().error).toBe('FORBIDDEN');
    expect((await decide('Manager', entry.id, { decision: 'REJECT' })).json().error).toBe('WASTAGE_NOTE_REQUIRED');
    expect((await decide('Manager', entry.id, { decision: 'REJECT', note: 'ab' })).json().error).toBe('VALIDATION_ERROR');
    expect((await decide('Manager', randomUUID(), { decision: 'APPROVE' })).json().error).toBe('WASTAGE_NOT_FOUND');
    const before = await balance(rice.id, f.upper.id);
    const rejected = await decide('Manager', entry.id, { decision: 'REJECT', note: 'Not wasted, found it' });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json()).toMatchObject({ status: 'REJECTED', decision_note: 'Not wasted, found it', lines: [], value: null });
    expect(await balance(rice.id, f.upper.id)).toBe(before);
    expect(await outbox('wastage.approval_resolved', entry.id)).toBe(1);
  });

  it('the API refuses a non-Owner / Manager decider itself (the trigger\'s role check switched off for this test)', async () => {
    const entry = await created('Upper', { kind: 'RAW', item_id: rice.id, quantity: '1', reason: 'DROPPED' });
    const source = (await h.admin.query(`SELECT pg_get_functiondef('inventory_guard_wastage_update'::regproc) AS d`)).rows[0].d as string;
    const phrase = "IF NEW.decided_role NOT IN ('OWNER', 'MANAGER') THEN";
    expect(source.split(phrase)).toHaveLength(2);
    await h.admin.query(source.replace(phrase, 'IF false THEN'));
    try {
      for (const body of [{ decision: 'APPROVE' }, { decision: 'REJECT', note: 'Not wasted, found it' }]) {
        const boss = await decide('UpperBoss', entry.id, body);
        expect([boss.statusCode, boss.json().error], body.decision).toEqual([403, 'WASTAGE_DECIDER_NOT_MANAGER']);
      }
    } finally {
      await h.admin.query(source);
    }
    expect((await h.ok('Manager', 'GET', `/api/inventory/wastage/${entry.id}`)).json().status).toBe('PENDING');
    expect(await h.count('SELECT count(*) AS n FROM wastage_line WHERE wastage_id = $1', [entry.id])).toBe(0);
    expect((await decide('Manager', entry.id, { decision: 'REJECT', note: 'Test entry, not wasted' })).statusCode).toBe(200);
  });

  it('two Managers decide at once: one wins, the other gets WASTAGE_NOT_PENDING; the stock goes down once', async () => {
    const entry = await created('Upper', { kind: 'RAW', item_id: box.id, quantity: '3', reason: 'DROPPED' });
    const before = Number(await balance(box.id, f.upper.id));
    const results = await Promise.all([decide('Manager', entry.id, { decision: 'APPROVE' }), decide('Owner', entry.id, { decision: 'APPROVE' })]);
    expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(results.find(r => r.statusCode === 409)!.json().error).toBe('WASTAGE_NOT_PENDING');
    expect(Number(await balance(box.id, f.upper.id))).toBe(before - 3);
  });

  it('the same Manager and key twice at once: one decision, the other replays it', async () => {
    const entry = await created('Upper', { kind: 'RAW', item_id: box.id, quantity: '1', reason: 'DROPPED' });
    const headers = key();
    const results = await Promise.all([decide('Manager', entry.id, { decision: 'APPROVE' }, headers), decide('Manager', entry.id, { decision: 'APPROVE' }, headers)]);
    expect(results.map(r => r.statusCode)).toEqual([200, 200]);
    expect(results.filter(r => r.headers['idempotent-replay'] === 'true')).toHaveLength(1);
    expect(await h.count('SELECT count(*) AS n FROM wastage_line WHERE wastage_id = $1', [entry.id])).toBe(1);
  });
});

describe('Owner / Manager self-approval; food (D-1, D-2, D-3)', () => {
  it('the Owner writes 2 plates Dine-in: approved in the same save, chicken −0.36 and rice −0.5, no box, rice unpriced, no notification', async () => {
    const chickenBefore = Number(await balance(chicken.id, f.upper.id));
    const riceBefore = Number(await balance(rice.id, f.upper.id));
    const boxBefore = await balance(box.id, f.upper.id);
    const preview = (await h.ok('Owner', 'GET',
      `/api/inventory/wastage/preview?kind=FOOD&location_id=${f.upper.id}&menu_item_size_id=${f.menu.pizza.large}&quantity=2`)).json();
    expect(preview.lines.map((l: Json) => [l.item.id, l.quantity_base])).toEqual([[chicken.id, '0.36'], [rice.id, '0.5']]);
    expect(preview).toMatchObject({ recipe: { version_no: 1 }, total: null, unpriced_lines: 1 });
    const row = await created('Owner', { kind: 'FOOD', location_id: f.upper.id, menu_item_size_id: f.menu.pizza.large, quantity: '2', reason: 'BURNT' });
    expect(row).toMatchObject({
      status: 'APPROVED', kind: 'FOOD', order_type: 'DINE_IN', item: null, size: { id: f.menu.pizza.large, size_name: 'Large' }, quantity: '2',
      quantity_base: null, decided_by: { role: 'OWNER' }, recipe: { version_no: 1 }, value: null, unpriced_lines: 1,
    });
    expect(row.lines.map((l: Json) => [l.item.id, l.quantity_base, l.cost])).toEqual([[chicken.id, '0.36', '36.00'], [rice.id, '0.5', null]]);
    expect(Number(await balance(chicken.id, f.upper.id))).toBeCloseTo(chickenBefore - 0.36, 6);
    expect(Number(await balance(rice.id, f.upper.id))).toBeCloseTo(riceBefore - 0.5, 6);
    expect(await balance(box.id, f.upper.id)).toBe(boxBefore);
    expect(await outbox('wastage.approval_needed', row.id)).toBe(0);
    expect(await outbox('wastage.approval_resolved', row.id)).toBe(0);
    expect((await h.admin.query('SELECT action FROM wastage_audit WHERE wastage_id = $1 ORDER BY occurred_at', [row.id])).rows.map((r: Json) => r.action))
      .toEqual(['RECORD', 'APPROVE']);
  });

  it('a Manager without wastage.approve writes and waits; Takeaway approval takes the box; a recipe change before approval is used', async () => {
    const waiting = await created('ManagerNoApprove', { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '0.1', reason: 'SPOILED' });
    expect(waiting.status).toBe('PENDING');
    const takeaway = await created('Upper', { kind: 'FOOD', menu_item_size_id: f.menu.pizza.large, order_type: 'TAKEAWAY', quantity: '1', reason: 'DROPPED' });
    expect(takeaway.lines.map((l: Json) => l.item.id)).toEqual([chicken.id, rice.id, box.id]);
    const boxBefore = Number(await balance(box.id, f.upper.id));
    const done = await approved('Manager', takeaway.id);
    expect(done.lines.map((l: Json) => [l.item.id, l.quantity_base])).toEqual([[chicken.id, '0.18'], [rice.id, '0.25'], [box.id, '1']]);
    expect(Number(await balance(box.id, f.upper.id))).toBe(boxBefore - 1);
    // Written under v1; the Owner changes the recipe (chicken 0.2, no rice); the approval uses v2 (D-2).
    const dineIn = await created('Upper', { kind: 'FOOD', menu_item_size_id: f.menu.pizza.large, quantity: '1', reason: 'BURNT' });
    const v2 = await saveRecipe(f.menu.pizza.large, [recipeLine(chicken.id, '0.2'), recipeLine(box.id, '1', ['DELIVERY', 'TAKEAWAY'])]);
    const chickenBefore = Number(await balance(chicken.id, f.upper.id));
    const riceBefore = await balance(rice.id, f.upper.id);
    const result = await approved('Manager', dineIn.id);
    expect(result.recipe).toEqual({ version_id: v2.version.id, version_no: v2.version.version_no });
    expect(result.lines.map((l: Json) => [l.item.id, l.quantity_base, l.cost])).toEqual([[chicken.id, '0.2', '20.00']]);
    expect(result.value).toBe('20.00');
    expect(Number(await balance(chicken.id, f.upper.id))).toBeCloseTo(chickenBefore - 0.2, 6);
    expect(await balance(rice.id, f.upper.id)).toBe(riceBefore);
    // No recipe line for the order type at approval -> 409 WASTAGE_NO_RECIPE, the entry stays pending.
    const takeaway2 = await created('Upper', { kind: 'FOOD', menu_item_size_id: f.menu.pizza.large, order_type: 'TAKEAWAY', quantity: '1', reason: 'BURNT' });
    await saveRecipe(f.menu.pizza.large, [recipeLine(chicken.id, '0.2', ['DINE_IN'])]);
    const refused = await decide('Manager', takeaway2.id, { decision: 'APPROVE' });
    expect([refused.statusCode, refused.json().error]).toEqual([409, 'WASTAGE_NO_RECIPE']);
    expect((await h.ok('Manager', 'GET', `/api/inventory/wastage/${takeaway2.id}`)).json().status).toBe('PENDING');
    await saveRecipe(f.menu.pizza.large, [recipeLine(chicken.id, '0.18'), recipeLine(rice.id, '0.25'), recipeLine(box.id, '1', ['DELIVERY', 'TAKEAWAY'])]);
  });
});

describe('count cover, below zero, costs (D-6, D-7, D-8)', () => {
  it('a count still open that counted the item after the entry refuses the approval (409); cancelled -> the approval moves stock', async () => {
    const entry = await created('Keeper', { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '0.5', reason: 'SPOILED' });
    const count = (await h.ok('Owner', 'POST', '/api/inventory/counts', { location_id: f.store.id, item_ids: [rice.id] })).json();
    const line = count.lines.find((l: Json) => l.item_id === rice.id);
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: line.id, counted_quantity: '7' }] }, 200);
    const before = await balance(rice.id, f.store.id);
    for (const step of ['COUNTING', 'SUBMITTED']) {
      const refused = await decide('Owner', entry.id, { decision: 'APPROVE' });
      expect([refused.statusCode, refused.json().error], step).toEqual([409, 'WASTAGE_COUNT_OPEN']);
      expect(refused.json().message).toMatch(/after the count is finalised or cancelled/);
      if (step === 'COUNTING') await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
    }
    const pending = (await h.ok('Owner', 'GET', `/api/inventory/wastage/${entry.id}`)).json();
    expect([pending.status, pending.lines[0].covered_by_count]).toEqual(['PENDING', null]);
    expect(await h.count('SELECT count(*) AS n FROM wastage_line WHERE wastage_id = $1', [entry.id])).toBe(0);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'Wastage test cancel' }, 200);
    const moved = await approved('Owner', entry.id);
    expect(moved.lines).toEqual([expect.objectContaining({ quantity_base: '0.5', covered_by_count: null })]);
    expect(Number(await balance(rice.id, f.store.id))).toBeCloseTo(Number(before) - 0.5, 6);
    expect((await h.ok('Owner', 'GET', `/api/inventory/wastage/${entry.id}`)).json().lines[0].covered_by_count).toBeNull();
  });

  it('a line cleared in an open count no longer holds the approval: it moves stock', async () => {
    const entry = await created('Keeper', { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '0.5', reason: 'SPOILED' });
    const count = (await h.ok('Owner', 'POST', '/api/inventory/counts', { location_id: f.store.id, item_ids: [rice.id] })).json();
    const line = count.lines.find((l: Json) => l.item_id === rice.id);
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: line.id, counted_quantity: '7' }] }, 200);
    expect((await decide('Owner', entry.id, { decision: 'APPROVE' })).json().error).toBe('WASTAGE_COUNT_OPEN');
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: line.id, counted_quantity: null }] }, 200);
    const before = await balance(rice.id, f.store.id);
    expect((await approved('Owner', entry.id)).lines[0].covered_by_count).toBeNull();
    expect(Number(await balance(rice.id, f.store.id))).toBeCloseTo(Number(before) - 0.5, 6);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/cancel`, { reason: 'Wastage test cancel' }, 200);
  });

  it('a finalised count that counted the item after the entry covers it: no movement, the line names the count; a later entry moves', async () => {
    const entry = await created('Keeper', { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '0.5', reason: 'SPOILED' });
    const count = (await h.ok('Owner', 'POST', '/api/inventory/counts', { location_id: f.store.id, item_ids: [rice.id] })).json();
    const line = count.lines.find((l: Json) => l.item_id === rice.id);
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: line.id, counted_quantity: '7' }] }, 200);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1, ...(await countErrorReasons(h.admin, count.id)) }, 200);
    const pending = (await h.ok('Owner', 'GET', `/api/inventory/wastage/${entry.id}`)).json();
    expect(pending.lines[0].covered_by_count).toEqual({ count_number: count.count_number });
    const before = await balance(rice.id, f.store.id);
    expect(before).toBe('7');
    const covered = await approved('Owner', entry.id);
    expect(covered.lines).toEqual([expect.objectContaining({ quantity_base: '0.5', covered_by_count: { count_number: count.count_number } })]);
    expect(await balance(rice.id, f.store.id)).toBe(before);
    expect(await h.count('SELECT count(*) AS n FROM wastage_line WHERE wastage_id = $1 AND stock_movement_id IS NULL AND covered_by_count_line_id IS NOT NULL', [entry.id])).toBe(1);
    const later = await created('Keeper', { kind: 'RAW', location_id: f.store.id, item_id: rice.id, quantity: '0.5', reason: 'SPOILED' });
    const moved = await approved('Owner', later.id);
    expect(moved.lines[0].covered_by_count).toBeNull();
    expect(Number(await balance(rice.id, f.store.id))).toBeCloseTo(Number(before) - 0.5, 6);
  });

  it('below zero is allowed (Q-2 default): rice at Pizza to −3', async () => {
    const row = await created('Owner', { kind: 'RAW', location_id: f.pizzaLoc.id, item_id: rice.id, quantity: '3', reason: 'SPOILED' });
    expect(row.status).toBe('APPROVED');
    expect(await balance(rice.id, f.pizzaLoc.id)).toBe('-3');
  });

  it('WIP from its batch recipe (Rs 725 / kg); WIP without one unpriced; nothing for a login without purchase.view / stock.view', async () => {
    const sauce = await created('Owner', { kind: 'WIP', location_id: f.upper.id, item_id: f.sauce.id, quantity: '0.2', reason: 'SPOILED' });
    expect(sauce.lines[0]).toMatchObject({ rate: '725.00', rate_source: 'BATCH_RECIPE', cost: '145.00' });
    expect(sauce.value).toBe('145.00');
    const dough = await created('Owner', { kind: 'WIP', location_id: f.upper.id, item_id: f.dough.id, quantity: '2', reason: 'SPOILED' });
    expect(dough).toMatchObject({ value: null, unpriced_lines: 1, lines: [{ rate: null, rate_source: null, cost: null }] });
    const keeperView = (await h.ok('Keeper', 'GET', `/api/inventory/wastage/${sauce.id}`)).json();
    expect(keeperView).not.toHaveProperty('value');
    expect(keeperView).not.toHaveProperty('unpriced_lines');
    expect(keeperView.lines[0]).not.toHaveProperty('cost');
    const pendingPreview = (await h.ok('Keeper', 'GET', `/api/inventory/wastage/preview?kind=RAW&location_id=${f.store.id}&item_id=${rice.id}&quantity=1`)).json();
    expect(pendingPreview).toEqual({ recipe: null, lines: [{ item: expect.objectContaining({ id: rice.id }), quantity_base: '1' }] });
    expect((await h.call('Cashier', 'GET', `/api/inventory/wastage/preview?kind=RAW&item_id=${rice.id}&quantity=1`)).json().error).toBe('FORBIDDEN');
  });
});

describe('lists, summary, export, scope (contract 1.7, 2)', () => {
  it('Kitchen scope: lists, detail and summary only for its kitchen set; another kitchen\'s entry is 404', async () => {
    const pizza = await created('Pizza', { kind: 'RAW', item_id: rice.id, quantity: '1', reason: 'SPOILED' });
    const upperList = (await h.ok('Upper', 'GET', '/api/inventory/wastage')).json() as Json[];
    expect(upperList.length).toBeGreaterThan(0);
    expect(upperList.every(r => [f.upper.id, f.freezer.id].includes(r.location.id))).toBe(true);
    expect((await h.call('Upper', 'GET', `/api/inventory/wastage/${pizza.id}`)).json().error).toBe('WASTAGE_NOT_FOUND');
    expect((await h.ok('Upper', 'GET', `/api/inventory/wastage?location_id=${f.store.id}`)).json()).toEqual([]);
    const ownerList = (await h.ok('Owner', 'GET', '/api/inventory/wastage')).json() as Json[];
    expect(ownerList.some(r => r.id === pizza.id)).toBe(true);
    const pizzaSummary = (await h.ok('Pizza', 'GET', '/api/inventory/wastage/summary')).json();
    // The Owner's approved rice at Pizza (below zero, above) and this pending one.
    expect(pizzaSummary).toMatchObject({ entries_today: 2, pending_count: 1, top_reason_week: 'SPOILED' });
    expect(pizzaSummary).not.toHaveProperty('value_today');
  });

  it('filters (status, kind, reason), paging by cursor, the cards and the CSV (Rs columns only with purchase.view)', async () => {
    const pending = (await h.ok('Owner', 'GET', '/api/inventory/wastage?status=PENDING')).json() as Json[];
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every(r => r.status === 'PENDING' && r.value_is_estimate === true)).toBe(true);
    const food = (await h.ok('Owner', 'GET', '/api/inventory/wastage?kind=FOOD')).json() as Json[];
    expect(food.every(r => r.kind === 'FOOD')).toBe(true);
    expect(((await h.ok('Owner', 'GET', '/api/inventory/wastage?reason=BURNT')).json() as Json[]).every(r => r.reason === 'BURNT')).toBe(true);
    const all = (await h.ok('Owner', 'GET', '/api/inventory/wastage?limit=200')).json() as Json[];
    const paged: Json[] = [];
    let cursor: string | undefined;
    do {
      const response = await h.ok('Owner', 'GET', `/api/inventory/wastage?limit=3${cursor ? `&cursor=${cursor}` : ''}`);
      paged.push(...response.json());
      cursor = response.headers['x-next-cursor'] as string | undefined;
    } while (cursor);
    expect(paged.map(r => r.id)).toEqual(all.map(r => r.id));
    expect(new Date(all[0]!.at).getTime()).toBeGreaterThanOrEqual(new Date(all.at(-1)!.at).getTime());
    const summary = (await h.ok('Owner', 'GET', '/api/inventory/wastage/summary')).json();
    const value = (await h.admin.query(`SELECT COALESCE(sum(l.cost), 0)::numeric(14,2)::text AS v FROM wastage_line l JOIN wastage_entry e ON e.id = l.wastage_id
      WHERE e.status = 'APPROVED' AND e.business_date = (now() AT TIME ZONE 'Asia/Karachi')::date`)).rows[0].v;
    expect(summary).toMatchObject({ value_today: value, pending_count: await h.count(`SELECT count(*) AS n FROM wastage_entry WHERE status = 'PENDING'`) });
    expect(summary.entries_today).toBe(await h.count(`SELECT count(*) AS n FROM wastage_entry WHERE status <> 'REJECTED'`));
    const csv = await h.ok('Owner', 'GET', '/api/inventory/wastage/export.csv');
    expect(csv.headers['content-type']).toContain('text/csv');
    const lines = csv.body.replace(/^\ufeff/, '').trim().split('\r\n');
    expect(lines[0]).toMatch(/,value,value_is_estimate$/);
    expect(lines).toHaveLength(all.length + 1);
    // Both times in Karachi time, as the database gives them; no UTC instant anywhere.
    const local = (await h.admin.query(`SELECT to_char(created_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS') AS at,
      to_char(decided_at AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD HH24:MI:SS') AS decided FROM wastage_entry WHERE status = 'APPROVED' LIMIT 1`)).rows[0];
    expect(lines.some(line => line.startsWith(`${local.at},`) && line.includes(`,${local.decided},`))).toBe(true);
    expect(csv.body).not.toMatch(/\dT\d\d:\d\d/);
    const keeperCsv = await h.ok('Keeper', 'GET', '/api/inventory/wastage/export.csv');
    expect(keeperCsv.body.split('\r\n')[0]).not.toContain('value');
    expect((await h.call('Owner', 'GET', '/api/inventory/wastage?date_from=2026-12-10&date_to=2026-12-01')).json().error).toBe('VALIDATION_ERROR');
    expect((await h.call('Cashier', 'GET', '/api/inventory/wastage')).json().error).toBe('FORBIDDEN');
  });

  it('the live stream carries WASTAGE rows to a Kitchen login of that kitchen only', async () => {
    const upper = await h.openStream(h.users.Upper!.token, 'WASTAGE');
    const pizza = await h.openStream(h.users.Pizza!.token, 'WASTAGE');
    try {
      const row = await created('Upper', { kind: 'RAW', item_id: rice.id, quantity: '0.1', reason: 'SPOILED' });
      const event = await upper.waitFor(e => e.event === 'data' && e.data.type === 'WASTAGE' && e.data.id === row.id);
      expect(event.data.fields).toMatchObject({ id: row.id, status: 'PENDING', location_ids: [f.upper.id] });
      await new Promise(resolve => setTimeout(resolve, 300));
      expect(pizza.data('WASTAGE').some(e => e.data.id === row.id)).toBe(false);
    } finally {
      upper.close();
      pizza.close();
    }
  });

  it('notifications: the approvers get the NEED (Open only), the writer does not; it resolves on the decision', async () => {
    const row = await created('Upper', { kind: 'RAW', item_id: rice.id, quantity: '0.2', reason: 'EXPIRED' });
    await f.drainOutbox();
    const notes = (await h.admin.query(
      `SELECT n.recipient_user_id, n.actions, n.link, n.title, n.body, n.payload, n.resolved_at FROM notification n WHERE n.entity_id = $1 AND n.event_type = 'wastage.approval_needed'`,
      [row.id])).rows;
    const recipients = notes.map((n: Json) => n.recipient_user_id);
    expect(recipients).toEqual(expect.arrayContaining([h.users.Owner!.id, h.users.Manager!.id]));
    expect(recipients).not.toContain(h.users.Upper!.id);
    expect(recipients).not.toContain(h.users.ManagerNoApprove!.id);
    expect(notes[0]).toMatchObject({ actions: [], link: `/stock/wastage?open=${row.id}` });
    expect(JSON.stringify(notes[0])).not.toMatch(/cost|value|note/);
    await approved('Manager', row.id);
    await f.drainOutbox();
    const open = await h.count(`SELECT count(*) AS n FROM notification WHERE entity_id = $1 AND event_type = 'wastage.approval_needed' AND resolved_at IS NULL`, [row.id]);
    expect(open).toBe(0);
  });
});
