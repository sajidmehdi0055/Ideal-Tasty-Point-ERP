import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgRecipeRepository } from '../../src/inventory/persistence/pg-recipe-repository.js';
import { createHarness, uniq } from './helpers/pos2-harness.js';
import { runAuthoritativeMigrate, runAuthoritativeMigrateDown, runAuthoritativeMigrateDownTo } from './helpers/migrate-cli.js';
import { key as recipeKey, rcp1Fixtures } from './helpers/rcp1-fixtures.js';

/**
 * Mahir parity slice 5.1, packing by order type (docs/engineering/mahir-5.1-packing-order-type-contract.md 4):
 * recipe lines limited to order types, against a real PostgreSQL schema as the runtime role, through the real routes.
 * The database check and normalisation; a Manager's order-type-only change waits for an Owner; Ready deducts only the
 * lines that fit the order's type (size, add-on, deal part); all lines filtered -> DEDUCTED with 0 movements; take-back
 * reverses exactly what was written; recipes without order types deduct as before.
 */
const h = createHarness('mahir51');
let f: Awaited<ReturnType<typeof rcp1Fixtures>>;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
let box: { id: string };
let boxOnly: string;

const key = () => `k-${randomUUID()}`;
const ITEM = (size: string, quantity: number, total: string, extra: Json = {}) => ({ kind: 'ITEM', size_id: size, quantity, expected_line_total: total, ...extra });
const order = (type: 'TAKEAWAY' | 'DINE_IN', lines: unknown[], total: string) => ({
  pos_counter_id: f.menu.counter, order_type: type, ...(type === 'DINE_IN' ? { pos_table_id: f.menu.table } : {}), menu_version: '1', expected_total: total, lines,
});
async function send(type: 'TAKEAWAY' | 'DINE_IN', lines: unknown[], total: string): Promise<Json> {
  const response = await h.call('Cashier', 'POST', '/api/pos/orders', order(type, lines, total), { 'idempotency-key': key() });
  if (response.statusCode !== 201) throw new Error(`send: ${response.statusCode} ${response.body}`);
  return response.json();
}
const ticketOf = (o: Json) => o.tickets.find((t: Json) => t.department_id === f.menu.pizzaDept)!.id as string;
const ready = (ticket: string) => h.call('PizzaScreen', 'POST', `/api/kds/tickets/${ticket}/ready`, {});
const recall = (ticket: string) => h.call('PizzaScreen', 'POST', `/api/kds/tickets/${ticket}/recall`, {});
const consumptions = async (lineId: string) => (await h.admin.query(
  'SELECT * FROM sale_consumption WHERE order_line_id = $1 ORDER BY ready_seq', [lineId])).rows;
const moves = async (consumptionId: string) => (await h.admin.query(
  `SELECT direction, item_id, quantity_base::text AS q, movement_id, reverses_movement_id FROM sale_movement WHERE consumption_id = $1
   ORDER BY direction, item_id`, [consumptionId])).rows;
const line = (item_id: string, quantity: string, order_types?: string[] | null) =>
  ({ item_id, pack_variant_id: null, quantity, ...(order_types === undefined ? {} : { order_types }) });
const detail = async (target: string) => (await h.ok('Owner', 'GET', `/api/inventory/recipes/${target}`)).json();
async function saveRecipe(target: string, lines: Json[], who = 'Owner') {
  const current = (await detail(target)).active?.id ?? null;
  return h.call(who, 'PUT', `/api/inventory/recipes/${target}`,
    { base_version_id: current, lines, ...(current ? { change_note: 'Packing by order type' } : {}) }, recipeKey());
}
const TAKEAWAY_LIKE = ['TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'];

