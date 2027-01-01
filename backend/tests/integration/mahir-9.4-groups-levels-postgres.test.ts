import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { karachiToday } from '../../src/platform/text/karachi-date.js';
import { BRANCH, createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { applyRuntimeGrants } from './helpers/runtime-grants.js';

/**
 * Mahir parity slice 9.4 on real PostgreSQL (docs/engineering/mahir-9.4-groups-levels-contract.md, AC-1 to AC-11, AC-13). Real
 * login, the shipped grants, the real CLI migration. Time cannot be moved through the API: old bills are written by the schema
 * owner with the triggers off, on this disposable schema only.
 */
const h = createHarness('mahir94');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const get = async (who: string, url: string) => (await h.ok(who, 'GET', url)).json();
const list = (who: string, query: string) => get(who, `/api/pos/customers?${query}`) as Promise<Json[]>;
const status = async (who: string, method: 'GET' | 'POST' | 'PATCH', url: string, body?: unknown) => {
  const response = await h.call(who, method, url, body);
  return [response.statusCode, response.json().error];
};
const detail = (id: string, who = 'Manager') => get(who, `/api/pos/customers/${id}`) as Promise<Json>;
const levelName = async (id: string) => (await detail(id)).level?.name ?? null;
const customer = (extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', ...extra }) as Promise<Json>;
const levelRow = async (name: string) => (await get('Manager', '/api/pos/customer-levels') as Json[]).find(row => row.name === name)!;
const patchLevel = (id: string, body: Json) => h.ok('Manager', 'PATCH', `/api/pos/customer-levels/${id}`, body).then(r => r.json() as Json);
const menuAudits = async (id: string) => (await h.admin.query('SELECT action, entity_type, menu_version, before_data, after_data FROM menu_audit WHERE entity_id = $1 ORDER BY occurred_at, id', [id])).rows;
const moneyAudits = async (id: string) =>
  (await h.admin.query(`SELECT before_data, after_data, actor_id FROM pos_money_audit WHERE entity_type = 'CUSTOMER' AND action = 'UPDATE' AND entity_id = $1 ORDER BY occurred_at, id`, [id])).rows;

/** A customer's order as the schema owner, triggers off: paid at `at` (or unpaid), with refunds, or cancelled whole. */
interface OldOrder { customer: string; at: string; total?: string; refunds?: string[]; cancelled?: boolean; unpaid?: boolean; branch?: string; created?: string }
let orderSeq = 5_000_000;
async function oldOrders(rows: OldOrder[]): Promise<void> {
  const data = JSON.stringify(rows.map(row => ({
    id: randomUUID(), bill: randomUUID(), n: (orderSeq += 1), customer: row.customer, at: row.at, created: row.created ?? row.at, total: row.total ?? '100.00',
    refunds: row.refunds ?? [], cancelled: row.cancelled ?? false, unpaid: row.unpaid ?? false, branch: row.branch ?? BRANCH,
  })));
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query('CREATE TEMP TABLE old_order (id uuid, bill uuid, n bigint, customer uuid, at timestamptz, created timestamptz, total numeric, refunds jsonb, cancelled boolean, unpaid boolean, branch text) ON COMMIT DROP');
    await client.query('INSERT INTO old_order SELECT * FROM jsonb_populate_recordset(NULL::old_order, $1::jsonb)', [data]);
    const person = h.users.Owner!.id;
    await client.query(`INSERT INTO pos_order (id, branch_id, order_number, business_day_id, token_no, order_type, pos_counter_id, taken_by, items_total, created_at, updated_at, paid_at, customer_id)
      SELECT id, branch, n, gen_random_uuid(), 1, 'TAKEAWAY', $1, $2, total, created, at, CASE WHEN unpaid THEN NULL ELSE at END, customer FROM old_order`, [m.counter, person]);
    await client.query(`INSERT INTO pos_bill (id, branch_id, bill_number, order_id, business_day_id, shift_id, pos_counter_id, paid_by, subtotal, tax_amount, total, paid_at)
      SELECT bill, branch, n, id, gen_random_uuid(), gen_random_uuid(), $1, $2, total, 0, total, at FROM old_order WHERE NOT unpaid`, [m.counter, person]);
    await client.query(`INSERT INTO pos_refund (id, branch_id, refund_number, bill_id, order_id, business_day_id, refunded_by, amount, tax_amount, reason)
      SELECT gen_random_uuid(), o.branch, o.n * 10 + r.place, o.bill, o.id, gen_random_uuid(), $1, r.amount::numeric, 0, 'Returned' FROM old_order o, jsonb_array_elements_text(o.refunds) WITH ORDINALITY AS r(amount, place)`, [person]);
    const columns = (await client.query(`SELECT column_name AS c, data_type AS t FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'pos_cancellation'
      AND is_nullable = 'NO' AND column_default IS NULL AND column_name NOT IN ('id', 'branch_id', 'order_id', 'scope')`, [h.schema])).rows as { c: string; t: string }[];
    const value = ({ c, t }: { c: string; t: string }) => (t === 'uuid' ? `'${person}'::uuid` : t === 'text' ? (c === 'reason' ? `'Not wanted'` : `'x'`)
      : t === 'boolean' ? 'false' : /timestamp/.test(t) ? 'now()' : t === 'xid8' ? 'pg_current_xact_id()' : '0');
    if (rows.some(row => row.cancelled)) {
      await client.query(`INSERT INTO pos_cancellation (id, branch_id, order_id, scope${columns.map(x => `, ${x.c}`).join('')})
        SELECT gen_random_uuid(), branch, id, 'ORDER'${columns.map(x => `, ${value(x)}`).join('')} FROM old_order WHERE cancelled`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
/** `n` paid bills of one customer, a minute apart, the last one `last` ms ago. */
const bills = (id: string, n: number, total: string, last = 3_600_000): OldOrder[] =>
  Array.from({ length: n }, (_, i) => ({ customer: id, at: ago(last + i * 60_000), total }));
const buyer = async (rows: (id: string) => OldOrder[], extra: Json = {}): Promise<Json> => {
  const row = await customer(extra);
  await oldOrders(rows(row.id));
  return row;
};

let gold: Json;
let silver: Json;
beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Cashier', m.counter, '0');
  await f.openShift('Manager', m.counter2, '50000');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-2: the owner\'s levels', () => {
  it('a fresh install has none before the owner exists; the seed gives Gold and Silver once and never resets a changed limit', async () => {
    expect(await get('Manager', '/api/pos/customer-levels')).toEqual([]);
    const seed = () => h.admin.query('SELECT pos_seed_customer_levels($1)', [BRANCH]);
    await seed();
    await seed();
    const rows = await get('Manager', '/api/pos/customer-levels') as Json[];
    expect(rows).toEqual([
      expect.objectContaining({ name: 'Gold', colour: 'AMBER', rank: 2, min_spend: '20000.00', min_orders: 15, window_days: 30, hold_days: 30, active: true, customer_count: 0 }),
      expect.objectContaining({ name: 'Silver', colour: 'GREY', rank: 1, min_spend: '10000.00', min_orders: 8, window_days: 30, hold_days: 30, active: true, customer_count: 0 }),
    ]);
    [gold, silver] = rows as [Json, Json];
    await patchLevel(gold.id, { min_spend: '25000' });
    await seed();
    expect(await get('Manager', '/api/pos/customer-levels')).toEqual([expect.objectContaining({ min_spend: '25000.00' }), expect.objectContaining({ name: 'Silver' })]);
    await patchLevel(gold.id, { min_spend: '20000' });
    expect(await get('Manager', '/api/pos/customer-groups')).toEqual([]);
    expect(await get('Other', '/api/pos/customer-levels')).toEqual([]);
    // The step of the fresh install is in the program that creates the owner.
    expect(readFileSync('scripts/create-owner.ts', 'utf8')).toMatch(/createOwnerAccount\([\s\S]+SELECT pos_seed_customer_levels\(\$1\)', \[owner\.branch_id\]/);
  });
});

describe('AC-3, AC-4: limits and time', () => {
  it('Rs 19,999.99 / 20,000; 9,999.99 / 10,000; 14 / 15 and 7 / 8 orders; either is enough', async () => {
    const cases: [number, string, string | null][] = [
      [1, '19999.99', 'Silver'], [1, '20000.00', 'Gold'], [1, '9999.99', null], [1, '10000.00', 'Silver'],
      [14, '1.00', 'Silver'], [15, '1.00', 'Gold'], [7, '1.00', null], [8, '1.00', 'Silver'], [15, '2000.00', 'Gold'], [2, '10000.00', 'Gold'],
    ];
    for (const [n, total, name] of cases) {
      const { id } = await buyer(x => bills(x, n, total));
      expect([n, total, await levelName(id)]).toEqual([n, total, name]);
    }
  }, 60_000);

  it('0 = the condition is not used; both 0 is refused', async () => {
    const spend = await buyer(x => bills(x, 1, '20000.00'));
    const orders = await buyer(x => bills(x, 15, '1.00'));
    await patchLevel(gold.id, { min_spend: '0' });
    expect([await levelName(spend.id), await levelName(orders.id)]).toEqual(['Silver', 'Gold']);
    expect(await status('Manager', 'PATCH', `/api/pos/customer-levels/${gold.id}`, { min_orders: 0 })).toEqual([400, 'VALIDATION_ERROR']);
    await patchLevel(gold.id, { min_spend: '20000', min_orders: 0 });
    expect([await levelName(spend.id), await levelName(orders.id)]).toEqual(['Gold', 'Silver']);
    await patchLevel(gold.id, { min_orders: 15 });
  });

  it('earned over exactly 30 × 24 hours; held until 30 days after the latest bill that meets the limit', async () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const last = Date.now() - DAY;
    const pair = (gap: number) => (x: string): OldOrder[] => [{ customer: x, at: at(last - gap), total: '10000.00' }, { customer: x, at: at(last), total: '10000.00' }];
    const inside = await buyer(pair(30 * DAY));
    const outside = await buyer(pair(30 * DAY + 1));
    expect([await levelName(inside.id), await levelName(outside.id)]).toEqual(['Gold', 'Silver']);
    expect((await detail(inside.id)).level).toEqual({ id: gold.id, name: 'Gold', colour: 'AMBER', held_until: at(last + 30 * DAY).replace('Z', '000Z') });

    // Extended by a later bill that still meets the limit, not by one that does not.
    const more = await buyer(x => [{ customer: x, at: at(last - 20 * DAY), total: '20000.00' }, { customer: x, at: at(last), total: '1.00' }]);
    expect((await detail(more.id)).level.held_until).toBe(at(last + 30 * DAY).replace('Z', '000Z'));
    // At `last - 31 days` Gold was met; the small bill 31 days later meets nothing.
    const fallen = await buyer(x => [{ customer: x, at: at(last - 28 * DAY), total: '20000.00' }, { customer: x, at: at(last - 28 * DAY + 30 * DAY + 1), total: '1.00' }]
      .filter(row => Date.parse(row.at) < Date.now()));
    expect((await detail(fallen.id)).level.held_until).toBe(at(last + 2 * DAY).replace('Z', '000Z'));

    // Gold of 20 days ago is over 30 days after; Silver, met again later, is still there.
    const falls = await buyer(x => [{ customer: x, at: at(Date.now() - 31 * DAY - 9 * DAY), total: '12000.00' }, { customer: x, at: at(Date.now() - 31 * DAY), total: '8000.00' },
      { customer: x, at: at(Date.now() - 5 * DAY), total: '2000.00' }]);
    expect(await levelName(falls.id)).toBe('Silver');
  }, 60_000);

  it('is there one second before its end and gone after it', async () => {
    const { id } = await buyer(x => [{ customer: x, at: ago(30 * DAY - 4000), total: '20000.00' }]);
    const before = (await detail(id)).level;
    expect(before.name).toBe('Gold');
    const left = Date.parse(before.held_until) - Date.now();
    await sleep(Math.max(0, left - 1000));
    expect(await levelName(id)).toBe('Gold');
    await sleep(1500);
    expect(await levelName(id)).toBeNull();
    expect((await list('Manager', 'level=none&limit=500')).map(row => row.id)).toContain(id);
  }, 30_000);
});

describe('AC-5: what counts', () => {
  const spend = async (id: string) => (await detail(id)).figures.spend;

  it('through the real routes: discount, tax, delivery charge, credit, part and full refund, cancel, unpaid, dine-in on credit', async () => {
    const buy = (id: string, lines: unknown[] = f.burger(), total = '850.00') => f.takeaway(lines, total, m.counter2, { customer_id: id });
    const refund = async (bill: Json, amount: string, left: string) => {
      const response = await h.call('Manager', 'POST', `/api/pos/bills/${bill.id}/refunds`,
        { parts: [{ payment_id: bill.payments[0].id, amount, payout_kind: 'CASH' }], reason: 'Returned', expected_refundable: left }, { 'idempotency-key': key() });
      expect([response.statusCode, response.statusCode === 201 ? '' : response.body]).toEqual([201, '']);
    };
    const cancel = (order: Json, body: Json) => h.ok('Manager', 'POST', `/api/pos/orders/${order.id}/cancellations`, { reason: 'Not wanted', ...body }, 201, { 'idempotency-key': key() });
    const pay = async (order: Json, total: string) => { expect((await f.payLater('Manager', order.id, f.payment(total, [f.cash(total)]))).statusCode).toBe(201); };

    const refunded = await customer();
    const { bill } = await f.paid('Manager', buy(refunded.id), f.payment('850.00', [f.cash('850.00')]));
    expect([await spend(refunded.id), (await detail(refunded.id)).figures.order_count]).toEqual(['850.00', 1]);
    await refund(bill, '100', '850');
    expect(await spend(refunded.id)).toBe('750.00');
    await patchLevel(silver.id, { min_orders: 1, min_spend: '0' });
    expect(await levelName(refunded.id)).toBe('Silver');
    await refund(bill, '750', '750');
    expect([await spend(refunded.id), await levelName(refunded.id), (await detail(refunded.id)).figures.order_count]).toEqual(['0.00', null, 1]);

    const unpaid = await customer();
    const order = await f.send('Manager', buy(unpaid.id));
    expect((await detail(unpaid.id)).figures).toMatchObject({ order_count: 1, spend: '0.00' });
    expect(await levelName(unpaid.id)).toBeNull();
    await h.ok('Manager', 'POST', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '50', reason: 'Regular', expected_amount: '50' }, 201, { 'idempotency-key': key() });
    await pay(order, '800.00');
    expect([await spend(unpaid.id), await levelName(unpaid.id)]).toEqual(['800.00', 'Silver']);
    await patchLevel(silver.id, { min_orders: 8, min_spend: '10000' });

    const cancelled = await customer();
    const whole = await f.send('Manager', buy(cancelled.id));
    await cancel(whole, { scope: 'ORDER', expected_amount: '850' });
    expect((await detail(cancelled.id)).figures).toEqual({ order_count: 0, last_order_at: null, spend: '0.00' });
    const part = await f.send('Manager', buy(cancelled.id, f.burger(2), '1700.00'));
    await cancel(part, { scope: 'LINES', lines: [{ line_id: part.lines[0].id, quantity: 1 }], expected_amount: '850' });
    await pay(part, '850.00');
    expect((await detail(cancelled.id)).figures).toMatchObject({ order_count: 1, spend: '850.00' });

    // On credit it counts when billed; a dine-in order has no customer, also when he takes it on credit.
    const debtor = await customer({ credit_allowed: true, credit_limit: '5000' });
    await f.paid('Manager', buy(debtor.id), f.payment('850.00', [f.credit('850.00', debtor.id)]));
    expect(await spend(debtor.id)).toBe('850.00');
    await f.paid('Manager', f.dineIn(f.burger(), '850.00', m.counter2), f.payment('850.00', [f.credit('850.00', debtor.id)]));
    expect((await detail(debtor.id)).figures).toMatchObject({ order_count: 1, spend: '850.00' });

    // Tax and delivery charge are part of the bill; the rider's money counts when he hands it over.
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '10', label: 'GST' }, receipt_header: null, receipt_footer: null });
    const eater = await customer();
    const area = await h.deliveryAreaFixture('150');
    const delivery = await f.send('Manager', { ...f.delivery(f.burger(), '850.00', m.counter2), customer_id: eater.id, ...area.fields });
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
    const handed = (await h.ok('Manager', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: [delivery.id], confirm_not_ready: true }, 201, { 'idempotency-key': key() })).json();
    expect((await detail(eater.id)).figures).toMatchObject({ order_count: 1, spend: '0.00' });
    const due = String(handed.slip.handovers[0].due ?? handed.slip.handovers[0].bill_total ?? handed.slip.handovers[0].amount_due);
    await h.ok('Manager', 'POST', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handed.slip.handovers[0].id }], change_slip_ids: [], expected_total: due }, 201, { 'idempotency-key': key() });
    const paid = (await h.admin.query('SELECT total::text, tax_amount::text AS tax, delivery_charge::text AS charge FROM pos_bill WHERE order_id = $1', [delivery.id])).rows[0];
    expect([Number(paid.tax) > 0, paid.charge]).toEqual([true, '150.00']);
    expect(await spend(eater.id)).toBe(paid.total);
    await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: null, receipt_header: null, receipt_footer: null });
  }, 90_000);

  it('another branch\'s bill counts for nothing here, and its levels and customers are not seen', async () => {
    const { id } = await buyer(x => bills(x, 20, '5000.00').map(row => ({ ...row, branch: 'branch-other' })));
    expect(await detail(id)).toMatchObject({ level: null, figures: { order_count: 0, spend: '0.00' } });
    expect((await list('Manager', 'sort=spend&figures=true&limit=1'))[0]!.id).not.toBe(id);
    expect(await status('Other', 'GET', `/api/pos/customers/${id}`)).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await status('Other', 'PATCH', `/api/pos/customer-levels/${gold.id}`, { rank: 9 })).toEqual([404, 'CUSTOMER_LEVEL_NOT_FOUND']);
    expect(await status('Other', 'GET', `/api/pos/customers?level=${gold.id}`)).toEqual([400, 'CUSTOMER_LEVEL_INVALID']);
    expect(await status('Other', 'POST', '/api/pos/customers/group', { customer_ids: [id], group_id: null })).toEqual([404, 'CUSTOMER_NOT_FOUND']);
  });
});

