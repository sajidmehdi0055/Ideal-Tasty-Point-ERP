import { describe, expect, it } from 'vitest';
import { computeBill, formatRs, fromPaisa, parseAmount, taxLineText, taxPaisa, toSignedPaisa } from '../money';
import { addPart, checkPlan, initialPlan, paymentInput, quickTenders, singleMethodPlan, withoutCredit, type PartDraft } from '../pay/pay-plan';
import type { TaxSetting } from '../types';
import { ALI, CARD, CASH, CREDIT, JAZZ, METHODS } from './pos3-fixtures';

/* docs/engineering/pos-3-contract.md 5.1 (tax vectors, exact BigInt paisa), 5.2 and 13.4 (parts, split, change). */

const excl = (rate: string): TaxSetting => ({ mode: 'EXCLUSIVE', rate, label: 'GST' });
const incl = (rate: string): TaxSetting => ({ mode: 'INCLUSIVE', rate, label: 'GST' });

describe('the bill and its tax (5.1): the contract vectors', () => {
  it.each([
    ['1700.00', excl('16.00'), '272.00', '1972.00'],
    ['1700.00', incl('16.00'), '234.48', '1700.00'],
    ['850.00', excl('16.00'), '136.00', '986.00'],
    ['0.05', excl('5.00'), '0.00', '0.05'],
    ['0.10', excl('5.00'), '0.01', '0.11'],
    ['999.99', incl('17.50'), '148.93', '999.99'],
    ['1234.56', excl('0.01'), '0.12', '1234.68'],
    ['100.00', incl('99.99'), '50.00', '100.00'],
  ])('%s %s → tax %s, total %s', (subtotal, tax, amount, total) => {
    const bill = computeBill(subtotal, { tax });
    expect(bill.tax?.amount).toBe(amount);
    expect(bill.total).toBe(total);
    expect(fromPaisa(taxPaisa(BigInt(Math.round(Number(subtotal) * 100)), tax))).toBe(amount);
  });

  it('no tax: no tax line and the total is the subtotal; no rounding to whole rupees (PKQ-37)', () => {
    expect(computeBill('1440.00', { tax: null })).toEqual({ subtotal: '1440.00', tax: null, total: '1440.00' });
    expect(computeBill('120.00', { tax: excl('16.00') }).total).toBe('139.20');
  });

  it('tax line texts: exclusive above the total, inclusive "Includes"', () => {
    expect(taxLineText({ ...excl('16.00'), amount: '136.00' })).toEqual({ label: 'GST 16%', amount: '136' });
    expect(taxLineText({ ...incl('16.00'), amount: '234.48' })).toEqual({ label: 'Includes GST 16%', amount: '234.48' });
  });

  it('reads typed amounts and signed balances without floats', () => {
    expect(parseAmount('1,700')).toBe(170000n);
    expect(parseAmount(' 1700.5 ')).toBe(170050n);
    expect(parseAmount('17.005')).toBeNull();
    expect(parseAmount('-5')).toBeNull();
    expect(toSignedPaisa('-300.00')).toBe(-30000n);
    expect(formatRs('-300.00')).toBe('Rs -300');
    expect(formatRs('1700.50')).toBe('Rs 1,700.50');
  });
});

function typed(parts: PartDraft[], key: string, change: Partial<PartDraft>): PartDraft[] {
  return parts.map(part => (part.key === key ? { ...part, ...change } : part));
}

