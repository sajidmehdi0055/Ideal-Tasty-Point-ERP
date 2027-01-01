import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { ItemRepository } from '../../src/inventory/application/item-repository.js';
import type { ItemCategoryRepository } from '../../src/inventory/application/item-category-repository.js';
import type { GoodsReceiptRepository } from '../../src/inventory/application/goods-receipt-repository.js';
import { GoodsReceiptService } from '../../src/inventory/application/goods-receipt-service.js';
import { ItemService } from '../../src/inventory/application/item-service.js';
import type { Item } from '../../src/inventory/domain/item.js';
import { itemInputSchema, itemPatchSchema } from '../../src/inventory/domain/item.js';
import { itemCategoryInputSchema, itemCategoryPatchSchema } from '../../src/inventory/domain/item-category.js';
import { levelsInOrder, visibleLevels, type ItemLevels, type ReorderRow } from '../../src/inventory/domain/item-levels.js';
import type { GoodsReceiptView } from '../../src/inventory/domain/goods-receipt.js';
import { definitionOf } from '../../src/notifications/domain/templates.js';
import { lockScreenText } from '../../src/notifications/push/lock-screen.js';
import { peekMovedPairs, markPairMoved, takeMovedPairs } from '../../src/platform/outbox/record-locks.js';

/**
 * Mahir parity slice 4.1 without a database (docs/engineering/mahir-4.1-prices-levels-contract.md 5, 9 "API"):
 * body and query rules, the permission split of D-8 / D-9 (cost keys absent without item.cost.view, rate keys absent
 * without purchase.view), the routes through Fastify inject with fake repositories, the receipt `cost` key, the
 * stock-low texts and the read-only peek of moved pairs.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const CAT = '00000000-0000-4000-8000-0000000000c1';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (permissions: string[]): AuthContext => ({ userId: 'u-1', role: 'MANAGER', branchId: 'branch-1', permissions: new Set(permissions) });
const ALL = ctx(['item.view', 'item.create', 'item.edit', 'item.cost.view', 'stock.view', 'purchase.view', 'po.view']);
const KEEPER = ctx(['item.view', 'item.edit', 'stock.view', 'purchase.view', 'po.view']);
const NO_RATES = ctx(['item.view', 'stock.view', 'po.view']);

const LEVELS: ItemLevels = {
  store_stock: '10.000000', kitchen_stock: '7.000000', in_transit: '3.000000', branch_stock: '20.000000', status: 'LOW', suggested_qty: '40.000000', last_rate: '50.000000', min_rate: '40.000000',
  max_rate: '70.000000', last_purchase_date: '2026-12-18', avg_cost: '60.000000', unit_cost: '60.000000', cost_source: 'AVERAGE', stock_value: '1200.00',
};
const ITEM: Item = {
  id: ID, item_code: 'ITM-000001', branch_id: 'branch-1', item_name: 'Ghee', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'Generic / No Brand',
  needs_kitchen_approval: false, name_ur: null, category_id: CAT, category_name: 'Dairy', alert_qty: '20.000000', reorder_qty: '30.000000',
  max_qty: '50.000000', shelf_life_value: null, shelf_life_unit: null, default_price: '45.000000', active: true, created_at: '2026-12-18T00:00:00.000Z', updated_at: '2026-12-18T00:00:00.000Z',
};
const ROW: ReorderRow = {
  item_id: ID, item_code: 'ITM-000001', item_name: 'Ghee', base_uom: 'KG', category_name: 'Dairy', store_stock: '10.000000', alert_qty: '20.000000',
  reorder_qty: null, max_qty: '50.000000', status: 'LOW', suggested_qty: '40.000000',
  last_purchase: { supplier_id: ID, supplier_name: 'S', supplier_active: true, brand_id: ID, brand_name: 'B', pack_variant_id: ID, pack_uom_name: 'TIN',
    conversion_factor: '10.000000', pack_active: true, rate: '500.000000' },
};

function repository(): ItemRepository & Required<Pick<ItemRepository, 'valueSummary' | 'costHistory' | 'reorderList'>> & { categories: ItemCategoryRepository } {
  return {
    create: vi.fn(async () => ITEM), update: vi.fn(async () => ITEM),
    list: vi.fn(async () => ({ items: [{ ...ITEM, levels: LEVELS }], truncated: false })),
    get: vi.fn(async (_id: string, _auth: AuthContext, view?: { levels: boolean }) => (view?.levels ? { ...ITEM, levels: LEVELS } : ITEM)),
    valueSummary: vi.fn(async () => ({ total_stock_value: '1200.00', items_without_price: 2 })),
    costHistory: vi.fn(async () => ({ rows: [], next_cursor: null })),
    reorderList: vi.fn(async () => [ROW, { ...ROW, last_purchase: null }]),
    categories: {
      create: vi.fn(async () => ({ id: CAT, name: 'Dairy', active: true, item_count: 0, created_at: 'x', updated_at: 'x' })),
      update: vi.fn(async () => null),
      list: vi.fn(async () => []),
    },
  };
}

function setup(auth: AuthContext) {
  const repo = repository();
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: repo, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, authProvider: async () => auth,
  });
  apps.push(app);
  return { app, repo };
}

describe('bodies and queries (5.1, 5.2)', () => {
  it('levels are 0 or more (decimal strings), the default price above 0, null removes; category names 1–60 characters without control characters', () => {
    const base = { item_name: 'Ghee', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'G' };
    expect(itemInputSchema.safeParse({ ...base, alert_qty: '0', reorder_qty: '10.5', max_qty: null, default_price: '0.5', category_id: CAT }).success).toBe(true);
    for (const bad of [{ alert_qty: '-1' }, { alert_qty: 5 }, { max_qty: '1.1234567' }, { default_price: '0' }, { category_id: 'x' }]) {
      expect({ bad, ok: itemInputSchema.safeParse({ ...base, ...bad }).success }).toEqual({ bad, ok: false });
    }
    expect(itemPatchSchema.safeParse({ default_price: null }).success).toBe(true);
    expect(itemCategoryInputSchema.parse({ name: '  Dairy ' })).toEqual({ name: 'Dairy' });
    for (const name of ['', '   ', 'x'.repeat(61), 'Da\u0007iry', 'Da\u0085iry']) expect(itemCategoryInputSchema.safeParse({ name }).success).toBe(false);
    expect(itemCategoryPatchSchema.safeParse({}).success).toBe(false);
    expect(itemCategoryPatchSchema.safeParse({ active: false }).success).toBe(true);
  });

  it('D-6 level order: max not below reorder or alert when set', () => {
    expect(levelsInOrder({ alert_qty: '10', reorder_qty: '20', max_qty: '20' })).toBe(true);
    expect(levelsInOrder({ alert_qty: '30', reorder_qty: '20', max_qty: null })).toBe(true);
    expect(levelsInOrder({ alert_qty: null, reorder_qty: '20', max_qty: '19.999999' })).toBe(false);
    expect(levelsInOrder({ alert_qty: '21', reorder_qty: null, max_qty: '20' })).toBe(false);
  });

  it('visibleLevels removes the cost keys and the rate keys (absent, not null)', () => {
    expect(Object.keys(visibleLevels(LEVELS, { cost: false, rates: false })).sort()).toEqual(['branch_stock', 'in_transit', 'kitchen_stock', 'status', 'store_stock', 'suggested_qty']);
    expect(Object.keys(visibleLevels(LEVELS, { cost: true, rates: false })).sort())
      .toEqual(['avg_cost', 'branch_stock', 'cost_source', 'in_transit', 'kitchen_stock', 'status', 'stock_value', 'store_stock', 'suggested_qty', 'unit_cost']);
  });
});

describe('items (5.2, D-9)', () => {
  it('a cost viewer gets default_price, the full levels and X-Item-Value-Summary over the filters', async () => {
    const { app, repo } = setup(ALL);
    const response = await app.inject({ method: 'GET', url: `/api/inventory/items?levels=true&category_id=${CAT}` });
    expect(response.statusCode).toBe(200);
    expect(response.json()[0]).toMatchObject({ default_price: '45.000000', levels: LEVELS });
    expect(JSON.parse(String(response.headers['x-item-value-summary']))).toEqual({ total_stock_value: '1200.00', items_without_price: 2 });
    expect(repo.valueSummary).toHaveBeenCalledWith({ limit: 200, levels: true, category_id: CAT }, ALL);
    const plain = await app.inject({ method: 'GET', url: '/api/inventory/items' });
    expect(plain.headers['x-item-value-summary']).toBeUndefined();
    const one = await app.inject({ method: 'GET', url: `/api/inventory/items/${ID}?levels=true` });
    expect(one.json().levels).toEqual(LEVELS);
    expect(repo.get).toHaveBeenLastCalledWith(ID, ALL, { levels: true });
    expect((await app.inject({ method: 'GET', url: `/api/inventory/items/${ID}?levels=yes` })).statusCode).toBe(400);
  });

  it('a Store Keeper (no item.cost.view): no default_price, avg, source or value key anywhere; no summary header; rates stay', async () => {
    const { app, repo } = setup(KEEPER);
    const response = await app.inject({ method: 'GET', url: '/api/inventory/items?levels=true' });
    const item = response.json()[0];
    expect('default_price' in item).toBe(false);
    expect(Object.keys(item.levels).sort()).toEqual(['branch_stock', 'in_transit', 'kitchen_stock', 'last_purchase_date', 'last_rate', 'max_rate', 'min_rate', 'status', 'store_stock',
      'suggested_qty']);
    expect(response.headers['x-item-value-summary']).toBeUndefined();
    expect(repo.valueSummary).not.toHaveBeenCalled();
    const patched = await app.inject({ method: 'PATCH', url: `/api/inventory/items/${ID}`, payload: { alert_qty: '5', category_id: null } });
    expect([patched.statusCode, 'default_price' in patched.json()]).toEqual([200, false]);
    expect(repo.update).toHaveBeenCalledWith(ID, { alert_qty: '5', category_id: null }, KEEPER);
  });

  it('the default price needs item.cost.view (also null, also on create); levels and category on create need item.edit; levels=true needs stock.view', async () => {
    const { app, repo } = setup(KEEPER);
    for (const value of ['45', null]) {
      const response = await app.inject({ method: 'PATCH', url: `/api/inventory/items/${ID}`, payload: { default_price: value } });
      expect([response.statusCode, response.json().error]).toEqual([403, 'FORBIDDEN']);
    }
    const creator = setup(ctx(['item.view', 'item.create', 'item.cost.view']));
    const base = { item_name: 'Ghee', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'G' };
    for (const extra of [{ alert_qty: '1' }, { category_id: CAT }, { default_price: '4' }]) {
      expect((await creator.app.inject({ method: 'POST', url: '/api/inventory/items', payload: { ...base, ...extra } })).statusCode).toBe(403);
    }
    expect((await creator.app.inject({ method: 'POST', url: '/api/inventory/items', payload: { ...base, alert_qty: null } })).statusCode).toBe(201);
    expect(creator.repo.create).toHaveBeenCalledTimes(1);
    const noStock = setup(ctx(['item.view']));
    expect((await noStock.app.inject({ method: 'GET', url: '/api/inventory/items?levels=true' })).statusCode).toBe(403);
    expect((await noStock.app.inject({ method: 'GET', url: `/api/inventory/items/${ID}?levels=true` })).statusCode).toBe(403);
    expect(noStock.repo.list).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('cost history needs item.cost.view; limit / cursor validated; 404 for an unknown item', async () => {
    const keeper = setup(KEEPER);
    expect((await keeper.app.inject({ method: 'GET', url: `/api/inventory/items/${ID}/cost-history` })).statusCode).toBe(403);
    const { app, repo } = setup(ALL);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/items/${ID}/cost-history?limit=0` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/items/${ID}/cost-history?cursor=bad!` })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/items/${ID}/cost-history` })).statusCode).toBe(200);
    expect(repo.costHistory).toHaveBeenCalledWith(ID, { limit: 100 }, ALL);
    vi.mocked(repo.costHistory).mockResolvedValueOnce(null);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/items/${ID}/cost-history` })).json().error).toBe('ITEM_NOT_FOUND');
  });
});

describe('categories and reorder list (5.1, 5.4)', () => {
  it('categories: list item.view, create / edit item.edit; 400 on a bad body; 404 when not found', async () => {
    const viewer = setup(ctx(['item.view']));
    expect((await viewer.app.inject({ method: 'GET', url: '/api/inventory/item-categories?active=true&search=da' })).statusCode).toBe(200);
    expect(viewer.repo.categories.list).toHaveBeenCalledWith({ active: true, search: 'da' }, expect.anything());
    expect((await viewer.app.inject({ method: 'POST', url: '/api/inventory/item-categories', payload: { name: 'Dairy' } })).statusCode).toBe(403);
    const { app } = setup(KEEPER);
    expect((await app.inject({ method: 'POST', url: '/api/inventory/item-categories', payload: { name: 'Dairy' } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/api/inventory/item-categories', payload: { name: 'Dairy', active: true } })).statusCode).toBe(400);
    const missing = await app.inject({ method: 'PATCH', url: `/api/inventory/item-categories/${CAT}`, payload: { active: false } });
    expect([missing.statusCode, missing.json().error]).toEqual([404, 'ITEM_CATEGORY_NOT_FOUND']);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/item-categories?active=1' })).statusCode).toBe(400);
  });

  it('reorder list: stock.view and po.view; the rate per pack only with purchase.view', async () => {
    const { app, repo } = setup(KEEPER);
    const response = await app.inject({ method: 'GET', url: `/api/inventory/reorder-list?category_id=${CAT}&search=gh` });
    expect(response.json()).toEqual({ rows: [ROW, { ...ROW, last_purchase: null }] });
    expect(repo.reorderList).toHaveBeenCalledWith({ category_id: CAT, search: 'gh' }, KEEPER);
    const noRates = setup(NO_RATES);
    const rows = (await noRates.app.inject({ method: 'GET', url: '/api/inventory/reorder-list' })).json().rows;
    expect('rate' in rows[0].last_purchase).toBe(false);
    expect(rows[1].last_purchase).toBeNull();
    expect((await setup(ctx(['item.view', 'stock.view'])).app.inject({ method: 'GET', url: '/api/inventory/reorder-list' })).statusCode).toBe(403);
    expect((await setup(ctx(['item.view', 'po.view'])).app.inject({ method: 'GET', url: '/api/inventory/reorder-list' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/reorder-list?limit=5' })).statusCode).toBe(400);
  });

  it('an item repository without the 4.1 reads fails loudly (no fake success)', async () => {
    const light = { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies ItemRepository;
    await expect(new ItemService(light).reorderList({}, ALL)).rejects.toThrow(/not available/);
  });
});

describe('receipt cost (5.5)', () => {
  it('the lines\' cost only for item.cost.view (key absent otherwise)', async () => {
    const receipt = {
      id: ID, lines: [{ id: ID, cost: { unit_rate: '50.000000', avg_before: null, avg_after: '50.000000' } }, { id: ID }],
    } as unknown as GoodsReceiptView;
    const repo = { create: vi.fn(async () => receipt), list: vi.fn(), get: vi.fn(async () => receipt) } satisfies GoodsReceiptRepository;
    const service = new GoodsReceiptService(repo);
    const withCost = await service.get(ID, ctx(['receipt.view', 'item.view', 'item.cost.view']));
    expect(withCost.lines[0]!.cost).toEqual({ unit_rate: '50.000000', avg_before: null, avg_after: '50.000000' });
    const without = await service.get(ID, ctx(['receipt.view']));
    expect(without.lines.map(line => 'cost' in line)).toEqual([false, false]);
  });
});

describe('stock-low notification texts (5.6) and the moved-pair peek', () => {
  it('INFO for stock.level.alert, the item only, link /stock/reorder; the lock screen names no item', () => {
    const definition = definitionOf('stock.below_alert');
    if (!definition || definition.role === 'RESOLVE') throw new Error('missing');
    expect(definition).toMatchObject({ kind: 'INFO', requiredPermission: 'stock.level.alert', kitchenOnly: false });
    expect(definition.render({ item_id: ID, item_code: 'ITM-000001', item_name: 'Ghee' })).toEqual({
      title: 'Stock low: Ghee', body: 'ITM-000001 · below its alert level', payload: { item_code: 'ITM-000001', item_name: 'Ghee' },
      link: '/stock/reorder', actions: [],
    });
    expect(() => definition.render({ item_id: ID, item_code: 'ITM-000001', item_name: 'Ghee', store_total: '5' })).toThrow();
    const text = lockScreenText({ id: ID, event_type: 'stock.below_alert', kind: 'INFO', link: '/stock/reorder', actions: [], change_seq: '1',
      payload: { item_code: 'ITM-000001', item_name: 'Ghee' } });
    expect(text).toEqual({ title: 'Stock low', body: 'An item is below its alert level' });
  });

  it('peekMovedPairs reads without taking', () => {
    const client = {};
    markPairMoved(client, 'b-1', ID, CAT);
    expect(peekMovedPairs(client)).toEqual([{ branchId: 'b-1', pair: { itemId: ID, locationId: CAT } }]);
    expect(takeMovedPairs(client, 'b-1')).toEqual([{ itemId: ID, locationId: CAT }]);
    expect(peekMovedPairs(client)).toEqual([]);
  });
});
