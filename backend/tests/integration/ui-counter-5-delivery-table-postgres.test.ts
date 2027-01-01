import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * UI Counter 5 on real PostgreSQL (docs/engineering/ui-counter-5-delivery-table-contract.md 3): `view=delivery` rows
 * (kitchen step, planned rider, the hand-over's times, target, average), the step / rider / date / find filters, the
 * chips' counts against the listed rows, what is hidden without pos.rider.view and customer.view, branch isolation, 403.
 */
const h = createHarness('uic5');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OTHER_BRANCH = 'branch-other';
async function posted(who: string, url: string, body: Json, status = 201): Promise<Json> {
  const response = await h.call(who, 'POST', url, body, { 'idempotency-key': key() });
  if (response.statusCode !== status) throw new Error(`${url}: ${response.statusCode} ${response.body}`);
  return response.json();
}

const o = {} as Record<'WAIT' | 'PLAN' | 'PART' | 'ADDED' | 'OUT' | 'BACK' | 'PAID', Json>;
const handover = {} as Record<'OUT' | 'BACK', string>;
let area: { id: string; fields: Record<string, string> };
let imran: string;
let asif: string;
let range = '';

const list = async (filter = '', who = 'Cashier'): Promise<Json[]> =>
  (await h.ok(who, 'GET', `/api/pos/orders?${range}&view=delivery&order_type=DELIVERY,MARKET_DELIVERY${filter}`)).json();
const ids = async (filter: string) => (await list(filter)).map(row => row.id as string).sort();
const idsOf = (...names: (keyof typeof o)[]) => names.map(name => o[name].id as string).sort();
const row = async (name: keyof typeof o, who = 'Cashier') => (await list('', who)).find(entry => entry.id === o[name].id)!;

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('NoCustomer', 'CASHIER', { overrides: [['customer.view', 'DENY'], ['pos.payment.credit', 'DENY'], ['customer.credit.collect', 'DENY']] });
  await h.addUser('NoRider', 'CASHIER', { overrides: [['pos.rider.view', 'DENY'], ['pos.delivery.handover', 'DENY'], ['pos.rider.receive', 'DENY']] });
  await h.addUser('OtherOwner', 'OWNER', { branch: OTHER_BRANCH });
  ({ m } = await f.setUpMenu());
  await h.addUser('PizzaScreen', 'STATION', { department: m.pizzaDept });
  const start = new Date(Date.now() - 60_000).toISOString();
  range = `from=${encodeURIComponent(start)}&to=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`;
  await f.openShift('Cashier', m.counter, '0');
  area = await h.deliveryAreaFixture('100', 45);
  imran = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  asif = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Asif'), phone: '0300 4445556' })).json().id;
  const burger = () => f.send('Cashier', { ...f.delivery(f.burger(1), '850.00'), ...area.fields });
  o.WAIT = await burger();
  o.PLAN = await burger();
  await h.ok('Cashier', 'PUT', `/api/pos/orders/${o.PLAN.id}/planned-rider`, { rider_id: asif, expected_rider_id: null });
  // PART: two departments, the pizza Ready.
  o.PART = await f.send('Cashier', { ...f.delivery([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.mango.size, 1, '300.00')], '1500.00'), ...area.fields });
  const pizzaTicket = o.PART.lines.find((l: Json) => l.menu_item_size_id === m.pizza.medium).ticket_id;
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${pizzaTicket}/ready`, {}, 200);
  // ADDED: a pizza Ready, then a second pizza added.
  o.ADDED = await f.send('Cashier', { ...f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'), ...area.fields });
  await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${o.ADDED.tickets[0].id}/ready`, {}, 200);
  await posted('Cashier', `/api/pos/orders/${o.ADDED.id}/lines`, { menu_version: '1', expected_batch_total: '1200.00', lines: [ITEM(m.pizza.medium, 1, '1200.00')] });
  o.OUT = await burger();
  o.BACK = await burger();
  // One slip: a second one would write his return from the first (UI Counter 8).
  const { slip } = await posted('Cashier', `/api/pos/riders/${imran}/handovers`, { order_ids: [o.OUT.id, o.BACK.id], confirm_not_ready: true });
  for (const name of ['OUT', 'BACK'] as const) handover[name] = slip.handovers.find((x: Json) => x.order_id === o[name].id).id;
  await posted('Cashier', `/api/pos/rider-handovers/${handover.BACK}/delivered`, {}, 200);
  await posted('Cashier', `/api/pos/riders/${imran}/receipts`, { handovers: [{ handover_id: handover.BACK }], change_slip_ids: [], expected_total: '950.00' });
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('view=delivery rows', () => {
  it('kitchen step, planned rider, hand-over times, target and average from the existing records', async () => {
    expect(await row('WAIT')).toMatchObject({ kitchen_step: 'PROCESSING', planned_rider_id: null, planned_rider_name: null, handover_id: null, handed_at: null,
      delivered_at: null, back_at: null, target_minutes: 45, area_name: expect.any(String), customer_phone: expect.any(String), delivery_address: expect.any(String),
      placed_by_name: 'Cashier Person', grand_total: '950.00' });
    expect(await row('PLAN')).toMatchObject({ planned_rider_id: asif, planned_rider_name: expect.stringContaining('Asif'), rider_id: null, rider_avg_minutes: null });
    expect((await row('PART')).kitchen_step).toBe('PARTIAL');
    expect((await row('ADDED')).kitchen_step).toBe('ITEM_UPDATE');
    expect(await row('OUT')).toMatchObject({ kitchen_step: 'SERVED', payment_state: 'WITH_RIDER', rider_id: imran, rider_name: expect.stringContaining('Imran'),
      rider_phone: '0300 1112223', handover_id: handover.OUT, slip_id: expect.any(String), handover_status: 'OUT', handed_at: expect.any(String), due_at: expect.any(String),
      delivered_at: null, back_at: null, target_minutes: 45, rider_orders: 1, rider_avg_minutes: 0 });
    expect(await row('BACK')).toMatchObject({ handover_status: 'SETTLED', payment_state: 'PAID', delivered_at: expect.any(String), back_at: expect.any(String), due: '0.00' });
  });

  it('is paged like the list; board and full rows are unchanged (no delivery columns)', async () => {
    const first = await h.ok('Cashier', 'GET', `/api/pos/orders?${range}&view=delivery&limit=2`);
    expect(first.json()).toHaveLength(2);
    const cursor = String(first.headers['x-next-cursor']);
    const next = (await h.ok('Cashier', 'GET', `/api/pos/orders?${range}&view=delivery&limit=500&cursor=${cursor}`)).json() as Json[];
    expect([...first.json(), ...next].map((entry: Json) => entry.id)).toEqual((await list()).map(entry => entry.id));
    for (const view of ['board', 'full']) {
      const rows = (await h.ok('Cashier', 'GET', `/api/pos/orders?${range}&view=${view}`)).json() as Json[];
      expect(rows[0]).not.toHaveProperty('kitchen_step');
      expect(rows[0]).not.toHaveProperty('customer_phone');
    }
  });
});

