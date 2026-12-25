import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { BOOKING_MOVES, BOOKING_STATUSES, type BookingStatus } from '../../src/pos/domain/booking-schemas.js';
import { readFloor, readFreeTables } from '../../src/pos/persistence/floor-sql.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown } from './helpers/migrate-cli.js';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir 9.2 (docs/engineering/mahir-9.2-halls-bookings-contract.md 9, AC-1 … AC-15): halls, floor and bookings over HTTP as the
 * runtime role on real PostgreSQL. A booking is put into the past by the schema owner with the triggers off.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const h = createHarness('mahir92');
const f = pos3(h);
let m: Menu;

const B = '/api/pos/bookings';
const T = '/api/pos/tables';
const MINUTE = 60_000;
const DAY = 1440;
/** Karachi date and time of a moment. */
const local = (at: number) => {
  const text = new Date(at + 5 * 60 * MINUTE).toISOString();
  return { date: text.slice(0, 10), time: text.slice(11, 16) };
};
const dayAhead = (days: number) => local(Date.now() + days * DAY * MINUTE).date;
/** Every caller gets its own far day, so tests do not meet on a table. */
let farDay = 10;
const freshDay = () => dayAhead(farDay += 2);
const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
const answer = (response: { statusCode: number; json: () => Json }) => [response.statusCode, response.json().error];
const json = async (response: Promise<{ statusCode: number; body: string; json: () => Json }>, status = 200): Promise<Json> => {
  const r = await response;
  if (r.statusCode !== status) throw new Error(`${r.statusCode} ${r.body}`);
  return r.json();
};
const get = (who: string, url: string) => json(h.call(who, 'GET', url));
const body = (extra: Json = {}): Json => ({ date: dayAhead(3), time: '20:00', stay_minutes: 90, guests: 4, guest_name: 'Customer H', guest_phone: '0300-0000008',
  kind: 'REGULAR', table_ids: [], ...extra });
const book = (extra: Json = {}, who = 'Cashier') => json(post(who, B, body(extra)), 201);
const step = (who: string, b: Json, extra: Json) => h.call(who, 'POST', `${B}/${b.id}/steps`, { expected_version: b.version, ...extra });
const stepped = (b: Json, extra: Json) => json(step('Cashier', b, extra));
const patch = (who: string, b: Json, extra: Json) => h.call(who, 'PATCH', `${B}/${b.id}`, { expected_version: b.version, ...extra });
const table = async (extra: Json = {}, who = 'Owner') => json(h.call(who, 'POST', T, { name: uniq('T'), ...extra }), 201);
const hall = async (name = uniq('Hall'), who = 'Owner') => json(h.call(who, 'POST', '/api/pos/halls', { name }), 201);
const floorOf = async (id: string) => (await get('Cashier', '/api/pos/floor')).tables.find((t: Json) => t.id === id);
const freeOf = async (id: string, query: string) => (await get('Cashier', `${B}/free-tables?${query}`)).tables.find((t: Json) => t.id === id);
const when = (b: Json) => { const { date, time } = local(Date.parse(b.starts_at)); return `date=${date}&time=${time}&stay_minutes=${b.stay_minutes}`; };

