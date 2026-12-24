import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * Mahir parity slice 4.6, stock adjustment (docs/engineering/mahir-4.6-adjustment-contract.md 7) through the real
 * routes on a real PostgreSQL schema as the runtime role: reasons (seed, Owner-only setup, rename before first use,
 * close, direction, note), at once against waiting by role, Kitchen / Store Keeper place, approve / reject, the
 * re-checks at approval, parallel decisions, idempotent retries, ledger rows and balances, below zero, Rs only with
 * item.cost.view, the old endpoint, old free-text rows, the three list views with CSV, and another branch.
 */
const h = createHarness('adj46');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BASE = '/api/inventory/stock-adjustments';
let rice: { id: string }; let sugar: { id: string }; let flour: { id: string }; let salt: { id: string };
let reasons: Record<string, string> = {};
let otherBranch: { location: string; item: string; reason: string };

const create = (who: string, body: Json, headers: Record<string, string> = key()) => h.call(who, 'POST', BASE, body, headers);
const approve = (who: string, id: string, headers: Record<string, string> = key()) => h.call(who, 'POST', `${BASE}/${id}/approve`, {}, headers);
const reject = (who: string, id: string, body: Json = { reason: 'Ginti dobara karo' }, headers: Record<string, string> = key()) =>
  h.call(who, 'POST', `${BASE}/${id}/reject`, body, headers);
async function created(who: string, body: Json): Promise<Json> {
  const response = await create(who, body);
  if (response.statusCode !== 201) throw new Error(`create: ${response.statusCode} ${response.body}`);
  return response.json();
}
const line = (item_id: string, direction: 'DOWN' | 'UP', quantity: string, reason: string, extra: Json = {}) =>
  ({ item_id, direction, quantity, reason_id: reasons[reason]!, ...extra });
