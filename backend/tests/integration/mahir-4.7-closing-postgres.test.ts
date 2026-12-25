import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays, karachiClock } from '../../src/inventory/domain/stock-count.js';
import { HIDDEN_FROM_COUNTER } from '../../src/inventory/domain/stock-count-view.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * Mahir parity slice 4.7, closing inventory and stock reconciliation (docs/engineering/mahir-4.7-closing-contract.md 7)
 * through the real routes on a real PostgreSQL schema as the runtime role (shipped runtime-grants.sql): the blind
 * counter, count type and business date (one DAILY per location per day, its race, the 12:00 rule as the database
 * runs it), reasons (seeded list, Owner-only setup, per line, required at posting), Rs stored at posting and never
 * changed, Kitchen scope, the daily count list, Din ka hisaab (= the stored values to the paisa, not-counted
 * locations), CSV formula-injection safety, branch isolation, no UPDATE / DELETE of history, and the PKQ-208 rule
 * for purchase demand text.
 */
const h = createHarness('close47');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BASE = '/api/inventory/counts';
const today = () => karachiClock(new Date()).today;
let reasons: Record<string, Json> = {};
const R = (code: string) => reasons[code]!.id as string;
const error = (response: { statusCode: number; json: () => Json }) => [response.statusCode, response.json().error];

/** Every key at any depth of a JSON value. */
function keysDeep(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach(v => keysDeep(v, into));
  else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) { into.add(k); keysDeep(v, into); }
  return into;
}
const leaked = (body: unknown) => [...keysDeep(body)].filter(k => (HIDDEN_FROM_COUNTER as readonly string[]).includes(k));

const location = async (name: string, type = 'STORE', parent?: string) =>
  (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq(name), location_type: type, ...(parent ? { parent_id: parent } : {}) })).json().id as string;
const item = async (name: string, extra: Json = {}) => (await h.ok('Owner', 'POST', '/api/inventory/items',
  { item_name: uniq(name), primary_item_type: 'RAW_MATERIAL', base_uom: f.kg.name, brand: 'House', ...extra })).json() as { id: string; item_name: string };
const opening = (itemId: string, locationId: string, quantity: string) =>
  h.ok('Owner', 'POST', '/api/inventory/stock/opening', { item_id: itemId, location_id: locationId, quantity });
const start = async (who: string, body: Json) => {
  const response = await h.call(who, 'POST', BASE, body);
  expect(response.statusCode, response.body).toBe(201);
  return response.json() as Json;
};
const enter = (who: string, count: Json, quantities: string[]) => h.ok(who, 'PUT', `${BASE}/${count.id}/entries`,
  { entries: count.lines.map((l: Json, i: number) => ({ line_id: l.id, counted_quantity: quantities[i] })) }, 200);
