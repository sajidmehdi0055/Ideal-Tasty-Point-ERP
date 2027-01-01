import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CATEGORY_NOTE, DEALS } from '../../src/pos/domain/item-sales.js';
import { ORDER_TYPES } from '../../src/pos/domain/order-types.js';
import { addDays, addMoney } from '../../src/pos/domain/sales-report.js';
import { PgPosApprovalRepository } from '../../src/pos/persistence/pg-pos-approval-repository.js';
import { menuCosts } from './helpers/menu-costs.js';
import { uniq } from './helpers/pos2-harness.js';
import { ITEM, key, type Menu } from './helpers/pos3-fixtures.js';
import { salesDays, type Json } from './helpers/sales-days.js';

/**
 * Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md 6, AC-1 to AC-9): Menu engineering against Item sale, the
 * Food cost report and figures by hand, on real PostgreSQL: the days of helpers/sales-days.ts, recipes in whole rupees, and
 * more orders on the open day (two deals of different options, a box on Delivery only, items without a cost).
 */
const { h, f, DATES, today, days, get, asOwner, seed } = salesDays('mahir87');
const { raw, units, stock, average, line, recipe } = menuCosts(h);
let m: Menu;
let one = ''; // one piece costs Rs 1: "500 of it" is a recipe of Rs 500
let box = ''; let noRate = '';
let combo: Json; let formula: Json; let wrap: Json;
let baseCategory = ''; let comboCategory = '';
const rs = (rupees: number) => line(one, String(rupees));
const BOX = () => line(box, '1', { order_types: ['DELIVERY'] });
const DAY1 = DATES[0]!; const DAY2 = DATES[1]!;
const PATH = '/api/pos/reports/menu-engineering';
const report = (from: string, to = from, more = '', who = 'Manager', view = 'items') => get(`${PATH}?view=${view}&from=${from}&to=${to}${more}`, who);
const items = (from: string, to = from, more = '') => get(`/api/pos/reports/items?view=size&from=${from}&to=${to}${more}`);
const rowOf = (r: Json, id: string): Json | undefined => r.rows.find((x: Json) => x.key === id);
/** Quantity, Rs, cost and profit per piece, profit. */
const brief = (r: Json, id: string) => { const x = rowOf(r, id)!; return [x.quantity, x.sale, x.cost, x.profit_each, x.profit]; };
const send = (body: Json) => f.send('Cashier', body);
const cancel = (order: Json, body: Json) => h.ok('Manager', 'POST', `/api/pos/orders/${order.id}/cancellations`, body, 201, { 'idempotency-key': key() });
const fresh = async (from: string, to = from, who = 'Manager'): Promise<Json> =>
  JSON.parse(JSON.stringify(await new PgPosApprovalRepository(h.runtime).menuEngineeringReport({ view: 'items', from, to }, await h.contextOf(h.users[who]!.id)))) as Json;
const still = ({ server_time: _now, ...x }: Json) => { void _now; return x; };

