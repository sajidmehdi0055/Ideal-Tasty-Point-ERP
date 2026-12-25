import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { mapDeliveryAreaRace } from '../../src/pos/persistence/pg-pos-order-repository.js';

/**
 * Mahir parity slice 1.4 on real PostgreSQL (docs/engineering/mahir-1.4-waiter-covers-contract.md 4, 5, 9): the waiter
 * list (generic setup routes, setup audit), Dine-in without a table (the day's token), the waiter and covers on create,
 * Pay & Send and "Add items" (with the KDS cards re-published), every read shape, the database guards and grants, and
 * the Down. Real login, the shipped runtime-grants.sql, the real CLI migration.
 */
const h = createHarness('mahir14');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const mango = () => [ITEM(m.mango.size, 1, '300.00')];
const dineIn = (extra: Json = {}) => ({ ...f.dineIn(mango(), '300.00'), ...extra });
const noTable = (extra: Json = {}) => dineIn({ pos_table_id: undefined, ...extra });
const createOrder = (who: string, body: Json) => h.call(who, 'POST', '/api/pos/orders', body, { 'idempotency-key': key() });
const addItems = (orderId: string, extra: Json = {}, k = key()) => h.call('Cashier', 'POST', `/api/pos/orders/${orderId}/lines`,
  { menu_version: '1', expected_batch_total: '300.00', lines: mango(), ...extra }, { 'idempotency-key': k });
const getOrder = async (id: string) => (await h.ok('Cashier', 'GET', `/api/pos/orders/${id}`)).json();
const live = async (type: 'POS_ORDER' | 'KDS_TICKET', id: string) =>
  (await h.admin.query(`SELECT fields, live_version::text AS v FROM data_change WHERE entity_type = $1 AND entity_key = $2`, [type, id])).rows[0];
const addWaiter = async (name = uniq('Ali')) => (await h.ok('Manager', 'POST', '/api/pos/waiters', { name })).json();
const waiterAudits = async (id: string) => (await h.admin.query(`SELECT action, menu_version, before_data, after_data FROM menu_audit
  WHERE entity_type = 'WAITER' AND entity_id = $1 ORDER BY occurred_at, id`, [id])).rows;
const orderAudit = async (id: string, action: string) => (await h.admin.query(`SELECT before_data, after_data FROM pos_order_audit
  WHERE entity_type = 'ORDER' AND entity_id = $1 AND action = $2 ORDER BY occurred_at DESC LIMIT 1`, [id, action])).rows[0];
