import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { COMPLAINT_MOVES, COMPLAINT_STATUSES, type ComplaintStatus } from '../../src/pos/domain/feedback-schemas.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown } from './helpers/migrate-cli.js';
import { BRANCH, createHarness, sleep } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir 9.1 (docs/engineering/mahir-9.1-complaints-reviews-contract.md 7, AC-1 … AC-13): complaints and reviews over HTTP
 * as the runtime role on real PostgreSQL.
 */
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const h = createHarness('mahir91');
const f = pos3(h);
let m: Menu;
let order: Json;
let otherOrder: Json;
let customer: Json;
let before: Json;

const C = '/api/pos/complaints';
const R = '/api/pos/reviews';
const today = new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10);
const BASE = { category: 'WRONG_ITEM', priority: 'MEDIUM', received_via: 'PHONE', subject: 'Ghalat item' };
const post = (who: string, url: string, body: unknown, k = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': k });
async function complaint(who = 'Cashier', extra: Json = {}): Promise<Json> {
  const response = await post(who, C, { ...BASE, ...extra });
  if (response.statusCode !== 201) throw new Error(`complaint: ${response.statusCode} ${response.body}`);
  return response.json();
}
async function review(who = 'Cashier', extra: Json = {}): Promise<Json> {
  const response = await post(who, R, { contact_name: 'Ali', food: 5, ...extra });
  if (response.statusCode !== 201) throw new Error(`review: ${response.statusCode} ${response.body}`);
  return response.json();
}
const step = (who: string, c: Json, body: Json) => h.call(who, 'POST', `${C}/${c.id}/steps`, { expected_version: c.version, ...body });
const stepped = async (c: Json, body: Json): Promise<Json> => {
  const response = await step('Manager', c, body);
  if (response.statusCode !== 200) throw new Error(`step: ${response.statusCode} ${response.body}`);
  return response.json();
};
const get = async (who: string, url: string): Promise<Json> => (await h.ok(who, 'GET', url)).json();
const answer = (response: { statusCode: number; json: () => Json }) => [response.statusCode, response.json().error];
const customerIdOf = async (table: string, id: string) => (await h.admin.query(`SELECT customer_id FROM ${table} WHERE id = $1`, [id])).rows[0].customer_id;
/** A fresh complaint brought to a status by allowed steps. */
async function inStatus(status: ComplaintStatus): Promise<Json> {
  const c = await complaint();
  if (status === 'OPEN') return c;
  if (status === 'CLOSED') return stepped(await stepped(c, { status: 'RESOLVED' }), { status: 'CLOSED' });
  return stepped(c, { status, note: 'Wajah' });
}
/** Every row of the tables this slice must not touch. */
async function untouched(): Promise<Json> {
  const out: Json = {};
  for (const table of ['pos_order', 'pos_order_line', 'kds_ticket', 'pos_bill', 'pos_payment', 'pos_cash_entry', 'pos_shift', 'pos_approval_request', 'pos_customer',
    'pos_customer_ledger', 'pos_money_audit', 'stock_movement']) {
    out[table] = (await h.admin.query(`SELECT count(*)::int AS n, md5(COALESCE(string_agg(t::text, '|' ORDER BY t::text), '')) AS sum FROM ${table} t`)).rows[0];
  }
  return out;
}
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

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Viewer', 'CASHIER', { overrides: [['complaint.manage', 'DENY'], ['review.manage', 'DENY']] });
  await h.addUser('Nothing', 'CASHIER', { overrides: [['complaint.view', 'DENY'], ['review.view', 'DENY']] });
  await h.addUser('OnlyReviews', 'CASHIER', { overrides: [['complaint.view', 'DENY']] });
  await h.addUser('OnlyComplaints', 'CASHIER', { overrides: [['review.view', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  await h.addUser('Big', 'OWNER', { branch: 'branch-three' });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Cashier', m.counter, '1000');
  order = (await f.paid('Cashier', f.delivery(f.seventeen(), '1700.00'), f.payment('1700.00', [f.cash('1700.00')]))).order;
  otherOrder = await f.send('Cashier', f.dineIn(f.burger(), '850.00'));
  customer = await f.customer({ phone: '0301-5556677' });
  before = await untouched();
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('who may do what (AC-1)', () => {
  it('Cashier, Manager and Owner write, assign, work on, close and reopen; and write reviews', async () => {
    for (const who of ['Cashier', 'Manager', 'Owner']) {
      let c = await complaint(who, { assigned_to: h.users.Manager!.id });
      for (const body of [{ status: 'IN_PROGRESS' }, { status: 'RESOLVED' }, { status: 'CLOSED' }, { status: 'IN_PROGRESS', note: 'Phir se' }]) {
        const response = await step(who, c, body);
        expect(response.statusCode).toBe(200);
        c = response.json();
      }
      expect(c.events.map((e: Json) => [e.event_no, e.status, e.by_name])).toEqual([[1, 'OPEN', `${who} Person`], [2, 'IN_PROGRESS', `${who} Person`],
        [3, 'RESOLVED', `${who} Person`], [4, 'CLOSED', `${who} Person`], [5, 'IN_PROGRESS', `${who} Person`]]);
      await review(who);
      for (const url of [C, `${C}/summary`, `${C}/export.csv`, `${C}/staff`, R, `${R}/summary`, `${R}/export.csv`]) expect((await h.call(who, 'GET', url)).statusCode).toBe(200);
    }
  });

  it('without the code 403; a STATION never; no login 401', async () => {
    const c = await complaint();
    const reads = [C, `${C}/summary`, `${C}/export.csv`, `${C}/staff`, `${C}/${c.id}`, R, `${R}/summary`, `${R}/export.csv`];
    for (const url of reads) {
      expect([url, (await h.call('Nothing', 'GET', url)).statusCode]).toEqual([url, 403]);
      expect([url, (await h.call('Screen', 'GET', url)).statusCode]).toEqual([url, 403]);
      expect([url, (await h.call('Viewer', 'GET', url)).statusCode]).toEqual([url, 200]);
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    }
    for (const who of ['Viewer', 'Nothing', 'Screen']) {
      expect((await post(who, C, BASE)).statusCode).toBe(403);
      expect((await step(who, c, { note: 'x' })).statusCode).toBe(403);
      expect((await post(who, R, { contact_name: 'Ali', food: 1 })).statusCode).toBe(403);
    }
    expect((await get('Cashier', `${C}/${c.id}`)).version).toBe(1);
  });
});

describe('writing a complaint (AC-2, AC-3, AC-9)', () => {
  it('without an order; with an order, its items and its customer', async () => {
    const plain = await complaint();
    expect(plain).toMatchObject({ order: null, contact_name: null, contact_phone: null, status: 'OPEN', version: 1, overdue: false, assigned_to: null, due_at: null,
      lines: [], review_id: null, created_by_name: 'Cashier Person', received_via: 'PHONE' });
    expect(await customerIdOf('pos_complaint', plain.id)).toBeNull();

    const lines = order.lines.slice(0, 2);
    const full = await complaint('Cashier', { order_id: order.id, contact_name: 'Sara ki behan', contact_phone: '0333 1112223', description: 'Do cheezein ghalat',
      order_line_ids: lines.map((l: Json) => l.id), due_at: '2030-01-01T10:00:00+05:00' });
    expect(full.order).toEqual({ id: order.id, order_number: order.order_number, order_type: 'DELIVERY', created_at: order.created_at });
    expect(full.lines).toEqual(lines.map((l: Json) => ({ order_line_id: l.id, item_name: l.item_name, size_name: l.size_name, quantity: l.quantity })));
    expect(full).toMatchObject({ contact_name: 'Sara ki behan', contact_phone: '0333 1112223', due_at: '2030-01-01T05:00:00.000000Z', description: 'Do cheezein ghalat' });
    expect(await customerIdOf('pos_complaint', full.id)).toBe(f.deliveryCustomer());
    expect(await get('Cashier', `${C}/${full.id}`)).toEqual(full);
  });

  it('the customer by exactly this phone when the order has none; never from the body', async () => {
    const byPhone = await complaint('Cashier', { order_id: otherOrder.id, contact_phone: '+923015556677' });
    expect(await customerIdOf('pos_complaint', byPhone.id)).toBe(customer.id);
    expect(await customerIdOf('pos_review', (await review('Cashier', { contact_phone: '03015556677' })).id)).toBe(customer.id);
    expect(await customerIdOf('pos_complaint', (await complaint('Cashier', { contact_phone: '0301 5556678' })).id)).toBeNull();
    expect(answer(await post('Cashier', C, { ...BASE, customer_id: customer.id }))).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('refuses an unknown order, an item of another order and a wrong person', async () => {
    const send = async (extra: Json) => answer(await post('Cashier', C, { ...BASE, ...extra }));
    expect(await send({ order_id: randomUUID() })).toEqual([400, 'COMPLAINT_ORDER_INVALID']);
    expect(await send({ order_id: order.id, order_line_ids: [order.lines[0].id, otherOrder.lines[0].id] })).toEqual([400, 'COMPLAINT_ORDER_INVALID']);
    expect(await send({ order_line_ids: [order.lines[0].id] })).toEqual([400, 'VALIDATION_ERROR']);
    for (const who of ['Viewer', 'Screen', 'Other']) expect(await send({ assigned_to: h.users[who]!.id })).toEqual([400, 'COMPLAINT_ASSIGNEE_INVALID']);
    expect(await send({ assigned_to: randomUUID() })).toEqual([400, 'COMPLAINT_ASSIGNEE_INVALID']);
    expect(await send({ review_id: randomUUID() })).toEqual([404, 'REVIEW_NOT_FOUND']);
    expect(answer(await h.call('Cashier', 'POST', C, BASE))).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
  });

  it('twenty at once get twenty numbers in a row; the second branch starts at SH-0001', async () => {
    const last = await h.count('SELECT max(complaint_number) AS n FROM pos_complaint WHERE branch_id = $1', [BRANCH]);
    const made = await Promise.all(Array.from({ length: 20 }, (_, i) => complaint(['Cashier', 'Manager', 'Owner'][i % 3])));
    expect(made.map(c => Number(c.complaint_no.slice(3))).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => last + 1 + i));
    expect((await complaint('Other')).complaint_no).toBe('SH-0001');
    expect(await h.count('SELECT min(complaint_number) AS n FROM pos_complaint WHERE branch_id = $1', [BRANCH])).toBe(1);
    // A refused save uses no number.
    expect((await post('Other', C, { ...BASE, order_id: order.id })).statusCode).toBe(400);
    expect((await complaint('Other')).complaint_no).toBe('SH-0002');
  });

  it('the same key and body gives the answer again, also at the same moment; another body 409', async () => {
    const k = key();
    const [a, b] = await Promise.all([post('Cashier', C, BASE, k), post('Cashier', C, BASE, k)]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(a.json()).toEqual(b.json());
    expect([a, b].filter(x => x.headers['idempotent-replay'] === 'true')).toHaveLength(1);
    expect(answer(await post('Cashier', C, { ...BASE, subject: 'Doosri baat' }, k))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    const rk = key();
    const first = await post('Cashier', R, { contact_name: 'Ali', food: 4 }, rk);
    expect((await post('Cashier', R, { contact_name: 'Ali', food: 4 }, rk)).json()).toEqual(first.json());
    expect(answer(await post('Cashier', R, { contact_name: 'Ali', food: 3 }, rk))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
  });

  it('a repeated request keeps its answer when the person has lost the right since', async () => {
    const helper = await h.addUser('Helper', 'CASHIER');
    const k = key();
    const first = (await post('Cashier', C, { ...BASE, assigned_to: helper.id }, k)).json();
    await h.admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'complaint.manage', 'DENY', $1)`, [helper.id]);
    expect((await post('Cashier', C, { ...BASE, assigned_to: helper.id }, k)).json()).toEqual(first);
    expect(answer(await post('Cashier', C, { ...BASE, assigned_to: helper.id }))).toEqual([400, 'COMPLAINT_ASSIGNEE_INVALID']);
    // R-11: the old complaint stays his; giving it to him again is no change.
    expect((await stepped(first, { note: 'Ho raha hai', assigned_to: helper.id })).assigned_to).toEqual({ id: helper.id, name: 'Helper Person' });
  });
});

describe('steps (AC-4, AC-5)', () => {
  it('every move of R-4 works, every other is 409; missing notes 400; nothing refused is kept', async () => {
    for (const from of COMPLAINT_STATUSES) {
      for (const to of COMPLAINT_STATUSES) {
        const c = await inStatus(from);
        const response = await step('Cashier', c, { status: to, note: 'Wajah' });
        const allowed = COMPLAINT_MOVES[from].includes(to);
        expect([from, to, response.statusCode]).toEqual([from, to, allowed ? 200 : 409]);
        if (!allowed) expect(response.json().error).toBe('COMPLAINT_STATUS_INVALID');
        expect((await get('Cashier', `${C}/${c.id}`)).version).toBe(allowed ? c.version + 1 : c.version);
      }
    }
    for (const [from, to] of [['OPEN', 'CANCELLED'], ['RESOLVED', 'IN_PROGRESS'], ['CLOSED', 'IN_PROGRESS'], ['CANCELLED', 'IN_PROGRESS']] as const) {
      expect(answer(await step('Cashier', await inStatus(from), { status: to }))).toEqual([400, 'COMPLAINT_NOTE_REQUIRED']);
    }
    expect(answer(await step('Cashier', await inStatus('OPEN'), {}))).toEqual([400, 'COMPLAINT_NOTHING_TO_SAVE']);
    expect(answer(await step('Cashier', await inStatus('CLOSED'), { note: 'Bas' }))).toEqual([409, 'COMPLAINT_STATUS_INVALID']);
    expect(answer(await step('Cashier', await inStatus('RESOLVED'), { priority: 'HIGH' }))).toEqual([409, 'COMPLAINT_STATUS_INVALID']);
    expect(answer(await h.call('Cashier', 'POST', `${C}/${randomUUID()}/steps`, { expected_version: 1, note: 'x' }))).toEqual([404, 'COMPLAINT_NOT_FOUND']);
    expect(answer(await h.call('Cashier', 'GET', `${C}/not-an-id`))).toEqual([404, 'COMPLAINT_NOT_FOUND']);
  });

  it('person, due time and priority change and clear, each with its history', async () => {
    const c = await complaint();
    const set = await stepped(c, { priority: 'CRITICAL', assigned_to: h.users.Cashier!.id, due_at: '2030-05-01T09:30:00Z', note: 'Jaldi' });
    expect(set).toMatchObject({ priority: 'CRITICAL', assigned_to: { id: h.users.Cashier!.id, name: 'Cashier Person' }, due_at: '2030-05-01T09:30:00.000000Z', version: 2 });
    const cleared = await stepped(set, { assigned_to: null, due_at: null });
    expect(cleared).toMatchObject({ assigned_to: null, due_at: null, version: 3 });
    expect(cleared.events.map((e: Json) => [e.event_no, e.note, e.priority, e.assigned_to_name, e.due_at])).toEqual([
      [1, null, 'MEDIUM', null, null], [2, 'Jaldi', 'CRITICAL', 'Cashier Person', '2030-05-01T09:30:00.000000Z'], [3, null, 'CRITICAL', null, null]]);
    expect(answer(await step('Manager', cleared, { assigned_to: h.users.Viewer!.id }))).toEqual([400, 'COMPLAINT_ASSIGNEE_INVALID']);
  });

  it('two people on the same version: one 200, one 409 with the current complaint, one new event', async () => {
    const c = await complaint();
    const answers = await Promise.all([step('Cashier', c, { status: 'IN_PROGRESS' }), step('Manager', c, { note: 'Main dekhta hoon' })]);
    expect(answers.map(a => a.statusCode).sort()).toEqual([200, 409]);
    const refused = answers.find(a => a.statusCode === 409)!.json();
    expect(refused.error).toBe('COMPLAINT_CHANGED');
    expect(refused.current).toEqual(answers.find(a => a.statusCode === 200)!.json());
    expect(await h.count('SELECT count(*) AS n FROM pos_complaint_event WHERE complaint_id = $1', [c.id])).toBe(2);
  });
});

describe('lists, counters, overdue, CSV (AC-6, AC-10, AC-11)', () => {
  it('overdue starts at its time and is stored nowhere', async () => {
    const c = await complaint('Cashier', { due_at: new Date(Date.now() + 1500).toISOString() });
    expect(c.overdue).toBe(false);
    await sleep(1700);
    const late = await get('Cashier', `${C}/${c.id}`);
    expect(late).toMatchObject({ overdue: true, status: 'OPEN' });
    expect((await stepped(late, { status: 'RESOLVED' })).overdue).toBe(false);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = $1 AND column_name LIKE '%overdue%' AND table_name LIKE 'pos_complaint%'`, [h.schema])).toBe(0);
  });

  it('every counter equals its filtered list; the filters; pages', async () => {
    await complaint('Cashier', { due_at: '2020-01-01T00:00:00Z', category: 'HYGIENE', priority: 'CRITICAL', contact_name: 'Bilal Khan', contact_phone: '0345-9998877' });
    const list = async (query: string): Promise<Json[]> => (await get('Cashier', `${C}?limit=500&${query}`)) as unknown as Json[];
    for (const more of ['', '&category=HYGIENE', `&from=${today}&to=${today}`, '&assigned_to=none', '&search=bilal']) {
      const summary = await get('Cashier', `${C}/summary?status=OPEN${more}`);
      const sizes: Json = {};
      for (const status of [...COMPLAINT_STATUSES, 'OVERDUE']) sizes[status.toLowerCase()] = (await list(`status=${status}${more}`)).length;
      expect(summary).toEqual(sizes);
      expect(summary.overdue).toBeGreaterThan(0);
    }
    expect((await list('status=RESOLVED,OVERDUE')).every(c => c.status === 'RESOLVED' || c.overdue)).toBe(true);
    expect((await list(`assigned_to=${h.users.Manager!.id}`)).every(c => c.assigned_to.name === 'Manager Person')).toBe(true);
    for (const search of ['Bilal', '9998877', '+923459998877']) expect((await list(`search=${encodeURIComponent(search)}`)).map(c => c.contact_name)).toEqual(['Bilal Khan']);
    expect((await list('search=SH-0003')).map(c => c.complaint_no)).toEqual(['SH-0003']);
    expect((await list(`search=${order.order_number}`)).some(c => c.order?.id === order.id)).toBe(true);
    expect(await list('from=2020-01-01&to=2020-01-31')).toEqual([]);
    expect(answer(await h.call('Cashier', 'GET', `${C}?from=2020-01-01`))).toEqual([400, 'VALIDATION_ERROR']);

    const all = await list('');
    const paged: Json[] = [];
    let cursor = '';
    do {
      const page = await h.ok('Cashier', 'GET', `${C}?limit=7${cursor}`);
      paged.push(...page.json());
      cursor = page.headers['x-next-cursor'] ? `&cursor=${String(page.headers['x-next-cursor'])}` : '';
    } while (cursor);
    expect(paged).toEqual(all);
    expect(all.map(c => c.created_at)).toEqual(all.map(c => c.created_at).sort().reverse());
  });

  it('the calendar day is Asia/Karachi', async () => {
    const c = await complaint('Other');
    await asOwner(`UPDATE pos_complaint SET created_at = '2026-01-31T19:00:00Z' WHERE id = $1`, [c.id]);
    expect((await get('Other', `${C}?from=2026-02-01&to=2026-02-01`)).map((x: Json) => x.id)).toEqual([c.id]);
    expect(await get('Other', `${C}?from=2026-01-01&to=2026-01-31`)).toEqual([]);
  });

  it('the CSV equals the filtered list, is guarded, and is refused above 5 000 rows', async () => {
    await complaint('Cashier', { contact_name: '=1+1', subject: '@SUM(A1), "x"', category: 'PACKING' });
    const rows = await get('Cashier', `${C}?category=PACKING,HYGIENE&limit=500`) as unknown as Json[];
    const csv = await h.ok('Cashier', 'GET', `${C}/export.csv?category=PACKING,HYGIENE`);
    expect([csv.headers['content-type'], csv.headers['content-disposition']]).toEqual(['text/csv; charset=utf-8', 'attachment; filename="complaints.csv"']);
    const body = csv.body.replace('\ufeff', '').trimEnd().split('\r\n').slice(1);
    expect(body.map(line => line.split(',')[0])).toEqual(rows.map(r => r.complaint_no));
    expect(csv.body).toContain(`'=1+1`);
    expect(csv.body).toContain(`"'@SUM(A1), ""x"""`);
    const big = h.users.Big!.id;
    await asOwner(`INSERT INTO pos_complaint (id, branch_id, complaint_number, category, received_via, subject, request_key, request_hash, priority, created_by)
      SELECT gen_random_uuid(), 'branch-three', n, 'OTHER', 'PHONE', 'Bohat', 'big-' || n, repeat('a', 64), 'LOW', $1 FROM generate_series(1, 5001) n`, [big]);
    await asOwner(`INSERT INTO pos_review (id, branch_id, contact_name, food, request_key, request_hash, created_by)
      SELECT gen_random_uuid(), 'branch-three', 'Ali', 4, 'big-' || n, repeat('a', 64), $1 FROM generate_series(1, 5001) n`, [big]);
    expect(answer(await h.call('Big', 'GET', `${C}/export.csv`))).toEqual([400, 'COMPLAINT_EXPORT_TOO_LARGE']);
    expect(answer(await h.call('Big', 'GET', `${R}/export.csv`))).toEqual([400, 'REVIEW_EXPORT_TOO_LARGE']);
    expect((await h.call('Big', 'GET', `${C}/export.csv?search=SH-0007`)).statusCode).toBe(200);
  });

  it('nothing of another branch shows or can be used', async () => {
    const mine = await complaint('Cashier', { order_id: order.id, contact_name: 'Sirf hamara' });
    const own = await review('Cashier', { food: 1 });
    expect(await get('Other', `${C}?search=Sirf`)).toEqual([]);
    expect(await get('Other', `${C}?search=${order.order_number}&category=WRONG_ITEM`).then(rows => (rows as unknown as Json[]).filter(c => c.order))).toEqual([]);
    expect((await get('Other', `${C}/summary?search=Sirf`)).open).toBe(0);
    expect((await h.ok('Other', 'GET', `${C}/export.csv`)).body).not.toContain('Sirf hamara');
    expect((await h.ok('Other', 'GET', `${R}/export.csv`)).body.trimEnd().split('\r\n')).toHaveLength(1);
    expect(await get('Other', R)).toEqual([]);
    expect(await get('Other', `${R}/summary`)).toEqual({ average: null, count: 0, low: 0, complaints: 0 });
    expect(answer(await h.call('Other', 'GET', `${C}/${mine.id}`))).toEqual([404, 'COMPLAINT_NOT_FOUND']);
    expect(answer(await step('Other', mine, { note: 'x' }))).toEqual([404, 'COMPLAINT_NOT_FOUND']);
    expect((await get('Other', `${C}/staff`)).items).toEqual([{ id: h.users.Other!.id, name: 'Other Person' }]);
    expect(answer(await post('Other', C, { ...BASE, order_id: order.id }))).toEqual([400, 'COMPLAINT_ORDER_INVALID']);
    expect(answer(await post('Other', R, { order_id: order.id, food: 3 }))).toEqual([400, 'REVIEW_ORDER_INVALID']);
    expect(answer(await post('Other', C, { ...BASE, review_id: own.id }))).toEqual([404, 'REVIEW_NOT_FOUND']);
    expect(answer(await post('Other', C, { ...BASE, assigned_to: h.users.Manager!.id }))).toEqual([400, 'COMPLAINT_ASSIGNEE_INVALID']);
    // The same phone in another branch is not his customer.
    expect(await customerIdOf('pos_complaint', (await complaint('Other', { contact_phone: customer.phone })).id)).toBeNull();
  });

  it('staff: the active holders of complaint.manage of the branch, never a department screen', async () => {
    const names = (await get('Cashier', `${C}/staff`)).items.map((x: Json) => x.name);
    expect(names).toEqual(['Cashier Person', 'Manager Person', 'OnlyComplaints Person', 'Owner Person']);
  });
});

describe('reviews (AC-8)', () => {
  it('ratings, low, average with missing ratings, period', async () => {
    const start = await get('Cashier', `${R}/summary`);
    const low = await review('Cashier', { food: 5, staff: 2, remark: 'Staff ne theek baat nahi ki', order_id: order.id });
    expect(low).toMatchObject({ food: 5, delivery: null, staff: 2, low: true, complaint: null, complaint_made: false, created_by_name: 'Cashier Person',
      order: { id: order.id, order_number: order.order_number } });
    expect((await review('Cashier', { food: undefined, delivery: 3, order_id: order.id })).low).toBe(false);
    const end = await get('Cashier', `${R}/summary?from=${today}&to=${today}`);
    expect([end.count - start.count, end.low - start.low]).toEqual([2, 1]);
    const ratings = ((await get('Cashier', `${R}?limit=500`)) as unknown as Json[]).flatMap(r => [r.food, r.delivery, r.staff]).filter(x => x !== null) as number[];
    expect(end.average).toBeCloseTo(ratings.reduce((a, b) => a + b, 0) / ratings.length, 1);
    expect(answer(await post('Cashier', R, { contact_name: 'Ali' }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(answer(await post('Cashier', R, { food: 3 }))).toEqual([400, 'VALIDATION_ERROR']);
    expect(answer(await post('Cashier', R, { order_id: randomUUID(), food: 3 }))).toEqual([400, 'REVIEW_ORDER_INVALID']);
    expect((await h.ok('Cashier', 'GET', `${R}/export.csv`)).body).toContain('Staff ne theek baat nahi ki');
  });

  it('one complaint per review: two at once give one 201 and one 409 naming it; its order; who sees it', async () => {
    const low = await review('Cashier', { food: 1, order_id: order.id });
    const make = (who: string) => post(who, C, { ...BASE, review_id: low.id, order_line_ids: [order.lines[0].id] });
    const answers = await Promise.all([make('Cashier'), make('Manager')]);
    expect(answers.map(a => a.statusCode).sort()).toEqual([201, 409]);
    const made = answers.find(a => a.statusCode === 201)!.json();
    expect(made).toMatchObject({ review_id: low.id, order: { id: order.id } });
    const named = { id: made.id, complaint_no: made.complaint_no };
    expect(answers.find(a => a.statusCode === 409)!.json()).toMatchObject({ error: 'REVIEW_ALREADY_COMPLAINT', complaint: named });
    expect((await make('Owner')).json()).toMatchObject({ error: 'REVIEW_ALREADY_COMPLAINT', complaint: named });
    const seen = async (who: string) => (await get(who, `${R}?limit=500`) as unknown as Json[]).find(r => r.id === low.id)!;
    expect(await seen('Cashier')).toMatchObject({ complaint: named, complaint_made: true });
    expect(await seen('OnlyReviews')).toMatchObject({ complaint: null, complaint_made: true });
    expect((await h.ok('OnlyReviews', 'GET', `${R}/export.csv`)).body).not.toContain(made.complaint_no);
    expect((await get('Cashier', `${R}/summary`)).complaints).toBeGreaterThan(0);
    expect((await post('OnlyComplaints', C, { ...BASE, review_id: low.id })).statusCode).toBe(403);
    expect(answer(await post('Cashier', C, { ...BASE, review_id: low.id, order_id: order.id }))).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('the database itself (AC-7)', () => {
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
  const EVENT = `INSERT INTO pos_complaint_event (id, branch_id, complaint_id, event_no, note, status, priority, created_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)`;

  it('the runtime role changes or deletes no history, item, review or fixed column; no step without its event', async () => {
    const c = await complaint('Cashier', { order_id: order.id, order_line_ids: [order.lines[0].id] });
    await review();
    for (const table of ['pos_complaint_event', 'pos_complaint_line', 'pos_review', 'pos_complaint']) {
      for (const sql of [`DELETE FROM ${table}`, `TRUNCATE ${table} CASCADE`, `UPDATE ${table} SET created_at = now()`]) expect(await inTx([[sql, []]])).toMatch(/permission denied/);
      await expect(h.admin.query(`DELETE FROM ${table}`)).rejects.toThrow(/never deleted/);
      if (table !== 'pos_complaint') await expect(h.admin.query(`UPDATE ${table} SET created_at = now()`)).rejects.toThrow(/never changed/);
    }
    expect(await inTx([[`UPDATE pos_complaint SET subject = 'Kuch aur' WHERE id = $1`, [c.id]]])).toMatch(/permission denied/);
    await expect(h.admin.query(`UPDATE pos_complaint SET subject = 'Kuch aur', version = version + 1 WHERE id = $1`, [c.id])).rejects.toThrow(/does not change/);
    const raise = (set: string): [string, unknown[]] => [`UPDATE pos_complaint SET ${set}, version = version + 1 WHERE id = $1`, [c.id]];
    expect(await inTx([raise(`status = 'RESOLVED'`)])).toMatch(/Version 2 of a complaint has no history row/);
    expect(await inTx([[`UPDATE pos_complaint SET priority = 'LOW' WHERE id = $1`, [c.id]]])).toMatch(/raises the version/);
    expect(await inTx([raise(`status = 'CLOSED'`)])).toMatch(/cannot go from OPEN to CLOSED/);
    expect(await inTx([raise(`assigned_to = '${h.users.Screen!.id}'`)])).toMatch(/active user of its branch/);
    expect(await inTx([raise(`assigned_to = '${h.users.Other!.id}'`)])).toMatch(/active user of its branch/);
    const event = (no: number, note: string | null, status: string, who = 'Cashier'): [string, unknown[]] => [EVENT, [BRANCH, c.id, no, note, status, 'MEDIUM', h.users[who]!.id]];
    expect(await inTx([raise(`status = 'CANCELLED'`), event(2, null, 'CANCELLED')])).toMatch(/need a note/);
    expect(await inTx([raise(`status = 'RESOLVED'`), event(2, null, 'OPEN')])).toMatch(/the version and the state/);
    expect(await inTx([raise(`status = 'RESOLVED'`), event(2, null, 'RESOLVED', 'Other')])).toMatch(/active user of its branch/);
    expect(await inTx([event(2, 'x', 'OPEN')])).toMatch(/the version and the state/);
    // Items only in the transaction that made the complaint, and only of its order.
    const line = [`INSERT INTO pos_complaint_line (id, branch_id, complaint_id, order_id, order_line_id, created_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
      [BRANCH, c.id, order.id, order.lines[1].id, h.users.Cashier!.id]] as [string, unknown[]];
    expect(await inTx([line])).toMatch(/only when it is written/);
    expect(await inTx([raise(`status = 'RESOLVED'`), event(2, null, 'RESOLVED')])).toBe('committed');
  });

  it('a drawn number is always used by a complaint', async () => {
    expect(await inTx([[`UPDATE pos_doc_counter SET last_number = last_number + 1 WHERE branch_id = $1 AND doc_kind = 'COMPLAINT'`, [BRANCH]]]))
      .toMatch(/COMPLAINT number \d+ was drawn but no document has it/);
  });

  it('orders, bills, payments, shifts, approvals and customers are untouched by all of this (AC-13)', async () => {
    expect(await untouched()).toEqual(before);
  });
});

describe('migration 202612310600 (AC-12)', () => {
  const connectionString = process.env.TEST_DATABASE_URL!;
  const MIGRATION = '202612310600_pos_complaints_reviews';
  const suffix = randomUUID().replaceAll('-', '');
  const schema = `mahir91up_${suffix}`;
  const role = `mahir91up_app_${suffix}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
  const rows = async (sql: string, params: unknown[] = []) => (await admin.query(sql, params)).rows;
  /** Functions, columns, constraints, indexes, triggers and the role lists. */
  const state = async () => (await rows(`
    SELECT 'f ' || pg_get_functiondef(p.oid) AS line FROM pg_proc p WHERE p.pronamespace = $1::regnamespace AND p.prokind = 'f'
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
    const [owner, custom] = [randomUUID(), randomUUID()];
    await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'malik', 'Malik', 'OWNER', 'branch-a', $2)`, [owner, await hashPassword(randomUUID())]);
    await admin.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by) VALUES ($1, 'branch-a', 'Sara', '03001234567', $2)`, [randomUUID(), owner]);
    await admin.query(`INSERT INTO custom_role (id, name, base_role, created_by, updated_by) VALUES ($1, 'Raat ka cashier', 'CASHIER', $2, $2)`, [custom, owner]);
    await admin.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'pos.order.view', $2)`, [custom, owner]);
    const kept = () => Promise.all(['app_user', 'pos_customer', 'custom_role', 'custom_role_permission'].map(table => rows(`SELECT * FROM ${table}`)));
    const [old, data] = [await state(), await kept()];

    await runAuthoritativeMigrate(connectionString, schema, '1');
    const now = await state();
    expect(await kept()).toEqual(data);
    const codes = ['complaint.manage', 'complaint.view', 'review.manage', 'review.view'];
    expect(now.filter(line => line.startsWith('p ') && !old.includes(line))).toEqual(['CASHIER', 'MANAGER'].flatMap(r => codes.map(code => `p ${r} ${code}`)));
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect(await state()).toEqual(old);
    expect(await kept()).toEqual(data);
    await runAuthoritativeMigrate(connectionString, schema, '1');
    expect(await state()).toEqual(now);

    const refused = async () => {
      await expect(runAuthoritativeMigrateDown(connectionString, schema)).rejects.toThrow(/Rollback of slice 9.1 refused/);
      expect(await state()).toEqual(now);
    };
    await admin.query(`INSERT INTO custom_role_permission (custom_role_id, permission_code, granted_by) VALUES ($1, 'review.view', $2)`, [custom, owner]);
    await refused();
    await admin.query(`DELETE FROM custom_role_permission WHERE permission_code = 'review.view'`);
    await admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'complaint.view', 'DENY', $1)`, [owner]);
    await refused();
    await admin.query(`DELETE FROM user_permission_override`);
    await admin.query(`INSERT INTO pos_review (id, branch_id, contact_name, food, request_key, request_hash, created_by)
      VALUES ($1, 'branch-a', 'Sara', 5, 'k', repeat('a', 64), $2)`, [randomUUID(), owner]);
    await refused();

    // Last, because later slices' migrations follow this one: every migration (this one is not run again), then the
    // runtime grants, which name tables of the later slices too.
    await runAuthoritativeMigrate(connectionString, schema);
    expect(await rows(`SELECT count(*)::int AS n FROM pgmigrations WHERE name = $1`, [MIGRATION])).toEqual([{ n: 1 }]);
    await admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(admin, role, schema);
  }, 180_000);
});
