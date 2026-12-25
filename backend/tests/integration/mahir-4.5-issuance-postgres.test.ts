import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEPARTMENT_STOCK_COLUMN_TYPES, DEPARTMENT_STOCK_TYPES } from '../../src/inventory/domain/issuance.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';

/**
 * Mahir slice 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 6), on real PostgreSQL through the real login and HTTP as
 * the runtime role: transfer views, "Abhi bhejna hai", Department ka stock, Mera stock and the station-categories setup.
 * Past days are made by writing the stored times as the schema owner (disposable test schema only).
 */
const h = createHarness('mahir45');
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let store = '';
let kitchen = '';
let freezer = '';
let grill = '';
let today = '';
let catA = '';
let catB = '';
let deptPizza = '';
let deptGrill = '';
let deptBare = '';

const post = async (who: string, url: string, body: unknown, status = 201) => (await h.ok(who, 'POST', url, body, status)).json();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const status = async (who: string, method: 'GET' | 'PUT', url: string, body?: unknown) => {
  const r = await h.call(who, method, url, body);
  return [r.statusCode, r.statusCode === 200 ? null : r.json().error];
};
const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offset: number, time: string) => `${day(offset)}T${time}+05:00`;
const item = (extra: Json = {}, name = uniq('Ghee')) =>
  post('Owner', '/api/inventory/items', { item_name: name, primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand', ...extra });
const opening = (itemId: string, location: string, quantity: string) => post('Owner', '/api/inventory/stock/opening', { item_id: itemId, location_id: location, quantity });
const send = (from: string, to: string, lines: [string, string][]) => post('Owner', '/api/inventory/transfers', {
  from_location_id: from, to_location_id: to, confirmNegative: true, lines: lines.map(([item_id, quantity]) => ({ item_id, quantity })),
});
const receive = (t: Json, quantities: string[]) => post('Owner', `/api/inventory/transfers/${t.id}/receive`, {
  confirmNegative: true,
  lines: t.lines.map((l: Json, i: number) => ({
    line_id: l.id, received_quantity: quantities[i], ...(quantities[i] !== l.sent_quantity.replace(/\.?0+$/, '') ? { variance_reason: 'Toota' } : {}),
  })),
}, 200);
const cancel = (t: Json) => post('Owner', `/api/inventory/transfers/${t.id}/cancel`, { reason: 'Galat bheja' }, 200);
/** One statement with the history triggers off (disposable test schema). */
async function raw(sql: string, params: unknown[]) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(sql, params);
    await client.query('COMMIT');
  } finally { client.release(); }
}
const move = (itemId: string, location: string, type: string, delta: string, when: string) => raw(
  'INSERT INTO stock_movement (id, item_id, location_id, movement_type, quantity_delta, reason, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
  [randomUUID(), itemId, location, type, delta, type === 'ADJUSTMENT' ? 'Ginti' : null, when],
);
const DEPT = '/api/inventory/reports/department-stock';
const STATION = '/api/inventory/station-stock';
const SETUP = '/api/inventory/station-stock-categories';

