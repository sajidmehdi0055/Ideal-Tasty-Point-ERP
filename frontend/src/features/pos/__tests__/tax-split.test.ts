import { describe, expect, it } from 'vitest';
import * as server from '../../../../../backend/src/pos/domain/tax-split';
import { fromPaisa, onTop, paisaOf, restOfBill, splitRefundTax, taxInside, type GroupMoney, type TaxRates } from '../money';
import { checkPlan, paymentInput, type PartDraft } from '../pay/pay-plan';
import { addPartTwoRates, billOfParts, typeAmount, wholeBill, withRest, type TwoRates } from '../pay/two-rates';
import type { PaymentMethod, TaxGroup } from '../types';

/* Mahir 11.3 (contract 3): the browser's copy of tax-split.ts against the server's own module, and the plans it leads to. */

/** Repeatable random numbers (mulberry32). */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}
const METHOD = (id: string, kind: PaymentMethod['kind'], tax_group: TaxGroup): PaymentMethod => ({ id, name: id, kind, reference_required: false, sort_order: 1, active: true, tax_group });
const CASH = METHOD('cash', 'CASH', 'CASH');
const CARD = METHOD('card', 'CARD', 'DIGITAL');
const JAZZ = METHOD('jazz', 'ONLINE', 'DIGITAL');
const CHEQUE = METHOD('cheque', 'BANK', 'CASH');
const ALL = [CASH, CARD, JAZZ, CHEQUE];
const bill = (base: string, mode: TwoRates['mode'], rate: string, digital_rate: string): TwoRates => ({
  base, mode, rate, digital_rate, label: 'GST', groupOf: id => ALL.find(method => method.id === id)!.tax_group!,
});
const part = (method: PaymentMethod, amount: string | null): PartDraft => ({
  key: method.id, methodId: method.id, kind: method.kind, name: method.name, referenceRequired: false, amount: amount ?? '', auto: amount === null, tendered: '', reference: '', customer: null,
});
/** What would be sent: the parts, what each group pays, and the server's verdict on it. */
function sent(two: TwoRates, parts: PartDraft[]) {
  const { total, tax_lines } = billOfParts(two, parts);
  const check = checkPlan(parts, total);
  const input = paymentInput(parts, total);
  const paid = (group: TaxGroup) => fromPaisa(input.parts.reduce((sum, entry) => sum + (two.groupOf(entry.method_id) === group ? paisaOf(entry.amount) : 0n), 0n));
  return { total, tax_lines, remaining: check.remaining, input, verdict: server.splitTax(two.base, two, paid('CASH'), paid('DIGITAL')) };
}

