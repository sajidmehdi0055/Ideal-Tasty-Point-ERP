import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORDER_TYPES } from '../../src/pos/domain/order-types.js';
import { addMoney, subtractMoney } from '../../src/pos/domain/sales-report.js';
import { PgPosApprovalRepository } from '../../src/pos/persistence/pg-pos-approval-repository.js';
import { money, signedPaisa } from '../../src/platform/text/money.js';
import { menuCosts } from './helpers/menu-costs.js';
import { uniq } from './helpers/pos2-harness.js';
import { ITEM, type Menu, type Methods } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Menu engineering without the tax included in the bills (docs/engineering/mahir-8.7-menu-engineering-contract.md 10, AC-T1 to
 * AC-T6) on real PostgreSQL through HTTP: 15 % cash and 8 % card, orders paid, at the rider and in Due over two day closes.
 * The expected tax of an order is worked out here again, in whole paisa, from what its bill or slip says.
 */
const { h, f, DATES, today, days, get, post, closeDay } = salesDays('mahir87tax');
const { units, stock, line, recipe } = menuCosts(h);
let m: Menu;
let methods: Methods;
let plate = ''; let plateCategory = '';
let area: { fields: Record<string, string> };
let rider = '';
const PATH = '/api/pos/reports/menu-engineering';
const query = (from: string, to: string, more = '') => `view=items&from=${from}&to=${to}${more}`;
const report = (from = today, to = from, more = '') => get(`${PATH}?${query(from, to, more)}`);
const itemSale = async (from: string, to = from, more = ''): Promise<string> => (await get(`/api/pos/reports/items?view=size&from=${from}&to=${to}${more}`)).total.amount;
const still = ({ server_time: _now, ...x }: Json) => { void _now; return x; };
/** Without the memory of the closed days. */
const fresh = async (from: string, to = from): Promise<Json> =>
  still(JSON.parse(JSON.stringify(await new PgPosApprovalRepository(h.runtime).menuEngineeringReport({ view: 'items', from, to }, await h.contextOf(h.users.Manager!.id)))) as Json);
const rowOf = (r: Json, id: string): Json => r.rows.find((x: Json) => x.key === id);
const shownSale = (r: Json) => addMoney([r.totals.sale, r.apart.sale, r.addons.sale]);

const tax = (rate = '15', digital_rate: string | null = '8', mode = 'INCLUSIVE') => ({ mode, rate, ...(digital_rate === null ? {} : { digital_rate }), label: 'GST' });
const set = (body: Json | null) => h.ok('Owner', 'PUT', '/api/pos/bill-settings', { tax: body, receipt_header: null, receipt_footer: null }, 200);
const plates = (n: number) => f.takeaway([ITEM(plate, n, `${1000 * n}.00`)], `${1000 * n}.00`);
const DEAL = { total: 2150, line: () => ({ kind: 'DEAL', item_id: m.deal.id, quantity: 1, expected_line_total: '2150.00', parts: [
  { part_id: m.deal.pizzaPart, size_id: m.pizza.medium, quantity: 1, addon_ids: [m.cheese] }, { part_id: m.deal.drinkPart, size_id: m.pepsi.size, quantity: 2 }] }) };
const send = (body: Json): Promise<Json> => f.send('Cashier', body);
const pay = async (order: Json, parts: Json[]): Promise<Json> => {
  const answer = await f.payLater('Cashier', order.id, f.payment(addMoney(parts.map(x => x.amount)), parts));
  if (answer.statusCode !== 201) throw new Error(`pay: ${answer.statusCode} ${answer.body}`);
  return answer.json().bill;
};
const discount = (order: Json, value: string, expected_amount: string, line_id: string | null = null) =>
  post('Manager', `/api/pos/orders/${order.id}/discounts`, { line_id, kind: 'PERCENT', value, reason: 'Regular customer', expected_amount });