beforeAll(async () => {
  await h.setUp();
  store = (await post('Owner', '/api/inventory/locations', { name: 'Main Store', location_type: 'STORE' })).id;
  kitchen = (await post('Owner', '/api/inventory/locations', { name: 'Pizza Kitchen', location_type: 'KITCHEN' })).id;
  freezer = (await post('Owner', '/api/inventory/locations', { name: 'Pizza Freezer', location_type: 'FREEZER', parent_id: kitchen })).id;
  grill = (await post('Owner', '/api/inventory/locations', { name: 'Grill Kitchen', location_type: 'KITCHEN' })).id;
  catA = (await post('Owner', '/api/inventory/item-categories', { name: uniq('Dairy') })).id;
  catB = (await post('Owner', '/api/inventory/item-categories', { name: uniq('Spice') })).id;
  const dept = async (name: string, location: string | null) => {
    const id = (await post('Owner', '/api/pos/departments', { name: uniq(name) })).id as string;
    if (location) await h.ok('Owner', 'PATCH', `/api/pos/departments/${id}`, { stock_location_id: location });
    return id;
  };
  deptPizza = await dept('Pizza', kitchen);
  deptGrill = await dept('Grill', grill);
  deptBare = await dept('Bar', null);
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Keeper', 'STORE_KEEPER');
  await h.addUser('StockOnly', 'STORE_KEEPER', { overrides: [['stock.view', 'GRANT']] });
  await h.addUser('Cook', 'KITCHEN', { kitchen, overrides: [['stock.view', 'GRANT'], ['item.cost.view', 'GRANT']] });
  await h.addUser('GrillCook', 'KITCHEN', { kitchen: grill });
  await h.addUser('Screen', 'STATION', { department: deptPizza });
  await h.addUser('BareScreen', 'STATION', { department: deptBare });
  await h.addUser('Elsewhere', 'OWNER', { branch: 'branch-two' });
  today = (await h.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Karachi')::date, 'YYYY-MM-DD') AS d`)).rows[0].d;
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('Department ka stock: one ledger mapping (contract 2, 4.3; acceptance 1, 4, 7)', () => {
  it('every movement type of the live CHECK is in exactly one column', async () => {
    const def = (await h.admin.query(
      `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'stock_movement_movement_type_check' AND conrelid = 'stock_movement'::regclass`,
    )).rows[0].d as string;
    const live = [...def.matchAll(/'([A-Z_]+)'::text/g)].map(m => m[1]!).sort();
    expect(live.length).toBeGreaterThan(10);
    expect([...DEPARTMENT_STOCK_TYPES].sort()).toEqual(live);
    expect(new Set(DEPARTMENT_STOCK_TYPES).size).toBe(DEPARTMENT_STOCK_TYPES.length);
  });

  it('each column equals its movement types; closing = stock balances; Rs only with item.cost.view; CSV', async () => {
    const x = await item({ default_price: '10', category_id: catA });
    await move(x.id, kitchen, 'RECEIPT', '100', at(-3, '12:00:00'));
    const inPeriod: [string, string][] = [['OPENING', '5'], ['ADJUSTMENT', '-2'], ['RECEIPT', '10'], ['TRANSFER_OUT', '-3'], ['TRANSFER_IN', '7'],
      ['TRANSFER_RETURN', '1'], ['TRANSFER_EXCESS_OUT', '-0.5'], ['PRODUCTION_OUTPUT', '4'], ['PRODUCTION_REVERSAL', '-1'], ['SALE', '-6'],
      ['SALE_REVERSAL', '2'], ['WASTAGE', '-1.5'], ['PRODUCTION_INPUT', '-2.5'], ['PRODUCTION_INPUT_REVERSAL', '0.5'], ['PURCHASE_RETURN', '-1']];
    expect(inPeriod.map(([t]) => t).sort()).toEqual([...DEPARTMENT_STOCK_TYPES].sort());
    for (const [type, delta] of inPeriod) await move(x.id, kitchen, type, delta, at(-1, '12:00:00'));
    // Elsewhere: another location never counts.
    await move(x.id, store, 'RECEIPT', '50', at(-1, '12:00:00'));
    const r = await get('Owner', `${DEPT}?location_id=${kitchen}&date_from=${day(-1)}&date_to=${today}`);
    expect(r).toMatchObject({ location_id: kitchen, location_name: 'Pizza Kitchen', date_from: day(-1), date_to: today });
    expect(r.department_name).toMatch(/^Pizza /);
    const row = r.rows.find((x2: Json) => x2.item_id === x.id);
    // Expected from the mapping itself: Σ delta × sign per column; opening also takes the 100 before the period.
    const expected: Record<string, number> = { opening: 100 };
    for (const [column, { sign, types }] of Object.entries(DEPARTMENT_STOCK_COLUMN_TYPES)) {
      for (const [type, delta] of inPeriod) if ((types as readonly string[]).includes(type)) expected[column] = (expected[column] ?? 0) + sign * Number(delta);
    }
    expect(expected).toEqual({ opening: 105, received: 20, sold: 4, production_used: 2, wastage: 1.5, sent_on: 3.5, adjusted: -2 });
    for (const [column, value] of Object.entries(expected)) expect([column, Number(row[column])]).toEqual([column, value]);
    expect(row.closing).toBe('112.000000');
    expect(Number(row.opening) + Number(row.received) - Number(row.sold) - Number(row.production_used) - Number(row.wastage)
      - Number(row.sent_on) + Number(row.adjusted)).toBe(112);
    const balance = await get('Owner', `/api/inventory/stock/balances?item_id=${x.id}&location_id=${kitchen}`);
    expect(balance.map((b: Json) => b.quantity)).toEqual([row.closing]);
    expect(row).toMatchObject({ unit_cost: '10.000000', closing_value: '1120.00', category_name: expect.any(String) });
    expect(r.closing_value_total).toBe(r.rows.reduce((s: number, x2: Json) => s + Number(x2.closing_value ?? 0), 0).toFixed(2));
    // Only today: everything before is opening.
    const t = (await get('Owner', `${DEPT}?location_id=${kitchen}`)).rows.find((x2: Json) => x2.item_id === x.id);
    expect([t.opening, t.received, t.closing]).toEqual(['112.000000', '0.000000', '112.000000']);
    // Without item.cost.view the Rs keys are absent (not null).
    const plain = await get('StockOnly', `${DEPT}?location_id=${kitchen}&date_from=${day(-1)}`);
    expect('closing_value_total' in plain).toBe(false);
    for (const p of plain.rows) for (const key of ['unit_cost', 'closing_value']) expect(key in p).toBe(false);
    const csvPlain = (await h.ok('StockOnly', 'GET', `${DEPT}/export.csv?location_id=${kitchen}&date_from=${day(-1)}`)).body.split('\r\n');
    expect(csvPlain[0]).toBe('\ufeffitem_code,item_name,category,unit,opening,received,sold,production_used,wastage,sent_on,adjusted,closing');
    expect(csvPlain).toHaveLength(plain.rows.length + 2);
    const csvRs = (await h.ok('Owner', 'GET', `${DEPT}/export.csv?location_id=${kitchen}&date_from=${day(-1)}`)).body.split('\r\n');
    expect(csvRs[0]).toMatch(/,closing,rate,closing_rs$/);
    expect(csvRs.find(line => line.startsWith(`${x.item_code},`))).toMatch(/,112\.000000,10\.000000,1120\.00$/);
  });

  it('Karachi day edges (23:59 / 00:00); dates; rights; branch and Kitchen scope', async () => {
    const y = await item({ category_id: catB });
    await move(y.id, kitchen, 'RECEIPT', '1', at(-1, '23:59:59'));
    await move(y.id, kitchen, 'RECEIPT', '2', at(0, '00:00:00'));
    const of = async (from: string, to: string) => (await get('Owner', `${DEPT}?location_id=${kitchen}&date_from=${from}&date_to=${to}`)).rows
      .filter((r: Json) => r.item_id === y.id).map((r: Json) => [r.opening, r.received, r.closing]);
    expect(await of(day(-1), day(-1))).toEqual([['0.000000', '1.000000', '1.000000']]);
    expect(await of(today, today)).toEqual([['1.000000', '2.000000', '3.000000']]);
    expect(await of(day(-2), day(-2))).toEqual([]);
    for (const q of [`date_from=${day(0)}&date_to=${day(1)}`, `date_from=${day(-1)}&date_to=${day(-2)}`, `date_from=${day(-400)}&date_to=${today}`,
      `date_from=${day(1)}`]) {
      expect([q, await status('Owner', 'GET', `${DEPT}?location_id=${kitchen}&${q}`)]).toEqual([q, [400, 'DATE_RANGE_INVALID']]);
    }
    expect((await h.call('Owner', 'GET', `${DEPT}?location_id=${kitchen}&x=1`)).statusCode).toBe(400);
    expect((await h.call('Owner', 'GET', DEPT)).statusCode).toBe(400);
    expect(await status('Keeper', 'GET', `${DEPT}?location_id=${kitchen}`)).toEqual([403, 'FORBIDDEN']);
    expect(await status('Keeper', 'GET', `${DEPT}/export.csv?location_id=${kitchen}`)).toEqual([403, 'FORBIDDEN']);
    expect(await status('Elsewhere', 'GET', `${DEPT}?location_id=${kitchen}`)).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(await status('Owner', 'GET', `${DEPT}?location_id=${randomUUID()}`)).toEqual([404, 'LOCATION_NOT_FOUND']);
    // A Kitchen-based caller with stock.view: its own kitchen set only.
    expect((await get('Cook', `${DEPT}?location_id=${kitchen}`)).rows.length).toBeGreaterThan(0);
    expect((await get('Cook', `${DEPT}?location_id=${freezer}`)).rows).toEqual([]);
    expect(await status('Cook', 'GET', `${DEPT}?location_id=${store}`)).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(await status('Screen', 'GET', `${DEPT}?location_id=${kitchen}`)).toEqual([403, 'STATION_NOT_ALLOWED']);
  });
});

describe('Mera stock and the station-categories setup (4.4, 4.5; acceptance 5, 6)', () => {
  const ROW_KEYS = ['base_uom', 'category_name', 'item_id', 'item_name', 'item_name_ur', 'now', 'received_today', 'used_today'];

  it('the station sees only its own location, today; none set = all; categories filter; key allowlist; other roles 403', async () => {
    const milk = await item({ category_id: catA, name_ur: 'دودھ' });
    const salt = await item({ category_id: catB });
    const loose = await item();
    for (const thing of [milk, salt, loose]) await move(thing.id, kitchen, 'TRANSFER_IN', '4', at(0, '00:00:00'));
    await move(milk.id, kitchen, 'SALE', '-1', at(0, '00:00:01'));
    await move(milk.id, kitchen, 'WASTAGE', '-0.5', at(0, '00:00:02'));
    await move(milk.id, kitchen, 'TRANSFER_OUT', '-1', at(0, '00:00:03'));
    await move(milk.id, kitchen, 'RECEIPT', '9', at(-1, '23:59:59'));
    await move(milk.id, grill, 'RECEIPT', '70', at(0, '01:00:00'));
    const answer = await get('Screen', STATION);
    expect(Object.keys(answer).sort()).toEqual(['categories_set', 'day', 'department_name', 'location_name', 'rows']);
    expect(answer).toMatchObject({ location_name: 'Pizza Kitchen', day: today, categories_set: false });
    for (const r of answer.rows) expect(Object.keys(r).sort()).toEqual(ROW_KEYS);
    const text = JSON.stringify(answer);
    for (const id of [kitchen, store, grill, freezer, deptPizza, deptGrill]) expect(text).not.toContain(id);
    expect(text).not.toMatch(/cost|price|value|rate|location_id/);
    const m = answer.rows.find((r: Json) => r.item_id === milk.id);
    // Used today = sold + production + wastage (sent onward is not, OPEN-3); now = the ledger balance.
    expect(m).toMatchObject({ item_name_ur: 'دودھ', received_today: '4.000000', used_today: '1.500000', now: '10.500000' });
    const dept = (await get('Owner', `${DEPT}?location_id=${kitchen}`)).rows.find((r: Json) => r.item_id === milk.id);
    expect([dept.received, dept.closing]).toEqual([m.received_today, m.now]);
    const ids = (a: Json) => a.rows.map((r: Json) => r.item_id);
    expect(ids(answer)).toEqual(expect.arrayContaining([milk.id, salt.id, loose.id]));
    // Set Dairy only: Spice and items without a category are hidden.
    const v = await get('Owner', `${SETUP}/${deptPizza}`);
    await h.ok('Owner', 'PUT', `${SETUP}/${deptPizza}`, { version_no: v.version_no, category_ids: [catA] });
    const filtered = await get('Screen', STATION);
    expect(filtered.categories_set).toBe(true);
    expect(ids(filtered)).toContain(milk.id);
    expect(ids(filtered)).not.toContain(salt.id);
    expect(ids(filtered)).not.toContain(loose.id);
    // None again = all items.
    const v2 = await get('Owner', `${SETUP}/${deptPizza}`);
    await h.ok('Owner', 'PUT', `${SETUP}/${deptPizza}`, { version_no: v2.version_no, category_ids: [] });
    expect(ids(await get('Screen', STATION))).toEqual(expect.arrayContaining([milk.id, salt.id, loose.id]));
    // No location linked: nothing, no error.
    expect(await get('BareScreen', STATION)).toMatchObject({ location_name: null, rows: [], categories_set: false });
    // No parameter can name another department or location.
    for (const q of [`?department_id=${deptGrill}`, `?location_id=${grill}`]) expect((await h.call('Screen', 'GET', `${STATION}${q}`)).statusCode).toBe(400);
    for (const who of ['Owner', 'Manager', 'Cook', 'Keeper', 'Elsewhere']) expect([who, await status(who, 'GET', STATION)]).toEqual([who, [403, 'STATION_ONLY']]);
    // Refused routes stay refused for the screen.
    for (const url of [`/api/inventory/stock/balances?location_id=${kitchen}`, `${SETUP}/${deptPizza}`, '/api/inventory/transfers',
      '/api/inventory/requisitions/pending-lines']) {
      expect([url, await status('Screen', 'GET', url)]).toEqual([url, [403, 'STATION_NOT_ALLOWED']]);
    }
  });

  it('a station of another branch never reaches this branch', async () => {
    const otherDept = (await post('Elsewhere', '/api/pos/departments', { name: uniq('Pizza') })).id;
    await h.addUser('FarScreen', 'STATION', { branch: 'branch-two', department: otherDept });
    expect(await get('FarScreen', STATION)).toMatchObject({ location_name: null, rows: [] });
    expect(await status('Elsewhere', 'GET', `${SETUP}/${deptPizza}`)).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
    expect(await status('Owner', 'GET', `${SETUP}/${otherDept}`)).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
  });

  it('setup: versions grow by one; same set writes nothing; stale 409; other-branch category 400; rights; history immutable', async () => {
    const otherCat = (await post('Elsewhere', '/api/inventory/item-categories', { name: uniq('Far') })).id;
    const first = await get('Owner', `${SETUP}/${deptGrill}`);
    expect(first).toMatchObject({ department_id: deptGrill, version_no: 0, category_ids: [], changed_by_name: null, changed_at: null });
    expect(first.categories.map((c: Json) => c.id)).toEqual(expect.arrayContaining([catA, catB]));
    expect(first.categories.map((c: Json) => c.id)).not.toContain(otherCat);
    const one = await (await h.ok('Owner', 'PUT', `${SETUP}/${deptGrill}`, { version_no: 0, category_ids: [catB, catA] })).json();
    expect(one).toMatchObject({ version_no: 1, changed_by_name: 'Owner Person' });
    expect([...one.category_ids].sort()).toEqual([catA, catB].sort());
    const versions = () => h.count('SELECT count(*) AS n FROM station_stock_category_version WHERE pos_department_id = $1', [deptGrill]);
    expect(await versions()).toBe(1);
    expect((await (await h.ok('Owner', 'PUT', `${SETUP}/${deptGrill}`, { version_no: 1, category_ids: [catA, catB] })).json()).version_no).toBe(1);
    expect(await versions()).toBe(1);
    expect(await status('Owner', 'PUT', `${SETUP}/${deptGrill}`, { version_no: 0, category_ids: [catA] })).toEqual([409, 'STATION_CATEGORIES_CHANGED']);
    expect(await status('Owner', 'PUT', `${SETUP}/${deptGrill}`, { version_no: 1, category_ids: [otherCat] })).toEqual([400, 'ITEM_CATEGORY_NOT_FOUND']);
    expect(await status('Owner', 'PUT', `${SETUP}/${deptGrill}`, { version_no: 1, category_ids: [randomUUID()] })).toEqual([400, 'ITEM_CATEGORY_NOT_FOUND']);
    for (const body of [{ version_no: 1, category_ids: [catA, catA] }, { version_no: 1 }, { version_no: -1, category_ids: [] },
      { version_no: 1, category_ids: Array.from({ length: 201 }, () => randomUUID()) }, { version_no: 1, category_ids: [], extra: 1 }]) {
      expect((await h.call('Owner', 'PUT', `${SETUP}/${deptGrill}`, body)).statusCode).toBe(400);
    }
    const two = await (await h.ok('Manager', 'PUT', `${SETUP}/${deptGrill}`, { version_no: 1, category_ids: [catA] })).json();
    expect(two).toMatchObject({ version_no: 2, category_ids: [catA], changed_by_name: 'Manager Person' });
    // An inactive category stays listed while it is selected.
    await h.admin.query('UPDATE item_category SET active = false WHERE id = $1', [catA]);
    try {
      const listed = (await get('Owner', `${SETUP}/${deptGrill}`)).categories.find((c: Json) => c.id === catA);
      expect(listed).toMatchObject({ active: false });
      expect((await get('Owner', `${SETUP}/${deptPizza}`)).categories.map((c: Json) => c.id)).not.toContain(catA);
    } finally {
      await h.admin.query('UPDATE item_category SET active = true WHERE id = $1', [catA]);
    }
    for (const who of ['Keeper', 'Cook']) {
      expect(await status(who, 'GET', `${SETUP}/${deptGrill}`)).toEqual([403, 'FORBIDDEN']);
      expect(await status(who, 'PUT', `${SETUP}/${deptGrill}`, { version_no: 2, category_ids: [] })).toEqual([403, 'FORBIDDEN']);
    }
    expect(await status('Owner', 'GET', `${SETUP}/not-a-uuid`)).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
    expect(await status('Owner', 'PUT', `${SETUP}/${randomUUID()}`, { version_no: 0, category_ids: [] })).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
    // DB probes as the runtime role: history is never changed or removed, lines only with their own version.
    const old = (await h.admin.query('SELECT id FROM station_stock_category_version WHERE pos_department_id = $1 AND version_no = 1', [deptGrill])).rows[0].id;
    for (const sql of ['UPDATE station_stock_category_version SET category_count = 0 WHERE id = $1', 'DELETE FROM station_stock_category_version WHERE id = $1',
      'DELETE FROM station_stock_category_line WHERE version_id = $1', `INSERT INTO station_stock_category_line (version_id, branch_id, item_category_id) VALUES ($1, 'branch-main', '${catB}')`]) {
      await expect(h.runtime.query(sql, [old])).rejects.toThrow();
    }
    await expect(h.runtime.query('TRUNCATE station_stock_category_line')).rejects.toThrow();
    expect(await versions()).toBe(2);
    // Two screens save from the same version at once: one wins, the other is told it changed.
    const race = await Promise.all([[catB], [catA, catB]].map(ids => h.call('Owner', 'PUT', `${SETUP}/${deptGrill}`, { version_no: 2, category_ids: ids })));
    expect(race.map(r => r.statusCode).sort()).toEqual([200, 409]);
    expect(await versions()).toBe(3);
  });
});

describe('Transfer views (4.1; acceptance 3, 7)', () => {
  let a: Json;
  let b: Json;
  let t1: Json;
  let t2: Json;
  let t3: Json;

  beforeAll(async () => {
    a = await item({}, uniq('Flour'));
    b = await item({}, uniq('Sugar'));
    await opening(a.id, store, '100');
    await opening(b.id, store, '100');
    t1 = await send(store, kitchen, [[a.id, '5']]);
    await receive(t1, ['4']);
    t2 = await send(store, kitchen, [[a.id, '3'], [b.id, '1']]);
    t3 = await send(store, kitchen, [[b.id, '2']]);
    await cancel(t3);
    await receive(await send(store, grill, [[a.id, '1']]), ['1']);
    const old = await send(store, kitchen, [[a.id, '50']]);
    await raw('UPDATE stock_transfer SET created_at = $2 WHERE id = $1', [old.id, at(-2, '12:00:00')]);
  });

  it('the list gains filters and row fields; the summary gains received_today', async () => {
    const list = await get('Owner', `/api/inventory/transfers?from_location_id=${store}&to_location_id=${kitchen}&date_from=${today}&date_to=${today}`);
    expect(list.map((r: Json) => r.id)).toEqual([t3.id, t2.id, t1.id]);
    const byId = Object.fromEntries(list.map((r: Json) => [r.id, r]));
    expect(byId[t1.id]).toMatchObject({ status: 'RECEIVED', status_reason: null, created_by_name: 'Owner Person', settled_at: expect.any(String) });
    expect(list.every((r: Json) => r.created_by_name === 'Owner Person')).toBe(true);
    // The runtime role reads only who created a transfer, never the audit's other columns.
    await expect(h.runtime.query('SELECT stock_transfer_id, action, actor_id FROM stock_transfer_audit LIMIT 1')).resolves.toBeDefined();
    for (const column of ['before_data', 'after_data', 'actor_role', 'branch_id', 'occurred_at', 'id', '*']) {
      await expect(h.runtime.query(`SELECT ${column} FROM stock_transfer_audit LIMIT 1`)).rejects.toThrow(/permission denied/);
    }
    expect(byId[t2.id]).toMatchObject({ status: 'SENT', settled_at: null });
    expect(byId[t3.id]).toMatchObject({ status: 'CANCELLED', status_reason: 'Galat bheja' });
    expect(Object.keys(byId[t1.id]).sort()).toEqual(['created_at', 'created_by_name', 'from_location_id', 'from_location_name', 'id', 'line_count',
      'live_version', 'requisition_number', 'settled_at', 'status', 'status_reason', 'to_location_id', 'to_location_name', 'transfer_number', 'updated_at']);
    expect((await get('Owner', `/api/inventory/transfers?to_location_id=${kitchen}&date_from=${day(-2)}&date_to=${day(-2)}`))).toHaveLength(1);
    expect(await get('Owner', `/api/inventory/transfers?to_location_id=${grill}&from_location_id=${kitchen}`)).toEqual([]);
    const summary = JSON.parse((await h.call('Owner', 'GET', '/api/inventory/transfers?limit=1&summary=true')).headers['x-transfer-summary'] as string);
    expect(summary).toMatchObject({ RECEIVED: 2, CANCELLED: 1, SENT: 2, received_today: 2 });
    // A receipt settled yesterday (Karachi) is not today's.
    const lines = (await h.admin.query('SELECT id FROM stock_transfer_line WHERE stock_transfer_id = $1', [t1.id])).rows.map(r => r.id);
    await raw('UPDATE stock_transfer_settlement SET created_at = $2 WHERE stock_transfer_line_id = ANY($1::uuid[])', [lines, at(-1, '23:59:59')]);
    try {
      expect(JSON.parse((await h.call('Owner', 'GET', '/api/inventory/transfers?summary=true')).headers['x-transfer-summary'] as string).received_today).toBe(1);
    } finally {
      await raw('UPDATE stock_transfer_settlement SET created_at = now() WHERE stock_transfer_line_id = ANY($1::uuid[])', [lines]);
    }
    for (const q of [`date_from=${day(1)}`, `date_from=${today}&date_to=${day(-1)}`, `date_from=${day(-400)}&date_to=${today}`]) {
      expect([q, await status('Owner', 'GET', `/api/inventory/transfers?${q}`)]).toEqual([q, [400, 'DATE_RANGE_INVALID']]);
    }
  });

  it('per item and per pair totals match the per-transfer list for the same filters; scope; CSV', async () => {
    const filters = `from_location_id=${store}&date_from=${today}&date_to=${today}`;
    const list: Json[] = await get('Owner', `/api/inventory/transfers?${filters}`);
    const items: Json[] = await get('Owner', `/api/inventory/transfers/by-item?${filters}`);
    const pairs: Json[] = await get('Owner', `/api/inventory/transfers/by-pair?${filters}`);
    const rowA = items.find(r => r.item_id === a.id && r.to_location_id === kitchen);
    expect(rowA).toMatchObject({ sent_quantity: '8.000000', received_quantity: '4.000000', in_transit_quantity: '3.000000', cancelled_quantity: '0.000000',
      from_location_name: 'Main Store', to_location_name: 'Pizza Kitchen', base_uom: expect.any(String) });
    expect(items.find(r => r.item_id === b.id)).toMatchObject({ sent_quantity: '1.000000', in_transit_quantity: '1.000000', cancelled_quantity: '2.000000' });
    // The 50 sent two days ago is outside the default (today).
    expect((await get('Owner', `/api/inventory/transfers/by-item?from_location_id=${store}`)).find((r: Json) => r.item_id === a.id && r.to_location_id === kitchen)
      .sent_quantity).toBe('8.000000');
    for (const pair of pairs) {
      const mine = list.filter(t => t.from_location_id === pair.from_location_id && t.to_location_id === pair.to_location_id);
      const sent = mine.filter(t => t.status === 'SENT');
      expect(pair).toMatchObject({
        transfer_count: mine.filter(t => t.status !== 'CANCELLED').length, in_transit_count: sent.length,
        received_count: mine.filter(t => t.status === 'RECEIVED').length, cancelled_count: mine.filter(t => t.status === 'CANCELLED').length,
        in_transit_line_count: sent.reduce((s, t) => s + t.line_count, 0),
      });
    }
    expect(pairs.map(p => p.to_location_name)).toEqual(['Grill Kitchen', 'Pizza Kitchen']);
    // Item search on code / name.
    expect((await get('Owner', `/api/inventory/transfers/by-item?search=${encodeURIComponent(b.item_name)}`)).map((r: Json) => r.item_id)).toEqual([b.id]);
    // Kitchen scope: the Grill route is invisible to the Pizza cook; another branch sees nothing.
    expect((await get('Cook', '/api/inventory/transfers/by-pair')).map((p: Json) => p.to_location_id)).toEqual([kitchen]);
    expect((await get('Cook', '/api/inventory/transfers/by-item')).every((r: Json) => r.to_location_id === kitchen)).toBe(true);
    expect(await get('Elsewhere', '/api/inventory/transfers/by-item')).toEqual([]);
    expect(await get('Elsewhere', '/api/inventory/transfers/by-pair')).toEqual([]);
    expect(await status('Screen', 'GET', '/api/inventory/transfers/by-item')).toEqual([403, 'STATION_NOT_ALLOWED']);
    expect(await status('Owner', 'GET', `/api/inventory/transfers/by-pair?date_to=${day(1)}`)).toEqual([400, 'DATE_RANGE_INVALID']);
    expect((await h.call('Owner', 'GET', '/api/inventory/transfers/by-pair?limit=5')).statusCode).toBe(400);
    const csv = async (view: string) => (await h.ok('Owner', 'GET', `/api/inventory/transfers/export.csv?view=${view}&${filters}`)).body.split('\r\n');
    const csvT = await csv('transfer');
    expect(csvT[0]).toBe('\ufefftransfer_number,created_at,from,to,status,demand_number,lines,sent_by,settled_at,reason');
    expect(csvT).toHaveLength(list.length + 2);
    expect(csvT[0]).not.toMatch(/rs|rate|cost/i);
    const csvI = await csv('item');
    expect(csvI[0]).toBe('\ufeffitem_code,item_name,unit,from,to,sent,received,in_transit,cancelled');
    expect(csvI).toHaveLength(items.length + 2);
    const csvP = await csv('pair');
    expect(csvP[0]).toBe('\ufefffrom,to,transfers,in_transit,received,cancelled,in_transit_lines');
    expect(csvP).toHaveLength(pairs.length + 2);
    expect((await h.call('Owner', 'GET', '/api/inventory/transfers/export.csv?view=other')).statusCode).toBe(400);
  });
});

describe('Abhi bhejna hai (4.2; acceptance 2, 4, 7)', () => {
  it('pending = progress can_send_quantity; waiting, rejected, closed and cancelled-demand lines absent; a cancelled transfer brings its quantity back', async () => {
    const rice = await item({}, uniq('Rice'));
    const oil = await item({}, uniq('Oil'));
    const saffron = await item({ needs_kitchen_approval: true }, uniq('Saffron'));
    const beans = await item({}, uniq('Beans'));
    await opening(rice.id, store, '40');
    const demand = await post('Cook', '/api/inventory/requisitions', {
      lines: [{ item_id: rice.id, quantity: '10' }, { item_id: oil.id, quantity: '4' }, { item_id: saffron.id, quantity: '1' }, { item_id: beans.id, quantity: '2' }],
    });
    const lineOf = (d: Json, thing: Json) => d.lines.find((l: Json) => l.item_id === thing.id);
    const sent = await post('Owner', `/api/inventory/requisitions/${demand.id}/send`, {
      from_location_id: store, confirmNegative: true, lines: [{ line_id: lineOf(demand, rice).id, quantity: '6' }],
    });
    await post('Owner', `/api/inventory/requisitions/${demand.id}/close-lines`, { lines: [{ line_id: lineOf(demand, beans).id, reason: 'Nahi chahiye' }] }, 200);
    const other = await post('GrillCook', '/api/inventory/requisitions', { lines: [{ item_id: oil.id, quantity: '7' }] });
    const dropped = await post('Cook', '/api/inventory/requisitions', { lines: [{ item_id: oil.id, quantity: '9' }] });
    await post('Cook', `/api/inventory/requisitions/${dropped.id}/cancel`, { reason: 'Galti' }, 200);
    const PENDING = '/api/inventory/requisitions/pending-lines';
    const mine = (rows: Json[], d: Json) => rows.filter(r => r.requisition_id === d.id);
    const check = async () => {
      const rows: Json[] = await get('Owner', `${PENDING}?source_location_id=${store}`);
      const detail = await get('Owner', `/api/inventory/requisitions/${demand.id}`);
      const expected = detail.lines.filter((l: Json) => Number(l.can_send_quantity) > 0)
        .map((l: Json) => [l.id, l.can_send_quantity, l.allowed_quantity, l.sent_quantity, l.closed_quantity]);
      expect(mine(rows, demand).map(r => [r.line_id, r.pending_quantity, r.allowed_quantity, r.sent_quantity, r.closed_quantity])).toEqual(expected);
      return rows;
    };
    const rows = await check();
    expect(mine(rows, demand).map(r => [r.item_id, r.pending_quantity])).toEqual([[rice.id, '4.000000'], [oil.id, '4.000000']]);
    expect(mine(rows, dropped)).toEqual([]);
    expect(mine(rows, other)).toHaveLength(1);
    const riceRow = mine(rows, demand)[0]!;
    expect(riceRow).toMatchObject({ kitchen_location_id: kitchen, kitchen_location_name: 'Pizza Kitchen', requested_quantity: '10.000000', line_no: 1 });
    const balance = (await get('Owner', `/api/inventory/stock/balances?item_id=${rice.id}&location_id=${store}`))[0].quantity;
    expect(riceRow.source_on_hand).toBe(balance);
    expect(mine(rows, demand)[1]!.source_on_hand).toBe('0.000000');
    // Oldest demand first.
    const order = rows.map(r => r.requisition_id).filter((id, i, all) => all.indexOf(id) === i);
    expect(order.indexOf(demand.id)).toBeLessThan(order.indexOf(other.id));
    // A cancelled transfer brings its quantity back.
    await cancel(sent.transfer);
    expect(mine(await check(), demand).map(r => r.pending_quantity)).toEqual(['10.000000', '4.000000']);
    // source_on_hand: null without stock.view or without a source.
    expect(mine(await get('Keeper', `${PENDING}?source_location_id=${store}`), demand).map(r => r.source_on_hand)).toEqual([null, null]);
    expect(mine(await get('Owner', PENDING), demand).map(r => r.source_on_hand)).toEqual([null, null]);
    expect(await status('Owner', 'GET', `${PENDING}?source_location_id=${randomUUID()}`)).toEqual([404, 'LOCATION_NOT_FOUND']);
    // Kitchen scope; filter; another branch.
    const cookRows: Json[] = await get('Cook', PENDING);
    expect(cookRows.every(r => r.kitchen_location_id === kitchen)).toBe(true);
    expect(mine(cookRows, other)).toEqual([]);
    expect((await get('Owner', `${PENDING}?kitchen_location_id=${grill}`)).every((r: Json) => r.kitchen_location_id === grill)).toBe(true);
    expect(await get('Elsewhere', PENDING)).toEqual([]);
    expect((await h.call('Owner', 'GET', `${PENDING}?status=OPEN`)).statusCode).toBe(400);
    expect(await status('Screen', 'GET', PENDING)).toEqual([403, 'STATION_NOT_ALLOWED']);
    // CSV: the store column only with stock.view and a source.
    const csvOwner = (await h.ok('Owner', 'GET', `${PENDING}/export.csv?source_location_id=${store}`)).body.split('\r\n');
    expect(csvOwner[0]).toMatch(/,pending,source_on_hand$/);
    const csvKeeper = (await h.ok('Keeper', 'GET', `${PENDING}/export.csv?source_location_id=${store}`)).body.split('\r\n');
    expect(csvKeeper[0]).toMatch(/,pending$/);
    expect(csvKeeper).toHaveLength((await get('Keeper', PENDING)).length + 2);
  });
});