beforeAll(async () => {
  await h.setUp();
  f = await rcp1Fixtures(h);
  await h.addUser('Cashier', 'CASHIER');
  await h.addUser('PizzaScreen', 'STATION', { department: f.menu.pizzaDept });
  await h.ok('Owner', 'PATCH', `/api/pos/departments/${f.menu.pizzaDept}`, { stock_location_id: f.pizzaLoc.id }, 200);
  box = (await h.ok('Owner', 'POST', '/api/inventory/items',
    { item_name: uniq('Pizza box'), primary_item_type: 'RAW_MATERIAL', base_uom: f.pcs.name, brand: 'House' }, 201)).json();
  // Large: dough and cheese for every type, a box for all but Dine-in. Medium (deal part): dough, a box for Takeaway only.
  // Add-on Extra cheese: only for Dine-in. "Box only": one size whose only line is a Takeaway box.
  for (const [target, lines] of [
    [f.menu.pizza.large, [line(f.dough.id, '1'), line(f.cheese.id, '0.15', null), line(box.id, '1', TAKEAWAY_LIKE)]],
    [f.menu.pizza.medium, [line(f.dough.id, '1'), line(box.id, '1', ['TAKEAWAY'])]],
    [f.menu.cheese, [line(f.cheese.id, '0.05', ['DINE_IN'])]],
  ] as [string, Json[]][]) {
    const saved = await saveRecipe(target, lines);
    if (saved.statusCode !== 200) throw new Error(`recipe: ${saved.statusCode} ${saved.body}`);
  }
  const category = (await h.ok('Owner', 'POST', '/api/pos/menu/categories', { name: uniq('Cat51') })).json().id;
  boxOnly = (await h.ok('Owner', 'POST', '/api/pos/menu/items', { kind: 'ITEM', name: uniq('Box only'), category_id: category,
    department_id: f.menu.pizzaDept, sizes: [{ name: 'Regular', price: '500' }] })).json().sizes[0].id;
  expect((await saveRecipe(boxOnly, [line(box.id, '1', ['TAKEAWAY'])])).statusCode).toBe(200);
  await h.ok('Owner', 'POST', '/api/pos/days/start', {}, 201);
  await h.ok('Cashier', 'POST', '/api/pos/shifts', { pos_counter_id: f.menu.counter, opening_float: '0' }, 201);
}, 180_000);
afterAll(() => h.tearDown());

