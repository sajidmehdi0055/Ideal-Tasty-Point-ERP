import { describe, expect, it } from 'vitest';
import {
  foodCostQuerySchema, foodCostRow, foodCostState, foodCostSummary, foodCostTargetsSchema, foodCostTenths, lineCost, tenths, tenthsText,
  type FoodCostLine, type FoodCostRates, type FoodCostSource,
} from '../../src/inventory/domain/food-cost.js';
import { batchLineRate, batchUnitCosts } from '../../src/inventory/domain/recipe.js';

/** Mahir 6.5 (docs/engineering/mahir-6.5-food-cost-contract.md 5): the pure rules F-7 to F-12 and the batch fallback of F-5. */
const D = '0d9b6a52-5f0e-4c1e-9a77-1c3f0a5b7e01';
const source = (extra: Partial<FoodCostSource> = {}): FoodCostSource => ({
  menu_item_size_id: 's', item_code: null, item_name: 'Pizza', size_name: 'Medium', only_size: true, category_name: 'Pizza', department_id: D, department_name: 'Pizza',
  price: '1000.00', price_before_tax: extra.price ?? '1000.00', target_pct: '30.0', version_id: 'v', ...extra,
});
const line = (item_id: string, quantity: string, is_batch = false): FoodCostLine => ({ item_id, item_name: item_id, base_uom: 'kg', is_batch, quantity });
const RATES: FoodCostRates = new Map([['one', { rate: '1.000000', source: 'AVERAGE' }], ['none', null]]);
const costing = (rupees: string, extra: Partial<FoodCostSource> = {}) => foodCostRow(source(extra), [line('one', rupees)], RATES, null, false);

describe('F-7 to F-9: exact rounding', () => {
  it('a line cost rounds half a paisa up; large figures stay exact', () => {
    expect(lineCost('0.1', '125.375')).toBe(1254n); // 12.5375
    expect(lineCost('1', '0.005')).toBe(1n);
    expect(lineCost('1', '0.004999')).toBe(0n);
    expect(lineCost('3', '0.335')).toBe(101n); // 1.005, which a float puts below the half
    expect(lineCost('999999999.999999', '999999.999999')).toBe(99999999999899900n);
  });

  it('% with one decimal, half up; null for a price of 0', () => {
    expect([foodCostTenths(30_000n, 100_000n), foodCostTenths(30_040n, 100_000n), foodCostTenths(30_050n, 100_000n)]).toEqual([300n, 300n, 301n]);
    expect(foodCostTenths(5n, 0n)).toBeNull();
    expect([tenths('30'), tenths('30.5'), tenths('30.0'), tenthsText(305n), tenthsText(0n)]).toEqual([300n, 305n, 300n, '30.5', '0.0']);
  });

  it('above the target goes by the % as shown: 30.0 and 30.04 are not above 30, 30.05 is', () => {
    expect([costing('300'), costing('300.4'), costing('300.5')].map(row => [row.food_cost_pct, row.state])).toEqual([['30.0', 'OK'], ['30.0', 'OK'], ['30.1', 'ABOVE']]);
  });
});

describe('F-8, F-10: states, margin', () => {
  it('first match', () => {
    expect(foodCostRow(source({ version_id: null }), [], RATES, RATES, true))
      .toMatchObject({ state: 'NO_RECIPE', recipe_cost: null, food_cost_pct: null, margin: null, last_cost: null, lines_without_rate: 0, ingredients: [] });
    expect(foodCostRow(source({ price: '0.00' }), [line('one', '5'), line('none', '1'), line('unknown', '1')], RATES, null, false))
      .toMatchObject({ state: 'NO_RATE', recipe_cost: null, margin: null, lines_without_rate: 2 });
    expect(costing('5', { price: '0.00' })).toMatchObject({ state: 'NO_PRICE', recipe_cost: '5.00', food_cost_pct: null, margin: '-5.00' });
    expect(costing('300', { target_pct: null })).toMatchObject({ state: 'NO_TARGET', food_cost_pct: '30.0' });
    expect(costing('1500')).toMatchObject({ state: 'ABOVE', food_cost_pct: '150.0', margin: '-500.00' });
    expect(foodCostRow(source(), [], RATES, RATES, false)).toMatchObject({ state: 'OK', recipe_cost: '0.00', food_cost_pct: '0.0', margin: '1000.00', last_cost: '0.00' });
    expect(foodCostState({ hasRecipe: true, cost: 1n, pct: 300n, target: 300n })).toBe('OK');
  });

  it('the newest purchase figures and ingredients are keys only when asked; the fallback is marked', () => {
    const last: FoodCostRates = new Map([['one', { rate: '2', source: 'PURCHASE' }], ['two', { rate: '3', source: 'DEFAULT' }], ['none', null]]);
    const rates: FoodCostRates = new Map([['one', { rate: '1', source: 'AVERAGE' }], ['two', { rate: '3', source: 'DEFAULT' }], ['none', null]]);
    const plain = foodCostRow(source(), [line('one', '1')], rates, null, true);
    expect('last_cost' in plain || 'last_rate' in plain.ingredients![0]! || 'last_is_fallback' in plain.ingredients![0]!).toBe(false);
    expect('ingredients' in foodCostRow(source(), [], rates, null, false)).toBe(false);
    const row = foodCostRow(source(), [line('one', '1'), line('two', '1')], rates, last, true);
    expect(row).toMatchObject({ recipe_cost: '4.00', last_cost: '5.00' });
    expect(row.ingredients!.map(i => [i.rate, i.rate_source, i.last_rate, i.last_line_cost, i.last_is_fallback]))
      .toEqual([['1.000000', 'AVERAGE', '2.000000', '2.00', false], ['3.000000', 'DEFAULT', '3.000000', '3.00', true]]);
  });
});

