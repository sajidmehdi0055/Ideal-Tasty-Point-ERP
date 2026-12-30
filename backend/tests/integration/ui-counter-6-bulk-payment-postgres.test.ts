import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { ITEM, key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * UI Counter 6 on real PostgreSQL (docs/engineering/ui-counter-6-bulk-actions-contract.md 3): the bulk payment sends
 * the amounts of the Delivery orders table (`due`) through the two existing requests. These tests prove that `due` is
 * exactly what both accept — with tax, discount, cancelled items and delivery charge — that two cashiers may settle
 * different bills of one rider, each into his own drawer, and that a repeat or a second cashier never takes a bill twice.
 */
const h = createHarness('uic6');
const f = pos3(h);
let m: Menu;
let cash: string;
const shifts: Record<string, string> = {};
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const post = (who: string, url: string, body: Json, idempotency = key()) => h.call(who, 'POST', url, body, { 'idempotency-key': idempotency });
async function posted(who: string, url: string, body: Json, status = 201): Promise<Json> {
  const response = await post(who, url, body);
  if (response.statusCode !== status) throw new Error(`${url}: ${response.statusCode} ${response.body}`);
  return response.json();
}
const o = {} as Record<'PLAIN' | 'CUT' | 'R1' | 'R2' | 'R3', Json>;
let rider: string;
let range: string;
const rows = async (): Promise<Map<string, Json>> => {
  const list = (await h.ok('Cashier', 'GET', `/api/pos/orders?${range}&view=delivery`)).json() as Json[];
  return new Map(list.map(row => [row.id as string, row]));
};
const drawer = async (who: string) => Number((await h.ok('Manager', 'GET', `/api/pos/shifts/${shifts[who]}`)).json().figures.expected_cash);
const receiptOf = (picked: Json[]) => ({
  handovers: picked.map(row => ({ handover_id: row.handover_id, method_id: cash })), change_slip_ids: [],
  expected_total: picked.reduce((sum, row) => sum + Number(row.due), 0).toFixed(2),
});

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('Cashier2', 'CASHIER');
  ({ m, methods: { cash } } = await f.setUpMenu());
  range = `from=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`;
  shifts.Cashier = (await f.openShift('Cashier', m.counter, '0')).id;
  shifts.Cashier2 = (await f.openShift('Cashier2', m.counter2, '0')).id;
  await h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax: { mode: 'EXCLUSIVE', rate: '16', label: 'GST' }, receipt_header: null, receipt_footer: null });
  const area = await h.deliveryAreaFixture('130', 45);
  const two = () => f.send('Cashier', { ...f.delivery([ITEM(m.pizza.medium, 1, '1200.00'), ITEM(m.mango.size, 1, '300.00')], '1500.00'), ...area.fields });
  // An item cancelled and an odd discount, so that tax and rounding matter.
  const cut = async (order: Json) => {
    const mango = order.lines.find((l: Json) => l.menu_item_size_id === m.mango.size);
    await posted('Manager', `/api/pos/orders/${order.id}/cancellations`, { scope: 'LINES', lines: [{ line_id: mango.id, quantity: 1 }], reason: 'Changed mind', expected_amount: '300' });
    await posted('Manager', `/api/pos/orders/${order.id}/discounts`, { line_id: null, kind: 'AMOUNT', value: '37', reason: 'Regular guest', expected_amount: '37' });
  };
  for (const name of ['PLAIN', 'CUT', 'R1', 'R2', 'R3'] as const) o[name] = await two();
  await cut(o.CUT);
  await cut(o.R1);
  rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  await posted('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [o.R1.id, o.R2.id, o.R3.id], confirm_not_ready: true });
}, 180_000);
afterAll(async () => { await h.tearDown(); });

describe('bulk payment: the listed amounts through the existing requests', () => {
  it("an order not with a rider: `due` is accepted as the bill's total, with tax, discount and a cancelled item", async () => {
    const list = await rows();
    const before = await drawer('Cashier');
    let sum = 0;
    for (const name of ['PLAIN', 'CUT'] as const) {
      const due = list.get(o[name].id)!.due as string;
      const paid = await posted('Cashier', `/api/pos/orders/${o[name].id}/payments`, { expected_bill_total: due, parts: [{ method_id: cash, amount: due, tendered: due }] });
      expect(paid.bill.total).toBe(due);
      sum += Number(due);
    }
    expect(list.get(o.CUT.id)!.due).not.toBe(list.get(o.PLAIN.id)!.due);
    expect(await drawer('Cashier')).toBeCloseTo(before + sum, 2);
  });

  it('two cashiers settle different bills of one rider, each into his own drawer; a repeat gives the same receipt, a bill taken by the other is refused whole', async () => {
    const list = await rows();
    const [r1, r2, r3] = [o.R1, o.R2, o.R3].map(order => list.get(order.id)!) as [Json, Json, Json];
    const before = { one: await drawer('Cashier'), two: await drawer('Cashier2') };
    const url = `/api/pos/riders/${rider}/receipts`;
    const same = key();
    const first = await post('Cashier', url, receiptOf([r1, r2]), same);
    expect([first.statusCode, first.body.slice(0, 200)]).toEqual([201, expect.any(String)]);
    const repeat = await post('Cashier', url, receiptOf([r1, r2]), same);
    expect(repeat.statusCode).toBe(201);
    expect(repeat.json().receipt.id).toBe(first.json().receipt.id);
    expect(await drawer('Cashier')).toBeCloseTo(before.one + Number(r1.due) + Number(r2.due), 2);
    // Cashier2's list still showed r2: nothing of his request is taken, r3 included.
    const late = await post('Cashier2', url, receiptOf([r2, r3]));
    expect([late.statusCode, late.json().error]).toEqual([409, 'HANDOVER_NOT_OUT']);
    expect(await drawer('Cashier2')).toBe(before.two);
    const third = await post('Cashier2', url, receiptOf([r3]));
    expect(third.statusCode).toBe(201);
    expect(await drawer('Cashier2')).toBeCloseTo(before.two + Number(r3.due), 2);
    expect(third.json().rider.outstanding).toBe('0.00');
    for (const order of [o.R1, o.R2, o.R3]) expect((await rows()).get(order.id)).toMatchObject({ payment_state: 'PAID', due: '0.00' });
  });
});