beforeAll(async () => {
  ({ m } = await seed());
  await units();
  [one, box, noRate] = [await stock('Rupee', '1'), await stock('Box', '32'), await stock('Secret spice')];
  const post = async (url: string, body: unknown) => (await h.ok('Owner', 'POST', url, body)).json();
  baseCategory = (await h.admin.query('SELECT category_id AS id FROM menu_item WHERE id = $1', [m.pizza.id])).rows[0].id;
  comboCategory = (await post('/api/pos/menu/categories', { name: uniq('Combos') })).id;
  combo = await post('/api/pos/menu/items', { kind: 'DEAL', name: uniq('Combo'), category_id: comboCategory, price: '1000', parts: [
    { label: 'Pizza', quantity: 1, kind: 'FIXED', options: [{ size_id: m.pizza.medium, extra_price: '0' }] },
    { label: 'Drink', quantity: 2, kind: 'CHOICE', options: [{ size_id: m.pepsi.size, extra_price: '0' }, { size_id: m.sevenUp.size, extra_price: '50' }] }] });
  const food = (name: string, price: string) => post('/api/pos/menu/items', { kind: 'ITEM', name, category_id: comboCategory, department_id: m.pizzaDept, sizes: [{ name: 'Regular', price }] });
  [formula, wrap] = [await food('=1+1', '200'), await food(uniq('Wrap'), '400')];
  await recipe(m.pizza.medium, [rs(500), BOX()]);
  await recipe(m.pizza.large, [rs(700)]);
  await recipe(m.pepsi.size, [rs(40)]);
  await recipe(m.sevenUp.size, [rs(60)]);
  await recipe(m.mango.size, [rs(90), BOX()]);
  await recipe(m.cheese, [rs(70)]);
  await recipe(wrap.sizes[0].id, [rs(150), line(noRate, '1', { order_types: ['DELIVERY'] })]);

  // Combos: 2 with pepsi; 1 with 7up (+50 each) and cheese on its pizza; 2 and 1 with pepsi in one order, the 1 cancelled (a deal line is cancelled whole); 1 with its order.
  const deal = (n: number, drink: string, total: string, addons: string[] = []) => ({ kind: 'DEAL', item_id: combo.id, quantity: n, expected_line_total: total, parts: [
    { part_id: combo.deal_parts[0].id, size_id: m.pizza.medium, quantity: n, addon_ids: addons }, { part_id: combo.deal_parts[1].id, size_id: drink, quantity: 2 * n }] });
  const order = (lines: unknown[], total: string) => send(f.takeaway(lines, total));
  await order([deal(2, m.pepsi.size, '2000.00')], '2000.00');
  await order([deal(1, m.sevenUp.size, '1250.00', [m.cheese])], '1250.00');
  const part = await order([deal(2, m.pepsi.size, '2000.00'), deal(1, m.pepsi.size, '1000.00')], '3000.00');
  await cancel(part, { scope: 'LINES', lines: [{ line_id: part.lines.find((x: Json) => x.kind === 'DEAL' && x.quantity === 1).id, quantity: 1 }], reason: 'One less', expected_amount: '1000' });
  const whole = await order([deal(1, m.pepsi.size, '1000.00')], '1000.00');
  await cancel(whole, { scope: 'ORDER', reason: 'Customer left', expected_amount: '1000' });
  // Medium pizzas: 2 taken away, 1 delivered in its box; a wrap at the table; the formula item, without a recipe.
  await order([ITEM(m.pizza.medium, 2, '2400.00')], '2400.00');
  await send(f.delivery([ITEM(m.pizza.medium, 1, '1200.00')], '1200.00'));
  await send(f.dineIn([ITEM(wrap.sizes[0].id, 3, '1200.00'), ITEM(formula.sizes[0].id, 1, '200.00')], '1400.00'));
}, 240_000);
afterAll(async () => { await h.tearDown(); });

describe('AC-1: the sale is Item sale\'s', () => {
  it.each([[0, 0], [1, 1], [2, 2], [0, 2]])('days %i to %i, all and every order type: each row, and rows + apart + add-ons = its total', async (from, to) => {
    for (const more of ['', ...ORDER_TYPES.map(type => `&order_type=${type}`)]) {
      const [r, sale] = [await report(DATES[from]!, DATES[to]!, more), await items(DATES[from]!, DATES[to]!, more)];
      const pick = (x: Json) => [x.key, x.kind, x.name, x.size, x.only_size, x.quantity, x.sale ?? x.amount, x.price];
      const expected = sale.groups.flatMap((g: Json) => g.rows).filter((x: Json) => x.kind !== 'ADDON').map(pick);
      expect([more, r.rows.map(pick).sort()]).toEqual([more, expected.sort()]);
      expect([more, addMoney([r.totals.sale, r.apart.sale, r.addons.sale])]).toEqual([more, sale.total.amount]);
      expect(r).toMatchObject({ days: to - from + 1, open: to === 2, category_options: sale.category_options });
      // Day 2 and 3 have a tax added on top: nothing is taken out (contract 10, T-1).
      expect([r.item_sale, r.tax]).toEqual([sale.total.amount, '0.00']);
      // An add-on of items in two categories is one row here.
      const cheese = sale.groups.flatMap((g: Json) => g.rows).filter((x: Json) => x.kind === 'ADDON') as Json[];
      expect(r.addons.rows.map((x: Json) => [x.key, x.quantity, x.sale])).toEqual(cheese.length === 0 ? []
        : [[m.cheese, cheese.reduce((sum, x) => sum + x.quantity, 0), addMoney(cheese.map(x => x.amount))]]);
      // The groups, the categories and the totals are the rows' sums.
      const known = r.rows.filter((x: Json) => x.group !== null);
      expect(r.totals).toMatchObject({ items: known.length, profit: addMoney(known.map((x: Json) => x.profit)), sale: addMoney(known.map((x: Json) => x.sale)) });
      expect(r.groups.flatMap((g: Json) => g.rows).sort()).toEqual(known.map((x: Json) => x.key).sort());
      for (const list of [r.groups, r.categories]) expect(addMoney(list.map((x: Json) => x.profit))).toBe(r.totals.profit);
      expect(r.categories.reduce((sum: number, x: Json) => sum + x.items, 0)).toBe(known.length);
    }
  });

  it('31 days', async () => {
    const [r, sale] = [await report(addDays(today, -30), today), await items(addDays(today, -30), today)];
    expect(addMoney([r.totals.sale, r.apart.sale, r.addons.sale])).toBe(sale.total.amount);
    expect(r).toMatchObject({ days: 3, previous: null });
  });
});

