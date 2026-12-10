import { describe, expect, it } from 'vitest';
import { formatMoney, formatPriceRange, moneyInputError, normalizeMoney, sameMoney, toPaisa } from '../money';

describe('POS money (contract 5.1, 8.4)', () => {
  it('formats decimal strings without floating point', () => {
    expect(formatMoney('1250.00')).toBe('1,250');
    expect(formatMoney('1250.50')).toBe('1,250.50');
    expect(formatMoney('0.10')).toBe('0.10');
    expect(formatMoney('9999999.99')).toBe('9,999,999.99');
    expect(formatMoney('abc')).toBe('abc');
    expect(formatPriceRange('1200.00', '1650.00')).toBe('1,200 – 1,650');
    expect(formatPriceRange('120.00', '120')).toBe('120');
  });

  it('accepts prices ≥ 0 with at most 2 decimals and normalizes them for the wire', () => {
    expect(normalizeMoney('1700')).toBe('1700.00');
    expect(normalizeMoney(' 1250.5 ')).toBe('1250.50');
    expect(normalizeMoney('0')).toBe('0.00');
    expect(normalizeMoney('0.1')).toBe('0.10');
    expect(normalizeMoney('12.345')).toBeNull();
    expect(normalizeMoney('-5')).toBeNull();
    expect(normalizeMoney('01')).toBeNull();
    expect(normalizeMoney('10000000')).toBeNull();
    expect(toPaisa('0.1')! + toPaisa('0.2')!).toBe(30n);
  });

  it('explains a wrong price in plain words', () => {
    expect(moneyInputError('')).toBe('Enter a price.');
    expect(moneyInputError('-1')).toBe('A price cannot be below 0.');
    expect(moneyInputError('1.999')).toBe('A price has at most 2 decimals (paisa).');
    expect(moneyInputError('abc')).toMatch(/Enter a price like 1250/);
    expect(moneyInputError('1250.50')).toBeNull();
  });

  it('compares amounts, not text', () => {
    expect(sameMoney('1700', '1700.00')).toBe(true);
    expect(sameMoney('1700.1', '1700.10')).toBe(true);
    expect(sameMoney('1700', '1700.01')).toBe(false);
    expect(sameMoney('x', 'x')).toBe(false);
  });
});
