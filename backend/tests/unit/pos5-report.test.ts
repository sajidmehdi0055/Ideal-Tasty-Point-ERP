import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeBill, discountAmount, orderDiscountTotal, refundTax } from '../../src/pos/domain/bill-math.js';
import { CSV_COLUMNS } from '../../src/pos/domain/report-csv.js';
import { csvCell, csvRow, num, text } from '../../src/platform/text/csv.js';
import { REPORT_SECTIONS } from '../../src/pos/domain/approval-schemas.js';
import { REPORT_SQL } from '../../src/pos/persistence/report-sql.js';

/** POS-5 domain (docs/engineering/pos-5-contract.md 5.1, 5.2, 5.4, 6.11, 9.3). */
const EXCL = { mode: 'EXCLUSIVE' as const, rate: '16' };
const INCL = { mode: 'INCLUSIVE' as const, rate: '16' };

describe('bill vectors (5.1)', () => {
  it('3 400 − 2 550 cancelled − 85 discount, no tax -> 765.00', () => {
    expect(computeBill('3400', null, '0', '2550', '85')).toEqual({
      subtotal: '3400.00', delivery_charge: '0.00', discount_total: '85.00', tax_amount: '0.00', total: '765.00', cancelled_total: '2550.00' });
  });
  it('1 350 − 225 EXCL 16 -> tax 180.00, total 1 305.00; INCL 16 -> tax 155.17, total 1 125.00', () => {
    expect(computeBill('1350', EXCL, '0', '0', '225')).toMatchObject({ tax_amount: '180.00', total: '1305.00' });
    expect(computeBill('1350', INCL, '0', '0', '225')).toMatchObject({ tax_amount: '155.17', total: '1125.00' });
  });
  it('850 + 150 delivery − 50 discount -> 950.00 (no tax), 1 102.00 with tax 152.00 (EXCL 16)', () => {
    expect(computeBill('850', null, '150', '0', '50')).toMatchObject({ total: '950.00', delivery_charge: '150.00' });
    expect(computeBill('850', EXCL, '150', '0', '50')).toMatchObject({ tax_amount: '152.00', total: '1102.00' });
  });
  it('the POS-3 / POS-4 vectors unchanged with cancelled = discount = 0', () => {
    expect(computeBill('1700', null)).toMatchObject({ total: '1700.00', cancelled_total: '0.00', discount_total: '0.00' });
    expect(computeBill('1000', EXCL, '150')).toMatchObject({ tax_amount: '184.00', total: '1334.00' });
  });
});

describe('discounts (5.2) and the refund tax share (5.4)', () => {
  it('PERCENT half up; AMOUNT never above the base', () => {
    expect(discountAmount('3400', 'PERCENT', '10')).toBe('340.00');
    expect(discountAmount('1250', 'PERCENT', '10')).toBe('125.00');
    expect(discountAmount('0.05', 'PERCENT', '10')).toBe('0.01');
    expect(discountAmount('300', 'AMOUNT', '500')).toBe('300.00');
  });
  it('the order discount follows the cancellations down (10 % of 2 550 = 255; of 850 = 85), never up', () => {
    const lines = [{ id: 'p', quantity: 2, cancelled: 1 }, { id: 'b', quantity: 1, cancelled: 0 }];
    const order = { line_id: null, kind: 'PERCENT' as const, value: '10', amount: '340.00' };
    expect(orderDiscountTotal('3400', '850', lines, [order])).toBe('255.00');
    expect(orderDiscountTotal('3400', '2550', lines, [order])).toBe('85.00');
    expect(orderDiscountTotal('3400', '0', lines, [{ ...order, amount: '100.00' }])).toBe('100.00');
    const line = { line_id: 'b', kind: 'AMOUNT' as const, value: '100', amount: '100.00' };
    expect(orderDiscountTotal('1350', '0', lines, [line, { ...order, amount: '125.00' }])).toBe('225.00');
    expect(orderDiscountTotal('1350', '0', [{ id: 'b', quantity: 1, cancelled: 1 }], [line])).toBe('0.00');
  });
  it('refund 500 of 1 305 with tax 180 -> 68.97; the rest 805 -> 111.03; no tax -> 0', () => {
    expect(refundTax('500', '1305', '180', '0', '0')).toBe('68.97');
    expect(refundTax('805', '1305', '180', '500', '68.97')).toBe('111.03');
    expect(refundTax('300', '765', '0', '0', '0')).toBe('0.00');
  });
});

