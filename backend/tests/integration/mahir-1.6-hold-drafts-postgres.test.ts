import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRANCH, createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { snapshotTextBytes } from '../../src/pos/domain/draft-types.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';

/**
 * Mahir parity slice 1.6, Hold / Draft orders on real PostgreSQL (docs/engineering/mahir-1.6-hold-drafts-contract.md
 * 4, 5, 9): hold (retry identity, checks, limit of 20 per counter under concurrency), list (own counter; every counter
 * for pos.shift.manage), resume / discard (same caller retry, someone else, other counter, other branch), the POS_DRAFT
 * live row and its visibility on the stream, nothing of an order created, the day close (drafts read EXPIRED, never a
 * blocker), the database checks, guard and grants, and the Down. Real login, the shipped runtime-grants.sql, the real
 * CLI migration.
 */
const h = createHarness('mahir16');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const LAST_16 = '202612270010_pos_order_drafts';
const OTHER_BRANCH = 'branch-other';

const itemLine = (extra: Json = {}) => ({
  line_kind: 'ITEM', menu_item_id: m.mango.id, menu_item_size_id: m.mango.size, deal_part_id: null, item_name: 'Mango Shake',
  size_name: 'Regular', quantity: 1, unit_price: '300', addons: [], instruction: null, ...extra,
});
const dealLines = () => [
  { line_kind: 'DEAL', menu_item_id: m.deal.id, menu_item_size_id: null, deal_part_id: null, item_name: 'Pizza Deal', size_name: null,
    quantity: 1, unit_price: '1500', addons: [], instruction: null },
  { line_kind: 'DEAL_PART', menu_item_id: m.pizza.id, menu_item_size_id: m.pizza.medium, deal_part_id: m.deal.pizzaPart, item_name: 'Pizza',
    size_name: 'Medium', quantity: 1, unit_price: '0', addons: [{ addon_id: m.cheese, name: 'Cheese', unit_price: '100' }], instruction: 'Well done' },
  { line_kind: 'DEAL_PART', menu_item_id: m.pepsi.id, menu_item_size_id: m.pepsi.size, deal_part_id: m.deal.drinkPart, item_name: 'Pepsi',
    size_name: null, quantity: 2, unit_price: '0', addons: [], instruction: null },
];
const body = (counter: string, extra: Json = {}) => ({ pos_counter_id: counter, order_type: 'TAKEAWAY', lines: [itemLine()], ...extra });
const hold = (who: string, payload: unknown, k: string | null = key()) =>
  h.call(who, 'POST', '/api/pos/drafts', payload, k === null ? {} : { 'idempotency-key': k });
const held = async (who: string, counter: string, extra: Json = {}) => {
  const response = await hold(who, body(counter, extra));
  if (response.statusCode !== 201) throw new Error(`hold: ${response.statusCode} ${response.body}`);
  return response.json();
};
const list = (who: string, query: string) => h.call(who, 'GET', `/api/pos/drafts${query}`);
const ids = async (who: string, query: string) => ((await h.ok(who, 'GET', `/api/pos/drafts${query}`)).json().items as Json[]).map(d => d.id);
const end = (who: string, id: string, action: 'resume' | 'discard', counter: string) =>
  h.call(who, 'POST', `/api/pos/drafts/${id}/${action}`, { pos_counter_id: counter });
const liveRow = async (counter: string) => (await h.admin.query(`SELECT fields, live_version::text AS v, view_permission, location_ids,
  department_id, entity_id FROM data_change WHERE entity_type = 'POS_DRAFT' AND entity_key = $1`, [counter])).rows[0];
const newCounter = async () => (await h.ok('Owner', 'POST', '/api/pos/counters', { name: uniq('Counter') })).json().id as string;
const errorOf = (response: { statusCode: number; json: () => Json }) => [response.statusCode, response.json().error];

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('NoSell', 'CASHIER', { overrides: [['pos.order.create', 'DENY']] });
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
}, 120_000);
afterAll(async () => { await h.tearDown(); });