describe('AC-6: the statement against a plain replay', () => {
  it('80 customers with random bills over 80 days, with refunds, cancels and unpaid orders: no difference', async () => {
    const bronze = (await h.ok('Manager', 'POST', '/api/pos/customer-levels',
      { name: 'Bronze', colour: 'BLUE', rank: 3, min_spend: '0', min_orders: 5, window_days: 3, hold_days: 45 })).json() as Json;
    const made: OldOrder[] = [];
    const people: string[] = [];
    let seed = 94;
    const random = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
    for (let i = 0; i < 80; i += 1) {
      const { id } = await customer();
      people.push(id);
      const count = Math.floor(random() ** 2 * 60);
      for (let j = 0; j < count; j += 1) {
        const total = Math.floor(random() * 300_000) / 100;
        const refunds = random() < 0.15 ? (random() < 0.5 ? [total] : [total / 4, total / 2]).map(x => x.toFixed(2)).filter(x => x !== '0.00') : [];
        made.push({ customer: id, at: ago(Math.floor(random() * 80 * DAY)), total: total.toFixed(2), refunds, cancelled: random() < 0.05, unpaid: random() < 0.05 });
      }
    }
    await oldOrders(made);
    const levels = await get('Manager', '/api/pos/customer-levels?active=true') as Json[];
    expect(levels.map(level => level.name)).toEqual(['Bronze', 'Gold', 'Silver']);
    const paisa = (text: string) => Math.round(Number(text) * 100);
    const now = Date.now();
    const replay = (id: string): [string, string] | null => {
      const counting = made.filter(row => row.customer === id && !row.cancelled && !row.unpaid)
        .map(row => ({ at: Date.parse(row.at), net: paisa(row.total!) - row.refunds!.reduce((sum, x) => sum + paisa(x), 0) })).filter(row => row.net > 0);
      for (const level of levels) {
        let until = 0;
        for (const bill of counting) {
          const window = counting.filter(row => row.at <= bill.at && row.at >= bill.at - level.window_days * DAY);
          const sum = window.reduce((total, row) => total + row.net, 0);
          if ((paisa(level.min_spend) > 0 && sum >= paisa(level.min_spend)) || (level.min_orders > 0 && window.length >= level.min_orders)) until = Math.max(until, bill.at + level.hold_days * DAY);
        }
        if (until > now) return [level.name, new Date(until).toISOString().replace('Z', '000Z')];
      }
      return null;
    };
    const expected = people.map(replay);
    const actual: ([string, string] | null)[] = [];
    for (const id of people) {
      const { level } = await detail(id);
      actual.push(level && [level.name, level.held_until]);
    }
    expect(actual).toEqual(expected);
    // The test means something: every level is held, and somebody holds none.
    expect(new Set(expected.map(x => x?.[0] ?? null))).toEqual(new Set(['Bronze', 'Gold', 'Silver', null]));
    // The whole list, its filter and the counts agree with the single reads.
    const all = new Map((await list('Manager', 'figures=true&limit=500')).map(row => [row.id, row.level?.name ?? null]));
    expect(people.map(id => all.get(id))).toEqual(expected.map(x => x?.[0] ?? null));
    for (const level of levels) {
      const ids = (await list('Manager', `level=${level.id}&limit=500`)).map(row => row.id);
      expect(ids).toHaveLength(level.customer_count);
      expect(ids.sort()).toEqual([...all].filter(([, name]) => name === level.name).map(([id]) => id).sort());
    }
    await patchLevel(bronze.id, { active: false });
  }, 120_000);
});

