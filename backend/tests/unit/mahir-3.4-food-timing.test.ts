import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { AppError } from '../../src/errors.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { buildCart, type MenuSnapshot } from '../../src/pos/domain/cart.js';
import { createOrderSchema } from '../../src/pos/domain/order-schemas.js';
import { categoryCreateSchema, categoryPatchSchema, createMenuItemSchema, itemPatchSchema } from '../../src/pos/domain/schemas.js';
import { isWithinTiming, maskFromDays, sellTimingSchema, type LocalClock, type SellTiming } from '../../src/pos/domain/timing.js';
import { timingValues, toTiming } from '../../src/pos/persistence/menu-timing.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.4 without a database (docs/engineering/mahir-3.4-food-timing-contract.md D-1 – D-8): the window
 * (same day, crossing midnight incl. Sunday -> Monday, whole day, start inclusive / end exclusive), the timing input, the
 * cart check (outside -> 409, within, override with / without permission, a deal follows its own timing and not its
 * parts', order of the checks, the audit mark) and the setup routes through Fastify inject with a fake repository.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DEPT = id(1);
const MON = 1, TUE = 2, FRI = 5, SAT = 6, SUN = 7;
const at = (isoDay: number, hhmm: string): LocalClock => ({ iso_day: isoDay, minute: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) });
const ALL = [1, 2, 3, 4, 5, 6, 7];
const nashta: SellTiming = { days: ALL, from: '07:00', to: '11:30' };

describe('the window (D-3)', () => {
  it('same day: from inclusive, to exclusive, on the chosen days only', () => {
    const t: SellTiming = { days: [MON, TUE], from: '07:00', to: '11:30' };
    expect([at(MON, '06:59'), at(MON, '07:00'), at(MON, '11:29'), at(MON, '11:30'), at(TUE, '09:00'), at(FRI, '09:00')].map(c => isWithinTiming(t, c)))
      .toEqual([false, true, true, false, true, false]);
  });

  it('crossing midnight: belongs to its start day (Fri 22:00 – 02:00 = Friday night until Saturday 01:59)', () => {
    const t: SellTiming = { days: [FRI], from: '22:00', to: '02:00' };
    expect([at(FRI, '21:59'), at(FRI, '22:00'), at(FRI, '23:59'), at(SAT, '00:00'), at(SAT, '01:59'), at(SAT, '02:00'), at(SAT, '22:30'), at(FRI, '01:00')]
      .map(c => isWithinTiming(t, c))).toEqual([false, true, true, true, true, false, false, false]);
  });

  it('Sunday night into Monday morning wraps the week', () => {
    const t: SellTiming = { days: [SUN], from: '23:00', to: '01:00' };
    expect([at(SUN, '23:30'), at(MON, '00:30'), at(MON, '23:30'), at(SAT, '00:30')].map(c => isWithinTiming(t, c))).toEqual([true, true, false, false]);
  });

  it('from = to: the whole of each chosen day', () => {
    const friday: SellTiming = { days: [FRI], from: '00:00', to: '00:00' };
    expect([at(FRI, '00:00'), at(FRI, '23:59'), at(SAT, '00:00'), at(TUE, '12:00')].map(c => isWithinTiming(friday, c))).toEqual([true, true, false, false]);
  });
});

describe('the timing input (D-1, D-4)', () => {
  it('days 1 … 7 each once (sorted), HH:MM 24-hour, strict; null removes', () => {
    expect(sellTimingSchema.parse({ days: [7, 1, 3], from: '07:00', to: '23:59' })).toEqual({ days: [1, 3, 7], from: '07:00', to: '23:59' });
    expect(sellTimingSchema.parse(null)).toBeNull();
    const bad = [{ days: [], from: '07:00', to: '08:00' }, { days: [0], from: '07:00', to: '08:00' }, { days: [8], from: '07:00', to: '08:00' },
      { days: [1, 1], from: '07:00', to: '08:00' }, { days: [1.5], from: '07:00', to: '08:00' }, { days: [1], from: '7:00', to: '08:00' },
      { days: [1], from: '24:00', to: '08:00' }, { days: [1], from: '07:60', to: '08:00' }, { days: [1], from: '07:00:00', to: '08:00' },
      { days: [1], from: '07:00' }, { days: [1], from: '07:00', to: '08:00', branch_id: 'x' }, { days: '1', from: '07:00', to: '08:00' }];
    expect(bad.map(value => sellTimingSchema.safeParse(value).success)).toEqual(bad.map(() => false));
  });

  it('on category create / edit and item / deal create / edit; timing alone is an edit', () => {
    expect(categoryCreateSchema.parse({ name: 'Nashta', timing: nashta })).toMatchObject({ timing: nashta });
    expect(categoryPatchSchema.parse({ timing: null })).toEqual({ timing: null });
    expect(itemPatchSchema.parse({ timing: { days: [2, 1], from: '07:00', to: '11:30' } })).toEqual({ timing: { days: [1, 2], from: '07:00', to: '11:30' } });
    expect(createMenuItemSchema.parse({ kind: 'ITEM', name: 'Halwa Puri', category_id: id(2), department_id: DEPT, price: '300', timing: nashta }))
      .toMatchObject({ timing: nashta });
    expect(createMenuItemSchema.parse({ kind: 'DEAL', name: 'Nashta deal', category_id: id(2), price: '500', timing: nashta,
      parts: [{ label: 'P', quantity: 1, kind: 'FIXED', option_size_ids: [id(3)] }] })).toMatchObject({ timing: nashta });
  });

  it('the stored columns: Monday = bit 0; NULLs for none; a read keeps { days, from, to } order', () => {
    expect([maskFromDays([1]), maskFromDays([7]), maskFromDays(ALL), maskFromDays([1, 3, 5])]).toEqual([1, 64, 127, 21]);
    expect(timingValues(nashta)).toEqual([127, '07:00', '11:30']);
    expect(timingValues(null)).toEqual([null, null, null]);
    expect(Object.keys(toTiming({ to: '11:30', days: [1], from: '07:00' } as SellTiming)!)).toEqual(['days', 'from', 'to']);
  });

  it('an order line takes sell_outside_time: true only', () => {
    const order = (extra: object) => createOrderSchema.safeParse({ pos_counter_id: id(9), order_type: 'TAKEAWAY', menu_version: '1', expected_total: '300',
      lines: [{ kind: 'ITEM', size_id: id(11), quantity: 1, expected_line_total: '300', ...extra }] }).success;
    expect([order({}), order({ sell_outside_time: true }), order({ sell_outside_time: false }), order({ sell_outside_time: 'yes' })])
      .toEqual([true, true, false, false]);
  });
});