const OTHER_BRANCH = 'branch-other';
/** The last migration of slice 1.4: later slices (no data of their own here) step back to it before 1.4's Down. */
const LAST_14 = '202612250010_pos_waiter_covers';

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Cashier', m.counter, '0');
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('waiter list (5.1, D-4, D-10): generic setup routes, pos.setup, setup audit', () => {
  it('Manager adds (201, audit CREATE without menu version), edits (audit UPDATE), same values write nothing; Cashier 403', async () => {
    const name = uniq('Ali');
    const created = await h.call('Manager', 'POST', '/api/pos/waiters', { name: ` ${name} `, sort_order: 3 });
    expect(created.statusCode).toBe(201);
    const waiter = created.json();
    expect(waiter).toMatchObject({ name, sort_order: 3, active: true });
    expect(Object.keys(waiter).sort()).toEqual(['active', 'created_at', 'halls', 'id', 'name', 'sort_order', 'updated_at']);
    expect(created.headers['x-menu-version']).toBeUndefined();
    expect(await waiterAudits(waiter.id)).toEqual([{ action: 'CREATE', menu_version: null, before_data: null, after_data: waiter }]);
    const edited = (await h.ok('Manager', 'PATCH', `/api/pos/waiters/${waiter.id}`, { sort_order: 1 })).json();
    expect(edited.sort_order).toBe(1);
    expect((await h.ok('Manager', 'PATCH', `/api/pos/waiters/${waiter.id}`, { sort_order: 1, active: true })).json()).toEqual(edited);
    const audits = await waiterAudits(waiter.id);
    expect(audits.map(a => a.action)).toEqual(['CREATE', 'UPDATE']);
    expect(audits[1]).toMatchObject({ before_data: { sort_order: 3 }, after_data: { sort_order: 1 } });
    for (const [method, url, body] of [['GET', '/api/pos/waiters', undefined], ['POST', '/api/pos/waiters', { name: uniq('X') }],
      ['PATCH', `/api/pos/waiters/${waiter.id}`, { active: false }]] as const) {
      const response = await h.call('Cashier', method, url, body);
      expect([method, response.statusCode, response.json().error]).toEqual([method, 403, 'FORBIDDEN']);
    }
    expect((await h.call('Manager', 'DELETE', `/api/pos/waiters/${waiter.id}`)).statusCode).toBe(404);
  });

  it('a look-alike name in the branch is 409 DUPLICATE_WAITER_NAME with existing_id (create and rename); unknown / other branch 404', async () => {
    const name = uniq('Bilal');
    const first = await addWaiter(name);
    for (const clash of [name.toUpperCase(), name.replace('B', 'B\u200c')]) {
      const response = await h.call('Manager', 'POST', '/api/pos/waiters', { name: clash });
      expect([response.statusCode, response.json().error, response.json().existing_id]).toEqual([409, 'DUPLICATE_WAITER_NAME', first.id]);
    }
    const second = await addWaiter();
    const rename = await h.call('Manager', 'PATCH', `/api/pos/waiters/${second.id}`, { name: name.toLowerCase() });
    expect([rename.statusCode, rename.json().error, rename.json().existing_id]).toEqual([409, 'DUPLICATE_WAITER_NAME', first.id]);
    // The same name in another branch is allowed (the database index is per branch).
    await h.admin.query('INSERT INTO pos_waiter (id, branch_id, name) VALUES ($1, $2, $3)', [randomUUID(), OTHER_BRANCH, name]);
    const other = (await h.admin.query('SELECT id FROM pos_waiter WHERE branch_id = $1 LIMIT 1', [OTHER_BRANCH])).rows[0].id;
    for (const id of [randomUUID(), other]) {
      const response = await h.call('Manager', 'PATCH', `/api/pos/waiters/${id}`, { active: false });
      expect([response.statusCode, response.json().error]).toEqual([404, 'POS_WAITER_NOT_FOUND']);
    }
  });

  it('switch off: the list filters by active, GET /api/pos/start lists the active waiters only, in sort order', async () => {
    const off = await addWaiter();
    await h.ok('Manager', 'PATCH', `/api/pos/waiters/${off.id}`, { active: false });
    const inactive = (await h.ok('Manager', 'GET', '/api/pos/waiters?active=false&limit=200')).json() as Json[];
    expect(inactive.map(w => w.id)).toContain(off.id);
    const start = (await h.ok('Cashier', 'GET', '/api/pos/start')).json();
    const all = (await h.ok('Manager', 'GET', '/api/pos/waiters?active=true&limit=200')).json() as Json[];
    expect(start.waiters).toEqual(all.map(w => ({ id: w.id, name: w.name })));
    expect(start.waiters.map((w: Json) => w.id)).not.toContain(off.id);
  });
});

