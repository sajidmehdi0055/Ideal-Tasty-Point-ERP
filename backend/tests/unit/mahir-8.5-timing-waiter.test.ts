import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { settingsSchema } from '../../src/pos/domain/order-schemas.js';
import { SETTINGS_AT_START } from '../../src/pos/domain/order-types.js';
import { limitOf, timingExportQuerySchema, timingQuerySchema, type TimingGroups, type TimingOrders, type TimingSummary } from '../../src/pos/domain/order-times.js';
import { timingCsv } from '../../src/pos/domain/order-times-csv.js';
import { itemsQuerySchema } from '../../src/pos/domain/item-sales.js';
import { waitersQuerySchema } from '../../src/pos/domain/waiter-sales.js';
import { encodeCursor } from '../../src/inventory/domain/paging.js';
import { RANGE_SALES_SQL } from '../../src/pos/persistence/sales-list-store.js';
import { WAITER_SALES_CHANGES, WAITER_SALES_SQL } from '../../src/pos/persistence/waiter-sales-store.js';

/** Mahir 8.5 (docs/engineering/mahir-8.5-timing-waiter-contract.md 2, 3): the statement, the queries, the limits and the files. */
describe('the waiter statement is the Sale report\'s (T-7)', () => {
  it('undoing its changes gives the Sale report\'s text back, to the letter; the one new figure counts guests on the same orders', () => {
    const back = [...WAITER_SALES_CHANGES].reverse().reduce((text, [from, to]) => {
      expect(text.split(to)).toHaveLength(2);
      return text.replace(to, () => from);
    }, WAITER_SALES_SQL);
    expect(back).toBe(RANGE_SALES_SQL);
    const added = WAITER_SALES_CHANGES.map(([from, to]) => to.replace(from.trimEnd(), '').trim());
    expect(added.filter(text => /sum\(|count\(|COALESCE|FILTER|CASE/.test(text))).toEqual([expect.stringContaining('sum(covers) FILTER (WHERE NOT cancelled_whole AND total IS NOT NULL) AS guests')]);
    // The guests' filter is the filter of `orders`.
    expect(RANGE_SALES_SQL).toContain('count(*) FILTER (WHERE NOT cancelled_whole AND total IS NOT NULL) AS orders');
  });
});

describe('the queries', () => {
  const day = { from: '2026-12-20', to: '2026-12-20' };
  const cursor = encodeCursor(['1234.500000', '00000000-0000-4000-8000-000000000001']);
  it('timing: view, order type, stage, over and cursor', () => {
    expect(timingQuerySchema.parse({ ...day, view: 'orders', stage: 'road', over: '25', cursor })).toEqual({ ...day, view: 'orders', stage: 'road', over: 25, cursor: ['1234.500000', '00000000-0000-4000-8000-000000000001'] });
    for (const over of ['0', '1440']) expect(timingQuerySchema.safeParse({ ...day, view: 'orders', over }).success).toBe(true);
    for (const bad of [{ view: 'orders', over: '1441' }, { view: 'orders', over: '-1' }, { view: 'orders', over: '1.5' }, { view: 'orders', over: '' }, { view: 'orders', stage: 'door' }, { view: 'summary', stage: 'kitchen' },
      { view: 'groups', over: '5' }, { view: 'summary', cursor }, { view: 'orders', cursor: 'x' }, { view: 'orders', cursor: encodeCursor(['1e3', '00000000-0000-4000-8000-000000000001']) },
      { view: 'orders', cursor: encodeCursor(['12', 'not-an-id']) }, { view: 'list' }, {}, { view: 'summary', order_type: 'ALL' }, { view: 'summary', customer: 'x' }]) {
      expect([bad, timingQuerySchema.safeParse({ ...day, ...bad }).success]).toEqual([bad, false]);
    }
    expect(timingQuerySchema.safeParse({ view: 'summary', from: '2026-12-01', to: '2026-12-31' }).success).toBe(true);
    expect(timingQuerySchema.safeParse({ view: 'summary', from: '2026-12-01', to: '2027-01-01' }).success).toBe(false);
    expect(timingExportQuerySchema.safeParse({ ...day, view: 'orders', cursor }).success).toBe(false);
    expect(timingExportQuerySchema.safeParse({ ...day, view: 'orders', stage: 'wait', over: '3' }).success).toBe(true);
  });
  it('waiters take the range only; Item sale takes a waiter or "none"', () => {
    expect(waitersQuerySchema.safeParse(day).success).toBe(true);
    expect(waitersQuerySchema.safeParse({ ...day, order_type: 'DINE_IN' }).success).toBe(false);
    for (const waiter_id of ['none', '00000000-0000-4000-8000-000000000001']) expect(itemsQuerySchema.parse({ ...day, view: 'item', waiter_id }).waiter_id).toBe(waiter_id);
    for (const waiter_id of ['', 'NONE', 'all', '1']) expect(itemsQuerySchema.safeParse({ ...day, view: 'item', waiter_id }).success).toBe(false);
    expect(itemsQuerySchema.parse({ ...day, view: 'item' }).waiter_id).toBeUndefined();
  });
});

describe('the limits (T-5, T-9)', () => {
  it('the setting: 5 to 240, never empty; no key means no change; the kitchen limit as before', () => {
    for (const value of [5, 40, 240]) expect(settingsSchema.parse({ delivery_limit_minutes: value })).toEqual({ delivery_limit_minutes: value });
    for (const value of [null, 4, 241, 2.5, '40', 0, -5, true, {}]) expect([value, settingsSchema.safeParse({ delivery_limit_minutes: value }).success]).toEqual([value, false]);
    expect(settingsSchema.safeParse({}).success).toBe(false);
    expect(settingsSchema.safeParse({ delivery_limit_minutes: 40, other: 1 }).success).toBe(false);
    expect(settingsSchema.safeParse({ late_after_minutes: null }).success).toBe(false);
    expect(settingsSchema.parse({ late_after_minutes: 1 })).toEqual({ late_after_minutes: 1 });
  });
  it('which limit judges a stage: the setting\'s; wait and road have none; before the first save the columns\' start values', () => {
    expect((['kitchen', 'wait', 'road', 'total'] as const).map(stage => limitOf(stage, { kitchen_minutes: 12, delivery_minutes: 35 }))).toEqual([12, null, null, 35]);
    expect(SETTINGS_AT_START).toEqual({ late_after_minutes: 15, car_service_enabled: false, delivery_limit_minutes: 40 });
    const migration = readFileSync(new URL('../../migrations/202612310670_pos_delivery_time_limit.sql', import.meta.url), 'utf8');
    expect(migration).toContain(`delivery_limit_minutes smallint NOT NULL DEFAULT ${SETTINGS_AT_START.delivery_limit_minutes}\n`);
  });
});

describe('the files', () => {
  const head = {
    from: '2026-12-20', to: '2026-12-20', order_type: null, days: 1, orders: 3, limits: { kitchen_minutes: 15, delivery_minutes: 40 }, not_ready: { orders: 1, of: 3 },
    not_delivered: { orders: 0, of: 1 }, server_time: '2026-12-20T10:00:00.000000Z',
  };
  const lines = (text: string) => text.replace(/^\ufeff/, '').trim().split(/\r?\n/);
  it('the summary: order types, bands, the limits and the two lines', () => {
    const report: TimingSummary = {
      view: 'summary', ...head, kitchen: { average: 12, orders: 2 }, door: { average: 38, orders: 1, within: 1, over: 0, longest: 38 },
      bands: { kitchen: [1, 1, 0, 0, 0, 0], door: [0, 0, 0, 1, 0, 0] },
      by_type: [{ order_type: 'DELIVERY', orders: 1, kitchen: 14, wait: 4, road: 20, total: 38, longest: 38 }], total: { orders: 3, kitchen: 12, wait: 3, road: 20, longest: 38 },
    };
    const out = lines(timingCsv(report));
    expect(out[0]).toBe('line,name,orders,of,kitchen,wait,road,total,longest');
    expect(out).toContain('ORDER_TYPE,DELIVERY,1,,14,4,20,38,38');
    expect(out).toContain('TOTAL,,3,,12,3,20,,38');
    expect(out).toContain('BAND_KITCHEN,0-10 min,1,2,,,,,');
    expect(out).toContain('BAND_DELIVERY,31-40 min,1,1,,,,,');
    expect(out).toContain('BAND_DELIVERY,over 50 min,0,1,,,,,');
    expect(out).toContain('WITHIN_LIMIT,,1,1,,,,,');
    expect(out).toContain('OVER_LIMIT,,0,1,,,,,');
    expect(out).toContain('LIMIT,kitchen_minutes,15,,,,,,');
    expect(out).toContain('LIMIT,delivery_minutes,40,,,,,,');
    expect(out).toContain('NOT_READY,Tayyar nahi dabaya,1,3,,,,,');
    expect(out.filter(x => x.startsWith('NOTE,'))).toHaveLength(3);
  });
  it('the groups and the list; a name that looks like a formula is written as text', () => {
    const delivery = { id: 'a', name: '=Gulberg', orders: 2, delivered: 1, kitchen: 10, wait: 2, road: 20, door: 32, within: 1, share: '100.0' };
    const groups: TimingGroups = {
      view: 'groups', ...head, departments: [{ department_id: 'd', name: 'Pizza', tickets: 4, timed: 3, average: 12, longest: 30, over: 1, share: '33.3' }],
      departments_total: { department_id: null, name: null, tickets: 4, timed: 3, average: 12, longest: 30, over: 1, share: '33.3' },
      areas: [delivery], riders: [{ ...delivery, id: null, name: null }], delivery_total: { ...delivery, id: null, name: null },
    };
    const out = lines(timingCsv(groups));
    expect(out).toContain('DEPARTMENT,Pizza,4,,,,,,,,,3,12,30,1,33.3');
    expect(out).toContain("AREA,'=Gulberg,2,,1,10,2,20,32,1,100.0,,,,,");
    expect(out).toContain('RIDER,,2,,1,,,20,32,1,100.0,,,,,');
    const list: TimingOrders = {
      view: 'orders', ...head, stage: 'total', over: 40, rows: [{ id: 'o', order_number: 142, token_no: 17, order_type: 'DELIVERY', written_at: '2026-12-20T15:12:00.000000Z', kitchen: 31, wait: 22, road: 43, total: 96, area: 'Gulberg', rider: 'Rider D', late_department: 'Pizza' }],
      next_cursor: null, listed: 1, timed: 1, share: '100.0', longest: null, slowest: null,
    };
    const rows = lines(timingCsv(list));
    expect(rows[0]).toBe('line,order_number,token,order_type,written_at,kitchen,wait,road,total,area,rider,late_department');
    expect(rows[1]).toBe('ORDER,142,17,DELIVERY,2026-12-20T15:12:00.000000Z,31,22,43,96,Gulberg,Rider D,Pizza');
    expect(rows.join('\n')).not.toMatch(/customer|phone|address/i);
  });
});