describe('AC-2, AC-3: the cost', () => {
  it('a box only on the order that had it: 2 taken away and 1 delivered', async () => {
    expect(brief(await report(today), m.pizza.medium)).toEqual([3, '3600.00', '510.67', '689.33', '2068.00']); // 3 x 500 + 32
    expect(brief(await report(today, today, '&order_type=DELIVERY'), m.pizza.medium)).toEqual([1, '1200.00', '532.00', '668.00', '668.00']);
    expect(brief(await report(today, today, '&order_type=TAKEAWAY'), m.pizza.medium)).toEqual([2, '2400.00', '500.00', '700.00', '1400.00']);
  });

  it('a deal costs its parts as sold: two options, an extra amount, an add-on on a part, a part and a whole cancellation', async () => {
    const r = await report(today);
    // 2 x 580 + 1 x (500 + 2 x 60) + 2 x 580 = 2 940; sale 2 000 + 1 100 + 2 000.
    expect(brief(r, combo.sizes[0].id)).toEqual([5, '5100.00', '588.00', '432.00', '2160.00']);
    expect(rowOf(r, combo.sizes[0].id)).toMatchObject({ kind: 'DEAL', category_id: DEALS, category: 'Deals', cost_pct: '57.6', group: 'ALONE' });
    expect(r.addons).toMatchObject({ sale: '150.00', cost: '70.00', profit: '80.00', without_cost: 0, rows: [{ key: m.cheese, name: 'Extra cheese', quantity: 1, cost: '70.00', state: 'KNOWN' }] });
    // The two deals stand in two item categories of the menu and are one group here, never in those.
    const all = await report(DAY1, today);
    expect(all.categories.find((x: Json) => x.key === DEALS)).toMatchObject({ name: 'Deals', items: 2 });
    expect(all.rows.filter((x: Json) => x.category_id === DEALS).map((x: Json) => x.key).sort()).toEqual([combo.sizes[0].id, m.deal.size].sort());
    expect((await report(DAY1, today, `&category_id=${comboCategory}`)).rows.every((x: Json) => x.kind === 'ITEM')).toBe(true);
    // Day 1: one deal with cheese; day 2: one, cancelled again.
    expect(brief(await report(DAY1), m.deal.size)).toEqual([1, '2000.00', '580.00', '1420.00', '1420.00']);
    expect(rowOf(await report(DAY2), m.deal.size)).toBeUndefined();
  });

  it('a rest of Rs from an old cancellation of a deal is apart, in no average (M-4)', async () => {
    const old = (await h.admin.query(`SELECT cl.id, cl.cancellation_id FROM pos_cancellation_line cl JOIN pos_order_line l ON l.id = cl.line_id JOIN pos_order o ON o.id = l.order_id
      WHERE l.line_kind = 'DEAL_PART' AND cl.amount = 150 AND o.business_day_id = $1`, [days[1]])).rows[0];
    await asOwner('UPDATE pos_cancellation_line SET amount = amount - 150 WHERE id = $1', [old.id]);
    try {
      const r = await fresh(DAY2);
      expect(rowOf(r, m.deal.size)).toMatchObject({ quantity: 0, sale: '150.00', state: 'NOTHING_LEFT', group: null, cost: null, profit: null, price: null });
      expect(r).toMatchObject({ apart: { items: 1, sale: '150.00' }, totals: { no_recipe: 0, no_rate: 0 } });
      expect(r.categories.some((x: Json) => x.key === DEALS)).toBe(false);
    } finally { await asOwner('UPDATE pos_cancellation_line SET amount = amount + 150 WHERE id = $1', [old.id]); }
  });
});