describe('order create (5.2, D-1, D-2, D-3, D-5)', () => {
  let ali: Json;
  beforeAll(async () => { ali = await addWaiter(uniq('Ali')); });

  it('Dine-in with table, waiter and covers: order, board row, detail, live row, KDS card, unpaid bill and audit carry them; no token', async () => {
    const response = await createOrder('Cashier', dineIn({ waiter_id: ali.id, covers: 4 }));
    expect(response.statusCode).toBe(201);
    const order = response.json();
    expect(order).toMatchObject({ waiter_id: ali.id, waiter_name: ali.name, covers: 4, token_no: null, table_name: expect.any(String) });
    expect(await getOrder(order.id)).toMatchObject({ waiter_id: ali.id, waiter_name: ali.name, covers: 4 });
    const board = (await h.ok('Cashier', 'GET', '/api/pos/orders?state=IN_KITCHEN&limit=200')).json() as Json[];
    expect(board.find(o => o.id === order.id)).toMatchObject({ waiter_id: ali.id, waiter_name: ali.name, covers: 4 });
    expect((await live('POS_ORDER', order.id)).fields).toMatchObject({ waiter_id: ali.id, waiter_name: ali.name, covers: 4 });
    const kds = (await h.ok('Owner', 'GET', '/api/kds/board')).json();
    const card = kds.open.find((c: Json) => c.order_id === order.id);
    expect(card).toMatchObject({ waiter_name: ali.name, covers: 4 });
    expect(card).not.toHaveProperty('waiter_id');
    expect((await live('KDS_TICKET', card.id)).fields).toMatchObject({ waiter_name: ali.name, covers: 4 });
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json().receipt)
      .toMatchObject({ kind: 'UNPAID_BILL', waiter_name: ali.name, covers: 4 });
    expect((await orderAudit(order.id, 'CREATE')).after_data).toMatchObject({ waiter: { id: ali.id, name: ali.name }, covers: 4 });
  });

  it('Dine-in without a table draws the day\'s token (handle "Token n" on board, KDS and receipt); none of waiter / covers in the audit', async () => {
    const before = (await h.ok('Cashier', 'GET', '/api/pos/start')).json().day.last_token as number;
    const order = (await createOrder('Cashier', noTable())).json();
    expect(order).toMatchObject({ order_type: 'DINE_IN', pos_table_id: null, table_name: null, token_no: before + 1, waiter_id: null, covers: null });
    expect((await live('POS_ORDER', order.id)).fields).toMatchObject({ token_no: before + 1, table_name: null });
    expect((await live('KDS_TICKET', order.tickets[0].id)).fields).toMatchObject({ token_no: before + 1, table_name: null, waiter_name: null, covers: null });
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/${order.id}/bill`)).json().receipt).toMatchObject({ token_no: before + 1, table_name: null });
    const audit = (await orderAudit(order.id, 'CREATE')).after_data;
    expect(audit).toMatchObject({ table: null, token_no: before + 1 });
    expect(audit).not.toHaveProperty('waiter');
    expect(audit).not.toHaveProperty('covers');
  });

  it('400: waiter or covers on Takeaway / Delivery / Car Service; covers 0, 100, 2.5 (nothing written)', async () => {
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    const area = await h.deliveryAreaFixture();
    for (const body of [
      f.takeaway(mango(), '300.00', m.counter, { waiter_id: ali.id }),
      f.takeaway(mango(), '300.00', m.counter, { covers: 2 }),
      { ...f.delivery(mango(), '300.00'), ...area.fields, covers: 2 },
      f.takeaway(mango(), '300.00', m.counter, { order_type: 'CAR_SERVICE', order_reference: 'LEA-1', waiter_id: ali.id }),
      dineIn({ covers: 0 }), dineIn({ covers: 100 }), dineIn({ covers: 2.5 }),
    ]) {
      const response = await createOrder('Cashier', body);
      expect([response.statusCode, response.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(JSON.stringify((await createOrder('Cashier', f.takeaway(mango(), '300.00', m.counter, { waiter_id: ali.id }))).json()))
      .toContain('Only a dine-in order has a waiter and covers');
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
  });

  it('a switched-off waiter is 409 WAITER_INACTIVE (with the waiter); unknown or another branch\'s waiter 404; nothing written', async () => {
    const off = await addWaiter();
    await h.ok('Manager', 'PATCH', `/api/pos/waiters/${off.id}`, { active: false });
    const orders = await h.count('SELECT count(*) AS n FROM pos_order');
    const inactive = await createOrder('Cashier', dineIn({ waiter_id: off.id }));
    expect([inactive.statusCode, inactive.json().error, inactive.json().waiter]).toEqual([409, 'WAITER_INACTIVE', { id: off.id, name: off.name }]);
    const otherBranch = randomUUID();
    await h.admin.query('INSERT INTO pos_waiter (id, branch_id, name) VALUES ($1, $2, $3)', [otherBranch, OTHER_BRANCH, uniq('Zaid')]);
    for (const id of [randomUUID(), otherBranch]) {
      const response = await createOrder('Cashier', noTable({ waiter_id: id }));
      expect([response.statusCode, response.json().error]).toEqual([404, 'POS_WAITER_NOT_FOUND']);
    }
    expect(await h.count('SELECT count(*) AS n FROM pos_order')).toBe(orders);
  });

  it('a switch-off between the read and the insert (the guard) is the same 409, not a 500', async () => {
    const racer = await addWaiter();
    // The race itself cannot be timed from outside, so its two halves: the guard's refusal (an INSERT naming the
    // switched-off waiter, as the runtime role) and the mapping of that refusal by the order path.
    await h.ok('Manager', 'PATCH', `/api/pos/waiters/${racer.id}`, { active: false });
    const error = await h.runtime.query(`INSERT INTO pos_order (id, branch_id, order_number, business_day_id, token_no, order_type, pos_counter_id, taken_by,
        items_total, waiter_id) VALUES ($1, $2, 99999999, (SELECT id FROM pos_business_day WHERE branch_id = $2 AND status = 'OPEN'), 99999, 'DINE_IN', $3, $4, 0, $5)`,
    [randomUUID(), BRANCH, m.counter, h.users.Owner!.id, racer.id]).catch((e: { message: string; detail?: string }) => e);
    expect(error).toMatchObject({ message: 'WAITER_INACTIVE: a dine-in order names an active waiter', detail: racer.id });
    const mapped = await mapDeliveryAreaRace(h.runtime, BRANCH, undefined, () => Promise.reject(error)).catch((e: Json) => e);
    expect([mapped.status, mapped.code, mapped.details]).toEqual([409, 'WAITER_INACTIVE', { waiter: { id: racer.id, name: racer.name } }]);
  });

  it('Pay & Send a dine-in order with a waiter and covers: paid, the receipt shows them', async () => {
    const paid = await f.paid('Cashier', noTable({ waiter_id: ali.id, covers: 2 }), f.payment('300.00', [f.cash('300.00')]));
    expect(paid.order).toMatchObject({ payment_state: 'PAID', waiter_name: ali.name, covers: 2, table_name: null });
    expect(paid.order.token_no).toBeGreaterThan(0);
    expect(paid.receipt).toMatchObject({ kind: 'RECEIPT', waiter_name: ali.name, covers: 2, token_no: paid.order.token_no });
    expect((await h.ok('Cashier', 'GET', `/api/pos/bills/${paid.bill.id}`)).json().receipt).toMatchObject({ waiter_name: ali.name, covers: 2 });
  });
});

describe('"Add items" sets, changes or clears the waiter and covers (5.3, D-6)', () => {
  let ali: Json;
  let sara: Json;
  beforeAll(async () => { ali = await addWaiter(uniq('Ali')); sara = await addWaiter(uniq('Sara')); });

  it('a new waiter and covers: changed, audited before / after, the other open tickets re-published with them', async () => {
    const order = (await createOrder('Cashier', dineIn({ waiter_id: ali.id, covers: 2 }))).json();
    const firstTicket = order.tickets[0].id as string;
    const firstVersion = (await live('KDS_TICKET', firstTicket)).v as string;
    const response = await addItems(order.id, { waiter_id: sara.id, covers: 5 });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ waiter_id: sara.id, waiter_name: sara.name, covers: 5, last_batch_no: 2 });
    const audit = await orderAudit(order.id, 'ADD_LINES');
    expect(audit.before_data).toMatchObject({ waiter_id: ali.id, covers: 2 });
    expect(audit.after_data).toMatchObject({ waiter_id: sara.id, covers: 5 });
    const old = await live('KDS_TICKET', firstTicket);
    expect(BigInt(old.v)).toBeGreaterThan(BigInt(firstVersion));
    expect(old.fields).toMatchObject({ waiter_name: sara.name, covers: 5, batch_no: 1 });
    expect((await live('POS_ORDER', order.id)).fields).toMatchObject({ waiter_name: sara.name, covers: 5 });
    // Unchanged values: no key in the audit, the old ticket is not published again.
    const again = await addItems(order.id, { waiter_id: sara.id });
    expect(again.statusCode).toBe(201);
    const plain = await orderAudit(order.id, 'ADD_LINES');
    expect(plain.after_data.last_batch_no).toBe(3);
    expect(plain.after_data).not.toHaveProperty('waiter_id');
    expect(plain.before_data).not.toHaveProperty('covers');
    expect((await live('KDS_TICKET', firstTicket)).v).toBe(old.v);
  });

  it('null clears; covers only; a switched-off waiter 409; a retry with another waiter under the same key 409 IDEMPOTENCY_CONFLICT', async () => {
    const order = (await createOrder('Cashier', noTable({ waiter_id: ali.id, covers: 3 }))).json();
    expect((await addItems(order.id, { waiter_id: null })).json()).toMatchObject({ waiter_id: null, waiter_name: null, covers: 3 });
    expect((await addItems(order.id, { covers: null })).json()).toMatchObject({ waiter_id: null, covers: null });
    expect((await addItems(order.id, { covers: 7 })).json()).toMatchObject({ waiter_id: null, covers: 7 });
    const off = await addWaiter();
    await h.ok('Manager', 'PATCH', `/api/pos/waiters/${off.id}`, { active: false });
    const inactive = await addItems(order.id, { waiter_id: off.id });
    expect([inactive.statusCode, inactive.json().error, inactive.json().waiter]).toEqual([409, 'WAITER_INACTIVE', { id: off.id, name: off.name }]);
    const unknown = await addItems(order.id, { waiter_id: randomUUID() });
    expect([unknown.statusCode, unknown.json().error]).toEqual([404, 'POS_WAITER_NOT_FOUND']);
    const bad = await addItems(order.id, { covers: 100 });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const k = key();
    expect((await addItems(order.id, { waiter_id: ali.id }, k)).statusCode).toBe(201);
    const conflict = await addItems(order.id, { waiter_id: sara.id }, k);
    expect([conflict.statusCode, conflict.json().error]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect((await getOrder(order.id)).waiter_id).toBe(ali.id);
  });

  it('waiter keys on a Takeaway are 409 NOT_A_DINE_IN_ORDER; a paid order stays 409 ORDER_PAID', async () => {
    const take = await f.send('Cashier', f.takeaway(mango(), '300.00'));
    for (const extra of [{ waiter_id: ali.id }, { covers: 2 }, { waiter_id: null }]) {
      const response = await addItems(take.id, extra);
      expect([response.statusCode, response.json().error]).toEqual([409, 'NOT_A_DINE_IN_ORDER']);
    }
    const paid = await f.paid('Cashier', dineIn({ waiter_id: ali.id }), f.payment('300.00', [f.cash('300.00')]));
    const response = await addItems(paid.order.id, { waiter_id: sara.id });
    expect([response.statusCode, response.json().error]).toEqual([409, 'ORDER_PAID']);
    expect((await getOrder(paid.order.id)).waiter_id).toBe(ali.id);
  });

  it('long names: the POS_ORDER live row stays within 1 KB (names_omitted nulls waiter_name too)', async () => {
    const long = (c: string) => c.repeat(40);
    const counter = (await h.ok('Owner', 'POST', '/api/pos/counters', { name: long('漢') })).json().id as string;
    const table = (await h.ok('Owner', 'POST', '/api/pos/tables', { name: long('字') })).json().id as string;
    const waiter = await addWaiter(long('語'));
    const order = (await createOrder('Owner', { ...f.dineIn(mango(), '300.00', counter), pos_table_id: table, waiter_id: waiter.id, covers: 99,
      order_reference: long('文').slice(0, 30) })).json();
    expect(order.waiter_name).toBe(waiter.name);
    const row = await live('POS_ORDER', order.id);
    const size = (await h.admin.query(`SELECT octet_length(fields::text) AS n FROM data_change WHERE entity_type = 'POS_ORDER' AND entity_key = $1`, [order.id])).rows[0].n;
    expect(size).toBeLessThanOrEqual(1024);
    expect(row.fields).toMatchObject({ names_omitted: true, waiter_name: null, table_name: null, covers: 99, waiter_id: waiter.id });
  });
});

describe('database guards and grants (contract 4)', () => {
  let tokenSeq = 80_000;
  const day = async () => (await h.admin.query(`SELECT id FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN'`, [BRANCH])).rows[0].id as string;
  /** One transaction as the schema owner, always rolled back; the error text (constraint name first) or null. */
  async function attempt(work: (client: PoolClient) => Promise<unknown>): Promise<string | null> {
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      return null;
    } catch (error) {
      const e = error as { constraint?: string; message: string };
      return `${e.constraint ?? ''} ${e.message}`;
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  async function insertOrder(client: PoolClient, fields: Json): Promise<string> {
    tokenSeq += 1;
    const row: Json = {
      id: randomUUID(), branch_id: BRANCH, order_number: 8_000_000 + tokenSeq, business_day_id: await day(), token_no: tokenSeq, order_type: 'TAKEAWAY',
      pos_counter_id: m.counter, taken_by: h.users.Owner!.id, items_total: '0', ...fields,
    };
    const columns = Object.keys(row);
    await client.query(`INSERT INTO pos_order (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, columns.map(c => row[c]));
    return row.id as string;
  }
  const insert = (fields: Json) => attempt(client => insertOrder(client, fields));
  const dine = (extra: Json = {}) => ({ order_type: 'DINE_IN', pos_table_id: m.table, token_no: null, ...extra });
  let waiter: Json;
  beforeAll(async () => { waiter = await addWaiter(); });

  it('pos_waiter: name length and spaces, look-alike names per branch, no delete / truncate, id and branch fixed', async () => {
    const add = (name: string, branch = BRANCH) => attempt(c => c.query('INSERT INTO pos_waiter (id, branch_id, name) VALUES ($1, $2, $3)', [randomUUID(), branch, name]));
    expect(await add('x'.repeat(41))).toMatch(/pos_waiter_name_check/);
    expect(await add(' Ali')).toMatch(/pos_waiter_name_check/);
    expect(await add('x'.repeat(40))).toBeNull();
    expect(await add(waiter.name.toUpperCase())).toMatch(/^pos_waiter_branch_name_key_unique/);
    expect(await add(`${waiter.name}\u200d`)).toMatch(/^pos_waiter_branch_name_key_unique/);
    expect(await add(waiter.name, 'branch-third')).toBeNull();
    expect(await attempt(c => c.query('DELETE FROM pos_waiter WHERE id = $1', [waiter.id]))).not.toBeNull();
    expect(await attempt(c => c.query('TRUNCATE pos_waiter CASCADE'))).not.toBeNull();
    expect(await attempt(c => c.query('UPDATE pos_waiter SET id = $2 WHERE id = $1', [waiter.id, randomUUID()]))).toMatch(/id of pos_waiter is fixed/);
    expect(await attempt(c => c.query(`UPDATE pos_waiter SET branch_id = 'x' WHERE id = $1`, [waiter.id]))).toMatch(/branch_id of pos_waiter is fixed/);
  });

  it('pos_order: table optional on Dine-in with the token rule; waiter / covers dine-in only, covers 1 … 99, waiter of the branch and active', async () => {
    expect(await insert(dine())).toBeNull();
    expect(await insert(dine({ pos_table_id: null }))).toMatch(/^pos_order_token_by_type/);
    expect(await insert(dine({ pos_table_id: null, token_no: 77_777 }))).toBeNull();
    expect(await insert(dine({ token_no: 77_778 }))).toMatch(/^pos_order_token_by_type/);
    expect(await insert(dine({ waiter_id: waiter.id, covers: 99 }))).toBeNull();
    expect(await insert(dine({ covers: 0 }))).toMatch(/^pos_order_covers_range/);
    expect(await insert(dine({ covers: 100 }))).toMatch(/^pos_order_covers_range/);
    const shop = await f.customer();
    const area = await h.deliveryAreaFixture();
    const types: Json[] = [{}, { order_type: 'CAR_SERVICE', order_reference: 'LEA-1' },
      { order_type: 'DELIVERY', customer_id: shop.id, customer_name: shop.name, customer_phone: shop.phone, delivery_address: 'House 1',
        delivery_area_id: area.id, area_delivery_charge: area.delivery_charge },
      { order_type: 'MARKET_DELIVERY', customer_id: shop.id, customer_name: shop.name, customer_phone: shop.phone, delivery_address: 'Shop 1',
        delivery_area_id: area.id, area_delivery_charge: area.delivery_charge }];
    await h.admin.query('UPDATE pos_setting SET car_service_enabled = true WHERE branch_id = $1', [BRANCH]);
    for (const type of types) {
      expect({ type: type.order_type, error: await insert({ ...type, waiter_id: waiter.id }) })
        .toEqual({ type: type.order_type, error: expect.stringMatching(/^pos_order_dine_in_extras/) });
      expect({ type: type.order_type, error: await insert({ ...type, covers: 2 }) })
        .toEqual({ type: type.order_type, error: expect.stringMatching(/^pos_order_dine_in_extras/) });
    }
    const other = randomUUID();
    await h.admin.query('INSERT INTO pos_waiter (id, branch_id, name) VALUES ($1, $2, $3)', [other, OTHER_BRANCH, uniq('Other')]);
    expect(await insert(dine({ waiter_id: other }))).toMatch(/^pos_order_waiter /);
    const off = await addWaiter();
    await h.ok('Manager', 'PATCH', `/api/pos/waiters/${off.id}`, { active: false });
    expect(await insert(dine({ waiter_id: off.id }))).toMatch(/WAITER_INACTIVE: a dine-in order names an active waiter/);
  });

  it('a paid or Done order keeps its waiter and covers; an open unpaid order may change them (only to an active waiter); runtime grants', async () => {
    const off = await addWaiter();
    await h.ok('Manager', 'PATCH', `/api/pos/waiters/${off.id}`, { active: false });
    const open = await f.send('Cashier', dineIn({ waiter_id: waiter.id, covers: 2 }));
    await h.runtime.query('UPDATE pos_order SET waiter_id = NULL, covers = 3 WHERE id = $1', [open.id]);
    expect((await h.admin.query('SELECT waiter_id, covers FROM pos_order WHERE id = $1', [open.id])).rows[0]).toEqual({ waiter_id: null, covers: 3 });
    expect(await attempt(c => c.query('UPDATE pos_order SET waiter_id = $2 WHERE id = $1', [open.id, off.id]))).toMatch(/WAITER_INACTIVE/);
    const paid = await f.paid('Cashier', dineIn({ waiter_id: waiter.id, covers: 2 }), f.payment('300.00', [f.cash('300.00')]));
    expect(await attempt(c => c.query('UPDATE pos_order SET covers = 5 WHERE id = $1', [paid.order.id]))).toMatch(/A paid order keeps its waiter and covers/);
    expect(await attempt(c => c.query('UPDATE pos_order SET waiter_id = NULL WHERE id = $1', [paid.order.id]))).toMatch(/A paid order keeps its waiter and covers/);
    const done = await f.send('Cashier', dineIn({ covers: 2 }));
    await h.ok('Cashier', 'POST', `/api/pos/orders/${done.id}/done`, { confirm_not_ready: true }, 200);
    expect(await attempt(c => c.query('UPDATE pos_order SET covers = 5 WHERE id = $1', [done.id]))).toMatch(/A Done order cannot change/);
    // Runtime role: updates waiter_id / covers (above), never pos_waiter.branch_id, never deletes.
    await expect(h.runtime.query(`UPDATE pos_waiter SET branch_id = 'x' WHERE id = $1`, [waiter.id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('DELETE FROM pos_waiter WHERE id = $1', [waiter.id])).rejects.toThrow(/permission denied/);
    await expect(h.runtime.query('TRUNCATE pos_waiter')).rejects.toThrow(/permission denied/);
    const grants = (await h.admin.query(`SELECT table_name, column_name, privilege_type FROM information_schema.column_privileges
      WHERE grantee = $1 AND ((table_name = 'pos_order' AND column_name IN ('waiter_id', 'covers')) OR table_name = 'pos_waiter')
      ORDER BY 1, 2, 3`, [h.role])).rows.map(r => `${r.table_name}.${r.column_name} ${r.privilege_type}`);
    expect(grants).toEqual([
      'pos_order.covers INSERT', 'pos_order.covers SELECT', 'pos_order.covers UPDATE',
      'pos_order.waiter_id INSERT', 'pos_order.waiter_id SELECT', 'pos_order.waiter_id UPDATE',
      'pos_waiter.active SELECT', 'pos_waiter.active UPDATE', 'pos_waiter.branch_id INSERT', 'pos_waiter.branch_id SELECT',
      'pos_waiter.created_at SELECT', 'pos_waiter.id INSERT', 'pos_waiter.id SELECT', 'pos_waiter.name INSERT', 'pos_waiter.name SELECT',
      'pos_waiter.name UPDATE', 'pos_waiter.sort_order INSERT', 'pos_waiter.sort_order SELECT', 'pos_waiter.sort_order UPDATE',
      'pos_waiter.updated_at SELECT',
    ]);
  });

  it('menu_audit: a WAITER row has no menu version', async () => {
    const audit = (version: string | null) => attempt(c => c.query(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role,
        menu_version, after_data) VALUES ($1, $2, 'WAITER', $3, 'CREATE', 'u', 'OWNER', $4, '{}')`, [randomUUID(), BRANCH, waiter.id, version]));
    expect(await audit('1')).toMatch(/^menu_audit_version/);
    expect(await audit(null)).toBeNull();
  });
});

