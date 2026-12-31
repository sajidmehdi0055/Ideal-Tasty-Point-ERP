import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CrmWeek, ListCounts } from '../../src/pos/domain/crm-reports.js';
import { createHarness } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * CRM-5, the CRM reports, on real PostgreSQL through the real routes as the runtime role (docs/engineering/
 * crm-5-reports-contract.md, AC-1 to AC-5). Orders of the past are copies of one real order, written by the schema owner;
 * each part of this file has months of its own.
 */
const h = createHarness('crm5');
const f = pos3(h);
let m: Menu;
let pattern: string;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const BASE = '/api/pos/crm-reports';
const REPORTS = ['returning', 'top', 'calls', 'feedback', 'lists'];
const DAY = 86_400_000;
const get = async (url: string, who = 'Owner') => (await h.ok(who, 'GET', `${BASE}/${url}`)).json();
const outcome = async (who: string, url: string) => {
  const response = await h.call(who, 'GET', url);
  return [response.statusCode, response.json().error];
};
const lines = async (url: string) => (await h.ok('Owner', 'GET', `${BASE}/${url}`)).body.replace('\ufeff', '').trimEnd().split('\r\n');
let seq = 0;
const customer = (extra: Json = {}) => f.customer({ credit_allowed: false, credit_limit: '0', name: `Customer ${seq += 1}`, ...extra }) as Promise<Json>;
/** Past the guards, as the schema owner. */
async function asOwner(sql: string, params: unknown[] = []) {
  const client = await h.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role = replica');
    await client.query(sql, params);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
let copies = 0;
/** An unpaid order of `customer`, written at `at`. */
async function order(customerId: string, at: string, extra: Json = {}): Promise<string> {
  const id = randomUUID();
  copies += 1;
  await asOwner(`INSERT INTO pos_order SELECT (jsonb_populate_record(o, $2::jsonb)).* FROM pos_order o WHERE o.id = $1`,
    [pattern, JSON.stringify({ id, customer_id: customerId, created_at: at, order_number: 100_000 + copies, token_no: 500 + copies, ...extra })]);
  return id;
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Exporter', 'MANAGER', { overrides: [['customer.export', 'GRANT']] });
  await h.addUser('NoMoney', 'MANAGER', { overrides: [['customer.credit.manage', 'DENY']] });
  await h.addUser('NoFeedback', 'MANAGER', { overrides: [['complaint.view', 'DENY'], ['review.view', 'DENY']] });
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Other', 'OWNER', { branch: 'branch-other' });
  ({ m } = await f.setUpMenu());
  await h.addUser('Screen', 'STATION', { department: m.pizzaDept });
  await f.openShift('Manager', m.counter2, '50000');
  pattern = (await f.send('Manager', f.takeaway(f.burger(1), '850.00'))).id;
}, 300_000);
afterAll(async () => { await h.tearDown(); });

