import { describe, expect, it } from 'vitest';
import {
  cartTotal,
  describeEntry,
  entryProblem,
  indexMenu,
  snapshotPrices,
  toCartLine,
  validateCustomer,
  withQuantity,
  type CartDealEntry,
  type CartItemEntry,
} from '../order/cart';
import { MENU_PRICE_CHANGED, MENU_WITHOUT_PEPSI, POS2_MENU } from './pos2-fixtures';

/* The cart model (contract 11.2, 6.5, 8.2): amounts in paisa, never floats; checks against the current menu. */

const index = indexMenu(POS2_MENU);

function item(overrides: Partial<CartItemEntry> = {}): CartItemEntry {
  const base = { key: 'x1', kind: 'ITEM' as const, itemId: 'a1', sizeId: 'b2', addonIds: ['f2'], instruction: ' No onion ', quantity: 2 };
  const entry = { ...base, ...overrides };
  return { ...entry, seen: snapshotPrices(entry, index) };
}

function deal(overrides: Partial<CartDealEntry> = {}): CartDealEntry {
  const base = {
    key: 'x2', kind: 'DEAL' as const, itemId: 'de1', quantity: 2,
    parts: [
      { partId: 'e1', sizeId: 'b1', quantity: 2, addonIds: ['f2'], instruction: '' },
      { partId: 'e2', sizeId: 'b3', quantity: 3, addonIds: [], instruction: '' },
      { partId: 'e2', sizeId: 'b4', quantity: 1, addonIds: [], instruction: 'No ice' },
    ],
  };
  const entry = { ...base, ...overrides };
  return { ...entry, seen: snapshotPrices(entry, index) };
}

describe('cart model', () => {
  it('ITEM: (size + add-ons) × quantity; the request line carries only what the screen showed', () => {
    const entry = item();
    expect(cartTotal([entry], index)).toBe('3600.00');
    expect(toCartLine(entry, index)).toEqual({
      kind: 'ITEM', size_id: 'b2', quantity: 2, addon_ids: ['f2'], instruction: 'No onion', expected_line_total: '3600.00',
    });
    // No add-ons, no instruction: the optional keys are left out.
    expect(toCartLine(item({ addonIds: [], instruction: '  ' }), index)).toEqual({ kind: 'ITEM', size_id: 'b2', quantity: 2, expected_line_total: '3300.00' });
  });

  it('DEAL: deal price × quantity + each part add-on × part quantity (R-17: a choice never changes the price)', () => {
    const entry = deal();
    // 1500 × 2 + 150 × 2 (extra cheese on both pizzas)
    expect(cartTotal([entry], index)).toBe('3300.00');
    expect(toCartLine(entry, index)).toEqual({
      kind: 'DEAL', item_id: 'de1', quantity: 2, expected_line_total: '3300.00',
      parts: [
        { part_id: 'e1', size_id: 'b1', quantity: 2, addon_ids: ['f2'] },
        { part_id: 'e2', size_id: 'b3', quantity: 3 },
        { part_id: 'e2', size_id: 'b4', quantity: 1, instruction: 'No ice' },
      ],
    });
    expect(entryProblem(entry, index)).toBeNull();
    // A split choice cannot follow the stepper; one choice per part can.
    expect(describeEntry(entry, index).scalable).toBe(false);
    const simple = deal({ quantity: 1, parts: [{ partId: 'e1', sizeId: 'b1', quantity: 1, addonIds: [], instruction: '' }, { partId: 'e2', sizeId: 'b3', quantity: 2, addonIds: [], instruction: '' }] });
    expect(describeEntry(simple, index).scalable).toBe(true);
    const three = withQuantity(simple, 3, index) as CartDealEntry;
    expect(three.parts.map(part => part.quantity)).toEqual([3, 6]);
    expect(entryProblem(three, index)).toBeNull();
  });

  it('a deal whose part sums do not match is DEAL_CHANGED; an option no longer offered is NOT_AVAILABLE', () => {
    expect(entryProblem(deal({ quantity: 1 }), index)).toBe('DEAL_CHANGED');
    expect(entryProblem(deal(), indexMenu(MENU_WITHOUT_PEPSI))).toBe('NOT_AVAILABLE');
    expect(entryProblem(item({ itemId: 'a2', sizeId: 'b3', addonIds: [] }), indexMenu(MENU_WITHOUT_PEPSI))).toBe('NOT_AVAILABLE');
    // An add-on the item does not offer.
    expect(entryProblem(item({ itemId: 'a2', sizeId: 'b3', addonIds: ['f2'] }), index)).toBe('NOT_AVAILABLE');
  });

  it('a price changed in the menu shows "Price changed: old → new" and the new total', () => {
    const entry = item({ sizeId: 'b1', addonIds: [], quantity: 1 });
    const changed = indexMenu(MENU_PRICE_CHANGED);
    expect(describeEntry(entry, index).priceNote).toBeNull();
    expect(describeEntry(entry, changed).priceNote).toBe('Price changed: 1,200 → 1,250');
    expect(cartTotal([entry], changed)).toBe('1250.00');
  });

  it('no floating point: 3 × 0.10 + 0.20 is exactly 0.50', () => {
    const cheap = indexMenu({
      ...POS2_MENU,
      categories: [{ id: 'c9', name: 'Cheap', name_ur: null, items: [{ id: 'z1', code: null, kind: 'ITEM', name: 'Mint', name_ur: null, department_id: 'd1', sizes: [{ id: 'zs', name: 'Regular', name_ur: null, price: '0.10' }], addon_group_ids: [], deal_parts: null }] }],
    });
    const entry: CartItemEntry = { key: 'm', kind: 'ITEM', itemId: 'z1', sizeId: 'zs', addonIds: [], instruction: '', quantity: 3, seen: {} };
    const other: CartItemEntry = { ...entry, key: 'n', quantity: 2 };
    expect(cartTotal([entry, other], cheap)).toBe('0.50');
  });

  it('order-type fields (3.1, 6.1)', () => {
    const empty = { tableId: '', name: '', phone: '', address: '' };
    expect(validateCustomer('TAKEAWAY', empty)).toEqual({});
    // Mahir 1.4 (D-1): the table is optional on Dine-in (was: 'Choose the table.').
    expect(validateCustomer('DINE_IN', empty)).toEqual({});
    // Mahir 1.2 (contract 6.6): a delivery needs a saved customer (its name and phone are the record's), the address and the area (POS-4 14.2).
    expect(Object.keys(validateCustomer('DELIVERY', empty)).sort()).toEqual(['address', 'areaId', 'customerId']);
    expect(validateCustomer('DELIVERY', empty).customerId).toBe('Customer chunein ya add karein.');
    expect(validateCustomer('DELIVERY', { tableId: '', name: 'Ali', phone: '03001234567', address: 'House 4', areaId: 'ar1' })).toEqual({ customerId: 'Customer chunein ya add karein.' });
    expect(validateCustomer('DELIVERY', { tableId: '', name: 'Ali', phone: '03001234567', address: 'House 4', areaId: 'ar1', customerId: 'cu1' })).toEqual({});
    expect(validateCustomer('TAKEAWAY', { ...empty, phone: '+92 300-1234567' })).toEqual({});
    expect(validateCustomer('TAKEAWAY', { ...empty, phone: 'abc' }).phone).toBeDefined();
    expect(validateCustomer('TAKEAWAY', { tableId: '', name: 'x'.repeat(61), phone: '', address: '' }).name).toBeDefined();
  });
});
