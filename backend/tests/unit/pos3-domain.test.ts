import { describe, expect, it } from 'vitest';
import { APPROVER_CODES, holdsApproverCode } from '../../src/identity/domain/approver.js';
import { approvalPhoneEligible, approvalPhoneUserEligible } from '../../src/identity/domain/session-class.js';
import { billTax, computeBill, money, splitBalance } from '../../src/pos/domain/bill-math.js';
import { parsePayAndSend, paymentSchema } from '../../src/pos/domain/pay-schemas.js';

/** POS-3 domain rules without a database (docs/engineering/pos-3-contract.md 4.1, 5.1, 5.4, 6.1). */
describe('approver codes (4.1, review MINOR-4)', () => {
  it('holdsApproverCode: each code alone, both, none; a Set or a list', () => {
    // POS-5 (pos-5-contract.md 4.1): + the three approve codes (approval-phone eligibility only).
    expect(APPROVER_CODES).toEqual(['requisition.approve', 'pos.credit.approve', 'pos.discount.approve', 'pos.cancel.approve', 'pos.refund.approve']);
    expect(holdsApproverCode(['requisition.approve'])).toBe(true);
    expect(holdsApproverCode(new Set(['pos.credit.approve', 'menu.view']))).toBe(true);
    expect(holdsApproverCode(['requisition.approve', 'pos.credit.approve'])).toBe(true);
    expect(holdsApproverCode(['pos.payment.credit', 'requisition.view'])).toBe(false);
    expect(holdsApproverCode([])).toBe(false);
  });

  it('the approval phone: an Owner / Manager with either code (and a ticked device); never another role', () => {
    const user = { active: true, must_change_password: false, role: 'MANAGER' as const };
    const device = { subscriptionId: 's' } as never;
    expect(approvalPhoneEligible(user, ['pos.credit.approve'], device)).toBe(true);
    expect(approvalPhoneEligible(user, ['requisition.approve'], device)).toBe(true);
    expect(approvalPhoneEligible(user, ['customer.view'], device)).toBe(false);
    expect(approvalPhoneEligible(user, ['pos.credit.approve'], null)).toBe(false);
    expect(approvalPhoneUserEligible({ ...user, role: 'CASHIER' as const }, ['pos.credit.approve'])).toBe(false);
  });
});

describe('bill math (5.1, PKQ-37, PKQ-38)', () => {
  it('the vectors of 5.1', () => {
    const t = (base: string, mode: 'EXCLUSIVE' | 'INCLUSIVE', rate: string) => billTax(base, { mode, rate });
    expect([t('1700.00', 'EXCLUSIVE', '16.00'), computeBill('1700.00', { mode: 'EXCLUSIVE', rate: '16.00' }).total]).toEqual(['272.00', '1972.00']);
    expect([t('1700.00', 'INCLUSIVE', '16.00'), computeBill('1700.00', { mode: 'INCLUSIVE', rate: '16.00' }).total]).toEqual(['234.48', '1700.00']);
    expect([t('850.00', 'EXCLUSIVE', '16.00'), computeBill('850.00', { mode: 'EXCLUSIVE', rate: '16.00' }).total]).toEqual(['136.00', '986.00']);
    expect(t('0.05', 'EXCLUSIVE', '5.00')).toBe('0.00');
    expect(t('0.10', 'EXCLUSIVE', '5.00')).toBe('0.01');
    expect(t('999.99', 'INCLUSIVE', '17.50')).toBe('148.93');
    expect(t('1234.56', 'EXCLUSIVE', '0.01')).toBe('0.12');
    expect(t('100.00', 'INCLUSIVE', '99.99')).toBe('50.00');
    expect(computeBill('1700.00', null)).toEqual({ subtotal: '1700.00', delivery_charge: '0.00', discount_total: '0.00', tax_amount: '0.00', total: '1700.00',
      cancelled_total: '0.00' });
  });

  it('signed balance: outstanding and advance; money formatting', () => {
    expect(splitBalance('600.00')).toEqual({ outstanding: '600.00', advance: '0.00' });
    expect(splitBalance('-300.00')).toEqual({ outstanding: '0.00', advance: '300.00' });
    expect(splitBalance('0.00')).toEqual({ outstanding: '0.00', advance: '0.00' });
    expect([money(-5n), money(105n), money(0n)]).toEqual(['-0.05', '1.05', '0.00']);
  });
});

describe('payment requests (6.1, 6.4)', () => {
  it('money is a 2-decimal string > 0; parts 0 … 5; strict', () => {
    const ok = paymentSchema.parse({ expected_bill_total: '1700', parts: [{ method_id: '00000000-0000-4000-8000-000000000001', amount: '1700.5', tendered: '2000' }] });
    expect(ok).toMatchObject({ expected_bill_total: '1700.00', credit_over_limit: 'REFUSE', parts: [{ amount: '1700.50', tendered: '2000.00' }] });
    for (const bad of [{ amount: '0' }, { amount: '1.234' }, { amount: '-1' }, { amount: 5 }, { extra: 1, amount: '1' }]) {
      expect(paymentSchema.safeParse({ expected_bill_total: '1', parts: [{ method_id: '00000000-0000-4000-8000-000000000001', ...bad }] }).success).toBe(false);
    }
    expect(paymentSchema.safeParse({ expected_bill_total: '1', parts: Array.from({ length: 6 }, () => ({ method_id: '00000000-0000-4000-8000-000000000001', amount: '1' })) }).success).toBe(false);
    expect(paymentSchema.parse({ expected_bill_total: '1', parts: [], credit_note: ' ok️ fine ' }).credit_note).toBe('ok fine');
  });

  it('Pay & Send: the POS-2 order body plus payment; an unknown key fails', () => {
    const order = { pos_counter_id: '00000000-0000-4000-8000-000000000001', order_type: 'TAKEAWAY', menu_version: '1', expected_total: '100',
      lines: [{ kind: 'ITEM', size_id: '00000000-0000-4000-8000-000000000002', quantity: 1, expected_line_total: '100' }] };
    expect(parsePayAndSend({ ...order, payment: { expected_bill_total: '100', parts: [] } }).order.order_type).toBe('TAKEAWAY');
    expect(() => parsePayAndSend({ ...order })).toThrow();
    expect(() => parsePayAndSend({ ...order, payment: { expected_bill_total: '100', parts: [] }, surprise: true })).toThrow();
  });
});
