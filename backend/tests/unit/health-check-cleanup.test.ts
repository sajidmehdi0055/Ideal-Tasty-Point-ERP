import { describe, expect, it } from 'vitest';
import { karachiMonthStart } from '../../src/inventory/domain/calendar-date.js';
import { batchCost, batchCostCents } from '../../src/inventory/domain/recipe.js';
import { repeatDraftSkipSchema, repeatOrderStopSchema } from '../../src/inventory/domain/repeat-order.js';
import {
  supplierChequeSchema, supplierDecisionSchema, supplierOpeningSchema, supplierPaymentInputSchema, supplierReversalInputSchema,
} from '../../src/inventory/domain/supplier-ledger.js';
import { supplierPriceInputSchema } from '../../src/inventory/domain/supplier-price.js';
import { centsText } from '../../src/inventory/domain/wastage.js';
import { karachiToday } from '../../src/platform/text/karachi-date.js';
import { money, paisa, signedPaisa } from '../../src/platform/text/money.js';
import * as billMath from '../../src/pos/domain/bill-math.js';
import * as posSchemas from '../../src/pos/domain/schemas.js';

/** Cleanup after the health check of 2026-12-24 (claude/CLEANUP-HEALTH-CHECK-BRIEF.md): rows 2, 3, 4, 6. */
const ID = '00000000-0000-4000-8000-000000000001';