describe('hold (5.1)', () => {
  it('Cashier holds a cart: 201, the snapshot normalised (every field, money to two decimals, blank text null), the live row open_count 1', async () => {
    const counter = await newCounter();
    const response = await hold('Cashier', {
      pos_counter_id: counter, order_type: 'DELIVERY', customer_name: ' Sara ', customer_phone: '0300 12', delivery_address: 'House 1',
      delivery_area_id: randomUUID(), delivery_address_id: randomUUID(), kitchen_remark: '   ', bill_remark: 'Party', order_reference: 'R-1',
      lines: [itemLine({ unit_price: '300.5', instruction: ' Kam cheeni ', size_name: '' }), ...dealLines()],
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers['idempotent-replay']).toBeUndefined();
    const draft = response.json();
    expect(Object.keys(draft)).toEqual(['id', 'pos_counter_id', 'counter_name', 'status', 'created_by_name', 'created_at', 'ended_by_name', 'ended_at',
      'snapshot']);
    expect(draft).toMatchObject({ pos_counter_id: counter, status: 'OPEN', created_by_name: 'Cashier Person', ended_by_name: null, ended_at: null });
    expect(Object.keys(draft.snapshot).sort()).toEqual(['bill_remark', 'covers', 'customer_id', 'customer_name', 'customer_phone', 'delivery_address',
      'delivery_address_id', 'delivery_area_id', 'kitchen_remark', 'lines', 'order_reference', 'order_type', 'pos_table_id', 'v', 'waiter_id']);
    expect(draft.snapshot).toMatchObject({ v: 1, order_type: 'DELIVERY', customer_id: null, customer_name: 'Sara', customer_phone: '0300 12',
      kitchen_remark: null, bill_remark: 'Party', covers: null, waiter_id: null, pos_table_id: null });
    expect(draft.snapshot.lines[0]).toEqual({ ...itemLine(), unit_price: '300.50', instruction: 'Kam cheeni', size_name: null });
    expect(draft.snapshot.lines.map((l: Json) => [l.line_kind, l.unit_price])).toEqual([['ITEM', '300.50'], ['DEAL', '1500.00'], ['DEAL_PART', '0.00'],
      ['DEAL_PART', '0.00']]);
    expect(draft.snapshot.lines[2].addons).toEqual([{ addon_id: m.cheese, name: 'Cheese', unit_price: '100.00' }]);
    // The answer equals the list read.
    expect((await list('Cashier', `?pos_counter_id=${counter}`)).json().items).toEqual([draft]);
    const row = await liveRow(counter);
    expect(row).toMatchObject({ view_permission: 'pos.order.create', location_ids: [], department_id: null, entity_id: counter });
    expect(row.fields).toEqual({ pos_counter_id: counter, open_count: 1, live_version: row.v });
  });

  it('a retry with the same key answers the same draft with the replay header (no second row, no live bump); another body 409; no key 400', async () => {
    const counter = await newCounter();
    const k = key();
    const first = await hold('Cashier', body(counter), k);
    expect(first.statusCode).toBe(201);
    const version = (await liveRow(counter)).v;
    const again = await hold('Cashier', body(counter), k);
    expect([again.statusCode, again.headers['idempotent-replay']]).toEqual([201, 'true']);
    expect(again.json()).toEqual(first.json());
    expect(await h.count('SELECT count(*) AS n FROM pos_order_draft WHERE pos_counter_id = $1', [counter])).toBe(1);
    expect((await liveRow(counter)).v).toBe(version);
    expect(errorOf(await hold('Cashier', body(counter, { order_type: 'DINE_IN' }), k))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect(errorOf(await hold('Cashier', body(m.counter2), k))).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    // The key is the caller's own: another cashier may use the same key.
    expect((await hold('Cashier2', body(counter), k)).statusCode).toBe(201);
    expect(errorOf(await hold('Cashier', body(counter), null))).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    expect(errorOf(await hold('Cashier', body(counter), 'bad key!'))).toEqual([400, 'INVALID_IDEMPOTENCY_KEY']);
  });

  it('400: no lines, 51 items, over 200 lines, a deal part first or after an item, hidden characters, a missing size, an unknown field', async () => {
    const counter = await newCounter();
    const deal = dealLines();
    const bodies: [string, Json][] = [
      ['no lines', body(counter, { lines: [] })],
      ['51 items', body(counter, { lines: Array.from({ length: 51 }, () => itemLine()) })],
      ['201 lines', body(counter, { lines: [deal[0], ...Array.from({ length: 200 }, () => deal[1])] })],
      ['part first', body(counter, { lines: [deal[1], itemLine()] })],
      ['part after item', body(counter, { lines: [itemLine(), deal[1]] })],
      ['hidden character', body(counter, { customer_name: 'Sa\u200bra' })],
      ['control character', body(counter, { lines: [itemLine({ instruction: 'a\u0007' })] })],
      ['item without size', body(counter, { lines: [itemLine({ menu_item_size_id: null })] })],
      ['item quantity 100', body(counter, { lines: [itemLine({ quantity: 100 })] })],
      ['bad money', body(counter, { lines: [itemLine({ unit_price: '-1' })] })],
      ['covers 0', body(counter, { covers: 0 })],
      ['unknown field', body(counter, { discount: { kind: 'AMOUNT' } })],
      ['unknown line field', body(counter, { lines: [itemLine({ line_total: '300' })] })],
    ];
    for (const [label, payload] of bodies) {
      expect({ label, answer: errorOf(await hold('Cashier', payload)) }).toEqual({ label, answer: [400, 'VALIDATION_ERROR'] });
    }
    // The limits themselves pass: 50 items, 200 lines.
    expect((await hold('Cashier', body(counter, { lines: Array.from({ length: 50 }, () => itemLine()) }))).statusCode).toBe(201);
    expect((await hold('Cashier', body(counter, { lines: [deal[0], ...Array.from({ length: 199 }, () => deal[1])] }))).statusCode).toBe(201);
    expect(await h.count('SELECT count(*) AS n FROM pos_order_draft WHERE pos_counter_id = $1', [counter])).toBe(2);
  });

  it('a valid body whose snapshot passes 256 KB: 400 DRAFT_TOO_LARGE { bytes, limit }, no row; the size counted as PostgreSQL writes it', async () => {
    const counter = await newCounter();
    const deal = dealLines();
    const addons = Array.from({ length: 10 }, (_, i) => ({ addon_id: m.cheese, name: `${i} ${'Extra cheese topping '.repeat(4)}`.slice(0, 80), unit_price: '100' }));
    const part = { ...deal[1], item_name: 'P'.repeat(120), size_name: 'S'.repeat(40), addons, instruction: 'I'.repeat(140) };
    const big = await hold('Cashier', body(counter, { lines: [deal[0], ...Array.from({ length: 199 }, () => part)] }));
    expect(errorOf(big)).toEqual([400, 'DRAFT_TOO_LARGE']);
    expect(big.json().limit).toBe(262_144);
    expect(big.json().bytes).toBeGreaterThan(262_144);
    expect(await h.count('SELECT count(*) AS n FROM pos_order_draft WHERE pos_counter_id = $1', [counter])).toBe(0);
    // The count the service checks is the CHECK's octet_length(snapshot::text), byte for byte (Urdu text included).
    const stored = await held('Cashier', counter, { customer_name: 'سارہ', lines: [deal[0], { ...part, addons: addons.slice(0, 3) }, deal[2]] });
    const row = (await h.admin.query('SELECT snapshot, octet_length(snapshot::text) AS n FROM pos_order_draft WHERE id = $1', [stored.id])).rows[0];
    expect(snapshotTextBytes(row.snapshot)).toBe(row.n);
  });

  it('counter switched off 409 COUNTER_INACTIVE; unknown or another branch\'s counter 404; without pos.order.create 403', async () => {
    const off = await newCounter();
    await h.ok('Owner', 'PATCH', `/api/pos/counters/${off}`, { active: false });
    expect(errorOf(await hold('Cashier', body(off)))).toEqual([409, 'COUNTER_INACTIVE']);
    const other = randomUUID();
    await h.admin.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, $2, 'Other')`, [other, OTHER_BRANCH]);
    for (const id of [randomUUID(), other]) expect(errorOf(await hold('Cashier', body(id)))).toEqual([404, 'POS_COUNTER_NOT_FOUND']);
    expect(errorOf(await hold('NoSell', body(m.counter)))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await list('NoSell', `?pos_counter_id=${m.counter}`))).toEqual([403, 'FORBIDDEN']);
    expect(errorOf(await h.call('PizzaScreen', 'POST', '/api/pos/drafts', body(m.counter), { 'idempotency-key': key() }))[0]).toBe(403);
  });

  it('at most 20 open per counter: 21 holds at once leave exactly 20 (one 409 DRAFT_LIMIT_REACHED { limit: 20 }); a resume frees a place', async () => {
    const counter = await newCounter();
    const answers = await Promise.all(Array.from({ length: 21 }, () => hold('Cashier', body(counter))));
    expect(answers.filter(a => a.statusCode === 201)).toHaveLength(20);
    const refused = answers.filter(a => a.statusCode !== 201);
    expect(refused.map(a => [a.statusCode, a.json().error, a.json().limit])).toEqual([[409, 'DRAFT_LIMIT_REACHED', 20]]);
    expect(errorOf(await hold('Cashier2', body(counter)))).toEqual([409, 'DRAFT_LIMIT_REACHED']);
    expect(await h.count(`SELECT count(*) AS n FROM pos_order_draft WHERE pos_counter_id = $1 AND status = 'OPEN'`, [counter])).toBe(20);
    expect((await liveRow(counter)).fields.open_count).toBe(20);
    // Another counter is not affected.
    expect((await hold('Cashier', body(await newCounter()))).statusCode).toBe(201);
    const one = answers.find(a => a.statusCode === 201)!.json();
    expect((await end('Cashier', one.id, 'resume', counter)).statusCode).toBe(200);
    expect((await hold('Cashier', body(counter))).statusCode).toBe(201);
    expect(errorOf(await hold('Cashier', body(counter)))).toEqual([409, 'DRAFT_LIMIT_REACHED']);
  });
});

describe('list (5.2)', () => {
  it('own counter: only OPEN drafts, newest first; all=true for pos.shift.manage (counter order), Cashier 403; neither / both / other values 400', async () => {
    const a = await newCounter();
    const b = await newCounter();
    const first = await held('Cashier', a);
    const second = await held('Cashier2', a);
    const third = await held('Cashier', a);
    const atB = await held('Cashier', b);
    await h.ok('Cashier', 'POST', `/api/pos/drafts/${second.id}/discard`, { pos_counter_id: a }, 200);
    expect(await ids('Cashier', `?pos_counter_id=${a}`)).toEqual([third.id, first.id]);
    expect(await ids('Cashier2', `?pos_counter_id=${b}`)).toEqual([atB.id]);
    expect(await ids('Cashier', `?pos_counter_id=${randomUUID()}`)).toEqual([]);
    const all = (await h.ok('Manager', 'GET', '/api/pos/drafts?all=true')).json().items as Json[];
    const mine = all.filter(d => d.pos_counter_id === a || d.pos_counter_id === b).map(d => d.id);
    const counters = (await h.ok('Owner', 'GET', '/api/pos/counters')).json() as Json[];
    const aFirst = counters.findIndex(c => c.id === a) < counters.findIndex(c => c.id === b);
    expect(mine).toEqual(aFirst ? [third.id, first.id, atB.id] : [atB.id, third.id, first.id]);
    // Counter order across every counter, newest first inside each.
    const order = all.map(d => counters.findIndex(c => c.id === d.pos_counter_id));
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect((await h.ok('Owner', 'GET', '/api/pos/drafts?all=true')).json().items).toEqual(all);
    expect(errorOf(await list('Cashier', '?all=true'))).toEqual([403, 'FORBIDDEN']);
    for (const query of ['', `?pos_counter_id=${a}&all=true`, '?all=false', '?pos_counter_id=x', `?pos_counter_id=${a}&limit=5`]) {
      expect({ query, answer: errorOf(await list('Manager', query)) }).toEqual({ query, answer: [400, 'VALIDATION_ERROR'] });
    }
  });
});

describe('resume and discard (5.3)', () => {
  it('resume: RESUMED by the caller, open_count drops, list no longer shows it; again by the same caller 200 without a write; others 409', async () => {
    const counter = await newCounter();
    const draft = await held('Cashier', counter, { order_type: 'DINE_IN', covers: 3, waiter_id: randomUUID(), pos_table_id: randomUUID() });
    await held('Cashier', counter);
    expect((await liveRow(counter)).fields.open_count).toBe(2);
    const resumed = await end('Cashier', draft.id, 'resume', counter);
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json()).toMatchObject({ id: draft.id, status: 'RESUMED', ended_by_name: 'Cashier Person', snapshot: draft.snapshot });
    expect(resumed.json().ended_at).not.toBeNull();
    const row = await liveRow(counter);
    expect(row.fields.open_count).toBe(1);
    expect(await ids('Cashier', `?pos_counter_id=${counter}`)).not.toContain(draft.id);
    const again = await end('Cashier', draft.id, 'resume', counter);
    expect([again.statusCode, again.json()]).toEqual([200, resumed.json()]);
    expect((await liveRow(counter)).v).toBe(row.v);
    for (const [who, action] of [['Cashier2', 'resume'], ['Cashier', 'discard'], ['Manager', 'discard']] as const) {
      const response = await end(who, draft.id, action, counter);
      expect([who, action, response.statusCode, response.json().error, response.json().status]).toEqual([who, action, 409, 'DRAFT_NOT_OPEN', 'RESUMED']);
    }
  });

  it('discard by any pos.order.create holder at the counter: DISCARDED, the record kept; then resume 409 DRAFT_NOT_OPEN { status: DISCARDED }', async () => {
    const counter = await newCounter();
    const draft = await held('Cashier', counter);
    const discarded = await end('Cashier2', draft.id, 'discard', counter);
    expect([discarded.statusCode, discarded.json().status, discarded.json().ended_by_name]).toEqual([200, 'DISCARDED', 'Cashier2 Person']);
    expect((await end('Cashier2', draft.id, 'discard', counter)).statusCode).toBe(200);
    expect((await end('Cashier', draft.id, 'resume', counter)).json()).toMatchObject({ error: 'DRAFT_NOT_OPEN', status: 'DISCARDED' });
    expect((await liveRow(counter)).fields.open_count).toBe(0);
    expect(await h.count(`SELECT count(*) AS n FROM pos_order_draft WHERE id = $1 AND status = 'DISCARDED'`, [draft.id])).toBe(1);
  });

  it('another counter 409 DRAFT_OTHER_COUNTER { counter_name }; unknown, malformed or another branch\'s id 404; bad body 400; NoSell 403', async () => {
    const counter = await newCounter();
    const draft = await held('Cashier', counter);
    const name = (await h.ok('Owner', 'GET', '/api/pos/counters')).json().find((c: Json) => c.id === counter).name;
    for (const action of ['resume', 'discard'] as const) {
      const response = await end('Cashier', draft.id, action, m.counter2);
      expect([response.statusCode, response.json().error, response.json().counter_name]).toEqual([409, 'DRAFT_OTHER_COUNTER', name]);
    }
    const otherDay = randomUUID();
    const otherCounter = randomUUID();
    const foreign = randomUUID();
    await h.admin.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, $2, 'Other 2')`, [otherCounter, OTHER_BRANCH]);
    await h.admin.query(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, $2, CURRENT_DATE, $3)`,
      [otherDay, OTHER_BRANCH, h.users.Owner!.id]);
    await h.admin.query(`INSERT INTO pos_order_draft (id, branch_id, business_day_id, pos_counter_id, snapshot, created_by, request_key, request_hash)
      VALUES ($1, $2, $3, $4, '{"order_type": "TAKEAWAY", "lines": [{}]}', $5, 'k1', $6)`, [foreign, OTHER_BRANCH, otherDay, otherCounter, h.users.Owner!.id,
      '0'.repeat(64)]);
    for (const id of [foreign, randomUUID(), 'not-an-id']) {
      for (const action of ['resume', 'discard'] as const) {
        expect(errorOf(await end('Cashier', id, action, otherCounter))).toEqual([404, 'POS_DRAFT_NOT_FOUND']);
      }
    }
    expect(await ids('Manager', '?all=true')).not.toContain(foreign);
    expect(errorOf(await h.call('Cashier', 'POST', `/api/pos/drafts/${draft.id}/resume`, {}))).toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await h.call('Cashier', 'POST', `/api/pos/drafts/${draft.id}/resume`, { pos_counter_id: counter, x: 1 })))
      .toEqual([400, 'VALIDATION_ERROR']);
    expect(errorOf(await end('NoSell', draft.id, 'resume', counter))).toEqual([403, 'FORBIDDEN']);
    expect((await end('Cashier', draft.id, 'resume', counter)).statusCode).toBe(200);
  });

  it('nothing of an order appears for a draft: no order, line, ticket, bill, payment, stock movement, board or KDS live row, day figure', async () => {
    const tables = ['pos_order', 'pos_order_line', 'kds_ticket', 'pos_bill', 'pos_payment', 'stock_movement', 'pos_order_audit'];
    const counts = async () => Promise.all([...tables.map(t => h.count(`SELECT count(*) AS n FROM ${t}`)),
      h.count(`SELECT count(*) AS n FROM data_change WHERE entity_type IN ('POS_ORDER', 'KDS_TICKET', 'KDS_SPARE', 'POS_RIDER')`),
      h.count(`SELECT last_token AS n FROM pos_business_day WHERE branch_id = $1 AND status = 'OPEN'`, [BRANCH])]);
    const before = await counts();
    const counter = await newCounter();
    const a = await held('Cashier', counter, { lines: [itemLine(), ...dealLines()] });
    const b = await held('Cashier', counter, { order_type: 'DINE_IN' });
    await h.ok('Cashier', 'POST', `/api/pos/drafts/${a.id}/resume`, { pos_counter_id: counter }, 200);
    await h.ok('Cashier', 'POST', `/api/pos/drafts/${b.id}/discard`, { pos_counter_id: counter }, 200);
    expect(await counts()).toEqual(before);
    const board = (await h.ok('Cashier', 'GET', '/api/pos/orders?state=IN_KITCHEN&limit=200')).json() as Json[];
    expect(board.map(o => o.id)).not.toContain(a.id);
  });
});

describe('live POS_DRAFT row (5.5)', () => {
  it('a hold reaches the Counter stream in under 1 second; a STATION and a user without pos.order.create never get POS_DRAFT', async () => {
    const counter = await newCounter();
    const cashier = await h.openStream(h.users.Cashier!.token, 'POS_DRAFT');
    const station = await h.openStream(h.users.PizzaScreen!.token, 'POS_DRAFT,KDS_TICKET');
    const noSell = await h.openStream(h.users.NoSell!.token, 'POS_DRAFT,POS_ORDER');
    try {
      await cashier.waitFor(e => e.event === 'hello');
      await station.waitFor(e => e.event === 'hello');
      await noSell.waitFor(e => e.event === 'hello');
      const started = performance.now();
      const draft = await held('Cashier', counter);
      const event = await cashier.waitFor(e => e.event === 'data' && e.data.type === 'POS_DRAFT' && e.data.id === counter, 2000);
      expect(event.at - started).toBeLessThan(1000);
      expect(event.data.fields).toMatchObject({ pos_counter_id: counter, open_count: 1 });
      await h.ok('Cashier', 'POST', `/api/pos/drafts/${draft.id}/discard`, { pos_counter_id: counter }, 200);
      await cashier.waitFor(e => e.event === 'data' && e.data.type === 'POS_DRAFT' && (e.data.fields as Json).open_count === 0, 2000);
      await sleep(300);
      expect(station.data('POS_DRAFT')).toEqual([]);
      expect(noSell.data('POS_DRAFT')).toEqual([]);
    } finally {
      cashier.close();
      station.close();
      noSell.close();
    }
  });
});

describe('database checks, guard and grants (contract 4)', () => {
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
  const insertRow = async (client: PoolClient, fields: Json) => {
    const row: Json = {
      id: randomUUID(), branch_id: BRANCH, business_day_id: await day(), pos_counter_id: m.counter3,
      snapshot: JSON.stringify({ order_type: 'TAKEAWAY', lines: [{}] }), created_by: h.users.Owner!.id, request_key: `k-${randomUUID()}`,
      request_hash: 'a'.repeat(64), ...fields,
    };
    const columns = Object.keys(row);
    await client.query(`INSERT INTO pos_order_draft (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, columns.map(c => row[c]));
  };
  const insert = (fields: Json) => attempt(client => insertRow(client, fields));
  let draft: Json;
  beforeAll(async () => { draft = await held('Cashier', m.counter3); });

  it('insert: OPEN only, not ended, created_at stamped; snapshot shape and size; composite keys of the branch; one row per (branch, user, key)', async () => {
    expect(await insert({})).toBeNull();
    expect(await insert({ status: 'RESUMED' })).toMatch(/inserted OPEN/);
    expect(await insert({ ended_by: h.users.Owner!.id, ended_at: new Date() })).toMatch(/inserted OPEN/);
    expect(await insert({ ended_by: h.users.Owner!.id })).toMatch(/inserted OPEN/);
    expect(await attempt(async client => {
      await insertRow(client, { created_at: '2000-01-01T00:00:00Z' });
      const stamped = (await client.query(`SELECT count(*)::int AS n FROM pos_order_draft WHERE created_at < '2001-01-01'`)).rows[0].n;
      if (stamped !== 0) throw new Error('created_at not stamped');
    })).toBeNull();
    const shape = /^pos_order_draft_snapshot/;
    expect(await insert({ snapshot: '[]' })).toMatch(shape);
    expect(await insert({ snapshot: '{"order_type": "TAKEAWAY"}' })).toMatch(shape);
    expect(await insert({ snapshot: '{"lines": [{}]}' })).toMatch(shape);
    expect(await insert({ snapshot: '{"order_type": "TAKEAWAY", "lines": "x"}' })).toMatch(shape);
    expect(await insert({ snapshot: '{"order_type": 1, "lines": [{}]}' })).toMatch(shape);
    expect(await insert({ snapshot: '{"order_type": "TAKEAWAY", "lines": []}' })).toMatch(shape);
    expect(await insert({ snapshot: JSON.stringify({ order_type: 'TAKEAWAY', lines: Array.from({ length: 250 }, () => ({})) }) })).toBeNull();
    expect(await insert({ snapshot: JSON.stringify({ order_type: 'TAKEAWAY', lines: Array.from({ length: 251 }, () => ({})) }) })).toMatch(shape);
    expect(await insert({ snapshot: JSON.stringify({ order_type: 'TAKEAWAY', lines: [{}], pad: 'x'.repeat(262_144) }) })).toMatch(shape);
    expect(await insert({ request_key: 'bad key' })).toMatch(/pos_order_draft_request_key_check/);
    expect(await insert({ request_hash: 'x' })).toMatch(/pos_order_draft_request_hash_check/);
    const other = randomUUID();
    await h.admin.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, $2, 'Other 3')`, [other, 'branch-third']);
    // Another branch's day: the guard reads the day of the row's own branch first; the composite key is the backstop.
    expect(await insert({ branch_id: 'branch-third', pos_counter_id: other })).toMatch(/held only in the open business day/);
    expect(await attempt(async c => {
      await c.query('ALTER TABLE pos_order_draft DISABLE TRIGGER pos_order_draft_guard');
      await insertRow(c, { branch_id: 'branch-third', pos_counter_id: other });
    })).toMatch(/^pos_order_draft_day/);
    expect(await insert({ pos_counter_id: other })).toMatch(/^pos_order_draft_counter/);
    expect(await insert({ request_key: (await h.admin.query('SELECT request_key FROM pos_order_draft WHERE id = $1', [draft.id])).rows[0].request_key,
      created_by: h.users.Cashier!.id })).toMatch(/^pos_order_draft_request/);
  });

  it('update: only OPEN -> RESUMED / DISCARDED with ended_by (ended_at stamped); nothing else changes (owner role too); never deleted', async () => {
    const fixed = /only ends once/;
    for (const [column, value] of [['snapshot', '{"order_type": "TAKEAWAY", "lines": [{}]}'], ['branch_id', OTHER_BRANCH], ['pos_counter_id', m.counter2],
      ['business_day_id', randomUUID()], ['created_by', h.users.Cashier2!.id], ['created_at', '2000-01-01T00:00:00Z'], ['request_key', 'other'],
      ['request_hash', 'b'.repeat(64)]] as const) {
      const sql = `UPDATE pos_order_draft SET status = 'RESUMED', ended_by = $2, ${column} = $3 WHERE id = $1`;
      expect({ column, error: await attempt(c => c.query(sql, [draft.id, h.users.Owner!.id, value])) }).toEqual({ column, error: expect.stringMatching(fixed) });
      expect(await attempt(c => c.query(`UPDATE pos_order_draft SET ${column} = $2 WHERE id = $1`, [draft.id, value]))).toMatch(fixed);
    }
    expect(await attempt(c => c.query(`UPDATE pos_order_draft SET status = 'RESUMED' WHERE id = $1`, [draft.id]))).toMatch(fixed);
    expect(await attempt(c => c.query(`UPDATE pos_order_draft SET status = 'OPEN' WHERE id = $1`, [draft.id]))).toMatch(fixed);
    for (const status of ['RESUMED', 'DISCARDED']) {
      expect(await attempt(async c => {
        const row = (await c.query(`UPDATE pos_order_draft SET status = $2, ended_by = $3, ended_at = '2000-01-01' WHERE id = $1
          RETURNING ended_at > clock_timestamp() - interval '1 minute' AS stamped`, [draft.id, status, h.users.Owner!.id])).rows[0];
        if (!row.stamped) throw new Error('ended_at not stamped');
        await c.query(`UPDATE pos_order_draft SET status = 'DISCARDED', ended_by = $2 WHERE id = $1`, [draft.id, h.users.Owner!.id]);
      })).toMatch(fixed);
      expect(await attempt(c => c.query(`UPDATE pos_order_draft SET status = $2, ended_by = $3 WHERE id = $1`, [draft.id, status, h.users.Owner!.id])))
        .toBeNull();
    }
    expect(await attempt(c => c.query('DELETE FROM pos_order_draft WHERE id = $1', [draft.id]))).not.toBeNull();
    expect(await attempt(c => c.query('TRUNCATE pos_order_draft CASCADE'))).not.toBeNull();
    expect(await h.count('SELECT count(*) AS n FROM pos_order_draft WHERE id = $1', [draft.id])).toBe(1);
  });

  it('data_change: a POS_DRAFT row carries pos.order.create only', async () => {
    const row = (permission: string) => attempt(c => c.query(`INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, location_ids,
      view_permission, live_version, seq, op, fields, home_node) VALUES ($1, 'POS_DRAFT', $2::uuid::text, $2::uuid, '{}', $3, 1, 999999999, 'UPSERT', '{}', 'main')`,
      [BRANCH, randomUUID(), permission]));
    expect(await row('pos.order.view')).toMatch(/^data_change_pos_draft_permission/);
    expect(await row('pos.order.create')).toBeNull();
  });

  it('runtime grants: insert and the end columns only; no delete, truncate or snapshot / branch update', async () => {
    for (const sql of [`UPDATE pos_order_draft SET snapshot = '{}' WHERE id = $1`, `UPDATE pos_order_draft SET branch_id = 'x' WHERE id = $1`,
      `UPDATE pos_order_draft SET ended_at = now() WHERE id = $1`, 'DELETE FROM pos_order_draft WHERE id = $1']) {
      await expect(h.runtime.query(sql, [draft.id])).rejects.toThrow(/permission denied/);
    }
    await expect(h.runtime.query('TRUNCATE pos_order_draft')).rejects.toThrow(/permission denied/);
    const grants = (await h.admin.query(`SELECT column_name, privilege_type FROM information_schema.column_privileges
      WHERE grantee = $1 AND table_name = 'pos_order_draft' AND privilege_type <> 'SELECT' ORDER BY 1, 2`, [h.role])).rows
      .map(r => `${r.column_name} ${r.privilege_type}`);
    expect(grants).toEqual(['branch_id INSERT', 'business_day_id INSERT', 'created_by INSERT', 'ended_by UPDATE', 'id INSERT', 'pos_counter_id INSERT',
      'request_hash INSERT', 'request_key INSERT', 'snapshot INSERT', 'status UPDATE']);
  });
});

describe('day close (D-4)', () => {
  it('closes with open drafts unchanged (no blocker, no step); they read EXPIRED with the close time and closer; resume 409; no hold without a day', async () => {
    const counter = await newCounter();
    const open = await held('Cashier', counter);
    const resumed = await held('Cashier', counter);
    await h.ok('Cashier', 'POST', `/api/pos/drafts/${resumed.id}/resume`, { pos_counter_id: counter }, 200);
    const stored = async () => (await h.admin.query('SELECT id, status, ended_by, ended_at FROM pos_order_draft ORDER BY id')).rows;
    const before = await stored();
    const liveBefore = await liveRow(counter);
    await f.closeOwnShift('Cashier');
    const dayId = (await h.ok('Owner', 'GET', '/api/pos/start')).json().day.id as string;
    const closed = await h.call('Manager', 'POST', `/api/pos/days/${dayId}/close`, {});
    expect([closed.statusCode, closed.statusCode === 200 ? null : closed.body]).toEqual([200, null]);
    expect(await stored()).toEqual(before);
    expect(await liveRow(counter)).toEqual(liveBefore);
    const dayRow = (await h.admin.query(`SELECT to_char(closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS closed_at FROM pos_business_day
      WHERE id = $1`, [dayId])).rows[0];

    expect(await ids('Cashier', `?pos_counter_id=${counter}`)).toEqual([]);
    expect((await h.ok('Manager', 'GET', '/api/pos/drafts?all=true')).json().items).toEqual([]);
    for (const action of ['resume', 'discard'] as const) {
      const response = await end('Cashier', open.id, action, counter);
      expect([response.statusCode, response.json().error, response.json().status]).toEqual([409, 'DRAFT_NOT_OPEN', 'EXPIRED']);
    }
    // A resumed draft keeps its own end; the same caller's retry still gets it.
    expect((await end('Cashier', resumed.id, 'resume', counter)).json()).toMatchObject({ status: 'RESUMED', ended_by_name: 'Cashier Person' });
    // EXPIRED is not stored.
    expect(await h.count(`SELECT count(*) AS n FROM pos_order_draft WHERE id = $1 AND status = 'OPEN'`, [open.id])).toBe(1);
    expect(errorOf(await hold('Cashier', body(counter)))).toEqual([409, 'NO_OPEN_DAY']);
    // The guard refuses the database path too (owner role): no insert into a closed day, no end after it.
    const client = await h.admin.connect();
    try {
      await expect(client.query(`UPDATE pos_order_draft SET status = 'RESUMED', ended_by = $2 WHERE id = $1`, [open.id, h.users.Owner!.id]))
        .rejects.toThrow(/ended with its business day/);
      await expect(client.query(`INSERT INTO pos_order_draft (id, branch_id, business_day_id, pos_counter_id, snapshot, created_by, request_key, request_hash)
        VALUES ($1, $2, $3, $4, '{"order_type": "TAKEAWAY", "lines": [{}]}', $5, 'k-closed', $6)`,
      [randomUUID(), BRANCH, dayId, counter, h.users.Owner!.id, 'a'.repeat(64)])).rejects.toThrow(/held only in the open business day/);
    } finally {
      client.release();
    }
    // A replayed hold of the old day (same key) answers the stored draft as EXPIRED, with its day's close.
    const next = (await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json();
    const expired = (await h.admin.query('SELECT request_key FROM pos_order_draft WHERE id = $1', [open.id])).rows[0].request_key as string;
    const replay = await hold('Cashier', body(counter), expired);
    expect([replay.statusCode, replay.headers['idempotent-replay']]).toEqual([201, 'true']);
    expect(replay.json()).toMatchObject({ id: open.id, status: 'EXPIRED', ended_by_name: 'Manager Person', ended_at: dayRow.closed_at });
    // The new day starts with an empty list; the old drafts never count against the limit.
    expect(await ids('Cashier', `?pos_counter_id=${counter}`)).toEqual([]);
    const fresh = await held('Cashier', counter);
    expect((await liveRow(counter)).fields.open_count).toBe(1);
    expect(await ids('Cashier', `?pos_counter_id=${counter}`)).toEqual([fresh.id]);
    expect(next.id).not.toBe(dayId);
  });
});

describe('migration 202612270010 Down', () => {
  it('fresh run, re-run no-op; refuses with a draft and with a POS_DRAFT live row; otherwise restores 1.5 exactly', async () => {
    const connectionString = process.env.TEST_DATABASE_URL!;
    const schema = `mahir16down_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 });
    const shape = async () => (await admin.query(`
      SELECT 'C ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS d FROM pg_constraint
        WHERE conrelid IN (SELECT oid FROM pg_class WHERE relnamespace = $1::text::regnamespace)
      UNION ALL SELECT 'F ' || p.proname || ' ' || md5(pg_get_functiondef(p.oid)) FROM pg_proc p WHERE p.pronamespace = $1::text::regnamespace
      UNION ALL SELECT 'T ' || t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = $1::text::regnamespace AND NOT t.tgisinternal
      UNION ALL SELECT 'A ' || table_name || '.' || column_name FROM information_schema.columns WHERE table_schema = $1::text
      UNION ALL SELECT 'I ' || indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = $1::text
      ORDER BY 1`, [schema])).rows.map(r => (r.d as string).replaceAll(schema, 'S'));
    const refused = /Rollback of slice 1\.6 refused/;
    const mainDir = mkdtempSync(join(tmpdir(), 'mahir16-main-'));
    for (const file of readdirSync('migrations').filter(name => name < '202612270010')) copyFileSync(join('migrations', file), join(mainDir, file));
    /** Rows removed as the owner (the no-delete guard set aside for the fixture only). */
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
      await runAuthoritativeMigrateDownTo(connectionString, schema, LAST_16);
      const full = await shape();
      expect(full).toContain('A pos_order_draft.snapshot');
      expect(full.some(d => d.startsWith('C data_change data_change_entity_type_check') && d.includes("'POS_DRAFT'"))).toBe(true);
      await runAuthoritativeMigrate(connectionString, schema, LAST_16);
      expect(await shape()).toEqual(full);

      const user = randomUUID();
      const counter = randomUUID();
      const dayId = randomUUID();
      await admin.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash) VALUES ($1, 'down.owner', 'Owner', 'OWNER', 'b1', 'scrypt$1$1$1$AAAA$AAAA')`, [user]);
      await admin.query(`INSERT INTO pos_counter (id, branch_id, name) VALUES ($1, 'b1', 'C1')`, [counter]);
      await admin.query(`INSERT INTO pos_business_day (id, branch_id, business_date, opened_by) VALUES ($1, 'b1', '2026-12-18', $2)`, [dayId, user]);
      const kinds: { label: string; add: () => Promise<void>; remove: () => Promise<void> }[] = [
        {
          label: 'held order',
          add: () => asOwner(`INSERT INTO pos_order_draft (id, branch_id, business_day_id, pos_counter_id, snapshot, created_by, request_key, request_hash)
            VALUES ($1, 'b1', $2, $3, '{"order_type": "TAKEAWAY", "lines": [{}]}', $4, 'k1', $5)`, [randomUUID(), dayId, counter, user, 'a'.repeat(64)]),
          remove: () => asOwner('DELETE FROM pos_order_draft', [], [['pos_order_draft', 'pos_order_draft_no_delete']]),
        },
        {
          label: 'POS_DRAFT live row',
          add: () => asOwner(`INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op,
            fields, home_node) VALUES ('b1', 'POS_DRAFT', $1::uuid::text, $1::uuid, '{}', 'pos.order.create', 1, 1, 'UPSERT', '{}', 'main')`, [counter]),
          remove: () => asOwner(`DELETE FROM data_change WHERE entity_type = 'POS_DRAFT'`, [], [['data_change', 'data_change_no_delete']]),
        },
      ];
      for (const kind of kinds) {
        await kind.add();
        const error = await runAuthoritativeMigrateDown(connectionString, schema).then(() => null, (e: Error) => e.message);
        expect({ kind: kind.label, refused: refused.test(error ?? '') }).toEqual({ kind: kind.label, refused: true });
        expect(await shape()).toEqual(full);
        await kind.remove();
      }
      // Other live rows do not block it.
      await admin.query(`INSERT INTO data_change (branch_id, entity_type, entity_key, entity_id, location_ids, view_permission, live_version, seq, op,
        fields, home_node) VALUES ('b1', 'MENU', 'MENU', NULL, '{}', 'menu.view', 1, 2, 'UPSERT', '{}', 'main')`);
      await runAuthoritativeMigrateDown(connectionString, schema);
      expect(await shape()).toEqual(before);
      await runAuthoritativeMigrate(connectionString, schema, LAST_16);
      expect(await shape()).toEqual(full);
    } finally {
      rmSync(mainDir, { recursive: true, force: true });
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  }, 240_000);

  it('refuses while the harness schema holds held orders', async () => {
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, LAST_16);
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 1\.6 refused/);
    expect(await h.count(`SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = $1 AND table_name = 'pos_order_draft'`, [h.schema]))
      .toBe(1);
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
  }, 120_000);
});