const submit = (who: string, id: string) => h.ok(who, 'POST', `${BASE}/${id}/submit`, {}, 200);
const view = async (who: string, id: string) => (await h.ok(who, 'GET', `${BASE}/${id}`)).json() as Json;
const balance = async (itemId: string, locationId: string) => (await h.admin.query(
  'SELECT trim_scale(COALESCE(sum(quantity_delta), 0))::text AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [itemId, locationId])).rows[0].b as string;
/** A one- or more-item count at a fresh store: opening `books`, counted `counted`, submitted. */
async function submitted(books: string[], counted: string[], options: { type?: string; itemExtra?: Json; who?: string } = {}) {
  const store = await location('Store');
  const items = [];
  for (const book of books) {
    const it = await item('Rice', options.itemExtra ?? { default_price: '50' });
    await opening(it.id, store, book);
    items.push(it);
  }
  const count = await start(options.who ?? 'Keeper', { location_id: store, item_ids: items.map(i => i.id), ...(options.type ? { count_type: options.type } : {}) });
  // Lines are ordered by item name; enter in the order of `items`.
  const ordered = { ...count, lines: items.map(i => count.lines.find((l: Json) => l.item_id === i.id)) };
  await enter(options.who ?? 'Keeper', ordered, counted);
  await submit(options.who ?? 'Keeper', count.id);
  return { store, items, count, lines: ordered.lines as Json };
}

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('ManagerNoCost', 'MANAGER', { overrides: [['item.cost.view', 'DENY']] });
  await h.addUser('KeeperFinaliser', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT'], ['count.finalise', 'GRANT']] });
  await h.addUser('OwnerB', 'OWNER', { branch: 'branch-b' });
  await h.addUser('Cashier', 'CASHIER');
  const list = (await h.ok('Manager', 'GET', `${BASE}/reasons`)).json() as Json[];
  const codes: Record<string, string> = {
    'Ginti ki ghalti': 'COUNT_ERROR', 'Wastage likhna reh gaya': 'WASTAGE_NOT_ENTERED', 'Recipe se kam laga': 'RECIPE_USED_LESS',
    'Pata nahi chala': 'NOT_KNOWN', 'Doosri wajah': 'OTHER', 'Chori / gum': 'THEFT_LOST',
  };
  reasons = Object.fromEntries(list.filter(r => codes[r.name]).map(r => [codes[r.name]!, r]));
}, 240000);
afterAll(() => h.tearDown());

describe('reasons (PKQ-203, D-5)', () => {
  it('10 seeded per branch in the owner order; Ginti ki ghalti and Pata nahi chala both ways; Doosri wajah both ways with a note, never closable', async () => {
    const list = (await h.ok('Keeper', 'GET', `${BASE}/reasons`)).json() as Json[];
    expect(list.map(r => [r.name, r.direction, r.note_required])).toEqual([
      ['Ginti ki ghalti', 'BOTH', false], ['Wastage likhna reh gaya', 'DOWN', false], ['Recipe se zyada laga', 'DOWN', false],
      ['Recipe se kam laga', 'UP', false], ['Staff ka khana likhna reh gaya', 'DOWN', false], ['Receiving / transfer likhna reh gaya', 'DOWN', false],
      ['Receiving / transfer do dafa ya ghalat', 'UP', false], ['Chori / gum', 'DOWN', false], ['Pata nahi chala', 'BOTH', false],
      ['Doosri wajah', 'BOTH', true]]);
    expect(Object.keys(list[0]!).sort()).toEqual(['active', 'can_close', 'can_rename', 'direction', 'id', 'name', 'note_required', 'seeded', 'sort_order',
      'used_count']);
    expect(list.at(-1)).toMatchObject({ seeded: true, can_close: false, active: true });
    expect(list.filter(r => r.can_close)).toHaveLength(9);
    expect(error(await h.call('Cashier', 'GET', `${BASE}/reasons`))).toEqual([403, 'FORBIDDEN']);
  });

  it('only the Owner sets them up (API and database); name taken; rename only before first use; OTHER fixed (API and CHECK); other branch not found', async () => {
    for (const who of ['Manager', 'Keeper']) {
      expect(error(await h.call(who, 'POST', `${BASE}/reasons`, { name: 'Test', direction: 'DOWN' }))).toEqual([403, 'FORBIDDEN']);
    }
    const added = (await h.ok('Owner', 'POST', `${BASE}/reasons`, { name: '  Chooha kha gaya ', direction: 'DOWN' })).json();
    expect(added).toMatchObject({ name: 'Chooha kha gaya', direction: 'DOWN', note_required: false, active: true, seeded: false, used_count: 0, can_close: true });
    expect(error(await h.call('Owner', 'POST', `${BASE}/reasons`, { name: 'CHOOHA kha GAYA', direction: 'UP' }))).toEqual([409, 'COUNT_REASON_NAME_TAKEN']);
    expect(error(await h.call('Owner', 'POST', `${BASE}/reasons`, { name: 'Ghost\u200b', direction: 'UP' }))).toEqual([400, 'VALIDATION_ERROR']);
    // The database refuses a Manager too (the owner-only guard), whatever the API does.
    const manager = h.users.Manager!.id;
    await expect(h.admin.query(`INSERT INTO stock_count_reason (id, branch_id, name, direction, created_by) VALUES ($1, 'branch-main', 'By manager', 'UP', $2)`,
      [randomUUID(), manager])).rejects.toThrow(/COUNT_REASON_OWNER_ONLY/);
    const renamed = (await h.ok('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, { name: 'Choohay ne khaya', direction: 'BOTH', sort_order: 95 }, 200)).json();
    expect(renamed).toMatchObject({ name: 'Choohay ne khaya', direction: 'BOTH', sort_order: 95 });
    // First use (a posted line): name, direction and note rule stay; close / open still allowed.
    const { count, lines } = await submitted(['10'], ['9']);
    await h.ok('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 1, reasons: [{ line_id: lines[0].id, reason_id: added.id }] }, 200);
    for (const change of [{ name: 'Naya naam' }, { direction: 'DOWN' }, { note_required: true }]) {
      expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, change))).toEqual([409, 'COUNT_REASON_IN_USE']);
    }
    const closed = (await h.ok('Owner', 'PATCH', `${BASE}/reasons/${added.id}`, { active: false }, 200)).json();
    expect(closed).toMatchObject({ active: false, used_count: 1 });
    expect(((await h.ok('Owner', 'GET', `${BASE}/reasons`)).json() as Json[]).some(r => r.id === added.id)).toBe(false);
    expect(((await h.ok('Owner', 'GET', `${BASE}/reasons?include_closed=true`)).json() as Json[]).some(r => r.id === added.id)).toBe(true);
    // The posted line keeps its (now closed) reason.
    expect((await view('Manager', count.id)).lines[0].reason).toEqual({ id: added.id, name: 'Choohay ne khaya', note: null });
    for (const change of [{ active: false }, { direction: 'DOWN' }, { note_required: false }]) {
      expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${R('OTHER')}`, change))).toEqual([409, 'COUNT_REASON_OTHER_FIXED']);
    }
    await expect(h.admin.query('UPDATE stock_count_reason SET active = false, updated_by = $2 WHERE id = $1', [R('OTHER'), h.users.Owner!.id]))
      .rejects.toThrow(/stock_count_reason_other_fixed/);
    const otherBranch = (await h.ok('OwnerB', 'GET', `${BASE}/reasons`)).json() as Json[];
    expect(otherBranch).toHaveLength(10);
    expect(otherBranch.some(r => r.id === added.id || r.id === R('OTHER'))).toBe(false);
    expect(error(await h.call('OwnerB', 'PATCH', `${BASE}/reasons/${added.id}`, { active: true }))).toEqual([404, 'COUNT_REASON_NOT_FOUND']);
  });
});

describe('type and business date (D-1 .. D-3, PKQ-207)', () => {
  it('the old start call makes a SURPRISE count for today; dates in the future, the day before yesterday and a surprise yesterday are refused (API and database)', async () => {
    const store = await location('Store');
    const rice = await item('Rice');
    await opening(rice.id, store, '5');
    const old = await start('Keeper', { location_id: store });
    expect(old).toMatchObject({ count_type: 'SURPRISE', business_date: today(), scope: 'ALL' });
    await h.ok('Manager', 'POST', `${BASE}/${old.id}/cancel`, { reason: 'Test only' }, 200);
    for (const body of [{ count_type: 'DAILY', business_date: addDays(today(), 1) }, { count_type: 'DAILY', business_date: addDays(today(), -2) },
      { count_type: 'SURPRISE', business_date: addDays(today(), -1) }, { business_date: addDays(today(), 1) }]) {
      expect(error(await h.call('Keeper', 'POST', BASE, { location_id: store, ...body }))).toEqual([400, 'COUNT_DATE_NOT_ALLOWED']);
    }
    // The database repeats the rule (its own clock), for a caller that skips the service.
    for (const [type, date] of [['DAILY', addDays(today(), 1)], ['DAILY', addDays(today(), -2)], ['SURPRISE', addDays(today(), -1)]] as const) {
      await expect(h.admin.query(`INSERT INTO stock_count (id, location_id, scope, started_by, count_type, business_date) VALUES ($1, $2, 'ALL', 'x', $3, $4)`,
        [randomUUID(), store, type, date])).rejects.toThrow(/COUNT_DATE_NOT_ALLOWED/);
    }
    // Yesterday's daily count: allowed while it is before 12:00 in Karachi (the run decides which side we are on).
    const beforeNoon = karachiClock(new Date()).seconds < 12 * 3600 - 60;
    const afterNoon = karachiClock(new Date()).seconds > 12 * 3600 + 60;
    const late = await h.call('Keeper', 'POST', BASE, { location_id: store, count_type: 'DAILY', business_date: addDays(today(), -1) });
    if (beforeNoon) {
      expect(late.statusCode, late.body).toBe(201);
      expect(late.json()).toMatchObject({ count_type: 'DAILY', business_date: addDays(today(), -1) });
      await h.ok('Manager', 'POST', `${BASE}/${late.json().id}/cancel`, { reason: 'Test only' }, 200);
    } else if (afterNoon) {
      expect(error(late)).toEqual([400, 'COUNT_DATE_NOT_ALLOWED']);
    }
    // Type and date never change (no grant for the runtime; the owner role is refused by the trigger).
    const open = await start('Keeper', { location_id: store });
    await expect(h.admin.query(`UPDATE stock_count SET business_date = business_date - 1 WHERE id = $1`, [open.id])).rejects.toThrow(/immutable/);
    await expect(h.admin.query(`UPDATE stock_count SET count_type = 'DAILY' WHERE id = $1`, [open.id])).rejects.toThrow(/immutable/);
    const runtime = await h.runtime.connect();
    try {
      await expect(runtime.query(`UPDATE stock_count SET count_type = 'DAILY' WHERE id = $1`, [open.id])).rejects.toThrow(/permission denied/);
    } finally { runtime.release(); }
    await h.ok('Manager', 'POST', `${BASE}/${open.id}/cancel`, { reason: 'Test only' }, 200);
  });

  it('one DAILY per location per day (API 409 and the unique index); a cancelled one frees the day; surprise counts any number, one open at a time', async () => {
    const store = await location('Store');
    const rice = await item('Rice');
    await opening(rice.id, store, '5');
    const first = await start('Keeper', { location_id: store, count_type: 'DAILY' });
    expect(first).toMatchObject({ count_type: 'DAILY', business_date: today() });
    expect(await h.call('Keeper', 'POST', BASE, { location_id: store, count_type: 'DAILY' }).then(r => [r.statusCode, r.json()]))
      .toEqual([409, expect.objectContaining({ error: 'DAILY_COUNT_EXISTS', count_id: first.id, count_number: first.count_number })]);
    expect(error(await h.call('Keeper', 'POST', BASE, { location_id: store, count_type: 'SURPRISE' }))).toEqual([409, 'COUNT_ALREADY_OPEN']);
    await enter('Keeper', first, ['5']);
    await submit('Keeper', first.id);
    await h.ok('Manager', 'POST', `${BASE}/${first.id}/finalise`, { round: 1 }, 200);
    // Posted: the day is taken; surprise counts go on.
    expect(error(await h.call('Keeper', 'POST', BASE, { location_id: store, count_type: 'DAILY' }))).toEqual([409, 'DAILY_COUNT_EXISTS']);
    for (let i = 0; i < 2; i += 1) {
      const surprise = await start('Keeper', { location_id: store, count_type: 'SURPRISE' });
      await h.ok('Manager', 'POST', `${BASE}/${surprise.id}/cancel`, { reason: 'Test only' }, 200);
    }
    // The database: a second daily count of the day is refused by stock_count_one_daily_per_day.
    await expect(h.admin.query(`INSERT INTO stock_count (id, location_id, scope, started_by, count_type) VALUES ($1, $2, 'ALL', 'x', 'DAILY')`,
      [randomUUID(), store])).rejects.toThrow(/stock_count_one_daily_per_day/);
    // A cancelled daily count frees the day.
    const other = await location('Store');
    await opening(rice.id, other, '1');
    const cancelled = await start('Keeper', { location_id: other, count_type: 'DAILY' });
    await h.ok('Manager', 'POST', `${BASE}/${cancelled.id}/cancel`, { reason: 'Wrong list' }, 200);
    const again = await start('Keeper', { location_id: other, count_type: 'DAILY' });
    await h.ok('Manager', 'POST', `${BASE}/${again.id}/cancel`, { reason: 'Test only' }, 200);
  });

  it('two DAILY starts at the same moment: one count, the other 409 DAILY_COUNT_EXISTS naming it', async () => {
    for (let i = 0; i < 3; i += 1) {
      const store = await location('Store');
      const rice = await item('Rice');
      await opening(rice.id, store, '5');
      const both = await Promise.all([1, 2].map(() => h.call('Keeper', 'POST', BASE, { location_id: store, count_type: 'DAILY' })));
      expect(both.map(r => r.statusCode).sort()).toEqual([201, 409]);
      const made = both.find(r => r.statusCode === 201)!.json();
      expect(both.find(r => r.statusCode === 409)!.json()).toMatchObject({ error: 'DAILY_COUNT_EXISTS', count_id: made.id });
      expect(await h.count(`SELECT count(*) AS n FROM stock_count WHERE location_id = $1`, [store])).toBe(1);
    }
  });

  it('list filters by type and business date; the summary values only for a finaliser with item.cost.view', async () => {
    const { count } = await submitted(['10'], ['8'], { type: 'DAILY' });
    const rows = (await h.ok('Manager', 'GET', `${BASE}?count_type=DAILY&business_date=${today()}`)).json() as Json[];
    expect(rows.find(r => r.id === count.id)).toMatchObject({ count_type: 'DAILY', business_date: today(), difference_line_count: 1,
      short_value: '-100.00', over_value: '0.00', value_estimated: true });
    expect(((await h.ok('Manager', 'GET', `${BASE}?count_type=SURPRISE`)).json() as Json[]).some(r => r.id === count.id)).toBe(false);
    expect(((await h.ok('Manager', 'GET', `${BASE}?date_from=${addDays(today(), 1)}&date_to=${addDays(today(), 2)}`)).json() as Json[])).toEqual([]);
    const noCost = ((await h.ok('ManagerNoCost', 'GET', BASE)).json() as Json[]).find(r => r.id === count.id)!;
    expect(Object.keys(noCost)).not.toEqual(expect.arrayContaining(['short_value']));
    expect(leaked((await h.ok('Keeper', 'GET', BASE)).json())).toEqual([]);
  });
});

describe('reconciliation: reasons per line, required at posting, Rs stored (D-6 .. D-8)', () => {
  it('posting without a reason: 409 COUNT_REASON_REQUIRED naming the lines, nothing written; then with reasons: one ADJUSTMENT per line, reason and Rs stored', async () => {
    const { store, items, count, lines } = await submitted(['10', '4', '7'], ['8', '4', '9']);
    const refused = await h.call('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 1 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('COUNT_REASON_REQUIRED');
    expect([...refused.json().line_ids].sort()).toEqual([lines[0].id, lines[2].id].sort());
    expect(await h.count(`SELECT count(*) AS n FROM stock_movement WHERE location_id = $1 AND movement_type = 'ADJUSTMENT'`, [store])).toBe(0);
    // Rules of the reason per line.
    const put = (body: Json) => h.call('Manager', 'PUT', `${BASE}/${count.id}/reasons`, body);
    expect(error(await put({ lines: [{ line_id: lines[1].id, reason_id: R('COUNT_ERROR') }] }))).toEqual([409, 'COUNT_REASON_NO_DIFFERENCE']);
    expect(error(await put({ lines: [{ line_id: lines[0].id, reason_id: R('RECIPE_USED_LESS') }] }))).toEqual([409, 'COUNT_REASON_DIRECTION']);
    expect(error(await put({ lines: [{ line_id: lines[2].id, reason_id: R('THEFT_LOST') }] }))).toEqual([409, 'COUNT_REASON_DIRECTION']);
    expect(error(await put({ lines: [{ line_id: lines[0].id, reason_id: R('OTHER') }] }))).toEqual([400, 'COUNT_REASON_NOTE_REQUIRED']);
    expect(error(await put({ lines: [{ line_id: lines[0].id, reason_id: R('OTHER'), note: ' \u200c ' }] }))).toEqual([400, 'COUNT_REASON_NOTE_REQUIRED']);
    expect(error(await put({ lines: [{ line_id: lines[0].id, reason_id: R('OTHER'), note: 'Bad\u202etext' }] }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(error(await put({ lines: [{ line_id: randomUUID(), reason_id: R('COUNT_ERROR') }] }))).toEqual([400, 'UNKNOWN_COUNT_LINE']);
    expect(error(await put({ lines: [{ line_id: lines[0].id, reason_id: randomUUID() }] }))).toEqual([404, 'COUNT_REASON_NOT_FOUND']);
    expect(error(await h.call('Keeper', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, reason_id: R('COUNT_ERROR') }] })))
      .toEqual([403, 'FORBIDDEN']);
    const saved = (await h.ok('Manager', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [
      { line_id: lines[0].id, reason_id: R('OTHER'), note: 'Bori phati hui thi' }, { line_id: lines[2].id, reason_id: R('RECIPE_USED_LESS') }] }, 200)).json();
    expect(saved.lines.find((l: Json) => l.id === lines[0].id)).toMatchObject({
      reason: { id: R('OTHER'), name: 'Doosri wajah', note: 'Bori phati hui thi' }, unit_cost: '50.000000', difference_value: '-100.00', value_estimated: true });
    expect(await h.count(`SELECT count(*) AS n FROM stock_count_audit WHERE stock_count_id = $1 AND action = 'SET_REASONS'`, [count.id])).toBe(1);
    // A changed draft while SUBMITTED; then posting.
    await h.ok('Manager', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, reason_id: R('WASTAGE_NOT_ENTERED') }] }, 200);
    const done = (await h.ok('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 1 }, 200)).json();
    expect(done.status).toBe('FINALISED');
    const stored = (await h.admin.query(`SELECT l.line_no, r.difference_quantity::text AS d, r.reason_id, r.reason_note, r.unit_cost::text AS u, r.cost_source,
        r.difference_value::text AS v, r.adjustment_movement_id IS NOT NULL AS moved
      FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id WHERE l.stock_count_id = $1 ORDER BY l.id = $2 DESC, l.id = $3 DESC`,
    [count.id, lines[0].id, lines[2].id])).rows;
    expect(stored.map(row => { delete row.line_no; return row; })).toEqual([
      { d: '-2.000000', reason_id: R('WASTAGE_NOT_ENTERED'), reason_note: null, u: '50.000000', cost_source: 'DEFAULT', v: '-100.00', moved: true },
      { d: '2.000000', reason_id: R('RECIPE_USED_LESS'), reason_note: null, u: '50.000000', cost_source: 'DEFAULT', v: '100.00', moved: true },
      { d: '0.000000', reason_id: null, reason_note: null, u: '50.000000', cost_source: 'DEFAULT', v: '0.00', moved: false },
    ]);
    const ledger = (await h.admin.query(`SELECT quantity_delta::text AS q, reason FROM stock_movement WHERE location_id = $1 AND movement_type = 'ADJUSTMENT' ORDER BY q`,
      [store])).rows;
    expect(ledger).toEqual([{ q: '-2.000000', reason: `Stock count ${count.count_number}` }, { q: '2.000000', reason: `Stock count ${count.count_number}` }]);
    expect(await balance(items[0]!.id, store)).toBe('8');
    // Frozen after posting: no change of a draft, no update or delete of a result or a reason (runtime and owner role).
    expect(error(await h.call('Manager', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, reason_id: R('COUNT_ERROR') }] })))
      .toEqual([409, 'COUNT_STATUS_CONFLICT']);
    const runtime = await h.runtime.connect();
    try {
      await expect(runtime.query('UPDATE stock_count_result SET difference_value = 1 WHERE stock_count_line_id = $1', [lines[0].id])).rejects.toThrow(/permission denied/);
      await expect(runtime.query('DELETE FROM stock_count_line_reason WHERE line_id = $1', [lines[0].id])).rejects.toThrow(/permission denied/);
      await expect(runtime.query('UPDATE stock_count_line_reason SET note = $2 WHERE line_id = $1', [lines[0].id, 'x'])).rejects.toThrow(/COUNT_STATUS_CONFLICT/);
      await expect(runtime.query('DELETE FROM stock_count_setup_audit')).rejects.toThrow(/permission denied/);
    } finally { runtime.release(); }
    await expect(h.admin.query('UPDATE stock_count_result SET difference_value = 1 WHERE stock_count_line_id = $1', [lines[0].id])).rejects.toThrow();
    await expect(h.admin.query('DELETE FROM stock_count_result WHERE stock_count_line_id = $1', [lines[0].id])).rejects.toThrow();
    await expect(h.admin.query('DELETE FROM stock_count_line_reason WHERE line_id = $1', [lines[0].id])).rejects.toThrow();
    await expect(h.admin.query('DELETE FROM stock_count_reason WHERE id = $1', [R('NOT_KNOWN')])).rejects.toThrow();
    // Every result written since 4.7 with a difference carries a reason (the CHECK).
    expect(await h.count(`SELECT count(*) AS n FROM stock_count_result WHERE cost_source IS NOT NULL AND difference_quantity <> 0 AND reason_id IS NULL`)).toBe(0);
  });

  it('the database refuses a result for a line with a difference but no reason (COUNT_REASON_REQUIRED), whoever writes it', async () => {
    const { count, lines } = await submitted(['10'], ['9']);
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      const movement = randomUUID();
      await client.query(`INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason)
        SELECT $1, l.item_id, sc.location_id, 'ADJUSTMENT', -1, 'Stock count ' || sc.count_number FROM stock_count_line l JOIN stock_count sc ON sc.id = l.stock_count_id
        WHERE l.id = $2`, [movement, lines[0].id]);
      await expect(client.query(`INSERT INTO stock_count_result (id, stock_count_line_id, counted_quantity, book_at_count, ledger_seq_at_count, book_at_finalise,
          difference_quantity, adjustment_movement_id)
        SELECT $1, id, counted_quantity, book_at_count, ledger_seq_at_count, book_at_count, -1, $3 FROM stock_count_line WHERE id = $2`,
      [randomUUID(), lines[0].id, movement])).rejects.toThrow(/COUNT_REASON_REQUIRED/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect((await view('Manager', count.id)).status).toBe('SUBMITTED');
  });

  it('Rs = round(difference x unit cost, 2) half away from zero, stored at posting and never changing; only with item.cost.view; waiting counts are an estimate', async () => {
    const { count, items, lines } = await submitted(['10'], ['8.995'], { itemExtra: { default_price: '3.33' } });
    const waiting = await view('Manager', count.id);
    expect(waiting.lines[0]).toMatchObject({ difference_quantity: '-1.005000', unit_cost: '3.330000', difference_value: '-3.35', value_estimated: true });
    const noCost = await view('ManagerNoCost', count.id);
    expect(Object.keys(noCost.lines[0])).not.toEqual(expect.arrayContaining(['unit_cost']));
    expect(Object.keys(noCost.lines[0]).filter(k => ['unit_cost', 'difference_value', 'value_estimated'].includes(k))).toEqual([]);
    expect(noCost.lines[0]).toMatchObject({ difference_quantity: '-1.005000', adjusted_since_count: false, reason: null });
    await h.ok('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 1, reasons: [{ line_id: lines[0].id, reason_id: R('NOT_KNOWN') }] }, 200);
    // The price changes later: the stored value does not.
    await h.ok('Owner', 'PATCH', `/api/inventory/items/${items[0]!.id}`, { default_price: '99' }, 200);
    const posted = await view('Manager', count.id);
    expect(posted.lines[0]).toMatchObject({ unit_cost: '3.330000', difference_value: '-3.35', value_estimated: false,
      reason: { id: R('NOT_KNOWN'), name: 'Pata nahi chala', note: null } });
    // An item without any cost: NONE, no value.
    const none = await submitted(['3'], ['2'], { itemExtra: {} });
    await h.ok('Manager', 'POST', `${BASE}/${none.count.id}/finalise`, { round: 1, reasons: [{ line_id: none.lines[0].id, reason_id: R('COUNT_ERROR') }] }, 200);
    expect((await h.admin.query(`SELECT cost_source, unit_cost, difference_value FROM stock_count_result WHERE stock_count_line_id = $1`, [none.lines[0].id])).rows[0])
      .toEqual({ cost_source: 'NONE', unit_cost: null, difference_value: null });
  });

  it('a recount keeps the draft; posting re-checks the direction (COUNT_REASON_DIRECTION) when the difference changed sides', async () => {
    const { count, lines } = await submitted(['10'], ['8']);
    await h.ok('Manager', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, reason_id: R('THEFT_LOST') }] }, 200);
    await h.ok('Manager', 'POST', `${BASE}/${count.id}/send-back`, { reason: 'Again', line_ids: [lines[0].id] }, 200);
    // COUNTING: no reason can be chosen.
    expect(error(await h.call('Manager', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, reason_id: R('COUNT_ERROR') }] })))
      .toEqual([409, 'COUNT_STATUS_CONFLICT']);
    await h.ok('Keeper', 'PUT', `${BASE}/${count.id}/entries`, { entries: [{ line_id: lines[0].id, counted_quantity: '12' }] }, 200);
    await submit('Keeper', count.id);
    expect((await view('Manager', count.id)).lines[0].reason).toMatchObject({ id: R('THEFT_LOST') });
    const refused = await h.call('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 2 });
    expect(refused.json()).toMatchObject({ error: 'COUNT_REASON_DIRECTION', line_ids: [lines[0].id] });
    await h.ok('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 2, reasons: [{ line_id: lines[0].id, reason_id: R('COUNT_ERROR') }] }, 200);
  });

  it('a reason closed after it was chosen stays: re-sent unchanged, a new note, posting with it in the body; only a NEW choice of it is refused', async () => {
    const reason = (await h.ok('Owner', 'POST', `${BASE}/reasons`, { name: uniq('Band hone wali'), direction: 'BOTH' })).json();
    const { count, lines } = await submitted(['10'], ['9']);
    const put = (body: Json) => h.call('Manager', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, ...body }] });
    expect((await put({ reason_id: reason.id })).statusCode).toBe(200);
    // Chosen on a waiting line: the reason keeps its name from now on (can_rename false), though nothing is posted yet.
    const listed = ((await h.ok('Owner', 'GET', `${BASE}/reasons`)).json() as Json[]).find(r => r.id === reason.id)!;
    expect(listed).toMatchObject({ used_count: 0, can_rename: false });
    expect(error(await h.call('Owner', 'PATCH', `${BASE}/reasons/${reason.id}`, { name: uniq('Naya naam') }))).toEqual([409, 'COUNT_REASON_IN_USE']);
    await h.ok('Owner', 'PATCH', `${BASE}/reasons/${reason.id}`, { active: false }, 200);
    // 1. the same reason again, unchanged; 2. the same reason with a new note: both kept.
    const same = await put({ reason_id: reason.id });
    expect(same.statusCode, same.body).toBe(200);
    const noted = await put({ reason_id: reason.id, note: 'Bori phati thi' });
    expect(noted.statusCode, noted.body).toBe(200);
    expect(noted.json().lines[0].reason).toEqual({ id: reason.id, name: reason.name, note: 'Bori phati thi' });
    // 3. a new choice of the closed reason (on another line, or back after changing away) is refused.
    const other = await submitted(['10'], ['9']);
    expect(error(await h.call('Manager', 'PUT', `${BASE}/${other.count.id}/reasons`, { lines: [{ line_id: other.lines[0].id, reason_id: reason.id }] })))
      .toEqual([409, 'COUNT_REASON_CLOSED']);
    const moved = await submitted(['10'], ['9']);
    const movedPut = (reasonId: string) => h.call('Manager', 'PUT', `${BASE}/${moved.count.id}/reasons`, { lines: [{ line_id: moved.lines[0].id, reason_id: reasonId }] });
    const reopened = (await h.ok('Owner', 'POST', `${BASE}/reasons`, { name: uniq('Kabhi kabhi'), direction: 'BOTH' })).json();
    expect((await movedPut(reopened.id)).statusCode).toBe(200);
    await h.ok('Owner', 'PATCH', `${BASE}/reasons/${reopened.id}`, { active: false }, 200);
    expect((await movedPut(R('COUNT_ERROR'))).statusCode).toBe(200);
    expect(error(await movedPut(reopened.id))).toEqual([409, 'COUNT_REASON_CLOSED']);
    // Posting with the closed reason sent again in the body (as the screen does), and without a body: both post.
    const posted = await h.call('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 1, reasons: [{ line_id: lines[0].id, reason_id: reason.id,
      note: 'Bori phati thi' }] });
    expect(posted.statusCode, posted.body).toBe(200);
    expect((await h.admin.query('SELECT reason_id, reason_note FROM stock_count_result WHERE stock_count_line_id = $1', [lines[0].id])).rows[0])
      .toEqual({ reason_id: reason.id, reason_note: 'Bori phati thi' });
    expect((await h.call('Manager', 'POST', `${BASE}/${moved.count.id}/finalise`, { round: 1 })).statusCode).toBe(200);
  });

  it('an adjustment posted while the count is open is flagged (adjusted_since_count) and listed with its ADJ- number (D-11)', async () => {
    const { store, items, count, lines } = await submitted(['10'], ['9']);
    const adjustmentReason = ((await h.ok('Owner', 'GET', '/api/inventory/stock-adjustments/reasons')).json() as Json[]).find(r => r.direction === 'DOWN')!;
    const adjustment = (await h.ok('Owner', 'POST', '/api/inventory/stock-adjustments', { location_id: store,
      lines: [{ item_id: items[0]!.id, direction: 'DOWN', quantity: '1', reason_id: adjustmentReason.id }] }, 201, key())).json();
    const review = await view('Manager', count.id);
    expect(review.lines[0]).toMatchObject({ adjusted_since_count: true, moved_since_count: '-1.000000' });
    const moves = (await h.ok('Manager', 'GET', `${BASE}/${count.id}/lines/${lines[0].id}/movements`)).json() as Json[];
    expect(moves).toEqual([expect.objectContaining({ document_type: 'ADJUSTMENT', document_number: adjustment.number, quantity_delta: '-1.000000' })]);
    expect(leaked(await view('Keeper', count.id))).toEqual([]);
  });
});

describe('blind counter, Kitchen scope and the daily count list (D-4, D-9, D-10)', () => {
  it('no response a Store Keeper or Kitchen login gets carries book, difference, reason or Rs; Kitchen counts only its kitchen and freezers (API 404, database)', async () => {
    const rice = await item('Rice', { default_price: '20' });
    await opening(rice.id, f.upper.id, '6');
    await opening(rice.id, f.freezer.id, '2');
    await opening(rice.id, f.lower.id, '2');
    const store = await location('Store');
    await opening(rice.id, store, '3');
    const responses: unknown[] = [];
    const kitchen = await start('UpperNoGrant', { location_id: f.upper.id, item_ids: [rice.id], count_type: 'DAILY' });
    responses.push(kitchen);
    responses.push((await enter('UpperNoGrant', kitchen, ['5'])).json());
    responses.push((await submit('UpperNoGrant', kitchen.id)).json());
    responses.push((await h.ok('UpperNoGrant', 'GET', `${BASE}/${kitchen.id}`)).json());
    responses.push((await h.ok('UpperNoGrant', 'GET', BASE)).json());
    responses.push((await h.ok('UpperNoGrant', 'GET', `${BASE}/reasons`)).json());
    responses.push((await h.ok('UpperNoGrant', 'GET', `${BASE}/daily-list?location_id=${f.upper.id}`)).json());
    const csv = await h.ok('UpperNoGrant', 'GET', `${BASE}/export.csv`);
    expect(csv.body.split('\r\n')[0]).not.toMatch(/short_value|difference/);
    const freezer = await start('UpperNoGrant', { location_id: f.freezer.id, item_ids: [rice.id] });
    responses.push(freezer);
    for (const response of responses) expect(leaked(response)).toEqual([]);
    expect(((await h.ok('UpperNoGrant', 'GET', BASE)).json() as Json[]).every(r => [f.upper.id, f.freezer.id].includes(r.location_id))).toBe(true);
    for (const place of [store, f.lower.id]) {
      expect(error(await h.call('UpperNoGrant', 'POST', BASE, { location_id: place, item_ids: [rice.id] }))).toEqual([404, 'NOT_FOUND']);
      expect(error(await h.call('UpperNoGrant', 'GET', `${BASE}/daily-list?location_id=${place}`))).toEqual([404, 'NOT_FOUND']);
    }
    const storeCount = await start('Keeper', { location_id: store, item_ids: [rice.id] });
    expect(error(await h.call('UpperNoGrant', 'GET', `${BASE}/${storeCount.id}`))).toEqual([404, 'COUNT_NOT_FOUND']);
    expect(error(await h.call('UpperNoGrant', 'PUT', `${BASE}/${storeCount.id}/entries`, { entries: [{ line_id: storeCount.lines[0].id, counted_quantity: '1' }] })))
      .toEqual([404, 'COUNT_NOT_FOUND']);
    // Posting, reasons, the day and the list setup are not Kitchen's.
    for (const [method, url, body] of [['POST', `${BASE}/${kitchen.id}/finalise`, { round: 1 }], ['PUT', `${BASE}/${kitchen.id}/reasons`, { lines: [] }],
      ['GET', `${BASE}/day`, undefined], ['PUT', `${BASE}/daily-list`, { location_id: f.upper.id, add: [rice.id] }]] as const) {
      expect((await h.call('UpperNoGrant', method, url, body)).statusCode).toBe(403);
    }
    // The database backstop (D-9): a Kitchen login's start at a store and its entry on a store count are refused.
    const cook = h.users.UpperNoGrant!.id;
    await expect(h.admin.query(`INSERT INTO stock_count (id, location_id, scope, started_by) VALUES ($1, $2, 'ALL', $3)`, [randomUUID(), f.lower.id, cook]))
      .rejects.toThrow(/COUNT_NOT_YOUR_KITCHEN/);
    await expect(h.admin.query('UPDATE stock_count_line SET counted_quantity = 1, counted_by = $2 WHERE id = $1', [storeCount.lines[0].id, cook]))
      .rejects.toThrow(/COUNT_NOT_YOUR_KITCHEN/);
    // The finaliser sees the kitchen's figures.
    expect((await view('Manager', kitchen.id)).lines[0]).toMatchObject({ book_at_count: '6.000000', difference_quantity: '-1.000000', difference_value: '-20.00' });
    for (const id of [freezer.id, storeCount.id, kitchen.id]) await h.ok('Manager', 'POST', `${BASE}/${id}/cancel`, { reason: 'Test only' }, 200);
  });

  it('daily count list: Owner / Manager only (API and database); LIST start takes its active items and names the skipped ones; never deleted', async () => {
    const store = await location('Store');
    const [rice, ghee, salt, old] = [await item('Rice'), await item('Ghee'), await item('Salt'), await item('Old')];
    await opening(rice.id, store, '5');
    await opening(ghee.id, store, '2');
    await opening(old.id, store, '1');
    expect(error(await h.call('Keeper', 'POST', BASE, { location_id: store, use_daily_list: true }))).toEqual([400, 'DAILY_LIST_EMPTY']);
    expect(error(await h.call('Keeper', 'POST', BASE, { location_id: store, use_daily_list: true, item_ids: [rice.id] }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(error(await h.call('Keeper', 'PUT', `${BASE}/daily-list`, { location_id: store, add: [rice.id] }))).toEqual([403, 'FORBIDDEN']);
    expect(error(await h.call('KeeperFinaliser', 'PUT', `${BASE}/daily-list`, { location_id: store, add: [rice.id] }))).toEqual([403, 'COUNT_LIST_OWNER_MANAGER_ONLY']);
    const list = (await h.ok('Manager', 'PUT', `${BASE}/daily-list`, { location_id: store, add: [rice.id, ghee.id, salt.id, old.id] }, 200)).json() as Json[];
    expect(list.map(r => r.item_id).sort()).toEqual([rice.id, ghee.id, salt.id, old.id].sort());
    expect(Object.keys(list[0]!).sort()).toEqual(['active', 'base_uom', 'item_code', 'item_id', 'item_name']);
    await h.admin.query('UPDATE item_master SET active = false WHERE id = $1', [old.id]);
    const removed = (await h.ok('Owner', 'PUT', `${BASE}/daily-list`, { location_id: store, remove: [ghee.id] }, 200)).json() as Json[];
    expect(removed.find(r => r.item_id === ghee.id)).toMatchObject({ active: false });
    expect(error(await h.call('Manager', 'PUT', `${BASE}/daily-list`, { location_id: store, add: [old.id] }))).toEqual([409, 'ITEM_INACTIVE']);
    // LIST: rice (active, stock), not ghee (taken off), salt skipped (no stock here), old skipped (switched off).
    const listed = await start('Keeper', { location_id: store, use_daily_list: true, count_type: 'DAILY' });
    expect(listed).toMatchObject({ scope: 'LIST', count_type: 'DAILY' });
    expect(listed.lines.map((l: Json) => l.item_id)).toEqual([rice.id]);
    expect(listed.skipped.map((s: Json) => s.item_id).sort()).toEqual([salt.id, old.id].sort());
    expect(leaked(listed)).toEqual([]);
    await h.ok('Manager', 'POST', `${BASE}/${listed.id}/cancel`, { reason: 'Test only' }, 200);
    // Put back, never deleted; audited by the database.
    await h.ok('Manager', 'PUT', `${BASE}/daily-list`, { location_id: store, add: [ghee.id] }, 200);
    expect(await h.count('SELECT count(*) AS n FROM stock_count_daily_item WHERE location_id = $1', [store])).toBe(4);
    expect(await h.count(`SELECT count(*) AS n FROM stock_count_setup_audit WHERE entity_type = 'DAILY_ITEM' AND action = 'UPDATE'
      AND entity_id IN (SELECT id FROM stock_count_daily_item WHERE location_id = $1)`, [store])).toBe(2);
    await expect(h.admin.query('DELETE FROM stock_count_daily_item WHERE location_id = $1', [store])).rejects.toThrow();
    await expect(h.admin.query(`UPDATE stock_count_daily_item SET active = false, updated_by = $2 WHERE location_id = $1`, [store, h.users.Keeper!.id]))
      .rejects.toThrow(/COUNT_LIST_OWNER_MANAGER_ONLY/);
    // Another branch does not see this location's list.
    expect(error(await h.call('OwnerB', 'GET', `${BASE}/daily-list?location_id=${store}`))).toEqual([404, 'NOT_FOUND']);
  });
});

describe('Din ka hisaab (D-12, 5.3)', () => {
  it('equals the stored values of the posted counts to the paisa; waiting counts are estimates; locations without a daily count are listed', async () => {
    // Two posted daily counts and one waiting one, at fresh stores (today).
    const a = await submitted(['10', '5'], ['7.333', '6'], { type: 'DAILY', itemExtra: { default_price: '12.345' } });
    await h.ok('Manager', 'POST', `${BASE}/${a.count.id}/finalise`, { round: 1, reasons: [
      { line_id: a.lines[0].id, reason_id: R('WASTAGE_NOT_ENTERED') }, { line_id: a.lines[1].id, reason_id: R('COUNT_ERROR') }] }, 200);
    const b = await submitted(['3'], ['2.5'], { type: 'DAILY', itemExtra: { default_price: '7.77' } });
    await h.ok('Manager', 'POST', `${BASE}/${b.count.id}/finalise`, { round: 1, reasons: [{ line_id: b.lines[0].id, reason_id: R('COUNT_ERROR') }] }, 200);
    const c = await submitted(['4'], ['1'], { type: 'DAILY', itemExtra: { default_price: '10' } });
    const started = await location('Store');
    const rice = await item('Rice');
    await opening(rice.id, started, '1');
    const counting = await start('Keeper', { location_id: started, count_type: 'DAILY' });

    const day = (await h.ok('Manager', 'GET', `${BASE}/day`)).json();
    expect(day).toMatchObject({ from: today(), to: today() });
    const row = (count: Json) => day.rows.find((r: Json) => r.count_id === count.id);
    const stored = async (countId: string) => (await h.admin.query(`SELECT COALESCE(sum(r.difference_value) FILTER (WHERE r.difference_value < 0), 0)::numeric(18,2)::text AS s,
        COALESCE(sum(r.difference_value) FILTER (WHERE r.difference_value > 0), 0)::numeric(18,2)::text AS o, sum(r.difference_value)::numeric(18,2)::text AS n
      FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id WHERE l.stock_count_id = $1`, [countId])).rows[0];
    for (const posted of [a, b]) {
      const sums = await stored(posted.count.id);
      expect(row(posted.count)).toMatchObject({ status: 'FINALISED', count_type: 'DAILY', business_date: today(), location_id: posted.store,
        short_value: sums.s, over_value: sums.o, net_value: sums.n, value_estimated: false });
    }
    // a: -2.667 x 12.345 = -32.924115 -> -32.92; +1 x 12.345 = 12.345 -> 12.35 (half away from zero); b: -0.5 x 7.77 = -3.885 -> -3.89.
    expect(row(a.count)).toMatchObject({ difference_lines: 2, short_value: '-32.92', over_value: '12.35', net_value: '-20.57' });
    expect(row(a.count).top_item).toMatchObject({ item_id: a.items[0]!.id, difference_quantity: '-2.667000', difference_value: '-32.92' });
    expect(row(b.count)).toMatchObject({ short_value: '-3.89', over_value: '0.00' });
    expect(row(c.count)).toMatchObject({ status: 'SUBMITTED', short_value: '-30.00', value_estimated: true });
    expect(day.rows.find((r: Json) => r.location_id === started)).toMatchObject({ status: 'STARTED', count_id: counting.id, difference_lines: null });
    // Every active location of the branch without a submitted or posted daily count of today is listed.
    const missing = (await h.admin.query(`SELECT sl.id FROM stock_location sl WHERE sl.branch_id = 'branch-main' AND sl.active
      AND NOT EXISTS (SELECT 1 FROM stock_count sc WHERE sc.location_id = sl.id AND sc.count_type = 'DAILY' AND sc.business_date = $1
                      AND sc.status IN ('SUBMITTED', 'FINALISED')) ORDER BY 1`, [today()])).rows.map(r => r.id);
    expect(day.rows.filter((r: Json) => ['NOT_COUNTED', 'STARTED'].includes(r.status)).map((r: Json) => r.location_id).sort()).toEqual(missing);
    expect(day.totals.not_counted_locations).toBe(missing.length);
    // Totals are the sum of the rows, to the paisa, and equal the stored values plus the estimates.
    const paisa = (field: string) => day.rows.reduce((sum: number, r: Json) => sum + Math.round(Number(r[field] ?? 0) * 100), 0);
    expect(Math.round(Number(day.totals.short_value) * 100)).toBe(paisa('short_value'));
    expect(Math.round(Number(day.totals.net_value) * 100)).toBe(paisa('net_value'));
    const all = (await h.admin.query(`SELECT COALESCE(sum(r.difference_value), 0)::numeric(18,2)::text AS v FROM stock_count_result r
      JOIN stock_count_line l ON l.id = r.stock_count_line_id JOIN stock_count sc ON sc.id = l.stock_count_id
      JOIN stock_location sl ON sl.id = sc.location_id WHERE sl.branch_id = 'branch-main' AND sc.status = 'FINALISED'
        AND COALESCE(sc.business_date, (sc.created_at AT TIME ZONE 'Asia/Karachi')::date) = $1`, [today()])).rows[0].v;
    const estimates = day.rows.filter((r: Json) => r.status === 'SUBMITTED').reduce((s: number, r: Json) => s + Math.round(Number(r.net_value) * 100), 0);
    expect(Math.round(Number(day.totals.net_value) * 100)).toBe(Math.round(Number(all) * 100) + estimates);
    expect(day.totals.estimated_included).toBe(true);
    // By reason: the waiting line without a reason is "Wajah baqi"; last 7 days = the posted value of that reason.
    const waiting = (await h.ok('Manager', 'GET', `${BASE}/day?location_id=${c.store}`)).json();
    expect(waiting.by_reason).toEqual([{ reason_id: null, name: 'Wajah baqi', lines: 1, short_value: '-30.00', over_value: '0.00', last_7_days_value: null }]);
    expect(waiting.totals).toEqual({ short_value: '-30.00', over_value: '0.00', net_value: '-30.00', difference_lines: 1, not_counted_locations: 0,
      estimated_included: true });
    const wastage = day.by_reason.find((r: Json) => r.reason_id === R('WASTAGE_NOT_ENTERED'));
    const wastage7 = (await h.admin.query(`SELECT sum(r.difference_value)::numeric(18,2)::text AS v FROM stock_count_result r
      JOIN stock_count_line l ON l.id = r.stock_count_line_id JOIN stock_count sc ON sc.id = l.stock_count_id
      WHERE r.reason_id = $1 AND COALESCE(sc.business_date, (sc.created_at AT TIME ZONE 'Asia/Karachi')::date) BETWEEN $2::date - 6 AND $2::date`,
    [R('WASTAGE_NOT_ENTERED'), today()])).rows[0].v;
    expect(wastage).toMatchObject({ name: 'Wastage likhna reh gaya', last_7_days_value: wastage7 });

    // Filters, the range limit, Rs only with item.cost.view, the finaliser only, another branch.
    const one = (await h.ok('Manager', 'GET', `${BASE}/day?location_id=${a.store}`)).json();
    expect(one.rows.map((r: Json) => r.count_id)).toEqual([a.count.id]);
    expect(((await h.ok('Manager', 'GET', `${BASE}/day?count_type=SURPRISE`)).json()).rows.every((r: Json) => r.status !== 'NOT_COUNTED')).toBe(true);
    expect(error(await h.call('Manager', 'GET', `${BASE}/day?date_from=${addDays(today(), -31)}&date_to=${today()}`))).toEqual([400, 'RANGE_TOO_LONG']);
    expect((await h.call('Manager', 'GET', `${BASE}/day?date_from=${addDays(today(), -30)}&date_to=${today()}`)).statusCode).toBe(200);
    const blind = (await h.ok('ManagerNoCost', 'GET', `${BASE}/day`)).json();
    expect([...keysDeep(blind)].filter(k => ['short_value', 'over_value', 'net_value', 'value_estimated', 'difference_value', 'last_7_days_value',
      'estimated_included'].includes(k))).toEqual([]);
    expect(blind.rows.length).toBe(day.rows.length);
    expect(error(await h.call('Keeper', 'GET', `${BASE}/day`))).toEqual([403, 'FORBIDDEN']);
    const otherBranch = (await h.ok('OwnerB', 'GET', `${BASE}/day`)).json();
    expect(otherBranch.rows.some((r: Json) => r.location_id === a.store)).toBe(false);
    await h.ok('Manager', 'POST', `${BASE}/${counting.id}/cancel`, { reason: 'Test only' }, 200);
  });

  it('CSV: day and list files neutralise formula characters in names (formula-injection safety); Rs columns only with item.cost.view', async () => {
    const store = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: `=HYPERLINK("x") ${randomUUID().slice(0, 4)}`, location_type: 'STORE' })).json().id;
    const evil = (await h.ok('Owner', 'POST', '/api/inventory/items', { item_name: `+SUM(1) ${randomUUID().slice(0, 4)}`, primary_item_type: 'RAW_MATERIAL',
      base_uom: f.kg.name, brand: 'House', default_price: '2' })).json();
    await opening(evil.id, store, '5');
    const count = await start('Keeper', { location_id: store, item_ids: [evil.id], count_type: 'DAILY' });
    await enter('Keeper', count, ['4']);
    await submit('Keeper', count.id);
    await h.ok('Manager', 'POST', `${BASE}/${count.id}/finalise`, { round: 1, reasons: [{ line_id: count.lines[0].id, reason_id: R('COUNT_ERROR') }] }, 200);
    const file = await h.ok('Manager', 'GET', `${BASE}/day/export.csv?location_id=${store}`);
    expect(file.headers['content-type']).toMatch(/text\/csv/);
    expect(file.headers['content-disposition']).toMatch(/attachment; filename="din-ka-hisaab-\d{4}-\d{2}-\d{2}\.csv"/);
    const rows = file.body.replace(/^\ufeff/, '').split('\r\n');
    expect(rows[0]).toBe('business_date,location,status,count_type,count_number,difference_lines,top_item,top_item_quantity,unit,short_value,over_value,net_value,value_estimated,top_item_value');
    expect(rows[1]).toContain(`,"'=HYPERLINK(""x"")`);
    expect(rows[1]).toContain(`,'+SUM(1)`);
    expect(rows[1]).toMatch(/,-2\.00,0\.00,-2\.00,STORED,-2\.00$/);
    const blind = await h.ok('ManagerNoCost', 'GET', `${BASE}/day/export.csv?location_id=${store}`);
    expect(blind.body.split('\r\n')[0]).not.toContain('short_value');
    const list = await h.ok('Manager', 'GET', `${BASE}/export.csv?location_id=${store}`);
    expect(list.body.split('\r\n')[0]).toContain('difference_lines,short_value,over_value,value_estimated');
    expect(list.body.split('\r\n')[1]).toContain(`"'=HYPERLINK(""x"")`);
    // Times in Asia/Karachi, as the other exports give them (karachiDateTime), never the UTC ISO instant.
    expect(list.body.split('\r\n')[1]).toMatch(/,\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},/);
    expect(list.body).not.toMatch(/\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    const counter = await h.ok('Keeper', 'GET', `${BASE}/export.csv?location_id=${store}`);
    expect(counter.body.split('\r\n')[0]).not.toMatch(/short_value|difference/);
  });
});

describe('branch isolation', () => {
  it('another branch: counts, reasons, lists and the day are not found or not shown; its reason cannot be chosen here', async () => {
    const { count, lines } = await submitted(['10'], ['9']);
    expect(error(await h.call('OwnerB', 'GET', `${BASE}/${count.id}`))).toEqual([404, 'COUNT_NOT_FOUND']);
    expect(error(await h.call('OwnerB', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, reason_id: R('COUNT_ERROR') }] })))
      .toEqual([404, 'COUNT_NOT_FOUND']);
    expect(((await h.ok('OwnerB', 'GET', BASE)).json() as Json[]).some(r => r.id === count.id)).toBe(false);
    const theirs = ((await h.ok('OwnerB', 'GET', `${BASE}/reasons`)).json() as Json[])[0]!;
    expect(error(await h.call('Manager', 'PUT', `${BASE}/${count.id}/reasons`, { lines: [{ line_id: lines[0].id, reason_id: theirs.id }] })))
      .toEqual([404, 'COUNT_REASON_NOT_FOUND']);
    // The database: a line reason of another branch's reason is refused too.
    await expect(h.admin.query('INSERT INTO stock_count_line_reason (line_id, reason_id, chosen_by) VALUES ($1, $2, $3)', [lines[0].id, theirs.id, 'x']))
      .rejects.toThrow();
  });
});

