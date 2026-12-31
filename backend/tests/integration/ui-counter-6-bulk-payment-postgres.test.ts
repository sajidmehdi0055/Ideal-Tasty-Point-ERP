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

/**
 * Mahir 11.3 meets UI Counter 6 (mahir-11.3-tax-bill-number-contract.md 10, pass B 4): with cash 15 % and digital 8 % the
 * bulk payment sends `digital_total` for a digital method and `due` for cash. Both requests accept exactly those figures,
 * and refuse the cash total for a digital method without taking anything.
 */
describe('bulk payment with two tax rates (cash 15 %, digital 8 %)', () => {
  let card: string;
  const t = {} as Record<'CASH' | 'DIGITAL' | 'R4' | 'R5' | 'R6', Json>;
  const digitalReceipt = (picked: Json[], amount: (row: Json) => string) => ({
    handovers: picked.map(row => ({ handover_id: row.handover_id, method_id: card, reference: 'TX-1' })), change_slip_ids: [],
    expected_total: picked.reduce((sum, row) => sum + Number(amount(row)), 0).toFixed(2),
  });

  beforeAll(async () => {
    card = (await f.readMethods()).card;
    await h.ok('Owner', 'PUT', '/api/pos/bill-settings', {
      tax: { mode: 'EXCLUSIVE', rate: '15', digital_rate: '8', label: 'GST' }, receipt_header: null, receipt_footer: null, bill_mark: 'ITP',
      method_groups: [{ method_id: card, tax_group: 'DIGITAL' }],
    });
    // 1,000 of food, no delivery charge: 1,150 by cash, 1,080 digitally.
    for (const name of ['CASH', 'DIGITAL', 'R4', 'R5', 'R6'] as const) t[name] = await f.send('Cashier', f.delivery([ITEM(m.pepsi.size, 10, '1000.00')], '1000.00'));
    await posted('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [t.R4.id, t.R5.id, t.R6.id], confirm_not_ready: true });
  }, 120_000);

  it('the table rows carry both totals; tax off rows of before carried none', async () => {
    const list = await rows();
    for (const order of Object.values(t)) expect(list.get(order.id)).toMatchObject({ due: '1150.00', digital_total: '1080.00' });
    // Paid bills owe nothing at either rate.
    expect(list.get(o.PLAIN.id)).toMatchObject({ due: '0.00', digital_total: null });
  });

  it('an order not with a rider: cash pays `due`, a digital method pays `digital_total`; `due` by a digital method is refused', async () => {
    const list = await rows();
    const [byCash, byCard] = [list.get(t.CASH.id)!, list.get(t.DIGITAL.id)!];
    const before = await drawer('Cashier');
    const cashBill = await posted('Cashier', `/api/pos/orders/${t.CASH.id}/payments`,
      { expected_bill_total: byCash.due, parts: [{ method_id: cash, amount: byCash.due, tendered: byCash.due }] });
    expect(cashBill.bill).toMatchObject({ total: '1150.00', tax: { amount: '150.00' } });
    const wrong = await post('Cashier', `/api/pos/orders/${t.DIGITAL.id}/payments`,
      { expected_bill_total: byCard.due, parts: [{ method_id: card, amount: byCard.due, reference: 'TX-1' }] });
    expect([wrong.statusCode, wrong.json().error]).toEqual([409, 'BILL_TOTAL_CHANGED']);
    const cardBill = await posted('Cashier', `/api/pos/orders/${t.DIGITAL.id}/payments`,
      { expected_bill_total: byCard.digital_total, parts: [{ method_id: card, amount: byCard.digital_total, reference: 'TX-1' }] });
    expect(cardBill.bill).toMatchObject({ total: '1080.00', tax: { amount: '80.00' } });
    // Only the cash bill is in the drawer.
    expect(await drawer('Cashier')).toBeCloseTo(before + 1150, 2);
    const after = await rows();
    for (const order of [t.CASH, t.DIGITAL]) expect(after.get(order.id)).toMatchObject({ payment_state: 'PAID', due: '0.00', digital_total: null });
    // The find box of the table knows the bill's mark (pass B 3).
    const label = cardBill.bill.bill_label as string;
    expect(label).toBe(`ITP-${cardBill.bill.bill_number}`);
    expect(after.get(t.DIGITAL.id)!.bill_label).toBe(label);
    const found = async (text: string) => ((await h.ok('Cashier', 'GET', `/api/pos/orders?${range}&view=delivery&find=${encodeURIComponent(text)}`)).json() as Json[]).map(row => row.id);
    expect(await found(label)).toEqual([t.DIGITAL.id]);
    expect(await found(`itp${cardBill.bill.bill_number}`)).toEqual([t.DIGITAL.id]);
    expect(await found(`XY-${cardBill.bill.bill_number}`)).toEqual([]);
    expect(await found(`B-${cardBill.bill.bill_number}`)).toEqual([t.DIGITAL.id]);
  });

  it("a rider's bills by a digital method: the sum of `digital_total` is accepted, the sum of `due` refused; by cash the sum of `due`", async () => {
    const list = await rows();
    const [r4, r5, r6] = [t.R4, t.R5, t.R6].map(order => list.get(order.id)!) as [Json, Json, Json];
    const url = `/api/pos/riders/${rider}/receipts`;
    const before = await drawer('Cashier');
    const wrong = await post('Cashier', url, digitalReceipt([r4, r5], row => row.due));
    expect(wrong.statusCode).toBe(409);
    expect(await drawer('Cashier')).toBe(before);
    const digital = await posted('Cashier', url, digitalReceipt([r4, r5], row => row.digital_total));
    expect(digital.receipt.orders_total).toBe('2160.00');
    expect(await drawer('Cashier')).toBe(before);
    const byCash = await posted('Cashier', url, receiptOf([r6]));
    expect(byCash.receipt.orders_total).toBe('1150.00');
    expect(await drawer('Cashier')).toBeCloseTo(before + 1150, 2);
    expect(byCash.rider.outstanding).toBe('0.00');
    const after = await rows();
    for (const order of [t.R4, t.R5, t.R6]) expect(after.get(order.id)).toMatchObject({ payment_state: 'PAID', due: '0.00' });
  });

  // Joined with UI Counter 7 (the "Due" button): what the bulk payment reads and sends for an order in Due orders.
  it('a Due order: its row keeps both totals and is paid once, as a bill; its old rider slip takes no money for it', async () => {
    const make = () => f.send('Cashier', f.delivery([ITEM(m.pepsi.size, 10, '1000.00')], '1000.00'));
    const [plain, wasOut, stillOut] = [await make(), await make(), await make()];
    await posted('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [wasOut.id, stillOut.id], confirm_not_ready: true });
    for (const order of [plain, wasOut]) await posted('Cashier', `/api/pos/orders/${order.id}/due`, { customer_name: 'Hina Shah' }, 200);
    const list = await rows();
    // Not WITH_RIDER any more: the screen builds a bill payment for it, never a line of the rider's receipt.
    expect(list.get(plain.id)).toMatchObject({ payment_state: 'UNPAID', in_due_since: expect.any(String), due: '1150.00', digital_total: '1080.00' });
    expect(list.get(wasOut.id)).toMatchObject({ payment_state: 'UNPAID', handover_status: 'DUE', in_due_since: expect.any(String), due: '1150.00', digital_total: '1080.00' });
    expect(list.get(stillOut.id)).toMatchObject({ payment_state: 'WITH_RIDER', handover_status: 'OUT', in_due_since: null });
    const before = await drawer('Cashier');
    // A receipt that still names the Due order's slip is refused whole, by cash and by card.
    const url = `/api/pos/riders/${rider}/receipts`;
    const both = [list.get(wasOut.id)!, list.get(stillOut.id)!];
    expect((await post('Cashier', url, receiptOf(both))).statusCode).toBe(409);
    expect((await post('Cashier', url, digitalReceipt(both, row => row.digital_total))).statusCode).toBe(409);
    // By a digital method: `digital_total`, not `due`; a second payment of the same order (another key) is refused.
    const byCard = (order: Json, amount: string) => post('Cashier', `/api/pos/orders/${order.id}/payments`, { expected_bill_total: amount, parts: [{ method_id: card, amount, reference: 'TX-2' }] });
    expect((await byCard(plain, '1150.00')).statusCode).toBe(409);
    const paid = await byCard(plain, '1080.00');
    expect([paid.statusCode, paid.json().bill.total]).toEqual([201, '1080.00']);
    expect((await byCard(plain, '1080.00')).statusCode).toBe(409);
    const byCash = (order: Json) => post('Cashier', `/api/pos/orders/${order.id}/payments`, { expected_bill_total: '1150.00', parts: [{ method_id: cash, amount: '1150.00', tendered: '1150.00' }] });
    expect((await byCash(plain)).statusCode).toBe(409);
    expect((await byCash(wasOut)).statusCode).toBe(201);
    expect((await byCash(wasOut)).statusCode).toBe(409);
    expect(await drawer('Cashier')).toBeCloseTo(before + 1150, 2);
    // The rider owes only the order that is still out; nothing of the Due order is left with him.
    const rest = await posted('Cashier', url, receiptOf([list.get(stillOut.id)!]));
    expect(rest.rider.outstanding).toBe('0.00');
    const after = await rows();
    for (const order of [plain, wasOut, stillOut]) expect(after.get(order.id)).toMatchObject({ payment_state: 'PAID', due: '0.00', digital_total: null });
    expect((await h.admin.query('SELECT count(*)::int AS n FROM pos_bill WHERE order_id = ANY($1::uuid[])', [[plain.id, wasOut.id, stillOut.id]])).rows[0].n).toBe(3);
  }, 60_000);
});
