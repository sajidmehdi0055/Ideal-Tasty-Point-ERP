import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import type { ItemRepository } from '../../src/inventory/application/item-repository.js';
import { ItemService } from '../../src/inventory/application/item-service.js';
import { LowStockService } from '../../src/inventory/application/low-stock-service.js';
import type { ReorderSheetRow } from '../../src/inventory/domain/item-levels.js';
import { itemInputSchema, itemPatchSchema, type Item } from '../../src/inventory/domain/item.js';
import { demandSheetQuerySchema, lowStockQuerySchema } from '../../src/inventory/domain/low-stock.js';
import { definitionOf } from '../../src/notifications/domain/templates.js';
import { lockScreenText } from '../../src/notifications/push/lock-screen.js';
import { clearRecordLocks, markPairMoved, markPairToCheck, takeMovedPairs, takeTouchedPairs } from '../../src/platform/outbox/record-locks.js';

/** Mahir slice 6.9 without a database (docs/engineering/mahir-6.9-low-stock-demand-sheet-contract.md 4a, 5, 7). */
const ID = '00000000-0000-4000-8000-0000000000a1';
const KITCHEN = '00000000-0000-4000-8000-0000000000b1';
const ctx = (permissions: string[], role = 'MANAGER'): AuthContext => ({ userId: 'u-1', role, branchId: 'branch-1', permissions: new Set(permissions) });
const level = (location_id = KITCHEN, extra: object = {}) => ({ location_id, alert_qty: '1', reorder_qty: null, max_qty: null, ...extra });

describe('the notification of a kitchen (4a)', () => {
  const definition = definitionOf('stock.below_alert');
  if (!definition || definition.role === 'RESOLVE') throw new Error('missing');
  const facts = { item_id: ID, item_code: 'ITM-1', item_name: 'Cheese', kitchen_id: KITCHEN, kitchen_name: 'Pizza' };

  it('names the kitchen in title, payload and lock screen; the lock screen does not name the item', () => {
    const rendered = definition.render(facts);
    expect(rendered).toEqual({ title: 'Stock low: Cheese at Pizza', body: 'ITM-1 · below its alert level', actions: [],
      payload: { item_code: 'ITM-1', item_name: 'Cheese', kitchen_name: 'Pizza' }, link: `/stock/reports/low-stock?place=${KITCHEN}` });
    expect(lockScreenText({ id: ID, event_type: 'stock.below_alert', kind: 'INFO', link: rendered.link, actions: [], change_seq: '1', payload: rendered.payload }))
      .toEqual({ title: 'Stock low', body: 'An item at Pizza is below its alert level' });
  });

  it('one kitchen key without the other, or a quantity, is refused', () => {
    const { kitchen_id: _id, ...noId } = facts;
    const { kitchen_name: _name, ...noName } = facts;
    void _id; void _name;
    for (const bad of [noId, noName, { ...facts, stock: '3' }]) expect(() => definition.render(bad)).toThrow();
  });
});

describe('the second list of touched pairs (4a)', () => {
  it('is not emptied by the live writer; a movement wins over "check only"; taken once; cleared with the transaction', () => {
    const client = {};
    markPairToCheck(client, 'b', ID, KITCHEN);
    markPairMoved(client, 'b', ID, KITCHEN);
    markPairToCheck(client, 'b', ID, KITCHEN);
    markPairToCheck(client, 'b', ID, ID);
    expect(takeMovedPairs(client, 'b')).toEqual([{ itemId: ID, locationId: KITCHEN }]);
    expect(takeTouchedPairs(client)).toEqual([{ branchId: 'b', itemId: ID, locationId: KITCHEN, moved: true }, { branchId: 'b', itemId: ID, locationId: ID, moved: false }]);
    expect(takeTouchedPairs(client)).toEqual([]);
    markPairMoved(client, 'b', ID, KITCHEN);
    clearRecordLocks(client);
    expect(takeTouchedPairs(client)).toEqual([]);
  });
});

