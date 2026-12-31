import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { key, pos3, type Menu } from './helpers/pos3-fixtures.js';

/**
 * The Counter's Orders list shows the bill's amount (docs/engineering/fix-orders-list-amount-contract.md, AC-1, AC-2),
 * on real PostgreSQL. After every step: the board row's `grand_total` = the order screen's `figures.bill_total` = the
 * Done orders list = the Unpaid list = the order's own live event, and it is the amount worked out by hand here.
 */
const h = createHarness('ordamt');
const f = pos3(h);
let m: Menu;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let stream: Awaited<ReturnType<typeof h.openStream>>;
let rider: string;
let near: Awaited<ReturnType<typeof h.deliveryAreaFixture>>;
let far: Awaited<ReturnType<typeof h.deliveryAreaFixture>>;
const from = new Date(Date.now() - 60_000).toISOString();

const get = async (path: string) => (await h.ok('Manager', 'GET', path)).json() as Json;
async function post(path: string, body: Json, who = 'Manager', status = 201): Promise<Json> {
  const response = await h.call(who, 'POST', path, body, { 'idempotency-key': key() });
  if (response.statusCode !== status) throw new Error(`${path}: ${response.statusCode} ${response.body}`);
  return response.json();
}
const setTax = (tax: Json | null) => h.ok('Manager', 'PUT', '/api/pos/bill-settings', { tax, receipt_header: null, receipt_footer: null });

/** The amount of the order everywhere it is shown, after the step just done, is `amount`. */
async function shows(id: string, amount: string, step: string) {
  const order = await get(`/api/pos/orders/${id}`);
  const start = await get('/api/pos/start');
  const to = new Date(Date.now() + 60_000).toISOString();
  const rowOf = async (path: string) => (await get(path) as Json[]).find(row => row.id === id);
  const board = [...start.board.in_kitchen, ...start.board.ready].find((row: Json) => row.id === id);
  const owes = !['PAID', 'CANCELLED', 'WRITTEN_OFF'].includes(order.payment_state);
  const live = await stream.waitFor(e => e.event === 'data' && e.data.id === id && String(e.data.version) === order.live_version);
  expect({
    step, screen: order.figures.bill_total, detail: order.grand_total, live: (live.data.fields as Json).grand_total,
    done_list: (await rowOf(`/api/pos/orders?view=full&from=${from}&to=${to}&limit=500`))?.grand_total,
    list: (await rowOf(`/api/pos/orders?from=${from}&to=${to}&limit=500`))?.grand_total,
    board: order.kitchen_status === 'DONE' ? amount : board?.grand_total,
    unpaid: owes ? (await rowOf('/api/pos/orders/unpaid?limit=100'))?.grand_total : amount,
  }).toEqual({ step, screen: amount, detail: amount, live: amount, done_list: amount, list: amount, board: amount, unpaid: amount });
  return order;
}
const discount = (id: string, body: Json) => post(`/api/pos/orders/${id}/discounts`, { line_id: null, reason: 'Regular guest', ...body });
const cancelLine = (id: string, line: string, amount: string) =>
  post(`/api/pos/orders/${id}/cancellations`, { scope: 'LINES', lines: [{ line_id: line, quantity: 1 }], reason: 'Changed mind', expected_amount: amount });
const lineOf = (order: Json, size: string) => order.lines.find((l: Json) => l.menu_item_size_id === size).id as string;
const pay = (id: string, amount: string) => post(`/api/pos/orders/${id}/payments`, f.payment(amount, [f.cash(amount)]));
const delivery = (area: typeof near, n = 1) => f.send('Cashier', { ...f.delivery(f.burger(n), `${850 * n}.00`), ...area.fields });
const handOver = (id: string) => post(`/api/pos/riders/${rider}/handovers`, { order_ids: [id], confirm_not_ready: true });

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  await h.addUser('Cashier', 'CASHIER');
  ({ m } = await f.setUpMenu());
  await f.openShift('Manager', m.counter, '1000');
  await f.openShift('Cashier', m.counter2, '1000');
  rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  near = await h.deliveryAreaFixture('150');
  far = await h.deliveryAreaFixture('250.50');
  stream = await h.openStream(h.users.Manager!.token, 'POS_ORDER');
  await stream.waitFor(e => e.event === 'hello');
}, 120_000);
afterAll(async () => {
  stream.close();
  await h.tearDown();
});

