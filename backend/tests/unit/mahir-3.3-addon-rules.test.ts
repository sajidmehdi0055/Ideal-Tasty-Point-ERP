import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { AppError } from '../../src/errors.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { buildCart, type MenuSnapshot } from '../../src/pos/domain/cart.js';
import { addonGroupCreateSchema, addonGroupPatchSchema, addonGroupStudioSchema } from '../../src/pos/domain/schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.3 without a database (docs/engineering/mahir-3.3-addons-studio-contract.md D-1 – D-3, 5): the
 * rule input on create / edit / studio Save (limits, max not below min, strict), the cart rule (per ITEM line and per
 * deal part choice: under min, over max, within, several groups, groups without a rule; order of the checks), and the
 * studio route through Fastify inject with a fake repository (permission, body checked before the repository).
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

describe('rule input (D-1, 5)', () => {
  it('create: min 0 … 9, max 1 … 20 or null, max not below min; both optional (today\'s 0 / no limit)', () => {
    const ok = (rule: object) => addonGroupCreateSchema.safeParse({ name: 'Sauce', ...rule }).success;
    expect([ok({}), ok({ min_select: 0 }), ok({ min_select: 9, max_select: 9 }), ok({ max_select: 20 }), ok({ max_select: null }), ok({ min_select: 1, max_select: 1 })])
      .toEqual([true, true, true, true, true, true]);
    expect([ok({ min_select: 10 }), ok({ min_select: -1 }), ok({ min_select: 1.5 }), ok({ max_select: 0 }), ok({ max_select: 21 }), ok({ min_select: 3, max_select: 2 }),
      ok({ min_select: '1' }), ok({ must_choose: true })]).toEqual([false, false, false, false, false, false, false, false]);
    const range = addonGroupCreateSchema.safeParse({ name: 'S', min_select: 3, max_select: 2 });
    expect(range.success ? null : range.error.issues[0]!.path).toEqual(['max_select']);
  });

  it('patch: the rule alone is an edit; max null clears the limit; max below a min given in the same patch is refused', () => {
    expect(addonGroupPatchSchema.parse({ min_select: 2 })).toEqual({ min_select: 2 });
    expect(addonGroupPatchSchema.parse({ max_select: null })).toEqual({ max_select: null });
    expect(addonGroupPatchSchema.safeParse({ min_select: 2, max_select: 1 }).success).toBe(false);
    expect(addonGroupPatchSchema.safeParse({}).success).toBe(false);
  });

  it('studio: rule and item_ids all required, ids each once, strict', () => {
    const body = { min_select: 1, max_select: null, item_ids: [id(21), id(22)] };
    expect(addonGroupStudioSchema.parse(body)).toEqual(body);
    expect(addonGroupStudioSchema.safeParse({ ...body, item_ids: [] }).success).toBe(true);
    for (const bad of [{ min_select: 1, item_ids: [] }, { max_select: null, item_ids: [] }, { min_select: 0, max_select: null },
      { ...body, item_ids: [id(21), id(21)] }, { ...body, item_ids: ['x'] }, { ...body, extra: 1 }, { ...body, min_select: 3, max_select: 2 }]) {
      expect({ bad, ok: addonGroupStudioSchema.safeParse(bad).success }).toEqual({ bad, ok: false });
    }
  });
});