describe('PKQ-208: purchase demand text refuses hidden characters (contract 8)', () => {
  it('header note, line note and reject reason: U+200B / U+202E refused with 400 naming the field; Urdu with ZWNJ accepted', async () => {
    const rice = await item('Rice');
    const body = (extra: Json) => ({ location_id: f.store.id, lines: [{ item_id: rice.id, quantity: '2' }], ...extra });
    for (const payload of [body({ note: 'Jaldi\u200b' }), body({ note: 'abc\u202edef' }),
      { location_id: f.store.id, lines: [{ item_id: rice.id, quantity: '2', note: 'x\u200by' }] }]) {
      const refused = await h.call('Keeper', 'POST', '/api/inventory/purchase-demands', payload, key());
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({ error: 'VALIDATION_ERROR', issues: [expect.objectContaining({ message: expect.stringMatching(/note has a hidden or special character/i) })] });
    }
    const urdu = 'می\u200cخواہم چاول';
    const saved = (await h.ok('Keeper', 'POST', '/api/inventory/purchase-demands', body({ note: urdu }), 201, key())).json();
    expect(saved.note).toBe(urdu);
    const line = saved.lines[0].id;
    const reject = await h.call('Manager', 'POST', `/api/inventory/purchase-demands/${saved.id}/lines/${line}/reject`, { reason: 'Nahi\u202e' });
    expect(error(reject)).toEqual([400, 'VALIDATION_ERROR']);
  });
});
