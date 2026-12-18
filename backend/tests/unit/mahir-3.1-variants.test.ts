import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import {
  addonGroupPatchSchema, CATEGORY_COLORS, categoryCreateSchema, categoryOrderSchema, categoryPatchSchema, createMenuItemSchema, setupCreateSchema,
  setupPatchSchema, sizeCreateSchema, sizePatchSchema,
} from '../../src/pos/domain/schemas.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.1 without a database (docs/engineering/mahir-3.1-variants-categories-contract.md D-1 … D-7, 4):
 * the variant setup schemas (name, Urdu name, letter), the size variant link, the category colour and drag-order
 * schemas, and the routes through Fastify inject with a fake repository (view menu.view, change menu.manage, no
 * DELETE, menu version header).
 */
const ID = '00000000-0000-4000-8000-000000000001';
const VARIANT = '00000000-0000-4000-8000-00000000c001';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

/** The role's starting permissions, or exactly `permissions` when given. */
const ctx = (role: AuthContext['role'], permissions?: string[]): AuthContext => {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return permissions ? { ...base, permissions: new Set(permissions) } : base;
};

function setup(auth: AuthContext) {
  const calls: { method: string; args: unknown[] }[] = [];
  const row = {
    id: VARIANT, name: 'Large', name_ur: 'بڑا', letter: 'L', sort_order: 0, active: true, items_using: 0,
    created_at: '2026-12-18T10:00:00.000Z', updated_at: '2026-12-18T10:00:00.000Z',
  };
  const answers: Record<string, unknown> = {
    menuVersion: '7', previewLinkSizes: { count: 3 }, linkSizes: { value: { count: 3 }, menuVersion: '8' },
    reorderCategories: { value: { rows: [] }, menuVersion: '9' },
  };
  const repo = new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
      calls.push({ method, args });
      if (method === 'listSetup') return { rows: [row], nextCursor: null };
      return method in answers ? answers[method] : { value: row, menuVersion: '8' };
    }),
  }) as PosRepository;
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, posOrderRepository: unused as never, posRepository: repo, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, calls };
}

describe('variant setup schemas (D-1)', () => {
  it('name 1 … 40; Urdu name optional (empty -> null); letter 1 … 3 letters / digits (trimmed, empty -> null); strict', () => {
    expect(setupCreateSchema('VARIANT').parse({ name: ' Large ', name_ur: ' بڑا ', letter: ' L ', sort_order: 2 }))
      .toEqual({ name: 'Large', name_ur: 'بڑا', letter: 'L', sort_order: 2 });
    expect(setupCreateSchema('VARIANT').parse({ name: 'Half', letter: '' })).toEqual({ name: 'Half', letter: null });
    expect(setupCreateSchema('VARIANT').parse({ name: 'Half', letter: null, name_ur: '' })).toEqual({ name: 'Half', letter: null, name_ur: null });
    expect(setupCreateSchema('VARIANT').parse({ name: 'Family' })).toEqual({ name: 'Family' });
    for (const letter of ['ABCD', 'L-', 'ب', 'L L', 7]) {
      expect({ letter, ok: setupCreateSchema('VARIANT').safeParse({ name: 'X', letter }).success }).toEqual({ letter, ok: false });
    }
    expect(setupCreateSchema('VARIANT').safeParse({ name: 'x'.repeat(41) }).success).toBe(false);
    expect(setupCreateSchema('VARIANT').safeParse({ name: 'X', price: '1' }).success).toBe(false);
    expect(setupPatchSchema('VARIANT').safeParse({}).success).toBe(false);
    expect(setupPatchSchema('VARIANT').parse({ letter: '' })).toEqual({ letter: null });
    expect(setupPatchSchema('VARIANT').parse({ letter: 'xl', active: false })).toEqual({ letter: 'xl', active: false });
    expect(setupPatchSchema('VARIANT').safeParse({ stock_location_id: ID }).success).toBe(false);
  });

  it('the other setup kinds refuse letter', () => {
    for (const kind of ['DEPARTMENT', 'COUNTER', 'TABLE', 'WAITER', 'READY_NOTE'] as const) {
      expect({ kind, ok: setupCreateSchema(kind).safeParse({ name: 'A', letter: 'A' }).success }).toEqual({ kind, ok: false });
      expect({ kind, ok: setupPatchSchema(kind).safeParse({ letter: 'A' }).success }).toEqual({ kind, ok: false });
    }
  });
});

