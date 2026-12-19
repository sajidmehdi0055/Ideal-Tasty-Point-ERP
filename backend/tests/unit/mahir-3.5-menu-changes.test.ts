import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { setupEditPermissions, undoPermissions } from '../../src/pos/application/pos-permissions.js';
import {
  describeAudit, differsNow, menuChangesQuerySchema, overlapping, undoParamsSchema, undoPatch,
} from '../../src/pos/domain/menu-changes.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.5 without a database (docs/engineering/mahir-3.5-menu-changes-undo-contract.md D-2 – D-9): the
 * list query (range at most 31 days, both or neither, type, strict), the undo params, what an audit row changed and
 * whether it is undoable, the "changed since" rules, the undo patch, and both routes through Fastify inject with a
 * fake repository (permissions first, input checked before the repository, prices only with menu.price).
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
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
      if (method === 'listMenuChanges') return { rows: [], next_cursor: null };
      return { value: { menu_version: '8', already_undone: false }, menuVersion: '8' };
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

describe('list query (D-3)', () => {
  const ok = (query: object) => menuChangesQuerySchema.safeParse(query).success;
  it('every filter optional; from / to both or neither, from before to, at most 31 days; type of the list; strict', () => {
    expect(menuChangesQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(ok({ from: '2026-12-01T00:00:00+05:00', to: '2027-01-01T00:00:00+05:00' })).toBe(true);
    expect(ok({ from: '2026-12-01T00:00:00+05:00', to: '2027-01-01T00:00:01+05:00' })).toBe(false);
    expect(ok({ from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' })).toBe(false);
    expect(ok({ from: '2026-12-02T00:00:00Z' })).toBe(false);
    expect(ok({ to: '2026-12-02T00:00:00Z' })).toBe(false);
    expect(ok({ from: '2026-12-02', to: '2026-12-03' })).toBe(false);
    for (const type of ['CATEGORY', 'ITEM', 'SIZE', 'ADDON_GROUP', 'ADDON', 'VARIANT', 'DEPARTMENT', 'PRICE', 'BULK']) expect(ok({ type })).toBe(true);
    for (const bad of [{ type: 'COUNTER' }, { type: 'PRICES' }, { limit: '0' }, { limit: '501' }, { cursor: 'x' }, { actor_id: '' }, { extra: '1' }]) {
      expect({ bad, ok: ok(bad) }).toEqual({ bad, ok: false });
    }
    expect(menuChangesQuerySchema.parse({ search: '  ', actor_id: ' u-1 ' })).toEqual({ limit: 100, search: undefined, actor_id: 'u-1' });
  });

  it('undo params: source audit | price, a uuid', () => {
    expect(undoParamsSchema.parse({ source: 'price', id: id(1) })).toEqual({ source: 'price', id: id(1) });
    for (const bad of [{ source: 'PRICE', id: id(1) }, { source: 'audit', id: 'x' }, { source: 'other', id: id(1) }]) {
      expect(undoParamsSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('what a change did and whether it can be undone (D-4, D-6)', () => {
  const header = { code: null, name: 'Burger', name_ur: null, category_id: id(1), department_id: id(2), sort_order: 0, active: true, timing: null };
  it('an item header row: the changed editable fields only (timing compared as a value)', () => {
    const timing = { days: [1, 2], from: '07:00', to: '11:30' };
    const row = describeAudit({ entity_type: 'ITEM', action: 'UPDATE', before: header, after: { ...header, name: 'Zinger', timing } });
    expect(row).toEqual({ group: 'ITEM', reason: null, count: null, changes: [{ field: 'name', old: 'Burger', new: 'Zinger' }, { field: 'timing', old: null, new: timing }] });
    const same = describeAudit({ entity_type: 'ITEM', action: 'UPDATE', before: { ...header, timing }, after: { ...header, timing: { to: '11:30', from: '07:00', days: [1, 2] } } });
    expect(same).toMatchObject({ group: null, reason: 'NO_CHANGE', changes: [] });
  });

  it('item links, size, category, add-on group, add-on, variant, department rows', () => {
    expect(describeAudit({ entity_type: 'ITEM', action: 'UPDATE', before: { addon_group_ids: [id(1)] }, after: { addon_group_ids: [id(1), id(2)] } }))
      .toMatchObject({ group: 'ITEM_LINKS', changes: [{ field: 'addon_group_ids', old: [id(1)], new: [id(1), id(2)] }] });
    const size = { id: id(9), name: 'Large', name_ur: null, price: '100.00', sort_order: 1, active: true, variant_id: null };
    expect(describeAudit({ entity_type: 'SIZE', action: 'UPDATE', before: size, after: { ...size, variant_id: id(3) } }))
      .toMatchObject({ group: 'SIZE', changes: [{ field: 'variant_id', old: null, new: id(3) }] });
    const derived = { active_item_count: 3, updated_at: 'x' };
    expect(describeAudit({ entity_type: 'CATEGORY', action: 'UPDATE', before: { name: 'A', color: null, ...derived }, after: { name: 'A', color: 'red', active_item_count: 4 } }))
      .toMatchObject({ group: 'CATEGORY', changes: [{ field: 'color', old: null, new: 'red' }] });
    expect(describeAudit({ entity_type: 'ADDON_GROUP', action: 'UPDATE', before: { min_select: 0, max_select: null }, after: { min_select: 1, max_select: 2 } }).changes
      .map(c => c.field)).toEqual(['min_select', 'max_select']);
    expect(describeAudit({ entity_type: 'ADDON', action: 'UPDATE', before: { name: 'a', price: '1' }, after: { name: 'b', price: '1' } }).group).toBe('ADDON');
    expect(describeAudit({ entity_type: 'VARIANT', action: 'UPDATE', before: { letter: null, items_using: 1 }, after: { letter: 'L', items_using: 2 } }).changes)
      .toEqual([{ field: 'letter', old: null, new: 'L' }]);
    expect(describeAudit({ entity_type: 'DEPARTMENT', action: 'UPDATE', before: { active: true }, after: { active: false } }).group).toBe('DEPARTMENT');
  });

  it('not undoable: creations, imports, bulk rows (with a count), availability, deal parts; unknown entity types', () => {
    expect(describeAudit({ entity_type: 'ITEM', action: 'CREATE', before: null, after: header })).toMatchObject({ group: null, reason: 'CREATE', changes: [] });
    expect(describeAudit({ entity_type: 'IMPORT', action: 'IMPORT', before: null, after: {} }).reason).toBe('IMPORT');
    expect(describeAudit({ entity_type: 'SIZE_LINK', action: 'UPDATE', before: [], after: [{}, {}] })).toMatchObject({ reason: 'BULK', count: 2 });
    expect(describeAudit({ entity_type: 'CATEGORY_ORDER', action: 'UPDATE', before: [], after: [{}] })).toMatchObject({ reason: 'BULK', count: 1 });
    expect(describeAudit({ entity_type: 'ITEM', action: 'UPDATE', before: { available: true }, after: { available: false } }))
      .toMatchObject({ reason: 'AVAILABILITY', group: null, changes: [{ field: 'available', old: true, new: false }] });
    expect(describeAudit({ entity_type: 'ITEM', action: 'UPDATE', before: { deal_parts: [{}] }, after: { deal_parts: [{}, {}] } }))
      .toMatchObject({ reason: 'DEAL_PARTS', changes: [{ field: 'deal_parts', old: 1, new: 2 }] });
    expect(describeAudit({ entity_type: 'COUNTER', action: 'UPDATE', before: { name: 'a' }, after: { name: 'b' } }).reason).toBe('NO_CHANGE');
  });
});

describe('changed since and the undo patch (D-7, D-6)', () => {
  it('a later row of the record that touched the same field blocks; other fields and availability do not', () => {
    const later = [
      { entity_type: 'ITEM', action: 'UPDATE', before: { name: 'a', sort_order: 0 }, after: { name: 'a', sort_order: 2 } },
      { entity_type: 'ITEM', action: 'UPDATE', before: { available: true }, after: { available: false } },
    ];
    expect(overlapping(['name'], later)).toEqual([]);
    expect(overlapping(['sort_order', 'name'], later)).toEqual(['sort_order']);
    expect(overlapping(['name'], [{ entity_type: 'ITEM', action: 'UPDATE', before: { name: 'b' }, after: { name: 'a' } }])).toEqual(['name']);
  });

  it('the current value must still be the new value (catches bulk writes); the patch is every old value', () => {
    expect(differsNow([{ field: 'name', new: 'b' }, { field: 'sort_order', new: 5 }], { name: 'b', sort_order: 7 })).toEqual(['sort_order']);
    expect(differsNow([{ field: 'timing', new: null }], { timing: undefined })).toEqual([]);
    expect(undoPatch([{ field: 'name', old: 'a' }, { field: 'timing', old: null }])).toEqual({ name: 'a', timing: null });
  });
});

describe('routes (D-2, D-5, D-9)', () => {
  it('GET /menu/changes: a Cashier (menu.view) 403; menu.manage without menu.price gets no price rows and type=PRICE 403; Owner gets prices', async () => {
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.app.inject({ method: 'GET', url: '/api/pos/menu/changes' })).statusCode).toBe(403);
    expect(cashier.calls).toEqual([]);
    const manage = setup(ctx('MANAGER', ['menu.view', 'menu.manage']));
    const answer = await manage.app.inject({ method: 'GET', url: '/api/pos/menu/changes?type=ITEM&limit=5' });
    expect([answer.statusCode, answer.headers['x-menu-version']]).toEqual([200, '7']);
    expect(manage.calls.find(c => c.method === 'listMenuChanges')!.args.slice(0, 1)).toEqual([{ type: 'ITEM', limit: 5 }]);
    expect(manage.calls.find(c => c.method === 'listMenuChanges')!.args[2]).toBe(false);
    const priceType = await manage.app.inject({ method: 'GET', url: '/api/pos/menu/changes?type=PRICE' });
    expect([priceType.statusCode, priceType.json().error]).toEqual([403, 'FORBIDDEN']);
    const owner = setup(ctx('OWNER'));
    expect((await owner.app.inject({ method: 'GET', url: '/api/pos/menu/changes?type=PRICE' })).statusCode).toBe(200);
    expect(owner.calls.find(c => c.method === 'listMenuChanges')!.args[2]).toBe(true);
    const bad = await owner.app.inject({ method: 'GET', url: '/api/pos/menu/changes?from=2026-12-01T00:00:00Z' });
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('POST …/:source/:id/undo: permission, then params and an empty body, then the repository with PRICE / AUDIT', async () => {
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.app.inject({ method: 'POST', url: `/api/pos/menu/changes/price/${id(1)}/undo`, payload: {} })).statusCode).toBe(403);
    const owner = setup(ctx('OWNER'));
    for (const [url, payload] of [[`/api/pos/menu/changes/prices/${id(1)}/undo`, {}], ['/api/pos/menu/changes/audit/x/undo', {}],
      [`/api/pos/menu/changes/audit/${id(1)}/undo`, { force: true }]] as const) {
      const r = await owner.app.inject({ method: 'POST', url, payload });
      expect({ url, r: [r.statusCode, r.json().error] }).toEqual({ url, r: [400, 'VALIDATION_ERROR'] });
    }
    expect(owner.calls.filter(c => c.method === 'undoMenuChange')).toEqual([]);
    const done = await owner.app.inject({ method: 'POST', url: `/api/pos/menu/changes/price/${id(1)}/undo` });
    expect([done.statusCode, done.headers['x-menu-version']]).toEqual([200, '8']);
    await owner.app.inject({ method: 'POST', url: `/api/pos/menu/changes/audit/${id(2)}/undo`, payload: {} });
    expect(owner.calls.filter(c => c.method === 'undoMenuChange').map(c => c.args.slice(0, 2))).toEqual([['PRICE', id(1)], ['AUDIT', id(2)]]);
    const priceOnly = setup(ctx('MANAGER', ['menu.view', 'menu.price']));
    expect((await priceOnly.app.inject({ method: 'POST', url: `/api/pos/menu/changes/price/${id(1)}/undo`, payload: {} })).statusCode).toBe(200);
    // The source's right is checked before the repository looks the row up (any id: the same 403).
    const audit = await priceOnly.app.inject({ method: 'POST', url: `/api/pos/menu/changes/audit/${id(3)}/undo`, payload: {} });
    expect([audit.statusCode, audit.json().error]).toEqual([403, 'FORBIDDEN']);
    const manageOnly = setup(ctx('MANAGER', ['menu.view', 'menu.manage']));
    const priced = await manageOnly.app.inject({ method: 'POST', url: `/api/pos/menu/changes/price/${id(4)}/undo`, payload: {} });
    expect([priced.statusCode, priced.json().error]).toEqual([403, 'FORBIDDEN']);
    expect([...priceOnly.calls, ...manageOnly.calls].filter(c => c.method === 'undoMenuChange').map(c => c.args[1])).toEqual([id(1)]);
  });

  it('D-9 undoPermissions: the source right, then the edit route\'s rights of the record type (one rule with the setup edit route)', () => {
    expect(undoPermissions('PRICE', 'PRICE', ['price'])).toEqual(['menu.price']);
    for (const group of ['ITEM', 'ITEM_LINKS', 'SIZE', 'CATEGORY', 'ADDON_GROUP', 'ADDON', 'VARIANT', null]) {
      expect(undoPermissions('AUDIT', group, ['name'])).toEqual(['menu.manage']);
    }
    expect(undoPermissions('AUDIT', 'DEPARTMENT', ['name'])).toEqual(['menu.manage', 'pos.setup']);
    expect(undoPermissions('AUDIT', 'DEPARTMENT', ['name', 'stock_location_id'])).toEqual(['menu.manage', 'pos.setup', 'location.view']);
    expect(setupEditPermissions('DEPARTMENT', ['stock_location_id'])).toEqual(['pos.setup', 'location.view']);
    expect(setupEditPermissions('VARIANT', ['stock_location_id'])).toEqual(['menu.manage']);
    expect(setupEditPermissions('COUNTER', ['name'])).toEqual(['pos.setup']);
  });
});