describe('kitchen_levels of the item (5, 7)', () => {
  it('PATCH: 1 to 50 different kitchens, all three keys; not on create', () => {
    expect(itemPatchSchema.parse({ kitchen_levels: [level(KITCHEN.toUpperCase())] }).kitchen_levels![0]!.location_id).toBe(KITCHEN);
    const many = (n: number) => Array.from({ length: n }, (_, i) => level(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
    expect(itemPatchSchema.safeParse({ kitchen_levels: many(50) }).success).toBe(true);
    for (const bad of [many(51), [], [level(), level()], [{ location_id: KITCHEN, alert_qty: '1' }], [level(KITCHEN, { stock: '1' })], [level(KITCHEN, { alert_qty: 1 })]]) {
      expect(itemPatchSchema.safeParse({ kitchen_levels: bad }).success).toBe(false);
    }
    expect(itemInputSchema.safeParse({ item_name: 'X', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', brand: 'G', kitchen_levels: [level()] }).success).toBe(false);
  });

  it('needs stock.view to see and to set, on top of item.view / item.edit; the flag alone does not add the store levels', async () => {
    const repo = { create: vi.fn(), list: vi.fn(), update: vi.fn(async () => ({ id: ID }) as Item), get: vi.fn(async () => ({ id: ID }) as Item) } satisfies ItemRepository;
    const service = new ItemService(repo);
    await expect(service.get(ID, ctx(['item.view']), { kitchen_levels: 'true' })).rejects.toMatchObject({ status: 403 });
    await expect(service.update(ID, { kitchen_levels: [level()] }, ctx(['item.view', 'item.edit']))).rejects.toMatchObject({ status: 403 });
    await expect(service.update(ID, { kitchen_levels: [level()] }, ctx(['item.view', 'stock.view']))).rejects.toMatchObject({ status: 403 });
    expect(repo.update).not.toHaveBeenCalled();
    const all = ctx(['item.view', 'item.edit', 'stock.view']);
    await service.get(ID, all, { kitchen_levels: 'true' });
    expect(repo.get).toHaveBeenLastCalledWith(ID, all, { levels: false, kitchen_levels: true });
    await service.get(ID, all, { levels: 'true' });
    expect(repo.get).toHaveBeenLastCalledWith(ID, all, { levels: true });
  });
});

describe('the reports (5, 7)', () => {
  const row: ReorderSheetRow = {
    item_id: ID, item_code: '=X', item_name: 'Maida', base_uom: 'KG', category_name: null, store_stock: '80.000000', alert_qty: '60.000000', reorder_qty: '100.000000',
    max_qty: '300.000000', status: 'REORDER', suggested_qty: '220.000000', on_order: '100.000000', packs: '5', buy_quantity: '250.000000',
    last_purchase: { supplier_id: ID, supplier_name: 'S', supplier_active: false, brand_id: ID, brand_name: 'B', pack_variant_id: ID, pack_uom_name: 'BAG',
      conversion_factor: '50.000000', pack_active: true, rate: '977.77' },
  };
  const NOW = new Date('2026-12-25T05:00:00.000Z');
  const sheet = (rows = [row]) => new LowStockService(undefined, { reorderSheet: vi.fn(async () => rows) }, () => NOW);
  const BOTH = ctx(['stock.view', 'po.view', 'purchase.view', 'item.cost.view'], 'OWNER');

  it('the sheet copies named fields: the last rate never passes, whatever the caller holds; the CSV cell of a formula is guarded', async () => {
    const answer = await sheet().demandSheet(BOTH, {});
    expect(answer.as_at).toBe(NOW.toISOString());
    expect(JSON.stringify(answer)).not.toMatch(/rate|977/);
    const { body } = await sheet().demandSheetCsv(BOTH, {});
    expect(body).not.toMatch(/rate|cost|price|amount|value|977/);
    expect(body).toContain("\r\n'=X,Maida,,S,no,KG,80.000000,");
  });

  it('sorted by status, the item order kept inside one', async () => {
    const named = (item_name: string, status: ReorderSheetRow['status']) => ({ ...row, item_name, status });
    const rows = [named('A', 'REORDER'), named('B', 'LOW'), named('C', 'OUT'), named('D', 'LOW')];
    expect((await sheet(rows).demandSheet(BOTH, {})).rows.map(entry => entry.item_name)).toEqual(['C', 'B', 'D', 'A']);
  });

  it('permissions before anything is read; strict queries', async () => {
    for (const auth of [ctx(['stock.view']), ctx(['po.view']), ctx(['stock.view', 'po.view'], 'KITCHEN')]) {
      await expect(sheet().demandSheet(auth, {})).rejects.toMatchObject({ status: 403 });
    }
    await expect(sheet().lowStock(ctx(['po.view']), {})).rejects.toMatchObject({ status: 403 });
    expect(lowStockQuerySchema.parse({ place: KITCHEN.toUpperCase() }).place).toBe(KITCHEN);
    expect(lowStockQuerySchema.safeParse({ place: 'STORES', show: 'NO_LEVELS', search: 'x' }).success).toBe(true);
    for (const bad of [{ place: 'NONE' }, { show: 'OK' }, { branch_id: 'x' }]) expect(lowStockQuerySchema.safeParse(bad).success).toBe(false);
    expect(demandSheetQuerySchema.safeParse({ supplier_id: 'NONE' }).success).toBe(true);
    expect(demandSheetQuerySchema.safeParse({ supplier_id: 'STORES' }).success).toBe(false);
  });
});
