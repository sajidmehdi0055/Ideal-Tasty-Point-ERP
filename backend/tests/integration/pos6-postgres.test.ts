import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/errors.js';
import { createStockFromSales } from '../../src/inventory/application/stock-from-sales.js';
import { createHarness, sleep, uniq } from './helpers/pos2-harness.js';
import { key as recipeKey, rcp1Fixtures } from './helpers/rcp1-fixtures.js';
import { countErrorReasons } from './helpers/count-reasons.js';

/**
 * POS-6 stock from sales (docs/engineering/pos-6-contract.md 12.2, B-1 … B-16)
 * against a real PostgreSQL schema as the runtime role, through the real
 * login, the real routes and the real stream.
 */
const h = createHarness('pos6');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let tikka: { id: string; large: string; olives: string };
let calzone: string;
let category: string;

const key = () => `k-${randomUUID()}`;
const ITEM = (size: string, quantity: number, total: string, extra: Json = {}) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total, ...extra });
const takeaway = (lines: unknown[], total: string) =>
  ({ pos_counter_id: f.menu.counter, order_type: 'TAKEAWAY', menu_version: '1', expected_total: total, lines });
async function send(lines: unknown[], total: string, who = 'Cashier'): Promise<Json> {
  const response = await h.call(who, 'POST', '/api/pos/orders', takeaway(lines, total), { 'idempotency-key': key() });
  if (response.statusCode !== 201) throw new Error(`send: ${response.statusCode} ${response.body}`);
  return response.json();
}
const ticketOf = (order: Json, dept: string) => order.tickets.find((t: Json) => t.department_id === dept)!.id as string;
const ready = (who: string, ticket: string, lineIds?: string[]) => h.call(who, 'POST', `/api/kds/tickets/${ticket}/ready`, lineIds ? { line_ids: lineIds } : {});
const recall = (who: string, ticket: string, lineIds?: string[]) => h.call(who, 'POST', `/api/kds/tickets/${ticket}/recall`, lineIds ? { line_ids: lineIds } : {});
const balance = async (item: string, location: string) => Number((await h.admin.query(
  'SELECT COALESCE(sum(quantity_delta), 0)::text AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [item, location])).rows[0].b);
const consumptions = async (lineId: string) => (await h.admin.query(
  `SELECT c.*, (SELECT array_agg(recipe_version_id ORDER BY part_no) FROM sale_consumption_part p WHERE p.consumption_id = c.id) AS versions
   FROM sale_consumption c WHERE order_line_id = $1 ORDER BY ready_seq`, [lineId])).rows;
const saleMoves = async (consumptionId: string) => (await h.admin.query(
  `SELECT sm.*, sm.quantity_base::text AS q, m.quantity_delta::text AS delta FROM sale_movement sm JOIN stock_movement m ON m.id = sm.movement_id
   WHERE sm.consumption_id = $1 ORDER BY sm.direction, sm.item_id`, [consumptionId])).rows;
const versionOf = async (target: string) => (await h.admin.query(
  `SELECT v.id FROM menu_recipe r JOIN menu_recipe_version v ON v.recipe_id = r.id AND v.status = 'ACTIVE' WHERE r.target_id = $1`, [target])).rows[0]?.id as string;
const line = (item_id: string, quantity: string) => ({ item_id, pack_variant_id: null, quantity });
async function saveRecipe(target: string, lines: Json[], base: string | null = null) {
  const response = await h.call('Owner', 'PUT', `/api/inventory/recipes/${target}`,
    { base_version_id: base, lines, ...(base ? { change_note: 'More cheese per owner taste' } : {}) }, recipeKey());
  if (response.statusCode >= 300) throw new Error(`recipe: ${response.statusCode} ${response.body}`);
}
/** Every key / value of a JSON body: no stock word or figure leaks (C.0.4). */
const STOCK_WORDS = /consumption|movement|stock|quantity_base|recipe|balance|location_id/i;

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('PizzaScreen', 'STATION', { department: f.menu.pizzaDept });
  await h.addUser('PizzaScreen2', 'STATION', { department: f.menu.pizzaDept });
  await h.addUser('JuiceScreen', 'STATION', { department: f.menu.juiceDept });
  // Pizza linked to its location (first link, before any day); Juice not linked.
  await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
  // Recipes: Large 1 dough ball + 0.15 kg cheese; Medium 1 dough ball + 0.1 kg cheese; add-on Extra cheese 0.05 kg cheese.
  await saveRecipe(f.menu.pizza.large, [line(f.dough.id, '1'), line(f.cheese.id, '0.15')]);
  await saveRecipe(f.menu.pizza.medium, [line(f.dough.id, '1'), line(f.cheese.id, '0.1')]);
  await saveRecipe(f.menu.cheese, [line(f.cheese.id, '0.05')]);
  // Tikka Large (recipe) with an add-on "Olives" without recipe (P6-13); Calzone without recipe (R-89).
  category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Cat6') })).json().id;
  const extras = (await h.ok('Owner', 'POST', '/api/pos/menu/addon-groups', { name: uniq('Extras'), addons: [{ name: 'Olives', price: '100' }] })).json();
  const t = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Tikka'), category_id: category, department_id: f.menu.pizzaDept,
    sizes: [{ name: 'Large', price: '1800' }], addon_group_ids: [extras.id] })).json();
  tikka = { id: t.id, large: t.sizes[0].id, olives: extras.addons[0].id };
  await saveRecipe(tikka.large, [line(f.dough.id, '1'), line(f.cheese.id, '0.15')]);
  calzone = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Calzone'), category_id: category, department_id: f.menu.pizzaDept,
    sizes: [{ name: 'Regular', price: '900' }] })).json().sizes[0].id;
  await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
  await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: f.menu.counter, opening_float: '0' }, 201);
}, 180_000);
afterAll(() => h.tearDown());