describe('AC-4: a cost that is not known', () => {
  it('no recipe is apart and in no average; a rate missing on one order type only counts where that type was sold', async () => {
    const r = await report(today);
    expect(rowOf(r, formula.sizes[0].id)).toMatchObject({ state: 'NO_RECIPE', group: null, cost: null, cost_pct: null, profit: null, profit_each: null, share: null, price: '200.00', sale: '200.00' });
    expect(r).toMatchObject({ apart: { items: 1, sale: '200.00' }, totals: { no_recipe: 1, no_rate: 0 } });
    expect(brief(r, wrap.sizes[0].id)).toEqual([3, '1200.00', '150.00', '250.00', '750.00']);
    // The wrap alone is compared in its category: 3 pieces, not 4.
    expect(r.categories.find((x: Json) => x.key === comboCategory)).toMatchObject({ items: 1, quantity: 3, sells_from: 3, earns_from: '250.00' });
    const delivered = await send(f.delivery([ITEM(wrap.sizes[0].id, 1, '400.00')], '400.00'));
    const with_ = await report(today);
    expect(rowOf(with_, wrap.sizes[0].id)).toMatchObject({ quantity: 4, state: 'NO_RATE', group: null, cost: null, profit: null });
    expect(with_).toMatchObject({ totals: { no_recipe: 1, no_rate: 1 }, apart: { items: 2, sale: '1800.00' } });
    expect(rowOf(await report(today, today, '&order_type=DINE_IN'), wrap.sizes[0].id)).toMatchObject({ state: 'KNOWN', cost: '150.00' });
    await cancel(delivered, { scope: 'ORDER', reason: 'Customer left', expected_amount: '400' });
    // Nothing of it was sold on Delivery any more.
    expect(rowOf(await report(today), wrap.sizes[0].id)).toMatchObject({ quantity: 3, state: 'KNOWN' });
  });

  it('a deal with one part without a cost is apart; an add-on without a recipe hides the add-ons\' profit', async () => {
    await raw(`UPDATE menu_recipe SET branch_id = 'gone' WHERE target_id = ANY($1::uuid[])`, [[m.sevenUp.size, m.cheese]]);
    try {
      const r = await report(today);
      expect(rowOf(r, combo.sizes[0].id)).toMatchObject({ state: 'NO_RECIPE', cost: null, group: null, quantity: 5 });
      expect(r.addons).toMatchObject({ sale: '150.00', cost: null, profit: null, without_cost: 1, rows: [{ state: 'NO_RECIPE', cost: null, profit: null }] });
      // Without the order that had the 7up the cost is known again.
      expect(rowOf(await report(DAY1), m.deal.size)).toMatchObject({ state: 'KNOWN' });
    } finally { await raw(`UPDATE menu_recipe SET branch_id = 'branch-main' WHERE branch_id = 'gone'`); }
  });

  it('uses no stock is a known 0; at a loss the minus stays', async () => {
    await recipe(formula.sizes[0].id, []);
    expect(brief(await report(today), formula.sizes[0].id)).toEqual([1, '200.00', '0.00', '200.00', '200.00']);
    await recipe(formula.sizes[0].id, [rs(350)]);
    const r = await report(today);
    expect(brief(r, formula.sizes[0].id)).toEqual([1, '200.00', '350.00', '-150.00', '-150.00']);
    expect(rowOf(r, formula.sizes[0].id)).toMatchObject({ cost_pct: '175.0', group: 'NEITHER', share: expect.stringMatching(/^-/) });
    await raw(`UPDATE menu_recipe SET branch_id = 'gone' WHERE target_id = $1`, [formula.sizes[0].id]);
    expect(rowOf(await report(today), formula.sizes[0].id)).toMatchObject({ state: 'NO_RECIPE' });
  });
});