describe('report 1: new, returned, lost', () => {
  it('a hand-counted half year, at the edges of the month and of the 60 days; a number equals its customers', async () => {
    const [a, b, c, d, off] = [await customer(), await customer(), await customer(), await customer(), await customer()] as [Json, Json, Json, Json, Json];
    await order(a.id, '2025-01-31T18:59:59Z'); // 31 January, 23:59:59 in Karachi
    await order(a.id, '2025-01-31T19:00:00Z'); // 1 February, 00:00
    await order(b.id, '2025-02-10T07:00:00Z');
    await order(b.id, '2025-02-10T08:00:00Z'); // twice in the month of the first order: new, once
    await order(b.id, '2025-04-11T08:00:00Z'); // exactly 60 days later: not lost
    await order(c.id, '2025-02-10T07:00:00Z');
    await order(c.id, '2025-04-11T07:00:01Z'); // a second too late: lost and returned in April
    const gone = await f.send('Manager', { ...f.takeaway(f.burger(1), '850.00'), customer_id: d.id });
    await h.ok('Manager', 'POST', `/api/pos/orders/${gone.id}/cancellations`, { reason: 'Not wanted', scope: 'ORDER', expected_amount: '850' }, 201, { 'idempotency-key': key() });
    await asOwner('UPDATE pos_order SET created_at = $2 WHERE id = $1', [gone.id, '2025-02-10T07:00:00Z']);
    await order(off.id, '2025-05-05T07:00:00Z');
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${off.id}`, { active: false });
    const report = await get('returning?from=2025-01-15&to=2025-07-01', 'Manager');
    expect(report.lost_days).toBe(60);
    expect(report.months.map((row: Json) => [row.month, row.new, row.returned, row.total, row.lost, row.running])).toEqual([
      ['2025-01', 1, 0, 1, 0, false], ['2025-02', 2, 1, 3, 0, false], ['2025-03', 0, 0, 0, 0, false], ['2025-04', 0, 2, 2, 2, false],
      ['2025-05', 1, 0, 1, 0, false], ['2025-06', 0, 0, 0, 2, false], ['2025-07', 0, 0, 0, 1, false]]);
    for (const row of report.months) {
      for (const [group, figure] of [['NEW', row.new], ['RETURNED', row.returned], ['LOST', row.lost]]) {
        const people: Json[] = [];
        let cursor = '';
        do {
          const response = await h.ok('Manager', 'GET', `${BASE}/returning/customers?month=${row.month}&group=${group}&limit=1${cursor}`);
          people.push(...response.json());
          cursor = response.headers['x-next-cursor'] ? `&cursor=${encodeURIComponent(String(response.headers['x-next-cursor']))}` : '';
        } while (cursor);
        expect([row.month, group, new Set(people.map(person => person.id)).size, people.length]).toEqual([row.month, group, figure, figure]);
      }
    }
    const april = await get('returning/customers?month=2025-04&group=LOST');
    expect(april.map((row: Json) => row.id)).toEqual([c.id, a.id]); // the newest last order first
    expect(april[1]).toEqual({ id: a.id, name: a.name, phone: a.phone, active: true, blacklisted: false, level: null, order_count: 2, last_order_at: '2025-01-31T19:00:00.000000Z',
      follow_up: { open: false, no_contact: false } });
    expect((await get('returning/customers?month=2025-05&group=NEW'))[0]).toMatchObject({ id: off.id, active: false });
    expect(await lines('returning.csv?from=2025-02-01&to=2025-02-28')).toEqual(['month,new,returned,total,lost,running', '2025-02,2,1,3,0,false']);
  });

  it('one customer counts once in a month, also when the days are few', async () => {
    const { id } = await customer();
    for (const at of ['2024-05-05T07:00:00Z', '2024-05-10T07:00:00Z', '2024-05-15T07:00:00Z']) await order(id, at);
    await h.ok('Owner', 'PATCH', '/api/pos/customer-list-settings', { crm_not_seen_days: 1, crm_lost_days: 2 });
    try {
      expect((await get('returning?from=2024-05-01&to=2024-05-31')).months).toEqual([{ month: '2024-05', new: 1, returned: 0, total: 1, lost: 1, running: false }]);
      expect(await get('returning/customers?month=2024-05&group=LOST')).toHaveLength(1);
    } finally {
      await h.ok('Owner', 'PATCH', '/api/pos/customer-list-settings', { crm_not_seen_days: 30, crm_lost_days: 60 });
    }
  });

  it('the month that runs says so, and nobody is lost before the days are over', async () => {
    const inDays = (days: number) => new Date(Date.now() + 5 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
    const today = inDays(0);
    await order((await customer()).id, new Date(Date.now() - 59 * DAY).toISOString());
    expect((await get(`returning?from=${today}&to=${inDays(62)}`)).months.map((row: Json) => row.lost)).not.toContain(1);
    const { months } = await get(`returning?from=${today}&to=${today}`);
    expect(months).toEqual([{ month: today.slice(0, 7), new: 0, returned: 0, total: 0, lost: 0, running: true }]);
  });
});

describe('report 2: top customers', () => {
  it('spend, orders and average of the orders of the range, less refunds; by spend or by orders; one order type', async () => {
    const [rich, often, none] = [await customer(), await customer(), await customer()] as [Json, Json, Json];
    const day = async (id: string, at: string) => asOwner('UPDATE pos_order SET created_at = $2 WHERE id = $1', [id, at]);
    const buy = async (id: string, burgers: number, at: string) => {
      const total = `${850 * burgers}.00`;
      const { order: made, bill } = await f.paid('Manager', { ...f.takeaway(f.burger(burgers), total, m.counter2), customer_id: id }, f.payment(total, [f.cash(total)]));
      await day(made.id, at);
      return bill as Json;
    };
    await buy(rich.id, 3, '2025-09-05T07:00:00Z');
    await buy(rich.id, 9, '2025-08-31T18:59:59Z'); // the day before the range
    for (const at of ['2025-09-06T07:00:00Z', '2025-09-30T18:59:59Z']) {
      const bill = await buy(often.id, 1, at);
      if (at.includes('30T')) {
        await h.ok('Manager', 'POST', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: bill.payments[0].id, amount: '100.00', payout_kind: 'CASH' }],
          reason: 'Returned', expected_refundable: '850.00' }, 201, { 'idempotency-key': key() });
      }
    }
    await order(often.id, '2025-09-07T07:00:00Z');
    await order(none.id, '2025-09-07T07:00:00Z');
    const range = 'from=2025-09-01&to=2025-09-30';
    const shown = ({ rows }: Json) => rows.map((row: Json) => [row.id, row.order_count, row.spend, row.average]);
    expect(shown(await get(`top?${range}`, 'Manager'))).toEqual([[rich.id, 1, '2550.00', '2550.00'], [often.id, 3, '1600.00', '800.00']]);
    expect(shown(await get(`top?${range}&sort=orders`))).toEqual([[often.id, 3, '1600.00', '800.00'], [none.id, 1, '0.00', null], [rich.id, 1, '2550.00', '2550.00']]);
    expect((await get(`top?${range}&order_type=DELIVERY`)).rows).toEqual([]);
    expect(shown(await get(`top?${range}&order_type=TAKEAWAY`))).toHaveLength(2);
    // Without the right to Rs: no Rs, and no order by Rs.
    expect(await outcome('NoMoney', `${BASE}/top?${range}`)).toEqual([403, 'FORBIDDEN']);
    const plain = await get(`top?${range}&sort=orders`, 'NoMoney');
    expect(plain.rows.map((row: Json) => row.order_count)).toEqual([3, 1, 1]);
    expect(JSON.stringify(plain)).not.toMatch(/spend|average/);
    expect((await lines(`top.csv?${range}`)).slice(0, 2)).toEqual(['rank,name,phone,level,orders,spend,average_bill,last_order,active',
      `1,${rich.name},${rich.phone},,1,2550.00,2550.00,2025-09-05 12:00:00,true`]);
  });
});

describe('report 3: follow-up calls', () => {
  it('by answer and by person; an order counts for the last answer before it, within 7 days', async () => {
    const [a, b, c] = [await customer(), await customer(), await customer()] as [Json, Json, Json];
    const call = async (id: string, kind = 'WIN_BACK') => (await h.ok('Manager', 'POST', '/api/pos/follow-up-calls', {
      customer_ids: [id], kind, assigned_to: h.users.Manager!.id, due_date: new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10),
    }, 201, { 'idempotency-key': key() })).json().calls[0].id as string;
    const answer = async (id: string, version: number, reply: string, at: string, who = 'Manager') => {
      await h.ok(who, 'POST', `/api/pos/follow-up-calls/${id}/answer`, { expected_version: version, answer: reply,
        ...(reply === 'NO_ANSWER' ? { next_date: new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10) } : {}) }, 200);
      await asOwner(`UPDATE pos_follow_up_event SET created_at = $3 WHERE call_id = $1 AND event_no = $2`, [id, version + 1, at]);
    };
    const first = await call(a.id);
    await answer(first, 1, 'NO_ANSWER', '2025-10-05T07:00:00Z');
    await answer(first, 2, 'WILL_ORDER', '2025-10-07T07:00:00Z', 'Owner');
    await order(a.id, '2025-10-08T07:00:00Z'); // after both: only the second
    await order(a.id, '2025-10-09T07:00:00Z'); // a second order: still one answer
    await answer(await call(b.id, 'THANK_YOU'), 1, 'NOT_NOW', '2025-10-31T18:59:59Z');
    await order(b.id, '2025-11-07T18:59:59Z'); // exactly 7 days
    await answer(await call(c.id), 1, 'WRONG_NUMBER', '2025-10-10T07:00:00Z');
    await order(c.id, '2025-10-17T07:00:01Z'); // a second after them
    await answer(await call(c.id), 1, 'WILL_ORDER', '2025-10-31T19:00:00Z'); // 1 November
    const range = 'from=2025-10-01&to=2025-10-31';
    const report = await get(`calls?${range}`, 'Manager');
    expect(report.answers).toEqual([
      { answer: 'WILL_ORDER', count: 1, ordered: 1 }, { answer: 'NOT_NOW', count: 1, ordered: 1 }, { answer: 'NO_ANSWER', count: 1, ordered: 0 },
      { answer: 'WRONG_NUMBER', count: 1, ordered: 0 }, { answer: 'COMPLAINED', count: 0, ordered: 0 }, { answer: 'NO_CONTACT', count: 0, ordered: 0 }]);
    expect(report.people).toEqual([
      { id: h.users.Manager!.id, name: 'Manager Person', count: 3, talked: 1, no_answer: 1, ordered: 1 },
      { id: h.users.Owner!.id, name: 'Owner Person', count: 1, talked: 1, no_answer: 0, ordered: 1 }]);
    expect(report.total).toEqual({ count: 4, talked: 2, no_answer: 1, ordered: 2 });
    expect((await get(`calls?${range}&kind=THANK_YOU`)).total).toEqual({ count: 1, talked: 1, no_answer: 0, ordered: 1 });
    expect((await get('calls?from=2024-01-01&to=2024-01-31')).total).toEqual({ count: 0, talked: 0, no_answer: 0, ordered: 0 });
    const file = await lines(`calls.csv?${range}`);
    expect([file[0], file[1], file[7]]).toEqual(['section,name,answers,talked,no_answer,ordered_in_7_days', 'answer,WILL_ORDER,1,,,1', 'person,Manager Person,3,1,1,1']);
  });
});

describe('report 4: complaints and reviews', () => {
  it('came, solved, open, the time to the last solving; stars; who complained again', async () => {
    const [again, once] = [await customer(), await customer()] as [Json, Json];
    const complain = async (phone: string, category: string, at: string, steps: [string, string][] = []) => {
      let c = (await h.ok('Manager', 'POST', '/api/pos/complaints', { category, priority: 'LOW', received_via: 'PHONE', subject: 'Der se aaya', contact_phone: phone }, 201, { 'idempotency-key': key() })).json();
      await asOwner('UPDATE pos_complaint SET created_at = $2 WHERE id = $1', [c.id, at]);
      for (const [status, when] of steps) {
        c = (await h.ok('Manager', 'POST', `/api/pos/complaints/${c.id}/steps`, { expected_version: c.version, status, note: 'Wajah' }, 200)).json();
        await asOwner('UPDATE pos_complaint_event SET created_at = $3 WHERE complaint_id = $1 AND event_no = $2', [c.id, c.version, when]);
      }
    };
    await complain(again.phone, 'LATE_DELIVERY', '2025-11-05T07:00:00Z', [['RESOLVED', '2025-11-05T08:00:00Z'], ['CLOSED', '2025-11-06T08:00:00Z']]); // 60 minutes
    await complain(again.phone, 'LATE_DELIVERY', '2025-11-30T18:59:59Z', [['RESOLVED', '2025-11-30T19:59:59Z'], ['IN_PROGRESS', '2025-11-30T20:59:59Z'], ['RESOLVED', '2025-11-30T21:59:59Z']]); // 180
    await complain(once.phone, 'PACKING', '2025-11-07T07:00:00Z', [['RESOLVED', '2025-11-07T08:00:00Z'], ['IN_PROGRESS', '2025-11-07T09:00:00Z']]); // open again
    await complain(once.phone, 'PACKING', '2025-11-08T07:00:00Z', [['CANCELLED', '2025-11-08T08:00:00Z']]);
    await complain(once.phone, 'PACKING', '2025-11-30T19:00:00Z'); // 1 December
    for (const [stars, at] of [[{ food: 5, staff: 4 }, '2025-11-05T07:00:00Z'], [{ food: 4 }, '2025-11-06T07:00:00Z'], [{ food: 4 }, '2025-11-06T07:00:00Z'], [{ delivery: 1 }, '2025-12-05T07:00:00Z']] as [Json, string][]) {
      const made = (await h.ok('Manager', 'POST', '/api/pos/reviews', { contact_name: 'Ali', ...stars }, 201, { 'idempotency-key': key() })).json();
      await asOwner('UPDATE pos_review SET created_at = $2 WHERE id = $1', [made.id, at]);
    }
    const range = 'from=2025-11-01&to=2025-11-30';
    const report = await get(`feedback?${range}`, 'Manager');
    expect(report).toEqual({
      complaints: {
        categories: [{ category: 'LATE_DELIVERY', count: 2, solved: 2, open: 0, minutes: 120 }, { category: 'PACKING', count: 1, solved: 0, open: 1, minutes: null }],
        total: { count: 3, solved: 2, open: 1, minutes: 120 },
        repeated: [{ id: again.id, name: again.name, phone: again.phone, count: 2, last_at: '2025-11-30T18:59:59.000000Z' }],
      },
      reviews: { food: { average: '4.3', count: 3 }, delivery: { average: null, count: 0 }, staff: { average: '4.0', count: 1 } },
    });
    expect(await get(`feedback?${range}`, 'NoFeedback')).toEqual({ complaints: null, reviews: null });
    expect(await get('feedback?from=2024-01-01&to=2024-01-31')).toMatchObject({ complaints: { categories: [], total: { count: 0, solved: 0, open: 0, minutes: null }, repeated: [] } });
    const file = await lines(`feedback.csv?${range}`);
    expect(file).toContain(`repeated,${again.name},${again.phone},2,,,,,2025-11-30 23:59:59`);
    expect(file).toContain('review,food,,3,,,,4.3,');
  });
});

describe('report 5: the lists over time', () => {
  it('equals the rules of the lists counted by hand for each Sunday night', async () => {
    const people = await Promise.all(Array.from({ length: 8 }, () => customer()));
    // Many orders of 2023, some of them exactly on an edge.
    const sunday = Date.parse('2023-07-02T19:00:00Z'); // the end of Sunday 2 July in Karachi
    let random = 7;
    const next = () => (random = (random * 16_807) % 2_147_483_647);
    for (const [index, person] of people.entries()) {
      for (let n = 0; n < 8 + 3 * index; n += 1) await order(person.id, new Date(sunday - (next() % (150 * 1440)) * 60_000).toISOString());
      await order(person.id, new Date(sunday - [0, 30, 60, 30][index % 4]! * DAY).toISOString());
    }
    await h.ok('Manager', 'PATCH', `/api/pos/customers/${people[7]!.id}`, { active: false });
    const all = (await h.admin.query(`SELECT o.customer_id AS id, extract(epoch FROM o.created_at) * 1000 AS at FROM pos_order o JOIN pos_customer c ON c.id = o.customer_id AND c.active
      WHERE NOT EXISTS (SELECT 1 FROM pos_cancellation x WHERE x.order_id = o.id AND x.scope = 'ORDER')`)).rows.map(row => ({ id: row.id as string, at: Number(row.at) }));
    const byHand = (t: number): ListCounts => {
      const counts = { new: 0, regular: 0, not_seen: 0, lost: 0 };
      for (const id of new Set(all.map(row => row.id))) {
        const times = all.filter(row => row.id === id && row.at < t).map(row => row.at);
        if (times.length === 0) continue;
        if (Math.min(...times) >= t - 30 * DAY) counts.new += 1;
        if (times.filter(at => at >= t - 30 * DAY).length >= 4) counts.regular += 1;
        if (Math.max(...times) < t - 30 * DAY) counts.not_seen += 1;
        if (Math.max(...times) < t - 60 * DAY) counts.lost += 1;
      }
      return counts;
    };
    const { weeks, limits } = await get('lists?from=2023-01-02&to=2023-09-30', 'Manager') as { weeks: CrmWeek[]; limits: Json };
    expect(limits).toEqual({ crm_new_days: 30, crm_regular_days: 30, crm_regular_orders: 4, crm_not_seen_days: 30, crm_lost_days: 60 });
    expect([weeks.length, weeks[0]!.day, weeks.at(-1)!.day]).toEqual([38, '2023-09-24', '2023-01-08']);
    for (const { day, change, ...counts } of weeks) {
      const t = Date.parse(`${day}T19:00:00Z`);
      const [now, before] = [byHand(t), byHand(t - 7 * DAY)];
      expect([day, counts]).toEqual([day, now]);
      expect([day, change]).toEqual([day, { new: now.new - before.new, regular: now.regular - before.regular, not_seen: now.not_seen - before.not_seen, lost: now.lost - before.lost }]);
    }
    for (const part of ['new', 'regular', 'not_seen', 'lost'] as const) expect([part, weeks.some(week => week[part] > 0)]).toEqual([part, true]);
    // The limits of today count, and a Sunday that is not over is not there.
    await h.ok('Owner', 'PATCH', '/api/pos/customer-list-settings', { crm_regular_orders: 1 });
    expect((await get('lists?from=2023-06-26&to=2023-07-02')).weeks[0].regular).toBeGreaterThan(weeks.find(week => week.day === '2023-07-02')!.regular);
    await h.ok('Owner', 'PATCH', '/api/pos/customer-list-settings', { crm_regular_orders: 4 });
    const late = new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10);
    expect((await get(`lists?from=${late}&to=${late}`)).weeks).toEqual([]);
    expect((await lines('lists.csv?from=2023-07-01&to=2023-07-02'))[1]).toBe(`2023-07-02,${Object.values(byHand(sunday)).join(',')}`);
    // An order at the very end of the Sunday belongs to the next week; the Sunday that runs or comes is not there.
    await order((await customer()).id, '2022-07-03T19:00:00Z');
    expect((await get('lists?from=2022-07-01&to=2022-07-10')).weeks.map((week: CrmWeek) => [week.day, week.new])).toEqual([['2022-07-10', 1], ['2022-07-03', 0]]);
    const around = (days: number) => new Date(Date.now() + 5 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
    const near = (await get(`lists?from=${around(-7)}&to=${around(6)}`)).weeks as CrmWeek[];
    expect([near.length, near[0]!.day < around(0)]).toEqual([1, true]);
  });
});

describe('AC-4: rights, branches and the request', () => {
  const range = 'from=2025-01-01&to=2025-12-31';
  it('Owner and Manager only; the file only with customer.export; another branch sees nothing of this one', async () => {
    expect(await lines('top.csv?from=2021-01-01&to=2021-01-31')).toEqual(['rank,name,phone,level,orders,spend,average_bill,last_order,active']);
    for (const report of [...REPORTS, 'returning/customers']) {
      expect([report, await outcome('Cashier', `${BASE}/${report}?${range}`)]).toEqual([report, [403, 'FORBIDDEN']]);
      expect((await h.call('Screen', 'GET', `${BASE}/${report}?${range}`)).statusCode).toBe(403);
    }
    for (const report of REPORTS) {
      for (const who of ['Cashier', 'Manager']) expect([report, who, await outcome(who, `${BASE}/${report}.csv?${range}`)]).toEqual([report, who, [403, 'FORBIDDEN']]);
      expect((await h.call('Exporter', 'GET', `${BASE}/${report}.csv?${range}`)).statusCode).toBe(200);
    }
    expect((await get(`returning?${range}`, 'Other')).months.every((row: Json) => row.total === 0 && row.lost === 0)).toBe(true);
    expect(await get('returning/customers?month=2025-02&group=NEW', 'Other')).toEqual([]);
    expect(await get(`top?${range}`, 'Other')).toEqual({ rows: [] });
    expect((await get(`calls?${range}`, 'Other')).total.count).toBe(0);
    expect((await get(`feedback?${range}`, 'Other')).complaints.total.count).toBe(0);
    expect((await get('lists?from=2023-06-26&to=2023-07-02', 'Other')).weeks[0]).toMatchObject({ new: 0, regular: 0, not_seen: 0, lost: 0 });
  });

  it('refuses a range that is missing, turned round, too long or no date', async () => {
    for (const report of REPORTS) {
      for (const bad of ['', 'from=2025-01-01', 'from=2025-02-01&to=2025-01-01', 'from=2025-01-01&to=2026-01-02', 'from=2025-02-30&to=2025-03-01', `${range}&x=1`]) {
        expect([report, bad, await outcome('Owner', `${BASE}/${report}?${bad}`)]).toEqual([report, bad, [400, 'VALIDATION_ERROR']]);
        expect([report, bad, await outcome('Owner', `${BASE}/${report}.csv?${bad}`)]).toEqual([report, bad, [400, 'VALIDATION_ERROR']]);
      }
    }
    for (const bad of ['month=2025-13&group=NEW', 'month=2025-01&group=ALL', 'group=NEW', 'month=2025-01&group=NEW&cursor=abc']) {
      expect([bad, (await h.call('Owner', 'GET', `${BASE}/returning/customers?${bad}`)).statusCode]).toEqual([bad, 400]);
    }
  });
});
