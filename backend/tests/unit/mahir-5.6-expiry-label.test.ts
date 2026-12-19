import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { InventorySettingsRepository } from '../../src/inventory/application/inventory-settings-repository.js';
import type { ItemRepository } from '../../src/inventory/application/item-repository.js';
import { inventorySettingsPatchSchema } from '../../src/inventory/domain/inventory-settings.js';
import { itemInputSchema, itemPatchSchema, type Item } from '../../src/inventory/domain/item.js';
import { useBeforeSql } from '../../src/inventory/domain/shelf-life.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/** Mahir parity slice 5.6, expiry labels (docs/engineering/mahir-5.6-expiry-label-contract.md 4, 7; backend unit). */
const ID = 'e0a8f673-2a55-4c83-8831-a6c4b6358245';
const base = { item_name: 'Chicken Tikka', primary_item_type: 'WIP_SEMI_FINISHED', base_uom: 'kg', brand: 'Generic / No Brand' };
const create = (extra: Record<string, unknown>) => itemInputSchema.safeParse({ ...base, ...extra }).success;
const patch = (body: Record<string, unknown>) => itemPatchSchema.safeParse(body).success;

describe('shelf life schema (contract 3.1, 4; D-2)', () => {
  it('both keys or neither; both null removes; strict', () => {
    expect(create({})).toBe(true);
    expect(create({ shelf_life_value: 8, shelf_life_unit: 'HOURS' })).toBe(true);
    expect(create({ shelf_life_value: null, shelf_life_unit: null })).toBe(true);
    expect(patch({ shelf_life_value: null, shelf_life_unit: null })).toBe(true);
    expect(patch({ shelf_life_value: 2, shelf_life_unit: 'DAYS' })).toBe(true);
    for (const bad of [{ shelf_life_value: 8 }, { shelf_life_unit: 'HOURS' }, { shelf_life_value: null }, { shelf_life_unit: null },
      { shelf_life_value: 8, shelf_life_unit: null }, { shelf_life_value: null, shelf_life_unit: 'DAYS' }]) {
      expect({ bad, create: create(bad), patch: patch(bad) }).toEqual({ bad, create: false, patch: false });
    }
    expect(patch({ shelf_life_value: 8, shelf_life_unit: 'HOURS', shelf_life: 1 })).toBe(false);
  });

  it('whole numbers only, 1 … 720 HOURS, 1 … 365 DAYS; unit HOURS or DAYS', () => {
    for (const ok of [[1, 'HOURS'], [720, 'HOURS'], [1, 'DAYS'], [365, 'DAYS']] as const) {
      expect(patch({ shelf_life_value: ok[0], shelf_life_unit: ok[1] })).toBe(true);
    }
    for (const bad of [[0, 'HOURS'], [721, 'HOURS'], [366, 'DAYS'], [0, 'DAYS'], [-1, 'DAYS'], [1.5, 'HOURS'], ['8', 'HOURS'], [8, 'WEEKS'], [8, 'hours']]) {
      expect({ bad, ok: patch({ shelf_life_value: bad[0], shelf_life_unit: bad[1] }) }).toEqual({ bad, ok: false });
    }
  });
});

describe('settings body schema (contract 4)', () => {
  it('a boolean, strict, at least one key', () => {
    expect(inventorySettingsPatchSchema.safeParse({ expiry_label_enabled: true }).success).toBe(true);
    expect(inventorySettingsPatchSchema.safeParse({ expiry_label_enabled: false }).success).toBe(true);
    for (const bad of [{}, { expiry_label_enabled: 'true' }, { expiry_label_enabled: 1 }, { expiry_label_enabled: null },
      { expiry_label_enabled: true, other: 1 }]) {
      expect({ bad, ok: inventorySettingsPatchSchema.safeParse(bad).success }).toEqual({ bad, ok: false });
    }
  });
});

describe('useBeforeSql (contract 1.5, 4)', () => {
  it('made at + make_interval by the unit; NULL for no unit', () => {
    expect(useBeforeSql('b.finalized_at', 'im.shelf_life_value', 'im.shelf_life_unit')).toBe(
      "(b.finalized_at + CASE im.shelf_life_unit WHEN 'HOURS' THEN make_interval(hours => im.shelf_life_value) WHEN 'DAYS' THEN make_interval(days => im.shelf_life_value) END)",
    );
  });
});