describe('the cart rule (D-3: ADDON_RULE_BROKEN)', () => {
  const SAUCE = id(50);
  const DIP = id(60);
  const FREE = id(70);
  const size = (n: number, item: number, price: string) => ({
    size_id: id(n), item_id: id(item), kind: 'ITEM' as const, item_name: `Item ${item}`, item_name_ur: null, size_name: 'Regular', size_name_ur: null,
    price, size_active: true, item_active: true, item_available: true, department_id: DEPT, department_active: true,
  });
  const addon = (n: number, group: string, offeredBy: number[]) =>
    [id(n), { id: id(n), name: `A${n}`, name_ur: null, price: '10.00', addon_group_id: group, offered_by: offeredBy.map(id) }] as const;
  /** Burger (item 21) offers Sauce 1 … 2, Dip max 1 and Free (no rule); Pepsi (item 22) offers Sauce; the deal: Pizza fixed + Drink (Pepsi). */
  const menu = (): MenuSnapshot => ({
    version: '9',
    sizes: new Map([[id(11), size(11, 21, '850')], [id(12), size(12, 22, '100')], [id(13), size(13, 23, '1200')]]),
    deals: new Map([[id(30), { item_id: id(30), kind: 'DEAL', name: 'Deal', name_ur: null, active: true, available: true,
      size: { id: id(31), name: 'Regular', name_ur: null, price: '2000.00', active: true } }]]),
    parts: new Map([[id(30), [
      { id: id(41), deal_item_id: id(30), label: 'Pizza', quantity: 1, kind: 'FIXED', option_size_ids: [id(13)], option_extra_prices: ['0.00'] },
      { id: id(42), deal_item_id: id(30), label: 'Drink', quantity: 2, kind: 'FIXED', option_size_ids: [id(12)], option_extra_prices: ['0.00'] },
    ]]]),
    addons: new Map([addon(51, SAUCE, [21, 22]), addon(52, SAUCE, [21, 22]), addon(53, SAUCE, [21, 22]), addon(61, DIP, [21]), addon(62, DIP, [21]),
      addon(71, FREE, [21])]),
    groupRules: new Map([
      [id(21), [{ addon_group_id: SAUCE, min_select: 1, max_select: 2 }, { addon_group_id: DIP, min_select: 0, max_select: 1 }]],
      [id(22), [{ addon_group_id: SAUCE, min_select: 1, max_select: 2 }]],
    ]),
    timings: new Map(),
    clock: { iso_day: 1, minute: 0 },
  });
  const burger = (addons: number[], quantity = 1) =>
    ({ kind: 'ITEM' as const, size_id: id(11), quantity, addon_ids: addons.map(id), expected_line_total: `${(850 + 10 * addons.length) * quantity}.00` });
  const run = (lines: Parameters<typeof buildCart>[0], total: string) => buildCart(lines, menu(), { expectedTotal: total, totalField: 'expected_total' });
  const brokenOf = (work: () => unknown) => {
    try {
      work();
    } catch (error) {
      if (error instanceof AppError) return [error.status, error.code, (error.details as { lines: unknown }).lines];
      throw error;
    }
    return null;
  };

  it('within min … max (Free group never limits) -> built and charged as today', () => {
    const built = run([burger([51]), burger([51, 52, 61, 71], 2)], '2640.00');
    expect(built.total).toBe('2640.00');
    expect(built.lines[1]!.addons_unit_total).toBe('40.00');
  });

  it('under min, over max in each group, with the line, group, rule and chosen count', () => {
    expect(brokenOf(() => run([burger([]), burger([51, 52, 53]), burger([51, 61, 62])], '2670.00'))).toEqual([409, 'ADDON_RULE_BROKEN', [
      { line_index: 0, addon_group_id: SAUCE, min_select: 1, max_select: 2, chosen: 0 },
      { line_index: 1, addon_group_id: SAUCE, min_select: 1, max_select: 2, chosen: 3 },
      { line_index: 2, addon_group_id: DIP, min_select: 0, max_select: 1, chosen: 2 },
    ]]);
  });

  it('a deal part choice is checked per choice with its part_index', () => {
    const deal = (addons: number[][], total: string) => ({ kind: 'DEAL' as const, item_id: id(30), quantity: 1, expected_line_total: total, parts: [
      { part_id: id(41), size_id: id(13), quantity: 1 },
      ...addons.map(a => ({ part_id: id(42), size_id: id(12), quantity: 1, addon_ids: a.map(id) })),
    ] });
    expect(brokenOf(() => run([deal([[51], []], '2010.00')], '2010.00'))).toEqual([409, 'ADDON_RULE_BROKEN', [
      { line_index: 0, part_index: 2, addon_group_id: SAUCE, min_select: 1, max_select: 2, chosen: 0 },
    ]]);
    expect(run([deal([[51], [52, 53]], '2030.00')], '2030.00').total).toBe('2030.00');
  });

  it('checked after "not offered" and before MENU_CHANGED', () => {
    expect(brokenOf(() => run([{ ...burger([]), addon_ids: [id(99)] }], '850.00'))![1]).toBe('ITEM_NOT_AVAILABLE');
    expect(brokenOf(() => run([{ ...burger([]), expected_line_total: '1.00' }], '1.00'))![1]).toBe('ADDON_RULE_BROKEN');
  });

  it('an item without rules (no groupRules entry) takes any number, as today', () => {
    const plain: MenuSnapshot = { ...menu(), groupRules: new Map() };
    expect(buildCart([burger([])], plain, { expectedTotal: '850.00', totalField: 'expected_total' }).total).toBe('850.00');
  });
});

describe('studio route (D-2)', () => {
  const url = `/api/pos/menu/addon-groups/${id(50)}/studio`;
  const body = { min_select: 1, max_select: 2, item_ids: [id(21)] };

  it('PUT …/studio: menu.manage (403 without); a bad body is 400 before the repository; the parsed body goes on', async () => {
    const view = setup(ctx('MANAGER', ['menu.view']));
    expect((await view.app.inject({ method: 'PUT', url, payload: body })).statusCode).toBe(403);
    expect(view.calls.filter(c => c.method === 'saveAddonGroupStudio')).toHaveLength(0);
    const { app, calls } = setup(ctx('MANAGER', ['menu.view', 'menu.manage']));
    const bad = await app.inject({ method: 'PUT', url, payload: { ...body, max_select: 0 } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await app.inject({ method: 'PUT', url: '/api/pos/menu/addon-groups/nope/studio', payload: body })).statusCode).toBe(400);
    expect(calls.filter(c => c.method === 'saveAddonGroupStudio')).toHaveLength(0);
    const ok = await app.inject({ method: 'PUT', url, payload: body });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['x-menu-version']).toBe('8');
    expect(calls.find(c => c.method === 'saveAddonGroupStudio')!.args.slice(0, 2)).toEqual([id(50), body]);
  });

  it('PATCH and POST add-on groups pass the rule on (menu.manage)', async () => {
    const { app, calls } = setup(ctx('MANAGER', ['menu.view', 'menu.manage', 'menu.price']));
    expect((await app.inject({ method: 'PATCH', url: `/api/pos/menu/addon-groups/${id(50)}`, payload: { max_select: null } })).statusCode).toBe(200);
    expect(calls.find(c => c.method === 'updateAddonGroup')!.args[1]).toEqual({ max_select: null });
    expect((await app.inject({ method: 'POST', url: '/api/pos/menu/addon-groups', payload: { name: 'Sauce', min_select: 1, addons: [{ name: 'A', price: '10' }] } }))
      .statusCode).toBe(201);
    expect(calls.find(c => c.method === 'createAddonGroup')!.args[0]).toMatchObject({ min_select: 1 });
  });
});
