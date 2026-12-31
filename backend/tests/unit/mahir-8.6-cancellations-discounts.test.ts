import { describe, expect, it } from 'vitest';
import { encodeCursor } from '../../src/inventory/domain/paging.js';
import {
  cancellationsExportQuerySchema, cancellationsQuerySchema, discountsExportQuerySchema, discountsQuerySchema, groupRows, pageOf, reasonKey, spellingOf, type CancelItems, type DeletedDrafts,
  type DiscountOrders,
} from '../../src/pos/domain/cancel-discount.js';
import { cancellationsCsv, discountsCsv } from '../../src/pos/domain/cancel-discount-csv.js';
import { fineShare } from '../../src/pos/domain/sales-report.js';
import { DISCOUNTS_SQL } from '../../src/pos/persistence/discounts-store.js';
import { RANGE_SALES_SQL } from '../../src/pos/persistence/sales-list-store.js';

/** Mahir 8.6 (docs/engineering/mahir-8.6-cancellations-discounts-contract.md 2, 3): the queries, the sums, the statement and the files. */
const day = { from: '2026-12-20', to: '2026-12-20' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const moment = '2026-12-20T10:00:00.000001Z';
const cursor = encodeCursor([moment, id(1), 3]);

describe('the queries', () => {
  it('cancellations: what goes with which view', () => {
    expect(cancellationsQuerySchema.parse({ ...day, view: 'items', scope: 'whole', made: 'no', by: id(1), order_type: 'DELIVERY', cursor })).toMatchObject({ cursor: [moment, id(1), 3] });
    expect(cancellationsQuerySchema.safeParse({ ...day, view: 'drafts', by: id(1), cursor }).success).toBe(true);
    for (const bad of [{ view: 'summary', cursor }, { view: 'drafts', scope: 'whole' }, { view: 'drafts', made: 'yes' }, { view: 'drafts', order_type: 'DELIVERY' }, { view: 'list' }, {}, { view: 'items', scope: 'ORDER' },
      { view: 'items', made: '' }, { view: 'items', by: 'self' }, { view: 'items', cursor: 'x' }, { view: 'items', cursor: encodeCursor(['2026-12-20 10:00:00+00', id(1), 0]) }, { view: 'items', cursor: encodeCursor([moment, 'x', 0]) },
      { view: 'items', cursor: encodeCursor([moment, id(1)]) }]) expect([bad, cancellationsQuerySchema.safeParse({ ...day, ...bad }).success]).toEqual([bad, false]);
    expect(cancellationsExportQuerySchema.safeParse({ ...day, view: 'items', cursor }).success).toBe(false);
    expect(cancellationsExportQuerySchema.safeParse({ ...day, view: 'items' }).success).toBe(true);
  });
  it('discounts: free, by, approved_by with "self"', () => {
    for (const good of [{ view: 'orders', free: 'yes', by: id(1), approved_by: 'self', cursor }, { view: 'summary', approved_by: id(2) }]) expect([good, discountsQuerySchema.safeParse({ ...day, ...good }).success]).toEqual([good, true]);
    for (const bad of [{ view: 'summary', cursor }, { view: 'orders', free: 'no' }, { view: 'orders', by: 'self' }, { view: 'orders', approved_by: 'SELF' }, { view: 'items' }]) {
      expect([bad, discountsQuerySchema.safeParse({ ...day, ...bad }).success]).toEqual([bad, false]);
    }
    expect(discountsExportQuerySchema.safeParse({ ...day, view: 'orders', cursor }).success).toBe(false);
  });
});

describe('the sums', () => {
  it('a reason without letter case and repeated spaces, shown as most often written, an action of many lines counted once; the newest on a tie', () => {
    expect(reasonKey('  Ghalti   SE likha ')).toBe('ghalti se likha');
    const rows = (...list: [string, string][]) => list.map(([reason, action]) => ({ reason, action_id: action }));
    expect(spellingOf(rows(['GHALTI', 'a'], ['GHALTI', 'a'], ['GHALTI', 'a'], ['Ghalti', 'b'], ['Ghalti', 'c']))).toBe('Ghalti');
    expect(spellingOf(rows(['ghalti', 'b'], ['Ghalti', 'a']))).toBe('ghalti');
  });
  it('a group counts different orders; most Rs first', () => {
    const rows = [{ order_id: 'x', amount: '10.00', count: 1, key: 'a' }, { order_id: 'x', amount: '20.00', count: 2, key: 'a' }, { order_id: 'x', amount: '100.00', count: 1, key: 'b' }];
    expect(groupRows(rows, x => x.key)).toEqual([
      { key: 'b', name: null, orders: 1, count: 1, amount: '100.00', share: '76.9', per_order: '100.00' }, { key: 'a', name: null, orders: 1, count: 3, amount: '30.00', share: '23.1', per_order: '30.00' }]);
  });
  it('a page starts after its cursor also when that row is gone; equal moments by id down, then line up', () => {
    const rows: [string, string, number][] = [[moment, id(3), 1], [moment, id(3), 2], [moment, id(2), 1], ['2026-12-20T09:59:59.999999Z', id(9), 0]];
    const first = pageOf(rows, x => x, undefined, 1);
    expect(first).toEqual({ rows: [rows[0]], next_cursor: encodeCursor(rows[0]!) });
    expect(pageOf(rows, x => x, rows[0], 50)).toEqual({ rows: rows.slice(1), next_cursor: null });
    expect(pageOf(rows.slice(2), x => x, rows[1], 1).rows).toEqual([rows[2]]);
    expect(pageOf(rows, x => x, undefined, null)).toEqual({ rows, next_cursor: null });
  });
  it('the share of the sale has two decimals', () => {
    expect([fineShare('2520.00', '712400.00'), fineShare('1.00', '0.00'), fineShare('0.00', '10.00')]).toEqual(['0.35', null, '0.00']);
  });
});

describe('D-1: the statement', () => {
  it('its orders are the Sale report\'s own text, and every order is asked once by its own id', () => {
    const orders = RANGE_SALES_SQL.slice(0, RANGE_SALES_SQL.indexOf('\nSELECT day_id, order_type,\n'));
    expect(orders).toContain('AS discount');
    expect(DISCOUNTS_SQL.startsWith(orders)).toBe(true);
    expect(DISCOUNTS_SQL).toContain('WHERE d.order_id = ord.id');
    expect(DISCOUNTS_SQL).toContain('WHERE x.id = ord.day_id');
  });
});

describe('the files', () => {
  const head = { ...day, days: 1, open: false, server_time: moment };
  const lines = (body: string) => body.replace(/^\ufeff/, '').trim().split('\r\n');
  it('a cancelled item, "Khud", a text that starts like a formula, the line of no day', () => {
    const report: CancelItems = {
      view: 'items', ...head, order_type: null, people: [], pending: { orders: 1, amount: '300.00' }, next_cursor: null, total: { lines: 1, orders: 1, items: 2, amount: '940.00' },
      rows: [{ id: id(1), order_id: id(2), order_number: 7, token_no: null, order_type: 'TAKEAWAY', cancelled_at: moment, whole: false, item: 'Biryani', size: 'Full', quantity: 2, amount: '940.00', made: false,
        by: 'Manager', approved_by: null, reason: '=Ghalti, se', minutes: 2, late: false, refunded: true }],
    };
    expect(lines(cancellationsCsv(report)).slice(1, 4)).toEqual([`ITEM,2026-12-20 15:00:00,7,,TAKEAWAY,ITEM,Biryani,Full,2,940.00,no,Manager,Khud,"'=Ghalti, se",2,no,yes`, 'TOTAL,,,,,,,,2,940.00,,,,,,,', 'NEXT_DAY,,,,,,,,,300.00,,,,,,,']);
  });
  it('a deleted draft and a discount', () => {
    const drafts: DeletedDrafts = {
      view: 'drafts', ...head, people: [], next_cursor: null, total: { drafts: 1, amount: '1160.00' }, most: null, other_person: 0,
      rows: [{ id: id(1), deleted_at: moment, counter: 'Counter 1', order_type: 'DINE_IN', table: 'Table 6', items: [{ quantity: 2, name: 'Zinger', size: null }, { quantity: 1, name: 'Fries', size: 'Large' }], amount: '1160.00',
        held_by: 'A', deleted_by: 'B', other_person: true, minutes: 14 }],
    };
    expect(lines(cancellationsCsv(drafts)).slice(1, 3)).toEqual([`DRAFT,2026-12-20 15:00:00,Counter 1,DINE_IN,Table 6,"2 × Zinger, 1 × Fries · Large",1160.00,A,B,yes,14`, 'TOTAL,,,,,,1160.00,,,,']);
    const discounts: DiscountOrders = {
      view: 'orders', ...head, order_type: null, is_sale_total: true, givers: [], approvers: [], next_cursor: null, total: { discounts: 1, orders: 1, amount: '850.00' },
      rows: [{ id: id(1), order_id: id(2), order_number: 8, token_no: 118, order_type: 'DINE_IN', given_at: moment, item: null, size: null, base: '850.00', kind: 'PERCENT', value: '100.00', amount: '850.00', free: true, by: 'B',
        approved_by: 'Owner', reason: 'Staff' }],
    };
    expect(lines(discountsCsv(discounts)).slice(1, 3)).toEqual([`DISCOUNT,2026-12-20 15:00:00,8,118,DINE_IN,ORDER,,,850.00,PERCENT,100.00,850.00,yes,B,Owner,Staff`, 'TOTAL,,,,,,,,,,,850.00,,,,']);
  });
});