describe('filters', () => {
  it('delivery step, kitchen step, assigned rider (planned or handed), date kind and find', async () => {
    const waiting = ['WAIT', 'PART', 'ADDED'] as const;
    expect(await ids('&delivery_step=AWAITING_RIDER')).toEqual(idsOf(...waiting));
    expect(await ids('&delivery_step=RIDER_ASSIGNED')).toEqual(idsOf('PLAN'));
    expect(await ids('&delivery_step=NOT_HANDED_OVER')).toEqual(idsOf(...waiting, 'PLAN'));
    expect(await ids('&delivery_step=HANDED_OVER')).toEqual(idsOf('OUT', 'BACK'));
    expect(await ids('&delivery_step=DELIVERED')).toEqual(idsOf('BACK'));
    expect(await ids('&delivery_step=ENTERED')).toEqual(idsOf('BACK'));
    expect(await ids('&delivery_step=PAID')).toEqual(idsOf('BACK'));
    expect(await ids('&kitchen_step=PARTIAL')).toEqual(idsOf('PART'));
    expect(await ids('&kitchen_step=ITEM_UPDATE&delivery_step=AWAITING_RIDER')).toEqual(idsOf('ADDED'));
    expect(await ids(`&assigned_rider_id=${asif}`)).toEqual(idsOf('PLAN'));
    expect(await ids(`&assigned_rider_id=${imran}`)).toEqual(idsOf('OUT', 'BACK'));
    expect(await ids('&date_of=RIDER_OUT')).toEqual(idsOf('OUT', 'BACK'));
    expect(await ids('&date_of=DELIVERED')).toEqual(idsOf('BACK'));
    expect(await ids('&date_of=PAID')).toEqual(idsOf('BACK'));
    expect(await ids(`&find=${o.WAIT.order_number}`)).toContain(o.WAIT.id);
    const phone = (await row('WAIT')).customer_phone as string;
    expect(await ids(`&find=${encodeURIComponent(phone.replace(/[^0-9]/g, '').slice(-6))}`)).toContain(o.WAIT.id);
    expect(await ids(`&find=${encodeURIComponent(`#${o.WAIT.order_number}`)}`)).toEqual(idsOf('WAIT'));
    expect(await ids(`&find=B-${(await row('BACK')).bill_number}`)).toEqual(idsOf('BACK'));
    expect(await ids(`&find=${encodeURIComponent("%' OR 1=1 --")}`)).toEqual([]);
  });

  it('the counts and the summary agree with the listed rows, whatever step is chosen', async () => {
    const rows = await list();
    const base = `${range}&order_type=DELIVERY,MARKET_DELIVERY`;
    const counts = (await h.ok('Cashier', 'GET', `/api/pos/orders/delivery-counts?${base}`)).json();
    expect(counts).toEqual({ PROCESSING: rows.filter(r => r.kitchen_step === 'PROCESSING').length, PARTIAL: 1, ITEM_UPDATE: 1, READY: 0, SERVED: 2,
      AWAITING_RIDER: 3, RIDER_ASSIGNED: 1, NOT_HANDED_OVER: 4, HANDED_OVER: 2, NOT_DELIVERED: 5, DELIVERED: 1, NOT_ENTERED: 5, ENTERED: 1, PAID: 1 });
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/delivery-counts?${base}&delivery_step=PAID&kitchen_step=READY`)).json()).toEqual(counts);
    expect((await h.ok('Cashier', 'GET', `/api/pos/orders/summary?${base}&delivery_step=HANDED_OVER`)).json()).toMatchObject({ count: 2, grand_total: '1900.00' });
  });
});

describe('who sees what', () => {
  it('without pos.rider.view no rider name, phone, times or average; without customer.view no phone or address', async () => {
    const hidden = await row('OUT', 'NoRider');
    expect(hidden).toMatchObject({ rider_name: null, planned_rider_name: null, rider_phone: null, handover_id: null, slip_id: null, handover_status: null, handed_at: null, due_at: null, delivered_at: null,
      back_at: null, rider_avg_minutes: null, rider_orders: null, customer_phone: expect.any(String) });
    expect((await row('PLAN', 'NoRider')).planned_rider_name).toBeNull();
    expect(await row('OUT', 'NoCustomer')).toMatchObject({ customer_phone: null, delivery_address: null, rider_name: expect.stringContaining('Imran') });
  });

  it('without pos.rider.view the hidden times cannot be filtered out either: 403 on list, summary, counts and CSV; those two counts null', async () => {
    await h.addUser('NoRiderReport', 'CASHIER', { overrides: [['pos.rider.view', 'DENY'], ['pos.delivery.handover', 'DENY'], ['pos.rider.receive', 'DENY'], ['pos.report.view', 'GRANT']] });
    for (const filter of ['date_of=RIDER_OUT', 'date_of=DELIVERED', 'delivery_step=DELIVERED', 'delivery_step=NOT_DELIVERED', 'delivery_step=ENTERED', 'delivery_step=NOT_ENTERED']) {
      for (const path of ['/api/pos/orders', '/api/pos/orders/summary', '/api/pos/orders/delivery-counts', '/api/pos/orders/export.csv']) {
        expect([path, filter, (await h.call('NoRiderReport', 'GET', `${path}?${range}&${filter}`)).statusCode]).toEqual([path, filter, 403]);
      }
    }
    expect((await h.ok('NoRiderReport', 'GET', `/api/pos/orders/delivery-counts?${range}`)).json()).toMatchObject({ DELIVERED: null, NOT_DELIVERED: null, HANDED_OVER: 2 });
    expect((await h.ok('NoRiderReport', 'GET', `/api/pos/orders/export.csv?${range}&date_of=PAID`)).statusCode).toBe(200);
  });

  it('another branch sees none and counts none; a department screen gets 403', async () => {
    expect(await list('', 'OtherOwner')).toEqual([]);
    const counts = (await h.ok('OtherOwner', 'GET', `/api/pos/orders/delivery-counts?${range}`)).json() as Record<string, number>;
    expect(Object.values(counts).every(value => value === 0)).toBe(true);
    expect((await h.ok('OtherOwner', 'GET', '/api/pos/orders/delivery-counts?state=DONE')).json()).toEqual(counts);
    for (const url of [`/api/pos/orders?${range}&view=delivery`, `/api/pos/orders/delivery-counts?${range}`]) {
      expect((await h.call('PizzaScreen', 'GET', url)).statusCode).toBe(403);
    }
    expect((await h.call('Cashier', 'GET', `/api/pos/orders/delivery-counts?${range}&limit=5`)).statusCode).toBe(400);
  });
});