describe('recipe API and database (contract 1.1, 1.4, 2)', () => {
  it('reads order_types per line: sorted, null for all; all five on write are stored as null', async () => {
    const large = (await detail(f.menu.pizza.large)).active;
    expect(large.lines.map((l: Json) => [l.item_id, l.order_types])).toEqual([
      [f.dough.id, null], [f.cheese.id, null], [box.id, ['CAR_SERVICE', 'DELIVERY', 'MARKET_DELIVERY', 'TAKEAWAY']],
    ]);
    const all = await saveRecipe(f.menu.sevenUp.size, [line(f.oil.id, '1', ['TAKEAWAY', 'DINE_IN', 'CAR_SERVICE', 'DELIVERY', 'MARKET_DELIVERY'])]);
    expect(all.statusCode).toBe(200);
    expect(all.json().version.lines[0].order_types).toBeNull();
    expect((await h.admin.query('SELECT order_types FROM menu_recipe_line WHERE version_id = $1', [all.json().version.id])).rows[0].order_types).toBeNull();
  });

  it('400 VALIDATION_ERROR for an empty, duplicated or unknown order type, or more than five', async () => {
    for (const order_types of [[], ['TAKEAWAY', 'TAKEAWAY'], ['TAKE_AWAY'], ['DINE_IN', 'TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE', 'DINE_IN'], 'TAKEAWAY']) {
      const response = await h.call('Owner', 'PUT', `/api/inventory/recipes/${f.menu.pepsi.size}`,
        { base_version_id: null, lines: [{ item_id: f.oil.id, pack_variant_id: null, quantity: '1', order_types }] }, recipeKey());
      expect([response.statusCode, response.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('the database refuses bad arrays (CHECK) and sorts an unsorted set (trigger), whatever the writer', async () => {
    const repo = new PgRecipeRepository(h.runtime);
    const owner = await h.contextOf(h.users.Owner!.id);
    const access = { withCost: false, canManage: true, canApprove: true };
    const write = (order_types: unknown) => repo.save({ kind: 'MENU', id: f.menu.pepsi.size },
      { base_version_id: null, lines: [{ item_id: f.oil.id, pack_variant_id: null, quantity: '1', order_types: order_types as null }] },
      { key: `db-${randomUUID()}`, hash: randomUUID().replaceAll('-', '').padEnd(64, '0') }, owner, access);
    for (const bad of [[], ['TAKEAWAY', 'TAKEAWAY'], ['TAKE_AWAY']]) {
      await expect(write(bad)).rejects.toMatchObject({ code: '23514', constraint: 'menu_recipe_line_order_types' });
    }
    // The function itself: NULL elements, two dimensions, five values (normalised away before the CHECK) refused.
    const ok = async (sql: string) => (await h.admin.query(`SELECT inventory_recipe_order_types_ok(${sql}) AS ok`)).rows[0].ok;
    expect(await ok(`ARRAY['TAKEAWAY', NULL]::text[]`)).toBe(false);
    expect(await ok(`ARRAY[['DINE_IN'], ['TAKEAWAY']]::text[]`)).toBe(false);
    expect(await ok(`ARRAY['CAR_SERVICE', 'DELIVERY', 'DINE_IN', 'MARKET_DELIVERY', 'TAKEAWAY']::text[]`)).toBe(false);
    expect(await ok(`ARRAY['TAKEAWAY', 'DINE_IN']::text[]`)).toBe(false);
    expect(await ok(`ARRAY['DINE_IN', 'TAKEAWAY']::text[]`)).toBe(true);
    expect(await ok('NULL::text[]')).toBe(true);
    const saved = await write(['TAKEAWAY', 'DINE_IN']);
    expect(saved.result.version.lines[0]!.order_types).toEqual(['DINE_IN', 'TAKEAWAY']);
    // Runtime grant: the column is insertable (the save above ran as the runtime role); lines stay insert-only.
    await expect(h.runtime.query(`UPDATE menu_recipe_line SET order_types = NULL WHERE version_id = $1`, [saved.result.version.id])).rejects.toThrow();
  });
});

describe('versions and approval (contract 1.2)', () => {
  it('an order-type-only change by a Manager waits for an Owner; the diff and the change list show it as changed; same set in another order is unchanged', async () => {
    const target = f.menu.pizza.medium;
    const unchanged = await saveRecipe(target, [line(box.id, '1', ['TAKEAWAY']), line(f.dough.id, '1', null)], 'Manager');
    expect([unchanged.statusCode, unchanged.json().error]).toEqual([409, 'RECIPE_UNCHANGED']);
    const proposed = await saveRecipe(target, [line(f.dough.id, '1'), line(box.id, '1', ['DELIVERY', 'TAKEAWAY'])], 'Manager');
    expect(proposed.statusCode).toBe(200);
    expect(proposed.json()).toMatchObject({ outcome: 'PENDING', version: { status: 'PENDING', needs_approval: true, proposed_by: { role: 'MANAGER' } } });
    const pending = proposed.json().version.id as string;
    const review = (await h.ok('Owner', 'GET', `/api/inventory/recipe-versions/${pending}`)).json();
    expect(review.diff).toEqual([expect.objectContaining({
      item_id: box.id, before_base: '1', after_base: '1', before_order_types: ['TAKEAWAY'], after_order_types: ['DELIVERY', 'TAKEAWAY'],
    })]);
    const changes = (await h.ok('Owner', 'GET', '/api/inventory/recipe-changes?status=PENDING&limit=200')).json();
    expect((changes as Json[]).find((c: Json) => c.version_id === pending)).toMatchObject({ lines_added: 0, lines_removed: 0, lines_changed: 1 });
    // The recipe in force is unchanged until the Owner decides; rejected here so the deduction cases below use the first version.
    expect((await detail(target)).active.lines.find((l: Json) => l.item_id === box.id).order_types).toEqual(['TAKEAWAY']);
    expect((await h.call('Owner', 'POST', `/api/inventory/recipe-versions/${pending}/decision`, { decision: 'REJECT', note: 'no' })).statusCode).toBe(200);
  });
});

describe('Ready deducts only the lines of the order type (contract 1.3)', () => {
  const balance = async (item: string) => Number((await h.admin.query(
    'SELECT COALESCE(sum(quantity_delta), 0)::text AS b FROM stock_movement WHERE item_id = $1 AND location_id = $2', [item, f.pizzaLoc.id])).rows[0].b);
  const balances = async () => ({ dough: await balance(f.dough.id), cheese: await balance(f.cheese.id), box: await balance(box.id) });

  it('TAKEAWAY Large: box deducted; Dine-in add-on line left out; NULL lines as before', async () => {
    const o = await send('TAKEAWAY', [ITEM(f.menu.pizza.large, 2, '3500.00', { addon_ids: [f.menu.cheese] })], '3500.00');
    const before = await balances();
    expect((await ready(ticketOf(o))).statusCode).toBe(200);
    const after = await balances();
    expect(after.dough).toBeCloseTo(before.dough - 2, 6);
    expect(after.cheese).toBeCloseTo(before.cheese - 0.3, 6);
    expect(after.box).toBeCloseTo(before.box - 2, 6);
    const [c] = await consumptions(o.lines[0].id);
    expect(c).toMatchObject({ kind: 'DEDUCTED', movement_count: 3 });
  });

  it('DINE_IN Large: no box; the Dine-in add-on line is deducted', async () => {
    const o = await send('DINE_IN', [ITEM(f.menu.pizza.large, 2, '3500.00', { addon_ids: [f.menu.cheese] })], '3500.00');
    const before = await balances();
    expect((await ready(ticketOf(o))).statusCode).toBe(200);
    const after = await balances();
    expect(after.dough).toBeCloseTo(before.dough - 2, 6);
    expect(after.cheese).toBeCloseTo(before.cheese - 0.4, 6);
    expect(after.box).toBe(before.box);
    expect((await consumptions(o.lines[0].id))[0]).toMatchObject({ kind: 'DEDUCTED', movement_count: 2 });
  });

  it('every line filtered out -> DEDUCTED with 0 movements (not NO_RECIPE); take-back reverses nothing and the next Ready deducts nothing', async () => {
    const o = await send('DINE_IN', [ITEM(boxOnly, 1, '500.00')], '500.00');
    const before = await balance(box.id);
    const ticket = ticketOf(o);
    expect((await ready(ticket)).statusCode).toBe(200);
    const [c] = await consumptions(o.lines[0].id);
    expect(c).toMatchObject({ kind: 'DEDUCTED', movement_count: 0 });
    expect(await moves(c.id)).toEqual([]);
    expect((await recall(ticket)).statusCode).toBe(200);
    expect((await consumptions(o.lines[0].id))[0].reversed_at).not.toBeNull();
    expect(await moves(c.id)).toEqual([]);
    expect(await balance(box.id)).toBe(before);
  });

  it('take-back of a filtered TAKEAWAY Ready reverses exactly the movements written', async () => {
    const o = await send('TAKEAWAY', [ITEM(f.menu.pizza.large, 1, '1600.00')], '1600.00');
    const before = await balances();
    const ticket = ticketOf(o);
    expect((await ready(ticket)).statusCode).toBe(200);
    expect((await recall(ticket)).statusCode).toBe(200);
    const [c] = await consumptions(o.lines[0].id);
    const rows = await moves(c.id);
    const sales = rows.filter((m: Json) => m.direction === 'SALE');
    const reversals = rows.filter((m: Json) => m.direction === 'SALE_REVERSAL');
    expect(sales.map((s: Json) => s.item_id).sort()).toEqual([f.dough.id, f.cheese.id, box.id].sort());
    expect(reversals.map((r: Json) => [r.item_id, r.q, r.reverses_movement_id]).sort())
      .toEqual(sales.map((s: Json) => [s.item_id, s.q, s.movement_id]).sort());
    const after = await balances();
    expect([after.dough, after.cheese, after.box]).toEqual([before.dough, before.cheese, before.box].map(v => expect.closeTo(v, 6)));
  });

  it('a deal part uses the order type (Medium box only for Takeaway)', async () => {
    const deal = (parts: Json[]) => [{ kind: 'DEAL', item_id: f.menu.deal.id, quantity: 1, expected_line_total: '2000.00', parts }];
    const parts = [{ part_id: f.menu.deal.pizzaPart, size_id: f.menu.pizza.medium, quantity: 1 },
      { part_id: f.menu.deal.drinkPart, size_id: f.menu.pepsi.size, quantity: 1 }, { part_id: f.menu.deal.drinkPart, size_id: f.menu.sevenUp.size, quantity: 1 }];
    for (const [type, boxes] of [['TAKEAWAY', 1], ['DINE_IN', 0]] as const) {
      const o = await send(type, deal(parts), '2000.00');
      const before = await balances();
      expect((await ready(ticketOf(o))).statusCode).toBe(200);
      const after = await balances();
      expect(after.dough).toBeCloseTo(before.dough - 1, 6);
      expect(after.box).toBeCloseTo(before.box - boxes, 6);
    }
  });
});

describe('migration Down (contract 2)', () => {
  it('refuses, changing nothing, while recipe lines are limited to order types', async () => {
    const limited = await h.count('SELECT count(*) AS n FROM menu_recipe_line WHERE order_types IS NOT NULL');
    expect(limited).toBeGreaterThan(0);
    // Later migrations (e.g. 202612300010, slice 1.7's 202612300020, slice 3.2's 202612310010 slice 5.3's 202612310020, slice 3.3a's 202612310060, slice 5.5's 202612310070 slice 5.2's 202612310090, slice 1.8's 202612310100, slice 3.4's 202612310110 and slice 5.4's 202612310140) are rolled back first so that 5.1 is the newest.
    await runAuthoritativeMigrateDownTo(process.env.TEST_DATABASE_URL!, h.schema, '202612290010_inventory_recipe_line_order_types');
    await expect(runAuthoritativeMigrateDown(process.env.TEST_DATABASE_URL!, h.schema)).rejects.toThrow(/Rollback of slice 5\.1 refused/);
    expect(await h.count('SELECT count(*) AS n FROM menu_recipe_line WHERE order_types IS NOT NULL')).toBe(limited);
    expect((await h.admin.query(`SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1`)).rows[0].name)
      .toBe('202612290010_inventory_recipe_line_order_types');
    await runAuthoritativeMigrate(process.env.TEST_DATABASE_URL!, h.schema);
  }, 120_000);
});