/** Past the guards, as the schema owner. */
async function asOwner(sql: string, params: unknown[] = []) {
  const client = await h.admin.connect();
  try {
    await client.query('SET session_replication_role = replica');
    await client.query(sql, params);
  } finally {
    await client.query('SET session_replication_role = origin');
    client.release();
  }
}
/** Moves a booking so that it starts `minutes` from now (negative: ago), its holds with it. */
async function startIn(b: Json, minutes: number): Promise<Json> {
  await asOwner(`WITH moved AS (UPDATE pos_booking SET starts_at = now() + $2::float8 * interval '1 minute',
      ends_at = now() + ($2::float8 + stay_minutes) * interval '1 minute' WHERE id = $1 RETURNING id, starts_at, ends_at)
    UPDATE pos_booking_table bt SET hold_from = moved.starts_at, hold_until = moved.ends_at FROM moved WHERE bt.booking_id = moved.id`, [b.id, minutes]);
  return get('Cashier', `${B}/${b.id}`);
}
/** A booking on its own new table that starts in `minutes`. */
const soon = async (minutes: number, extra: Json = {}) => startIn(await book({ date: freshDay(), table_ids: [(await table()).id], ...extra }), minutes);
const dineIn = (tableId: string, extra: Json = {}) => ({ ...f.dineIn(f.burger(), '850.00'), pos_table_id: tableId, ...extra });
/** Rows this slice must not touch. */
async function untouched(): Promise<Json> {
  const out: Json = {};
  for (const name of ['pos_order', 'pos_order_line', 'kds_ticket', 'pos_bill', 'pos_payment', 'pos_cash_entry', 'pos_shift', 'pos_customer', 'pos_customer_ledger',
    'pos_money_audit', 'pos_order_draft', 'pos_business_day', 'stock_movement']) {
    out[name] = (await h.admin.query(`SELECT count(*)::int AS n, md5(COALESCE(string_agg(t::text, '|' ORDER BY t::text), '')) AS sum FROM ${name} t`)).rows[0];
  }
  return out;
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Viewer', 'CASHIER', { overrides: [['booking.manage', 'DENY']] });
  await h.addUser('Nothing', 'CASHIER', { overrides: [['booking.view', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Cashier', m.counter, '1000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('who may do what (AC-1)', () => {
  it('Cashier, Manager and Owner write, change, seat and cancel', async () => {
    for (const who of ['Cashier', 'Manager', 'Owner']) {
      const place = await table();
      let b = await book({ date: freshDay(), table_ids: [place.id] }, who);
      expect(b).toMatchObject({ status: 'BOOKED', state: 'BOOKED', version: 1, customer_id: null, tables: [{ id: place.id, name: place.name, seats: null }] });
      b = await json(patch(who, b, { guests: 7 }));
      b = await json(step(who, await startIn(b, 30), { status: 'SEATED' }));
      b = await json(step(who, b, { status: 'DONE' }));
      expect(b.history.map((e: Json) => [e.event_no, e.action, e.by_name])).toEqual([[1, 'CREATED', `${who} Person`], [2, 'CHANGED', `${who} Person`],
        [3, 'SEATED', `${who} Person`], [4, 'DONE', `${who} Person`]]);
      const second = await book({ date: freshDay() }, who);
      expect((await json(step(who, second, { status: 'CANCELLED', note: 'Phone par mana kiya' }))).status).toBe('CANCELLED');
    }
  });

  it('without the code 403; a STATION never; no login 401; setup only with pos.setup', async () => {
    const b = await book({ date: freshDay() });
    const day = `from=${dayAhead(0)}&to=${dayAhead(1)}`;
    for (const url of ['/api/pos/floor', `${B}?${day}`, `${B}/summary?${day}`, `${B}/free-tables?date=${dayAhead(1)}&time=20:00&stay_minutes=90`, `${B}/${b.id}`]) {
      const status = async (who: string) => (await h.call(who, 'GET', url)).statusCode;
      expect([url, await status('Nothing'), await status('Screen'), await status('Viewer')]).toEqual([url, 403, 403, 200]);
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
    for (const who of ['Viewer', 'Nothing', 'Screen']) {
      expect((await post(who, B, body())).statusCode).toBe(403);
      expect((await patch(who, b, { guests: 5 })).statusCode).toBe(403);
      expect((await step(who, b, { status: 'CANCELLED', note: 'x' })).statusCode).toBe(403);
    }
    for (const [method, url] of [['GET', '/api/pos/halls'], ['POST', '/api/pos/halls'], ['POST', `${T}/bulk`], ['PATCH', `${T}/bulk`], ['GET', T]] as const) {
      expect([url, (await h.call('Cashier', method, url, method === 'GET' ? undefined : {})).statusCode]).toEqual([url, 403]);
    }
    expect((await get('Cashier', `${B}/${b.id}`)).version).toBe(1);
  });
});

describe('halls, tables, waiters (AC-3, AC-4)', () => {
  it('a hall is made, renamed, listed with its tables; its name is unique; the audit has it', async () => {
    const made = await hall('Gents');
    expect(made).toMatchObject({ name: 'Gents', active: true, active_table_count: 0 });
    expect(answer(await h.call('Owner', 'POST', '/api/pos/halls', { name: 'gents' }))).toEqual([409, 'DUPLICATE_HALL_NAME']);
    expect(answer(await h.call('Owner', 'PATCH', `/api/pos/halls/${randomUUID()}`, { name: 'x' }))).toEqual([404, 'POS_HALL_NOT_FOUND']);
    const place = await table({ hall_id: made.id, seats: 6 });
    expect(place).toMatchObject({ hall_id: made.id, hall_name: 'Gents', seats: 6 });
    expect((await get('Owner', '/api/pos/halls?search=Gents'))[0].active_table_count).toBe(1);
    expect((await get('Owner', `${T}?hall_id=${made.id}`)).map((t: Json) => t.id)).toEqual([place.id]);
    expect((await get('Owner', `${T}?hall_id=none&limit=500`)).every((t: Json) => t.hall_id === null)).toBe(true);
    const audit = (await h.admin.query('SELECT entity_type, action, menu_version, after_data FROM menu_audit WHERE entity_id = ANY($1) ORDER BY occurred_at', [[made.id, place.id]])).rows;
    expect(audit.map(a => [a.entity_type, a.action, a.menu_version])).toEqual([['HALL', 'CREATE', null], ['TABLE', 'CREATE', null]]);
    expect(audit[1].after_data).toEqual(place);

    expect((await h.call('Owner', 'PATCH', `/api/pos/halls/${made.id}`, { active: false })).json()).toMatchObject({ error: 'HALL_HAS_TABLES', tables: [place.name] });
    await h.ok('Owner', 'PATCH', `${T}/${place.id}`, { active: false });
    await h.ok('Owner', 'PATCH', `/api/pos/halls/${made.id}`, { active: false });
    expect(answer(await h.call('Owner', 'PATCH', `${T}/${place.id}`, { active: true }))).toEqual([400, 'HALL_INVALID']);
    expect(answer(await h.call('Owner', 'POST', T, { name: uniq('T'), hall_id: made.id }))).toEqual([400, 'HALL_INVALID']);
    expect((await h.ok('Owner', 'PATCH', `${T}/${place.id}`, { active: true, hall_id: null })).json()).toMatchObject({ active: true, hall_id: null, seats: 6 });
  });

  it('many tables: all or none, the taken names listed, the order goes on after the hall\'s last', async () => {
    const family = await hall('Family');
    await table({ hall_id: family.id, sort_order: 40 });
    const { items } = await json(h.call('Owner', 'POST', `${T}/bulk`, { prefix: 'Table', from: 17, to: 20, hall_id: family.id, seats: 4 }), 201);
    expect(items.map((t: Json) => [t.name, t.sort_order, t.hall_name, t.seats])).toEqual([17, 18, 19, 20].map((n, i) => [`Table ${n}`, 41 + i, 'Family', 4]));
    const count = () => h.count('SELECT count(*) AS n FROM pos_table');
    const before = await count();
    expect((await h.call('Owner', 'POST', `${T}/bulk`, { prefix: 'table', from: 19, to: 22 })).json()).toMatchObject({ error: 'DUPLICATE_TABLE_NAME', names: ['table 19', 'table 20'] });
    expect(await count()).toBe(before);
    for (const bad of [{ prefix: 'X', from: 1, to: 101 }, { prefix: 'X', from: 5, to: 4 }, { prefix: '', from: 1, to: 2 }, { prefix: 'X', from: 1, to: 2, seats: 100 }]) {
      expect(answer(await h.call('Owner', 'POST', `${T}/bulk`, bad))).toEqual([400, 'VALIDATION_ERROR']);
    }
    // Two saves of the same numbers at once: one wins, the other lists the names.
    const twice = await Promise.all([1, 2].map(() => h.call('Owner', 'POST', `${T}/bulk`, { prefix: 'Race', from: 1, to: 30 })));
    expect(twice.map(r => r.statusCode).sort()).toEqual([201, 409]);
    expect(twice.find(r => r.statusCode === 409)!.json().names).toHaveLength(30);

    const ids = items.map((t: Json) => t.id);
    const changed = await json(h.call('Owner', 'PATCH', `${T}/bulk`, { ids: [ids[2], ids[0]], seats: 8 }));
    expect(changed.items.map((t: Json) => [t.name, t.seats, t.hall_id])).toEqual([['Table 19', 8, family.id], ['Table 17', 8, family.id]]);
    const cleared = await json(h.call('Owner', 'PATCH', `${T}/bulk`, { ids, hall_id: null, seats: 8 }));
    expect(cleared.items.every((t: Json) => t.hall_id === null && t.seats === 8)).toBe(true);
    const audits = async (id: string) => (await h.admin.query('SELECT action, before_data, after_data FROM menu_audit WHERE entity_id = $1 ORDER BY occurred_at', [id])).rows;
    const trail = await audits(ids[0]);
    expect(trail.map(a => [a.action, a.before_data?.seats, a.before_data?.hall_name, a.after_data.seats, a.after_data.hall_name]))
      .toEqual([['CREATE', undefined, undefined, 4, 'Family'], ['UPDATE', 4, 'Family', 8, 'Family'], ['UPDATE', 8, 'Family', 8, null]]);
    await json(h.call('Owner', 'PATCH', `${T}/bulk`, { ids, seats: 8 }));
    expect(await audits(ids[0])).toHaveLength(3);
    expect((await h.call('Owner', 'PATCH', `${T}/bulk`, { ids: [ids[0], m.table, randomUUID()], seats: 2 })).json().error).toBe('BOOKING_TABLE_INVALID');
    expect((await get('Owner', `${T}?search=Table 17`))[0].seats).toBe(8);
    expect(answer(await h.call('Owner', 'PATCH', `${T}/bulk`, { ids }))).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('tables come hall by hall in every list, those without a hall last; the setup list pages without gaps or doubles', async () => {
    const [who, branch] = ['Order', 'branch-order'];
    await h.addUser(who, 'OWNER', { branch });
    const lists = async () => {
      const paged: Json[] = [];
      let cursor = '';
      do {
        const page = await h.ok(who, 'GET', `${T}?limit=7${cursor}`);
        paged.push(...page.json());
        cursor = page.headers['x-next-cursor'] ? `&cursor=${encodeURIComponent(String(page.headers['x-next-cursor']))}` : '';
      } while (cursor);
      const all = [await get(who, `${T}?limit=500`), paged, (await get(who, '/api/pos/start')).tables, (await get(who, '/api/pos/floor')).tables,
        (await get(who, `${B}/free-tables?date=${dayAhead(1)}&time=20:00&stay_minutes=90`)).tables] as Json[][];
      return all.map(rows => rows.map(row => row.name as string));
    };
    const expectAll = async (names: string[]) => { for (const list of await lists()) expect(list).toEqual(names); };
    // Without halls: the table's order, then its name, as before this slice.
    for (const [name, sort_order] of [['Zeta', 1], ['beta', 2], ['Alpha', 2], ['Lawn 1', 0]] as const) await table({ name, sort_order }, who);
    await expectAll(['Lawn 1', 'Zeta', 'Alpha', 'beta']);
    // Four halls; two share their order (then by name), and every hall's own numbers start again at 1.
    const halls: Json[] = [];
    for (const [name, sort_order] of [['Gents', 1], ['Open', 3], ['Ladies', 2], ['Family', 2]] as const) {
      halls.push(await json(h.call(who, 'POST', '/api/pos/halls', { name, sort_order }), 201));
    }
    const names = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Table ${from + i}`);
    for (const [i, [from, to]] of ([[1, 16], [17, 32], [33, 48], [49, 60]] as const).entries()) {
      await json(h.call(who, 'POST', `${T}/bulk`, { prefix: 'Table', from, to, hall_id: halls[i]!.id }), 201);
    }
    await expectAll([...names(1, 16), ...names(49, 60), ...names(33, 48), ...names(17, 32), 'Lawn 1', 'Zeta', 'Alpha', 'beta']);
    const one = await get(who, `${T}?hall_id=${halls[1]!.id}&limit=10`);
    expect(one.map((t: Json) => t.name)).toEqual(names(17, 26));
    // A cursor of another list is refused, not misread.
    const other = Buffer.from(JSON.stringify([1, 'a', randomUUID()])).toString('base64url');
    expect(answer(await h.call(who, 'GET', `${T}?cursor=${other}`))).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('the waiter of a hall is preselected only when he is the only active one', async () => {
    const ladies = await hall('Ladies');
    const open = await hall('Open');
    const place = await table({ hall_id: ladies.id });
    const waiter = async (name: string) => json(h.call('Owner', 'POST', '/api/pos/waiters', { name: uniq(name) }), 201);
    const [ali, bilal] = [await waiter('Ali'), await waiter('Bilal')];
    expect(ali.halls).toEqual([]);
    const chosen = async () => (await get('Cashier', '/api/pos/start')).tables.find((t: Json) => t.id === place.id);
    expect(await chosen()).toEqual({ id: place.id, name: place.name, default_waiter_id: null });
    const set = (w: Json, extra: Json) => json(h.call('Owner', 'PATCH', `/api/pos/waiters/${w.id}`, extra));
    expect((await set(ali, { hall_ids: [open.id, ladies.id] })).halls).toEqual([{ id: ladies.id, name: 'Ladies' }, { id: open.id, name: 'Open' }]);
    expect((await chosen()).default_waiter_id).toBe(ali.id);
    await set(bilal, { hall_ids: [ladies.id] });
    expect((await chosen()).default_waiter_id).toBeNull();
    await set(ali, { active: false });
    expect((await chosen()).default_waiter_id).toBe(bilal.id);
    expect((await set(bilal, { hall_ids: [] })).halls).toEqual([]);
    expect((await chosen()).default_waiter_id).toBeNull();
    expect((await set(bilal, { hall_ids: [ladies.id] })).halls).toHaveLength(1);
    expect(await h.count('SELECT count(*) AS n FROM pos_waiter_hall WHERE waiter_id = $1', [bilal.id])).toBe(1);
    expect(await h.count(`SELECT count(*) AS n FROM menu_audit WHERE entity_id = $1 AND entity_type = 'WAITER'`, [bilal.id])).toBe(4);
    expect(answer(await h.call('Owner', 'PATCH', `/api/pos/waiters/${bilal.id}`, { hall_ids: [randomUUID()] }))).toEqual([400, 'HALL_INVALID']);
  });

  it('switching a table or hall off never passes a booking or a table saved at the same moment', async () => {
    for (let round = 0; round < 8; round += 1) {
      const date = freshDay();
      const room = await hall();
      const place = await table({ hall_id: room.id });
      const [booked, off] = await Promise.all([post('Cashier', B, body({ date, table_ids: [place.id] })), h.call('Owner', 'PATCH', `${T}/${place.id}`, { active: false })]);
      expect([[201, 409], [400, 200]]).toContainEqual([booked.statusCode, off.statusCode]);
      if (off.statusCode === 409) expect(off.json()).toMatchObject({ error: 'TABLE_HAS_BOOKINGS', bookings: [{ id: booked.json().id }] });
      else expect(booked.json()).toMatchObject({ error: 'BOOKING_TABLE_INVALID', table_ids: [place.id] });
      const empty = await hall();
      const [joined, closed] = await Promise.all([h.call('Owner', 'POST', T, { name: uniq('T'), hall_id: empty.id }), h.call('Owner', 'PATCH', `/api/pos/halls/${empty.id}`, { active: false })]);
      expect([[201, 409], [400, 200]]).toContainEqual([joined.statusCode, closed.statusCode]);
    }
  });

  it('a lapsed or finished booking does not keep a table on', async () => {
    const lapsed = await soon(-16);
    await h.ok('Owner', 'PATCH', `${T}/${lapsed.tables[0].id}`, { active: false });
    expect(answer(await step('Cashier', lapsed, { status: 'SEATED' }))).toEqual([400, 'BOOKING_TABLE_INVALID']);
    const seated = await stepped(await soon(10), { status: 'SEATED' });
    expect(answer(await h.call('Owner', 'PATCH', `${T}/${seated.tables[0].id}`, { active: false }))).toEqual([409, 'TABLE_HAS_BOOKINGS']);
    await stepped(seated, { status: 'DONE' });
    await h.ok('Owner', 'PATCH', `${T}/${seated.tables[0].id}`, { active: false });
  });
});

describe('the floor (AC-5)', () => {
  it('held from 60 minutes before the start until 15 minutes after it, to the second', async () => {
    const b = await book({ date: freshDay(), table_ids: [(await table()).id] });
    const id = b.tables[0].id;
    const start = Date.parse(b.starts_at);
    const at = async (offset: number) => {
      const moment = new Date(start + offset * MINUTE).toISOString();
      const row = (await readFloor(h.runtime, BRANCH, moment)).tables.find(t => t.id === id)!;
      const day = local(start);
      const free = (await readFreeTables(h.runtime, BRANCH, { ...day, stay_minutes: 60 }, moment)).tables.find(t => t.id === id)!;
      return [row.state, row.booking?.id ?? null, free.state];
    };
    expect(await at(-61)).toEqual(['FREE', null, 'BOOKED']);
    expect(await at(-60 - 1 / 60)).toEqual(['FREE', null, 'BOOKED']);
    expect(await at(-60)).toEqual(['HELD', b.id, 'BOOKED']);
    expect(await at(-59)).toEqual(['HELD', b.id, 'BOOKED']);
    expect(await at(14 + 59 / 60)).toEqual(['HELD', b.id, 'BOOKED']);
    expect(await at(15)).toEqual(['FREE', null, 'FREE']);
  });

  it('ORDER: from the order until it is Done and paid; guests and the oldest time of all orders; the next booking of today shows', async () => {
    const place = await table({ seats: 4 });
    expect(await floorOf(place.id)).toEqual({ id: place.id, name: place.name, hall_id: null, seats: 4, state: 'FREE', order: null, booking: null });
    const first = await f.send('Cashier', dineIn(place.id, { covers: 4 }));
    const second = await f.send('Cashier', dineIn(place.id, { covers: 2 }));
    expect(await floorOf(place.id)).toMatchObject({ state: 'ORDER', booking: null, order: { id: first.id, order_number: first.order_number, guests: 6, since: first.created_at } });
    const next = await startIn(await book({ date: freshDay(), table_ids: [place.id] }), 45);
    expect(await floorOf(place.id)).toMatchObject({ state: 'ORDER', booking: { id: next.id, guest_name: 'Customer H', version: 1 } });
    // Done first, not paid: still there. Then paid: the second order remains.
    await h.ok('Cashier', 'POST', `/api/pos/orders/${first.id}/done`, { confirm_not_ready: true }, 200);
    expect((await floorOf(place.id)).order.id).toBe(first.id);
    expect((await f.payLater('Cashier', first.id, f.payment('850.00', [f.cash('850.00')]))).statusCode).toBe(201);
    expect((await floorOf(place.id)).order).toMatchObject({ id: second.id, guests: 2 });
    // Paid first, the kitchen not Done: still there.
    expect((await f.payLater('Cashier', second.id, f.payment('850.00', [f.cash('850.00')]))).statusCode).toBe(201);
    expect((await floorOf(place.id)).state).toBe('ORDER');
    await h.ok('Cashier', 'POST', `/api/pos/orders/${second.id}/done`, { confirm_not_ready: true }, 200);
    expect(await floorOf(place.id)).toMatchObject({ state: 'HELD', order: null, booking: { id: next.id } });
  });

  it('a cancelled order and an order of a closed day do not count; an order without covers has no guests', async () => {
    const [one, two] = [await table(), await table()];
    const order = await f.send('Cashier', dineIn(one.id));
    expect((await floorOf(one.id)).order.guests).toBeNull();
    await json(post('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Guest left', expected_amount: '850.00' }), 201);
    expect((await floorOf(one.id)).state).toBe('FREE');
    await f.send('Cashier', dineIn(two.id));
    expect((await floorOf(two.id)).state).toBe('ORDER');
    const day = (await h.admin.query(`SELECT id FROM pos_business_day WHERE status = 'OPEN' AND branch_id = $1`, [BRANCH])).rows[0].id;
    await asOwner(`UPDATE pos_business_day SET status = 'CLOSED', closed_by = opened_by, closed_at = now() WHERE id = $1`, [day]);
    expect((await floorOf(two.id)).state).toBe('FREE');
    await asOwner(`UPDATE pos_business_day SET status = 'OPEN', closed_by = NULL, closed_at = NULL WHERE id = $1`, [day]);
  });

  it('SEATED, then DONE by itself after the planned end, but not while an order runs on one of its tables (B-9)', async () => {
    const [a, b] = [await table(), await table()];
    let seated = await stepped(await startIn(await book({ date: freshDay(), table_ids: [a.id, b.id] }), 10), { status: 'SEATED' });
    expect((await floorOf(a.id))).toMatchObject({ state: 'SEATED', booking: { id: seated.id, state: 'SEATED' } });
    await f.send('Cashier', dineIn(a.id));
    seated = await startIn(seated, -91);
    expect(seated.state).toBe('SEATED');
    expect([(await floorOf(a.id)).state, (await floorOf(b.id)).state]).toEqual(['ORDER', 'SEATED']);
    const alone = await startIn(await stepped(await soon(10), { status: 'SEATED' }), -91);
    expect(alone).toMatchObject({ state: 'DONE', status: 'SEATED' });
    expect((await floorOf(alone.tables[0].id)).state).toBe('FREE');
    expect(answer(await step('Cashier', alone, { status: 'BOOKED', note: 'x' }))).toEqual([409, 'BOOKING_OVER']);
    expect((await stepped(alone, { status: 'DONE' })).status).toBe('DONE');
  });

  it('counts equal the tables; halls; upcoming', async () => {
    const floor = await get('Viewer', '/api/pos/floor');
    const of = (state: string) => floor.tables.filter((t: Json) => t.state === state).length;
    expect(floor.counts).toMatchObject({ free: of('FREE'), order: of('ORDER'), held: of('HELD'), tables: floor.tables.length });
    expect(floor.halls.map((x: Json) => x.name)).toContain('Family');
    const today = await get('Viewer', `${B}?from=${dayAhead(0)}&to=${dayAhead(0)}&state=WAITING,BOOKED&limit=500`);
    expect(floor.counts.upcoming).toBe(today.length);
  });
});

describe('writing a booking (B-2 to B-4, B-10, B-11)', () => {
  it('without tables it waits and holds nothing; with tables it is booked; the customer comes from the phone only', async () => {
    const customer = await f.customer({ phone: '0301-5556677' });
    const waiting = await book({ date: freshDay(), guest_phone: '+923015556677', request: ' Birthday ', kind: 'EVENT' });
    expect(waiting).toMatchObject({ status: 'WAITING', tables: [], customer_id: customer.id, request: 'Birthday', kind: 'EVENT' });
    expect(answer(await post('Cashier', B, body({ customer_id: customer.id })))).toEqual([400, 'VALIDATION_ERROR']);
    const place = await table();
    const booked = await json(patch('Cashier', waiting, { table_ids: [place.id], guest_phone: '0300 9999999' }));
    expect(booked).toMatchObject({ status: 'BOOKED', customer_id: null, version: 2 });
    const back = await json(patch('Cashier', booked, { table_ids: [] }));
    expect(back).toMatchObject({ status: 'WAITING', tables: [] });
    expect(back.history.map((e: Json) => e.action)).toEqual(['CREATED', 'BOOKED', 'WAITING']);
    expect(back.history[1].after.tables).toMatchObject([{ name: place.name, held: true }]);
    expect((await json(patch('Cashier', back, { guests: back.guests }))).version).toBe(3);
  });

  it('refuses a past start, more than 365 days, and unknown tables; the seats only warn', async () => {
    const past = local(Date.now() - 5 * MINUTE);
    expect(answer(await post('Cashier', B, body(past)))).toEqual([400, 'BOOKING_TIME_INVALID']);
    expect(answer(await post('Cashier', B, body({ date: dayAhead(367) })))).toEqual([400, 'BOOKING_TIME_INVALID']);
    const unknown = randomUUID();
    expect((await post('Cashier', B, body({ table_ids: [unknown] }))).json()).toMatchObject({ error: 'BOOKING_TABLE_INVALID', table_ids: [unknown] });
    for (const bad of [{ stay_minutes: 45 }, { guests: 0 }, { guests: 501 }, { guest_name: ' ' }, { guest_phone: 'abc' }, { kind: 'PARTY' }, { time: '24:00' }, { date: '2027-02-30' }]) {
      expect(answer(await post('Cashier', B, body(bad)))).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect((await book({ date: freshDay(), guests: 500, table_ids: [(await table({ seats: 2 })).id] })).status).toBe('BOOKED');
    expect(answer(await h.call('Cashier', 'POST', B, body()))).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
  });

  it('a stay past midnight belongs to its start day and blocks 00:30 of the next day (AC-9)', async () => {
    const place = await table();
    farDay += 2;
    const [day, next] = [dayAhead(farDay), dayAhead(farDay + 1)];
    farDay += 2;
    const late = await book({ date: day, time: '23:00', stay_minutes: 180, table_ids: [place.id] });
    const on = async (date: string) => (await get('Cashier', `${B}?from=${date}&to=${date}`)).map((b: Json) => b.id);
    expect([(await on(day)).includes(late.id), (await on(next)).includes(late.id)]).toEqual([true, false]);
    expect(await freeOf(place.id, `date=${next}&time=00:30&stay_minutes=60`)).toMatchObject({ state: 'BOOKED', booking: { starts_at: late.starts_at, ends_at: late.ends_at } });
    const refused = await post('Cashier', B, body({ date: next, time: '00:30', table_ids: [place.id] }));
    expect(refused.json()).toMatchObject({ error: 'BOOKING_TABLE_TAKEN', tables: [{ id: place.id, name: place.name, starts_at: late.starts_at, ends_at: late.ends_at }] });
    // 23:00 + 3 hours ends at 02:00: back to back fits.
    const early = await book({ date: next, time: '02:00', table_ids: [place.id] });
    expect(await on(next)).toContain(early.id);
  });

  it('the list: states, pages, the summary (guests and next without cancelled, no-show and lapsed)', async () => {
    farDay += 2;
    const date = dayAhead(farDay);
    farDay += 2;
    const made = [];
    for (const [i, time] of ['19:00', '13:00', '20:30', '21:00'].entries()) made.push(await book({ date, time, guests: i + 1, table_ids: i === 2 ? [(await table()).id] : [] }));
    await stepped(made[1]!, { status: 'CANCELLED', note: 'Nahi aana' });
    const list = async (query = '') => (await get('Cashier', `${B}?from=${date}&to=${date}${query}`)) as unknown as Json[];
    expect((await list()).map(b => b.id)).toEqual([made[1], made[0], made[2], made[3]].map(b => b!.id));
    expect((await list('&state=BOOKED,CANCELLED')).map(b => b.id)).toEqual([made[1]!.id, made[2]!.id]);
    const page = await h.ok('Cashier', 'GET', `${B}?from=${date}&to=${date}&limit=3`);
    expect([...page.json(), ...await list(`&limit=3&cursor=${String(page.headers['x-next-cursor'])}`)]).toEqual(await list());
    expect(Object.keys((await list())[0]!).sort()).toEqual(['created_at', 'customer_id', 'ends_at', 'guest_name', 'guest_phone', 'guests', 'id', 'kind', 'request',
      'starts_at', 'state', 'status', 'stay_minutes', 'tables', 'version']);
    expect(await get('Cashier', `${B}/summary?from=${date}&to=${date}`)).toEqual({ guests: 8, bookings: 3, next_at: made[0]!.starts_at, missed: 1 });
    expect(answer(await h.call('Cashier', 'GET', `${B}?from=${dayAhead(0)}&to=${dayAhead(62)}`))).toEqual([400, 'VALIDATION_ERROR']);
    expect((await h.call('Cashier', 'GET', `${B}?from=${dayAhead(0)}&to=${dayAhead(61)}`)).statusCode).toBe(200);
  });
});

describe('one table, one time (AC-6, AC-10)', () => {
  it('twenty bookings at once: one 201, nineteen BOOKING_TABLE_TAKEN', async () => {
    const place = await table();
    const date = freshDay();
    const all = await Promise.all(Array.from({ length: 20 }, (_, i) => post(['Cashier', 'Manager', 'Owner'][i % 3]!, B, body({ date, table_ids: [place.id] }))));
    expect(all.map(r => r.statusCode).sort()).toEqual([201, ...Array.from({ length: 19 }, () => 409)]);
    expect(all.filter(r => r.statusCode === 409).every(r => r.json().error === 'BOOKING_TABLE_TAKEN')).toBe(true);
    expect(await h.count('SELECT count(*) AS n FROM pos_booking_table WHERE pos_table_id = $1', [place.id])).toBe(1);
    await book({ date, time: '21:30', table_ids: [place.id] });
    await book({ date, time: '18:30', table_ids: [place.id] });
    expect(answer(await post('Cashier', B, body({ date, time: '21:29', stay_minutes: 60, table_ids: [place.id] })))).toEqual([409, 'BOOKING_TABLE_TAKEN']);
  });

  it('two bookings with the same two tables in opposite order: one wins, no deadlock error', async () => {
    for (let round = 0; round < 5; round += 1) {
      const [a, b] = [(await table()).id, (await table()).id];
      const date = freshDay();
      const both = await Promise.all([[a, b], [b, a]].map(ids => post('Cashier', B, body({ date, table_ids: ids }))));
      expect(both.map(r => r.statusCode).sort()).toEqual([201, 409]);
      const winner = both.find(r => r.statusCode === 201)!.json();
      expect(winner.tables.map((t: Json) => t.id)).toEqual(winner.tables[0].id === a ? [a, b] : [b, a]);
    }
  });

  it('two people on the same version: one 200, one 409 with the current booking, one new event', async () => {
    const b = await book({ date: freshDay() });
    const both = await Promise.all([patch('Cashier', b, { guests: 9 }), patch('Manager', b, { guests: 10 })]);
    expect(both.map(r => r.statusCode).sort()).toEqual([200, 409]);
    const refused = both.find(r => r.statusCode === 409)!.json();
    expect(refused).toMatchObject({ error: 'BOOKING_CHANGED', current: both.find(r => r.statusCode === 200)!.json() });
    expect(await h.count('SELECT count(*) AS n FROM pos_booking_event WHERE booking_id = $1', [b.id])).toBe(2);
  });

  it('the same key and body gives the first booking again, also at the same moment; another body 409', async () => {
    const k = key();
    const send = body({ date: freshDay(), table_ids: [(await table()).id] });
    const [a, b] = await Promise.all([post('Cashier', B, send, k), post('Cashier', B, send, k)]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(a.json()).toEqual(b.json());
    expect([a, b].filter(x => x.headers['idempotent-replay'] === 'true')).toHaveLength(1);
    expect(answer(await post('Cashier', B, { ...send, guests: 5 }, k))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
  });

  it('a move to another time or table checks the new place and gives the old one free', async () => {
    const [a, b] = [(await table()).id, (await table()).id];
    const date = freshDay();
    const one = await book({ date, table_ids: [a] });
    const two = await book({ date, table_ids: [b] });
    expect(answer(await patch('Cashier', one, { table_ids: [b] }))).toEqual([409, 'BOOKING_TABLE_TAKEN']);
    expect((await get('Cashier', `${B}/${one.id}`)).version).toBe(1);
    const moved = await json(patch('Cashier', two, { time: '22:00', table_ids: [a, b] }));
    expect(moved.tables.map((t: Json) => t.id)).toEqual([a, b]);
    expect(answer(await patch('Cashier', one, { stay_minutes: 180 }))).toEqual([409, 'BOOKING_TABLE_TAKEN']);
    await json(patch('Cashier', one, { table_ids: [b] }));
  });
});

describe('fifteen minutes (AC-7)', () => {
  it('after 15 minutes the table is free without any write; a new booking takes it and leaves one RELEASED row; the late guest is refused', async () => {
    const b = await soon(-15);
    const id = b.tables[0].id;
    expect(b).toMatchObject({ state: 'LAPSED', status: 'BOOKED', version: 1 });
    expect((await floorOf(id)).state).toBe('FREE');
    const soonAfter = local(Date.now() + 20 * MINUTE);
    expect((await freeOf(id, `date=${soonAfter.date}&time=${soonAfter.time}&stay_minutes=60`)).state).toBe('FREE');
    const taker = await json(post('Manager', B, body({ ...soonAfter, stay_minutes: 60, table_ids: [id] })), 201);
    const released = await get('Cashier', `${B}/${b.id}`);
    expect(released).toMatchObject({ state: 'LAPSED', status: 'BOOKED', version: 2 });
    expect(released.history.map((e: Json) => [e.action, e.by_name])).toEqual([['CREATED', 'Cashier Person'], ['RELEASED', 'Manager Person']]);
    expect((await step('Cashier', b, { status: 'SEATED' })).json()).toMatchObject({ error: 'BOOKING_CHANGED', current: { version: 2 } });
    expect((await step('Cashier', released, { status: 'SEATED' })).json()).toMatchObject({ error: 'BOOKING_TABLE_TAKEN', tables: [{ id, starts_at: taker.starts_at }] });
    // Another table in the same step.
    const other = await table();
    expect(await stepped(released, { status: 'SEATED', table_ids: [other.id] })).toMatchObject({ status: 'SEATED', tables: [{ id: other.id }] });
  });

  it('the late guest gets his table when nobody took it, also after a release; a lapsed booking changes only with a new time', async () => {
    const b = await soon(-20);
    expect(answer(await patch('Cashier', b, { guests: 6 }))).toEqual([400, 'BOOKING_TIME_INVALID']);
    expect((await stepped(b, { status: 'SEATED' })).state).toBe('SEATED');
    const moved = await soon(-20);
    const again = await json(patch('Cashier', moved, { date: freshDay(), guests: 6 }));
    expect(again).toMatchObject({ state: 'BOOKED', guests: 6 });
    expect(await freeOf(moved.tables[0].id, when(again))).toMatchObject({ state: 'BOOKED' });
    const inTime = await soon(-14);
    expect((await json(patch('Cashier', inTime, { guests: 6 }))).state).toBe('BOOKED');
    const waiting = await startIn(await book({ date: freshDay() }), -16);
    expect(waiting.state).toBe('LAPSED');
    expect(answer(await step('Cashier', waiting, { status: 'BOOKED', table_ids: [(await table()).id] }))).toEqual([400, 'BOOKING_TIME_INVALID']);
  });

  it('a new booking and the late guest at once: exactly one wins', async () => {
    for (let round = 0; round < 6; round += 1) {
      const b = await soon(-16);
      const [taker, late] = await Promise.all([
        post('Manager', B, body({ ...local(Date.now() + 5 * MINUTE), stay_minutes: 60, table_ids: [b.tables[0].id] })), step('Cashier', b, { status: 'SEATED' })]);
      expect([[201, 409], [409, 200]]).toContainEqual([taker.statusCode, late.statusCode]);
    }
  });
});

describe('steps (AC-8)', () => {
  it('every move of B-5 works, every other is 409, and what is refused changes nothing', async () => {
    const inStatus = async (status: BookingStatus): Promise<Json> => {
      const b = status === 'WAITING' ? await startIn(await book({ date: freshDay() }), -5) : await soon(-5);
      if (status === 'WAITING' || status === 'BOOKED') return b;
      if (status === 'DONE') return stepped(await stepped(b, { status: 'SEATED' }), { status: 'DONE' });
      return stepped(b, { status, note: 'Wajah' });
    };
    for (const from of BOOKING_STATUSES) {
      for (const to of BOOKING_STATUSES) {
        const b = await inStatus(from);
        const response = await step('Cashier', b, { status: to, note: 'Wajah', ...(['BOOKED', 'SEATED'].includes(to) && from === 'WAITING' ? { table_ids: [(await table()).id] } : {}) });
        const allowed = BOOKING_MOVES[from].includes(to);
        expect([from, to, ...answer(response)]).toEqual([from, to, ...(allowed ? [200, undefined] : [409, 'BOOKING_STATUS_INVALID'])]);
        const after = await get('Cashier', `${B}/${b.id}`);
        expect([after.status, after.version]).toEqual(allowed ? [to, b.version + 1] : [from, b.version]);
        expect(await h.count('SELECT count(*) AS n FROM pos_booking_table WHERE booking_id = $1 AND held', [b.id])).toBe(['BOOKED', 'SEATED'].includes(after.status) ? 1 : 0);
      }
    }
  }, 60_000);

  it('notes, early and over limits, tables required, a running order asks first', async () => {
    const far = await soon(121);
    expect(answer(await step('Cashier', far, { status: 'SEATED' }))).toEqual([409, 'BOOKING_TOO_EARLY']);
    expect(answer(await step('Cashier', far, { status: 'NO_SHOW' }))).toEqual([409, 'BOOKING_TOO_EARLY']);
    expect(answer(await step('Cashier', far, { status: 'CANCELLED' }))).toEqual([400, 'BOOKING_NOTE_REQUIRED']);
    const early = await stepped(await soon(119), { status: 'SEATED' });
    expect((await floorOf(early.tables[0].id)).state).toBe('SEATED');
    // Coming early moves the hold's beginning to now; taken back, it starts again at the booked time.
    const now = local(Date.now() + 2 * MINUTE);
    expect((await freeOf(early.tables[0].id, `date=${now.date}&time=${now.time}&stay_minutes=60`)).state).toBe('BOOKED');
    expect(answer(await step('Cashier', early, { status: 'BOOKED' }))).toEqual([400, 'BOOKING_NOTE_REQUIRED']);
    const back = await stepped(early, { status: 'BOOKED', note: 'Ghalti se' });
    expect((await freeOf(early.tables[0].id, `date=${now.date}&time=${now.time}&stay_minutes=60`)).state).toBe('FREE');
    expect(back.history.at(-1)).toMatchObject({ action: 'BOOKED', note: 'Ghalti se' });

    expect(answer(await step('Cashier', await soon(-91), { status: 'SEATED' }))).toEqual([409, 'BOOKING_OVER']);
    expect(answer(await step('Cashier', await startIn(await book({ date: freshDay() }), 5), { status: 'SEATED' }))).toEqual([400, 'BOOKING_TABLES_REQUIRED']);

    const b = await soon(10);
    const place = b.tables[0];
    await f.send('Cashier', dineIn(place.id));
    expect(await freeOf(place.id, when(await soon(30)))).toMatchObject({ state: 'BOOKED' });
    expect(await freeOf(place.id, `${when(b)}&booking_id=${b.id}`)).toMatchObject({ state: 'BUSY' });
    expect((await step('Cashier', b, { status: 'SEATED' })).json()).toMatchObject({ error: 'BOOKING_TABLE_BUSY', tables: [{ id: place.id, name: place.name }] });
    const seated = await stepped(b, { status: 'SEATED', allow_busy: true });
    expect(await freeOf(place.id, `${when(b)}&booking_id=${b.id}`)).toMatchObject({ state: 'FREE' });
    // Seated: only the tables change.
    expect(answer(await patch('Cashier', seated, { guests: 2 }))).toEqual([409, 'BOOKING_STATUS_INVALID']);
    expect(answer(await patch('Cashier', seated, { table_ids: [] }))).toEqual([400, 'BOOKING_TABLES_REQUIRED']);
    const other = await table();
    expect(await json(patch('Cashier', seated, { table_ids: [other.id] }))).toMatchObject({ status: 'SEATED', tables: [{ id: other.id }] });
    expect(answer(await patch('Cashier', await stepped(await soon(-1), { status: 'NO_SHOW' }), { guests: 2 }))).toEqual([409, 'BOOKING_STATUS_INVALID']);
  });
});

describe('another branch (AC-13)', () => {
  it('nothing of it shows or can be used', async () => {
    const room = await hall(uniq('Hamara'));
    const place = await table({ hall_id: room.id });
    const mine = await book({ date: freshDay(), table_ids: [place.id] });
    const day = local(Date.parse(mine.starts_at)).date;
    expect(await get('Other', '/api/pos/floor')).toMatchObject({ tables: [], halls: [], counts: { free: 0, tables: 0, order: 0, held: 0, upcoming: 0 } });
    expect(await get('Other', `${B}?from=${day}&to=${day}`)).toEqual([]);
    expect(await get('Other', `${B}/summary?from=${day}&to=${day}`)).toEqual({ guests: 0, bookings: 0, next_at: null, missed: 0 });
    expect(await get('Other', `${B}/free-tables?${when(mine)}`)).toEqual({ tables: [] });
    for (const url of ['/api/pos/halls', T, '/api/pos/waiters']) expect(await get('Other', url)).toEqual([]);
    expect(await get('Other', `${T}?hall_id=${room.id}`)).toEqual([]);
    expect(answer(await h.call('Other', 'GET', `${B}/${mine.id}`))).toEqual([404, 'BOOKING_NOT_FOUND']);
    expect(answer(await h.call('Other', 'GET', `${B}/not-an-id`))).toEqual([404, 'BOOKING_NOT_FOUND']);
    expect(answer(await patch('Other', mine, { guests: 1 }))).toEqual([404, 'BOOKING_NOT_FOUND']);
    expect(answer(await step('Other', mine, { status: 'CANCELLED', note: 'x' }))).toEqual([404, 'BOOKING_NOT_FOUND']);
    expect(answer(await h.call('Other', 'PATCH', `/api/pos/halls/${room.id}`, { name: 'x' }))).toEqual([404, 'POS_HALL_NOT_FOUND']);
    expect(answer(await post('Other', B, body({ table_ids: [place.id] })))).toEqual([400, 'BOOKING_TABLE_INVALID']);
    expect(answer(await h.call('Other', 'POST', T, { name: 'x', hall_id: room.id }))).toEqual([400, 'HALL_INVALID']);
    expect(answer(await h.call('Other', 'POST', `${T}/bulk`, { prefix: 'x', from: 1, to: 1, hall_id: room.id }))).toEqual([400, 'HALL_INVALID']);
    expect(answer(await h.call('Other', 'PATCH', `${T}/bulk`, { ids: [place.id], seats: 1 }))).toEqual([400, 'BOOKING_TABLE_INVALID']);
  });
});

describe('the database itself (AC-11, AC-15)', () => {
  const inTx = async (statements: [string, unknown[]][]) => {
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      for (const [sql, params] of statements) await client.query(sql, params);
      await client.query('COMMIT');
      return 'committed';
    } catch (error) {
      await client.query('ROLLBACK');
      return (error as Error).message;
    } finally {
      client.release();
    }
  };

  it('the runtime role changes or deletes no history and no fixed column; no change without its event, no booking without its hold', async () => {
    const b = await soon(60);
    const [cashier, place] = [h.users.Cashier!.id, b.tables[0].id];
    for (const name of ['pos_booking_event', 'pos_booking_table', 'pos_booking', 'pos_hall', 'pos_waiter_hall']) {
      for (const sql of [`DELETE FROM ${name}`, `TRUNCATE ${name} CASCADE`, `UPDATE ${name} SET created_at = now()`]) expect(await inTx([[sql, []]])).toMatch(/permission denied/);
      await expect(h.admin.query(`DELETE FROM ${name}`)).rejects.toThrow(/never deleted/);
    }
    await expect(h.admin.query(`UPDATE pos_booking_event SET note = 'x'`)).rejects.toThrow(/never changed/);
    expect(await inTx([[`UPDATE pos_booking SET created_by = $1`, [cashier]]])).toMatch(/permission denied/);
    await expect(h.admin.query(`UPDATE pos_booking SET request_key = 'x', version = version + 1 WHERE id = $1`, [b.id])).rejects.toThrow(/do not change/);

    const raise = (set: string): [string, unknown[]] => [`UPDATE pos_booking SET ${set}, version = version + 1 WHERE id = $1`, [b.id]];
    const event = (no: number, action: string, note: string | null = null, who = cashier): [string, unknown[]] =>
      ['INSERT INTO pos_booking_event (id, branch_id, booking_id, event_no, action, note, created_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)', [BRANCH, b.id, no, action, note, who]];
    const free: [string, unknown[]] = ['UPDATE pos_booking_table SET held = false WHERE booking_id = $1', [b.id]];
    expect(await inTx([raise('guests = 9')])).toMatch(/Version 2 of a booking has no history row/);
    expect(await inTx([[`UPDATE pos_booking SET guests = 9 WHERE id = $1`, [b.id]]])).toMatch(/raises the version/);
    expect(await inTx([free])).toMatch(/no history row of its state/);
    expect(await inTx([raise('guests = 9'), free, event(2, 'CHANGED')])).toMatch(/holds exactly its chosen tables/);
    expect(await inTx([raise('guests = 9'), event(2, 'CHANGED'), free])).toMatch(/no history row of its state/);
    expect(await inTx([raise(`status = 'CANCELLED'`), event(2, 'CANCELLED', 'x')])).toMatch(/holds no table/);
    expect(await inTx([raise(`status = 'CANCELLED'`), free, event(2, 'CANCELLED')])).toMatch(/BOOKING_NOTE_REQUIRED/);
    expect(await inTx([raise(`status = 'DONE'`)])).toMatch(/cannot go from BOOKED to DONE/);
    expect(await inTx([raise('released_at = now()')])).toMatch(/Only a lapsed booking/);
    expect(await inTx([raise('guests = 9'), event(2, 'RELEASED')])).toMatch(/is CHANGED, not RELEASED/);
    for (const who of ['Screen', 'Other']) expect(await inTx([raise('guests = 9'), event(2, 'CHANGED', null, h.users[who]!.id)])).toMatch(/active user of its branch/);
    expect(await inTx([raise(`starts_at = now() - interval '1 minute'`)])).toMatch(/BOOKING_TIME_INVALID/);
    const create = (id: string, status: string): [string, unknown[]] => [`INSERT INTO pos_booking (id, branch_id, status, starts_at, stay_minutes, guests, guest_name, guest_phone,
      kind, request_key, request_hash, created_by) SELECT $1, $2, $3, starts_at, 90, 2, 'Ali', '0300 1234567', 'REGULAR', $4, repeat('a', 64), $5 FROM pos_booking WHERE id = $6`,
    [id, BRANCH, status, id, cashier, b.id]];
    const firstEvent = (id: string): [string, unknown[]] => [event(1, 'CREATED')[0], [BRANCH, id, 1, 'CREATED', null, cashier]];
    const one = randomUUID();
    expect(await inTx([create(one, 'BOOKED'), firstEvent(one)])).toMatch(/holds exactly its chosen tables/);
    // The constraint alone, without the service: the same table at the same time.
    const hold: [string, unknown[]] = [`INSERT INTO pos_booking_table (id, branch_id, booking_id, pos_table_id, position, chosen, held, hold_from, hold_until)
      SELECT gen_random_uuid(), $1, $2, $3, 1, true, true, starts_at, ends_at FROM pos_booking WHERE id = $2`, [BRANCH, one, place]];
    expect(await inTx([create(one, 'BOOKED'), hold, firstEvent(one)])).toMatch(/pos_booking_table_no_double/);
    expect(await inTx([create(one, 'WAITING'), hold, firstEvent(one)])).toMatch(/Only a booked or seated booking/);
    expect(await inTx([create(one, 'WAITING'), firstEvent(one)])).toBe('committed');
    expect((await get('Cashier', `${B}/${b.id}`)).version).toBe(1);
  });

  it('a table that a booking holds and a hall with tables are not switched off, also directly in SQL', async () => {
    const off = (name: string, id: string) => inTx([[`UPDATE ${name} SET active = false WHERE id = $1`, [id]]]);
    const booked = await soon(60);
    const seated = await stepped(await soon(10), { status: 'SEATED' });
    for (const b of [booked, seated]) expect(await off('pos_table', b.tables[0].id)).toMatch(/^TABLE_HAS_BOOKINGS/);
    await startIn(booked, -16);
    expect(await off('pos_table', booked.tables[0].id)).toBe('committed');
    await stepped(seated, { status: 'DONE' });
    expect(await off('pos_table', seated.tables[0].id)).toBe('committed');
    const room = await hall();
    const place = await table({ hall_id: room.id });
    expect(await off('pos_hall', room.id)).toMatch(/^HALL_HAS_TABLES/);
    expect(await off('pos_table', place.id)).toBe('committed');
    expect(await off('pos_hall', room.id)).toBe('committed');
  });

  it('a table renamed between the history row and COMMIT does not stop the booking; the history keeps the name of then', async () => {
    const b = await soon(60);
    const client = await h.runtime.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE pos_booking SET guests = 9, version = version + 1 WHERE id = $1', [b.id]);
      await client.query(`INSERT INTO pos_booking_event (id, branch_id, booking_id, event_no, action, created_by) VALUES (gen_random_uuid(), $1, $2, 2, 'CHANGED', $3)`,
        [BRANCH, b.id, h.users.Cashier!.id]);
      await h.ok('Owner', 'PATCH', `${T}/${b.tables[0].id}`, { name: uniq('Naya naam') });
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    const after = await get('Cashier', `${B}/${b.id}`);
    expect(after).toMatchObject({ guests: 9, version: 2 });
    expect(after.tables[0].name).toMatch(/^Naya naam/);
    expect(after.history[1].after.tables).toMatchObject([{ id: b.tables[0].id, name: b.tables[0].name, held: true }]);
  });

  it('orders, bills, payments, shifts, customers and days stay as they are through all of a booking', async () => {
    const b = await soon(20);
    await f.send('Cashier', dineIn(b.tables[0].id));
    const before = await untouched();
    const seated = await stepped(await json(patch('Cashier', b, { guests: 3 })), { status: 'SEATED', allow_busy: true });
    await stepped(seated, { status: 'DONE' });
    const lapsed = await soon(-16);
    await book({ ...local(Date.now() + 10 * MINUTE), table_ids: [lapsed.tables[0].id] });
    await get('Cashier', '/api/pos/floor');
    expect(await untouched()).toEqual(before);
  });
});

describe('migration 202612310610 (AC-2, AC-14)', () => {
  const connectionString = process.env.TEST_DATABASE_URL!;
  const MIGRATION = '202612310610_pos_halls_bookings';
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `mahir92up_${suffix}`;
  const role = `mahir92up_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
  const rows = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  /** Functions, types, columns, constraints, indexes, triggers and the role lists. */
  const state = async () => (await rows(`
    SELECT 'f ' || pg_get_functiondef(p.oid) AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f' AND p.prolang <> 12
    UNION ALL SELECT 'y ' || t.typname || ' ' || t.typtype::text FROM pg_type t WHERE t.typnamespace = $1::regnamespace
    UNION ALL SELECT 'c ' || c.relname || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || a.attnotnull
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = $1::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT 'k ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = $1::regnamespace
    UNION ALL SELECT 'i ' || indexdef FROM pg_indexes WHERE schemaname = '${schema}'
    UNION ALL SELECT 't ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT t.tgisinternal
    UNION ALL SELECT 'p ' || role || ' ' || permission_code FROM role_permission
    ORDER BY 1`, [schema])).map(r => r.line as string);

  afterAll(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.query(`DROP OWNED BY ${role}`).catch(() => undefined);
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  it('upgrades with data, runs again as a no-op, takes the grants, goes down and up to the same schema; Down is refused with data', async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    const earlier = readdirSync(resolve('migrations')).filter(name => name.endsWith('.sql') && name < MIGRATION);
    await runAuthoritativeMigrate(connectionString, schema, String(earlier.length));
    const [owner, custom, place, waiter] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'malik', 'Malik', 'OWNER', 'branch-a', $2)`, [owner, await hashPassword(randomUUID())]);
    await admin.query(`INSERT INTO custom_role (id, name, base_role, created_by, updated_by) VALUES ($1, 'Raat ka cashier', 'CASHIER', $2, $2)`, [custom, owner]);
    await admin.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'pos.order.view', $2)`, [custom, owner]);
    await admin.query(`INSERT INTO pos_table (id, branch_id, name) VALUES ($1, 'branch-a', 'Table 1')`, [place]);
    await admin.query(`INSERT INTO pos_waiter (id, branch_id, name) VALUES ($1, 'branch-a', 'Ali')`, [waiter]);
    await admin.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, after_data) VALUES ($1, 'branch-a', 'TABLE', $2, 'CREATE', $3, 'OWNER', '{}')`,
      [randomUUID(), place, owner]);
    const kept = () => Promise.all(['app_user', 'custom_role', 'custom_role_permission', 'pos_waiter', 'menu_audit'].map(name => rows(`SELECT * FROM ${name}`)));
    const [old, data, oldTable] = [await state(), await kept(), await rows('SELECT * FROM pos_table')];

    await runAuthoritativeMigrate(connectionString, schema, '1');
    const now = await state();
    expect(await kept()).toEqual(data);
    expect(await rows('SELECT * FROM pos_table')).toEqual([{ ...oldTable[0], hall_id: null, seats: null }]);
    expect(now.filter(line => line.startsWith('p ') && !old.includes(line))).toEqual(['CASHIER', 'MANAGER'].flatMap(r => ['booking.manage', 'booking.view'].map(code => `p ${r} ${code}`)));
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await state()).toEqual(old);
    expect(await kept()).toEqual(data);
    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect(await state()).toEqual(now);

    const refused = async () => {
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 9.2 refused/);
      expect(await state()).toEqual(now);
    };
    await admin.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'booking.view', $2)`, [custom, owner]);
    await refused();
    await admin.query(`DELETE FROM custom_role_permission WHERE permission_code = 'booking.view'`);
    await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'booking.manage', 'DENY', $1)`, [owner]);
    await refused();
    await admin.query('DELETE FROM user_permission_override');
    await admin.query('UPDATE pos_table SET seats = 4');
    await refused();
    await admin.query('UPDATE pos_table SET seats = NULL');
    await admin.query(`INSERT INTO pos_hall (id, branch_id, name) VALUES ($1, 'branch-a', 'Gents')`, [randomUUID()]);
    await refused();

    // Last, because later slices' migrations follow this one: every migration (this one is not run again), then the
    // runtime grants, which name tables of the later slices too.
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await rows(`SELECT count(*)::int AS n FROM pgmigrations WHERE name = $1`, [MIGRATION])).toEqual([{ n: 1 }]);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
  }, 180_000);
});