describe('AC-7: the setup of levels', () => {
  const body = (extra: Json = {}) => ({ name: uniq('Level'), colour: 'GREEN', rank: 50, min_spend: '99999999', min_orders: 0, window_days: 30, hold_days: 30, ...extra });

  it('changed limits show at once in list, Counter and counts, with an audit row; same values write nothing', async () => {
    const { id, name } = await buyer(x => bills(x, 1, '5000.00'));
    const counter = async () => (await get('Cashier', `/api/pos/customers/lookup?q=${encodeURIComponent(name)}`)).items[0] as Json;
    expect([await levelName(id), (await counter()).level]).toEqual([null, null]);
    const count = (await levelRow('Silver')).customer_count as number;
    const audits = (await menuAudits(silver.id)).length;
    const changed = await patchLevel(silver.id, { min_spend: '5000' });
    expect(changed).toMatchObject({ min_spend: '5000.00', name: 'Silver' });
    expect(changed.customer_count).toBeGreaterThan(count);
    expect((await counter()).level).toEqual({ name: 'Silver', colour: 'GREY' });
    expect((await list('Cashier', `figures=true&search=${encodeURIComponent(name)}`))[0]).toMatchObject({ level: { id: silver.id, name: 'Silver', colour: 'GREY' } });
    await patchLevel(silver.id, { min_spend: '5000', colour: 'GREY' });
    const rows = await menuAudits(silver.id);
    expect(rows).toHaveLength(audits + 1);
    expect(rows.at(-1)).toMatchObject({ action: 'UPDATE', entity_type: 'CUSTOMER_LEVEL', menu_version: null, before_data: { min_spend: '10000.00' }, after_data: { min_spend: '5000.00' } });
    await patchLevel(silver.id, { active: false });
    expect([await levelName(id), (await levelRow('Silver')).customer_count]).toEqual([null, 0]);
    expect(await status('Manager', 'GET', `/api/pos/customers?level=${silver.id}`)).toEqual([400, 'CUSTOMER_LEVEL_INVALID']);
    expect((await get('Cashier', '/api/pos/customer-labels')).levels).toEqual([{ id: gold.id, name: 'Gold', colour: 'AMBER' }]);
    await patchLevel(silver.id, { active: true, min_spend: '10000' });
  });

  it('a used name or rank is refused, also at the same moment; at most 10 active', async () => {
    expect(await status('Manager', 'POST', '/api/pos/customer-levels', body({ name: ' gold ' }))).toEqual([409, 'DUPLICATE_CUSTOMER_LEVEL_NAME']);
    expect(await status('Manager', 'POST', '/api/pos/customer-levels', body({ rank: 2 }))).toEqual([409, 'DUPLICATE_CUSTOMER_LEVEL_RANK']);
    const name = uniq('Race');
    const race = await Promise.all([51, 52, 53].map(rank => h.call('Manager', 'POST', '/api/pos/customer-levels', body({ name, rank }))));
    expect(race.map(r => r.statusCode).sort()).toEqual([201, 409, 409]);
    const ranks = await Promise.all([1, 2, 3].map(() => h.call('Manager', 'POST', '/api/pos/customer-levels', body({ rank: 60 }))));
    expect(ranks.map(r => r.json().error ?? 'ok').sort()).toEqual(['DUPLICATE_CUSTOMER_LEVEL_RANK', 'DUPLICATE_CUSTOMER_LEVEL_RANK', 'ok']);
    // 4 active now; 7 more at once: only 6 fit.
    const many = await Promise.all([70, 71, 72, 73, 74, 75, 76].map(rank => h.call('Manager', 'POST', '/api/pos/customer-levels', body({ rank }))));
    expect(many.map(r => r.json().error ?? 'ok').sort()).toEqual(['CUSTOMER_LEVEL_LIMIT', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    const off = (await get('Manager', '/api/pos/customer-levels') as Json[]).filter(row => row.rank >= 50);
    for (const row of off) await patchLevel(row.id, { active: false });
    // Switched off, a rank is free again; switched on, it is checked.
    const taken = (await h.ok('Manager', 'POST', '/api/pos/customer-levels', body({ rank: 70 }))).json() as Json;
    expect(await status('Manager', 'PATCH', `/api/pos/customer-levels/${off.find(row => row.rank === 70)!.id}`, { active: true })).toEqual([409, 'DUPLICATE_CUSTOMER_LEVEL_RANK']);
    await patchLevel(taken.id, { active: false });
    // Pages of the list: highest rank first, no gap, no double.
    const whole = (await get('Manager', '/api/pos/customer-levels') as Json[]).map(row => row.id);
    const paged: string[] = [];
    for (let cursor = ''; ;) {
      const page = await h.ok('Manager', 'GET', `/api/pos/customer-levels?limit=2${cursor && `&cursor=${cursor}`}`);
      paged.push(...page.json().map((row: Json) => row.id));
      cursor = String(page.headers['x-next-cursor'] ?? '');
      if (!cursor) break;
    }
    expect(paged).toEqual(whole);
  }, 60_000);
});

describe('AC-8: groups', () => {
  const newGroup = async (name = uniq('Group')) => (await h.ok('Manager', 'POST', '/api/pos/customer-groups', { name })).json() as Json;
  const give = async (ids: string[], group: string | null) => (await h.ok('Manager', 'POST', '/api/pos/customers/group', { customer_ids: ids, group_id: group }, 200)).json();

  it('set, moved and removed, one audit row per change; an edit of the customer keeps it', async () => {
    const office = await newGroup();
    const family = await newGroup();
    expect(Object.keys(office).sort()).toEqual(['active', 'created_at', 'customer_count', 'id', 'name', 'sort_order', 'updated_at']);
    expect(await status('Manager', 'POST', '/api/pos/customer-groups', { name: office.name.toUpperCase() })).toEqual([409, 'DUPLICATE_CUSTOMER_GROUP_NAME']);
    const a = await customer();
    const b = await customer();
    expect(a.group).toBeNull();
    expect(await give([a.id, b.id, a.id], office.id)).toEqual({ changed: 2 });
    expect(await give([a.id, b.id], office.id)).toEqual({ changed: 0 });
    expect(await give([a.id], family.id)).toEqual({ changed: 1 });
    expect((await moneyAudits(a.id)).map(row => [row.before_data, row.after_data, row.actor_id])).toEqual([
      [{ group_id: null, group_name: null }, { group_id: office.id, group_name: office.name }, h.users.Manager!.id],
      [{ group_id: office.id, group_name: office.name }, { group_id: family.id, group_name: family.name }, h.users.Manager!.id],
    ]);
    expect((await get('Manager', '/api/pos/customer-groups') as Json[]).filter(row => [office.id, family.id].includes(row.id)).map(row => row.customer_count)).toEqual([1, 1]);
    const edited = (await h.ok('Manager', 'PATCH', `/api/pos/customers/${a.id}`, { city: 'Lahore' })).json();
    expect(edited.group).toEqual({ id: family.id, name: family.name });

    // Switched off: shown nowhere, chosen by nobody, still there; an edit neither needs it nor loses it; back when on again.
    await h.ok('Manager', 'PATCH', `/api/pos/customer-groups/${family.id}`, { active: false });
    expect((await h.ok('Manager', 'PATCH', `/api/pos/customers/${a.id}`, { city: 'Multan' })).json().group).toBeNull();
    expect((await get('Cashier', `/api/pos/customers/lookup?q=${encodeURIComponent(a.name)}`)).items[0].group_name).toBeNull();
    expect((await get('Cashier', '/api/pos/customer-labels')).groups.map((g: Json) => g.id)).not.toContain(family.id);
    expect((await list('Manager', `group=none&search=${encodeURIComponent(a.name)}`)).map(row => row.id)).toEqual([a.id]);
    expect(await status('Manager', 'POST', '/api/pos/customers/group', { customer_ids: [b.id], group_id: family.id })).toEqual([400, 'CUSTOMER_GROUP_INVALID']);
    expect(await status('Manager', 'GET', `/api/pos/customers?group=${family.id}`)).toEqual([400, 'CUSTOMER_GROUP_INVALID']);
    expect((await get('Manager', '/api/pos/customer-groups') as Json[]).find(row => row.id === family.id)).toMatchObject({ active: false, customer_count: 1 });
    await h.ok('Manager', 'PATCH', `/api/pos/customer-groups/${family.id}`, { active: true });
    expect((await detail(a.id)).group).toEqual({ id: family.id, name: family.name });
    expect((await get('Cashier', `/api/pos/customers/lookup?q=${encodeURIComponent(a.name)}`)).items[0].group_name).toBe(family.name);
    expect((await list('Cashier', `group=${family.id}`)).map(row => row.id)).toEqual([a.id]);
    expect(await give([a.id, b.id], null)).toEqual({ changed: 2 });
    expect((await detail(a.id)).group).toBeNull();
    expect((await menuAudits(family.id)).map(row => [row.entity_type, row.action, row.menu_version])).toEqual([
      ['CUSTOMER_GROUP', 'CREATE', null], ['CUSTOMER_GROUP', 'UPDATE', null], ['CUSTOMER_GROUP', 'UPDATE', null]]);
    expect(await status('Other', 'PATCH', `/api/pos/customer-groups/${family.id}`, { name: 'Mine' })).toEqual([404, 'CUSTOMER_GROUP_NOT_FOUND']);
  });

  it('200 at once, all or nothing, also when two people do it together', async () => {
    const group = await newGroup();
    const second = await newGroup();
    const tag = uniq('Bulk');
    const ids = (await h.admin.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by)
      SELECT gen_random_uuid(), $1, $2 || ' ' || n, '0399' || lpad(n::text, 7, '0'), $3 FROM generate_series(1, 200) n RETURNING id`,
    [BRANCH, tag, h.users.Owner!.id])).rows.map(row => row.id as string);
    expect(await status('Manager', 'POST', '/api/pos/customers/group', { customer_ids: [...ids.slice(1), randomUUID()], group_id: group.id })).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    const theirs = (await h.ok('Other', 'POST', '/api/pos/customers', { name: 'Theirs', phone: '0300 9999999', credit_allowed: false, credit_limit: '0' })).json().id as string;
    expect(await status('Manager', 'POST', '/api/pos/customers/group', { customer_ids: [ids[0], theirs], group_id: group.id })).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    expect(await list('Manager', `group=${group.id}`)).toEqual([]);
    const both = await Promise.all([give(ids, group.id), give([...ids].reverse(), second.id)]);
    expect(both).toEqual([{ changed: 200 }, { changed: 200 }]);
    const holders = await Promise.all([group, second].map(async g => (await list('Manager', `group=${g.id}&limit=500`)).length));
    expect(holders.sort()).toEqual([0, 200]);
    expect(await h.count(`SELECT count(*) AS n FROM pos_money_audit WHERE entity_type = 'CUSTOMER' AND entity_id = ANY($1::uuid[])`, [ids])).toBe(400);
    expect(await status('Manager', 'POST', '/api/pos/customers/group', { customer_ids: [...ids, randomUUID()], group_id: null })).toEqual([400, 'VALIDATION_ERROR']);
  }, 60_000);

  it('switched off and given at the same moment: the second waits for the first, so a switched-off group is never given', async () => {
    const { id } = await customer();
    /** Runs `work` while a transaction of the schema owner has done `sql`; commits it once `work` waits for it (or after 2 s). */
    const during = async <T>(sql: string, params: unknown[], work: () => Promise<T>, whileOpen: () => Promise<void> = async () => {}): Promise<T> => {
      const client = await h.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql, params);
        const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const answer = work();
        for (let i = 0; i < 80; i += 1) {
          if (await h.count('SELECT count(*) AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid]) > 0) break;
          await sleep(25);
        }
        await whileOpen();
        await client.query('COMMIT');
        return await answer;
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    const giveIt = (group: string) => status('Manager', 'POST', '/api/pos/customers/group', { customer_ids: [id], group_id: group });

    // The switch-off first, not yet committed: giving waits, then finds the group off.
    const closing = await newGroup();
    expect(await during('UPDATE pos_customer_group SET active = false WHERE id = $1', [closing.id], () => giveIt(closing.id))).toEqual([400, 'CUSTOMER_GROUP_INVALID']);
    expect((await h.admin.query('SELECT group_id FROM pos_customer WHERE id = $1', [id])).rows).toEqual([{ group_id: null }]);

    // Giving first (it holds the group and waits for the customer): the switch-off waits until it is given.
    const open = await newGroup();
    let off: Promise<unknown> = Promise.resolve();
    const active = async () => (await h.admin.query('SELECT active FROM pos_customer_group WHERE id = $1', [open.id])).rows[0].active;
    expect(await during('SELECT 1 FROM pos_customer WHERE id = $1 FOR UPDATE', [id], () => giveIt(open.id), async () => {
      off = h.ok('Manager', 'PATCH', `/api/pos/customer-groups/${open.id}`, { active: false });
      await sleep(500);
      expect(await active()).toBe(true);
    })).toEqual([200, undefined]);
    await off;
    expect(await active()).toBe(false);
  }, 30_000);
});

describe('AC-9: filters, sort and pages', () => {
  it('month and 30-day edges; order_count is the Counter\'s; each filter with search', async () => {
    const tag = `t${randomUUID().slice(0, 8)}`; // a letter first: digits alone are searched as a phone
    const search = `search=${tag}`;
    const named = (name: string, rows: (id: string) => OldOrder[] = () => []) => buyer(rows, { name: `${name} ${tag}` });
    const old = await named('Old', x => [{ customer: x, at: ago(30 * DAY + 60_000), total: '900.00' }, { customer: x, at: ago(1000), cancelled: true }]);
    const seen = await named('Seen', x => [{ customer: x, at: ago(40 * DAY) }, { customer: x, at: ago(30 * DAY - 600_000), unpaid: true }]);
    const never = await named('Never');
    const ids = async (query: string) => (await list('Manager', `${query}&${search}`)).map(row => row.id);
    expect(await ids('who=NOT_SEEN_30')).toEqual([old.id]);
    expect(await ids('who=NOT_SEEN_30&figures=true&level=none')).toEqual([old.id]);
    for (const [row, count] of [[old, 1], [seen, 2], [never, 0]] as const) {
      const [listed] = await list('Manager', `figures=true&search=${encodeURIComponent(row.name)}`);
      const counter = (await get('Cashier', `/api/pos/customers/lookup?q=${encodeURIComponent(row.name)}`)).items[0];
      expect([listed!.figures.order_count, listed!.figures.last_order_at]).toEqual([count, counter.stats.last_order_at]);
      expect(counter.stats.order_count).toBe(count);
    }
    // The first moment of this month in Karachi (UTC+5): new; one millisecond before: not.
    const first = new Date(`${karachiToday().slice(0, 7)}-01T00:00:00.000+05:00`);
    const born = (id: string, at: Date) => h.admin.query(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE pos_customer SET created_at = '${at.toISOString()}' WHERE id = '${id}'; COMMIT`);
    await born(old.id, first);
    await born(seen.id, new Date(first.getTime() - 1));
    expect(await ids('who=NEW_THIS_MONTH')).toEqual([never.id, old.id]);
    expect(await ids('who=NEW_THIS_MONTH&sort=orders')).toEqual([old.id, never.id]);
    expect(await ids('sort=spend')).toEqual([old.id, seen.id, never.id]);
    expect(await ids('active=false')).toEqual([]);
  });

  it('pages of every sort have no gap and no double; a cursor of another sort is refused', async () => {
    const pages = async (query: string, limit: number) => {
      const ids: string[] = [];
      for (let cursor = ''; ;) {
        const page = await h.ok('Manager', 'GET', `/api/pos/customers?${query}&limit=${limit}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
        ids.push(...page.json().map((row: Json) => row.id));
        cursor = String(page.headers['x-next-cursor'] ?? '');
        if (!cursor) return ids;
      }
    };
    const total = await h.count('SELECT count(*) AS n FROM pos_customer WHERE branch_id = $1', [BRANCH]);
    for (const query of ['sort=name', 'sort=name&figures=true', 'sort=orders', 'sort=spend&figures=true', 'sort=orders&level=none']) {
      const paged = await pages(query, 47);
      expect(new Set(paged).size).toBe(paged.length);
      if (!query.includes('level')) expect(paged).toHaveLength(total);
      expect(paged).toEqual(await pages(query, 500));
    }
    const rows = await list('Manager', 'sort=spend&figures=true&limit=100');
    const values = rows.map(row => Number(row.figures.spend));
    expect(values).toEqual([...values].sort((x, y) => y - x));
    const cursorOf = async (query: string) => encodeURIComponent(String((await h.ok('Manager', 'GET', `/api/pos/customers?${query}&limit=2`)).headers['x-next-cursor']));
    const cursors = { name: await cursorOf('sort=name'), spend: await cursorOf('sort=spend'), orders: await cursorOf('sort=orders') };
    for (const [of, cursor] of Object.entries(cursors)) {
      for (const sort of ['name', 'spend', 'orders']) {
        const response = await h.call('Manager', 'GET', `/api/pos/customers?sort=${sort}&cursor=${cursor}`);
        expect([of, sort, response.statusCode]).toEqual([of, sort, of === sort ? 200 : 400]);
      }
    }
  }, 60_000);
});

describe('AC-10, AC-11: rights and the file', () => {
  it('the Cashier gets no spend in any answer and no write; the Manager no file until ticked; a department screen nothing', async () => {
    const { id, name } = await buyer(x => bills(x, 2, '10000.00'));
    const answers = await Promise.all([
      get('Cashier', `/api/pos/customers?figures=true&search=${encodeURIComponent(name)}`), get('Cashier', `/api/pos/customers/${id}`),
      get('Cashier', `/api/pos/customers/lookup?q=${encodeURIComponent(name)}`), get('Cashier', '/api/pos/customer-labels'), get('Cashier', '/api/pos/customers?sort=orders&figures=true'),
    ]);
    expect(JSON.stringify(answers)).not.toContain('spend');
    expect(answers[0][0]).toMatchObject({ level: { name: 'Gold' }, figures: { order_count: 2 } });
    const labels = '/api/pos/customer-levels';
    for (const [method, url, body] of [
      ['GET', '/api/pos/customers?sort=spend', undefined], ['POST', '/api/pos/customers/group', { customer_ids: [id], group_id: null }], ['GET', labels, undefined],
      ['POST', labels, {}], ['PATCH', `${labels}/${gold.id}`, { rank: 3 }], ['GET', '/api/pos/customer-groups', undefined], ['POST', '/api/pos/customer-groups', { name: 'X' }],
      ['PATCH', `/api/pos/customer-groups/${id}`, { name: 'X' }], ['GET', '/api/pos/customers.csv', undefined],
    ] as const) expect([url, (await h.call('Cashier', method, url, body)).statusCode]).toEqual([url, 403]);
    for (const url of ['/api/pos/customers', '/api/pos/customer-labels', labels, '/api/pos/customers.csv']) expect([url, (await h.call('Screen', 'GET', url)).statusCode]).toEqual([url, 403]);
    expect((await h.call('Manager', 'GET', '/api/pos/customers.csv')).statusCode).toBe(403);
    // Ticked for a person; it does not work without the right to manage customers.
    await h.addUser('Exporter', 'MANAGER', { overrides: [['customer.export', 'GRANT']] });
    expect((await h.call('Exporter', 'GET', '/api/pos/customers.csv')).statusCode).toBe(200);
    await h.addUser('CashExport', 'CASHIER', { overrides: [['customer.export', 'GRANT']] });
    expect((await h.call('CashExport', 'GET', '/api/pos/customers.csv')).statusCode).toBe(403);
  });

  it('the file: the rows of the list, safe cells, only the agreed columns; the log names nobody', async () => {
    const tag = `t${randomUUID().slice(0, 8)}`;
    const group = (await h.ok('Manager', 'POST', '/api/pos/customer-groups', { name: `Office ${tag}` })).json() as Json;
    const one = await buyer(x => bills(x, 1, '20000.00'), { name: `=SUM(1,2) ${tag}`, phone: '+92 311 5550001', email: 'secret@example.pk', note: 'Private note' });
    const two = await buyer(x => bills(x, 2, '100.00'), { name: `Two ${tag}`, phone: '0311 5550002' });
    await h.ok('Manager', 'POST', '/api/pos/customers/group', { customer_ids: [one.id], group_id: group.id }, 200);
    // Everything the app logs for this one request, read at the logger's own stream (the request's child loggers share it).
    const log = h.app.log as unknown as Record<symbol, { write: (line: string) => unknown }>;
    const streamKey = (function find(object: object): symbol {
      return Object.getOwnPropertySymbols(object).find(symbol => symbol.description === 'pino.stream') ?? find(Object.getPrototypeOf(object));
    })(log);
    const logged: string[] = [];
    const spy = vi.spyOn(log[streamKey]!, 'write').mockImplementation(line => { logged.push(line); return true; });
    const response = await h.call('Owner', 'GET', `/api/pos/customers.csv?search=${tag}&sort=spend&figures=true`);
    await sleep(100); // "request completed" is written after the answer
    spy.mockRestore();
    expect([response.statusCode, response.headers['content-type'], response.headers['content-disposition']])
      .toEqual([200, 'text/csv; charset=utf-8', 'attachment; filename="customers.csv"']);
    const [head, first, second, end] = response.body.split('\r\n');
    expect(head).toBe('\ufeffname,phone,type,group,level,orders,spend,last_order,customer_since,active');
    expect(first).toMatch(new RegExp(`^"'=SUM\\(1,2\\) ${tag}",'\\+92 311 5550001,INDIVIDUAL,Office ${tag},Gold,1,20000\\.00,\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d,\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d,true$`));
    expect(second).toMatch(new RegExp(`^Two ${tag},0311 5550002,INDIVIDUAL,,,2,200\\.00,`));
    expect(end).toBe('');
    expect(response.body).not.toMatch(/secret|Private/);
    expect((await list('Owner', `search=${tag}&sort=spend`)).map(row => row.id)).toEqual([one.id, two.id]);
    expect(logged).toEqual([expect.stringContaining('CUSTOMERS_EXPORTED')]);
    expect(JSON.parse(logged[0]!)).toMatchObject({ msg: 'CUSTOMERS_EXPORTED', userId: h.users.Owner!.id, rows: 2, filters: { sort: 'spend', searched: true } });
    for (const line of logged) expect(line).not.toMatch(new RegExp(`${tag}|5550001|5550002`));
    // No page limit: every customer of the branch, in the order of the list.
    const all = (await h.ok('Owner', 'GET', '/api/pos/customers.csv')).body.trimEnd().split('\r\n');
    expect(all).toHaveLength(1 + await h.count('SELECT count(*) AS n FROM pos_customer WHERE branch_id = $1', [BRANCH]));
    expect(await status('Owner', 'GET', `/api/pos/customers.csv?group=${randomUUID()}`)).toEqual([400, 'CUSTOMER_GROUP_INVALID']);
  });
});

describe('AC-1: only labels', () => {
  it('a Gold customer pays what everybody pays; labels, limits and reads change no money row', async () => {
    const rich = await buyer(x => bills(x, 1, '50000.00'));
    const plain = await customer();
    const buy = (id: string) => f.paid('Cashier', f.takeaway([ITEM(m.mango.size, 2, '600.00')], '600.00', m.counter, { customer_id: id }), f.payment('600.00', [f.cash('600.00')]));
    const same = ({ bill }: Json) => ({ ...bill, id: 0, bill_number: 0, bill_label: '', order_id: 0, order_number: 0, token_no: 0, paid_at: 0, payments: bill.payments.map((p: Json) => ({ ...p, id: 0 })) });
    expect(await levelName(rich.id)).toBe('Gold');
    expect(same(await buy(rich.id))).toEqual(same(await buy(plain.id)));
    const state = async () => (await h.admin.query(`SELECT ${['pos_order', 'pos_bill', 'pos_payment', 'pos_refund', 'pos_customer_ledger', 'pos_cash_entry', 'menu_item_size']
      .map(table => `(SELECT md5(string_agg(t::text, '|' ORDER BY t.id)) FROM ${table} t) AS ${table}`).join(', ')},
      (SELECT md5(string_agg(concat_ws(',', c.id, c.credit_allowed, c.credit_limit, c.blacklisted, c.name, c.phone, c.active), '|' ORDER BY c.id)) FROM pos_customer c) AS credit`)).rows[0];
    const before = await state();
    const group = (await h.ok('Manager', 'POST', '/api/pos/customer-groups', { name: uniq('Label') })).json().id as string;
    await h.ok('Manager', 'POST', '/api/pos/customers/group', { customer_ids: [rich.id, plain.id], group_id: group }, 200);
    await patchLevel(gold.id, { min_spend: '1' });
    expect(await levelName(plain.id)).toBe('Gold');
    await patchLevel(gold.id, { min_spend: '20000' });
    await list('Manager', 'figures=true&sort=spend');
    expect(await state()).toEqual(before);
  });
});

describe('AC-13: the migration', () => {
  const url = process.env.TEST_DATABASE_URL!;
  const MIGRATION = '202612310660_pos_customer_groups_levels';
  /** The migration right before this one: its shape is what one Down of 9.4 must give back. */
  const BEFORE = '202612310650_identity_dashboard_permissions';
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const schema = `mahir94mig_${suffix}`;
  const role = `mahir94mig_app_${suffix}`;
  const db = new Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 2 });
  const app = new Pool({ connectionString: url, options: `-c search_path=${schema} -c role=${role}`, max: 2 });
  const owner = randomUUID();
  beforeAll(async () => { await db.query(`CREATE SCHEMA ${schema}`); });
  afterAll(async () => {
    await app.end();
    await db.query(`DROP SCHEMA ${schema} CASCADE`);
    await db.query(`DROP OWNED BY ${role}`);
    await db.query(`DROP ROLE ${role}`);
    await db.end();
  });
  /** Tables, columns, checks, indexes, triggers and functions of the schema. */
  const shape = async () => (await db.query(`SELECT
    (SELECT string_agg(table_name || '.' || column_name || ':' || data_type, ',' ORDER BY table_name, ordinal_position) FROM information_schema.columns WHERE table_schema = $1) AS columns,
    (SELECT string_agg(conrelid::regclass || ':' || conname || ':' || pg_get_constraintdef(oid), ',' ORDER BY conrelid::regclass::text, conname) FROM pg_constraint WHERE connamespace = $1::regnamespace) AS constraints,
    (SELECT string_agg(indexdef, ',' ORDER BY indexname) FROM pg_indexes WHERE schemaname = $1) AS indexes,
    (SELECT string_agg(tgrelid::regclass || ':' || tgname, ',' ORDER BY tgrelid::regclass::text, tgname) FROM pg_trigger JOIN pg_class c ON c.oid = tgrelid WHERE c.relnamespace = $1::regnamespace AND NOT tgisinternal) AS triggers,
    (SELECT string_agg(oid::regprocedure::text, ',' ORDER BY oid::regprocedure::text) FROM pg_proc WHERE pronamespace = $1::regnamespace) AS functions`, [schema])).rows[0];
  const levels = async () => (await db.query(`SELECT branch_id, name, colour, rank, min_spend::text AS s, min_orders AS o, window_days AS w, hold_days AS h, active
    FROM pos_customer_level ORDER BY branch_id, rank DESC`)).rows;
  const seeded = (branch: string) => [
    { branch_id: branch, name: 'Gold', colour: 'AMBER', rank: 2, s: '20000.00', o: 15, w: 30, h: 30, active: true },
    { branch_id: branch, name: 'Silver', colour: 'GREY', rank: 1, s: '10000.00', o: 8, w: 30, h: 30, active: true }];

  it('upgrade with users and customers of two branches: levels for both, nothing else changed; re-run no-op; Down / Up', async () => {
    // A fresh, empty database: no user yet, so no level; then the state before this slice, with people and a customer.
    await runAuthoritativeMigrate(url, schema);
    expect(await levels()).toEqual([]);
    await runAuthoritativeMigrateDownTo(url, schema, BEFORE);
    for (const [id, branch] of [[owner, 'b-1'], [randomUUID(), 'b-1'], [randomUUID(), 'b-2']]) {
      await db.query(`INSERT INTO app_user (id, username, display_name, role, branch_id, password_hash)
        VALUES ($1, $2, 'Person', 'OWNER', $3, 'scrypt$16384$8$1$c2FsdHNhbHRzYWx0c2FsdA==$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g=')`, [id, `u.${id!.slice(0, 8)}`, branch]);
    }
    await db.query(`INSERT INTO pos_customer (id, branch_id, name, phone, created_by) VALUES (gen_random_uuid(), 'b-1', 'Ali', '0300 1234567', $1)`, [owner]);
    const old = await shape();
    const person = async () => (await db.query(`SELECT to_jsonb(c) - '{group_id,allergy,preference,no_contact_via,no_contact_by,no_contact_at,birthday,special_day_1,special_day_1_name,special_day_2,special_day_2_name}'::text[] AS row FROM pos_customer c`)).rows;
    const ali = await person();
    await runAuthoritativeMigrate(url, schema);
    expect(await levels()).toEqual([...seeded('b-1'), ...seeded('b-2')]);
    expect(await person()).toEqual(ali);
    expect((await db.query('SELECT group_id FROM pos_customer')).rows).toEqual([{ group_id: null }]);
    expect((await db.query(`SELECT count(*)::int AS n FROM role_permission WHERE permission_code = 'customer.export'`)).rows[0].n).toBe(0);
    const upgraded = await shape();
    await runAuthoritativeMigrate(url, schema);
    expect([await shape(), await levels()]).toEqual([upgraded, [...seeded('b-1'), ...seeded('b-2')]]);
    // Untouched seed rows do not block the way back.
    await runAuthoritativeMigrateDownTo(url, schema, MIGRATION);
    await runAuthoritativeMigrateDown(url, schema);
    expect(await shape()).toEqual(old);
    await runAuthoritativeMigrate(url, schema);
    expect(await shape()).toEqual(upgraded);
  }, 180_000);

  it('the runtime role: reads, writes only its columns, no delete, no truncate, no seed', async () => {
    await db.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    await applyRuntimeGrants(db, role, schema);
    const id = randomUUID();
    await app.query(`INSERT INTO pos_customer_group (id, branch_id, name, sort_order) VALUES ($1, 'b-1', 'Office', 0)`, [id]);
    await app.query(`UPDATE pos_customer SET group_id = $1`, [id]);
    for (const sql of [`DELETE FROM pos_customer_group`, 'TRUNCATE pos_customer_group CASCADE', 'DELETE FROM pos_customer_level', 'TRUNCATE pos_customer_level',
      `SELECT pos_seed_customer_levels('b-3')`, `UPDATE pos_customer_level SET branch_id = 'b-3'`, `UPDATE pos_customer_group SET created_at = now()`,
      `UPDATE pos_customer_group SET branch_id = 'b-2'`]) {
      expect([sql, await app.query(sql).then(() => 'done', (error: { code: string }) => error.code)]).toEqual([sql, '42501']);
    }
    // The owner of the schema is stopped by the triggers, wrong rows by the checks.
    const refused: [string, string][] = [
      ['DELETE FROM pos_customer_level', 'P0001'], ['TRUNCATE pos_customer_level', 'P0001'], [`DELETE FROM pos_customer_group`, 'P0001'],
      [`UPDATE pos_customer_level SET branch_id = 'b-3'`, 'P0001'], ['UPDATE pos_customer_level SET min_spend = 0, min_orders = 0', '23514'],
      [`UPDATE pos_customer_level SET rank = 1 WHERE branch_id = 'b-1' AND rank = 2`, '23505'], [`UPDATE pos_customer_level SET colour = 'RED'`, '23514'],
      [`UPDATE pos_customer_level SET hold_days = 366`, '23514'], [`INSERT INTO pos_customer_group (id, branch_id, name) VALUES (gen_random_uuid(), 'b-1', ' OFFICE')`, '23514'],
      [`INSERT INTO pos_customer_group (id, branch_id, name) VALUES (gen_random_uuid(), 'b-1', 'OFFICE')`, '23505'],
      [`WITH g AS (SELECT 1) UPDATE pos_customer SET group_id = gen_random_uuid()`, '23503'],
    ];
    for (const [sql, code] of refused) expect([sql, await db.query(sql).then(() => 'done', (error: { code: string }) => error.code)]).toEqual([sql, code]);
    // Another branch's group does not fit a customer.
    const other = randomUUID();
    await db.query(`INSERT INTO pos_customer_group (id, branch_id, name) VALUES ($1, 'b-2', 'Theirs')`, [other]);
    await expect(app.query('UPDATE pos_customer SET group_id = $1', [other])).rejects.toMatchObject({ code: '23503' });
  }, 60_000);

  it('Down is refused with a group, and changes nothing', async () => {
    await runAuthoritativeMigrateDownTo(url, schema, MIGRATION);
    const before = await shape();
    await expect(runAuthoritativeMigrateDown(url, schema)).rejects.toThrow(/Rollback of slice 9\.4 refused/);
    expect(await shape()).toEqual(before);
    expect((await db.query('SELECT count(*)::int AS n FROM pos_customer_group')).rows[0].n).toBe(2);
  }, 60_000);
});
