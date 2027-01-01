import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addDays } from '../../src/pos/domain/sales-report.js';
import { accountsDays } from './helpers/accounts-days.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { uniq } from './helpers/pos2-harness.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * UI Counter 8, "Rider wapas" (docs/engineering/ui-counter-8-rider-return-contract.md 8) on real PostgreSQL through HTTP as the
 * runtime role: one press gives all his orders one time, no money changes, a new hand-over writes the return itself, the late
 * state and its alert end, and every list shows the written return, else the time his money came.
 */
const s = salesDays('uic8');
const { h, f, days } = s;
const a = accountsDays(h, f, index => days[index]!);
let m: Menu;
let area: { fields: Record<string, string> };

const delivery = (extra: Json = {}) => f.send('Cashier', { ...f.delivery([ITEM(m.mango.size, 1, '300.00')], '300.00'), ...area.fields, ...extra });
const send = (who: string, url: string, body: Json) => h.call(who, 'POST', url, body, { 'idempotency-key': key() });
const newRider = async () => (await s.post('Manager', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id as string;
const handOver = async (rider: string, orders: Json[], who = 'Cashier') =>
  (await s.post(who, `/api/pos/riders/${rider}/handovers`, { order_ids: orders.map(x => x.id), confirm_not_ready: true })).json() as Json;
const press = (who: string, rider: string, ids: string[]) => h.call(who, 'POST', `/api/pos/riders/${rider}/return`, { handover_ids: ids });
const receipt = (rider: string, ids: string[], total: string, who = 'Cashier') =>
  send(who, `/api/pos/riders/${rider}/receipts`, { handovers: ids.map(id => ({ handover_id: id })), change_slip_ids: [], expected_total: total });
const delivered = (id: string) => send('Cashier', `/api/pos/rider-handovers/${id}/delivered`, {});
const answer = (r: { statusCode: number; json: () => Json }) => ({ status: r.statusCode, error: r.json().error as string | undefined });
const outstanding = (rider: string) => s.get(`/api/pos/riders/${rider}/outstanding`);
const stored = async (ids: string[]) => a.rows(`SELECT id, status, returned_at::text AS at, returned_by AS by, settled_at::text AS settled FROM pos_rider_handover WHERE id = ANY($1::uuid[]) ORDER BY due_at, id`, [ids]);
const audits = (rider: string) => a.rows(`SELECT after_data FROM pos_money_audit WHERE entity_type = 'RIDER' AND action = 'UPDATE' AND entity_id = $1 ORDER BY occurred_at, id`, [rider]);
const resolves = async (id: string) => (await a.rows(`SELECT facts FROM outbox_event WHERE entity_id = $1 AND event_type = 'pos.rider_overdue_resolved'`, [id])).map(x => x.facts);
/** Orders of the last and the next two days: every list wants a range. */
const RANGE = `from=${encodeURIComponent(new Date(Date.now() - 2 * 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 2 * 86_400_000).toISOString())}`;
const listRow = async (order: Json) => ((await s.get(`/api/pos/orders?${RANGE}&view=delivery&limit=100`)) as Json[]).find(x => x.id === order.id)!;
const dispatcherOf = async (rider: string) => ((await s.get('/api/pos/dispatcher')).riders as Json[]).find(x => x.rider.id === rider)!;
/** The hand-overs and their slips as if given `minutes` earlier (test set-up, past the guards). */
const backdate = (ids: string[], minutes: number) => a.asOwner(async q => {
  await q('UPDATE pos_rider_slip SET handed_at = handed_at - make_interval(mins => $2) WHERE id IN (SELECT slip_id FROM pos_rider_handover WHERE id = ANY($1::uuid[]))', [ids, minutes]);
  await q('UPDATE pos_rider_handover SET due_at = due_at - make_interval(mins => $2) WHERE id = ANY($1::uuid[])', [ids, minutes]);
});
/** A rider out with `n` orders of Rs 300. */
async function out(n = 1) {
  const rider = await newRider();
  const orders: Json[] = [];
  for (let i = 0; i < n; i += 1) orders.push(await delivery());
  const given = await handOver(rider, orders);
  const idOf = (order: Json) => given.slip.handovers.find((x: Json) => x.order_id === order.id).id as string;
  return { rider, orders, slip: given.slip as Json, ids: orders.map(idOf) };
}

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  await h.addUser('NoHand', 'CASHIER', { overrides: [['pos.delivery.handover', 'DENY']] });
  await h.addUser('NoRiders', 'CASHIER', { overrides: [['pos.rider.view', 'DENY'], ['pos.delivery.handover', 'DENY'], ['pos.rider.receive', 'DENY']] });
  await h.addUser('Other', 'OWNER', { branch: 'branch-two' });
  ({ m } = await f.setUpMenu());
  days.push((await s.get('/api/pos/start', 'Owner')).day.id);
  await f.openShift('Cashier', m.counter, '0');
  await f.openShift('Cashier2', m.counter2, '0');
  area = await h.deliveryAreaFixture('0');
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('the button', () => {
  it('one press: all his orders, one time, who pressed; the money, the digest and what he owes are the same before and after', async () => {
    const { rider, orders, ids } = await out(2);
    const other = await out();
    const before = await outstanding(rider);
    const money = async () => ({
      digest: (await a.rows(`SELECT pos_riders_out_digest('branch-main') AS d`))[0]!.d, entries: await h.count('SELECT count(*) AS n FROM pos_cash_entry'),
      bills: await h.count('SELECT count(*) AS n FROM pos_bill'), total: (await s.get(`/api/pos/reports/day?day_id=${days[0]}`)).sales.total,
    });
    const was = await money();
    expect(before.rider).toMatchObject({ out_orders: 2, away_orders: 2, away_since: before.handovers[0].handed_at, returned_at: null, outstanding: '600.00' });
    const r = await press('Cashier2', rider, ids);
    expect(answer(r)).toEqual({ status: 200, error: undefined });
    const rows = await stored(ids);
    expect(rows.map(x => x.status)).toEqual(['OUT', 'OUT']);
    expect(new Set(rows.map(x => x.at)).size).toBe(1);
    expect(rows[0]!.at).not.toBeNull();
    expect(rows.map(x => x.by)).toEqual([h.users.Cashier2!.id, h.users.Cashier2!.id]);
    expect(await money()).toEqual(was);
    const after = await outstanding(rider);
    expect(after.rider).toMatchObject({ out_orders: 2, orders_due: '600.00', outstanding: '600.00', oldest_handed_at: before.rider.oldest_handed_at,
      away_orders: 0, away_since: null, next_due_at: null, returned_at: after.handovers[0].returned_at });
    expect(r.json().rider).toEqual(after.rider);
    expect(after.handovers.map((x: Json) => x.returned_by_name)).toEqual(['Cashier2 Person', 'Cashier2 Person']);
    // The live row says the same; another rider is untouched.
    const live = (await a.rows(`SELECT fields FROM data_change WHERE entity_type = 'POS_RIDER' AND entity_key = $1`, [rider]))[0]!.fields;
    expect(live).toMatchObject({ away_orders: 0, returned_at: after.rider.returned_at, outstanding: '600.00' });
    expect((await outstanding(other.rider)).rider).toMatchObject({ away_orders: 1, returned_at: null });
    // His orders are still "with rider", and his money is received as before; the return keeps its time.
    expect(await listRow(orders[0]!)).toMatchObject({ payment_state: 'WITH_RIDER' });
    expect((await receipt(rider, ids, '600.00')).statusCode).toBe(201);
    expect((await stored(ids)).map(x => x.at)).toEqual(rows.map(x => x.at));
    expect((await outstanding(rider)).rider).toMatchObject({ out_orders: 0, away_orders: 0, returned_at: null, outstanding: '0.00' });
  });

  it('a repeat press writes nothing and answers with the state; also for a rider who is not out', async () => {
    const { rider, ids } = await out();
    const first = (await press('Cashier', rider, ids)).json().rider;
    const second = await press('Cashier2', rider, ids);
    expect(second.statusCode).toBe(200);
    expect(second.json().rider).toEqual(first);
    expect(await audits(rider)).toHaveLength(1);
    const idle = await newRider();
    expect(answer(await press('Cashier', idle, ids))).toEqual({ status: 200, error: undefined });
    expect(await audits(idle)).toEqual([]);
  });

  it('he left again with a new order since the window: 409, nothing written; an order that ended since is no matter', async () => {
    const { rider, ids } = await out(2);
    expect(answer(await press('Cashier', rider, [ids[0]!]))).toEqual({ status: 409, error: 'RIDER_OUT_CHANGED' });
    const details = (await press('Cashier', rider, [ids[0]!])).json().details ?? (await press('Cashier', rider, [ids[0]!])).json();
    expect(JSON.stringify(details)).not.toMatch(/customer_phone|delivery_address/);
    expect((await stored(ids)).map(x => x.at)).toEqual([null, null]);
    expect((await receipt(rider, [ids[0]!], '300.00')).statusCode).toBe(201);
    expect((await press('Cashier', rider, ids)).statusCode).toBe(200);
    const rows = new Map((await stored(ids)).map(x => [x.id, x]));
    expect([rows.get(ids[0])!.at, rows.get(ids[1])!.at !== null]).toEqual([null, true]);
  });

  it('who: not without pos.delivery.handover, not another branch, an unknown rider, a bad body; the runtime role cannot write the time', async () => {
    const { rider, ids } = await out();
    expect(answer(await press('NoHand', rider, ids))).toMatchObject({ status: 403 });
    expect(answer(await press('Other', rider, ids))).toEqual({ status: 404, error: 'POS_RIDER_NOT_FOUND' });
    expect(answer(await press('Cashier', ids[0]!, ids))).toEqual({ status: 404, error: 'POS_RIDER_NOT_FOUND' });
    for (const body of [{}, { handover_ids: [] }, { handover_ids: [ids[0], ids[0]] }, { handover_ids: ids, at: '2027-01-01' }]) {
      expect((await h.call('Cashier', 'POST', `/api/pos/riders/${rider}/return`, body)).statusCode).toBe(400);
    }
    expect((await stored(ids))[0]!.at).toBeNull();
    await expect(h.runtime.query('UPDATE pos_rider_handover SET returned_at = now() WHERE id = $1', [ids[0]])).rejects.toThrow(/permission denied/);
    // The guard, past the service: once, only while out, never cleared, never with another step.
    const by = h.users.Cashier!.id;
    await expect(h.admin.query(`UPDATE pos_rider_handover SET returned_by = $2, delivered_by = $2 WHERE id = $1`, [ids[0], by])).rejects.toThrow(/written once/);
    await press('Cashier', rider, ids);
    await expect(h.runtime.query('UPDATE pos_rider_handover SET returned_by = $2 WHERE id = $1', [ids[0], h.users.Cashier2!.id])).rejects.toThrow(/written once/);
    await expect(h.admin.query('UPDATE pos_rider_handover SET returned_by = NULL, returned_at = NULL WHERE id = $1', [ids[0]])).rejects.toThrow(/written once/);
    const settled = await out();
    await receipt(settled.rider, settled.ids, '300.00');
    await expect(h.runtime.query('UPDATE pos_rider_handover SET returned_by = $2 WHERE id = $1', [settled.ids[0], by])).rejects.toThrow(/written once/);
  });
});

describe('a new order to a rider who is out', () => {
  it('writes his return itself, on the earlier orders only; the money stays on him', async () => {
    const { rider, ids } = await out(2);
    const next = await delivery();
    const given = await handOver(rider, [next]);
    const first = await stored(ids);
    expect(new Set(first.map(x => x.at)).size).toBe(1);
    expect(first[0]!.by).toBe(h.users.Cashier!.id);
    const own = given.slip.handovers[0].id as string;
    expect((await stored([own]))[0]).toMatchObject({ status: 'OUT', at: null });
    expect(given.rider).toMatchObject({ out_orders: 3, away_orders: 1, outstanding: '900.00', away_since: given.slip.handed_at, next_due_at: given.slip.due_by, returned_at: null });
    const audit = await audits(rider);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after_data).toMatchObject({ slip_id: given.slip.id });
    expect(audit[0]!.after_data.orders.map((x: Json) => x.handover_id).sort()).toEqual([...ids].sort());
    // Back from the second trip: the first keeps its time.
    expect((await press('Cashier', rider, [own])).statusCode).toBe(200);
    expect((await stored(ids)).map(x => x.at)).toEqual(first.map(x => x.at));
    expect((await outstanding(rider)).rider).toMatchObject({ away_orders: 0, out_orders: 3, outstanding: '900.00' });
  });

  it('a hand-over that is refused writes no return', async () => {
    const { rider, orders, ids } = await out();
    expect(answer(await send('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [orders[0]!.id], confirm_not_ready: true }))).toMatchObject({ status: 409 });
    expect((await stored(ids))[0]!.at).toBeNull();
  });

  it('a rider who is not out, or came back already: no return is written', async () => {
    const { rider, ids } = await out();
    await press('Cashier', rider, ids);
    await handOver(rider, [await delivery()]);
    expect(await audits(rider)).toHaveLength(1);
  });
});

describe('the other steps on an order that came back', () => {
  it('a server clock set back stops neither the press nor the next hand-over; the return is never before he left', async () => {
    const first = await out(2);
    await backdate(first.ids, -10);
    expect((await press('Cashier', first.rider, first.ids)).statusCode).toBe(200);
    const second = await out();
    await backdate(second.ids, -10);
    await handOver(second.rider, [await delivery()]);
    for (const ids of [first.ids, second.ids]) {
      const rows = await a.rows(`SELECT h.returned_at = s.handed_at AS same FROM pos_rider_handover h JOIN pos_rider_slip s ON s.id = h.slip_id WHERE h.id = ANY($1::uuid[])`, [ids]);
      expect(rows).toEqual(ids.map(() => ({ same: true })));
    }
    // Set back after "Delivered": not before that either.
    const third = await out();
    expect((await delivered(third.ids[0]!)).statusCode).toBe(200);
    await a.asOwner(q => q(`UPDATE pos_rider_handover SET delivered_at = delivered_at + interval '5 minutes' WHERE id = $1`, [third.ids[0]]));
    expect((await press('Cashier', third.rider, third.ids)).statusCode).toBe(200);
    expect(await a.rows('SELECT returned_at = delivered_at AS same FROM pos_rider_handover WHERE id = $1', [third.ids[0]])).toEqual([{ same: true }]);
  });

  it('a hand-over cannot start with a return written', async () => {
    const { ids } = await out();
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      // Only the trigger under test: the guard of an ordinary start would refuse this copy for other reasons.
      await client.query('ALTER TABLE pos_rider_handover DISABLE TRIGGER pos_rider_handover_guard');
      await expect(client.query(`INSERT INTO pos_rider_handover SELECT (jsonb_populate_record(h, jsonb_build_object('id', gen_random_uuid(), 'returned_by', $2::text, 'returned_at', now()))).*
        FROM pos_rider_handover h WHERE id = $1`, [ids[0], h.users.Cashier!.id])).rejects.toThrow(/never changed \(INSERT on pos_rider_handover\)/);
    } finally { await client.query('ROLLBACK'); client.release(); }
  });

  it('"Delivered": before the return yes, after it 409', async () => {
    const { rider, ids } = await out(2);
    expect((await delivered(ids[0]!)).statusCode).toBe(200);
    expect((await press('Cashier', rider, ids)).statusCode).toBe(200);
    expect(answer(await delivered(ids[1]!))).toEqual({ status: 409, error: 'HANDOVER_NOT_OUT' });
  });

  it('Due, a whole cancellation and a write-off work and keep the time; one resolve event only', async () => {
    const due = await out();
    const gone = await out();
    const lost = await out();
    for (const x of [due, gone, lost]) await press('Cashier', x.rider, x.ids);
    const before = await stored([...due.ids, ...gone.ids, ...lost.ids]);
    await h.ok('Cashier', 'POST', `/api/pos/orders/${due.orders[0]!.id}/due`, { customer_name: 'Hina Shah' }, 200);
    await s.post('Manager', `/api/pos/orders/${gone.orders[0]!.id}/cancellations`, { scope: 'ORDER', reason: 'Not wanted', expected_amount: '300', food_came_back: true });
    const off = await send('Manager', `/api/pos/riders/${lost.rider}/writeoffs`,
      { handover_ids: lost.ids, change_slip_ids: [], reason: 'Ran away', expected_total: '300.00', before_due_confirmed: true });
    expect({ status: off.statusCode, body: off.statusCode === 201 ? '' : off.body }).toEqual({ status: 201, body: '' });
    const after = await stored([...due.ids, ...gone.ids, ...lost.ids]);
    expect(after.map(x => x.at)).toEqual(before.map(x => x.at));
    expect(after.map(x => x.status).sort()).toEqual(['CANCELLED', 'DUE', 'WRITTEN_OFF']);
    for (const id of [...due.ids, ...gone.ids, ...lost.ids]) expect((await resolves(id)).map(x => x.outcome)).toEqual(['RETURNED']);
    // The Delivery list still says when he came back.
    expect(await listRow(due.orders[0]!)).toMatchObject({ handover_status: 'DUE', back_at: expect.any(String) });
  });

  it('at the same moment: two presses, press and receipt, press and Due, press and a new order end in one clean state', async () => {
    for (let i = 0; i < 3; i += 1) {
      const one = await out(2);
      const both = await Promise.all([press('Cashier', one.rider, one.ids), press('Cashier2', one.rider, one.ids)]);
      expect(both.map(x => x.statusCode)).toEqual([200, 200]);
      expect(await audits(one.rider)).toHaveLength(1);
      expect(new Set((await stored(one.ids)).map(x => x.at)).size).toBe(1);

      const two = await out();
      const [p, r] = await Promise.all([press('Cashier', two.rider, two.ids), receipt(two.rider, two.ids, '300.00', 'Cashier2')]);
      expect([p.statusCode, r.statusCode]).toEqual([200, 201]);
      expect((await stored(two.ids))[0]!.status).toBe('SETTLED');

      const three = await out();
      const [q, d] = await Promise.all([press('Cashier', three.rider, three.ids), h.call('Cashier2', 'POST', `/api/pos/orders/${three.orders[0]!.id}/due`, { customer_name: 'Hina' })]);
      expect([q.statusCode, d.statusCode]).toEqual([200, 200]);

      const four = await out();
      const next = await delivery();
      const [w, n] = await Promise.all([press('Cashier', four.rider, four.ids),
        send('Cashier2', `/api/pos/riders/${four.rider}/handovers`, { order_ids: [next.id], confirm_not_ready: true })]);
      expect(n.statusCode).toBe(201);
      expect([200, 409]).toContain(w.statusCode);
      expect((await stored(four.ids))[0]!.at).not.toBeNull();
      expect((await stored([n.json().slip.handovers[0].id]))[0]!.at).toBeNull();
      expect(await audits(four.rider)).toHaveLength(1);
    }
  });
});

describe('late, lists and reports', () => {
  it('late ends at the return: rider row, hand-over list, Dispatcher; times by the return, and without one by the receipt', async () => {
    const { rider, orders, ids } = await out(2);
    await backdate(ids, 60); // 45 minutes of the area: 15 late
    expect(Date.parse((await outstanding(rider)).rider.next_due_at)).toBeLessThan(Date.now());
    const lateIds = async () => ((await s.get(`/api/pos/rider-handovers?late=true&rider_id=${rider}`)) as Json[]).map(x => x.id);
    expect((await lateIds()).sort()).toEqual([...ids].sort());
    expect(await dispatcherOf(rider)).toMatchObject({ state: 'LATE', avg_round_trip_minutes: null });
    expect(await listRow(orders[0]!)).toMatchObject({ back_at: null, rider_avg_minutes: null });
    const counts = async () => s.get(`/api/pos/orders/delivery-counts?${RANGE}`);
    const was = await counts();
    await press('Cashier', rider, ids);
    expect((await outstanding(rider)).rider.next_due_at).toBeNull();
    expect(await lateIds()).toEqual([]);
    const at = (await outstanding(rider)).rider.returned_at;
    const now = await dispatcherOf(rider);
    expect(now).toMatchObject({ state: 'BACK', avg_round_trip_minutes: 60, outstanding: '600.00' });
    expect(now.orders[0]).toMatchObject({ status: 'OUT', back_at: at, late: true, late_minutes: 15, round_trip_minutes: 60, to_collect: '300.00' });
    expect(await listRow(orders[0]!)).toMatchObject({ handover_status: 'OUT', back_at: at, rider_avg_minutes: 60, rider_orders: 2, payment_state: 'WITH_RIDER' });
    const then = await counts();
    expect([then.ENTERED - was.ENTERED, was.NOT_ENTERED - then.NOT_ENTERED]).toEqual([2, 2]);
    expect(((await s.get(`/api/pos/orders?${RANGE}&view=delivery&delivery_step=ENTERED&limit=100`)) as Json[]).map(x => x.id)).toContain(orders[0]!.id);
    // His money an hour later does not move the return.
    await receipt(rider, ids, '600.00');
    await a.asOwner(q => q(`UPDATE pos_rider_handover SET settled_at = settled_at + interval '1 hour' WHERE id = ANY($1::uuid[])`, [ids]));
    expect(await listRow(orders[0]!)).toMatchObject({ handover_status: 'SETTLED', back_at: at, rider_avg_minutes: 60 });
    const today = s.today;
    const hub = async (id: string) => ((await s.get(`/api/pos/rider-hub/performance?from=${addDays(today, -1)}&to=${addDays(today, 1)}`)).riders as Json[]).find(x => x.rider_id === id)!;
    expect(await hub(rider)).toMatchObject({ avg_round_trip_minutes: 60 });
    // On time by the return, though the money came after the due time.
    const good = await out();
    await press('Cashier', good.rider, good.ids);
    await receipt(good.rider, good.ids, '300.00');
    await a.asOwner(q => q(`UPDATE pos_rider_handover SET settled_at = due_at + interval '5 minutes' WHERE id = ANY($1::uuid[])`, [good.ids]));
    expect(await hub(good.rider)).toMatchObject({ on_time: 1, late: 0 });
    // Without a press: the time of his money, as before.
    const plain = await out();
    await backdate(plain.ids, 30);
    await receipt(plain.rider, plain.ids, '300.00');
    const settledAt = (await dispatcherOf(plain.rider)).orders[0].back_at;
    expect(Date.parse(settledAt)).toBe(((await a.rows('SELECT settled_at FROM pos_rider_handover WHERE id = $1', [plain.ids[0]]))[0]!.settled_at as Date).getTime());
    expect(await listRow(plain.orders[0]!)).toMatchObject({ back_at: settledAt, rider_avg_minutes: 30 });
  });

  it('the "late" alert: one not sent yet is never sent; one that was sent is resolved "RETURNED" by who pressed', async () => {
    await f.drainOutbox();
    const alerts = (id: string) => a.rows(`SELECT resolution FROM notification WHERE entity_id = $1 AND event_type = 'pos.rider_overdue'`, [id]);
    const fire = async (id: string) => {
      await h.admin.query(`UPDATE outbox_event SET next_attempt_at = clock_timestamp() WHERE entity_id = $1 AND event_type = 'pos.rider_overdue' AND processed_at IS NULL`, [id]);
      await f.drainOutbox();
    };
    const early = await out();
    await press('Cashier', early.rider, early.ids);
    await f.drainOutbox();
    await fire(early.ids[0]!);
    expect(await alerts(early.ids[0]!)).toEqual([]);
    const late = await out();
    await fire(late.ids[0]!);
    expect((await alerts(late.ids[0]!)).map(x => x.resolution)).toEqual([null, null]);
    await press('Cashier2', late.rider, late.ids);
    await f.drainOutbox();
    for (const { resolution } of await alerts(late.ids[0]!)) expect(resolution).toMatchObject({ outcome: 'RETURNED', by_name: 'Cashier2 Person', counter_name: null });
  });

  it('without pos.rider.view the return is not given away: counts null, the filter refused, no time on the row', async () => {
    const { rider, orders, ids } = await out();
    await press('Cashier', rider, ids);
    const counts = await s.get(`/api/pos/orders/delivery-counts?${RANGE}`, 'NoRiders');
    expect([counts.ENTERED, counts.NOT_ENTERED, counts.DELIVERED]).toEqual([null, null, null]);
    for (const step of ['ENTERED', 'NOT_ENTERED']) expect((await h.call('NoRiders', 'GET', `/api/pos/orders?${RANGE}&view=delivery&delivery_step=${step}`)).statusCode).toBe(403);
    const row = ((await s.get(`/api/pos/orders?${RANGE}&view=delivery&limit=100`, 'NoRiders')) as Json[]).find(x => x.id === orders[0]!.id)!;
    expect(row.back_at).toBeNull();
    const history = await s.get(`/api/pos/orders/${orders[0]!.id}/history`, 'NoRiders');
    expect(JSON.stringify(history)).not.toContain('rider_name');
    expect(history.events.map((x: Json) => x.kind)).toContain('RIDER_HANDOVER');
    expect(history.events.map((x: Json) => x.kind)).not.toContain('RIDER_RETURNED');
  });

  it('the order\'s history and the Activity name it', async () => {
    const { rider, orders, ids } = await out();
    await press('Cashier2', rider, ids);
    const events = (await s.get(`/api/pos/orders/${orders[0]!.id}/history`)).events as Json[];
    expect(events.at(-1)).toMatchObject({ kind: 'RIDER_RETURNED', by_name: 'Cashier2 Person', details: { rider_name: (await outstanding(rider)).rider.name } });
    const activity = JSON.stringify(await s.get('/api/activity?section=ORDERS', 'Owner'));
    expect(activity).toContain('ki wapsi likhi');
  });
});

describe('over the day close', () => {
  it('a rider who is back but owes is still asked for at the close; the next day one press marks his carried order too', async () => {
    const { rider, ids } = await out();
    const away = await out();
    await press('Cashier', rider, ids);
    const day = days[0]!;
    for (const x of await a.rows(`SELECT o.id FROM pos_order o LEFT JOIN pos_rider_handover h ON h.order_id = o.id WHERE o.paid_at IS NULL AND h.id IS NULL
      AND NOT EXISTS (SELECT 1 FROM pos_cancellation c WHERE c.order_id = o.id AND c.scope = 'ORDER')`)) {
      await s.post('Manager', `/api/pos/orders/${x.id}/cancellations`, { scope: 'ORDER', reason: 'Test end', expected_amount: '300', food_came_back: true });
    }
    for (const who of ['Cashier', 'Cashier2']) await a.closeShift(who);
    const blocked = await h.call('Manager', 'POST', `/api/pos/days/${day}/close`, {});
    expect(answer(blocked)).toEqual({ status: 409, error: 'DAY_HAS_RIDERS_OUT' });
    expect(blocked.json().blockers.riders_out.riders.map((x: Json) => x.rider_id)).toEqual(expect.arrayContaining([rider, away.rider]));
    expect((await h.call('Manager', 'POST', `/api/pos/days/${day}/close`, { riders_out_confirm: blocked.json().blockers.riders_out.confirm })).statusCode).toBe(200);
    await a.moveDay(day, addDays(s.today, -1));
    // No day open: the return can still be written. Then the next day.
    const report = await s.get(`/api/pos/reports/day?day_id=${day}`);
    expect((await press('Cashier', away.rider, away.ids)).statusCode).toBe(200);
    expect(await s.get(`/api/pos/reports/day?day_id=${day}`)).toEqual({ ...report, server_time: expect.anything() });
    days.push((await s.post('Owner', '/api/pos/days/start', {})).json().id);
    await f.openShift('Cashier', m.counter, '0');
    expect((await dispatcherOf(away.rider)).orders[0]).toMatchObject({ carried: true, status: 'OUT', back_at: expect.any(String) });
    expect((await receipt(away.rider, away.ids, '300.00')).statusCode).toBe(201);
    expect((await f.currentShift('Cashier')).figures.expected_cash).toBe('300.00');
  });
});

describe('the migration', () => {
  const MIGRATION = '202612310950_pos_rider_return';
  const connectionString = process.env.TEST_DATABASE_URL!;
  const schema = `uic8m_${Date.now()}`;
  const admin = new Pool({ connectionString, options: `-c search_path=${schema}` });
  const shape = async () => (await admin.query<{ line: string }>(
    `SELECT 'col ' || column_name || ' ' || data_type || ' ' || is_nullable AS line FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'pos_rider_handover'
     UNION ALL SELECT 'con ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'pos_rider_handover'::regclass
     UNION ALL SELECT 'trg ' || pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'pos_rider_handover'::regclass AND NOT tgisinternal
     UNION ALL SELECT 'fun ' || pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname LIKE 'pos_guard%hand%' ORDER BY 1`, [schema])).rows.map(x => x.line);
  afterAll(async () => { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end(); });

  it('Down puts the table back, Up again is identical; the new function names its schema', async () => {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await runAuthoritativeMigrate(connectionString, schema);
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    const up = await shape();
    expect(up.join('\n')).toMatch(/pos_guard_handover_returned[\s\S]*SET search_path TO '?"?uic8m_\d+"?'?, '?pg_temp/);
    await runAuthoritativeMigrateDown(connectionString, schema);
    expect((await shape()).join('\n')).not.toContain('returned');
    await runAuthoritativeMigrate(connectionString, schema);
    await runAuthoritativeMigrateDownTo(connectionString, schema, MIGRATION);
    expect(await shape()).toEqual(up);
  }, 120_000);

  it('Down is refused once a return is written', async () => {
    const down = (await import('node:fs')).readFileSync(`migrations/${MIGRATION}.sql`, 'utf8').split('-- Down Migration')[1]!;
    const client = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await expect(client.query(down)).rejects.toThrow(/refused: the return of a rider is written/);
    } finally { await client.query('ROLLBACK'); client.release(); }
  });
});