describe('AC-5, AC-6: groups, filters and the period before', () => {
  it('the groups follow the category; category and group choose what is shown and move no group, average or share', async () => {
    const r = await report(today);
    // Pepsi 2, mango 1, medium 3 of today: average 2 a row, 70 % = 1.4; profit (120 + 210 + 2 068) / 6 = 399.67.
    expect(r.categories.find((x: Json) => x.key === baseCategory)).toMatchObject({ items: 3, quantity: 6, sells_from: 2, earns_from: '399.67', profit_each: '399.67', counts: { STAR: 1, SELLS: 1, EARNS: 0, NEITHER: 1 } });
    expect([m.pizza.medium, m.pepsi.size, m.mango.size].map(id => rowOf(r, id)!.group)).toEqual(['STAR', 'SELLS', 'NEITHER']);
    for (const more of [`&category_id=${baseCategory}`, `&category_id=${DEALS}`, '&group=STAR', '&group=ALONE', '&group=APART', `&group=SELLS&category_id=${baseCategory}`]) {
      const one = await report(today, today, more);
      const keys = one.rows.map((x: Json) => x.key);
      expect([more, one.rows]).toEqual([more, r.rows.filter((x: Json) => keys.includes(x.key))]);
      for (const x of one.categories as Json[]) expect(x).toMatchObject({ sells_from: r.categories.find((y: Json) => y.key === x.key).sells_from, earns_from: r.categories.find((y: Json) => y.key === x.key).earns_from });
      expect(one.addons).toEqual(r.addons);
    }
    expect((await report(today, today, '&group=APART')).rows.map((x: Json) => x.key)).toEqual([formula.sizes[0].id]);
    expect((await report(today, today, `&category_id=${baseCategory}`)).rows).toHaveLength(3);
    const summary = await report(today, today, '', 'Manager', 'summary');
    expect({ ...still(summary), view: 'items' }).toEqual(still(r));
  });

  it('the period before: as many days held, across a gap; fewer; none; an open last day', async () => {
    expect((await report(today)).previous).toEqual({ from: DAY2, to: DAY2, days: 1, wanted: 1 });
    expect((await report(DAY2)).previous).toEqual({ from: DAY1, to: DAY1, days: 1, wanted: 1 });
    expect((await report(DAY2, today)).previous).toEqual({ from: DAY1, to: DAY1, days: 1, wanted: 2 });
    expect((await report(DAY1, today)).previous).toBeNull();
    expect((await report(DAY1)).rows.every((x: Json) => x.previous_group === null)).toBe(true);
    const far = addDays(today, -12);
    await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[0], far]);
    try {
      // Thirteen calendar days, three held; two days without a business day between the period and the one before.
      expect(await report(far, today)).toMatchObject({ days: 3, previous: null });
      expect((await report(DAY2, today)).previous).toEqual({ from: far, to: far, days: 1, wanted: 2 });
      expect(await report(addDays(far, 1), DAY1)).toMatchObject({ days: 0, previous: null, rows: [], apart: { items: 0, sale: '0.00' } });
    } finally { await asOwner('UPDATE pos_business_day SET business_date = $2 WHERE id = $1', [days[0], DAY1]); }
  });

  it('the group then has its own averages; new, not sold, no known cost then', async () => {
    const [now, then] = [await report(today), await report(DAY2)];
    // Pepsi and mango were sold on day 2; the medium pizza was not (it is an old item); wrap and combo are made since.
    for (const id of [m.pepsi.size, m.mango.size]) expect(rowOf(now, id)!.previous_group).toBe(rowOf(then, id)!.group);
    expect(rowOf(then, m.mango.size)!.group).toBe('STAR');
    expect([m.pizza.medium, wrap.sizes[0].id, combo.sizes[0].id, formula.sizes[0].id].map(id => rowOf(now, id)!.previous_group)).toEqual(['NOT_SOLD', 'NEW', 'NEW', 'NEW']);
    // Of day 2's order types only: a Delivery alone was not sold then.
    expect((await report(today, today, '&order_type=DELIVERY')).rows.map((x: Json) => x.previous_group)).toEqual(['NOT_SOLD']);
    await recipe(m.mango.size, [rs(90), BOX(), line(noRate, '1', { order_types: ['CAR_SERVICE'] })]);
    await asOwner(`UPDATE pos_order SET order_type = 'CAR_SERVICE', order_reference = 'LEA 1' WHERE business_day_id = $1 AND id IN (SELECT order_id FROM pos_order_line WHERE menu_item_size_id = $2)`, [days[1], m.mango.size]);
    try {
      const r = await fresh(today);
      expect(rowOf(r, m.mango.size)).toMatchObject({ state: 'KNOWN', group: 'NEITHER', previous_group: null });
    } finally {
      await asOwner(`UPDATE pos_order SET order_type = 'TAKEAWAY', order_reference = NULL WHERE business_day_id = $1 AND order_type = 'CAR_SERVICE'`, [days[1]]);
      await recipe(m.mango.size, [rs(90), BOX()]);
    }
  });
});