describe('Ready deducts the recipe at the department location (B-1, B-9, B-10)', () => {
  it('B-1 / B-9: STATION Ready of a quantity-2 Large line -> Pizza −2 dough balls, −0.3 kg cheese; one DEDUCTED consumption with the version; no maida / oil', async () => {
    const order = await send([ITEM(f.menu.pizza.large, 2, '3200.00')], '3200.00');
    const before = { dough: await balance(f.dough.id, f.pizzaLoc.id), cheese: await balance(f.cheese.id, f.pizzaLoc.id), oil: await balance(f.oil.id, f.pizzaLoc.id) };
    const stream = await h.openStream(h.users.PizzaScreen!.token, null);
    const answer = await ready('PizzaScreen', ticketOf(order, f.menu.pizzaDept));
    expect(answer.statusCode).toBe(200);
    expect(await balance(f.dough.id, f.pizzaLoc.id)).toBeCloseTo(before.dough - 2, 6);
    expect(await balance(f.cheese.id, f.pizzaLoc.id)).toBeCloseTo(before.cheese - 0.3, 6);
    expect(await balance(f.oil.id, f.pizzaLoc.id)).toBe(before.oil);
    const [c] = await consumptions(order.lines[0].id);
    expect(c).toMatchObject({ kind: 'DEDUCTED', cause: 'READY', location_id: f.pizzaLoc.id, quantity: 2, movement_count: 2, actor_role: 'STATION',
      actor_id: h.users.PizzaScreen!.id, ready_seq: 1, reversed_at: null });
    expect(c.session_id).not.toBeNull();
    expect(c.versions).toEqual([await versionOf(f.menu.pizza.large)]);
    const moves = await saleMoves(c.id);
    expect(moves.map((m: Json) => [m.item_id, m.q]).sort()).toEqual([[f.cheese.id, '0.300000'], [f.dough.id, '2.000000']].sort());
    // Audit stamped STATION / the screen user (rule 8).
    const audits = (await h.admin.query(`SELECT actor_id, actor_role FROM stock_movement_audit WHERE stock_movement_id = ANY($1::uuid[])`,
      [moves.map((m: Json) => m.movement_id)])).rows;
    expect(audits).toEqual(moves.map(() => ({ actor_id: h.users.PizzaScreen!.id, actor_role: 'STATION' })));
    // B-10: the Ready answer and the STATION's stream carry no stock field or figure; STOCK_POSITION only for stock.view.
    expect(JSON.stringify(answer.json())).not.toMatch(STOCK_WORDS);
    await sleep(400);
    stream.close();
    expect(stream.received.filter(e => e.event === 'data').every(e => e.data.type !== 'STOCK_POSITION')).toBe(true);
    expect(JSON.stringify(stream.received)).not.toMatch(/STOCK_POSITION|quantity_base|0\.300000/);
    const positions = (await h.admin.query(`SELECT view_permission FROM data_change WHERE entity_type = 'STOCK_POSITION' AND entity_key LIKE $1`,
      [`%${f.dough.id}%`])).rows;
    expect(positions.length).toBeGreaterThan(0);
    expect(positions.every((r: Json) => r.view_permission === 'stock.view')).toBe(true);
  });

  it('B-1b: an add-on recipe is deducted per unit and multiplied by the line quantity (rcp-1 9 rule 2)', async () => {
    // Large ×3 with Extra cheese: cheese (0.15 + 0.05) × 3 = 0.6 kg, dough 3; size and add-on summed into one SALE per item.
    const order = await send([ITEM(f.menu.pizza.large, 3, '5250.00', { addon_ids: [f.menu.cheese] })], '5250.00');
    const before = { dough: await balance(f.dough.id, f.pizzaLoc.id), cheese: await balance(f.cheese.id, f.pizzaLoc.id) };
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticketOf(order, f.menu.pizzaDept)}/ready`, {}, 200);
    expect(await balance(f.dough.id, f.pizzaLoc.id)).toBeCloseTo(before.dough - 3, 6);
    expect(await balance(f.cheese.id, f.pizzaLoc.id)).toBeCloseTo(before.cheese - 0.6, 6);
    const [c] = await consumptions(order.lines[0].id);
    expect(c).toMatchObject({ kind: 'DEDUCTED', quantity: 3, movement_count: 2 });
    expect(c.versions).toEqual([await versionOf(f.menu.pizza.large), await versionOf(f.menu.cheese)]);
  });
  it('B-10: an Owner with stock.view receives STOCK_POSITION of the moved pair on the stream', async () => {
    const order = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    const stream = await h.openStream(h.users.Owner!.token, 'STOCK_POSITION');
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticketOf(order, f.menu.pizzaDept)}/ready`, {}, 200);
    await stream.waitFor(e => e.event === 'data' && e.data.type === 'STOCK_POSITION');
    stream.close();
  });
});

