import { describe, expect, it } from 'vitest';
import {
  CASH_PARTS, average, buildPack, change, monthBefore, monthToDate, packDates, packQuerySchema, perDay, registersQuerySchema, rupees, share, whole, yearBefore,
  zReportQuerySchema, type CashParts, type DateSales, type RegistersReport,
} from '../../src/pos/domain/sales-report.js';
import { packCsv, registersCsv } from '../../src/pos/domain/sales-report-csv.js';

/** Mahir 8.1 (docs/engineering/mahir-8.1-z-report-contract.md 2): D-7 dates and percentages, D-8 rounding, D-9 range. */
const sales = (sale: string, orders: Partial<Record<'DINE_IN' | 'TAKEAWAY' | 'DELIVERY' | 'MARKET_DELIVERY' | 'CAR_SERVICE', number>>): DateSales =>
  ({ sale, by_type: orders, orders: Object.values(orders).reduce((a, b) => a + b, 0), status: 'CLOSED' });

describe('percentages and averages (D-7, D-8)', () => {
  it('change = (a − b) / b, one decimal, half away from zero', () => {
    expect(change(rupees('200000.00'), rupees('190000.00'))).toBe('5.3');
    expect(change(whole(40), whole(44))).toBe('-9.1');
    expect(change(whole(4), whole(3))).toBe('33.3');
    expect(change(whole(2001), whole(2000))).toBe('0.1'); // 0.05 %
    expect(change(whole(1999), whole(2000))).toBe('-0.1');
    expect(change(whole(0), whole(5))).toBe('-100.0');
  });
  it('b missing or 0 is "—" (null), 0 against 0 is 0 %', () => {
    expect(change(whole(5), null)).toBeNull();
    expect(change(null, whole(5))).toBeNull();
    expect(change(whole(5), whole(0))).toBeNull();
    expect(change(whole(0), whole(0))).toBe('0.0');
  });
  it('share, average, per day; exact beyond what a float holds', () => {
    expect([share('47000.00', '200000.00'), share('80000.00', '198300.00'), share('0.00', '10.00'), share('0.00', '0.00')]).toEqual(['23.5', '40.3', '0.0', null]);
    expect([average('100000.00', 96), average('0.05', 2), average('10.00', 0)]).toEqual(['1041.67', '0.03', null]);
    expect(average('99999999999999.99', 1)).toBe('99999999999999.99');
    expect([perDay(760, 20), perDay(10, 3), perDay(0, 0)]).toEqual(['38.0', '3.3', null]);
  });
});