describe('AC-8: the closed days in memory', () => {
  const RANGE: [string, string] = [DAY1, today];
  it('the same answer as without it; the closed days are not read again, the open day is', async () => {
    const cached = await report(...RANGE);
    expect(still(cached)).toEqual(still(await fresh(...RANGE)));
    const change = (day: string, by: number) => asOwner(`UPDATE pos_order_line SET unit_price = unit_price + $2::numeric / quantity, line_total = line_total + $2 WHERE menu_item_size_id = $3 AND line_kind = 'ITEM'
      AND order_id = (SELECT o.id FROM pos_order o JOIN pos_order_line l ON l.order_id = o.id WHERE o.business_day_id = $1 AND l.menu_item_size_id = $3 AND l.line_kind = 'ITEM' ORDER BY o.id LIMIT 1)`, [day, by, m.pepsi.size]);
    // Past every guard, only to see what is read: nothing changes a closed day's lines.
    await change(days[1]!, 1000);
    try {
      expect(rowOf(await report(...RANGE), m.pepsi.size)).toEqual(rowOf(cached, m.pepsi.size));
      expect(rowOf(await fresh(...RANGE), m.pepsi.size)!.sale).toBe(addMoney([rowOf(cached, m.pepsi.size)!.sale, '1000.00']));
    } finally { await change(days[1]!, -1000); }
    await change(days[2]!, 1000);
    try {
      expect(rowOf(await report(...RANGE), m.pepsi.size)!.sale).toBe(addMoney([rowOf(cached, m.pepsi.size)!.sale, '1000.00']));
    } finally { await change(days[2]!, -1000); }
  });

  it('a new order and its cancellation show at once on the open day; a later cancellation leaves the closed day', async () => {
    const before = await report(...RANGE);
    const order = await send(f.takeaway([ITEM(m.pepsi.size, 4, '400.00')], '400.00'));
    expect(rowOf(await report(...RANGE), m.pepsi.size)!.quantity).toBe(rowOf(before, m.pepsi.size)!.quantity + 4);
    await cancel(order, { scope: 'ORDER', reason: 'Customer left', expected_amount: '400' });
    expect(still(await report(...RANGE))).toEqual(still(before));
    // Order E of day 1 is still with its rider: cancelled now, it stays in day 1, with and without the memory.
    const out = (await h.admin.query(`SELECT o.id FROM pos_order o JOIN pos_rider_handover r ON r.order_id = o.id WHERE o.business_day_id = $1 AND r.status = 'OUT'`, [days[0]])).rows;
    expect(out).toHaveLength(1);
    const day1 = await report(DAY1);
    await cancel(out[0], { scope: 'ORDER', reason: 'Customer refused', expected_amount: '300', food_came_back: true });
    expect(still(await report(DAY1))).toEqual(still(day1));
    expect(still(await fresh(DAY1))).toEqual(still(day1));
  });

  it('a changed recipe, rate, name or category shows at once, also for closed days', async () => {
    const mango = async () => rowOf(await report(DAY2), m.mango.size)!;
    const [name, category] = [(await mango()).name, (await mango()).category];
    expect((await mango()).cost).toBe('90.00');
    await recipe(m.mango.size, [rs(100), BOX()]);
    expect((await mango()).cost).toBe('100.00');
    await average(one, '1.5');
    expect((await mango()).cost).toBe('150.00');
    await raw('DELETE FROM item_cost WHERE item_id = $1', [one]);
    await recipe(m.mango.size, [rs(90), BOX()]);
    await asOwner('UPDATE menu_item SET name = $2, category_id = $3 WHERE id = $1', [m.mango.id, 'Aam ras', comboCategory]);
    try {
      expect(await mango()).toMatchObject({ name: 'Aam ras', category_id: comboCategory, cost: '90.00', group: 'ALONE' });
      // PKQ-360: the only item of its category is compared with nothing, also at a loss; the line of good profit does not go below 0.
      await recipe(m.mango.size, [rs(9000), BOX()]);
      expect(await mango()).toMatchObject({ group: 'ALONE', profit_each: expect.stringMatching(/^-/) });
      expect((await report(DAY2)).categories.find((x: Json) => x.key === comboCategory)).toMatchObject({ earns_from: '0.00', profit_each: expect.stringMatching(/^-/), counts: { STAR: 0, SELLS: 0, EARNS: 0, NEITHER: 0, ALONE: 1 } });
      await recipe(m.mango.size, [rs(90), BOX()]);
    } finally { await asOwner('UPDATE menu_item SET name = $2, category_id = $3 WHERE id = $1', [m.mango.id, name, baseCategory]); }
    expect((await mango()).category).toBe(category);
  });
});