describe('browser = server (property test)', () => {
  it('the same figures for 40,000 random amounts, both modes', () => {
    const next = random(113);
    for (let round = 0; round < 20_000; round += 1) {
      const small = round % 3 === 0;
      const base = fromPaisa(BigInt(next(small ? 300 : 2_000_000)));
      const typed = fromPaisa(BigInt(next(small ? 400 : 2_300_000)));
      const rates: TaxRates = { mode: round % 2 === 0 ? 'EXCLUSIVE' : 'INCLUSIVE', rate: fromPaisa(BigInt(1 + next(9_999))), digital_rate: round % 50 === 0 ? null : fromPaisa(BigInt(1 + next(9_999))) };
      expect(taxInside(typed, rates.rate)).toEqual(server.taxInside(typed, rates.rate));
      expect(onTop(base, rates.mode, rates.rate)).toEqual(server.onTop(base, rates.mode, rates.rate));
      for (const group of ['CASH', 'DIGITAL'] as const) expect(restOfBill(base, rates, group, typed)).toEqual(server.restOfBill(base, rates, group, typed));
    }
  });

  it('the tax of 20,000 random refunds, group by group until the bill is empty', () => {
    const next = random(1135);
    const add = (a: string, b: string) => fromPaisa(paisaOf(a) + paisaOf(b));
    const less = (a: string, b: string) => fromPaisa(paisaOf(a) - paisaOf(b));
    for (let round = 0; round < 4_000; round += 1) {
      const paid = (rate: bigint) => taxInside(fromPaisa(BigInt(next(round % 3 === 0 ? 300 : 2_000_000))), fromPaisa(rate));
      const [cash, digital] = [paid(1_500n), paid(BigInt(1 + next(3_000)))];
      const bill: GroupMoney = { cash: cash.amount, cash_tax: cash.tax, digital: digital.amount, digital_tax: digital.tax };
      let before: GroupMoney = { cash: '0.00', cash_tax: '0.00', digital: '0.00', digital_tax: '0.00' };
      for (let refund = 0; refund < 5; refund += 1) {
        const take = (group: 'cash' | 'digital') => {
          const left = paisaOf(less(bill[group], before[group]));
          return refund === 4 ? fromPaisa(left) : fromPaisa(BigInt(next(Number(left) + 1)));
        };
        const input = { cash: take('cash'), digital: take('digital'), bill, before };
        const answer = splitRefundTax(input);
        expect(answer).toEqual(server.splitRefundTax(input));
        before = {
          cash: add(before.cash, input.cash), cash_tax: add(before.cash_tax, less(answer.tax_amount, answer.digital_tax_amount)),
          digital: add(before.digital, input.digital), digital_tax: add(before.digital_tax, answer.digital_tax_amount),
        };
      }
      expect(before).toEqual(bill);
    }
  });

  it('every plan the window can send is a payment the server takes, with the total and taxes it showed', () => {
    const next = random(7);
    let split = 0;
    for (let round = 0; round < 15_000; round += 1) {
      const two = bill(fromPaisa(BigInt(1 + next(round % 4 === 0 ? 200 : 900_000))), round % 2 === 0 ? 'EXCLUSIVE' : 'INCLUSIVE', fromPaisa(BigInt(1 + next(9_999))), fromPaisa(BigInt(1 + next(9_999))));
      if (two.rate === two.digital_rate) continue;
      const methods = [CASH, CARD, JAZZ, CHEQUE].sort(() => next(3) - 1).slice(0, 1 + next(4));
      let parts = [{ ...part(methods[0]!, null) }];
      for (const method of methods.slice(1)) {
        parts = addPartTwoRates(two, parts, method);
        const target = parts[next(parts.length)]!;
        parts = typeAmount(two, parts, target.key, fromPaisa(BigInt(next(Number(paisaOf(wholeBill(two, target.kind === 'CASH' ? CASH : CARD))) + 2))));
      }
      expect(parts.filter(entry => entry.auto)).toHaveLength(1);
      const { total, tax_lines, remaining, input, verdict } = sent(two, parts);
      if (remaining !== 0n) {
        expect(remaining).toBeLessThan(0n); // typed more than the bill: Pay stays closed
        continue;
      }
      expect(verdict, JSON.stringify({ two, input })).not.toBeNull();
      expect(verdict!.total).toBe(total);
      expect(input.expected_bill_total).toBe(total);
      expect(verdict!.tax_amount).toBe(fromPaisa(tax_lines.reduce((sum, line) => sum + paisaOf(line.amount), 0n)));
      expect(tax_lines.reduce((sum, line) => sum + paisaOf(line.base) + (two.mode === 'INCLUSIVE' ? paisaOf(line.amount) : 0n), 0n)).toBe(paisaOf(two.base));
      if (verdict!.digital) {
        split += 1;
        expect(verdict!.digital.tax).toBe(tax_lines.find(line => line.tax_group === 'DIGITAL')!.amount);
      }
    }
    expect(split).toBeGreaterThan(2_000);
  });
});

