import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../lib/api-client';
import {
  cancelValuePaisa,
  countedOrderDiscountPaisa,
  discountAmount,
  previewCancel,
  previewDiscount,
  proposeRefundSplit,
  returnedItemsRefund,
} from '../approvals/discount-math';
import { describePosError, unpaidPrintText } from '../messages';
import { computeBill, fromPaisa, refundTax } from '../money';
import { discountOf, PIZZA_LINE, pos5Order } from './pos5-fixtures';

const GST = (mode: 'EXCLUSIVE' | 'INCLUSIVE') => ({ tax: { mode, rate: '16.00', label: 'GST' } });

describe('POS-5 money (pos-5-contract 5.1 vectors)', () => {
  it('takes cancellations and the discount off before tax', () => {
    expect(computeBill('3400.00', null, '0.00', '2550.00', '85.00').total).toBe('765.00');
    const excl = computeBill('1350.00', GST('EXCLUSIVE'), '0.00', '0.00', '225.00');
    expect(excl.tax?.amount).toBe('180.00');
    expect(excl.total).toBe('1305.00');
    expect(computeBill('850.00', null, '150.00', '0.00', '50.00').total).toBe('950.00');
    const incl = computeBill('1350.00', GST('INCLUSIVE'), '0.00', '0.00', '225.00');
    expect(incl.tax?.amount).toBe('155.17');
    expect(incl.total).toBe('1125.00');
    const delivery = computeBill('850.00', GST('EXCLUSIVE'), '150.00', '0.00', '50.00');
    expect(delivery.tax?.amount).toBe('152.00');
    expect(delivery.total).toBe('1102.00');
    expect(delivery.discount_total).toBe('50.00');
  });

  it('keeps the POS-3 / POS-4 vectors with nothing cancelled or discounted', () => {
    expect(computeBill('850.00', GST('EXCLUSIVE')).total).toBe('986.00');
    expect(computeBill('850.00', null, '150.00').total).toBe('1000.00');
  });
});

describe('discount math (5.2)', () => {
  it('rounds a percent half up to the paisa and caps an amount at the base', () => {
    expect(discountAmount('2550.00', 'PERCENT', '10.00')).toBe('255.00');
    expect(discountAmount('999.99', 'PERCENT', '7.50')).toBe('75.00');
    expect(discountAmount('1000.00', 'PERCENT', '100.00')).toBe('1000.00');
    expect(discountAmount('500.00', 'AMOUNT', '800.00')).toBe('500.00');
  });

  it('counts an order discount at most its percent of the smaller base', () => {
    const discount = discountOf({ kind: 'PERCENT', value: '10.00', amount: '255.00' });
    expect(fromPaisa(countedOrderDiscountPaisa(discount, 255000n))).toBe('255.00');
    expect(fromPaisa(countedOrderDiscountPaisa(discount, 85000n))).toBe('85.00');
    expect(fromPaisa(countedOrderDiscountPaisa(discount, 300000n))).toBe('255.00');
  });

  it('previews "Discount Rs 255 · New total" on the order and on one line', () => {
    const order = pos5Order();
    const whole = previewDiscount(order, null, 'PERCENT', 1000n);
    expect(whole).toMatchObject({ base: '2550.00', amount: '255.00', newTotal: '2295.00', problem: null });
    const line = previewDiscount(order, 'l1', 'AMOUNT', 10000n);
    expect(line).toMatchObject({ base: '1700.00', amount: '100.00', newTotal: '2450.00', problem: null });
    expect(previewDiscount(order, 'l1', 'AMOUNT', 200000n).problem).toMatch(/Not more than/);
    const existing = pos5Order({ discounts: [discountOf({ line_id: null })] });
    expect(previewDiscount(existing, null, 'PERCENT', 500n).problem).toMatch(/already has a discount/);
  });

  it('previews a cancellation (value, discounted line whole, order discount shrinks)', () => {
    const order = pos5Order();
    expect(fromPaisa(cancelValuePaisa(order, [{ line_id: 'l1', quantity: 1 }]))).toBe('850.00');
    expect(previewCancel(order, [{ line_id: 'l1', quantity: 1 }])).toEqual({ amount: '850.00', newTotal: '1700.00' });
    const discounted = pos5Order({ discounts: [discountOf({ kind: 'PERCENT', value: '10.00', base_amount: '2550.00', amount: '255.00', counted_amount: '255.00' })] });
    // 2 550 − 850 = 1 700 base; 10 % = 170 (the fixed 255 only goes down).
    expect(previewCancel(discounted, [{ line_id: 'l1', quantity: 1 }])).toEqual({ amount: '850.00', newTotal: '1530.00' });
  });
});