const cancel = (order: Json, body: Json) => post('Manager', `/api/pos/orders/${order.id}/cancellations`, body);
/** What `work` adds to today's tax and Item sale; the report's own sum holds each time. */
async function added(work: () => Promise<unknown>): Promise<{ tax: string; item_sale: string }> {
  const before = await report();
  await work();
  const after = await report();
  expect(addMoney([shownSale(after), after.tax])).toBe(after.item_sale);
  return { tax: subtractMoney(after.tax, before.tax), item_sale: subtractMoney(after.item_sale, before.item_sale) };
}
/** T-3 by hand: T x (S - D) / (S - D + C), half up to a whole paisa. */
const itemsTax = (x: { subtotal: string; cancelled_total: string; discount_total: string; delivery_charge: string; tax_amount: string }): string => {
  const part = signedPaisa(x.subtotal) - signedPaisa(x.cancelled_total) - signedPaisa(x.discount_total);
  const base = part + signedPaisa(x.delivery_charge);
  return base === 0n ? '0.00' : money((2n * signedPaisa(x.tax_amount) * part + base) / (2n * base));
};
const moneyOf = async (order: Json) => (await h.admin.query(`SELECT subtotal::text, cancelled_total::text, discount_total::text, delivery_charge::text, tax_amount::text FROM pos_bill WHERE order_id = $1`, [order.id])).rows[0];