describe('one money helper (platform/text/money)', () => {
  it('paisa, signedPaisa and money are exact and keep the sign', () => {
    expect(paisa('1250.5')).toBe(125050n);
    expect(paisa('0.29')).toBe(29n);
    expect(paisa('7')).toBe(700n);
    expect(signedPaisa('-12.50')).toBe(-1250n);
    expect(signedPaisa('-0.05')).toBe(-5n);
    expect(money(123456n)).toBe('1234.56');
    expect(money(-50n)).toBe('-0.50');
    expect(money(0n)).toBe('0.00');
    expect(money(signedPaisa('90071992547409.93'))).toBe('90071992547409.93'); // beyond what a float keeps
  });

  it('the old names are the same functions (branches that import them keep working)', () => {
    expect(billMath.money).toBe(money);
    expect(billMath.signedPaisa).toBe(signedPaisa);
    expect(posSchemas.paisa).toBe(paisa);
  });

  it('row 4: centsText prints a negative value with its sign; every value ≥ 0 as before', () => {
    const before = (cents: bigint) => `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
    for (const cents of [0n, 1n, 9n, 10n, 99n, 100n, 101n, 123456n, 99999999999999n]) expect(centsText(cents)).toBe(before(cents));
    expect(before(-150n)).toBe('-1.-50'); // the misprint
    expect(centsText(-150n)).toBe('-1.50');
    expect(centsText(-5n)).toBe('-0.05');
  });
});

describe('row 3: recipe cost without floating point', () => {
  /** What recipe-sql.ts did before: cents by Math.round(Number × 100), unit by float division. */
  const before = (lines: string[], extra: string, output: string) => {
    const cents = (text: string) => Math.round(Number(text) * 100);
    const cost = batchCost(lines.map(cents), cents(extra), Number(output))!;
    return { known: (lines.map(cents).reduce((a, b) => a + b, 0) / 100).toFixed(2), total: (cost.total / 100).toFixed(2), unit: (Math.round(cost.unit) / 100).toFixed(2) };
  };
  const now = (lines: string[], extra: string, output: string) => {
    const cost = batchCostCents(lines.map(signedPaisa), signedPaisa(extra), output)!;
    return { known: money(lines.map(signedPaisa).reduce((a, b) => a + b, 0n)), total: money(cost.total), unit: money(cost.unit) };
  };

  it('the same figures as before on a grid of ordinary recipes (36 000 cases)', () => {
    const outputs = ['1', '2', '3', '6', '7', '12', '20', '0.5', '0.75', '1.2', '2.5', '12.5', '33.333333', '0.125', '100000'];
    let cases = 0;
    for (let a = 0; a < 60; a += 1) {
      for (let b = 0; b < 40; b += 1) {
        const lines = [`${a * 37}.${String((a * 13) % 100).padStart(2, '0')}`, `${b * 3}.${String((b * 7) % 100).padStart(2, '0')}`, '0.29'];
        const extra = `${(a + b) % 9}.${String((a * b) % 100).padStart(2, '0')}`;
        for (const output of outputs) {
          expect(now(lines, extra, output), `${lines.join(' + ')} + ${extra} ÷ ${output}`).toEqual(before(lines, extra, output));
          cases += 1;
        }
      }
    }
    expect(cases).toBe(36_000);
  });

  it('the cases that do change: sums beyond what a float keeps exactly', () => {
    // 0.1 + 0.2 style drift only shows on totals a restaurant never reaches; here the exact answer is the right one.
    const lines = ['90071992547409.91', '0.01', '0.01'];
    expect(now(lines, '0.00', '1').total).toBe('90071992547409.93');
    expect(before(lines, '0.00', '1').total).not.toBe('90071992547409.93');
  });

  it('the cases that do change: an exact half paisa where the float division fell just below it (review S-MINOR-1)', () => {
    // total ÷ output is exactly x.xx5; the output is not a round binary number, so the float quotient was x.xx4999… and
    // rounded down. PostgreSQL's round(numeric, 2) and the exact code round the half up: the new figure is the right one.
    expect([before(['2.55'], '0.00', '0.272').unit, now(['2.55'], '0.00', '0.272').unit]).toEqual(['9.37', '9.38']);
    expect([before(['0.17'], '0.00', '0.272').unit, now(['0.17'], '0.00', '0.272').unit]).toEqual(['0.62', '0.63']);
    expect([before(['185791.06'], '0.00', '1.12').unit, now(['185791.06'], '0.00', '1.12').unit]).toEqual(['165884.87', '165884.88']);
    // Never more than one paisa, and only the unit cost: totals are the same.
    expect(now(['185791.06'], '0.00', '1.12').total).toBe(before(['185791.06'], '0.00', '1.12').total);
  });

  it('null while a line has no rate or the output is not above 0; half a cent rounds up', () => {
    expect(batchCostCents([100n, null], 0n, '1')).toBeNull();
    expect(batchCostCents([100n], 0n, '0')).toBeNull();
    expect(batchCostCents([], 50000n, '10')).toEqual({ total: 50000n, unit: 5000n });
    expect(batchCostCents([1n], 0n, '2')).toEqual({ total: 1n, unit: 1n });
    expect(batchCostCents([81600n, 20000n], 10000n, '20')).toEqual({ total: 111600n, unit: 5580n });
  });
});

describe('row 2: supplier ledger free text follows the plain-text rule', () => {
  const payment = (extra: Record<string, unknown>) =>
    supplierPaymentInputSchema.safeParse({ direction: 'TO_SUPPLIER', supplier_id: ID, amount: '100', parts: [{ amount: '100', method: 'CASH', cash_from: 'OFFICE' }], ...extra });

  it('note: the text-reversing character and other hidden characters are refused, as in reference', () => {
    for (const bad of ['paid \u202Egnp.exe', 'a\u200Bb', 'a\u0000b', 'a\u0007b', '\u2800', ' ', 'x'.repeat(501)]) expect(payment({ note: bad }).success, JSON.stringify(bad)).toBe(false);
    const refused = payment({ note: 'paid \u202Egnp.exe' });
    expect(refused.success ? '' : refused.error.issues[0]!.message).toBe('note has a hidden or special character; please retype it.');
  });

  it('note: ordinary English and Urdu text is kept, trimmed; 500 characters as the database counts them', () => {
    const parsed = payment({ note: '  Purana hisaab, cheque #12 (دسمبر)  ' });
    expect(parsed.success && parsed.data.note).toBe('Purana hisaab, cheque #12 (دسمبر)');
    expect(payment({ note: 'x'.repeat(500) }).success).toBe(true);
    expect(payment({ note: '😀'.repeat(500) }).success).toBe(true); // 500 code points; the database CHECK uses char_length
    expect(payment({}).success).toBe(true);
  });

  it('a reason typed on several lines (the reason box) is kept, on one line', () => {
    const parsed = supplierReversalInputSchema.safeParse({ reason: 'Cheque wapas aaya\r\n\tbank ne signature nahi maana\n' });
    expect(parsed.success && parsed.data.reason).toBe('Cheque wapas aaya bank ne signature nahi maana');
    expect(supplierReversalInputSchema.safeParse({ reason: '\n\n' }).success).toBe(false);
    expect(supplierReversalInputSchema.safeParse({ reason: 5 }).success).toBe(false);
  });

  it('the reasons and the opening note follow the same rule', () => {
    expect(supplierReversalInputSchema.safeParse({ reason: 'galti \u202E se' }).success).toBe(false);
    expect(supplierReversalInputSchema.safeParse({ reason: 'Galti se likha' }).success).toBe(true);
    const opening = (note: string) => supplierOpeningSchema.safeParse({ side: 'WE_OWE', amount: '10', as_of_date: '2026-12-01', note, expected_version: 0 }).success;
    expect(opening('Purana khata')).toBe(true);
    expect(opening('Purana \u202E khata')).toBe(false);
    const bad = 'theek \u202E nahi';
    expect(supplierDecisionSchema.safeParse({ decision: 'REJECT', reason: bad }).success).toBe(false);
    expect(supplierDecisionSchema.safeParse({ decision: 'REJECT', reason: 'Raqam ghalat hai' }).success).toBe(true);
    expect(supplierChequeSchema.safeParse({ outcome: 'BOUNCED', reason: bad }).success).toBe(false);
    expect(supplierChequeSchema.safeParse({ outcome: 'BOUNCED', reason: 'Bank ne wapas kiya' }).success).toBe(true);
    expect(supplierOpeningSchema.safeParse({ side: 'WE_OWE', amount: '10', as_of_date: '2026-12-01', expected_version: 1, reason: bad }).success).toBe(false);
    expect(repeatOrderStopSchema.safeParse({ expected_version: 1, reason: bad }).success).toBe(false);
    expect(repeatOrderStopSchema.safeParse({ expected_version: 1, reason: 'Supplier badal gaya' }).success).toBe(true);
    expect(repeatDraftSkipSchema.safeParse({ reason: bad }).success).toBe(false);
    const price = (note: string) => supplierPriceInputSchema.safeParse({ supplier_id: ID, pack_variant_id: ID, rate: '10', start_date: '2026-12-25', expected_version: 0, note }).success;
    expect(price('Naya rate')).toBe(true);
    expect(price(bad)).toBe(false);
  });
});

describe('row 6: one "today in Karachi"', () => {
  it('the calendar day of Asia/Karachi (UTC+5), also across midnight and the month border', () => {
    expect(karachiToday(new Date('2026-12-24T18:59:59Z'))).toBe('2026-12-24');
    expect(karachiToday(new Date('2026-12-24T19:00:00Z'))).toBe('2026-12-25');
    expect(karachiMonthStart(new Date('2026-11-30T19:30:00Z'))).toBe('2026-12-01');
    expect(karachiToday()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