const balance = async (itemId: string, locationId: string) => (await h.admin.query(
  'SELECT trim_scale(COALESCE(sum(quantity_delta), 0))::text AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [itemId, locationId])).rows[0].b as string;
const outbox = (type: string, id: string) => h.count('SELECT count(*) AS n FROM outbox_event WHERE event_type = $1 AND entity_id = $2', [type, id]);
const postings = (id: string) => h.count('SELECT count(*) AS n FROM stock_adjustment_posting WHERE adjustment_id = $1', [id]);
const raw = (name: string, extra: Json = {}, who = 'Owner', base = f.kg.name) => h.ok(who, 'POST', '/api/inventory/items',
  { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: base, brand: 'House', ...extra }).then(r => r.json() as { id: string });
const opening = (itemId: string, locationId: string, quantity: string, who = 'Owner') =>
  h.ok(who, 'POST', '/api/inventory/stock/opening', { item_id: itemId, location_id: locationId, quantity });
const error = (response: { statusCode: number; json: () => Json }) => [response.statusCode, response.json().error];

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  rice = await raw('Rice', { default_price: '50' });
  sugar = await raw('Sugar');
  flour = await raw('Flour');
  salt = await raw('Salt', { default_price: '10' });
  for (const [item, place, qty] of [[rice.id, f.store.id, '100'], [rice.id, f.upper.id, '10'], [sugar.id, f.store.id, '5'], [f.cheese.id, f.store.id, '20'],
    [f.chicken.id, f.upper.id, '5'], [salt.id, f.store.id, '40'], [salt.id, f.freezer.id, '3']] as const) await opening(item, place, qty);
  await h.addUser('KeeperAdjust', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT'], ['stock.adjust', 'GRANT']] });
  await h.addUser('Cashier', 'CASHIER');
  // Another branch with its own location, item, stock and reasons.
  await h.addUser('OwnerB', 'OWNER', { branch: 'branch-b' });
  const unit = (await h.ok('OwnerB', 'POST', '/api/inventory/uoms', { name: uniq('kgB'), unit_type: 'WEIGHT' })).json();
  await h.ok('OwnerB', 'POST', '/api/inventory/brands', { name: 'House' });
  const location = (await h.ok('OwnerB', 'POST', '/api/inventory/locations', { name: uniq('Store B'), location_type: 'STORE' })).json().id as string;
  const item = (await raw('Rice B', {}, 'OwnerB', unit.name)).id;
  await opening(item, location, '10', 'OwnerB');
  const listB = (await h.ok('OwnerB', 'GET', `${BASE}/reasons`)).json() as Json[];
  otherBranch = { location, item, reason: listB.find(r => r.name === 'Ginti mein kam nikla')!.id };
  const list = (await h.ok('Keeper', 'GET', `${BASE}/reasons`)).json() as Json[];
  reasons = Object.fromEntries(list.map(r => [r.name, r.id]));
}, 180_000);
afterAll(() => h.tearDown());

const SHORT = 'Ginti mein kam nikla'; const OVER = 'Ginti mein zyada nikla'; const FOUND = 'Purana maal mil gaya'; const OTHER = 'Doosri wajah';
const STAFF = 'Staff ka khana';

describe('reasons (contract 1.1, acceptance 1, 6)', () => {
  it('13 seeded reasons per branch, in order; "Doosri wajah" is for both directions with a note; readable with either code, not without', async () => {
    const list = (await h.ok('Upper', 'GET', `${BASE}/reasons`)).json() as Json[];
    expect(list).toHaveLength(13);
    expect(list.map(r => r.name).slice(0, 2)).toEqual([SHORT, 'Gum ho gaya / chori']);
    expect(list.filter(r => r.direction === 'DOWN')).toHaveLength(7);
    expect(list.filter(r => r.direction === 'UP')).toHaveLength(5);
    expect(list.at(-1)).toMatchObject({ name: OTHER, direction: 'BOTH', note_required: true, active: true, seeded: true, used_count: 0 });
    expect(Object.keys(list[0]!).sort()).toEqual(['active', 'can_close', 'direction', 'id', 'name', 'note_required', 'seeded', 'sort_order', 'used_count']);
    expect(list.filter(r => !r.can_close).map(r => r.name)).toEqual([OTHER]);
    expect(error(await h.call('Cashier', 'GET', `${BASE}/reasons`))).toEqual([403, 'FORBIDDEN']);
    // The other branch has its own 13 (other ids); a second read seeds nothing more.
    const other = (await h.ok('OwnerB', 'GET', `${BASE}/reasons`)).json() as Json[];
    expect(other).toHaveLength(13);
    expect(other.map(r => r.id)).not.toContain(reasons[SHORT]);
    expect(await h.count(`SELECT count(*) AS n FROM stock_adjustment_reason_audit WHERE action = 'SEED'`)).toBe(26);
  });

  it('only the Owner sets reasons up: add, name taken, reserved name, rename before first use, in use, close / open, OTHER fixed, other branch', async () => {
    for (const who of ['Manager', 'Keeper', 'Upper']) {
      expect(error(await h.call(who, 'POST', `${BASE}/reasons`, { name: 'Test', direction: 'DOWN' }))).toEqual([403, 'FORBIDDEN']);
      expect(error(await h.call(who, 'PATCH', `${BASE}/reasons/${reasons[SHORT]}`, { active: false }))).toEqual([403, 'FORBIDDEN']);
    }
    const added = (await h.ok('Owner', 'POST', `${BASE}/reasons`, { name: '  Chooha kha gaya ', direction: 'DOWN' })).json();
    expect(added).toMatchObject({ name: 'Chooha kha gaya', direction: 'DOWN', note_required: false, active: true, seeded: false, used_count: 0 });
    expect(error(await h.call('Owner', 'POST', `${BASE}/reasons`, { name: 'chooha KHA gaya', direction: 'UP' }))).toEqual([409, 'ADJUSTMENT_REASON_NAME_TAKEN']);
    expect(error(await h.call('Owner', 'POST', `${BASE}/reasons`, { name: 'Stock count CNT-000001', direction: 'UP' }))).toEqual([400, 'RESERVED_REASON']);
    expect(error(await h.call('Owner', 'POST', `${BASE}/reasons`, { name: 'x', direction: 'SIDEWAYS' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, {}))).toEqual([400, 'VALIDATION_ERROR']);
    // Before the first use everything may change.
    const renamed = (await h.ok('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, { name: 'Choohay ne kharab kiya', direction: 'BOTH', note_required: true, sort_order: 5 })).json();
    expect(renamed).toMatchObject({ name: 'Choohay ne kharab kiya', direction: 'BOTH', note_required: true, sort_order: 5 });
    expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, { name: OTHER }))).toEqual([409, 'ADJUSTMENT_REASON_NAME_TAKEN']);
    // Direction and the note rule are enforced on a line.
    reasons.Chooha = added.id;
    expect(error(await create('Owner', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', 'Chooha')] }))).toEqual([409, 'ADJUSTMENT_NOTE_REQUIRED']);
    expect(error(await create('Owner', { location_id: f.store.id, lines: [line(salt.id, 'UP', '1', SHORT)] }))).toEqual([409, 'ADJUSTMENT_REASON_DIRECTION']);
    expect(error(await create('Owner', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', OTHER, { note: '   ' })] }))).toEqual([409, 'ADJUSTMENT_NOTE_REQUIRED']);
    // First use: from now on name, direction and note rule stay; closing and the order may still change.
    const used = await created('Owner', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', 'Chooha', { note: 'Bori phati hui' })] });
    expect(used.lines[0]).toMatchObject({ reason: { id: added.id, name: 'Choohay ne kharab kiya' }, note: 'Bori phati hui' });
    for (const change of [{ name: 'Naya naam' }, { direction: 'DOWN' }, { note_required: false }]) {
      expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, change))).toEqual([409, 'ADJUSTMENT_REASON_IN_USE']);
    }
    const closed = (await h.ok('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, { active: false, sort_order: 7, name: 'Choohay ne kharab kiya' })).json();
    expect(closed).toMatchObject({ active: false, sort_order: 7, used_count: 1 });
    // A closed reason is not offered and not accepted for a new line; the old line keeps it.
    expect(((await h.ok('Keeper', 'GET', `${BASE}/reasons`)).json() as Json[]).map(r => r.id)).not.toContain(added.id);
    expect(((await h.ok('Keeper', 'GET', `${BASE}/reasons?include_closed=true`)).json() as Json[]).map(r => r.id)).toContain(added.id);
    expect(error(await create('Owner', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', 'Chooha', { note: 'x' })] }))).toEqual([409, 'ADJUSTMENT_REASON_CLOSED']);
    expect((await h.ok('Owner', 'GET', `${BASE}/${used.id}`)).json().lines[0].reason.name).toBe('Choohay ne kharab kiya');
    // "Doosri wajah" keeps both directions and its note; another branch's reason is not found.
    expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${reasons[OTHER]}`, { direction: 'DOWN' }))).toEqual([409, 'ADJUSTMENT_REASON_OTHER_FIXED']);
    expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${reasons[OTHER]}`, { note_required: false }))).toEqual([409, 'ADJUSTMENT_REASON_OTHER_FIXED']);
    // It can never be closed (the old endpoint writes with it); its order may change.
    expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${reasons[OTHER]}`, { active: false }))).toEqual([409, 'ADJUSTMENT_REASON_OTHER_FIXED']);
    expect((await h.ok('Owner', 'PATCH', `${BASE}/reasons/${reasons[OTHER]}`, { active: true, sort_order: 130 })).json()).toMatchObject({ active: true, can_close: false });
    expect(error(await h.call('OwnerB', 'PATCH', `${BASE}/reasons/${added.id}`, { active: true }))).toEqual([404, 'ADJUSTMENT_REASON_NOT_FOUND']);
    expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${randomUUID()}`, { active: true }))).toEqual([404, 'ADJUSTMENT_REASON_NOT_FOUND']);
    // The database wrote the audit rows (CREATE + 2 UPDATE), with the Owner as actor.
    const audit = (await h.admin.query('SELECT action, actor_role FROM stock_adjustment_reason_audit WHERE reason_id = $1 ORDER BY occurred_at', [added.id])).rows;
    expect(audit).toEqual([{ action: 'CREATE', actor_role: 'OWNER' }, { action: 'UPDATE', actor_role: 'OWNER' }, { action: 'UPDATE', actor_role: 'OWNER' }]);
  });
});

describe('at once: Owner / Manager holding stock.adjust (acceptance 2)', () => {
  let doc: Json;
  it('n lines -> n ledger rows, balances, the decision, Rs = quantity x unit cost at posting; the average cost does not change; no notification', async () => {
    const costBefore = await h.count('SELECT count(*) AS n FROM item_cost_history');
    const response = await create('Owner', { location_id: f.store.id, lines: [
      line(rice.id, 'DOWN', '2.5', SHORT), line(f.cheese.id, 'UP', '1', FOUND, { pack_variant_id: f.cheeseBlock }),
      line(sugar.id, 'DOWN', '1', OTHER, { note: 'Chai ke liye' }), line(rice.id, 'UP', '0.5', OVER, { note: null }),
    ] });
    expect(response.statusCode).toBe(201);
    doc = response.json();
    expect(doc).toMatchObject({
      number: expect.stringMatching(/^ADJ-\d{6}$/), status: 'POSTED', location: { id: f.store.id, name: f.store.name }, can_decide: false,
      created_by: { id: h.users.Owner!.id, role: 'OWNER' }, decision: { decided_by: { id: h.users.Owner!.id, role: 'OWNER' }, reason: null },
      total_down: '125.00', total_up: '25.00',
      lines: [
        { line_no: 1, item: { id: rice.id }, unit: f.kg.name, direction: 'DOWN', quantity: '2.5', quantity_base: '2.5', reason: { id: reasons[SHORT], name: SHORT },
          note: null, value: '125.00', value_estimated: false, balance_after: '97.5' },
        { line_no: 2, item: { id: f.cheese.id }, unit: expect.stringMatching(/ of 2 /), base_unit: f.kg.name, direction: 'UP', quantity: '1', quantity_base: '2',
          value: null, value_estimated: false, balance_after: '22' },
        { line_no: 3, item: { id: sugar.id }, direction: 'DOWN', note: 'Chai ke liye', value: null, balance_after: '4' },
        { line_no: 4, item: { id: rice.id }, direction: 'UP', value: '25.00', balance_after: '98' },
      ],
    });
    expect(doc.business_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(doc.lines[0]).not.toHaveProperty('stock_now');
    // Ledger: one ADJUSTMENT row per line with the reason text (D-8), each the posting of its line, audited by the decider.
    const ledger = (await h.admin.query(
      `SELECT l.line_no, sm.movement_type, trim_scale(sm.quantity_delta)::text AS delta, sm.reason, p.cost_source, a.actor_id, a.actor_role
       FROM stock_adjustment_posting p JOIN stock_adjustment_line l ON l.id = p.line_id JOIN stock_movement sm ON sm.id = p.stock_movement_id
       JOIN stock_movement_audit a ON a.stock_movement_id = sm.id WHERE p.adjustment_id = $1 ORDER BY l.line_no`, [doc.id])).rows;
    expect(ledger).toEqual([
      { line_no: 1, movement_type: 'ADJUSTMENT', delta: '-2.5', reason: SHORT, cost_source: 'DEFAULT', actor_id: h.users.Owner!.id, actor_role: 'OWNER' },
      { line_no: 2, movement_type: 'ADJUSTMENT', delta: '2', reason: FOUND, cost_source: null, actor_id: h.users.Owner!.id, actor_role: 'OWNER' },
      { line_no: 3, movement_type: 'ADJUSTMENT', delta: '-1', reason: `${OTHER}: Chai ke liye`, cost_source: null, actor_id: h.users.Owner!.id, actor_role: 'OWNER' },
      { line_no: 4, movement_type: 'ADJUSTMENT', delta: '0.5', reason: OVER, cost_source: 'DEFAULT', actor_id: h.users.Owner!.id, actor_role: 'OWNER' },
    ]);
    expect([await balance(rice.id, f.store.id), await balance(f.cheese.id, f.store.id), await balance(sugar.id, f.store.id)]).toEqual(['98', '22', '4']);
    expect(await h.count('SELECT count(*) AS n FROM item_cost_history')).toBe(costBefore);
    expect(await outbox('stock.adjustment_approval_needed', doc.id)).toBe(0);
    // Live STOCK_POSITION of every moved pair (the existing hook).
    expect(await h.count(`SELECT count(*) AS n FROM data_change WHERE entity_type = 'STOCK_POSITION' AND entity_key = ANY($1::text[])`,
      [[rice.id, f.cheese.id, sugar.id].map(id => `${id}:${f.store.id}`)])).toBeGreaterThanOrEqual(3);
    // The ledger read names the document, reason and note.
    const rows = (await h.ok('Owner', 'GET', `/api/inventory/stock/movements?item_id=${sugar.id}&location_id=${f.store.id}`)).json() as Json[];
    expect(rows[0]).toMatchObject({ movement_type: 'ADJUSTMENT', reason: `${OTHER}: Chai ke liye`,
      adjustment: { id: doc.id, number: doc.number, reason_name: OTHER, note: 'Chai ke liye' } });
    expect(rows.at(-1)).toMatchObject({ movement_type: 'OPENING', adjustment: null });
  });

  it('a Manager counts at once too; Rs and balances only with item.cost.view / stock.view (acceptance 2)', async () => {
    const mine = await created('Manager', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '2', STAFF)] });
    expect(mine).toMatchObject({ status: 'POSTED', decision: { decided_by: { role: 'MANAGER' } }, total_down: '20.00', total_up: null });
    // The Store Keeper holds neither item.cost.view nor stock.view.
    const seen = (await h.ok('Keeper', 'GET', `${BASE}/${doc.id}`)).json();
    expect(seen).toMatchObject({ id: doc.id, status: 'POSTED', can_decide: false });
    for (const hidden of ['total_down', 'total_up']) expect(seen).not.toHaveProperty(hidden);
    for (const hidden of ['value', 'value_estimated', 'balance_after', 'stock_now', 'stock_after']) expect(seen.lines[0]).not.toHaveProperty(hidden);
    expect(JSON.stringify((await h.ok('Keeper', 'GET', `${BASE}/summary`)).json())).not.toMatch(/value/);
    expect(JSON.stringify((await h.ok('Keeper', 'GET', `${BASE}/lines`)).json())).not.toMatch(/"value|balance_after/);
  });

  it('below zero and first stock exactly as before (D-1): the whole document is refused with the failing lines', async () => {
    const before = await h.count('SELECT count(*) AS n FROM stock_adjustment');
    const numberBefore = await h.count(`SELECT COALESCE(max(last_number), 0) AS n FROM inventory_doc_counter WHERE doc_kind = 'STOCK_ADJUSTMENT' AND branch_id = 'branch-main'`);
    const below = await create('Owner', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', SHORT), line(sugar.id, 'DOWN', '4.000001', SHORT)] });
    expect([below.statusCode, below.json().error, below.json().line_nos]).toEqual([409, 'NEGATIVE_BALANCE', [2]]);
    // Lines of one item add up in line order: 4 is there, 3 + 2 is not.
    const sum = await create('Owner', { location_id: f.store.id, lines: [line(sugar.id, 'DOWN', '3', SHORT), line(sugar.id, 'DOWN', '2', STAFF)] });
    expect([sum.statusCode, sum.json().error, sum.json().line_nos]).toEqual([409, 'NEGATIVE_BALANCE', [2]]);
    const first = await create('Owner', { location_id: f.store.id, lines: [line(flour.id, 'UP', '1', OVER), line(salt.id, 'DOWN', '1', SHORT)] });
    expect([first.statusCode, first.json().error, first.json().line_nos]).toEqual([409, 'OPENING_REQUIRED', [1]]);
    // Nothing was kept and no number was used (no gap).
    expect(await h.count('SELECT count(*) AS n FROM stock_adjustment')).toBe(before);
    expect(await h.count(`SELECT COALESCE(max(last_number), 0) AS n FROM inventory_doc_counter WHERE doc_kind = 'STOCK_ADJUSTMENT' AND branch_id = 'branch-main'`)).toBe(numberBefore);
    expect(await balance(salt.id, f.store.id)).toBe('37');
    // Exactly to zero is allowed; UP is always allowed.
    expect((await created('Owner', { location_id: f.store.id, lines: [line(sugar.id, 'DOWN', '4', SHORT), line(sugar.id, 'UP', '6', OVER)] })).status).toBe('POSTED');
    expect(await balance(sugar.id, f.store.id)).toBe('6');
  });

  it('validation and references: lines 1 … 100, quantities, notes, unknown / inactive / foreign references, packs, Idempotency-Key', async () => {
    const one = line(salt.id, 'DOWN', '1', SHORT);
    const refusals: [Json, number, string][] = [
      [{ location_id: f.store.id, lines: [] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: Array.from({ length: 101 }, () => one) }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [{ ...one, quantity: '0' }] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [{ ...one, quantity: 1 }] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [{ ...one, quantity: '100000.5' }] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [{ ...one, direction: 'BOTH' }] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [{ ...one, note: 'x'.repeat(501) }] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [{ ...one, note: `a ${String.fromCodePoint(0x2067)} b` }] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [{ ...one, extra: 1 }] }, 400, 'VALIDATION_ERROR'],
      [{ location_id: f.store.id, lines: [one], status: 'POSTED' }, 400, 'VALIDATION_ERROR'],
      [{ location_id: randomUUID(), lines: [one] }, 404, 'LOCATION_NOT_FOUND'],
      [{ location_id: f.store.id, lines: [one, { ...one, item_id: randomUUID() }] }, 404, 'ITEM_NOT_FOUND'],
      [{ location_id: f.store.id, lines: [{ ...one, reason_id: randomUUID() }] }, 404, 'ADJUSTMENT_REASON_NOT_FOUND'],
      [{ location_id: f.store.id, lines: [{ ...one, item_id: f.retired.id }] }, 409, 'ITEM_INACTIVE'],
      [{ location_id: f.store.id, lines: [{ ...one, pack_variant_id: f.cheeseBlock }] }, 409, 'ADJUSTMENT_PACK_INVALID'],
    ];
    for (const [body, status, code] of refusals) expect({ code, got: error(await create('Owner', body)) }).toEqual({ code, got: [status, code] });
    expect(error(await h.call('Owner', 'POST', BASE, { location_id: f.store.id, lines: [one] }))).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    expect(error(await create('Cashier', { location_id: f.store.id, lines: [one] }))).toEqual([403, 'FORBIDDEN']);
    expect(error(await h.call('Owner', 'GET', `${BASE}/${randomUUID()}`))).toEqual([404, 'ADJUSTMENT_NOT_FOUND']);
    expect(error(await h.call('Owner', 'GET', `${BASE}/not-an-id`))).toEqual([404, 'ADJUSTMENT_NOT_FOUND']);
  });
});

describe('write for approval (PKQ-192, acceptance 3, 4)', () => {
  it('Store Keeper at a store and Kitchen at its kitchen / freezer: PENDING, no stock change, one NEED event; wrong place 404', async () => {
    const keeper = await created('Keeper', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '3', SHORT), line(rice.id, 'UP', '1', OVER)] });
    expect(keeper).toMatchObject({ status: 'PENDING', decision: null, can_decide: false, created_by: { id: h.users.Keeper!.id, role: 'STORE_KEEPER' } });
    expect(keeper.lines[0]).not.toHaveProperty('value');
    expect([await balance(salt.id, f.store.id), await postings(keeper.id)]).toEqual(['37', 0]);
    expect(await outbox('stock.adjustment_approval_needed', keeper.id)).toBe(1);
    const event = (await h.admin.query(`SELECT facts, location_id, entity_type FROM outbox_event WHERE event_type = 'stock.adjustment_approval_needed' AND entity_id = $1`, [keeper.id])).rows[0];
    expect(event).toMatchObject({ location_id: f.store.id, entity_type: 'STOCK_ADJUSTMENT', facts: { adjustment_number: keeper.number, line_count: 2 } });
    expect(Object.keys(event.facts).sort()).toEqual(['adjustment_id', 'adjustment_number', 'line_count', 'location_name', 'written_by_name']);
    const kitchen = await created('Upper', { location_id: f.upper.id, lines: [line(rice.id, 'DOWN', '1', STAFF)] });
    expect(kitchen).toMatchObject({ status: 'PENDING', location: { id: f.upper.id }, created_by: { role: 'KITCHEN' } });
    expect((await created('Upper', { location_id: f.freezer.id, lines: [line(salt.id, 'DOWN', '1', SHORT)] })).status).toBe('PENDING');
    // The approver sees today's cost marked as an estimate, and stock now -> after.
    const seen = (await h.ok('Manager', 'GET', `${BASE}/${keeper.id}`)).json();
    expect(seen).toMatchObject({ can_decide: true, total_down: '30.00', total_up: '50.00', lines: [
      { value: '30.00', value_estimated: true, stock_now: '37', stock_after: '34' }, { value: '50.00', value_estimated: true, stock_now: '98', stock_after: '99' }] });
    expect(seen.lines[0]).not.toHaveProperty('balance_after');
    // D-5: a Kitchen login elsewhere, a Store Keeper at a kitchen or a kitchen freezer.
    for (const [who, place] of [['Upper', f.store.id], ['Upper', f.lower.id], ['Keeper', f.upper.id], ['Keeper', f.freezer.id]] as const) {
      expect({ who, place, got: error(await create(who, { location_id: place, lines: [line(salt.id, 'UP', '1', OVER)] })) })
        .toEqual({ who, place, got: [404, 'LOCATION_NOT_FOUND'] });
    }
    // A Kitchen login reads only its kitchen's documents; a Store Keeper sees the branch's.
    expect(error(await h.call('Upper', 'GET', `${BASE}/${keeper.id}`))).toEqual([404, 'ADJUSTMENT_NOT_FOUND']);
    expect((await h.ok('Upper', 'GET', `${BASE}/${kitchen.id}`)).json().id).toBe(kitchen.id);
    const upperList = (await h.ok('Upper', 'GET', BASE)).json() as Json[];
    expect(upperList.length).toBeGreaterThanOrEqual(2);
    expect(upperList.every(row => [f.upper.id, f.freezer.id].includes(row.location.id))).toBe(true);
    expect(((await h.ok('Upper', 'GET', `${BASE}/lines`)).json() as Json[]).every(row => [f.upper.id, f.freezer.id].includes(row.location.id))).toBe(true);
    expect((await h.ok('Pizza', 'GET', BASE)).json()).toEqual([]);
    expect(error(await h.call('Upper', 'GET', `${BASE}?location_id=${f.store.id}`))).toEqual([200, undefined]);
    expect((await h.ok('Upper', 'GET', `${BASE}?location_id=${f.store.id}`)).json()).toEqual([]);
    expect(((await h.ok('Keeper', 'GET', BASE)).json() as Json[]).map(row => row.id)).toEqual(expect.arrayContaining([keeper.id, kitchen.id]));
  });

  it('D-4: a login that is not Owner / Manager but holds stock.adjust writes a waiting document, cannot decide, and gets 403 on the old endpoint', async () => {
    const waiting = await created('KeeperAdjust', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', SHORT)] });
    expect(waiting).toMatchObject({ status: 'PENDING', can_decide: false });
    expect(error(await approve('KeeperAdjust', waiting.id))).toEqual([403, 'ADJUSTMENT_DECIDER_NOT_MANAGER']);
    expect(error(await reject('KeeperAdjust', waiting.id))).toEqual([403, 'ADJUSTMENT_DECIDER_NOT_MANAGER']);
    expect(error(await h.call('KeeperAdjust', 'POST', '/api/inventory/stock/adjustments',
      { item_id: salt.id, location_id: f.store.id, quantity_delta: '-1', reason: 'Test' }))).toEqual([403, 'ADJUSTMENT_DECIDER_NOT_MANAGER']);
    // Without stock.adjust nobody decides.
    expect(error(await approve('Keeper', waiting.id))).toEqual([403, 'FORBIDDEN']);
    expect(error(await reject('Upper', waiting.id))).toEqual([403, 'FORBIDDEN']);
    expect([await balance(salt.id, f.store.id), await postings(waiting.id)]).toEqual(['37', 0]);
    expect((await h.call('Owner', 'POST', `${BASE}/${waiting.id}/reject`, { reason: 'Test khatam' }, key())).statusCode).toBe(200);
  });

  it('approve: stock changes once, by the decider; reject needs a reason and changes nothing; decided once; notification resolved', async () => {
    const doc = await created('Keeper', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '2', SHORT), line(salt.id, 'UP', '0.5', OVER)] });
    await f.drainOutbox();
    const notes = (await h.admin.query(
      `SELECT recipient_user_id, actions, link, title, body, payload FROM notification WHERE entity_id = $1 AND event_type = 'stock.adjustment_approval_needed'`, [doc.id])).rows;
    const recipients = notes.map((n: Json) => n.recipient_user_id);
    expect(recipients).toEqual(expect.arrayContaining([h.users.Owner!.id, h.users.Manager!.id]));
    expect(recipients).not.toContain(h.users.Keeper!.id);
    expect(recipients).not.toContain(h.users.Upper!.id);
    // A login that holds stock.adjust but cannot decide (not Owner / Manager) is not told.
    expect(recipients).not.toContain(h.users.KeeperAdjust!.id);
    expect(notes[0]).toMatchObject({ actions: [], link: `/stock/adjustments?open=${doc.id}`, title: `Stock adjustment to approve: ${doc.number}` });
    expect(JSON.stringify(notes[0])).not.toMatch(/value|note|quantity|Salt/);
    const before = await balance(salt.id, f.store.id);
    const done = await approve('Manager', doc.id);
    expect(done.statusCode).toBe(200);
    expect(done.json()).toMatchObject({ status: 'POSTED', created_by: { role: 'STORE_KEEPER' }, decision: { decided_by: { id: h.users.Manager!.id, role: 'MANAGER' }, reason: null },
      total_down: '20.00', total_up: '5.00', lines: [{ value: '20.00', value_estimated: false, balance_after: '35' }, { balance_after: '35.5' }] });
    expect([before, await balance(salt.id, f.store.id), await postings(doc.id)]).toEqual(['37', '35.5', 2]);
    const actors = (await h.admin.query(`SELECT DISTINCT a.actor_id, a.actor_role FROM stock_adjustment_posting p JOIN stock_movement_audit a ON a.stock_movement_id = p.stock_movement_id
      WHERE p.adjustment_id = $1`, [doc.id])).rows;
    expect(actors).toEqual([{ actor_id: h.users.Manager!.id, actor_role: 'MANAGER' }]);
    expect(await outbox('stock.adjustment_approval_resolved', doc.id)).toBe(1);
    await f.drainOutbox();
    expect(await h.count(`SELECT count(*) AS n FROM notification WHERE entity_id = $1 AND event_type = 'stock.adjustment_approval_needed' AND resolved_at IS NULL`, [doc.id])).toBe(0);
    // Decided once.
    const again = await approve('Owner', doc.id);
    expect([again.statusCode, again.json().error, again.json().current?.status]).toEqual([409, 'ADJUSTMENT_ALREADY_DECIDED', 'POSTED']);
    expect(error(await reject('Owner', doc.id))).toEqual([409, 'ADJUSTMENT_ALREADY_DECIDED']);
    expect(await balance(salt.id, f.store.id)).toBe('35.5');
    // Reject: a reason of 3 … 200 characters; nothing moves.
    const second = await created('Upper', { location_id: f.upper.id, lines: [line(rice.id, 'DOWN', '4', SHORT)] });
    for (const body of [{}, { reason: 'no' }, { reason: '   ' }, { reason: 'x'.repeat(201) }, { reason: 'theek nahi', extra: 1 }]) {
      expect(error(await reject('Manager', second.id, body))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(error(await h.call('Manager', 'POST', `${BASE}/${second.id}/approve`, { reason: 'x' }, key()))).toEqual([400, 'VALIDATION_ERROR']);
    const rejected = await reject('Owner', second.id, { reason: ' Ginti dobara karo ' });
    expect(rejected.json()).toMatchObject({ status: 'REJECTED', decision: { decided_by: { role: 'OWNER' }, reason: 'Ginti dobara karo' }, can_decide: false,
      lines: [{ value: '200.00', value_estimated: true }] });
    expect([await balance(rice.id, f.upper.id), await postings(second.id)]).toEqual(['10', 0]);
    expect(error(await approve('Manager', second.id))).toEqual([409, 'ADJUSTMENT_ALREADY_DECIDED']);
    expect(error(await approve('Manager', randomUUID()))).toEqual([404, 'ADJUSTMENT_NOT_FOUND']);
  });

  it('D-3: the stock rules are checked at approval; a failed approval leaves it PENDING with nothing posted (acceptance 5)', async () => {
    const doc = await created('Upper', { location_id: f.upper.id, lines: [line(rice.id, 'UP', '1', OVER), line(rice.id, 'DOWN', '8', SHORT)] });
    // Stock moves meanwhile: 10 -> 2.
    await created('Owner', { location_id: f.upper.id, lines: [line(rice.id, 'DOWN', '8', STAFF)] });
    const short = await approve('Manager', doc.id);
    expect([short.statusCode, short.json().error, short.json().line_nos]).toEqual([409, 'NEGATIVE_BALANCE', [2]]);
    expect([(await h.ok('Manager', 'GET', `${BASE}/${doc.id}`)).json().status, await postings(doc.id), await balance(rice.id, f.upper.id)]).toEqual(['PENDING', 0, '2']);
    expect(await outbox('stock.adjustment_approval_resolved', doc.id)).toBe(0);
    // Fixed (stock back), a reason closed after writing does not stop it; an item switched off does.
    await created('Owner', { location_id: f.upper.id, lines: [line(rice.id, 'UP', '8', OVER)] });
    await h.ok('Owner', 'PATCH', `${BASE}/reasons/${reasons[SHORT]}`, { active: false });
    await h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [rice.id]);
    const off = await approve('Manager', doc.id);
    expect([off.statusCode, off.json().error, off.json().line_nos]).toEqual([409, 'ITEM_INACTIVE', [1, 2]]);
    await h.admin.query('UPDATE item_master SET active = true WHERE id = $1', [rice.id]);
    expect((await approve('Manager', doc.id)).json()).toMatchObject({ status: 'POSTED', lines: [{ balance_after: '11' }, { balance_after: '3', reason: { name: SHORT } }] });
    await h.ok('Owner', 'PATCH', `${BASE}/reasons/${reasons[SHORT]}`, { active: true });
    // No stock history: a waiting document is accepted, its approval is not.
    const first = await created('Keeper', { location_id: f.store.id, lines: [line(flour.id, 'UP', '2', FOUND)] });
    const refused = await approve('Owner', first.id);
    expect([refused.statusCode, refused.json().error, refused.json().line_nos]).toEqual([409, 'OPENING_REQUIRED', [1]]);
    await opening(flour.id, f.store.id, '1');
    expect((await approve('Owner', first.id)).json().lines[0]).toMatchObject({ balance_after: '3', value: null });
    // A location switched off before the approval.
    const place = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Chhota store'), location_type: 'STORE' })).json().id as string;
    await opening(salt.id, place, '5');
    const there = await created('Keeper', { location_id: place, lines: [line(salt.id, 'DOWN', '1', SHORT)] });
    await h.admin.query('UPDATE stock_location SET active = false WHERE id = $1', [place]);
    expect(error(await approve('Owner', there.id))).toEqual([409, 'LOCATION_INACTIVE']);
    expect(error(await create('Owner', { location_id: place, lines: [line(salt.id, 'DOWN', '1', SHORT)] }))).toEqual([409, 'LOCATION_INACTIVE']);
    expect((await reject('Owner', there.id)).json().status).toBe('REJECTED');
  });

  it('D-7: a Kitchen login writes UP for an item that needs kitchen approval; it counts by the Owner / Manager approval', async () => {
    const doc = await created('Upper', { location_id: f.upper.id, lines: [line(f.chicken.id, 'UP', '2', OVER)] });
    expect(doc.status).toBe('PENDING');
    expect((await approve('Manager', doc.id)).json().status).toBe('POSTED');
    expect(await balance(f.chicken.id, f.upper.id)).toBe('7');
  });

  it('two parallel decisions: exactly one wins, the other 409; stock moves at most once', async () => {
    for (let round = 0; round < 3; round += 1) {
      const doc = await created('Keeper', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', SHORT)] });
      const before = await balance(salt.id, f.store.id);
      const results = await Promise.all(round === 0 ? [approve('Manager', doc.id), approve('Owner', doc.id)]
        : round === 1 ? [approve('Manager', doc.id), reject('Owner', doc.id)] : [reject('Owner2', doc.id), approve('Owner', doc.id), approve('Manager', doc.id)]);
      const codes = results.map(r => r.statusCode).sort();
      expect(codes).toEqual(round === 2 ? [200, 409, 409] : [200, 409]);
      expect(results.filter(r => r.statusCode === 409).every(r => r.json().error === 'ADJUSTMENT_ALREADY_DECIDED')).toBe(true);
      const winner = results.find(r => r.statusCode === 200)!.json();
      const moved = winner.status === 'POSTED' ? 1 : 0;
      expect([await postings(doc.id), await h.count('SELECT count(*) AS n FROM stock_adjustment_decision WHERE adjustment_id = $1', [doc.id])]).toEqual([moved, 1]);
      expect(Number(before) - Number(await balance(salt.id, f.store.id))).toBe(moved);
    }
  });
});