describe('migration 202612250010 Down', () => {
  it('fresh run, re-run no-op; refuses with a waiter, an order\'s covers, a no-table dine-in, a WAITER audit row; otherwise restores 1.3 exactly', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir14down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'A ' || table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const refused = /Rollback of slice 1\.4 refused/;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir14-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612250010')) copyFileSync(join('migrations', file), join(mainDir, file));
    /** Rows inserted as the owner (the commit-time order state check and the no-delete guards set aside for the fixture only). */
    const asOwner = async (sql: string, params: unknown[], triggers: [string, string][] = []) => {
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        for (const [table, trigger] of triggers) await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
        await client.query(sql, params);
        for (const [table, trigger] of triggers) await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAuthoritativeMigrate(connectionString, schema, undefined, mainDir);
      const before = await shape();
      await runAuthoritativeMigrate(connectionString, schema);
      // Later slices (no data of their own) step back first, so the next Down is 1.4's.
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_14);
      const full = await shape();
      expect(full).toContain('A pos_order.waiter_id');
      expect(full).toContain('A pos_waiter.name');
      await runAuthoritativeMigrate(connectionString, schema, LAST_14);
      expect(await shape()).toEqual(full);

      const user = randomUUID();
      const counter = randomUUID();
      const table = randomUUID();
      const dayId = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'down.owner', 'Owner', 'OWNER', 'b1', 'scrypt$1$1$1$AAAA$AAAA')`, [user]);
      await admin.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, 'b1', 'C1')`, [counter]);
      await admin.query(`INSERT INTO pos_table (id, branch_id, name) VALUES ($1, 'b1', 'T1')`, [table]);
      await admin.query(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, 'b1', '2026-12-17', $2)`, [dayId, user]);
      const orderSql = `INSERT INTO pos_order (id, branch_id, order_number, business_day_id, token_no, order_type, pos_table_id, pos_counter_id, taken_by,
        items_total, covers) VALUES ($1, 'b1', $2, $3, $4, 'DINE_IN', $5, $6, $7, 0, $8)`;
      const kinds: { label: string; add: () => Promise<void>; remove: () => Promise<void> }[] = [
        {
          label: 'waiter',
          add: () => asOwner(`INSERT INTO pos_waiter (id, branch_id, name) VALUES ($1, 'b1', 'Ali')`, [randomUUID()]),
          remove: () => asOwner('DELETE FROM pos_waiter', [], [['pos_waiter', 'pos_waiter_no_delete']]),
        },
        {
          label: 'covers',
          add: () => asOwner(orderSql, [randomUUID(), 1, dayId, null, table, counter, user, 2], [['pos_order', 'pos_order_state']]),
          remove: () => asOwner('DELETE FROM pos_order', [], [['pos_order', 'pos_order_no_delete']]),
        },
        {
          label: 'no-table dine-in',
          add: () => asOwner(orderSql, [randomUUID(), 2, dayId, 1, null, counter, user, null], [['pos_order', 'pos_order_state']]),
          remove: () => asOwner('DELETE FROM pos_order', [], [['pos_order', 'pos_order_no_delete']]),
        },
        {
          label: 'WAITER audit row',
          add: () => asOwner(`INSERT INTO menu_audit (id, branch_id, entity_type, entity_id, action, actor_id, actor_role, after_data)
            VALUES ($1, 'b1', 'WAITER', $1, 'CREATE', 'u', 'OWNER', '{}')`, [randomUUID()]),
          remove: () => asOwner('DELETE FROM menu_audit', [], [['menu_audit', 'menu_audit_immutable']]),
        },
      ];
      for (const kind of kinds) {
        await kind.add();
        const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
        expect({ kind: kind.label, refused: refused.test(error ?? '') }).toEqual({ kind: kind.label, refused: true });
        expect(await shape()).toEqual(full);
        await kind.remove();
      }
      // A dine-in order with its table (an order of before 1.4) does not block it.
      await asOwner(orderSql, [randomUUID(), 3, dayId, null, table, counter, user, null], [['pos_order', 'pos_order_state']]);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST_14);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);

  it('refuses while the harness schema holds waiters and waiter orders', async () => {
    // Later slices (no data of their own here) step back first, so the next Down is 1.4's; applied again after.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST_14);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 1\.4 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'waiter_id'`, [h.schema])).toBe(1);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
  }, 120_000);
});
