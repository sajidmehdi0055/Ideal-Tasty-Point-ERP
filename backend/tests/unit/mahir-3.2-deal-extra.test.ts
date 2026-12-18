import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { buildCart, type MenuSnapshot } from '../../src/pos/domain/cart.js';
import { checkDealPartOptions, partOptions } from '../../src/pos/domain/deal-rules.js';
import { dealPartsSchema, priceChangesSchema, priceListQuerySchema } from '../../src/pos/domain/schemas.js';
import { dealValue, type BillState } from '../../src/pos/persistence/pos5-sql.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.2 without a database (docs/engineering/mahir-3.2-deal-wizard-contract.md D-3, D-4, D-6, 4): the
 * deal part input (options with extra amount, the old option_size_ids, FIXED refused, at most 999999), the cart price of
 * a deal part (the chosen option's extra per unit, quantity, several choices, MENU_CHANGED), a deal's value (discount
 * base) and the routes through Fastify inject with a fake repository.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DEPT = id(1);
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
      if (method === 'listPrices') return { rows: [], nextCursor: null };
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

const choice = (options: unknown) => ({ label: 'Drink', quantity: 2, kind: 'CHOICE', options });
const fixed = (options: unknown) => ({ label: 'Pizza', quantity: 1, kind: 'FIXED', options });

describe('deal part input (D-3)', () => {
  it('options carry an extra amount (normalised, 0 … 999999); option_size_ids still works (extra not given); strict', () => {
    const parsed = dealPartsSchema.parse({ parts: [choice([{ size_id: id(12), extra_price: '0' }, { size_id: id(13), extra_price: '99.5' }])] });
    expect(parsed.parts[0]!.options).toEqual([{ size_id: id(12), extra_price: '0.00' }, { size_id: id(13), extra_price: '99.50' }]);
    expect(partOptions(parsed.parts[0]!)).toEqual([{ size_id: id(12), extra_price: '0.00' }, { size_id: id(13), extra_price: '99.50' }]);
    const old = dealPartsSchema.parse({ parts: [{ label: 'Drink', quantity: 1, kind: 'CHOICE', option_size_ids: [id(12), id(13)] }] });
    expect(partOptions(old.parts[0]!)).toEqual([{ size_id: id(12), extra_price: null }, { size_id: id(13), extra_price: null }]);
    expect(dealPartsSchema.safeParse({ parts: [choice([{ size_id: id(12), extra_price: '999999' }, { size_id: id(13), extra_price: '0' }])] }).success).toBe(true);
    for (const extra of ['1000000', '999999.01', '-1', '1.234', 'abc', 100]) {
      expect({ extra, ok: dealPartsSchema.safeParse({ parts: [choice([{ size_id: id(12), extra_price: extra }, { size_id: id(13), extra_price: '0' }])] }).success })
        .toEqual({ extra, ok: false });
    }
    expect(dealPartsSchema.safeParse({ parts: [choice([{ size_id: id(12) }, { size_id: id(13), extra_price: '0' }])] }).success).toBe(false);
    expect(dealPartsSchema.safeParse({ parts: [choice([{ size_id: id(12), extra_price: '0', price: '1' }, { size_id: id(13), extra_price: '0' }])] }).success).toBe(false);
  });

  it('exactly one of options / option_size_ids (400 VALIDATION_ERROR); an extra above 0 only on a CHOICE part; then the option counts', () => {
    const issue = (parts: unknown[]) => {
      try {
        checkDealPartOptions(dealPartsSchema.parse({ parts }).parts);
        return null;
      } catch (error) {
        const e = error as { code?: string; issues?: { path: unknown[] }[] };
        return e.code ?? e.issues!.map(i => i.path.join('.'));
      }
    };
    expect(issue([{ label: 'x', quantity: 1, kind: 'FIXED' }])).toEqual(['parts.0.options']);
    expect(issue([{ label: 'x', quantity: 1, kind: 'FIXED', option_size_ids: [id(11)], options: [{ size_id: id(11), extra_price: '0' }] }]))
      .toEqual(['parts.0.options']);
    expect(issue([fixed([{ size_id: id(11), extra_price: '10' }])])).toEqual(['parts.0.options.0.extra_price']);
    expect(issue([fixed([{ size_id: id(11), extra_price: '0' }]), choice([{ size_id: id(12), extra_price: '50' }, { size_id: id(13), extra_price: '0' }])])).toBeNull();
    expect(issue([choice([{ size_id: id(12), extra_price: '50' }])])).toBe('DEAL_PART_OPTIONS_INVALID');
    expect(issue([choice([{ size_id: id(12), extra_price: '50' }, { size_id: id(12), extra_price: '0' }])])).toBe('DEAL_PART_OPTIONS_INVALID');
    expect(issue([fixed([{ size_id: id(11), extra_price: '0' }, { size_id: id(12), extra_price: '0' }])])).toBe('DEAL_PART_OPTIONS_INVALID');
  });

  it('prices: DEAL_OPTION is a target of the list and of a change (at most 999999); item_kind / category_id only for SIZE', () => {
    expect(priceListQuerySchema.parse({ target: 'DEAL_OPTION' })).toMatchObject({ target: 'DEAL_OPTION' });
    expect(priceListQuerySchema.safeParse({ target: 'DEAL_OPTION', category_id: id(5) }).success).toBe(false);
    const cursor = Buffer.from(JSON.stringify(['DEAL_OPTION', 'deal', id(30), 1, 0, id(40)])).toString('base64url');
    expect(priceListQuerySchema.safeParse({ target: 'DEAL_OPTION', cursor }).success).toBe(true);
    expect(priceListQuerySchema.safeParse({ target: 'SIZE', cursor }).success).toBe(false);
    const change = (price: string) => priceChangesSchema.safeParse({ changes: [{ target: 'DEAL_OPTION', id: id(40), price, expected_price: '0' }] }).success;
    expect([change('999999'), change('1000000'), change('50.5')]).toEqual([true, false, true]);
    expect(priceChangesSchema.safeParse({ changes: [{ target: 'SIZE', id: id(40), price: '1000000', expected_price: '0' }] }).success).toBe(true);
  });
});

describe('cart price of a deal part (D-4)', () => {
  const size = (n: number, item: number, price: string) => ({
    size_id: id(n), item_id: id(item), kind: 'ITEM' as const, item_name: `Item ${item}`, item_name_ur: null, size_name: 'Regular', size_name_ur: null,
    price, size_active: true, item_active: true, item_available: true, department_id: DEPT, department_active: true,
  });
  const menu = (extra7up = '50.00'): MenuSnapshot => ({
    version: '9',
    sizes: new Map([[id(11), size(11, 21, '1200')], [id(12), size(12, 22, '100')], [id(13), size(13, 23, '100')]]),
    deals: new Map([[id(30), { item_id: id(30), kind: 'DEAL', name: 'Deal', name_ur: null, active: true, available: true,
      size: { id: id(31), name: 'Regular', name_ur: null, price: '2000.00', active: true } }]]),
    parts: new Map([[id(30), [
      { id: id(41), deal_item_id: id(30), label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [id(11)], option_extra_prices: ['0.00'] },
      { id: id(42), deal_item_id: id(30), label: 'Drink', quantity: 2, kind: 'CHOICE', option_size_ids: [id(12), id(13)], option_extra_prices: ['0.00', extra7up] },
    ]]]),
    addons: new Map([[id(51), { id: id(51), name: 'Ice', name_ur: null, price: '20.00', addon_group_id: id(50), offered_by: [id(23)] }]]),
    groupRules: new Map(),
    timings: new Map(),
    clock: { iso_day: 1, minute: 0 },
  });
  const deal = (quantity: number, parts: { part_id: string; size_id: string; quantity: number; addon_ids?: string[] }[], total: string) =>
    ({ kind: 'DEAL' as const, item_id: id(30), quantity, parts, expected_line_total: total });

  it('2 deals, drinks 3 × Pepsi (0) + 1 × 7up (+50) with ice (+20): the 7up line is 50 a unit, (50 + 20) × 1; total 4000 + 70', () => {
    const built = buildCart([deal(2, [
      { part_id: id(41), size_id: id(11), quantity: 2 }, { part_id: id(42), size_id: id(12), quantity: 3 },
      { part_id: id(42), size_id: id(13), quantity: 1, addon_ids: [id(51)] },
    ], '4070.00')], menu(), { expectedTotal: '4070.00', totalField: 'expected_total' });
    expect(built.total).toBe('4070.00');
    expect(built.lines.map(l => [l.kind, l.unit_price, l.addons_unit_total, l.quantity, l.line_total])).toEqual([
      ['DEAL', '2000.00', '0.00', 2, '4000.00'], ['DEAL_PART', '0.00', '0.00', 2, '0.00'], ['DEAL_PART', '0.00', '0.00', 3, '0.00'],
      ['DEAL_PART', '50.00', '20.00', 1, '70.00'],
    ]);
  });

  it('the extra is per unit: 2 × 7up in one deal = +100; extra 0 changes nothing (today\'s totals)', () => {
    const two = buildCart([deal(1, [{ part_id: id(41), size_id: id(11), quantity: 1 }, { part_id: id(42), size_id: id(13), quantity: 2 }], '2100.00')],
      menu(), { expectedTotal: '2100.00', totalField: 'expected_total' });
    expect(two.lines[2]).toMatchObject({ unit_price: '50.00', line_total: '100.00' });
    const none = buildCart([deal(1, [{ part_id: id(41), size_id: id(11), quantity: 1 }, { part_id: id(42), size_id: id(13), quantity: 2 }], '2000.00')],
      menu('0.00'), { expectedTotal: '2000.00', totalField: 'expected_total' });
    expect(none.lines.map(l => l.unit_price)).toEqual(['2000.00', '0.00', '0.00']);
  });

  it('a screen that showed the old extra: 409 MENU_CHANGED with the line and the total of now', () => {
    const lines = [deal(1, [{ part_id: id(41), size_id: id(11), quantity: 1 }, { part_id: id(42), size_id: id(13), quantity: 2 }], '2100.00')];
    let error: unknown;
    try {
      buildCart(lines, menu('75.00'), { expectedTotal: '2100.00', totalField: 'expected_total' });
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({ code: 'MENU_CHANGED',
      details: { menu_version: '9', expected_total: '2100.00', total: '2150.00', lines: [{ line_index: 0, expected_line_total: '2100.00', line_total: '2150.00' }] } });
  });
});

describe('a deal\'s value (D-6: discount base)', () => {
  it('the deal line total and its parts\' extras × quantity; since 3.3a (PKQ-115) the parts\' add-ons too', () => {
    const line = (lineId: string, kind: 'DEAL' | 'DEAL_PART' | 'ITEM', parent: string | null, quantity: number, unitPrice: string, lineTotal: string) => ({
      id: lineId, kind, parent_line_id: parent, quantity, cancelled: 0, unit: unitPrice, unit_price: unitPrice, line_total: lineTotal, status: null,
      ready_seq: 0, ticket_id: null, department_id: null, menu_item_id: id(1), menu_item_size_id: id(2), line_no: 1,
    });
    const state = { itemsTotal: '0', cancelled: '0', delivery: '0', tax: null, discounts: [], lines: [
      line('d', 'DEAL', null, 2, '2000.00', '4000.00'), { ...line('p1', 'DEAL_PART', 'd', 3, '0.00', '60.00'), unit: '20.00' },
      line('p2', 'DEAL_PART', 'd', 1, '50.00', '50.00'), line('x', 'DEAL', null, 1, '900.00', '900.00'), line('p3', 'DEAL_PART', 'x', 2, '25.00', '50.00'),
    ] } as BillState;
    expect(dealValue(state, state.lines[0]!)).toBe(411_000n);   // 4000 + p1 (0 + add-ons 20) × 3 + p2 50 × 1
    expect(dealValue(state, state.lines[3]!)).toBe(95_000n);
  });
});

describe('routes (D-3)', () => {
  const body = { parts: [choice([{ size_id: id(12), extra_price: '0' }, { size_id: id(13), extra_price: '50' }])] };

  it('PUT deal-parts: menu.manage (403 without); a FIXED extra -> 400 VALIDATION_ERROR before the repository; the parsed options go on', async () => {
    const none = setup(ctx('MANAGER', ['menu.view']));
    expect((await none.app.inject({ method: 'PUT', url: `/api/pos/menu/items/${id(30)}/deal-parts`, payload: body })).statusCode).toBe(403);
    const { app, calls } = setup(ctx('MANAGER', ['menu.view', 'menu.manage']));
    const bad = await app.inject({ method: 'PUT', url: `/api/pos/menu/items/${id(30)}/deal-parts`, payload: { parts: [fixed([{ size_id: id(11), extra_price: '5' }])] } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(calls.filter(c => c.method === 'setDealParts')).toHaveLength(0);
    const ok = await app.inject({ method: 'PUT', url: `/api/pos/menu/items/${id(30)}/deal-parts`, payload: body });
    expect(ok.statusCode).toBe(200);
    const call = calls.find(c => c.method === 'setDealParts')!;
    expect((call.args[1] as { options: unknown }[])[0]!.options).toEqual([{ size_id: id(12), extra_price: '0.00' }, { size_id: id(13), extra_price: '50.00' }]);
  });

  it('POST a deal with extras needs menu.manage and menu.price (as every price); GET prices target=DEAL_OPTION is menu.view', async () => {
    const deal = { kind: 'DEAL', name: 'Deal', category_id: id(5), price: '2000', ...body };
    const noPrice = setup(ctx('MANAGER', ['menu.view', 'menu.manage']));
    expect((await noPrice.app.inject({ method: 'POST', url: '/api/pos/menu/items', payload: deal })).statusCode).toBe(403);
    const both = setup(ctx('MANAGER', ['menu.view', 'menu.manage', 'menu.price']));
    expect((await both.app.inject({ method: 'POST', url: '/api/pos/menu/items', payload: deal })).statusCode).toBe(201);
    const view = setup(ctx('MANAGER', ['menu.view']));
    const list = await view.app.inject({ method: 'GET', url: '/api/pos/menu/prices?target=DEAL_OPTION' });
    expect(list.statusCode).toBe(200);
    expect(view.calls.find(c => c.method === 'listPrices')!.args[0]).toMatchObject({ target: 'DEAL_OPTION' });
  });
});
