import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { AppError } from '../../src/errors.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { buildCart, sellingPrice, type MenuSnapshot } from '../../src/pos/domain/cart.js';
import { AUDIT_TYPES_OF, describeAudit, menuChangesQuerySchema } from '../../src/pos/domain/menu-changes.js';
import {
  priceGroupCreateSchema, priceGroupPatchSchema, priceGroupPricesSchema, sameGroupPrice, sortOrderTypes, takenOrderTypes,
} from '../../src/pos/domain/price-groups.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.6b without a database (docs/engineering/mahir-3.6b-price-groups-contract.md 1, 3, 4, 5): the
 * group and group-price bodies, the G-3 overlap rule, THE selling price rule of the server's cart (group price for the
 * order type, empty = normal; add-ons and deal extras normal), the PRICE_GROUP rows of the 3.5 list, and the five
 * routes through Fastify inject with a fake repository (permission first, then the body, then the repository).
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DEPT = id(99);
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], permissions?: string[]): AuthContext => {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return permissions ? { ...base, permissions: new Set(permissions) } : base;
};

function setup(auth: AuthContext) {
  const calls: { method: string; args: unknown[] }[] = [];
  const repo = new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
      calls.push({ method, args });
      if (method === 'menuVersion') return '7';
      if (method === 'listPriceGroups') return [];
      if (method === 'priceGroupGrid') return { groups: [], rows: [], truncated: false };
      if (method === 'savePriceGroupPrices') return { value: { menu_version: '', changed: [], unchanged: [] }, menuVersion: '8' };
      return { value: { id: id(1) }, menuVersion: '8' };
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

describe('schemas (P-2, P-3, P-5)', () => {
  it('a group: name tidied, Urdu empty -> null, order types once each and sorted as the database stores them; strict', () => {
    expect(priceGroupCreateSchema.parse({ name: '  Delivery ', name_ur: '', order_types: ['MARKET_DELIVERY', 'DELIVERY'] }))
      .toEqual({ name: 'Delivery', name_ur: null, order_types: ['DELIVERY', 'MARKET_DELIVERY'] });
    expect(priceGroupCreateSchema.parse({ name: 'App', order_types: [] }).order_types).toEqual([]);
    for (const bad of [{ name: 'X', order_types: ['DELIVERY', 'DELIVERY'] }, { name: 'X', order_types: ['PICKUP'] }, { name: '', order_types: [] },
      { name: 'X' }, { name: 'X', order_types: [], extra: 1 }, { name: 'x'.repeat(41), order_types: [] }]) {
      expect(priceGroupCreateSchema.safeParse(bad).success).toBe(false);
    }
    expect(priceGroupPatchSchema.safeParse({}).success).toBe(false);
    expect(priceGroupPatchSchema.parse({ active: false })).toEqual({ active: false });
    expect(sortOrderTypes(['TAKEAWAY', 'CAR_SERVICE', 'DINE_IN'])).toEqual(['CAR_SERVICE', 'DINE_IN', 'TAKEAWAY']);
  });

  it('group prices: a price or null (empty) with the shown value; each group + size once; 1 … 500', () => {
    const change = (extra: object = {}) => ({ group_id: id(1), size_id: id(2), price: '1300', expected_price: null, ...extra });
    expect(priceGroupPricesSchema.parse({ changes: [change()] }).changes[0]).toEqual({ group_id: id(1), size_id: id(2), price: '1300.00', expected_price: null });
    expect(priceGroupPricesSchema.parse({ changes: [change({ price: null, expected_price: '1300' })] }).changes[0]!.expected_price).toBe('1300.00');
    for (const bad of [{ changes: [] }, { changes: [change(), change()] }, { changes: [change({ price: '-1' })] }, { changes: [change({ price: '' })] },
      { changes: [change({ expected_price: undefined })] }, { changes: Array.from({ length: 501 }, (_, n) => change({ size_id: id(1000 + n) })) }]) {
      expect(priceGroupPricesSchema.safeParse(bad).success).toBe(false);
    }
    expect([sameGroupPrice('1300', '1300.00'), sameGroupPrice(null, null), sameGroupPrice(null, '0'), sameGroupPrice('1', '1.01')]).toEqual([true, true, false, false]);
  });

  it('G-3: the types already in another ACTIVE group, with that group', () => {
    const others = [{ id: id(1), name: 'Off', order_types: ['DELIVERY' as const], active: false },
      { id: id(2), name: 'Delivery', order_types: ['DELIVERY' as const, 'MARKET_DELIVERY' as const], active: true }];
    expect(takenOrderTypes(['TAKEAWAY'], others)).toBeNull();
    expect(takenOrderTypes(['DELIVERY', 'TAKEAWAY'], others)).toEqual({ order_types: ['DELIVERY'], group: { id: id(2), name: 'Delivery' } });
  });
});

describe('THE selling price (S-2): group price for the order type, empty = normal', () => {
  it('sellingPrice: the group price when the menu read gave one, else the size price', () => {
    expect(sellingPrice({ price: '1200.00', group_price: '1300.00' })).toBe('1300.00');
    expect(sellingPrice({ price: '1200.00', group_price: null })).toBe('1200.00');
    expect(sellingPrice({ price: '1200.00' })).toBe('1200.00');
  });

  const size = (n: number, price: string, groupPrice: string | null = null) => ({
    size_id: id(n), item_id: id(20 + n), kind: 'ITEM' as const, item_name: `Item ${n}`, item_name_ur: null, size_name: 'Regular', size_name_ur: null,
    price, size_active: true, item_active: true, item_available: true, department_id: DEPT, department_active: true, group_price: groupPrice,
  });
  const menu = (grouped: boolean): MenuSnapshot => ({
    version: '9',
    sizes: new Map([[id(11), size(11, '1200', grouped ? '1300.00' : null)], [id(12), size(12, '100')], [id(13), size(13, '100')]]),
    deals: new Map([[id(30), { item_id: id(30), kind: 'DEAL', name: 'Deal', name_ur: null, active: true, available: true,
      size: { id: id(31), name: 'Regular', name_ur: null, price: '2000.00', active: true, group_price: grouped ? '2200.00' : null } }]]),
    parts: new Map([[id(30), [
      { id: id(41), deal_item_id: id(30), label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [id(11)], option_extra_prices: ['0.00'] },
      { id: id(42), deal_item_id: id(30), label: 'Drink', quantity: 1, kind: 'CHOICE', option_size_ids: [id(12), id(13)], option_extra_prices: ['0.00', '50.00'] },
    ]]]),
    addons: new Map([[id(51), { id: id(51), name: 'Cheese', name_ur: null, price: '150.00', addon_group_id: id(50), offered_by: [id(31)] }]]),
    groupRules: new Map(),
    timings: new Map(),
    clock: { iso_day: 1, minute: 0 },
  });
  const lines = (item: string, deal: string) => [
    { kind: 'ITEM' as const, size_id: id(11), quantity: 2, addon_ids: [id(51)], expected_line_total: item },
    { kind: 'DEAL' as const, item_id: id(30), quantity: 1, expected_line_total: deal,
      parts: [{ part_id: id(41), size_id: id(11), quantity: 1 }, { part_id: id(42), size_id: id(13), quantity: 1 }] },
  ];

  it('grouped: item (1300 + cheese 150) × 2 and deal 2200 + its 7up extra 50 (add-on and extra stay normal)', () => {
    const built = buildCart(lines('2900.00', '2250.00'), menu(true), { expectedTotal: '5150.00', totalField: 'expected_total' });
    expect(built.lines.map(l => [l.kind, l.unit_price, l.addons_unit_total, l.line_total])).toEqual([
      ['ITEM', '1300.00', '150.00', '2900.00'], ['DEAL', '2200.00', '0.00', '2200.00'], ['DEAL_PART', '0.00', '0.00', '0.00'], ['DEAL_PART', '50.00', '0.00', '50.00'],
    ]);
  });

  it('no group price: the normal price; a screen that showed the normal price for a grouped type gets MENU_CHANGED with the totals of now', () => {
    expect(buildCart(lines('2700.00', '2050.00'), menu(false), { expectedTotal: '4750.00', totalField: 'expected_total' }).total).toBe('4750.00');
    let error: unknown;
    try {
      buildCart(lines('2700.00', '2050.00'), menu(true), { expectedTotal: '4750.00', totalField: 'expected_total' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('MENU_CHANGED');
    expect((error as AppError).details).toMatchObject({ total: '5150.00', lines: [
      { line_index: 0, expected_line_total: '2700.00', line_total: '2900.00' }, { line_index: 1, expected_line_total: '2050.00', line_total: '2250.00' },
    ] });
  });
});

describe('"Menu changes" (contract 5)', () => {
  it('PRICE_GROUP is a type of its own; an update lists its changed fields, not undoable', () => {
    expect(AUDIT_TYPES_OF.PRICE_GROUP).toEqual(['PRICE_GROUP']);
    expect(menuChangesQuerySchema.parse({ type: 'PRICE_GROUP' }).type).toBe('PRICE_GROUP');
    const before = { name: 'Delivery', name_ur: null, order_types: ['DELIVERY'], sort_order: 0, active: true };
    expect(describeAudit({ entity_type: 'PRICE_GROUP', action: 'UPDATE', before, after: { ...before, active: false, order_types: [] } })).toEqual({
      changes: [{ field: 'order_types', old: ['DELIVERY'], new: [] }, { field: 'active', old: true, new: false }], count: null, group: null, reason: 'PRICE_GROUP',
    });
    expect(describeAudit({ entity_type: 'PRICE_GROUP', action: 'CREATE', before: null, after: before }).reason).toBe('CREATE');
  });
});

describe('routes (P-1 – P-5)', () => {
  it('reads: menu.view (403 before any read), X-Menu-Version, the grid query checked before the repository', async () => {
    const none = setup(ctx('STORE_KEEPER', []));
    expect((await none.app.inject({ method: 'GET', url: '/api/pos/menu/price-groups' })).statusCode).toBe(403);
    expect((await none.app.inject({ method: 'GET', url: '/api/pos/menu/price-groups/grid' })).statusCode).toBe(403);
    expect(none.calls).toEqual([]);
    const cashier = setup(ctx('CASHIER', ['menu.view']));
    const list = await cashier.app.inject({ method: 'GET', url: '/api/pos/menu/price-groups' });
    expect([list.statusCode, list.headers['x-menu-version'], list.json()]).toEqual([200, '7', { rows: [] }]);
    expect((await cashier.app.inject({ method: 'GET', url: '/api/pos/menu/price-groups/grid?x=1' })).statusCode).toBe(400);
    const grid = await cashier.app.inject({ method: 'GET', url: `/api/pos/menu/price-groups/grid?kind=ITEM&category_id=${id(3)}` });
    expect(grid.statusCode).toBe(200);
    expect(cashier.calls.find(c => c.method === 'priceGroupGrid')!.args[0]).toEqual({ kind: 'ITEM', category_id: id(3) });
  });

  it('writes: menu.price first (403 even for a bad body), then the body (400), then the repository', async () => {
    const noPrice = setup(ctx('MANAGER', ['menu.view', 'menu.manage']));
    for (const [method, url] of [['POST', '/api/pos/menu/price-groups'], ['PATCH', `/api/pos/menu/price-groups/${id(1)}`],
      ['PUT', '/api/pos/menu/price-groups/prices']] as const) {
      expect((await noPrice.app.inject({ method, url, payload: { bad: true } })).statusCode).toBe(403);
    }
    expect(noPrice.calls).toEqual([]);
    // PKQ-109 design: "Price group sirf Owner banayega" — a Manager holding menu.price is still refused (403 before 400).
    const manager = setup(ctx('MANAGER', ['menu.view', 'menu.manage', 'menu.price']));
    for (const [method, url, payload] of [
      ['POST', '/api/pos/menu/price-groups', { name: 'Delivery', order_types: ['DELIVERY'] }],
      ['POST', '/api/pos/menu/price-groups', { bad: true }],
      ['PATCH', `/api/pos/menu/price-groups/${id(1)}`, { active: false }],
      ['PATCH', `/api/pos/menu/price-groups/${id(1)}`, { order_types: ['TAKEAWAY'] }],
      ['PUT', '/api/pos/menu/price-groups/prices', { changes: [{ group_id: id(1), size_id: id(2), price: '5', expected_price: null }] }],
    ] as const) {
      const answer = await manager.app.inject({ method, url, payload });
      expect([answer.statusCode, answer.json().error]).toEqual([403, 'FORBIDDEN']);
    }
    expect(manager.calls).toEqual([]);
    const owner = setup(ctx('OWNER'));
    expect((await owner.app.inject({ method: 'POST', url: '/api/pos/menu/price-groups', payload: { name: 'X' } })).statusCode).toBe(400);
    expect((await owner.app.inject({ method: 'PATCH', url: '/api/pos/menu/price-groups/nope', payload: { active: false } })).statusCode).toBe(400);
    const created = await owner.app.inject({ method: 'POST', url: '/api/pos/menu/price-groups', payload: { name: 'Delivery', order_types: ['DELIVERY'] } });
    expect([created.statusCode, created.headers['x-menu-version']]).toEqual([201, '8']);
    const saved = await owner.app.inject({ method: 'PUT', url: '/api/pos/menu/price-groups/prices',
      payload: { changes: [{ group_id: id(1), size_id: id(2), price: null, expected_price: '10' }] } });
    expect([saved.statusCode, saved.json().menu_version]).toEqual([200, '8']);
    expect(owner.calls.find(c => c.method === 'savePriceGroupPrices')!.args[0]).toEqual({
      changes: [{ group_id: id(1), size_id: id(2), price: null, expected_price: '10.00' }] });
  });
});

describe('Mahir 3.6c (PKQ-135): add-on prices in price groups', () => {
  it('P-5 body: each change names exactly one of size_id / addon_id; each group + add-on once', () => {
    const change = (extra: object = {}) => ({ group_id: id(1), addon_id: id(5), price: '180', expected_price: null, ...extra });
    expect(priceGroupPricesSchema.parse({ changes: [change()] }).changes[0]).toEqual({ group_id: id(1), addon_id: id(5), price: '180.00', expected_price: null });
    // A size and an add-on with the same id are two targets.
    expect(priceGroupPricesSchema.safeParse({ changes: [change(), { group_id: id(1), size_id: id(5), price: '1', expected_price: null }] }).success).toBe(true);
    for (const bad of [{ changes: [change(), change()] }, { changes: [change({ size_id: id(2) })] },
      { changes: [{ group_id: id(1), price: '1', expected_price: null }] }, { changes: [change({ addon_id: 'nope' })] }]) {
      expect(priceGroupPricesSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('the cart: an add-on at its group price for the order type (item lines and deal parts), else its normal price; extras stay normal', () => {
    const size = (n: number, price: string) => ({
      size_id: id(n), item_id: id(20 + n), kind: 'ITEM' as const, item_name: `Item ${n}`, item_name_ur: null, size_name: 'Regular', size_name_ur: null,
      price, size_active: true, item_active: true, item_available: true, department_id: DEPT, department_active: true,
    });
    const menu = (addonGroupPrice: string | null): MenuSnapshot => ({
      version: '9',
      sizes: new Map([[id(11), size(11, '1200')], [id(12), size(12, '100')]]),
      deals: new Map([[id(30), { item_id: id(30), kind: 'DEAL', name: 'Deal', name_ur: null, active: true, available: true,
        size: { id: id(31), name: 'Regular', name_ur: null, price: '2000.00', active: true } }]]),
      parts: new Map([[id(30), [
        { id: id(41), deal_item_id: id(30), label: 'Pizza', quantity: 1, kind: 'CHOICE', option_size_ids: [id(11)], option_extra_prices: ['50.00'] },
      ]]]),
      addons: new Map([[id(51), { id: id(51), name: 'Cheese', name_ur: null, price: '150.00', addon_group_id: id(50), offered_by: [id(31)], group_price: addonGroupPrice }]]),
      groupRules: new Map(),
      timings: new Map(),
      clock: { iso_day: 1, minute: 0 },
    });
    const lines = (item: string, deal: string) => [
      { kind: 'ITEM' as const, size_id: id(11), quantity: 2, addon_ids: [id(51)], expected_line_total: item },
      { kind: 'DEAL' as const, item_id: id(30), quantity: 1, expected_line_total: deal,
        parts: [{ part_id: id(41), size_id: id(11), quantity: 1, addon_ids: [id(51)] }] },
    ];
    const grouped = buildCart(lines('2760.00', '2230.00'), menu('180.00'), { expectedTotal: '4990.00', totalField: 'expected_total' });
    expect(grouped.lines.map(l => [l.kind, l.unit_price, l.addons_unit_total, l.line_total, l.addons.map(a => a.unit_price)])).toEqual([
      ['ITEM', '1200.00', '180.00', '2760.00', ['180.00']], ['DEAL', '2000.00', '0.00', '2000.00', []], ['DEAL_PART', '50.00', '180.00', '230.00', ['180.00']],
    ]);
    expect(buildCart(lines('2700.00', '2200.00'), menu(null), { expectedTotal: '4900.00', totalField: 'expected_total' }).total).toBe('4900.00');
    expect(() => buildCart(lines('2700.00', '2200.00'), menu('180.00'), { expectedTotal: '4900.00', totalField: 'expected_total' }))
      .toThrow(expect.objectContaining({ code: 'MENU_CHANGED' }));
  });

  it('P-5 with an add-on: Owner only — a Manager holding menu.price gets 403 and the repository is not called; the Owner\'s body reaches it', async () => {
    const payload = { changes: [{ group_id: id(1), addon_id: id(5), price: '180', expected_price: null }] };
    const manager = setup(ctx('MANAGER', ['menu.view', 'menu.manage', 'menu.price']));
    const refused = await manager.app.inject({ method: 'PUT', url: '/api/pos/menu/price-groups/prices', payload });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(manager.calls).toEqual([]);
    const owner = setup(ctx('OWNER'));
    expect((await owner.app.inject({ method: 'PUT', url: '/api/pos/menu/price-groups/prices', payload })).statusCode).toBe(200);
    expect(owner.calls.find(c => c.method === 'savePriceGroupPrices')!.args[0]).toEqual({
      changes: [{ group_id: id(1), addon_id: id(5), price: '180.00', expected_price: null }] });
  });
});