describe('size variant link, category colour and order schemas (D-3, D-6, D-7)', () => {
  it('a size takes an optional variant_id (uuid or null), on create, patch and in an item\'s sizes', () => {
    expect(sizeCreateSchema.parse({ name: 'Large', price: '900', variant_id: VARIANT })).toMatchObject({ variant_id: VARIANT });
    expect(sizeCreateSchema.safeParse({ name: 'Large', price: '900', variant_id: 'x' }).success).toBe(false);
    expect(sizePatchSchema.parse({ variant_id: null })).toEqual({ variant_id: null });
    const item = createMenuItemSchema.parse({ kind: 'ITEM', name: 'Pizza', category_id: ID, department_id: ID,
      sizes: [{ name: 'Large', price: '900', variant_id: VARIANT }, { name: 'Small', price: '500' }] });
    expect(item.kind === 'ITEM' && item.sizes?.map(s => s.variant_id)).toEqual([VARIANT, undefined]);
  });

  it('category colour: the 10 keys or null; other values refused; add-on groups take no colour', () => {
    expect(CATEGORY_COLORS).toEqual(['red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink', 'grey']);
    for (const color of CATEGORY_COLORS) expect(categoryCreateSchema.parse({ name: 'Pizza', color }).color).toBe(color);
    expect(categoryPatchSchema.parse({ color: null })).toEqual({ color: null });
    for (const color of ['Red', 'gray', '#ff0000', '', 1]) {
      expect({ color, ok: categoryPatchSchema.safeParse({ color }).success }).toEqual({ color, ok: false });
    }
    expect(addonGroupPatchSchema.safeParse({ color: 'red' }).success).toBe(false);
    expect(addonGroupPatchSchema.parse({ name: 'Dips' })).toEqual({ name: 'Dips' });
  });

  it('category order: 1 … 500 rows of { id, sort_order 0 … 9999 }, each id once, strict', () => {
    expect(categoryOrderSchema.parse({ categories: [{ id: ID, sort_order: 3 }] })).toEqual({ categories: [{ id: ID, sort_order: 3 }] });
    for (const body of [{ categories: [] }, { categories: [{ id: ID, sort_order: 1 }, { id: ID, sort_order: 2 }] },
      { categories: [{ id: ID, sort_order: 10000 }] }, { categories: [{ id: ID, sort_order: 1, name: 'x' }] }, {},
      { categories: Array.from({ length: 501 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, sort_order: 0 })) }]) {
      expect(categoryOrderSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe('routes (D-2, D-4, D-7): view menu.view, change menu.manage; no DELETE', () => {
  it('Manager: variants list / add / edit through the generic setup repository (kind VARIANT) with X-Menu-Version', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    const list = await app.inject({ method: 'GET', url: '/api/pos/variants?active=true&search=lar' });
    expect([list.statusCode, list.headers['x-menu-version']]).toEqual([200, '7']);
    expect(list.json()[0]).toMatchObject({ letter: 'L', items_using: 0 });
    const created = await app.inject({ method: 'POST', url: '/api/pos/variants', payload: { name: ' Large ', letter: 'L', name_ur: 'بڑا' } });
    expect([created.statusCode, created.headers['x-menu-version']]).toEqual([201, '8']);
    const edited = await app.inject({ method: 'PATCH', url: `/api/pos/variants/${VARIANT}`, payload: { letter: '' } });
    expect([edited.statusCode, edited.headers['x-menu-version']]).toEqual([200, '8']);
    const setupCalls = calls.filter(call => call.method !== 'menuVersion');
    expect(setupCalls.map(call => [call.method, call.args[0]])).toEqual([['listSetup', 'VARIANT'], ['createSetup', 'VARIANT'], ['updateSetup', 'VARIANT']]);
    expect(setupCalls[1]!.args[1]).toEqual({ name: 'Large', letter: 'L', name_ur: 'بڑا' });
    expect(setupCalls[2]!.args[2]).toEqual({ letter: null });
    const bad = await app.inject({ method: 'POST', url: '/api/pos/variants', payload: { name: 'X', letter: 'ABCD' } });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect((await app.inject({ method: 'DELETE', url: `/api/pos/variants/${VARIANT}` })).statusCode).toBe(404);
  });

  it('Manager: link by name (count, apply with version header), category order (version header)', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    const preview = await app.inject({ method: 'GET', url: '/api/pos/variants/link-by-name' });
    expect([preview.statusCode, preview.json()]).toEqual([200, { count: 3 }]);
    const apply = await app.inject({ method: 'POST', url: '/api/pos/variants/link-by-name', payload: {} });
    expect([apply.statusCode, apply.json(), apply.headers['x-menu-version']]).toEqual([200, { count: 3 }, '8']);
    expect((await app.inject({ method: 'POST', url: '/api/pos/variants/link-by-name' })).statusCode).toBe(200);
    const extra = await app.inject({ method: 'POST', url: '/api/pos/variants/link-by-name', payload: { force: true } });
    expect([extra.statusCode, extra.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    const order = await app.inject({ method: 'PUT', url: '/api/pos/menu/categories/order', payload: { categories: [{ id: ID, sort_order: 1 }] } });
    expect([order.statusCode, order.json(), order.headers['x-menu-version']]).toEqual([200, { rows: [] }, '9']);
    expect(calls.map(call => call.method)).toEqual(['previewLinkSizes', 'linkSizes', 'linkSizes', 'reorderCategories']);
  });

  it('menu.view without menu.manage (Cashier): list 200; add, edit, link, order 403 with nothing written', async () => {
    const { app, calls } = setup(ctx('CASHIER', ['menu.view']));
    expect((await app.inject({ method: 'GET', url: '/api/pos/variants' })).statusCode).toBe(200);
    for (const [method, url, payload] of [['POST', '/api/pos/variants', { name: 'Large' }], ['PATCH', `/api/pos/variants/${VARIANT}`, { active: false }],
      ['GET', '/api/pos/variants/link-by-name', undefined], ['POST', '/api/pos/variants/link-by-name', {}],
      ['PUT', '/api/pos/menu/categories/order', { categories: [{ id: ID, sort_order: 1 }] }]] as const) {
      const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      expect([method, url, response.statusCode, response.json().error]).toEqual([method, url, 403, 'FORBIDDEN']);
    }
    expect(calls.map(call => call.method)).toEqual(['menuVersion', 'listSetup']);
  });

  it('pos.setup alone does not open the variants list (menu records)', async () => {
    const { app, calls } = setup(ctx('MANAGER', ['pos.setup']));
    const response = await app.inject({ method: 'GET', url: '/api/pos/variants' });
    expect([response.statusCode, response.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(calls).toEqual([]);
  });
});