describe('the board row carries the bill amount, and every change of it reaches the live list', () => {
  it('line discount, order discount, both, removed, a part cancellation, items added, paid, refunded', async () => {
    const order = await f.send('Cashier', f.takeaway(f.seventeen(), '1700.00'));
    const { id } = order;
    expect(order.grand_total).toBe('1700.00');
    await shows(id, '1700.00', 'sent');
    await discount(id, { line_id: lineOf(order, m.pizza.medium), kind: 'AMOUNT', value: '200', expected_amount: '200' });
    await shows(id, '1500.00', 'line discount');
    const whole = (await discount(id, { kind: 'PERCENT', value: '10', expected_amount: '150' })).discount;
    await shows(id, '1350.00', 'both discounts');
    await cancelLine(id, lineOf(order, m.mango.size), '300');
    await shows(id, '1080.00', 'mango cancelled: 10% of 1 200');
    await h.ok('Manager', 'POST', `/api/pos/discounts/${whole.id}/remove`, { reason: 'Given by mistake' }, 200);
    await shows(id, '1200.00', 'order discount removed');
    await discount(id, { kind: 'AMOUNT', value: '33.33', expected_amount: '33.33' });
    await shows(id, '1166.67', 'a changed order discount');
    await post(`/api/pos/orders/${id}/lines`, { menu_version: '1', expected_batch_total: '850.00', lines: f.burger(1) }, 'Cashier');
    await shows(id, '2016.67', 'a burger added');
    const { bill } = await pay(id, '2016.67');
    await shows(id, '2016.67', 'paid');
    const part = (await h.admin.query('SELECT id FROM pos_payment WHERE bill_id = $1', [bill.id])).rows[0].id;
    await post(`/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: part, amount: '100' }], reason: 'Cold food', expected_refundable: '2016.67' });
    await shows(id, '2016.67', 'refunded after payment: the bill stays');
    await h.ok('Cashier', 'POST', `/api/pos/orders/${id}/done`, { confirm_not_ready: true }, 200);
    await shows(id, '2016.67', 'done');
  });

  it('delivery charge and its change, an area correction, out with a rider unpaid, his money received', async () => {
    const order = await delivery(near);
    const { id } = order;
    expect([order.items_total, order.grand_total]).toEqual(['850.00', '1000.00']);
    await shows(id, '1000.00', 'area charge 150');
    await h.ok('Cashier', 'PUT', `/api/pos/orders/${id}/delivery-charge`, { delivery_charge: '100', expected_delivery_charge: '150', reason: 'Near home' }, 200);
    await shows(id, '950.00', 'charge lowered to 100');
    await h.ok('Cashier', 'PUT', `/api/pos/orders/${id}/delivery`, {
      delivery_area_id: far.id, delivery_address: order.delivery_address, reason: 'Wrong area', expected_new_area_charge: '250.50',
      expected: { delivery_area_id: near.id, delivery_address: order.delivery_address, delivery_charge: '100' },
    }, 200);
    await shows(id, '1100.50', 'the other area');
    await discount(id, { kind: 'AMOUNT', value: '50', expected_amount: '50' });
    await shows(id, '1050.50', 'and a discount');
    const { slip } = await handOver(id);
    expect((await shows(id, '1050.50', 'out with the rider')).payment_state).toBe('WITH_RIDER');
    await post(`/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: slip.handovers[0].id }], change_slip_ids: [], expected_total: '1050.50' });
    expect((await shows(id, '1050.50', 'received')).payment_state).toBe('PAID');
  });

  it('out with a rider paid before; cancelled whole at once and while out', async () => {
    const paid = await delivery(near);
    await pay(paid.id, '1000.00');
    await handOver(paid.id);
    expect((await shows(paid.id, '1000.00', 'paid before')).payment_state).toBe('PAID');
    for (const out of [false, true]) {
      const order = await delivery(near);
      if (out) await handOver(order.id);
      await post(`/api/pos/orders/${order.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '850', ...(out ? { food_came_back: true } : {}) });
      // The delivery charge goes with it: nothing is owed, as the approval's "bill after" says.
      const now = await shows(order.id, '0.00', `cancelled whole, out: ${out}`);
      expect([now.payment_state, now.figures.delivery_charge]).toEqual(['CANCELLED', '0.00']);
      expect((await get(`/api/pos/orders/${order.id}/bill`)).receipt).toMatchObject({ total: '0.00', delivery_charge: '0.00' });
      const to = new Date(Date.now() + 60_000).toISOString();
      const row = (await get(`/api/pos/orders?view=full&from=${from}&to=${to}&limit=500`) as Json[]).find(entry => entry.id === order.id);
      expect(row).toMatchObject({ subtotal: '850.00', cancelled_total: '850.00', delivery_charge: '0.00', grand_total: '0.00', due: '0.00' });
      expect((await get('/api/pos/orders/handover-candidates') as Json[]).map(entry => entry.id)).not.toContain(order.id);
    }
    // The same with a tax added to the bill, and a waiting order that is offered to a rider until it is cancelled.
    await setTax({ mode: 'EXCLUSIVE', rate: '16', label: 'GST' });
    const taxed = await delivery(near);
    await h.ok('Cashier', 'POST', `/api/pos/orders/${taxed.id}/done`, { confirm_not_ready: true }, 200);
    const offered = async () => (await get('/api/pos/orders/handover-candidates') as Json[]).some(entry => entry.id === taxed.id);
    expect(await offered()).toBe(true);
    await post(`/api/pos/orders/${taxed.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '850', food_came_back: true });
    await shows(taxed.id, '0.00', 'cancelled whole with tax');
    expect(await offered()).toBe(false);
    await setTax(null);
    const plain = await f.send('Cashier', f.takeaway(f.burger(2), '1700.00'));
    await post(`/api/pos/orders/${plain.id}/cancellations`, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1700' });
    await shows(plain.id, '0.00', 'cancelled whole');
  });

  it('an approved discount request; an order sent with a discount; add-ons and a deal; on credit; pay and send', async () => {
    const asked = await f.send('Cashier', f.takeaway(f.burger(2), '1700.00'));
    const { approval_request: request } = await post(`/api/pos/orders/${asked.id}/discounts`,
      { line_id: null, kind: 'PERCENT', value: '15', reason: 'Regular guest', expected_amount: '255' }, 'Cashier', 202);
    await shows(asked.id, '1700.00', 'discount only asked for');
    await post(`/api/pos/approval-requests/${request.id}/decision`, { decision: 'APPROVE' }, 'Manager', 200);
    await shows(asked.id, '1445.00', 'discount approved');

    const deal = {
      kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2150.00',
      parts: [{ part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }],
    };
    const cheesy = { kind: 'ITEM', size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese], expected_line_total: '1350.00' };
    const given = await f.send('Manager', {
      ...f.takeaway([deal, cheesy], '3500.00'), discount: { kind: 'PERCENT', value: '10', reason: 'Regular guest', expected_amount: '350' },
    });
    expect(given.grand_total).toBe('3150.00');
    await shows(given.id, '3150.00', 'deal and add-ons, sent with a discount');
    const customer = await f.customer({ credit_limit: '5000' });
    await post(`/api/pos/orders/${given.id}/payments`, f.payment('3150.00', [f.credit('3150.00', customer.id)]));
    await shows(given.id, '3150.00', 'on credit');

    const sent = await f.paid('Manager', { ...f.delivery(f.burger(1), '850.00'), ...near.fields }, f.payment('1000.00', [f.cash('1000.00')]));
    expect(sent.order.grand_total).toBe('1000.00');
    await shows(sent.order.id, '1000.00', 'pay and send');
  });

  it('tax added and tax inside, with a discount and a delivery charge; paid with that tax', async () => {
    const before = await f.send('Cashier', f.takeaway(f.burger(1), '850.00'));
    await setTax({ mode: 'EXCLUSIVE', rate: '16', label: 'GST' });
    const added = await delivery(near);
    await discount(added.id, { kind: 'AMOUNT', value: '99.99', expected_amount: '99.99' });
    await shows(added.id, '1044.01', '900.01 + 16%');
    // A changed tax setting gives no POS_ORDER event (reported): the list has the new amount when it is read again.
    const reread = await get('/api/pos/start');
    expect(reread.board.in_kitchen.find((row: Json) => row.id === before.id).grand_total).toBe('986.00');
    expect((await get(`/api/pos/orders/${before.id}`)).figures.bill_total).toBe('986.00');
    await handOver(added.id);
    await shows(added.id, '1044.01', 'out with the rider, tax added');
    const paid = await f.send('Cashier', f.takeaway(f.burger(1), '850.00'));
    await pay(paid.id, '986.00');
    await shows(paid.id, '986.00', 'paid, tax added');
    const slips = await get(`/api/pos/riders/${rider}/outstanding`);
    await post(`/api/pos/riders/${rider}/receipts`, {
      handovers: slips.handovers.filter((x: Json) => x.order_id === added.id).map((x: Json) => ({ handover_id: x.id })), change_slip_ids: [], expected_total: '1044.01',
    });
    await setTax({ mode: 'INCLUSIVE', rate: '16', label: 'GST' });
    const inside = await delivery(near);
    await shows(inside.id, '1000.00', 'tax inside');
    expect((await get(`/api/pos/orders/${paid.id}`)).grand_total).toBe('986.00');
    await setTax(null);
  });
});
