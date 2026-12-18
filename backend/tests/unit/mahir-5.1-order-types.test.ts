import { describe, expect, it } from 'vitest';
import { validateConsumeBatch, type SaleConsumeInput } from '../../src/inventory/application/stock-from-sales.js';
import {
  diffCounts, diffLines, normaliseOrderTypes, RECIPE_ORDER_TYPES, recipeSaveSchema, sameLines, type RecipeLine,
} from '../../src/inventory/domain/recipe.js';
import { ORDER_TYPES } from '../../src/pos/domain/order-types.js';

/** Mahir parity slice 5.1 (docs/engineering/mahir-5.1-packing-order-type-contract.md 4, backend unit). */
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const body = (order_types?: unknown) => ({
  base_version_id: null, lines: [{ item_id: ID(1), pack_variant_id: null, quantity: '1', ...(order_types === undefined ? {} : { order_types }) }],
});
const parsed = (order_types?: unknown) => recipeSaveSchema.parse(body(order_types)).lines[0]!.order_types;

describe('Inventory order-type list', () => {
  it('equals POS ORDER_TYPES (same values, same order)', () => {
    expect([...RECIPE_ORDER_TYPES]).toEqual([...ORDER_TYPES]);
  });
});

describe('order_types on write (contract 1.4)', () => {
  it('absent or null = all (null); a set is sorted; all five are null', () => {
    expect(parsed()).toBeNull();
    expect(parsed(null)).toBeNull();
    expect(parsed(['TAKEAWAY', 'DINE_IN'])).toEqual(['DINE_IN', 'TAKEAWAY']);
    expect(parsed(['TAKEAWAY', 'DELIVERY', 'MARKET_DELIVERY', 'CAR_SERVICE'])).toEqual(['CAR_SERVICE', 'DELIVERY', 'MARKET_DELIVERY', 'TAKEAWAY']);
    expect(parsed(['CAR_SERVICE', 'TAKEAWAY', 'DINE_IN', 'MARKET_DELIVERY', 'DELIVERY'])).toBeNull();
    expect(normaliseOrderTypes(undefined)).toBeNull();
  });

  it('refuses empty, duplicate, unknown, lower-case, more than five, not an array', () => {
    for (const bad of [[], ['TAKEAWAY', 'TAKEAWAY'], ['TAKE_AWAY'], ['takeaway'], [...ORDER_TYPES, 'DINE_IN'], 'TAKEAWAY', [null], [1]]) {
      expect(recipeSaveSchema.safeParse(body(bad)).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('sameLines and diffLines with order types (contract 1.2)', () => {
  const plain = (types: string[] | null) => [{ item_id: ID(1), pack_variant_id: null, quantity: '1', order_types: types }];
  it('sameLines: equal sets are the same; another set or all vs some is a change', () => {
    expect(sameLines(plain(['DINE_IN', 'TAKEAWAY']), plain(['DINE_IN', 'TAKEAWAY']))).toBe(true);
    expect(sameLines(plain(null), plain(null))).toBe(true);
    expect(sameLines(plain(['TAKEAWAY']), plain(['DINE_IN', 'TAKEAWAY']))).toBe(false);
    expect(sameLines(plain(null), plain(['TAKEAWAY']))).toBe(false);
    expect(sameLines(plain(['TAKEAWAY']), plain(null))).toBe(false);
  });

  it('diffLines: an order-type-only change is a changed line with before / after order types', () => {
    const rl = (types: RecipeLine['order_types']): RecipeLine => ({
      line_no: 1, item_id: ID(1), item_code: 'ITM-1', item_name: 'Box', item_type: 'RAW_MATERIAL', base_uom: 'PCS', pack_variant_id: null,
      pack_label: null, quantity: '1', conversion_factor: '1', quantity_base: '1', order_types: types, waste_pct: null, quantity_stock_base: '1',
    });
    expect(diffLines([rl(['TAKEAWAY'])], [rl(['TAKEAWAY'])])).toEqual([]);
    const diff = diffLines([rl(['DELIVERY', 'TAKEAWAY'])], [rl(['TAKEAWAY'])]);
    expect(diff).toEqual([{
      item_id: ID(1), item_name: 'Box', base_uom: 'PCS', before_base: '1', after_base: '1', before_label: '1 PCS', after_label: '1 PCS',
      before_order_types: ['TAKEAWAY'], after_order_types: ['DELIVERY', 'TAKEAWAY'], before_waste_pct: null, after_waste_pct: null,
    }]);
    expect(diffCounts(diff)).toEqual({ lines_added: 0, lines_removed: 0, lines_changed: 1 });
    expect(diffLines([rl(null)], [rl(['TAKEAWAY'])])).toHaveLength(1);
    expect(diffLines([], [rl(['TAKEAWAY'])])[0]).toMatchObject({ before_order_types: ['TAKEAWAY'], after_order_types: null, after_base: null });
  });
});

describe('SaleConsumeInput.orderType (contract 1.3)', () => {
  const input = (orderType: unknown): SaleConsumeInput => ({
    branchId: 'branch-main', orderLineId: ID(1), readySeq: 1, locationId: ID(2), menuItemSizeId: ID(3), orderType: orderType as 'TAKEAWAY',
    addons: [], quantity: 1, actor: { userId: ID(4), sessionId: null }, cause: 'READY',
  });
  it('is required and one of the list', () => {
    for (const type of ORDER_TYPES) expect(validateConsumeBatch([input(type)])[0]!.orderType).toBe(type);
    expect(() => validateConsumeBatch([input(undefined)])).toThrow();
    expect(() => validateConsumeBatch([input('TAKE_AWAY')])).toThrow();
  });
});