describe('AC-7: who, and which branch', () => {
  it('401; both permissions, on JSON and CSV; never a kitchen login; a custom role with both', async () => {
    await h.addUser('Accountant', 'ACCOUNTANT');
    await h.addUser('OnlySale', 'MANAGER', { overrides: [['item.cost.view', 'DENY']] });
    await h.addUser('OnlyCost', 'MANAGER', { overrides: [['pos.report.view', 'DENY']] });
    const location = (await h.ok('Owner', 'POST', '/api/inventory/locations', { name: uniq('Kitchen'), location_type: 'KITCHEN' })).json().id;
    await h.addUser('Cook', 'KITCHEN', { kitchen: location, overrides: [['pos.report.view', 'GRANT'], ['item.cost.view', 'GRANT'], ['item.view', 'GRANT']] });
    await h.addUser('Special', 'STORE_KEEPER');
    const role = (await h.ok('Owner', 'POST', '/api/permissions/roles', { name: 'Menu', base_role: 'STORE_KEEPER', permissions: ['pos.report.view', 'item.cost.view', 'item.view'] })).json().role_list.find((x: Json) => x.name === 'Menu');
    await h.ok('Owner', 'PATCH', `/api/users/${h.users.Special!.id}`, { custom_role_id: role.key }, 200);
    await h.login('Special', h.users.Special!.username);
    for (const path of [PATH, `${PATH}.csv`]) {
      const url = `${path}?view=items&from=${today}&to=${today}`;
      for (const who of ['Accountant', 'OnlySale', 'OnlyCost', 'Cashier', 'Cook']) {
        const answer = await h.call(who, 'GET', url);
        expect([path, who, answer.statusCode, answer.json().error]).toEqual([path, who, 403, 'FORBIDDEN']);
        // Refused before the query is read.
        expect([who, (await h.call(who, 'GET', `${path}?view=x`)).statusCode]).toEqual([who, 403]);
      }
      expect((await h.call('PizzaScreen', 'GET', url)).statusCode).toBe(403);
      expect((await h.app.inject({ method: 'GET', url })).statusCode).toBe(401);
      expect((await h.call('Owner', 'POST', url, {})).statusCode).toBe(404);
      for (const who of ['Owner', 'Manager', 'Special']) expect([who, (await h.call(who, 'GET', url)).statusCode]).toEqual([who, 200]);
    }
    // Each of the two reports stays as it was for a login with only its permission.
    expect((await h.call('OnlySale', 'GET', `/api/pos/reports/items?view=size&from=${today}&to=${today}`)).statusCode).toBe(200);
    expect((await h.call('OnlyCost', 'GET', '/api/inventory/reports/food-cost')).statusCode).toBe(200);
  });

  it('two branches with a sale each: figures, costs, names, categories and the memory stay apart', async () => {
    const other = async (url: string, body: Json) => (await h.ok('Other', 'POST', url, body)).json();
    const costs = menuCosts(h, 'Other');
    await costs.units();
    const theirs = await costs.stock('Their rupee', '1');
    const [department, category, counter] = [(await other('/api/pos/departments', { name: 'Tandoor' })).id, (await other('/api/pos/menu/categories', { name: 'Naan' })).id, (await other('/api/pos/counters', { name: 'C' })).id];
    const naan = (await other('/api/pos/menu/items', { kind: 'ITEM', name: 'Roghni', category_id: category, department_id: department, sizes: [{ name: 'Regular', price: '50' }] })).sizes[0].id;
    await costs.recipe(naan, [costs.line(theirs, '20')]);
    await other('/api/pos/days/start', {});
    const mine = still(await report(DAY1, today));
    await f.send('Other', f.takeaway([ITEM(naan, 2, '100.00')], '100.00', counter));
    const r = await report(DAY1, today, '', 'Other');
    expect(r).toMatchObject({ days: 1, category_options: [{ id: category, name: 'Naan' }], totals: { items: 1, sale: '100.00', cost: '40.00', profit: '60.00' }, addons: { rows: [] }, apart: { items: 0 } });
    // This branch's days are not the other's period before.
    expect((await report(today, today, '', 'Other')).previous).toBeNull();
    expect(r.rows).toMatchObject([{ key: naan, name: 'Roghni', category: 'Naan', cost: '20.00' }]);
    expect(still(await report(DAY1, today))).toEqual(mine);
    // The other branch's category: nothing, and no word about it.
    for (const [id, who] of [[baseCategory, 'Other'], [category, 'Manager']] as const) expect((await report(DAY1, today, `&category_id=${id}`, who)).rows).toEqual([]);
  });
});