describe('F-11: cards', () => {
  it('the plain average of the shown figures, so it can be checked by hand; none = null', () => {
    const rows = [costing('100'), costing('100.4'), costing('300.5'), foodCostRow(source({ version_id: null }), [], RATES, null, false),
      foodCostRow(source(), [line('none', '1')], RATES, null, false)];
    // 10.0 + 10.0 + 30.1 = 50.1 ÷ 3 = 16.7
    expect(foodCostSummary(rows)).toEqual({ items: 5, average_pct: '16.7', averaged: 3, above: 1, no_recipe: 1, no_rate: 1 });
    expect(foodCostSummary([costing('100'), costing('101')]).average_pct).toBe('10.1'); // 10.05
    expect(foodCostSummary([])).toEqual({ items: 0, average_pct: null, averaged: 0, above: 0, no_recipe: 0, no_rate: 0 });
  });
});

describe('F-5: batchLineRate and batchUnitCosts', () => {
  it('without the fallback as before; with it only when the batch recipe gives no figure', async () => {
    expect(batchLineRate(true, 9, () => null)).toBeNull();
    expect(batchLineRate(true, 9, () => 4)).toEqual({ rate: 4, source: 'BATCH_RECIPE' });
    expect(batchLineRate(false, 9, () => 4, 7)).toEqual({ rate: 9, source: 'PURCHASE' });
    expect(batchLineRate(false, null, () => 4, 7)).toBeNull();
    expect(batchLineRate(true, null, () => 4, 7)).toEqual({ rate: 4, source: 'BATCH_RECIPE' });
    expect(batchLineRate(true, null, () => null, 7)).toEqual({ rate: 7, source: 'WIP_FALLBACK' });
    const load = (fallback: { wip_fallback?: number }) => async () => new Map([['top', { output_quantity: 2, extra_cost: 1,
      lines: [{ item_id: 'inner', quantity_stock_base: 1, is_wip: true, purchase_rate: null, ...fallback }] }]]);
    expect((await batchUnitCosts(['top'], load({}))).get('top')).toBeNull();
    expect((await batchUnitCosts(['top'], load({ wip_fallback: 5 }))).get('top')).toBe(3);
  });
});

describe('query and body', () => {
  it('defaults, strictness and the target rules', () => {
    expect(foodCostQuerySchema.parse({})).toEqual({ price_type: 'DINE_IN', show: 'ALL' });
    for (const bad of [{ price_type: 'CAR_SERVICE' }, { show: 'OK' }, { department_id: 'x' }, { extra: '1' }]) expect(foodCostQuerySchema.safeParse(bad).success).toBe(false);
    const change = (target_pct: unknown, expected_pct: unknown = null) => foodCostTargetsSchema.safeParse({ changes: [{ department_id: D, target_pct, expected_pct }] }).success;
    expect(['30', '30.5', '0.1', '100', '100.0', null].map(value => change(value))).toEqual([true, true, true, true, true, true]);
    expect(['0', '0.0', '100.1', '30.55', '-5', '', '1e1', ' 30', 30, undefined].map(value => change(value, '30'))).toEqual(Array(10).fill(false));
    const twice = { department_id: D, target_pct: '1', expected_pct: null };
    expect(foodCostTargetsSchema.safeParse({ changes: [twice, { ...twice, department_id: D.toUpperCase() }] }).success).toBe(false);
    expect(foodCostTargetsSchema.safeParse({ changes: [] }).success).toBe(false);
    expect(foodCostTargetsSchema.safeParse({ changes: [twice], more: 1 }).success).toBe(false);
  });
});