describe('the cart check (D-2, D-6, D-7)', () => {
  const size = (n: number, item: number, price: string) => ({
    size_id: id(n), item_id: id(item), kind: 'ITEM' as const, item_name: `Item ${item}`, item_name_ur: null, size_name: 'Regular', size_name_ur: null,
    price, size_active: true, item_active: true, item_available: true, department_id: DEPT, department_active: true,
  });
  /** Halwa Puri (item 21, size 11, 300) Nashta 07:00–11:30; Burger (item 22, size 12, 500) none; deal 30 (1000) = 1 Halwa Puri + 1 Burger. */
  const menu = (clock: LocalClock, timings: [number, SellTiming][] = [[21, nashta]]): MenuSnapshot => ({
    version: '9',
    sizes: new Map([[id(11), size(11, 21, '300.00')], [id(12), size(12, 22, '500.00')]]),
    deals: new Map([[id(30), { item_id: id(30), kind: 'DEAL', name: 'Deal', name_ur: null, active: true, available: true,
      size: { id: id(31), name: 'Regular', name_ur: null, price: '1000.00', active: true } }]]),
    parts: new Map([[id(30), [
      { id: id(41), deal_item_id: id(30), label: 'Puri', quantity: 1, kind: 'FIXED', option_size_ids: [id(11)], option_extra_prices: ['0.00'] },
      { id: id(42), deal_item_id: id(30), label: 'Burger', quantity: 1, kind: 'FIXED', option_size_ids: [id(12)], option_extra_prices: ['0.00'] },
    ]]]),
    addons: new Map(),
    groupRules: new Map(),
    timings: new Map(timings.map(([item, t]) => [id(item), t])),
    clock,
  });
  const puri = (extra: object = {}) => ({ kind: 'ITEM' as const, size_id: id(11), quantity: 1, expected_line_total: '300.00', ...extra });
  const burger = { kind: 'ITEM' as const, size_id: id(12), quantity: 1, expected_line_total: '500.00' };
  const deal = (extra: object = {}) => ({ kind: 'DEAL' as const, item_id: id(30), quantity: 1, expected_line_total: '1000.00',
    parts: [{ part_id: id(41), size_id: id(11), quantity: 1 }, { part_id: id(42), size_id: id(12), quantity: 1 }], ...extra });
  const total = (lines: readonly { expected_line_total: string }[]) => `${lines.reduce((n, l) => n + Number(l.expected_line_total), 0)}.00`;
  const run = (lines: Parameters<typeof buildCart>[0], m: MenuSnapshot, may = false) =>
    buildCart(lines, m, { expectedTotal: total(lines), totalField: 'expected_total' }, { maySellOutsideTime: may });
  const failure = (work: () => unknown) => {
    try {
      work();
    } catch (error) {
      if (error instanceof AppError) return [error.status, error.code, (error.details as { lines?: unknown } | undefined)?.lines];
      throw error;
    }
    return null;
  };

  it('within the window: sold as today, no mark', () => {
    const built = run([puri(), burger], menu(at(TUE, '09:00')));
    expect(built.total).toBe('800.00');
    expect(built.lines.some(l => l.sold_outside_time)).toBe(false);
  });

  it('outside: 409 ITEM_OUTSIDE_TIME with each line, its item and the timing; an untimed line is not listed', () => {
    expect(failure(() => run([burger, puri()], menu(at(TUE, '12:00')))))
      .toEqual([409, 'ITEM_OUTSIDE_TIME', [{ line_index: 1, menu_item_id: id(21), timing: nashta }]]);
  });

  it('override: with the permission the line is sold and marked; without it 403 FORBIDDEN, even within the window', () => {
    const built = run([puri({ sell_outside_time: true }), burger], menu(at(TUE, '12:00')), true);
    expect(built.lines.map(l => l.sold_outside_time ?? false)).toEqual([true, false]);
    expect(run([puri({ sell_outside_time: true })], menu(at(TUE, '09:00')), true).lines[0]!.sold_outside_time).toBeUndefined();
    expect(failure(() => run([puri({ sell_outside_time: true })], menu(at(TUE, '12:00')))))
      .toEqual([403, 'FORBIDDEN', undefined]);
    expect(failure(() => run([puri({ sell_outside_time: true })], menu(at(TUE, '09:00'))))?.[1]).toBe('FORBIDDEN');
    // The default access (no fourth argument) is no override.
    expect(() => buildCart([puri({ sell_outside_time: true })], menu(at(TUE, '12:00')), { expectedTotal: '300.00', totalField: 'expected_total' }))
      .toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  });

  it('a deal follows its own timing; its parts\' own timing is not checked inside it', () => {
    // The part item (Halwa Puri) is outside, the deal has no timing: sold.
    expect(run([deal()], menu(at(TUE, '12:00'))).total).toBe('1000.00');
    // The deal is outside its own timing: refused, overridable; the mark is on the DEAL line.
    const dinner: SellTiming = { days: ALL, from: '18:00', to: '23:00' };
    const m = menu(at(TUE, '12:00'), [[30, dinner]]);
    expect(failure(() => run([deal()], m))).toEqual([409, 'ITEM_OUTSIDE_TIME', [{ line_index: 0, menu_item_id: id(30), timing: dinner }]]);
    expect(run([deal({ sell_outside_time: true })], m, true).lines.map(l => [l.kind, l.sold_outside_time ?? false]))
      .toEqual([['DEAL', true], ['DEAL_PART', false], ['DEAL_PART', false]]);
  });

  it('order of checks: ITEM_NOT_AVAILABLE first, ITEM_OUTSIDE_TIME before the prices (MENU_CHANGED)', () => {
    const m = menu(at(TUE, '12:00'));
    m.sizes.set(id(12), { ...size(12, 22, '500.00'), item_available: false });
    expect(failure(() => run([puri(), burger], m))?.[1]).toBe('ITEM_NOT_AVAILABLE');
    expect(failure(() => buildCart([puri()], menu(at(TUE, '12:00')), { expectedTotal: '1.00', totalField: 'expected_total' }))?.[1]).toBe('ITEM_OUTSIDE_TIME');
  });
});