describe('the payment plan (5.2, 13.4)', () => {
  it('starts with one cash part = the total; Pay needs the amount given ≥ the part; the change is tendered − amount', () => {
    let parts = initialPlan('850.00', METHODS);
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ kind: 'CASH', auto: true });
    expect(checkPlan(parts, '850.00')).toMatchObject({ valid: false, remaining: 0n });
    parts = typed(parts, parts[0]!.key, { tendered: '800' });
    expect(checkPlan(parts, '850.00').valid).toBe(false);
    parts = typed(parts, parts[0]!.key, { tendered: '1000' });
    expect(checkPlan(parts, '850.00')).toMatchObject({ valid: true, change: 15000n, remaining: 0n });
    expect(paymentInput(parts, '850.00')).toEqual({ expected_bill_total: '850.00', parts: [{ method_id: 'm-cash', amount: '850.00', tendered: '1000.00' }] });
    // The typo guard: more than amount + 100 000.
    parts = typed(parts, parts[0]!.key, { tendered: '200000' });
    expect(checkPlan(parts, '850.00').valid).toBe(false);
  });

  it('quick buttons: Exact · next 100 · next 500 · next 1 000 · next 5 000, without duplicates', () => {
    expect(quickTenders(85000n).map(value => fromPaisa(value))).toEqual(['850.00', '900.00', '1000.00', '5000.00']);
    expect(quickTenders(170000n).map(value => fromPaisa(value))).toEqual(['1700.00', '1800.00', '2000.00', '5000.00']);
    expect(quickTenders(100000n).map(value => fromPaisa(value))).toEqual(['1000.00', '1100.00', '1500.00', '2000.00', '5000.00']);
  });

  it('split: a new part takes the uncovered amount, the cash part takes the rest; Σ parts = total exactly', () => {
    let parts = initialPlan('1700.00', METHODS);
    parts = addPart(parts, CARD, '1700.00');
    expect(parts.map(part => part.kind)).toEqual(['CASH', 'CARD']);
    expect(parts[1]!.amount).toBe('1700.00');
    parts = typed(parts, parts[1]!.key, { amount: '1000', reference: '4321' });
    let check = checkPlan(parts, '1700.00');
    expect(check.parts.map(part => part.amount)).toEqual([70000n, 100000n]);
    parts = typed(parts, parts[0]!.key, { tendered: '700' });
    check = checkPlan(parts, '1700.00');
    expect(check).toMatchObject({ valid: true, remaining: 0n });
    // The cashier types the cash amount himself: the parts no longer add up.
    parts = typed(parts, parts[0]!.key, { amount: '600', auto: false });
    check = checkPlan(parts, '1700.00');
    expect(check.valid).toBe(false);
    expect(check.remaining).toBe(10000n);
    expect(check.blocked).toBe('Remaining Rs 100: add it to a part.');
  });

  it('at most one cash and one credit part; the card reference is required when the method says so', () => {
    let parts = initialPlan('1700.00', METHODS);
    expect(addPart(parts, CASH, '1700.00')).toHaveLength(1);
    parts = addPart(parts, CREDIT, '1700.00');
    expect(addPart(parts, CREDIT, '1700.00')).toHaveLength(2);
    expect(checkPlan(parts, '1700.00').blocked).toBe('Choose the credit customer.');
    parts = singleMethodPlan(CARD, '1700.00');
    expect(checkPlan(parts, '1700.00').blocked).toBe('Card needs a reference.');
    parts = singleMethodPlan(JAZZ, '1700.00');
    expect(checkPlan(parts, '1700.00').valid).toBe(true);
  });

  it('credit over the available amount is flagged (approval needed) but does not block Pay; without credit the cash part takes the rest', () => {
    let parts = singleMethodPlan(CREDIT, '1700.00');
    parts = typed(parts, parts[0]!.key, { customer: ALI });
    const check = checkPlan(parts, '1700.00');
    expect(check.parts[0]!.overBy).toBe(130000n);
    expect(check.valid).toBe(true);
    expect(paymentInput(parts, '1700.00', { request: true, note: ' Regular ' })).toEqual({
      expected_bill_total: '1700.00',
      parts: [{ method_id: 'm-credit', amount: '1700.00', customer_id: 'cu1' }],
      credit_over_limit: 'REQUEST_APPROVAL',
      credit_note: 'Regular',
    });
    const cash = withoutCredit(parts, METHODS, '1700.00');
    expect(cash.map(part => [part.kind, part.auto])).toEqual([['CASH', true]]);
    expect(checkPlan(cash, '1700.00').parts[0]!.amount).toBe(170000n);
  });

  it('a total of 0 needs no part', () => {
    expect(initialPlan('0.00', METHODS)).toEqual([]);
    expect(checkPlan([], '0.00')).toMatchObject({ valid: true, remaining: 0n });
  });
});