describe('idempotent Ready and take-back (B-2, B-14)', () => {
  it('B-2: the same Ready twice and two concurrent Readies -> one consumption; take-back -> equal linked SALE_REVERSAL; Ready again -> ready_seq 2', async () => {
    const order = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    const ticket = ticketOf(order, f.menu.pizzaDept);
    const [a, b] = await Promise.all([ready('PizzaScreen', ticket), ready('Owner', ticket)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    await sleep(1100);
    expect((await ready('PizzaScreen', ticket)).statusCode).toBe(200);
    const lineId = order.lines[0].id as string;
    expect(await consumptions(lineId)).toHaveLength(1);
    const before = await balance(f.cheese.id, f.pizzaLoc.id);
    const back = await recall('PizzaScreen', ticket);
    expect(back.statusCode).toBe(200);
    expect(JSON.stringify(back.json())).not.toMatch(STOCK_WORDS);
    const [first] = await consumptions(lineId);
    expect(first).toMatchObject({ reversed_by: h.users.PizzaScreen!.id, reversed_role: 'STATION' });
    const moves = await saleMoves(first.id);
    const sales = moves.filter((m: Json) => m.direction === 'SALE');
    const reversals = moves.filter((m: Json) => m.direction === 'SALE_REVERSAL');
    expect(reversals.map((r: Json) => [r.item_id, r.q, r.reverses_movement_id]).sort())
      .toEqual(sales.map((s: Json) => [s.item_id, s.q, s.movement_id]).sort());
    expect(await balance(f.cheese.id, f.pizzaLoc.id)).toBeCloseTo(before + 0.15, 6);
    expect((await ready('PizzaScreen', ticket)).statusCode).toBe(200);
    const all = await consumptions(lineId);
    expect(all.map((c: Json) => [c.ready_seq, c.reversed_at === null])).toEqual([[1, false], [2, true]]);
    expect(await balance(f.cheese.id, f.pizzaLoc.id)).toBeCloseTo(before, 6);
  });

  it('B-14: a recipe changed after Ready -> the consumption keeps the old version; take-back reverses the old quantities', async () => {
    const order = await send([ITEM(tikka.large, 1, '1800.00')], '1800.00');
    const ticket = ticketOf(order, f.menu.pizzaDept);
    const old = await versionOf(tikka.large);
    await h.ok('Manager', 'POST', `/api/kds/tickets/${ticket}/ready`, {}, 200);
    await saveRecipe(tikka.large, [line(f.dough.id, '1'), line(f.cheese.id, '0.25')], old);
    expect(await versionOf(tikka.large)).not.toBe(old);
    const before = await balance(f.cheese.id, f.pizzaLoc.id);
    await h.ok('Manager', 'POST', `/api/kds/tickets/${ticket}/recall`, {}, 200);
    const [c] = await consumptions(order.lines[0].id);
    expect(c.versions).toEqual([old]);
    expect(c.reversed_role).toBe('MANAGER');
    expect(await balance(f.cheese.id, f.pizzaLoc.id)).toBeCloseTo(before + 0.15, 6);
  });
});

describe('hand-over before Ready (B-3)', () => {
  it('B-3: Done with confirm_not_ready deducts the NEW lines once (cashier, HANDOVER); a later department Ready -> ORDER_DONE', async () => {
    const order = await send([ITEM(f.menu.pizza.large, 1, '1600.00'), ITEM(f.menu.pizza.medium, 1, '1200.00')], '2800.00');
    const ticket = ticketOf(order, f.menu.pizzaDept);
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticket}/ready`, { line_ids: [order.lines[0].id] }, 200);
    const done = await h.call('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true });
    expect(done.statusCode).toBe(200);
    expect(JSON.stringify(done.json())).not.toMatch(/consumption|movement|quantity_base|recipe/i);
    const [large] = await consumptions(order.lines[0].id);
    const [medium] = await consumptions(order.lines[1].id);
    expect(large).toMatchObject({ cause: 'READY', actor_role: 'STATION' });
    expect(medium).toMatchObject({ cause: 'HANDOVER', actor_role: 'CASHIER', actor_id: h.users.Cashier!.id, kind: 'DEDUCTED' });
    const again = await ready('PizzaScreen', ticket);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('ORDER_DONE');
    expect(await consumptions(order.lines[1].id)).toHaveLength(1);
  });

  it('B-3: a rider hand-over of 2 orders deducts both orders\' forced lines (one call)', async () => {
    const area = await h.deliveryAreaFixture();
    const rider = (await h.ok('Manager', 'POST', '/api/pos/riders', { name: uniq('Imran'), phone: '0300 1112223' })).json().id;
    const sara = (await h.ok('Owner', 'POST', '/api/pos/customers', { name: 'Sara', phone: '0300 7654399', credit_allowed: false, credit_limit: '0' })).json().id;
    const delivery = (lines: unknown[], total: string) => ({ pos_counter_id: f.menu.counter, order_type: 'DELIVERY', menu_version: '1', expected_total: total, lines,
      customer_id: sara, delivery_address: 'House 1', ...area.fields });
    const orders: Json[] = [];
    for (const total of ['1600.00', '1600.00']) {
      const response = await h.call('Cashier', 'POST', '/api/pos/orders', delivery([ITEM(f.menu.pizza.large, 1, total)], total), { 'idempotency-key': key() });
      expect(response.statusCode, response.body).toBe(201);
      orders.push(response.json());
    }
    const slip = await h.call('Cashier', 'POST', `/api/pos/riders/${rider}/handovers`, { order_ids: orders.map(o => o.id), confirm_not_ready: true },
      { 'idempotency-key': key() });
    expect(slip.statusCode, slip.body).toBe(201);
    for (const o of orders) {
      expect(await consumptions(o.lines[0].id)).toMatchObject([{ cause: 'HANDOVER', actor_role: 'CASHIER', kind: 'DEDUCTED' }]);
    }
  });
});

describe('spares, deals, below zero, missing recipes (B-4 … B-7)', () => {
  it('B-4: cancel after Ready -> no reversal; Use spare -> FROM_SPARE linked, no movement; take-back of either -> 409; cancel before Ready -> nothing', async () => {
    const first = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticketOf(first, f.menu.pizzaDept)}/ready`, {}, 200);
    const [source] = await consumptions(first.lines[0].id);
    const cancelled = await h.call('Manager', 'POST', `/api/pos/orders/${first.id}/cancellations`,
      { scope: 'ORDER', reason: 'Customer left', expected_amount: '1600' }, { 'idempotency-key': key() });
    expect(cancelled.statusCode, cancelled.body).toBe(201);
    const spareId = cancelled.json().cancellation.lines[0].spare_id as string;
    expect((await consumptions(first.lines[0].id))[0].reversed_at).toBeNull();
    const second = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    const moved = await h.count('SELECT count(*) AS n FROM stock_movement');
    const used = await h.call('PizzaScreen', 'POST', `/api/kds/spares/${spareId}/use`, { line_id: second.lines[0].id });
    expect(used.statusCode, used.body).toBe(200);
    expect(JSON.stringify(used.json())).not.toMatch(/consumption|movement|quantity_base|recipe/i);
    expect(await h.count('SELECT count(*) AS n FROM stock_movement')).toBe(moved);
    expect(await consumptions(second.lines[0].id)).toMatchObject([{ kind: 'FROM_SPARE', cause: 'SPARE', spare_id: spareId,
      source_consumption_id: source.id, movement_count: 0, location_id: f.pizzaLoc.id }]);
    const takeBack = await recall('PizzaScreen', ticketOf(second, f.menu.pizzaDept));
    expect(takeBack.statusCode).toBe(409);
    expect(takeBack.json().error).toBe('READY_TAKEBACK_SPARE_EXISTS');
    expect(await h.count('SELECT count(*) AS n FROM stock_movement')).toBe(moved);
    // Cancel before Ready: no consumption.
    const third = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    expect((await h.call('Manager', 'POST', `/api/pos/orders/${third.id}/cancellations`, { scope: 'ORDER', reason: 'Wrong order', expected_amount: '1600' },
      { 'idempotency-key': key() })).statusCode).toBe(201);
    expect(await consumptions(third.lines[0].id)).toEqual([]);
  });

  it('B-5: a deal -> only its Pizza part (Medium recipe) is deducted; no consumption for the DEAL line', async () => {
    const order = await send([{ kind: 'DEAL', item_id: f.menu.deal.id, quantity: 1, expected_line_total: '2000.00',
      parts: [{ part_id: f.menu.deal.pizzaPart, size_id: f.menu.pizza.medium, quantity: 1 }, { part_id: f.menu.deal.drinkPart, size_id: f.menu.pepsi.size, quantity: 1 },
        { part_id: f.menu.deal.drinkPart, size_id: f.menu.sevenUp.size, quantity: 1 }] }], '2000.00');
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticketOf(order, f.menu.pizzaDept)}/ready`, {}, 200);
    const dealLine = order.lines.find((l: Json) => l.kind === 'DEAL');
    const part = order.lines.find((l: Json) => l.kind === 'DEAL_PART' && l.department_id === f.menu.pizzaDept);
    expect(await consumptions(dealLine.id)).toEqual([]);
    const [c] = await consumptions(part.id);
    expect(c).toMatchObject({ kind: 'DEDUCTED', menu_item_size_id: f.menu.pizza.medium });
    expect((await saleMoves(c.id)).map((m: Json) => m.q).sort()).toEqual(['0.100000', '1.000000']);
  });

  it('B-6: no stock at the location -> Ready 200, below zero, on the minus list with last movement SALE; no stock.went_negative event', async () => {
    const order = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    await h.ok('PizzaScreen', 'POST', `/api/kds/tickets/${ticketOf(order, f.menu.pizzaDept)}/ready`, {}, 200);
    expect(await balance(f.dough.id, f.pizzaLoc.id)).toBeLessThan(0);
    const list = (await h.ok('Owner', 'GET', '/api/stock/negative-balances')).json() as Json[];
    const row = list.find(r => r.item_id === f.dough.id && r.location_id === f.pizzaLoc.id)!;
    expect(row.last_movement.movement_type).toBe('SALE');
    expect(await h.count(`SELECT count(*) AS n FROM outbox_event WHERE event_type = 'stock.went_negative'`)).toBe(0);
  });

  it('B-7: size without recipe -> NO_RECIPE; add-on without recipe on a size with one -> DEDUCTED (P6-13); juice not linked -> NO_LOCATION; all listed (7.1)', async () => {
    await sleep(1100);
    const order = await send([ITEM(calzone, 1, '900.00'), ITEM(tikka.large, 1, '1900.00', { addon_ids: [tikka.olives] }), ITEM(f.menu.mango.size, 2, '600.00')], '3400.00');
    const moved = await h.count('SELECT count(*) AS n FROM sale_movement');
    expect((await ready('PizzaScreen', ticketOf(order, f.menu.pizzaDept))).statusCode).toBe(200);
    expect((await ready('JuiceScreen', ticketOf(order, f.menu.juiceDept))).statusCode).toBe(200);
    expect(await consumptions(order.lines[0].id)).toMatchObject([{ kind: 'NO_RECIPE', movement_count: 0, versions: [null] }]);
    const [t] = await consumptions(order.lines[1].id);
    expect(t).toMatchObject({ kind: 'DEDUCTED', movement_count: 2 });
    expect(t.versions).toEqual([await versionOf(tikka.large), null]);
    expect(await consumptions(order.lines[2].id)).toMatchObject([{ kind: 'NO_LOCATION', location_id: null, quantity: 2, movement_count: 0, actor_role: 'STATION' }]);
    expect(await h.count('SELECT count(*) AS n FROM sale_movement')).toBe(moved + 2);
    const list = (await h.ok('Manager', 'GET', '/api/inventory/sales-without-recipe')).json();
    const rowOf = (kind: string, id: string) => list.rows.find((r: Json) => r.kind === kind && r.target_id === id);
    expect(rowOf('NO_RECIPE', calzone)).toMatchObject({ target_kind: 'SIZE', size_name: 'Regular', lines: 1, quantity: 1, has_recipe_now: false });
    expect(rowOf('NO_RECIPE', tikka.olives)).toMatchObject({ target_kind: 'ADDON', item_name: expect.any(String), size_name: 'Olives', lines: 1 });
    expect(rowOf('NO_LOCATION', f.menu.mango.size)).toMatchObject({ target_kind: 'SIZE', lines: 1, quantity: 2 });
    expect(list.total_lines).toBe(list.rows.reduce((s: number, r: Json) => s + r.lines, 0));
    const onlyLocation = (await h.ok('Manager', 'GET', '/api/inventory/sales-without-recipe?kind=NO_LOCATION')).json();
    expect(onlyLocation.rows.every((r: Json) => r.kind === 'NO_LOCATION')).toBe(true);
  });
});

describe('B-16 batch above 100 lines (17.1)', () => {
  it('a Done of 150 lines not Ready (3 batches of 50, the cart maximum) deducts every line in one call', async () => {
    const fifty = () => Array.from({ length: 50 }, () => ITEM(f.menu.pizza.large, 1, '1600.00'));
    const order = await send(fifty(), '80000.00');
    for (let batch = 0; batch < 2; batch += 1) {
      const added = await h.call('Cashier', 'POST', `/api/pos/orders/${order.id}/lines`, { menu_version: '1', expected_batch_total: '80000.00', lines: fifty() },
        { 'idempotency-key': key() });
      expect(added.statusCode, added.body).toBe(201);
    }
    const before = await balance(f.dough.id, f.pizzaLoc.id);
    expect((await h.call('Cashier', 'POST', `/api/pos/orders/${order.id}/done`, { confirm_not_ready: true })).statusCode).toBe(200);
    expect(await h.count('SELECT count(*) AS n FROM sale_consumption c JOIN pos_order_line l ON l.id = c.order_line_id WHERE l.order_id = $1', [order.id])).toBe(150);
    expect(await balance(f.dough.id, f.pizzaLoc.id)).toBeCloseTo(before - 150, 6);
  });
});

describe('B-15 concurrency (2.4)', () => {
  it('two STATIONs Ready tickets sharing items at once, opposite line orders -> no deadlock, both deducted', async () => {
    const sizes = [f.menu.pizza.large, f.menu.pizza.medium, tikka.large];
    const prices: Record<string, number> = { [f.menu.pizza.large]: 1600, [f.menu.pizza.medium]: 1200, [tikka.large]: 1800 };
    const make = (order: string[]) => send(order.map(s => ITEM(s, 1, `${prices[s]}.00`)), `${order.reduce((t, s) => t + prices[s]!, 0)}.00`);
    const deadlocks = async () => Number((await h.admin.query('SELECT deadlocks::text AS n FROM pg_stat_database WHERE datname = current_database()')).rows[0].n);
    const before = await deadlocks();
    for (let round = 0; round < 5; round += 1) {
      const a = await make([...sizes, ...sizes, ...sizes]);
      const b = await make([...sizes, ...sizes, ...sizes].reverse());
      const [ra, rb] = await Promise.all([ready('PizzaScreen', ticketOf(a, f.menu.pizzaDept)), ready('PizzaScreen2', ticketOf(b, f.menu.pizzaDept))]);
      expect([ra.statusCode, rb.statusCode]).toEqual([200, 200]);
      for (const o of [a, b]) {
        expect(await h.count('SELECT count(*) AS n FROM sale_consumption c JOIN pos_order_line l ON l.id = c.order_line_id WHERE l.order_id = $1', [o.id])).toBe(9);
      }
    }
    await sleep(600);
    expect(await deadlocks()).toBe(before);
  });
});

describe('the sale actor (B-11, rule 8)', () => {
  it('a STATION with kds.ticket.ready DENY after login -> 403 at the route, nothing written', async () => {
    const screen = await h.addUser('DeniedScreen', 'STATION', { department: f.menu.pizzaDept });
    const order = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    await h.admin.query(`INSERT INTO user_permission_override (user_id, permission_code, effect, set_by) VALUES ($1, 'kds.ticket.ready', 'DENY', $1)`, [screen.id]);
    expect((await ready('DeniedScreen', ticketOf(order, f.menu.pizzaDept))).statusCode).toBe(403);
    expect(await consumptions(order.lines[0].id)).toEqual([]);
  });

  it('a user switched off between the route check and the write -> 403 SALE_ACTOR_INVALID, nothing written', async () => {
    const manager = await h.addUser('Manager2', 'MANAGER');
    const order = await send([ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    const lineId = order.lines[0].id as string;
    // One transaction (the line, ticket and order Ready as POS would leave them), then the user switched off before the stock call.
    const client: PoolClient = await h.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE pos_order_line SET status = 'READY', ready_seq = ready_seq + 1, ready_by = $2, ready_at = clock_timestamp() WHERE id = $1`,
        [lineId, manager.id]);
      await client.query(`UPDATE kds_ticket SET status = 'READY', ready_at = clock_timestamp(), ready_by = $2 WHERE order_id = $1`, [order.id, manager.id]);
      await client.query(`UPDATE pos_order SET kitchen_status = 'READY', ready_at = clock_timestamp() WHERE id = $1`, [order.id]);
      await client.query('UPDATE app_user SET active = false WHERE id = $1', [manager.id]);
      const error = await createStockFromSales().consumeOnReady(client, {
        branchId: 'branch-main', orderLineId: lineId, readySeq: 1, locationId: f.pizzaLoc.id, menuItemSizeId: f.menu.pizza.large, orderType: 'TAKEAWAY', addons: [], quantity: 1,
        actor: { userId: manager.id, sessionId: null }, cause: 'READY',
      }).catch(e => e);
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ status: 403, code: 'SALE_ACTOR_INVALID' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await consumptions(lineId)).toEqual([]);
  });
});

