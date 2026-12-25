import { describe, expect, it } from 'vitest';
import { compareHours, hourRows, hoursQuerySchema, hourText, rushOf, usualDates, type OrdersAndSale, type WrittenHour } from '../../src/pos/domain/hour-sales.js';
import { HOUR_SALES_CHANGES, HOUR_SALES_SQL } from '../../src/pos/persistence/hour-sales-store.js';
import { RANGE_SALES_SQL } from '../../src/pos/persistence/sales-list-store.js';

/** Mahir 8.4 (docs/engineering/mahir-8.4-hourly-sale-contract.md 2): the statement, the hours, the cards and the usual day. */
describe('the hourly statement is the Sale report\'s (H-3)', () => {
  it('undoing its changes gives the Sale report\'s text back, to the letter; no change touches a figure', () => {
    const back = [...HOUR_SALES_CHANGES].reverse().reduce((text, [from, to]) => {
      expect(text.split(to)).toHaveLength(2);
      return text.replace(to, () => from);
    }, HOUR_SALES_SQL);
    expect(back).toBe(RANGE_SALES_SQL);
    for (const text of HOUR_SALES_CHANGES.flat()) expect(text).not.toMatch(/sum\(|count\(|COALESCE|FILTER|CASE/);
  });
});

describe('the rows (H-2)', () => {
  const own = (...hours: number[]): WrittenHour[] => hours.map(hour => ({ hour, own: true }));
  const next = (...hours: number[]): WrittenHour[] => hours.map(hour => ({ hour, own: false }));
  it('from the first hour of the day\'s own date on past midnight; empty hours only in between', () => {
    expect(hourRows([])).toEqual([]);
    expect(hourRows(own(12, 10))).toEqual([10, 11, 12]);
    expect(hourRows([...next(1), ...own(22)])).toEqual([22, 23, 0, 1]);
    expect(hourRows([...own(9), ...next(8)])).toHaveLength(24);
    expect(hourRows(next(2, 0))).toEqual([0, 1, 2]);
    // Written the next morning, after the hour the day began: in that same clock hour.
    expect(hourRows([...own(9, 11), ...next(10)])).toEqual([9, 10, 11]);
  });
  it('their names', () => {
    expect([0, 9, 11, 12, 20, 23].map(hourText)).toEqual(['12–1 AM', '9–10 AM', '11 AM–12 PM', '12–1 PM', '8–9 PM', '11 PM–12 AM']);
  });
});

describe('the four busiest hours in a row (H-6)', () => {
  const rows = (...sales: number[]) => sales.map((sale, index) => ({ hour: (21 + index) % 24, orders: sale > 0 ? 1 : 0, sale: `${sale}.00` }));
  it('the earlier of two equal ones, over midnight, with its share; none with fewer than four hours with orders', () => {
    expect(rushOf(rows(10, 10, 10, 10, 10, 10))).toEqual({ first: 21, last: 0, sale: '40.00', share: '66.7' });
    expect(rushOf(rows(1, 5, 0, 10, 10, 10))).toEqual({ first: 23, last: 2, sale: '30.00', share: '83.3' });
    expect(rushOf(rows(10, 0, 10, 10, 0))).toBeNull();
    expect(rushOf([])).toBeNull();
  });
});

describe('the usual day (H-5)', () => {
  const map = (entries: [number, number, number][]) => new Map<number, OrdersAndSale>(entries.map(([hour, orders, sale]) => [hour, { orders, sale: `${sale}.00` }]));
  const day = map([[10, 2, 300], [12, 1, 100]]);
  const usual = map([[10, 3, 600], [11, 1, 100], [13, 2, 400]]);
  const hours = [10, 11, 12, 13];

  it('the same weekday of the four weeks before', () => {
    expect(usualDates('2026-12-20')).toEqual(['2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13']);
  });
  it('a closed day: averages over the days held, difference, running totals; against a usual of 0 no percentage', () => {
    const r = compareHours({ hours, day, usual, days: 3, now: null });
    expect(r.rows[0]).toEqual({ hour: 10, orders: 2, usual_orders: '1.0', orders_change: '100.0', sale: '300.00', usual_sale: '200.00', difference: '100.00', change: '50.0', so_far: '300.00', usual_so_far: '200.00', so_far_change: '50.0' });
    expect(r.rows[1]).toMatchObject({ orders: 0, usual_orders: '0.3', sale: '0.00', usual_sale: '33.33', difference: '-33.33', change: '-100.0', so_far: '300.00', usual_so_far: '233.33', so_far_change: '28.6' });
    expect(r.rows[2]).toMatchObject({ sale: '100.00', usual_sale: '0.00', difference: '100.00', change: null, orders_change: null });
    expect(r.rows[3]).toMatchObject({ sale: '0.00', change: '-100.0', so_far: '400.00', usual_so_far: '366.67' });
    expect(r.total).toMatchObject({ orders: 3, usual_orders: '2.0', sale: '400.00', usual_sale: '366.67', change: '9.1' });
    expect(r.so_far).toEqual(r.total);
    // Hours 10 and 12 are both 100 above: the earlier.
    expect([r.best?.hour, r.worst?.hour, r.current_hour]).toEqual([10, 13, null]);
  });
  it('0 against a usual of 0 is "—" too', () => {
    expect(compareHours({ hours: [10], day: map([]), usual: map([]), days: 4, now: null }).total).toMatchObject({ sale: '0.00', usual_sale: '0.00', difference: '0.00', change: null, orders_change: null });
  });
  it('no usual day: null everywhere, never 0', () => {
    const r = compareHours({ hours, day, usual: map([]), days: 0, now: null });
    for (const row of r.rows) expect(row).toMatchObject({ usual_orders: null, orders_change: null, usual_sale: null, difference: null, change: null, usual_so_far: null, so_far_change: null });
    expect(r.rows[2]!.so_far).toBe('400.00');
    expect([r.best, r.worst, r.total.usual_sale]).toEqual([null, null, null]);
  });
  it('an open day stops at the current hour; the later hours have the usual only; the cards leave the current hour out', () => {
    const r = compareHours({ hours, day, usual, days: 1, now: 12 });
    expect(r.current_hour).toBe(12);
    expect(r.rows[2]).toMatchObject({ sale: '100.00', so_far: '400.00', usual_so_far: '700.00' });
    expect(r.rows[3]).toMatchObject({ orders: null, sale: null, difference: null, change: null, so_far: null, so_far_change: null, usual_sale: '400.00', usual_so_far: '1100.00' });
    expect(r.so_far).toMatchObject({ sale: '400.00', usual_sale: '700.00', change: '-42.9' });
    expect(r.total.usual_sale).toBe('1100.00');
    expect([r.best, r.worst?.hour]).toEqual([null, 10]);
  });
  it('an open day after midnight, and before its first hour', () => {
    const late = compareHours({ hours: [22, 23, 0, 1], day: map([[22, 1, 10]]), usual: map([[1, 1, 10]]), days: 1, now: 24 });
    expect([late.current_hour, late.rows.map(x => x.sale)]).toEqual([0, ['10.00', '0.00', '0.00', null]]);
    const early = compareHours({ hours: [10, 11], day: map([]), usual: map([[10, 1, 10], [11, 1, 10]]), days: 1, now: 8 });
    expect([early.current_hour, early.rows.map(x => x.sale), early.so_far.change]).toEqual([null, [null, null], null]);
    // Past every hour: all of them are over.
    expect(compareHours({ hours: [10], day, usual, days: 1, now: 30 })).toMatchObject({ current_hour: null, rows: [{ sale: '300.00' }], worst: { hour: 10 } });
  });
});

it('the query: one day for the usual view, the item filters only where there are items, at most 31 days', () => {
  const ok = (query: Record<string, string>) => hoursQuerySchema.safeParse({ from: '2026-12-01', to: '2026-12-01', ...query }).success;
  const id = '00000000-0000-4000-8000-000000000000';
  expect([ok({ view: 'usual' }), ok({ view: 'usual', to: '2026-12-02' }), ok({ view: 'day', to: '2026-12-31' }), ok({ view: 'day', to: '2027-01-01' }), ok({ view: 'month' }), ok({})]).toEqual([true, false, true, false, false, false]);
  for (const more of [{ department_id: 'deals' }, { category_id: id }, { measure: 'quantity' }] as Record<string, string>[]) {
    expect(['order_type', 'usual', 'day', 'category', 'item'].map(view => ok({ view, ...more }))).toEqual([false, false, false, true, true]);
  }
});