describe('AC-9: limits and the CSV', () => {
  it('400 with a bad view, group, category, order type, more than 31 days, or a group in the summary', async () => {
    const range = `from=${today}&to=${today}`;
    for (const query of [range, `view=chart&${range}`, `view=items&group=GOOD&${range}`, `view=summary&group=STAR&${range}`, `view=items&category_id=1&${range}`, `view=items&order_type=X&${range}`,
      `view=items&${range}&branch_id=branch-two`, 'view=items&from=2026-12-01&to=2027-01-01', 'view=items&from=2026-12-02&to=2026-12-01']) {
      for (const path of [PATH, `${PATH}.csv`]) {
        const answer = await h.call('Manager', 'GET', `${path}?${query}`);
        expect([query, answer.statusCode, answer.json().error]).toEqual([query, 400, 'VALIDATION_ERROR']);
      }
    }
  });

  it('the file is the list of the screen with the add-ons and the notes last; a formula is text; no customer on either', async () => {
    const answer = await h.ok('Manager', 'GET', `${PATH}.csv?view=summary&from=${DAY1}&to=${today}`);
    expect(answer.headers['content-disposition']).toBe(`attachment; filename="menu-engineering-${DAY1}-${today}.csv"`);
    const r = await report(DAY1, today);
    const rows = answer.body.replace(/^\ufeff/, '').trimEnd().split('\r\n');
    expect(rows).toHaveLength(1 + r.rows.length + 1 + 1 + r.addons.rows.length + 3);
    expect(rows.slice(1, 1 + r.rows.length).map(x => x.split(',')[0])).toEqual(r.rows.map((x: Json) => x.kind));
    expect(rows.find(x => x.startsWith('ITEM') && x.includes('1+1'))).toContain(",'=1+1,Regular,1,200.00,,,,200.00,,,Recipe nahi,");
    expect(rows.find(x => x.startsWith('TOTAL'))).toBe(`TOTAL,,,,${r.totals.quantity},,,${r.totals.cost_pct},${r.totals.profit_each},${r.totals.sale},${r.totals.profit},100.0,,`);
    // M-4: the file's TOTAL, APART and ADDON lines are Item sale's total (the amount stands before profit, %, group and group before).
    expect(r.apart.items).toBeGreaterThan(0);
    const amounts = rows.filter(x => /^(TOTAL|APART|ADDON),/.test(x)).map(x => x.split(',').at(-5)!);
    expect(addMoney(amounts)).toBe((await items(DAY1, today)).total.amount);
    expect(rows.at(-1)).toContain(CATEGORY_NOTE);
    for (const text of [answer.body, JSON.stringify(r)]) expect(text).not.toMatch(/Sara|Customer|0300|House 1/);
  });
});

describe('AC-8: the day is closed after the report was open', () => {
  it('what was sold after the last look, and the closed day from then on', async () => {
    const before = rowOf(await report(today), m.pepsi.size)!.quantity;
    await send(f.takeaway([ITEM(m.pepsi.size, 5, '500.00')], '500.00'));
    await asOwner(`UPDATE pos_business_day SET status = 'CLOSED', closed_at = clock_timestamp(), closed_by = $2 WHERE id = $1`, [days[2], h.users.Manager!.id]);
    for (let look = 0; look < 2; look += 1) {
      const r = await report(today);
      expect([r.open, rowOf(r, m.pepsi.size)!.quantity]).toEqual([false, before + 5]);
      expect(still(r)).toEqual(still(await fresh(today)));
    }
  });
});
