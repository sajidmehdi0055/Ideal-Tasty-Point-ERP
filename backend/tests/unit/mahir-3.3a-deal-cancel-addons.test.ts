import { describe, expect, it } from 'vitest';
import { billTotalOf, cancelLineValue, dealValue, type BillState } from '../../src/pos/persistence/pos5-sql.js';

/**
 * Mahir parity slice 3.3a without a database (docs/engineering/mahir-3.3a-deal-cancel-addons-contract.md; owner
 * decision PKQ-115): a cancelled line's value (ITEM and DEAL_PART: (unit price + add-ons) × quantity; DEAL: its line
 * total) and a deal's value (its line total + its parts' values) — the two agree, and a cancelled deal leaves nothing of
 * itself on the bill.
 */
type Line = BillState['lines'][number];
const line = (id: string, kind: Line['kind'], parent: string | null, quantity: number, unitPrice: string, addons: string): Line => {
  const unit = (Number(unitPrice) + Number(addons)).toFixed(2);
  return {
    id, kind, parent_line_id: parent, quantity, cancelled: 0, unit, unit_price: unitPrice, line_total: (Number(unit) * quantity).toFixed(2), status: null,
    ready_seq: 0, ticket_id: null, department_id: null, menu_item_id: id, menu_item_size_id: id, line_no: 1,
  };
};
// Deal 2000; pizza part: extra 0 + cheese 150; 2 × 7up: extra 50; an item: 300 + add-ons 50.
const lines = [line('d', 'DEAL', null, 1, '2000.00', '0.00'), line('p1', 'DEAL_PART', 'd', 1, '0.00', '150.00'),
  line('p2', 'DEAL_PART', 'd', 2, '50.00', '0.00'), line('i', 'ITEM', null, 2, '300.00', '50.00')];
const state: BillState = { itemsTotal: '2950.00', cancelled: '0.00', delivery: '0.00', tax: null, discounts: [], lines };

describe('a deal\'s value includes its parts\' add-ons (PKQ-115)', () => {
  it('cancelLineValue: DEAL its line total; a deal part (extra + add-ons) × quantity; an item (price + add-ons) × the quantity', () => {
    expect(cancelLineValue(lines[0]!, 1)).toBe(200_000n);
    expect(cancelLineValue(lines[1]!, 1)).toBe(15_000n);
    expect(cancelLineValue(lines[2]!, 2)).toBe(10_000n);
    expect(cancelLineValue(lines[3]!, 1)).toBe(35_000n);
  });

  it('dealValue = deal 2000 + cheese 150 + 7up 2 × 50 = 2250 = the sum of its cancelled lines', () => {
    expect(dealValue(state, lines[0]!)).toBe(225_000n);
    const cancelled = lines.filter(l => l.id === 'd' || l.parent_line_id === 'd').reduce((sum, l) => sum + cancelLineValue(l, l.quantity), 0n);
    expect(cancelled).toBe(dealValue(state, lines[0]!));
  });

  it('the bill after cancelling the deal keeps only the item (700): no add-on of the deal is left on it', () => {
    const cancel = new Map(lines.filter(l => l.id === 'd' || l.parent_line_id === 'd').map(l => [l.id, l.quantity]));
    expect(billTotalOf(state, { cancel, cancelAmount: '2250.00' })).toBe('700.00');
  });
});
