import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readMenuUnitCosts } from '../../src/inventory/application/menu-cost-read-contract.js';
import { RECIPE_ORDER_TYPES } from '../../src/inventory/domain/recipe.js';
import { menuCosts } from './helpers/menu-costs.js';
import { BRANCH, createHarness } from './helpers/pos2-harness.js';

/**
 * Mahir 8.7 (docs/engineering/mahir-8.7-menu-engineering-contract.md 3; AC-2, AC-4): Inventory's menu cost read contract on real
 * PostgreSQL as the runtime role, against the Food cost report and against figures by hand.
 */
const h = createHarness('mahir87c');
const { raw, units, stock, average, line, recipe, batch } = menuCosts(h);
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const NO_RECIPE = { state: 'NO_RECIPE' };
const known = (cost: string) => ({ state: 'KNOWN', cost });
const read = (ids: string[], branch = BRANCH) => readMenuUnitCosts(h.runtime, branch, ids, RECIPE_ORDER_TYPES);
/** One target's cost: Dine-in, Takeaway, Delivery, Market delivery, Car service. */
const of = async (id: string) => [...(await read([id])).get(id)!.values()];
let m: Awaited<ReturnType<typeof h.menuFixtures>>;
let mozz = ''; let dough = ''; let box = ''; let nothing = ''; let free = '';

beforeAll(async () => {
  await h.setUp();
  await h.addUser('Manager', 'MANAGER');
  m = await h.menuFixtures();
  await units();
  [mozz, dough, box] = [await stock('Mozzarella', '1111', { unit: 'kg' }), await stock('Dough', '42'), await stock('Box', '32')];
  [nothing, free] = [await stock('Secret spice'), await stock('Water', '7')];
  await average(mozz, '1500');
  await average(free, '0.000001'); // the database holds no average of 0; this one costs 0.00
  const wip = (name: string, price?: string) => stock(name, price, { type: 'WIP_SEMI_FINISHED', unit: 'kg' });
  const [sauce, topping, paste, outer] = [await wip('Sauce'), await wip('Topping', '999'), await wip('Paste'), await wip('Outer')];
  await batch(sauce, '2', [line(mozz, '0.5', { waste_pct: '10' })], { extra_cost: '10' }); // (0.55 x 1500 + 10) / 2 = 417.5
  await batch(topping, '4', [line(sauce, '1'), line(dough, '2')]); // (417.5 + 84) / 4 = 125.375
  await batch(paste, '1', [line(nothing, '1')]);
  await batch(outer, '2', [line(paste, '1'), line(dough, '1')]);
  // 42.00 + 180.00 + 12.54 (0.1 x 125.375); a box of 32 on Delivery only.
  await recipe(m.pizza.medium, [line(dough, '1'), line(mozz, '0.12'), line(topping, '0.1'), line(box, '1', { order_types: ['DELIVERY'] })]);
  await recipe(m.pizza.large, [line(dough, '2'), line(outer, '1')]);
  await recipe(m.pepsi.size, []);
  await recipe(m.sevenUp.size, [line(free, '3')]);
  await recipe(m.cheese, [line(mozz, '0.05')]);
}, 180_000);
afterAll(() => h.tearDown());