describe('the dates of the pack (D-7)', () => {
  it('the same date a month before: none for 31 March, over the year end, leap February', () => {
    expect(['2026-03-31', '2026-12-20', '2026-01-15', '2028-03-29', '2026-03-29', '2026-07-31'].map(monthBefore))
      .toEqual([null, '2026-11-20', '2025-12-15', '2028-02-29', null, null]);
    expect(['2026-12-20', '2028-02-29'].map(yearBefore)).toEqual(['2025-12-20', null]);
    expect(monthToDate('2026-03-03')).toEqual(['2026-03-01', '2026-03-02', '2026-03-03']);
    expect(new Set(packDates('2026-03-31')).has('2026-03-24')).toBe(true);
  });

  it('the design\'s figures; a missing day is "—", never 0', () => {
    const pack = buildPack('2026-12-20', new Map([
      ['2026-12-20', sales('200000.00', { DINE_IN: 40, TAKEAWAY: 60, DELIVERY: 96, MARKET_DELIVERY: 4 })],
      ['2026-12-13', sales('190000.00', { DINE_IN: 38, TAKEAWAY: 60, DELIVERY: 95, MARKET_DELIVERY: 3 })],
    ]));
    expect(pack).toMatchObject({ week_date: '2026-12-13', month_date: '2026-11-20', month: null, last_year: null });
    expect(pack.changes.map(x => [x.key, x.week, x.month])).toEqual([['sale', '5.3', null], ['DINE_IN', '5.3', null], ['TAKEAWAY', '0.0', null],
      ['DELIVERY', '1.1', null], ['MARKET_DELIVERY', '33.3', null], ['CAR_SERVICE', '0.0', null], ['orders', '2.0', null], ['average', '3.2', null]]);
    expect(pack.month_to_date).toMatchObject({ from: '2026-12-01', to: '2026-12-20', days: 2, orders: 396, orders_per_day: '198.0', sale: '390000.00',
      sale_per_day: '195000.00', average: '984.85' });
    const csv = packCsv({ ...pack, server_time: '' });
    expect(csv).toContain('DAY,SALE,200000.00,190000.00,5.3,,,,,,\r\n');
    expect(csv).not.toContain('LAST_YEAR');
  });

  it('31 March, no business day at all: nothing is shown as 0', () => {
    const pack = buildPack('2026-03-31', new Map());
    expect(pack).toMatchObject({ status: null, month_date: null, day: null, week: null, month: null, last_year: null });
    expect(pack.changes.every(x => x.week === null && x.month === null)).toBe(true);
    expect(pack.month_to_date).toMatchObject({ days: 0, orders_per_day: null, sale_per_day: null, average: null });
  });

  it('last year only when every business day so far has its day a year before', () => {
    const now: [string, DateSales][] = [['2026-12-01', sales('100.00', { DINE_IN: 1 })], ['2026-12-02', sales('300.00', { DINE_IN: 3 })]];
    const then: [string, DateSales][] = [['2025-12-01', sales('200.00', { DINE_IN: 1 })], ['2025-12-02', sales('200.00', { DINE_IN: 2 })]];
    expect(buildPack('2026-12-02', new Map([...now, then[1]!])).last_year).toBeNull();
    expect(buildPack('2026-12-02', new Map([...now, ...then])).last_year).toEqual({
      date: '2025-12-02', day: { sale: '200.00', sale_change: '50.0', orders: 2, orders_change: '50.0' },
      month_to_date: { sale: '400.00', sale_change: '0.0', orders: 3, orders_change: '33.3' },
    });
  });
});

describe('queries (3, D-9)', () => {
  it('31 days are allowed, 32 not; from after to, an unreal date, an unknown parameter', () => {
    const ok = (from: string, to: string) => zReportQuerySchema.safeParse({ from, to }).success;
    expect([ok('2026-12-01', '2026-12-31'), ok('2026-12-01', '2027-01-01'), ok('2026-12-02', '2026-12-01'), ok('2026-02-30', '2026-03-01')])
      .toEqual([true, false, false, false]);
    expect(zReportQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-01', branch_id: 'x' }).success).toBe(false);
    expect(registersQuerySchema.parse({ from: '2026-12-01', to: '2026-12-01', only_difference: 'true' }).only_difference).toBe(true);
    expect(registersQuerySchema.parse({ from: '2026-12-01', to: '2026-12-01' }).only_difference).toBe(false);
    expect(packQuerySchema.safeParse({ date: '2026-13-01' }).success).toBe(false);
  });
});

it('Registers: opened and closed in Karachi time in the CSV, an open shift without a closing time', () => {
  const parts = Object.fromEntries(CASH_PARTS.map(key => [key, '0.00'])) as unknown as CashParts;
  const sums = { ...parts, sale_cash: '0.00', sale_card: '0.00', sale_credit: '0.00', sale: '0.00', counted: null, difference: null };
  const row: RegistersReport['rows'][number] = { ...sums, shift_id: 's', business_date: '2026-12-30', counter_id: 'c', counter_name: 'Counter 1', cashier_id: 'u', cashier_name: 'Ali', status: 'CLOSED',
    opened_at: '2026-12-30T05:00:00.000001Z', closed_at: '2026-12-30T21:26:05.5Z', closed_by_name: null, close_note: null, reviewed_by_name: null, review_note: null };
  const report: RegistersReport = { from: '2026-12-30', to: '2026-12-30', days: [], rows: [row, { ...row, status: 'OPEN', closed_at: null }], totals: sums, shift_options: [],
    with_rider: { orders: 0, amount: '0.00' }, server_time: 'now' };
  expect(registersCsv(report).split('\r\n').slice(1, 3).map(line => line.split(',').slice(3, 6))).toEqual([
    ['CLOSED', '2026-12-30 10:00:00', '2026-12-31 02:26:05'], ['OPEN', '2026-12-30 10:00:00', '']]);
});
