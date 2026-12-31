import { describe, expect, it } from 'vitest';
import { computeBill, money } from '../../src/pos/domain/bill-math.js';
import { billForParts, billLabel, digitalTotal, paidByGroup, parseBillNo, taxLines, twoRates, unpaidTaxLines } from '../../src/pos/domain/bill-tax.js';
import { billSettingsSchema } from '../../src/pos/domain/pay-schemas.js';
import type { StoredBillSettings } from '../../src/pos/domain/pay-types.js';
import { paisa } from '../../src/pos/domain/schemas.js';
import { mergeBillSettings } from '../../src/pos/persistence/bill-settings-store.js';

/** Mahir 11.3 (docs/engineering/mahir-11.3-tax-bill-number-contract.md 3, 5): the pure parts of pass A. */
const TWO = { mode: 'EXCLUSIVE' as const, rate: '15.00', digital_rate: '8.00' };
const thousand = computeBill('1000.00', null);
const totals = (rates: Parameters<typeof billForParts>[1], CASH: string | null, DIGITAL: string | null) => {
  const x = billForParts(thousand, rates, { CASH, DIGITAL });
  return [x.paid, x.figures.total, x.figures.tax_amount];
};

describe('the bill for what the groups pay', () => {
  it('a right payment; else the right figures for the digital amount typed', () => {
    expect(totals(TWO, '575.00', '540.00')).toEqual([true, '1115.00', '115.00']);
    expect(totals(TWO, '610.00', '540.00')).toEqual([false, '1115.00', '115.00']);
    expect(totals(TWO, null, '1150.00')).toEqual([false, '1080.00', '80.00']);
    expect(totals(TWO, '1080.00', null)).toEqual([false, '1150.00', '150.00']);
    expect(totals(TWO, '1.00', '2000.00')).toEqual([false, '1080.00', '80.00']); // more than the bill
    expect(totals(TWO, '1.00', '1080.00')).toEqual([false, '1080.00', '80.00']); // the card covers it all
    expect(totals(TWO, null, null)).toEqual([false, '1150.00', '150.00']);
  });
  it('one rate and no tax: the groups do not matter', () => {
    for (const rates of [{ ...TWO, digital_rate: '15.00' }, { ...TWO, digital_rate: null }]) {
      expect(twoRates(rates)).toBe(false);
      expect(totals(rates, '610.00', '540.00')).toEqual([true, '1150.00', '150.00']);
      expect(totals(rates, null, '1080.00')).toEqual([false, '1150.00', '150.00']);
      expect(digitalTotal(thousand, rates)).toBeNull();
    }
    expect(totals(null, null, '999.00')).toEqual([false, '1000.00', '0.00']);
  });
  it('for any amounts there is an answer, and its lines add up to it', () => {
    const random = (n: number) => Math.floor(Math.random() * n);
    for (let i = 0; i < 20_000; i += 1) {
      const rates = { mode: random(2) ? 'EXCLUSIVE' as const : 'INCLUSIVE' as const, rate: money(BigInt(1 + random(9_999))), digital_rate: money(BigInt(1 + random(9_999))) };
      const untaxed = computeBill(money(BigInt(random(3) ? random(1_000_000) : random(50))), null);
      const typed = () => (random(4) ? money(BigInt(1 + random(random(2) ? 1_500_000 : 60))) : null);
      const { split, figures } = billForParts(untaxed, rates, { CASH: typed(), DIGITAL: typed() });
      const lines = taxLines(split);
      const sum = (of: 'base' | 'amount') => lines.reduce((n, x) => n + paisa(x[of]), 0n);
      expect([money(sum('amount')), money(sum('base') + sum('amount')), money(sum('base') + (rates.mode === 'INCLUSIVE' ? sum('amount') : 0n))]).toEqual([figures.tax_amount, figures.total, untaxed.total]);
    }
  });
  it('parts of one group are added; no part is not the same as nothing paid', () => {
    expect(paidByGroup([{ amount: '1.10', tax_group: 'DIGITAL' }, { amount: '2.20', tax_group: 'DIGITAL' }])).toEqual({ CASH: null, DIGITAL: '3.30' });
    expect(unpaidTaxLines({ rate: '15.00', amount: '150.00' }, '1150.00', true)).toEqual([{ tax_group: 'CASH', rate: '15.00', base: '1000.00', amount: '150.00' }]);
    expect(unpaidTaxLines(null, '1000.00', false)).toEqual([]);
  });
});

describe('the bill number', () => {
  it('printed and typed', () => {
    expect([billLabel('ITP', 15240), billLabel(null, 15240)]).toEqual(['ITP-15240', '15240']);
    for (const [typed, mark] of [['15240', null], ['#15240', null], [' 0015240 ', null], ['ITP-15240', 'ITP'], ['itp15240', 'ITP'], ['K2-15240', 'K2'], ['#itp-15240', 'ITP']] as const) {
      expect([typed, parseBillNo(typed)]).toEqual([typed, { mark, number: '15240' }]);
    }
    for (const bad of ['', 'ITP', 'ITP-', '2A-1', 'ABCDEFGHI-1', '1.5', 'ITP 1', '1-2', '1234567890123456']) expect([bad, parseBillNo(bad)]).toEqual([bad, null]);
  });
});

describe('PUT bill-settings', () => {
  const stored: StoredBillSettings = { tax: { ...TWO, label: 'GST' }, receipt_header: 'A', receipt_footer: null, bill_mark: 'ITP',
    tax_invoice: { on: true, authority: 'PRA', registered_name: 'Ideal', registration_no: '1' } };
  const merge = (body: Record<string, unknown>) => mergeBillSettings(stored, billSettingsSchema.parse({ tax: { mode: 'EXCLUSIVE', rate: '15', label: 'GST' }, receipt_header: 'A', receipt_footer: null, ...body }));
  it('a missing key keeps what is stored; null clears', () => {
    expect(merge({})).toEqual(stored);
    expect(merge({ bill_mark: null }).bill_mark).toBeNull();
    expect(merge({ bill_mark: ' ' }).bill_mark).toBeNull();
    expect(merge({ tax_invoice: { on: false, authority: '' } }).tax_invoice).toEqual({ on: false, authority: null, registered_name: 'Ideal', registration_no: '1' });
  });
  it('with one rate stored, a new cash rate stays the rate for all; the invoice needs the tax and its texts', () => {
    const one = { ...stored, tax: { ...TWO, digital_rate: '15.00', label: 'GST' } };
    expect(mergeBillSettings(one, billSettingsSchema.parse({ tax: { mode: 'EXCLUSIVE', rate: '17', label: 'GST' }, receipt_header: null, receipt_footer: null })).tax).toMatchObject({ rate: '17.00', digital_rate: '17.00' });
    expect(() => merge({ tax: null })).toThrow(/needs the tax/);
    expect(() => merge({ tax_invoice: { registration_no: null } })).toThrow(/Needed while/);
    expect(merge({ tax: null, tax_invoice: { on: false } }).tax).toBeNull();
  });
});