beforeAll(async () => {
  await h.setUp();
  for (const [who, role] of [['Manager', 'MANAGER'], ['Cashier', 'CASHIER'], ['Cashier2', 'CASHIER']] as const) await h.addUser(who, role);
  ({ m, methods } = await f.setUpMenu());
  await units();
  const one = await stock('Rupee', '1');
  plateCategory = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Plates') })).json().id;
  plate = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Plate'), category_id: plateCategory, department_id: m.pizzaDept, sizes: [{ name: 'Full', price: '1000' }] })).json().sizes[0].id;
  await recipe(plate, [line(one, '400')]);
  for (const [target, cost] of [[m.pizza.medium, '500'], [m.pepsi.size, '40'], [m.mango.size, '90'], [m.cheese, '70']] as const) await recipe(target, [line(one, cost)]);
  area = await h.deliveryAreaFixture('150');
  rider = (await post('Manager', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
  days.push((await get('/api/pos/start', 'Owner')).day.id);
  await f.openShift('Cashier', m.counter, '5000');
  await f.openShift('Manager', m.counter3, '5000');
  await h.ok('Manager', 'PATCH', '/api/pos/settings', { car_service_enabled: true }, 200);
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('day 1, open', () => {
  it('AC-T1: one bill cash at 15 %, one by card at 8 %', async () => {
    await set(tax());
    await pay(await send(plates(1)), [f.cash('1000.00')]);
    await pay(await send(plates(1)), [f.card('1000.00')]);
    const r = await report();
    expect(r).toMatchObject({ item_sale: '2000.00', tax: '204.50', totals: { sale: '1795.50', cost: '800.00', profit: '995.50', profit_each: '497.75', cost_pct: '44.6' } });
    expect(rowOf(r, plate)).toMatchObject({ quantity: 2, sale: '1795.50', price: '897.75', cost: '400.00', profit: '995.50', profit_each: '497.75', share: '100.0' });
    expect(r.categories).toMatchObject([{ key: plateCategory, sale: '1795.50', profit: '995.50' }]);
    expect(await itemSale(today)).toBe('2000.00');
    const csv = (await h.ok('Manager', 'GET', `${PATH}.csv?${query(today, today)}`)).body;
    expect(csv).toContain('NOTE,"Item sale Rs 2,000.00 − bill ka tax Rs 204.50 = Rs 1,795.50 (poori report)"');
  });

  it('AC-T2: a discounted bill loses its smaller tax from the undiscounted line; a line discount the same; 100 % discount none', async () => {
    const before = rowOf(await report(), plate).sale;
    expect(await added(async () => {
      const order = await send(plates(1));
      await discount(order, '20', '200');
      await pay(order, [f.cash('800.00')]);
    })).toEqual({ tax: '104.35', item_sale: '1000.00' });
    expect(subtractMoney(rowOf(await report(), plate).sale, before)).toBe('895.65');
    expect(await added(async () => {
      const order = await send(f.takeaway([ITEM(plate, 1, '1000.00'), ITEM(m.mango.size, 1, '300.00')], '1300.00'));
      await discount(order, '20', '200', order.lines.find((x: Json) => x.menu_item_size_id === plate).id);
      await pay(order, [f.cash('1100.00')]);
    })).toEqual({ tax: '143.48', item_sale: '1300.00' });
    expect(await added(async () => {
      const order = await send(plates(1));
      await discount(order, '100', '1000');
      await pay(order, []);
    })).toEqual({ tax: '0.00', item_sale: '1000.00' });
  });

  it('AC-T4: part cash and part card; a delivery charge with and without items left to pay; a deal with add-ons and items', async () => {
    // 11.3 contract 3: card 540 holds 40, cash 460 holds 60.
    expect((await added(async () => pay(await send(plates(1)), [f.card('540.00'), f.cash('460.00')]))).tax).toBe('100.00');
    const delivered = () => send({ ...f.delivery([ITEM(plate, 1, '1000.00')], '1000.00'), ...area.fields });
    // 1,150 holds 150: 130.43 of it on the food.
    expect(await added(async () => pay(await delivered(), [f.cash('1150.00')]))).toEqual({ tax: '130.43', item_sale: '1000.00' });
    expect(await added(async () => {
      const order = await delivered();
      await discount(order, '100', '1000');
      await pay(order, [f.cash('150.00')]);
    })).toEqual({ tax: '0.00', item_sale: '1000.00' });
    const before = await report();
    expect(await added(async () => pay(await send(f.takeaway([DEAL.line(), ITEM(m.mango.size, 1, '300.00'), ITEM(m.pepsi.size, 2, '200.00')], '2650.00')), [f.cash('2650.00')])))
      .toEqual({ tax: '345.65', item_sale: '2650.00' });
    const after = await report();
    const grew = (id: string) => Number(subtractMoney(rowOf(after, id).sale, rowOf(before, id)?.sale ?? '0.00'));
    // Each its own Rs / 1.15, a paisa either way; together exact (added() above).
    for (const [id, rs] of [[m.deal.size, 2000], [m.mango.size, 300], [m.pepsi.size, 200]] as const) expect(Math.abs(grew(id) - rs / 1.15)).toBeLessThan(0.0101);
    expect(Math.abs(Number(after.addons.sale) - 150 / 1.15)).toBeLessThan(0.0101);
  });

  it('AC-T4: an unpaid order at the counter has no tax yet; part cancelled before payment; cancelled whole; a refund takes nothing back', async () => {
    let order: Json = {};
    expect(await added(async () => { order = await send(plates(3)); })).toEqual({ tax: '0.00', item_sale: '3000.00' });
    expect(await added(async () => {
      await cancel(order, { scope: 'LINES', lines: [{ line_id: order.lines[0].id, quantity: 1 }], reason: 'One less', expected_amount: '1000' });
      await pay(order, [f.cash('2000.00')]);
    })).toEqual({ tax: '260.87', item_sale: '-1000.00' });
    expect(await added(async () => { await cancel(await send(plates(1)), { scope: 'ORDER', reason: 'Customer left', expected_amount: '1000' }); })).toEqual({ tax: '0.00', item_sale: '0.00' });
    const bill = await pay(await send(plates(1)), [f.cash('1000.00')]);
    expect(await added(async () => {
      await post('Manager', `/api/pos/bills/${bill.id}/refunds`, { parts: [{ payment_id: bill.payments[0].id, amount: '400' }], reason: 'Not sweet', expected_refundable: '1000' });
    })).toEqual({ tax: '0.00', item_sale: '0.00' });
  });

  it('AC-T4, AC-T3: another rate between two bills, one rate for all, added on top, and off', async () => {
    const cash = () => added(async () => pay(await send(plates(1)), [f.cash('1000.00')]));
    await set(tax('16', '5'));
    expect((await cash()).tax).toBe('137.93');
    expect((await added(async () => pay(await send(plates(1)), [f.card('1000.00')]))).tax).toBe('47.62');
    await set(tax('10', null));
    expect((await cash()).tax).toBe('90.91');
    await set(tax('15', '8', 'EXCLUSIVE'));
    expect(await added(async () => pay(await send(plates(1)), [f.cash('1150.00')]))).toEqual({ tax: '0.00', item_sale: '1000.00' });
    // In Due too, where the slip and not a bill says the tax.
    let waiting: Json = {};
    expect(await added(async () => {
      waiting = await send(plates(1));
      await h.ok('Cashier', 'POST', `/api/pos/orders/${waiting.id}/due`, { customer_name: 'Farhan Ali', customer_phone: '0312 0001064' }, 200);
    })).toEqual({ tax: '0.00', item_sale: '1000.00' });
    expect((await h.admin.query(`SELECT tax_mode, tax_amount::text FROM pos_order_slip WHERE order_id = $1`, [waiting.id])).rows).toEqual([{ tax_mode: 'EXCLUSIVE', tax_amount: '150.00' }]);
    await pay(waiting, [f.cash('1150.00')]);
    await set(null);
    expect(await cash()).toEqual({ tax: '0.00', item_sale: '1000.00' });
    await set(tax());
  });
});

describe('AC-T6: random orders', () => {
  it('each order\'s parts add up to its own tax; the whole is Item sale\'s, of every order type', async () => {
    let seed = 11;
    const next = (max: number) => { seed = (seed * 48271) % 2147483647; return seed % max; };
    const SIZES = () => [[plate, 1000], [m.mango.size, 300], [m.pepsi.size, 100], [m.pizza.medium, 1200]] as const;
    for (let round = 0; round < 24; round += 1) {
      const lines: Json[] = SIZES().filter(() => next(3) > 0).map(([size, price]) => { const n = 1 + next(3); return { rs: price * n, body: ITEM(size, n, `${price * n}.00`) }; });
      if (lines.length === 0 || next(3) === 0) lines.push({ rs: DEAL.total, body: DEAL.line() });
      const total = `${lines.reduce((sum, x) => sum + x.rs, 0)}.00`;
      const bodies = lines.map(x => x.body);
      const body = [() => f.takeaway(bodies, total), () => f.dineIn(bodies, total), () => ({ ...f.delivery(bodies, total), ...area.fields }),
        () => ({ ...f.takeaway(bodies, total), order_type: 'CAR_SERVICE', order_reference: 'LEA 1' })][round % 4]!;
      let order: Json = {};
      const change = await added(async () => {
        order = await send(body());
        let due = signedPaisa(total) + (round % 4 === 2 ? 15000n : 0n);
        const percent = [0, 0, 7, 13, 33][next(5)]!;
        // A discount is in whole paisa, half up.
        if (percent > 0) {
          const off = (signedPaisa(total) * BigInt(percent) + 50n) / 100n;
          await discount(order, String(percent), money(off));
          due -= off;
        }
        const card = [0n, due, due / 3n][next(3)]!;
        await pay(order, [...(card > 0n ? [f.card(money(card))] : []), ...(card < due ? [f.cash(money(due - card))] : [])]);
      });
      expect([round, change]).toEqual([round, { tax: itemsTax(await moneyOf(order)), item_sale: total }]);
    }
    for (const more of ['', ...ORDER_TYPES.map(type => `&order_type=${type}`)]) {
      const r = await report(today, today, more);
      expect([more, r.item_sale, addMoney([shownSale(r), r.tax])]).toEqual([more, await itemSale(today, today, more), r.item_sale]);
      // T-6: category and group do not move the two.
      const part = await report(today, today, `${more}&category_id=${plateCategory}&group=STAR`);
      expect([more, part.item_sale, part.tax]).toEqual([more, r.item_sale, r.tax]);
    }
    expect(await fresh(today)).toEqual(await fresh(today));
  }, 120_000);
});

describe('AC-T5: a closed day keeps its answer', () => {
  it('at the rider and in Due at the close; then paid by card, put in Due, written off, cancelled, paid out of Due: cold and warm', async () => {
    const delivered = () => send({ ...f.delivery([ITEM(plate, 1, '1000.00')], '1000.00'), ...area.fields });
    const putInDue = (order: Json, body: Json = {}) => h.ok('Cashier', 'POST', `/api/pos/orders/${order.id}/due`, body, 200);
    // Out and received by card on the same day: the tax of the bill, not of the slip, and once (85.19 x 1,000 / 1,150).
    expect(await added(async () => {
      const order = await delivered();
      const { handovers: [out] } = (await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: [order.id], confirm_not_ready: true })).json().slip;
      await post('Cashier', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: out.id, method_id: methods.card }], change_slip_ids: [], expected_total: '1150.00' });
    })).toEqual({ tax: '74.08', item_sale: '1000.00' });
    const orders: Json[] = [];
    let slip: Json = {};
    let waiting: Json = {};
    // Five slips of 1,150 (130.43 on the food) and a Due order of 1,000, all at the cash rate.
    expect(await added(async () => {
      for (let x = 0; x < 5; x += 1) orders.push(await delivered());
      slip = (await post('Cashier', `/api/pos/riders/${rider}/handovers`, { order_ids: orders.map(x => x.id), confirm_not_ready: true })).json().slip;
      waiting = await send(plates(1));
      await putInDue(waiting, { customer_name: 'Farhan Ali', customer_phone: '0312 0001064' });
    })).toEqual({ tax: '782.58', item_sale: '6000.00' });
    const handover = (x: number) => slip.handovers.find((y: Json) => y.order_id === orders[x]!.id).id as string;
    const receive = (x: number, method: string, expected_total: string) =>
      post('Cashier', `/api/pos/riders/${rider}/receipts`, { handovers: [{ handover_id: handover(x), method_id: method }], change_slip_ids: [], expected_total });

    await closeDay(0);
    const DAY1 = DATES[0]!;
    days.push((await h.ok('Owner', 'POST', '/api/pos/days/start', {})).json().id);
    await f.openShift('Cashier', m.counter, '5000');
    const closed = await fresh(DAY1);
    expect(closed.item_sale).toBe(await itemSale(DAY1));
    expect(still(await report(DAY1))).toEqual(closed);

    const same = async (what: string) => {
      expect([what, await fresh(DAY1)]).toEqual([what, closed]);
      expect([what, still(await report(DAY1))]).toEqual([what, closed]);
      // Nothing of them is a sale of the next day.
      expect([what, (await fresh(today)).item_sale]).toEqual([what, '0.00']);
    };
    await receive(0, methods.card, '1150.00');
    expect((await moneyOf(orders[0]!)).tax_amount).toBe('85.19');
    await same('paid by card');
    await putInDue(orders[1]!);
    await same('put in Due');
    await pay(orders[1]!, [f.card('1150.00')]);
    await same('put in Due, then paid by card');
    await post('Manager', `/api/pos/riders/${rider}/writeoffs`, { handover_ids: [handover(2)], change_slip_ids: [], reason: 'Never came back', expected_total: '1150', before_due_confirmed: true });
    await same('written off');
    await cancel(orders[3]!, { scope: 'ORDER', reason: 'Customer refused', expected_amount: '1000', food_came_back: true });
    await same('cancelled');
    await pay(waiting, [f.card('1000.00')]);
    await same('Due at the close, then paid by card');

    // The rates change only when nobody is out; the closed day does not follow.
    await receive(4, methods.cash, '1150.00');
    await set(tax('16', '5'));
    await same('another rate');
    // Over both days: the next day's own bill at its own rate beside the closed one.
    await pay(await send(plates(1)), [f.cash('1000.00')]);
    const both = await report(DAY1, today);
    expect([both.tax, both.item_sale]).toEqual([addMoney([closed.tax, '137.93']), await itemSale(DAY1, today)]);
    // The period before follows the same rule (T-5): the next day against the closed one.
    expect((await report(today)).previous).toMatchObject({ from: DAY1, days: 1 });
  }, 120_000);
});