describe('readMenuUnitCosts', () => {
  it('by hand: average before default price, a batch in a batch, a box on Delivery only, an add-on', async () => {
    const plain = known('234.54');
    expect(await of(m.pizza.medium)).toEqual([plain, plain, known('266.54'), plain, plain]);
    expect(await of(m.cheese)).toEqual(Array(5).fill(known('75.00')));
  });

  it('told apart: no recipe, only a waiting one, uses no stock, an average that costs 0.00, no rate, no rate inside a batch, on one order type only', async () => {
    expect(await of(m.mango.size)).toEqual(Array(5).fill(NO_RECIPE));
    // Past the guards: a first recipe is in force at once when it is written through the API.
    expect(await recipe(m.mango.size, [line(dough, '1')], 'Manager')).toBe('ACTIVE');
    expect((await of(m.mango.size))[0]).toEqual(known('42.00'));
    await raw(`UPDATE menu_recipe_version v SET status = 'PENDING', needs_approval = true, effective_from = NULL, decided_by = NULL, decided_role = NULL, decided_at = NULL
      FROM menu_recipe r WHERE r.id = v.recipe_id AND r.target_id = $1`, [m.mango.size]);
    expect(await of(m.mango.size)).toEqual(Array(5).fill(NO_RECIPE));
    // A waiting change of a recipe in force does not count either.
    expect(await recipe(m.pizza.medium, [line(dough, '1')], 'Manager')).toBe('PENDING');
    expect((await of(m.pizza.medium))[0]).toEqual(known('234.54'));
    expect(await of(m.pepsi.size)).toEqual(Array(5).fill(known('0.00')));
    expect(await of(m.sevenUp.size)).toEqual(Array(5).fill(known('0.00')));
    // The nested batch has no rate: never the sum of the lines that have one.
    expect(await of(m.pizza.large)).toEqual(Array(5).fill({ state: 'NO_RATE', lines_without_rate: 1 }));
    await recipe(m.sevenUp.size, [line(free, '3'), line(nothing, '1', { order_types: ['DELIVERY', 'TAKEAWAY'] })]);
    const none = { state: 'NO_RATE', lines_without_rate: 1 };
    expect(await of(m.sevenUp.size)).toEqual([known('0.00'), none, none, known('0.00'), known('0.00')]);
    // Every line of another order type only: a known 0 for the rest.
    await recipe(m.sevenUp.size, [line(box, '1', { order_types: ['DELIVERY'] })]);
    expect(await of(m.sevenUp.size)).toEqual([known('0.00'), known('0.00'), known('32.00'), known('0.00'), known('0.00')]);
  });

  it('is the Food cost report\'s recipe cost, every size and each of its three order types; a changed rate shows at once', async () => {
    const compare = async () => {
      const answers = new Map<string, Json[]>();
      for (const type of ['DINE_IN', 'TAKEAWAY', 'DELIVERY'] as const) {
        const { rows } = (await h.ok('Owner', 'GET', `/api/inventory/reports/food-cost?price_type=${type}`)).json();
        const costs = await read(rows.map((row: Json) => row.menu_item_size_id));
        expect(rows.length).toBe(5);
        for (const row of rows as Json[]) {
          const cost = costs.get(row.menu_item_size_id)!.get(type)!;
          expect([row.item_name, type, cost.state, cost.state === 'KNOWN' ? cost.cost : null, cost.state === 'NO_RATE' ? cost.lines_without_rate : 0]).toEqual([row.item_name, type,
            row.state === 'NO_RECIPE' || row.state === 'NO_RATE' ? row.state : 'KNOWN', row.recipe_cost, row.lines_without_rate]);
        }
        answers.set(type, rows);
      }
      return answers;
    };
    const before = await compare();
    await average(mozz, '1633.333333');
    const after = await compare();
    const costOf = (answers: Map<string, Json[]>) => answers.get('DELIVERY')!.find(row => row.menu_item_size_id === m.pizza.medium)!.recipe_cost;
    expect([costOf(before), costOf(after)]).toEqual(['266.54', '283.45']); // 42 + 196.00 + 0.1 x 134.541667 = 13.45 + 32
    await average(mozz, '1500');
  });

  it('another branch and an unknown id are NO_RECIPE and tell nothing; no ids, no rows', async () => {
    const foreign = await read([m.pizza.medium, m.cheese], 'branch-two');
    expect([...foreign.values()].flatMap(types => [...types.values()])).toEqual(Array(10).fill(NO_RECIPE));
    expect(await of(randomUUID())).toEqual(Array(5).fill(NO_RECIPE));
    expect((await read([])).size).toBe(0);
    // A recipe line whose stock item stood in another branch would have no rate here.
    await raw(`UPDATE item_master SET branch_id = 'branch-two' WHERE id = $1`, [mozz]);
    try {
      expect((await of(m.cheese))[0]).toEqual({ state: 'NO_RATE', lines_without_rate: 1 });
    } finally { await raw('UPDATE item_master SET branch_id = $2 WHERE id = $1', [mozz, BRANCH]); }
  });
});