describe('routes through Fastify inject (contract 2, 4)', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const ctx = (role: AuthContext['role'], permissions?: string[]) => (permissions
    ? { userId: 'u-1', role, branchId: 'branch-1', permissions: new Set(permissions) }
    : withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext));
  const SETTINGS = { expiry_label_enabled: false, updated_at: null, updated_by: null };
  const ITEM = {
    ...base, primary_item_type: 'WIP_SEMI_FINISHED', id: ID, item_code: 'ITM-000001', branch_id: 'branch-1', needs_kitchen_approval: false, name_ur: null,
    category_id: null, category_name: null, alert_qty: null, reorder_qty: null, max_qty: null, shelf_life_value: 8, shelf_life_unit: 'HOURS',
    active: true, created_at: '2026-12-18T00:00:00.000Z', updated_at: '2026-12-18T00:00:00.000Z',
  } as Item;

  function setup(auth: AuthContext) {
    const inventorySettingsRepository = { get: vi.fn(async () => SETTINGS), update: vi.fn(async () => SETTINGS) } satisfies InventorySettingsRepository;
    const repository = { create: vi.fn(async () => ITEM), update: vi.fn(async () => ITEM), list: vi.fn(), get: vi.fn(async () => ITEM) } satisfies ItemRepository;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, inventorySettingsRepository, authProvider: async () => auth,
    });
    apps.push(app);
    return { app, settings: inventorySettingsRepository, items: repository };
  }

  it('GET settings: production.batch.view or item.edit; Cashier 403', async () => {
    for (const role of ['OWNER', 'MANAGER', 'KITCHEN'] as const) {
      const response = await setup(ctx(role)).app.inject({ method: 'GET', url: '/api/inventory/settings' });
      expect([role, response.statusCode, response.json()]).toEqual([role, 200, SETTINGS]);
    }
    expect((await setup(ctx('MANAGER', ['item.edit'])).app.inject({ method: 'GET', url: '/api/inventory/settings' })).statusCode).toBe(200);
    expect((await setup(ctx('KITCHEN', ['production.batch.view'])).app.inject({ method: 'GET', url: '/api/inventory/settings' })).statusCode).toBe(200);
    const { app, settings } = setup(ctx('CASHIER'));
    const refused = await app.inject({ method: 'GET', url: '/api/inventory/settings' });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(settings.get).not.toHaveBeenCalled();
  });

  it('PATCH settings: item.edit only; body validated before the repository', async () => {
    const { app, settings } = setup(ctx('MANAGER'));
    const done = await app.inject({ method: 'PATCH', url: '/api/inventory/settings', payload: { expiry_label_enabled: true } });
    expect(done.statusCode).toBe(200);
    expect(settings.update).toHaveBeenCalledWith({ expiry_label_enabled: true }, expect.objectContaining({ userId: 'u-1' }));
    for (const payload of [{}, { expiry_label_enabled: 'yes' }, { expiry_label_enabled: true, x: 1 }]) {
      const bad = await app.inject({ method: 'PATCH', url: '/api/inventory/settings', payload });
      expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(settings.update).toHaveBeenCalledTimes(1);
    for (const role of ['KITCHEN', 'STORE_KEEPER', 'CASHIER'] as const) {
      const s = setup(ctx(role));
      const refused = await s.app.inject({ method: 'PATCH', url: '/api/inventory/settings', payload: { expiry_label_enabled: true } });
      expect([role, refused.statusCode, refused.json().error]).toEqual([role, 403, 'FORBIDDEN']);
      expect(s.settings.update).not.toHaveBeenCalled();
    }
    expect((await setup(null as unknown as AuthContext).app.inject({ method: 'GET', url: '/api/inventory/settings' })).statusCode).toBe(401);
  });

  it('items: shelf life passed through on create / patch; one key alone 400; without item.edit 403', async () => {
    const { app, items } = setup(ctx('OWNER'));
    const created = await app.inject({ method: 'POST', url: '/api/inventory/items', payload: { ...base, shelf_life_value: 8, shelf_life_unit: 'HOURS' } });
    expect([created.statusCode, created.json().shelf_life_value, created.json().shelf_life_unit]).toEqual([201, 8, 'HOURS']);
    expect(items.create).toHaveBeenCalledWith(expect.objectContaining({ shelf_life_value: 8, shelf_life_unit: 'HOURS' }), expect.anything());
    const removed = await app.inject({ method: 'PATCH', url: `/api/inventory/items/${ID}`, payload: { shelf_life_value: null, shelf_life_unit: null } });
    expect(removed.statusCode).toBe(200);
    expect(items.update).toHaveBeenCalledWith(ID, { shelf_life_value: null, shelf_life_unit: null }, expect.anything());
    for (const payload of [{ shelf_life_value: 8 }, { shelf_life_unit: 'DAYS' }, { shelf_life_value: 400, shelf_life_unit: 'DAYS' }]) {
      const bad = await app.inject({ method: 'PATCH', url: `/api/inventory/items/${ID}`, payload });
      expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    }
    const creator = setup(ctx('STORE_KEEPER', ['item.view', 'item.create']));
    const refused = await creator.app.inject({ method: 'POST', url: '/api/inventory/items', payload: { ...base, shelf_life_value: 2, shelf_life_unit: 'DAYS' } });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(creator.items.create).not.toHaveBeenCalled();
    const plain = await creator.app.inject({ method: 'POST', url: '/api/inventory/items', payload: { ...base, shelf_life_value: null, shelf_life_unit: null } });
    expect(plain.statusCode).toBe(201);
  });
});