describe('setup routes (D-4)', () => {
  const ctx = (permissions: string[]): AuthContext =>
    ({ ...withRoleDefaults({ userId: 'u-1', role: 'MANAGER', branchId: 'branch-1' } as AuthContext), permissions: new Set(permissions) });
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  function setup(auth: AuthContext) {
    const calls: { method: string; args: unknown[] }[] = [];
    const repo = new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
        calls.push({ method, args });
        return { value: { id: id(30) }, menuVersion: '8' };
      }),
    }) as PosRepository;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockTransferRepository: unused as never, stockRepository: unused as never, goodsReceiptRepository: unused as never,
      purchaseOrderRepository: unused as never, posOrderRepository: unused as never, posRepository: repo, authProvider: async () => auth,
    });
    apps.push(app);
    return { app, calls };
  }

  it('PATCH item / category timing: menu.manage (403 without); bad timing 400 before the repository; the parsed timing goes on', async () => {
    const view = setup(ctx(['menu.view']));
    expect((await view.app.inject({ method: 'PATCH', url: `/api/pos/menu/items/${id(21)}`, payload: { timing: nashta } })).statusCode).toBe(403);
    expect(view.calls).toHaveLength(0);
    const { app, calls } = setup(ctx(['menu.view', 'menu.manage']));
    const bad = await app.inject({ method: 'PATCH', url: `/api/pos/menu/items/${id(21)}`, payload: { timing: { days: [1], from: '7', to: '8' } } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(calls).toHaveLength(0);
    const item = await app.inject({ method: 'PATCH', url: `/api/pos/menu/items/${id(21)}`, payload: { timing: { days: [3, 1], from: '07:00', to: '11:30' } } });
    expect([item.statusCode, item.headers['x-menu-version']]).toEqual([200, '8']);
    expect(calls.find(c => c.method === 'updateItem')!.args.slice(0, 2)).toEqual([id(21), { timing: { days: [1, 3], from: '07:00', to: '11:30' } }]);
    expect((await app.inject({ method: 'PATCH', url: `/api/pos/menu/categories/${id(2)}`, payload: { timing: null } })).statusCode).toBe(200);
    expect(calls.find(c => c.method === 'updateCategory')!.args.slice(0, 2)).toEqual([id(2), { timing: null }]);
    expect((await app.inject({ method: 'POST', url: '/api/pos/menu/categories', payload: { name: 'Nashta', timing: nashta } })).statusCode).toBe(201);
    expect(calls.find(c => c.method === 'createCategory')!.args[0]).toMatchObject({ timing: nashta });
  });
});