describe('the table of the contract (15% cash, 8% digital)', () => {
  const added = bill('1000.00', 'EXCLUSIVE', '15.00', '8.00');
  const included = bill('1000.00', 'INCLUSIVE', '15.00', '8.00');
  const taxes = (two: TwoRates, parts: PartDraft[]) => {
    const { total, tax_lines, input } = sent(two, parts);
    return { total, parts: input.parts.map(entry => entry.amount), taxes: tax_lines.map(line => [line.tax_group, line.base, line.amount]) };
  };

  it('all cash 1,150, all card 1,080; included 1,000 with 130.43 / 74.07', () => {
    expect(taxes(added, [part(CASH, null)])).toEqual({ total: '1150.00', parts: ['1150.00'], taxes: [['CASH', '1000.00', '150.00']] });
    expect(taxes(added, [part(CARD, null)])).toEqual({ total: '1080.00', parts: ['1080.00'], taxes: [['DIGITAL', '1000.00', '80.00']] });
    expect(taxes(included, [part(CASH, null)])).toMatchObject({ total: '1000.00', taxes: [['CASH', '869.57', '130.43']] });
    expect(taxes(included, [part(CARD, null)])).toMatchObject({ total: '1000.00', taxes: [['DIGITAL', '925.93', '74.07']] });
  });

  it.each([
    ['540', { total: '1115.00', parts: ['575.00', '540.00'], taxes: [['DIGITAL', '500.00', '40.00'], ['CASH', '500.00', '75.00']] }],
    ['0.01', { total: '1150.00', parts: ['1149.99', '0.01'], taxes: [['DIGITAL', '0.01', '0.00'], ['CASH', '999.99', '150.00']] }],
    ['1080', { total: '1080.00', parts: ['1080.00'], taxes: [['DIGITAL', '1000.00', '80.00']] }],
    ['1079.99', { total: '1080.00', parts: ['0.01', '1079.99'], taxes: [['DIGITAL', '999.99', '80.00'], ['CASH', '0.01', '0.00']] }],
  ])('card %s typed, the cash is the rest', (typed, expected) => {
    expect(taxes(added, [part(CASH, null), part(CARD, typed)])).toEqual(expected);
  });

  it('cash 500 typed: the card takes 610.44 (added) or 500 (included)', () => {
    let parts = addPartTwoRates(added, [part(CASH, null)], CARD);
    parts = typeAmount(added, parts, 'cash', '500');
    expect(taxes(added, parts)).toEqual({ total: '1110.44', parts: ['500.00', '610.44'], taxes: [['CASH', '434.78', '65.22'], ['DIGITAL', '565.22', '45.22']] });
    expect(taxes(included, parts)).toEqual({ total: '1000.00', parts: ['500.00', '500.00'], taxes: [['CASH', '434.78', '65.22'], ['DIGITAL', '462.96', '37.04']] });
  });

  it('more than the bill on the card: over, never sent; a 100% discount: nothing to pay', () => {
    const over = [part(CASH, null), part(CARD, '1080.01')];
    expect(checkPlan(over, billOfParts(added, over).total)).toMatchObject({ remaining: -1n, valid: false });
    expect(billOfParts(bill('0.00', 'EXCLUSIVE', '15.00', '8.00'), []).total).toBe('0.00');
  });

  it('adding a method: beside cash it is typed (first the whole bill), without cash it takes the rest; removing one gives the rest to who is left', () => {
    const card = addPartTwoRates(added, [part(CASH, null)], CARD);
    expect(card.map(entry => [entry.kind, entry.auto, entry.amount])).toEqual([['CASH', true, ''], ['CARD', false, '1080.00']]);
    const digital = typeAmount(added, addPartTwoRates(added, [part(CARD, null)], JAZZ), 'card', '300');
    expect(taxes(added, digital)).toMatchObject({ total: '1080.00', parts: ['300.00', '780.00'] });
    expect(withRest([part(CARD, '300')]).map(entry => entry.auto)).toEqual([true]);
  });
});