describe('after sales, transfers and counts (B-8)', () => {
  it('a transfer Store -> Pizza is a move (TRANSFER_OUT / IN); a finalised count at Pizza writes only counted − book', async () => {
    await h.ok('Owner', 'POST', '/api/inventory/stock/opening', { item_id: f.oil.id, location_id: f.store.id, quantity: '10' }, 201);
    const transfer = (await h.ok('Owner', 'POST', '/api/inventory/transfers', { from_location_id: f.store.id, to_location_id: f.pizzaLoc.id,
      lines: [{ item_id: f.oil.id, quantity: '4' }] }, 201)).json();
    expect((await h.admin.query('SELECT movement_type FROM stock_movement WHERE id = $1', [transfer.lines[0].out_movement_id])).rows[0].movement_type).toBe('TRANSFER_OUT');
    const book = await balance(f.cheese.id, f.pizzaLoc.id);
    const count = (await h.ok('Owner', 'POST', '/api/inventory/counts', { location_id: f.pizzaLoc.id, item_ids: [f.cheese.id] }, 201)).json();
    await h.ok('Owner', 'PUT', `/api/inventory/counts/${count.id}/entries`, { entries: [{ line_id: count.lines[0].id, counted_quantity: '5' }] }, 200);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/submit`, {}, 200);
    await h.ok('Owner', 'POST', `/api/inventory/counts/${count.id}/finalise`, { round: 1, ...(await countErrorReasons(h.admin, count.id)) }, 200);
    const adjustment = (await h.admin.query(`SELECT m.quantity_delta::text AS d FROM stock_count_result r JOIN stock_count_line l ON l.id = r.stock_count_line_id
      JOIN stock_movement m ON m.id = r.adjustment_movement_id WHERE l.stock_count_id = $1`, [count.id])).rows;
    expect(adjustment.map((r: Json) => Number(r.d))).toEqual([Number((5 - book).toFixed(6))]);
    expect(await balance(f.cheese.id, f.pizzaLoc.id)).toBeCloseTo(5, 6);
  });
});

describe('reports and the reminder (B-13, B-12)', () => {
  it('7.1 / 7.2 permissions: a Cashier 403; Kitchen scope on 7.2; bad range 400', async () => {
    expect((await h.call('Cashier', 'GET', '/api/inventory/sales-without-recipe')).statusCode).toBe(403);
    expect((await h.call('Cashier', 'GET', '/api/inventory/sales-usage')).statusCode).toBe(403);
    const bad = await h.call('Owner', 'GET', '/api/inventory/sales-usage?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z');
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    await h.addUser('PizzaKitchen', 'KITCHEN', { kitchen: f.pizzaLoc.id, overrides: [['stock.view', 'GRANT']] });
    const pizza = (await h.ok('PizzaKitchen', 'GET', '/api/inventory/sales-usage')).json();
    expect(pizza.locations.map((l: Json) => l.location_id)).toEqual([f.pizzaLoc.id]);
    expect((await h.call('PizzaKitchen', 'GET', `/api/inventory/sales-usage?location_id=${f.upper.id}`)).statusCode).toBe(404);
  });

  it('7.2 groups by the stored location with sold, taken back and net per item', async () => {
    const usage = (await h.ok('Owner', 'GET', '/api/inventory/sales-usage')).json();
    const pizza = usage.locations.find((l: Json) => l.location_id === f.pizzaLoc.id);
    expect(pizza.counts.deducted).toBeGreaterThan(0);
    expect(pizza.counts.from_spare).toBe(1);
    expect(pizza.counts.reversed).toBeGreaterThan(0);
    const dough = pizza.items.find((i: Json) => i.item_id === f.dough.id);
    expect(Number(dough.net)).toBeCloseTo(Number(dough.sold) - Number(dough.reversed), 6);
    expect(dough.sold).toMatch(/^\d+\.\d{6}$/);
  });

  it('7.3 reminder: not counted / COUNTING / FINALISED; CANCELLED ignored; never blocks the close (names and states only)', async () => {
    const day = (await h.ok('Owner', 'GET', '/api/pos/days')).json()[0];
    const counts = (await h.ok('Cashier', 'GET', `/api/pos/days/${day.id}/department-counts`)).json();
    expect(counts.locations).toEqual([{ department_names: [expect.any(String)], location_id: f.pizzaLoc.id, location_name: f.pizzaLoc.name,
      count: { count_number: expect.any(String), status: 'FINALISED' } }]);
    expect(JSON.stringify(counts)).not.toMatch(/quantity|balance/);
    expect((await h.call('PizzaScreen', 'GET', `/api/pos/days/${day.id}/department-counts`)).statusCode).toBe(403);
    expect((await h.call('Cashier', 'GET', `/api/pos/days/${randomUUID()}/department-counts`)).json().error).toBe('POS_BUSINESS_DAY_NOT_FOUND');
    // A COUNTING count started later is the newest; then cancelled -> the FINALISED one again.
    const counting = (await h.ok('Owner', 'POST', '/api/inventory/counts', { location_id: f.pizzaLoc.id, item_ids: [f.dough.id] }, 201)).json();
    expect((await h.ok('Cashier', 'GET', `/api/pos/days/${day.id}/department-counts`)).json().locations[0].count.status).toBe('COUNTING');
    await h.ok('Owner', 'POST', `/api/inventory/counts/${counting.id}/cancel`, { reason: 'Started by mistake' }, 200);
    expect((await h.ok('Cashier', 'GET', `/api/pos/days/${day.id}/department-counts`)).json().locations[0].count.status).toBe('FINALISED');
  });

  it('7.4 day report stock_links: a first link and an item move of the day (screen and CSV)', async () => {
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.juiceDept}`, { stock_location_id: f.biryaniLoc.id }, 200);
    await h.ok('Owner', 'PATCH', `/api/pos/menu/items/${tikka.id}`, { department_id: f.menu.juiceDept }, 200);
    const report = (await h.ok('Owner', 'GET', '/api/pos/reports/day')).json();
    expect(report.stock_links.first_links).toEqual([expect.objectContaining({ department_id: f.menu.juiceDept, location_id: f.biryaniLoc.id,
      location_name: f.biryaniLoc.name, by_name: 'Owner Person' })]);
    expect(report.stock_links.item_moves).toEqual([expect.objectContaining({ menu_item_id: tikka.id })]);
    expect(report.stock_links.link_changes).toEqual([]);
    const csv = await h.call('Owner', 'GET', `/api/pos/reports/day.csv?section=actions&day_id=${report.day.id}`);
    expect(csv.statusCode).toBe(200);
    expect(csv.body).toContain('DEPARTMENT_FIRST_LINK');
    expect(csv.body).toContain('ITEM_DEPARTMENT_MOVE');
    // B-12 (P6-3): the Tikka line sent before the move stays at the Pizza location; a new Tikka line goes to Juice (now linked to Biryani).
    const after = await send([ITEM(tikka.large, 1, '1800.00')], '1800.00');
    await h.ok('Owner', 'POST', `/api/kds/tickets/${ticketOf(after, f.menu.juiceDept)}/ready`, {}, 200);
    expect(await consumptions(after.lines[0].id)).toMatchObject([{ kind: 'DEDUCTED', location_id: f.biryaniLoc.id }]);
    const usage = (await h.ok('Owner', 'GET', '/api/inventory/sales-usage')).json();
    expect(usage.locations.map((l: Json) => l.location_id).sort()).toEqual([f.pizzaLoc.id, f.biryaniLoc.id].sort());
  });

  it('B-12: a take-back after the department and its location were switched off reverses at the stored location', async () => {
    const order = await send([ITEM(tikka.large, 1, '1800.00')], '1800.00');
    const ticket = ticketOf(order, f.menu.juiceDept);
    await h.ok('Owner', 'POST', `/api/kds/tickets/${ticket}/ready`, {}, 200);
    const [c] = await consumptions(order.lines[0].id);
    await h.admin.query(`UPDATE app_user SET active = false WHERE pos_department_id = $1`, [f.menu.juiceDept]);
    await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.juiceDept}`, { active: false }, 200);
    // The API refuses to switch off a location that still holds stock (here below zero): switched off as the schema owner (rule 6 backstop).
    expect((await h.call('Owner', 'PATCH', `/api/inventory/locations/${f.biryaniLoc.id}`, { active: false })).json().error).toBe('LOCATION_HAS_STOCK');
    await h.admin.query('UPDATE stock_location SET active = false WHERE id = $1', [f.biryaniLoc.id]);
    await sleep(150);
    expect((await recall('Owner', ticket)).statusCode).toBe(200);
    const reversals = (await saleMoves(c.id)).filter((m: Json) => m.direction === 'SALE_REVERSAL');
    expect(reversals.length).toBe(2);
    expect(reversals.every((m: Json) => m.location_id === f.biryaniLoc.id)).toBe(true);
  });
});