describe('refund math (5.4)', () => {
  it('carries the tax share; the completing refund takes the rest', () => {
    expect(refundTax('500.00', '1305.00', '180.00', '0.00', '0.00')).toBe('68.97');
    expect(refundTax('805.00', '1305.00', '180.00', '500.00', '68.97')).toBe('111.03');
    expect(refundTax('500.00', '850.00', '0.00', '0.00', '0.00')).toBe('0.00');
  });

  it('proposes credit first, then card / online, then cash', () => {
    const split = proposeRefundSplit(
      [
        { payment_id: 'cash', method_kind: 'CASH', left: 50000n },
        { payment_id: 'card', method_kind: 'CARD', left: 20000n },
        { payment_id: 'credit', method_kind: 'CREDIT', left: 30000n },
      ],
      60000n,
    );
    expect(Object.fromEntries(split)).toEqual({ credit: 30000n, card: 20000n, cash: 10000n });
  });

  it('defaults a returned item to its value less its discount share, plus exclusive tax, at most the refundable', () => {
    const paid = pos5Order({ figures: { ...pos5Order().figures, refundable: '2550.00', bill_total: '2550.00' } });
    expect(returnedItemsRefund(paid, [{ line_id: 'l1', quantity: 1 }])).toBe('850.00');
    expect(returnedItemsRefund(paid, [])).toBe('0.00');
  });

  it('proposes the right discount share for a second refund, after a discounted line came back (fix-day-report-refund-discount contract 4, 7.7)', () => {
    // 2 pizzas 2 400 (240 off) + mango 300; 10 % of the order counts 246: bill discount 486, + 16 % = 2 568.24.
    const pizzas = { ...PIZZA_LINE, unit_price: '1200.00', line_total: '2400.00' };
    const mango = { ...PIZZA_LINE, id: 'm1', line_no: 2, item_name: 'Mango', quantity: 1, left_quantity: 1, unit_price: '300.00', line_total: '300.00' };
    const figures = { items_total: '2700.00', cancelled_total: '0.00', discount_total: '486.00', delivery_charge: '0.00',
      tax: { mode: 'EXCLUSIVE' as const, rate: '16.00', label: 'GST', amount: '354.24' }, bill_total: '2568.24', refunded_total: '0.00', refundable: '2568.24' };
    const discounts = [
      discountOf({ id: 'd-order', base_amount: '2700.00', amount: '270.00', counted_amount: '246.00' }),
      discountOf({ id: 'd-line', line_id: 'l1', line_label: '2 × Pizza Large', kind: 'AMOUNT', value: '240.00', base_amount: '2400.00', amount: '240.00', counted_amount: '240.00' }),
    ];
    const paid = pos5Order({ items_total: '2700.00', lines: [pizzas, mango], figures, discounts });
    // The first refund, the pizzas whole: 2 400 − 240 − 10 % = 1 944, + 16 %.
    expect(returnedItemsRefund(paid, [{ line_id: 'l1', quantity: 2 }])).toBe('2255.04');
    expect(returnedItemsRefund(paid, [{ line_id: 'm1', quantity: 1 }])).toBe('313.20');
    // The pizzas came back and the cashier gave less (2 000): their discount still counts 240, as on the bill.
    const after = pos5Order({ items_total: '2700.00', lines: [{ ...pizzas, cancelled_quantity: 2, left_quantity: 0 }, mango], discounts,
      figures: { ...figures, refunded_total: '2000.00', refundable: '568.24' } });
    // The mango: 300 − its share 30.00 (246 of the base 2 460, not 27.33 of 2 700) = 270, + 16 %.
    expect(returnedItemsRefund(after, [{ line_id: 'm1', quantity: 1 }])).toBe('313.20');
  });
});

describe('POS-5 messages (6.12)', () => {
  const error = (code: string, details: Record<string, unknown> = {}, status = 409) => new ApiError(status, code, `${code} message`, undefined, { error: code, ...details });

  it('says what happened and what to do, with the code for support', () => {
    expect(describePosError(error('REFUND_TOO_OLD', { bill_date: '2026-11-01', last_refund_date: '2026-11-08' }))).toBe(
      'Bills older than 7 days are not refunded (bill of 1 Nov; the last refund day was 8 Nov). (409 · REFUND_TOO_OLD)',
    );
    expect(describePosError(error('REFUND_EXCEEDS_DRAWER', { expected_cash: '5465.00' }))).toMatch(/not that much cash in the drawer \(Rs 5,465\)/);
    expect(describePosError(error('APPROVAL_PENDING', { approval_request: { request_number: 12 } }))).toMatch(/already waiting .*\(AR-12\)/);
    expect(describePosError(error('OWN_APPROVAL_REQUEST', {}, 403))).toMatch(/You asked for this yourself/);
    expect(describePosError(error('APPROVAL_STALE'))).toMatch(/order changed since it was asked/);
    expect(describePosError(error('READY_TAKEBACK_SPARE_EXISTS', { line_ids: ['l1'] }))).toMatch(/cannot be taken back/);
    expect(describePosError(error('ALREADY_DECIDED', { approval_request: { status: 'APPROVED', decided_by_name: 'Bilal', decided_at: '2026-12-13T09:05:00.000Z' } }))).toBe(
      'This request was already approved by Bilal · 14:05. (409 · ALREADY_DECIDED)',
    );
    // POS-3's credit request text is kept when no approval request comes with it.
    expect(describePosError(error('ALREADY_DECIDED'))).toMatch(/credit request was already decided/);
    expect(describePosError(error('UNPAID_BILL_PRINTED', { printed_at: '2026-12-13T16:05:00.000Z', total: '2550.00' }))).toMatch(
      /^Unpaid bill printed 21:05 for Rs 2,550 — the customer may have this bill/,
    );
  });

  it('formats the unpaid-bill print', () => {
    expect(unpaidPrintText({ printed_at: '2026-12-13T16:05:00.000Z', total: '1050.00' })).toBe('Unpaid bill printed 21:05 for Rs 1,050');
    expect(unpaidPrintText(null)).toBeNull();
  });
});
