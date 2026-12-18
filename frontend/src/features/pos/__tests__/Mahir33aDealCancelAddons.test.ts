import { describe, expect, it } from 'vitest';
import { cancelValuePaisa, dealValuePaisa, lineValueLeftPaisa, previewCancel, previewDiscount } from '../approvals/discount-math';
import { fromPaisa } from '../money';
import { DEAL_DRINK, DEAL_LINE, DEAL_PIZZA, FIGURES, PIZZA_LINE, pos5Order } from './pos5-fixtures';

/**
 * Mahir parity slice 3.3a (docs/engineering/mahir-3.3a-deal-cancel-addons-contract.md; owner decision PKQ-115): the
 * browser's preview of a deal's value — the cancel amount sent as expected_amount and the base of a discount on the
 * deal — includes its parts' choice extras and add-ons, the same rule as the backend's dealValue().
 */
// Deal 850; its pizza with extra cheese (150); its drink a 7up at +50. Items: pizza 1700 + deal 850 + 150 + 50 = 2750.
const order = pos5Order({
  items_total: '2750.00', figures: { ...FIGURES, items_total: '2750.00', bill_total: '2750.00' },
  lines: [PIZZA_LINE, DEAL_LINE, { ...DEAL_PIZZA, addons_unit_total: '150.00', line_total: '150.00' },
    { ...DEAL_DRINK, unit_price: '50.00', line_total: '50.00' }],
});
const deal = order.lines[1]!;

describe('a deal\'s value includes its parts\' add-ons (PKQ-115)', () => {
  it('dealValuePaisa = 850 + cheese 150 + 7up 50 = 1050; nothing cancelled before', () => {
    expect(fromPaisa(dealValuePaisa(order.lines, deal))).toBe('1050.00');
    expect(fromPaisa(lineValueLeftPaisa(deal, order.lines))).toBe('1050.00');
    expect(lineValueLeftPaisa({ ...deal, left_quantity: 0 }, order.lines)).toBe(0n);
  });

  it('a cancel of the deal sends 1050 and leaves the pizza (1700)', () => {
    expect(fromPaisa(cancelValuePaisa(order, [{ line_id: 'l2', quantity: 1 }]))).toBe('1050.00');
    expect(previewCancel(order, [{ line_id: 'l2', quantity: 1 }])).toEqual({ amount: '1050.00', newTotal: '1700.00' });
  });

  it('a discount on the deal has the base 1050', () => {
    const preview = previewDiscount(order, 'l2', 'PERCENT', 10_000n);
    expect(preview).toMatchObject({ base: '1050.00', amount: '1050.00', newTotal: '1700.00', problem: null });
  });
});