describe('idempotent retries and numbers (acceptance 7)', () => {
  it('the same Idempotency-Key gives the same document (200, replay), another body 409; decisions alike; numbers have no gap', async () => {
    const headers = key();
    const body = { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', STAFF)] };
    const first = await create('Owner', body, headers);
    const again = await create('Owner', body, headers);
    expect([first.statusCode, again.statusCode, again.headers['idempotent-replay']]).toEqual([201, 200, 'true']);
    expect(again.json()).toMatchObject({ id: first.json().id, number: first.json().number, status: 'POSTED' });
    expect(await h.count('SELECT count(*) AS n FROM stock_adjustment_posting WHERE adjustment_id = $1', [first.json().id])).toBe(1);
    expect(error(await create('Owner', { ...body, lines: [line(salt.id, 'DOWN', '2', STAFF)] }, headers))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    // Two requests with one key at the same time: one document.
    const racing = key();
    const pair = await Promise.all([create('Keeper', body, racing), create('Keeper', body, racing)]);
    expect(pair.map(r => r.statusCode).sort()).toEqual([200, 201]);
    expect(pair[0]!.json().id).toBe(pair[1]!.json().id);
    // A decision's retry.
    const decide = key();
    const waiting = pair[0]!.json();
    const approved = await approve('Manager', waiting.id, decide);
    const replay = await approve('Manager', waiting.id, decide);
    expect([approved.statusCode, replay.statusCode, replay.headers['idempotent-replay'], replay.json().status]).toEqual([200, 200, 'true', 'POSTED']);
    expect(await postings(waiting.id)).toBe(1);
    const other = await created('Keeper', body);
    expect(error(await approve('Manager', other.id, decide))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect(error(await reject('Manager', waiting.id, { reason: 'Ghalat hai' }, decide))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect((await reject('Manager', other.id)).statusCode).toBe(200);
    // Per branch 1 … n without a gap (refused documents used no number); the other branch counts from 1.
    const numbers = (await h.admin.query(`SELECT adjustment_number::int AS n FROM stock_adjustment WHERE branch_id = 'branch-main' ORDER BY adjustment_number`)).rows.map((r: Json) => r.n);
    expect(numbers).toEqual(numbers.map((_: number, index: number) => index + 1));
    const b = await created('OwnerB', { location_id: otherBranch.location, lines: [{ item_id: otherBranch.item, direction: 'DOWN', quantity: '1', reason_id: otherBranch.reason }] });
    expect(b).toMatchObject({ number: 'ADJ-000001', status: 'POSTED' });
  });
});

describe('another branch (acceptance 4) and no change path (acceptance 8)', () => {
  it("another branch's location, item, reason and document are refused or not found", async () => {
    const mine = { item_id: salt.id, direction: 'DOWN', quantity: '1', reason_id: reasons[SHORT] };
    const theirs = { item_id: otherBranch.item, direction: 'DOWN', quantity: '1', reason_id: otherBranch.reason };
    expect(error(await create('Owner', { location_id: otherBranch.location, lines: [mine] }))).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(error(await create('Owner', { location_id: f.store.id, lines: [{ ...mine, item_id: otherBranch.item }] }))).toEqual([404, 'ITEM_NOT_FOUND']);
    expect(error(await create('Owner', { location_id: f.store.id, lines: [{ ...mine, reason_id: otherBranch.reason }] }))).toEqual([404, 'ADJUSTMENT_REASON_NOT_FOUND']);
    expect(error(await create('OwnerB', { location_id: f.store.id, lines: [theirs] }))).toEqual([404, 'LOCATION_NOT_FOUND']);
    const waiting = await created('Keeper', { location_id: f.store.id, lines: [line(salt.id, 'DOWN', '1', SHORT)] });
    expect(error(await h.call('OwnerB', 'GET', `${BASE}/${waiting.id}`))).toEqual([404, 'ADJUSTMENT_NOT_FOUND']);
    expect(error(await approve('OwnerB', waiting.id))).toEqual([404, 'ADJUSTMENT_NOT_FOUND']);
    expect(error(await reject('OwnerB', waiting.id))).toEqual([404, 'ADJUSTMENT_NOT_FOUND']);
    const listB = (await h.ok('OwnerB', 'GET', BASE)).json() as Json[];
    expect(listB.every(row => row.location.id === otherBranch.location)).toBe(true);
    expect(((await h.ok('OwnerB', 'GET', `${BASE}/lines`)).json() as Json[]).every(row => row.location.id === otherBranch.location)).toBe(true);
    expect((await h.ok('OwnerB', 'GET', `${BASE}/summary`)).json().pending_count).toBe(0);
    expect((await reject('Owner', waiting.id)).statusCode).toBe(200);
    // The database refuses the same for a line written past the API (the runtime role).
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      const id = randomUUID();
      await client.query('INSERT INTO stock_adjustment (id, branch_id, location_id, line_count, created_by) VALUES ($1, $2, $3, 1, $4)',
        [id, 'branch-main', f.store.id, h.users.Owner!.id]);
      await expect(client.query(
        `INSERT INTO stock_adjustment_line (id, branch_id, adjustment_id, line_no, item_id, direction, quantity, reason_id) VALUES ($1, 'branch-main', $2, 1, $3, 'DOWN', 1, $4)`,
        [randomUUID(), id, otherBranch.item, reasons[SHORT]])).rejects.toThrow(/item of its branch/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('documents, lines, decisions and postings cannot be changed or deleted (runtime role and owner role); a free ADJUSTMENT row is refused', async () => {
    for (const table of ['stock_adjustment', 'stock_adjustment_line', 'stock_adjustment_decision', 'stock_adjustment_posting']) {
      await expect(h.runtime.query(`DELETE FROM ${table}`)).rejects.toThrow(/permission denied/);
      await expect(h.runtime.query(`UPDATE ${table} SET branch_id = branch_id`)).rejects.toThrow(/permission denied/);
      await expect(h.admin.query(`DELETE FROM ${table}`)).rejects.toThrow();
      await expect(h.admin.query(`UPDATE ${table} SET branch_id = branch_id`)).rejects.toThrow();
    }
    await expect(h.runtime.query('DELETE FROM stock_adjustment_reason')).rejects.toThrow(/permission denied/);
    await expect(h.admin.query('DELETE FROM stock_adjustment_reason')).rejects.toThrow();
    // A posting names a ledger row written in its own transaction: an older row (here the opening) is never one.
    const waiting = await created('Keeper', { location_id: f.store.id, lines: [line(salt.id, 'UP', '40', OVER)] });
    const lineId = (await h.admin.query('SELECT id FROM stock_adjustment_line WHERE adjustment_id = $1', [waiting.id])).rows[0].id as string;
    const oldRow = (await h.admin.query(`SELECT id FROM stock_movement WHERE item_id = $1 AND location_id = $2 AND movement_type = 'OPENING'`, [salt.id, f.store.id])).rows[0].id as string;
    await expect(h.runtime.query('INSERT INTO stock_adjustment_posting (line_id, stock_movement_id) VALUES ($1, $2)', [lineId, oldRow]))
      .rejects.toThrow(/ADJUSTMENT_POSTING_OLD_MOVEMENT/);
    expect((await reject('Owner', waiting.id)).statusCode).toBe(200);
    // Contract 4: an ADJUSTMENT movement that is not the posting of an approved line fails at commit, whoever writes it.
    await expect(h.admin.query(
      `INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason) VALUES ($1, $2, $3, 'ADJUSTMENT', 1, 'Free text')`,
      [randomUUID(), salt.id, f.store.id])).rejects.toThrow(/ADJUSTMENT_NOT_LINKED/);
  });
});

describe('old endpoint and old rows (acceptance 1, 9)', () => {
  it('POST /stock/adjustments keeps its body and answer, writes a one-line document at once; the ledger text is the free text', async () => {
    const before = await balance(salt.id, f.store.id);
    const response = await h.call('Manager', 'POST', '/api/inventory/stock/adjustments',
      { item_id: salt.id, location_id: f.store.id, quantity_delta: '-1.5', reason: '  Bori gir gayi  ' });
    expect(response.statusCode).toBe(201);
    const saved = response.json();
    expect(saved).toMatchObject({ item_id: salt.id, location_id: f.store.id, movement_type: 'ADJUSTMENT', quantity_delta: '-1.500000', reason: 'Bori gir gayi',
      adjustment_id: expect.any(String), adjustment_number: expect.stringMatching(/^ADJ-\d{6}$/) });
    expect(Object.keys(saved).sort()).toEqual(['adjustment_id', 'adjustment_number', 'balance_after', 'created_at', 'id', 'item_id', 'location_id',
      'movement_type', 'quantity_delta', 'reason']);
    expect(Number(saved.balance_after)).toBe(Number(before) - 1.5);
    const doc = (await h.ok('Owner', 'GET', `${BASE}/${saved.adjustment_id}`)).json();
    expect(doc).toMatchObject({ number: saved.adjustment_number, status: 'POSTED', created_by: { role: 'MANAGER' }, decision: { decided_by: { role: 'MANAGER' } },
      lines: [{ direction: 'DOWN', quantity: '1.5', reason: { id: reasons[OTHER], name: OTHER }, note: 'Bori gir gayi', value: '15.00' }] });
    const up = await h.ok('Owner', 'POST', '/api/inventory/stock/adjustments', { item_id: salt.id, location_id: f.store.id, quantity_delta: '2', reason: 'Mil gaya' });
    expect(up.json()).toMatchObject({ quantity_delta: '2.000000', reason: 'Mil gaya' });
    // Its rules as before.
    const old = (body: Json) => h.call('Owner', 'POST', '/api/inventory/stock/adjustments', body);
    expect(error(await old({ item_id: salt.id, location_id: f.store.id, quantity_delta: '1', reason: 'Stock count CNT-000001' }))).toEqual([400, 'RESERVED_REASON']);
    expect(error(await old({ item_id: salt.id, location_id: f.store.id, quantity_delta: '1', reason: `x ${String.fromCodePoint(0x202e)} y` }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(error(await old({ item_id: salt.id, location_id: f.store.id, quantity_delta: '-1000', reason: 'x' }))).toEqual([409, 'NEGATIVE_BALANCE']);
    expect(error(await old({ item_id: flour.id, location_id: f.upper.id, quantity_delta: '1', reason: 'x' }))).toEqual([409, 'OPENING_REQUIRED']);
    expect(error(await old({ item_id: randomUUID(), location_id: f.store.id, quantity_delta: '1', reason: 'x' }))).toEqual([404, 'NOT_FOUND']);
    expect(error(await old({ item_id: f.retired.id, location_id: f.store.id, quantity_delta: '1', reason: 'x' }))).toEqual([409, 'ITEM_INACTIVE']);
    expect(error(await h.call('Keeper', 'POST', '/api/inventory/stock/adjustments',
      { item_id: salt.id, location_id: f.store.id, quantity_delta: '1', reason: 'x' }))).toEqual([403, 'FORBIDDEN']);
  });

  it('a ledger ADJUSTMENT row written before 4.6 stays readable: its text is the reason, it is not a document', async () => {
    // Stands for a row written before migration 202612310440 (the new trigger never checks old rows): written with the
    // trigger off inside one transaction of the schema owner, as only a database before the upgrade could hold it.
    const oldId = randomUUID();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE stock_movement DISABLE TRIGGER stock_movement_adjustment_linked');
      await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at)
        VALUES ($1, $2, $3, 'ADJUSTMENT', -0.25, 'Purana hisaab theek kiya', now() - interval '1 minute')`, [oldId, sugar.id, f.store.id]);
      await client.query('ALTER TABLE stock_movement ENABLE TRIGGER stock_movement_adjustment_linked');
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const lines = (await h.ok('Owner', 'GET', `${BASE}/lines?item_id=${sugar.id}`)).json() as Json[];
    const old = lines.find(row => row.id === oldId)!;
    expect(old).toMatchObject({ document: null, reason: null, reason_text: 'Purana hisaab theek kiya', note: null, direction: 'DOWN', quantity: '0.25',
      quantity_base: '0.25', unit: f.kg.name, location: { id: f.store.id }, item: { id: sugar.id }, value: null, value_estimated: false });
    expect(old).not.toHaveProperty('balance_after');
    // Not a document; not among a reason's lines; POSTED for the status filter.
    expect(((await h.ok('Owner', 'GET', `${BASE}?item_id=${sugar.id}`)).json() as Json[]).some(row => row.id === oldId)).toBe(false);
    expect(((await h.ok('Owner', 'GET', `${BASE}/lines?item_id=${sugar.id}&reason_id=${reasons[SHORT]}`)).json() as Json[]).some(row => row.id === oldId)).toBe(false);
    expect(((await h.ok('Owner', 'GET', `${BASE}/lines?item_id=${sugar.id}&status=POSTED`)).json() as Json[]).some(row => row.id === oldId)).toBe(true);
    expect(((await h.ok('Owner', 'GET', `${BASE}/lines?item_id=${sugar.id}&status=PENDING`)).json() as Json[]).some(row => row.id === oldId)).toBe(false);
    const summary = (await h.ok('Owner', 'GET', `${BASE}/summary?item_id=${sugar.id}`)).json();
    expect(summary.by_reason.find((row: Json) => row.reason_id === null)).toMatchObject({ name: 'Purani entry', direction: 'DOWN', lines: 1,
      quantity_by_unit: [{ unit: f.kg.name, quantity: '0.25' }], value: null });
    const ledger = (await h.ok('Owner', 'GET', `/api/inventory/stock/movements?item_id=${sugar.id}&location_id=${f.store.id}`)).json() as Json[];
    expect(ledger.find(row => row.id === oldId)).toMatchObject({ reason: 'Purana hisaab theek kiya', adjustment: null });
  });
});

describe('lists, summary and CSV (contract 1.4, 5)', () => {
  it('documents: filters (status, location, reason, item, dates) and paging by cursor', async () => {
    const all = (await h.ok('Owner', 'GET', `${BASE}?limit=500`)).json() as Json[];
    expect(all.length).toBeGreaterThan(10);
    expect(all.map(row => row.number)).toEqual([...all.map(row => row.number)].sort().reverse());
    for (const status of ['PENDING', 'POSTED', 'REJECTED']) {
      const rows = (await h.ok('Owner', 'GET', `${BASE}?status=${status}&limit=500`)).json() as Json[];
      expect(rows.map(row => row.id)).toEqual(all.filter(row => row.status === status).map(row => row.id));
    }
    const atUpper = (await h.ok('Owner', 'GET', `${BASE}?location_id=${f.upper.id}`)).json() as Json[];
    expect(atUpper.map(row => row.id)).toEqual(all.filter(row => row.location.id === f.upper.id).map(row => row.id));
    const byReason = (await h.ok('Owner', 'GET', `${BASE}?reason_id=${reasons[STAFF]}`)).json() as Json[];
    expect(byReason.map(row => row.id)).toEqual(all.filter(row => row.lines.some((l: Json) => l.reason.id === reasons[STAFF])).map(row => row.id));
    const byItem = (await h.ok('Owner', 'GET', `${BASE}?item_id=${f.chicken.id}`)).json() as Json[];
    expect(byItem).toHaveLength(1);
    const today = all[0]!.business_date as string;
    expect(((await h.ok('Owner', 'GET', `${BASE}?date_from=${today}&date_to=${today}&limit=500`)).json() as Json[])).toHaveLength(all.length);
    expect((await h.ok('Owner', 'GET', `${BASE}?date_to=2026-01-01`)).json()).toEqual([]);
    expect(error(await h.call('Owner', 'GET', `${BASE}?date_from=2026-12-02&date_to=2026-12-01`))).toEqual([400, 'VALIDATION_ERROR']);
    expect(error(await h.call('Owner', 'GET', `${BASE}?status=DONE`))).toEqual([400, 'VALIDATION_ERROR']);
    // Paging: three pages of 2 equal the first six.
    const paged: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 3; page += 1) {
      const response = await h.ok('Owner', 'GET', `${BASE}?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      paged.push(...(response.json() as Json[]).map(row => row.id));
      cursor = response.headers['x-next-cursor'] as string;
      expect(cursor).toBeTruthy();
    }
    expect(paged).toEqual(all.slice(0, 6).map(row => row.id));
  });

  it('lines (per item): every line of every document in order, filters and paging; summary per reason with cards', async () => {
    const documents = (await h.ok('Owner', 'GET', `${BASE}?limit=500&item_id=${salt.id}`)).json() as Json[];
    const lines = (await h.ok('Owner', 'GET', `${BASE}/lines?limit=500&item_id=${salt.id}`)).json() as Json[];
    const expected = documents.flatMap(doc => doc.lines.filter((l: Json) => l.item.id === salt.id).map((l: Json) => `${doc.number}:${l.line_no}`));
    expect(lines.map(row => `${row.document.number}:${row.document.line_no}`)).toEqual(expected);
    expect(lines[0]).toMatchObject({ item: { id: salt.id }, base_unit: f.kg.name, document: { status: expect.any(String) }, reason_text: null });
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const response = await h.ok('Owner', 'GET', `${BASE}/lines?limit=4&item_id=${salt.id}${cursor ? `&cursor=${cursor}` : ''}`);
      paged.push(...(response.json() as Json[]).map(row => row.id));
      cursor = response.headers['x-next-cursor'] as string | undefined;
    } while (cursor);
    expect(paged).toEqual(lines.map(row => row.id));
    const pendingLines = (await h.ok('Owner', 'GET', `${BASE}/lines?status=PENDING&limit=500`)).json() as Json[];
    expect(pendingLines.every(row => row.document.status === 'PENDING' && row.value_estimated === true && !('balance_after' in row))).toBe(true);
    // Summary: the cards and one row per reason and direction, from posted lines only, equal to the lines view.
    const summary = (await h.ok('Owner', 'GET', `${BASE}/summary?item_id=${salt.id}`)).json();
    const posted = lines.filter(row => row.document.status === 'POSTED');
    // The three cards follow the page's filters: waiting documents with this item; all waiting ones without a filter; none in the past.
    const pendingOf = async (query: string) => ((await h.ok('Owner', 'GET', `${BASE}?status=PENDING&limit=500${query}`)).json() as Json[]).length;
    expect(summary.pending_count).toBe(await pendingOf(`&item_id=${salt.id}`));
    expect((await h.ok('Owner', 'GET', `${BASE}/summary`)).json().pending_count).toBe(await pendingOf(''));
    // Filtered summary (the page sends status, location, reason, item and dates in every view).
    const sum = async (query: string) => (await h.ok('Owner', 'GET', `${BASE}/summary?${query}`)).json() as Json;
    const postedLines = async (query: string) => ((await h.ok('Owner', 'GET', `${BASE}/lines?status=POSTED&limit=500&${query}`)).json() as Json[]);
    const today = lines[0]!.business_date as string;
    for (const query of [`location_id=${f.upper.id}`, `reason_id=${reasons[STAFF]}`, `item_id=${rice.id}&location_id=${f.store.id}`,
      `date_from=${today}&date_to=${today}&reason_id=${reasons[SHORT]}`]) {
      const got = await sum(query);
      const want = await postedLines(query);
      expect({ query, pending: got.pending_count, down: got.month.down.lines, up: got.month.up.lines, rows: got.by_reason.reduce((n: number, row: Json) => n + row.lines, 0) })
        .toEqual({ query, pending: await pendingOf(`&${query}`), down: want.filter(row => row.direction === 'DOWN').length,
          up: want.filter(row => row.direction === 'UP').length, rows: want.length });
      expect(Math.round(Number(got.month.down.value ?? 0) * 100)).toBe(want.filter(row => row.direction === 'DOWN').reduce((n, row) => n + Math.round(Number(row.value ?? 0) * 100), 0));
    }
    expect((await sum(`reason_id=${reasons[STAFF]}`)).by_reason.map((row: Json) => row.reason_id)).toEqual([reasons[STAFF]]);
    // Status: waiting figures only for PENDING, counted figures only for POSTED.
    const upperPending = await pendingOf(`&location_id=${f.upper.id}`);
    expect(await sum(`location_id=${f.upper.id}&status=PENDING`)).toMatchObject({ pending_count: upperPending, by_reason: [], month: { down: { lines: 0 }, up: { lines: 0 } } });
    const upperPosted = await sum(`location_id=${f.upper.id}&status=POSTED`);
    expect([upperPosted.pending_count, upperPosted.month.down.lines + upperPosted.month.up.lines]).toEqual([0, (await postedLines(`location_id=${f.upper.id}`)).length]);
    expect(await sum('status=REJECTED')).toMatchObject({ pending_count: 0, by_reason: [], month: { down: { lines: 0 }, up: { lines: 0 } } });
    // A Kitchen login: its kitchen only; without item.cost.view no Rs.
    expect((await h.ok('Upper', 'GET', `${BASE}/summary?status=PENDING`)).json().pending_count).toBe(
      ((await h.ok('Upper', 'GET', `${BASE}?status=PENDING&limit=500`)).json() as Json[]).length);
    expect(summary.period).toEqual({ date_from: expect.stringMatching(/-01$/), date_to: lines[0]!.business_date });
    expect(summary.month.down.lines).toBe(posted.filter(row => row.direction === 'DOWN').length);
    expect(summary.month.up.lines).toBe(posted.filter(row => row.direction === 'UP').length);
    const cents = (rows: Json[]) => rows.reduce((sum, row) => sum + Math.round(Number(row.value) * 100), 0);
    expect(Math.round(Number(summary.month.down.value) * 100)).toBe(cents(posted.filter(row => row.direction === 'DOWN')));
    const staff = summary.by_reason.find((row: Json) => row.reason_id === reasons[STAFF]);
    const staffLines = posted.filter(row => row.reason.id === reasons[STAFF]);
    expect(staff).toMatchObject({ name: STAFF, direction: 'DOWN', lines: staffLines.length, previous_month_value: null,
      quantity_by_unit: [{ unit: f.kg.name, quantity: String(staffLines.reduce((sum, row) => sum + Number(row.quantity_base), 0)) }] });
    expect(Math.round(Number(staff.value) * 100)).toBe(cents(staffLines));
    expect(summary.by_reason.reduce((sum: number, row: Json) => sum + row.lines, 0)).toBe(posted.length);
    // "Doosri wajah" has a row per direction (the old endpoint wrote both).
    expect(summary.by_reason.filter((row: Json) => row.reason_id === reasons[OTHER]).map((row: Json) => row.direction)).toEqual(['DOWN', 'UP']);
    // A range in the past is empty; next month shows this month as "previous".
    const past = (await h.ok('Owner', 'GET', `${BASE}/summary?date_from=2020-01-01&date_to=2020-01-31`)).json();
    expect(past).toMatchObject({ pending_count: 0, period: { date_from: '2020-01-01', date_to: '2020-01-31' }, by_reason: [],
      month: { down: { lines: 0, value: null }, up: { lines: 0, value: null } } });
    // The old free-text rows are one row per direction, named once.
    const all = (await h.ok('Owner', 'GET', `${BASE}/summary`)).json();
    expect(all.by_reason.filter((row: Json) => row.reason_id === null).map((row: Json) => row.name)).toEqual(['Purani entry']);
  });

  it('CSV: the three views, with Rs columns only for item.cost.view', async () => {
    const csv = async (who: string, view: string, extra = '') => {
      const response = await h.ok(who, 'GET', `${BASE}/export.csv?view=${view}${extra}`);
      expect(response.headers['content-type']).toMatch(/text\/csv/);
      return response.body.replace('\ufeff', '').trimEnd().split('\r\n');
    };
    const documents = await csv('Owner', 'documents');
    expect(documents[0]).toBe('number,status,business_date,created_at,location,lines,created_by,created_role,decided_by,decided_at,decision_reason,total_down,total_up,value_estimated');
    expect(documents.length - 1).toBe(((await h.ok('Owner', 'GET', `${BASE}?limit=500`)).json() as Json[]).length);
    expect((await csv('Owner', 'documents', '&status=REJECTED')).slice(1).every(row => row.includes(',REJECTED,') && !row.endsWith(',STORED'))).toBe(true);
    expect((await csv('Owner', 'documents', '&status=POSTED')).slice(1).every(row => !row.endsWith(',ESTIMATE'))).toBe(true);
    expect((await csv('Owner', 'documents', '&status=PENDING')).slice(1).some(row => row.endsWith(',ESTIMATE'))).toBe(true);
    const lines = await csv('Owner', 'lines', `&item_id=${sugar.id}`);
    expect(lines[0]).toBe('at,business_date,number,status,location,item_code,item,direction,quantity,unit,quantity_base,base_unit,reason,note,value,value_estimated');
    expect(lines.some(row => row.includes('Purana hisaab theek kiya'))).toBe(true);
    const byReason = await csv('Owner', 'reasons');
    expect(byReason[0]).toBe('reason,direction,lines,quantities,value,previous_month_value');
    expect(byReason.some(row => row.startsWith(`${STAFF},DOWN,`))).toBe(true);
    // Without item.cost.view: no Rs column.
    expect((await csv('Keeper', 'documents'))[0]).toBe('number,status,business_date,created_at,location,lines,created_by,created_role,decided_by,decided_at,decision_reason');
    expect((await csv('Keeper', 'lines'))[0]).not.toMatch(/value/);
    expect((await csv('Keeper', 'reasons'))[0]).toBe('reason,direction,lines,quantities');
    expect(error(await h.call('Owner', 'GET', `${BASE}/export.csv`))).toEqual([400, 'VALIDATION_ERROR']);
    expect(error(await h.call('Cashier', 'GET', `${BASE}/export.csv?view=lines`))).toEqual([403, 'FORBIDDEN']);
  });
});