describe('CSV rules (6.11, Security review M-2, MINOR-6)', () => {
  it('rule 1: a text starting with a trigger gets a leading quote, the full-width ones too; others unchanged', () => {
    for (const start of ['=', '+', '-', '@', '\t', '＝', '＋', '－', '＠']) expect(csvCell(text(`${start}SUM(A1)`))).toBe(`'${start}SUM(A1)`);
    expect(csvCell(text('=SUM(A1)'))).toBe("'=SUM(A1)");
    expect(csvCell(text('\rX'))).toBe(`"'\rX"`);
    expect(csvCell(text('پیزا Large'))).toBe('پیزا Large');
    // 21.7: the first VISIBLE character counts — leading LRM / RLM / ZWNJ / ZWJ do not hide a formula.
    for (const mark of ['\u200e', '\u200f', '\u200c', '\u200d', '\u200f\u200d']) expect(csvCell(text(`${mark}=SUM(A1)`))).toBe(`'${mark}=SUM(A1)`);
    expect(csvCell(text('\u200fپیزا'))).toBe('\u200fپیزا');
    expect(csvCell(text('a=b'))).toBe('a=b');
    expect(csvCell(text(null))).toBe('');
  });
  it('rule 2: quoting after rule 1; inner quotes doubled', () => {
    expect(csvCell(text('=1,2'))).toBe(`"'=1,2"`);
    expect(csvCell(text('Say "hi"'))).toBe('"Say ""hi"""');
    expect(csvCell(text('two\nlines'))).toBe('"two\nlines"');
  });
  it('rule 3: money and numbers plain, a negative amount stays a number; a non-number refused', () => {
    expect(csvRow([num('1234.50'), num('-300.00'), num(2), num(null)])).toBe('1234.50,-300.00,2,');
    expect(() => csvCell(num('=1+1'))).toThrow();
  });
  it('rule 5: every section has fixed columns; no phone or address column', () => {
    expect(Object.keys(CSV_COLUMNS).sort()).toEqual([...REPORT_SECTIONS].sort());
    expect(CSV_COLUMNS.items).toEqual(['item', 'size', 'kind', 'sold', 'cancelled', 'net_quantity', 'net_value']);
    expect(JSON.stringify(CSV_COLUMNS)).not.toMatch(/phone|address/);
  });
});

describe('the report SQL (9.3) is the contract text', () => {
  it('18 statements, each equal to its block of the contract', () => {
    const contract = readFileSync(new URL('../../../docs/engineering/pos-5-contract.md', import.meta.url), 'utf8');
    const start = contract.indexOf('### 9.3 Reference SQL');
    const fence = contract.indexOf('```sql\n', start) + '```sql\n'.length;
    const block = contract.slice(fence, contract.indexOf('\n```', fence));
    const statements = block.split(/\n(?=-- R\d_[a-z_]+\n)/).map(part => part.trim());
    expect(Object.keys(REPORT_SQL)).toHaveLength(18);
    expect(statements.map(part => /^-- (R\d_[a-z_]+)\n/.exec(part)?.[1])).toEqual(Object.keys(REPORT_SQL));
    for (const part of statements) {
      const name = /^-- (R\d_[a-z_]+)\n/.exec(part)![1] as keyof typeof REPORT_SQL;
      expect({ name, sql: REPORT_SQL[name].trim() }).toEqual({ name, sql: part });
    }
  });
});
